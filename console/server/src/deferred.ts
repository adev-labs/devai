import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { Comments } from "./comments.js";
import type { Paperclip } from "./paperclip.js";

// Deferred deletes with Undo. The server runs them, not the browser tab: the request is stored in the Console
// database and survives page reloads and container restarts; Undo simply drops the request.
export type DeferredAction =
  | { kind: "delete-issue"; issueId: string }
  | { kind: "delete-project"; projectId: string }
  | { kind: "delete-chat"; issueId: string }
  | { kind: "delete-topic"; issueId: string; commentIds: string[]; resetFirst: boolean };

interface Pending { id: string; action: DeferredAction; runAt: number; label: string }

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DELAY_MS = 10_000;

function valid(a: DeferredAction): boolean {
  switch (a.kind) {
    case "delete-issue":
    case "delete-chat":
      return ID.test(a.issueId);
    case "delete-project":
      return ID.test(a.projectId);
    case "delete-topic":
      return ID.test(a.issueId) && Array.isArray(a.commentIds) && a.commentIds.length <= 500 && a.commentIds.every((c) => ID.test(c));
    default:
      return false;
  }
}

export class Deferred {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private db: DatabaseSync, private pc: Paperclip, private companyId: () => Promise<string>, private log: Pick<Console, "warn"> = console, private onProjectDeleted?: (projectId: string) => void) {}
  private get comments() { return new Comments(this.db, this.pc); }

  private all(): Pending[] {
    return (this.db.prepare("SELECT value FROM kv WHERE key LIKE 'deferred:%'").all() as { value: string }[]).map((r) => JSON.parse(r.value) as Pending);
  }
  private save(p: Pending) {
    this.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`deferred:${p.id}`, JSON.stringify(p), Date.now());
  }
  private drop(id: string) {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(`deferred:${id}`);
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  // After a restart: run requests that are already due and arm timers for the rest.
  resume() {
    for (const p of this.all()) this.arm(p);
  }

  schedule(action: DeferredAction, label: string, delayMs = DELAY_MS): Pending {
    const p: Pending = { id: randomUUID(), action, runAt: Date.now() + delayMs, label };
    this.save(p);
    this.arm(p);
    return p;
  }

  cancel(id: string): boolean {
    const exists = this.all().some((p) => p.id === id);
    this.drop(id);
    return exists;
  }

  list() {
    return this.all();
  }

  private arm(p: Pending) {
    const t = setTimeout(() => void this.run(p), Math.max(0, p.runAt - Date.now()));
    t.unref();
    this.timers.set(p.id, t);
  }

  // An issue and all its sub-issues, deepest first: Paperclip will not delete a parent that still has children.
  private async subtreeDeepestFirst(rootIds: string[] | ((all: { id: string; parentId: string | null; projectId?: string | null }[]) => string[])): Promise<string[]> {
    const cid = await this.companyId();
    const all = await this.pc.json<{ id: string; parentId: string | null; projectId?: string | null }[]>("GET", `/companies/${cid}/issues`);
    const kids = new Map<string, string[]>();
    for (const i of all) if (i.parentId) kids.set(i.parentId, [...(kids.get(i.parentId) ?? []), i.id]);
    const out: string[] = [];
    const seen = new Set<string>();
    const walk = (id: string, depth: number) => {
      if (seen.has(id)) return;
      if (depth < 20) for (const k of kids.get(id) ?? []) walk(k, depth + 1);
      seen.add(id);
      out.push(id);
    };
    for (const r of typeof rootIds === "function" ? rootIds(all) : rootIds) walk(r, 0);
    return out;
  }

  private async deleteIssues(ids: string[]) {
    for (const id of ids) {
      await this.stopRuns(id);
      await this.pc.json("DELETE", `/issues/${id}`);
    }
  }

  // Stop a running agent reply before deleting, or it keeps writing into the deleted issue.
  private async stopRuns(issueId: string) {
    const runs = await this.pc.json<{ runId: string; status: string }[]>("GET", `/issues/${issueId}/runs`).catch(() => []);
    // One at a time: parallel changes to one issue exhaust the Paperclip connection pool (see comments.ts).
    for (const r of runs.filter((x) => x.status === "running" || x.status === "queued")) await this.pc.json("POST", `/heartbeat-runs/${r.runId}/cancel`, {}).catch(() => undefined);
  }

  async run(p: Pending) {
    if (!this.all().some((x) => x.id === p.id)) return; // cancelled
    this.drop(p.id);
    const a = p.action;
    try {
      if (a.kind === "delete-issue") await this.deleteIssues(await this.subtreeDeepestFirst([a.issueId]));
      else if (a.kind === "delete-project") {
        // Paperclip will not delete a project that still has issues: issues (with children) first, then the project.
        await this.deleteIssues(await this.subtreeDeepestFirst((all) => all.filter((i) => i.projectId === a.projectId).map((i) => i.id)));
        await this.pc.json("DELETE", `/projects/${a.projectId}`);
        this.onProjectDeleted?.(a.projectId);
      }
      else if (a.kind === "delete-chat") {
        await this.stopRuns(a.issueId);
        await this.pc.json("DELETE", `/issues/${a.issueId}`);
        // Topic names and the read marker of a deleted chat are no longer needed; drop them from the Console database.
        this.db.prepare("DELETE FROM kv WHERE key LIKE ?").run(`topics:${a.issueId}:%`);
        this.db.prepare("DELETE FROM kv WHERE key = ?").run(`seen:${a.issueId}`);
      } else if (a.kind === "delete-topic") {
        await this.stopRuns(a.issueId);
        // Close the current topic with a memory reset first, so deleted messages do not return to the agent's context.
        if (a.resetFirst) {
          await this.pc.json("POST", `/issues/${a.issueId}/comments`, { body: "/new", clientRequestId: randomUUID() });
          // Also reset the agent's conversation for this chat, or it would continue the deleted topic from its session.
          const chat = await this.pc.json<{ conversationAgentId?: string | null; assigneeAgentId?: string | null }>("GET", `/issues/${a.issueId}`).catch(() => null);
          const agentId = chat?.conversationAgentId ?? chat?.assigneeAgentId;
          if (agentId) await this.pc.json("POST", `/agents/${agentId}/runtime-state/reset-session`, { taskKey: a.issueId }).catch(() => undefined);
        }
        const { failed } = await this.comments.remove(a.issueId, a.commentIds);
        if (failed) throw new Error(`could not delete ${failed} message(s)`);
      }
    } catch (err) {
      this.log.warn(`deferred ${a.kind} failed:`, (err as Error).message);
      this.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`deferred-failed:${p.id}`, JSON.stringify({ ...p, error: (err as Error).message }), Date.now());
    }
  }
}

export function registerDeferred(app: Hono, d: Deferred, db: DatabaseSync) {
  app.get("/api/deferred", (c) => {
    const failed = (db.prepare("SELECT value FROM kv WHERE key LIKE 'deferred-failed:%'").all() as { value: string }[]).map((r) => JSON.parse(r.value) as Pending & { error: string });
    return c.json({ pending: d.list(), failed });
  });
  app.post("/api/deferred", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { action?: DeferredAction; label?: string } | null;
    if (!b?.action || !valid(b.action)) return c.json({ error: "bad_action" }, 400);
    return c.json(d.schedule(b.action, String(b.label ?? "").slice(0, 200)));
  });
  app.delete("/api/deferred/:id", (c) => c.json({ cancelled: d.cancel(c.req.param("id")) }));
  app.delete("/api/deferred-failed/:id", (c) => {
    db.prepare("DELETE FROM kv WHERE key = ?").run(`deferred-failed:${c.req.param("id")}`);
    return c.json({ ok: true });
  });
}
