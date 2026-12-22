import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import type { Paperclip } from "./paperclip.js";

// Agent memory is what an agent keeps regardless of chats and issues (deleting a chat leaves it intact):
//   notes       — Claude agents write what matters into memory/*.md of the folder they work in (their own
//                 folder, and project folders, which all Claude agents of that project share);
//   transcripts — Claude session logs (*.jsonl) and the sessions Paperclip resumes on the next run;
//   lessons     — LESSONS.md (a separate tab, CORE §7).

const DIR_RE = /^-[A-Za-z0-9-]+$/;
const NOTE_RE = /^[A-Za-z0-9._-]+\.md$/;

export interface Note { scope: string; scopeLabel: string; file: string; name: string; description: string; type: string; modified: string | null; size: number }
interface Agent { id: string; name: string; adapterType: string }
interface Workspace { cwd: string | null }

/** Claude's folder name for a project: the path with every non-alphanumeric character replaced by "-". */
export const claudeDir = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

function frontmatter(text: string) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  const get = (k: string) => m?.[1]?.match(new RegExp(`^\\s*${k}:\\s*"?(.*?)"?\\s*$`, "m"))?.[1] ?? "";
  return { name: get("name"), description: get("description"), type: get("type"), modified: get("modified") || null };
}

export class Memory {
  constructor(private d: { root: string; paperclip: Paperclip; companyId: () => Promise<string> }) {}

  private async agent(id: string) {
    return this.d.paperclip.json<Agent>("GET", `/agents/${encodeURIComponent(id)}`);
  }

  /** Folders whose notes belong to the agent: its own and the company's project folders. */
  private async scopes(agentId: string): Promise<{ dir: string; label: string; own: boolean }[]> {
    const own = { dir: claudeDir(`/paperclip/instances/default/workspaces/${agentId}`), label: "Personal notes", own: true };
    const cid = await this.d.companyId();
    const projects = await this.d.paperclip.json<{ id: string; name: string }[]>("GET", `/companies/${cid}/projects`).catch(() => []);
    const out = [own];
    for (const p of projects) {
      const ws = await this.d.paperclip.json<Workspace[]>("GET", `/projects/${p.id}/workspaces`).catch(() => [] as Workspace[]);
      for (const w of ws) if (w.cwd) out.push({ dir: claudeDir(w.cwd), label: `Project "${p.name}" (shared by Claude agents)`, own: false });
    }
    return out;
  }

  private notesIn(dir: string, label: string): Note[] {
    const md = join(this.d.root, dir, "memory");
    if (!existsSync(md)) return [];
    return readdirSync(md).filter((f) => NOTE_RE.test(f) && f !== "MEMORY.md").map((f) => {
      const p = join(md, f);
      let text = "";
      try { text = readFileSync(p, "utf8"); } catch { /* unreadable: shown without a description */ }
      const fm = frontmatter(text);
      return { scope: dir, scopeLabel: label, file: f, name: fm.name || f.replace(/\.md$/, ""), description: fm.description, type: fm.type, modified: fm.modified ?? statSync(p).mtime.toISOString(), size: statSync(p).size };
    });
  }

  private transcripts(dir: string) {
    const d = join(this.d.root, dir);
    if (!existsSync(d)) return { count: 0, bytes: 0, newest: null as string | null };
    const files = readdirSync(d).filter((f) => f.endsWith(".jsonl")).map((f) => statSync(join(d, f)));
    return { count: files.length, bytes: files.reduce((s, f) => s + f.size, 0), newest: files.length ? new Date(Math.max(...files.map((f) => f.mtimeMs))).toISOString() : null };
  }

  async overview(agentId: string) {
    const a = await this.agent(agentId);
    if (a.adapterType !== "claude_local") return { claude: false, notes: [] as Note[], transcripts: null };
    const scopes = await this.scopes(agentId);
    const notes = scopes.flatMap((s) => this.notesIn(s.dir, s.label));
    return { claude: true, notes, transcripts: this.transcripts(scopes[0]!.dir) };
  }

  private async notePath(agentId: string, scope: string, file: string) {
    if (!DIR_RE.test(scope) || !NOTE_RE.test(file)) throw new MemoryError("invalid name");
    if (!(await this.scopes(agentId)).some((s) => s.dir === scope)) throw new MemoryError("the note does not belong to this agent");
    return join(this.d.root, scope, "memory", file);
  }

  async read(agentId: string, scope: string, file: string) {
    return readFileSync(await this.notePath(agentId, scope, file), "utf8");
  }

  async removeNote(agentId: string, scope: string, file: string) {
    const p = await this.notePath(agentId, scope, file);
    rmSync(p, { force: true });
    // Drop its line from the MEMORY.md index too, or the agent keeps looking for a deleted note.
    const index = join(p, "..", "MEMORY.md");
    if (existsSync(index)) {
      const lines = readFileSync(index, "utf8").split("\n");
      writeFileSync(index, lines.filter((l) => !l.includes(`](${file})`)).join("\n"));
    }
  }

  /** "Forget": notes, conversation logs and Paperclip sessions, as selected. */
  async forget(agentId: string, what: { notes?: boolean; transcripts?: boolean; sessions?: boolean }) {
    const a = await this.agent(agentId);
    const done: string[] = [];
    if (a.adapterType === "claude_local") {
      const own = claudeDir(`/paperclip/instances/default/workspaces/${agentId}`);
      if (what.notes) { rmSync(join(this.d.root, own, "memory"), { recursive: true, force: true }); done.push("personal notes"); }
      if (what.transcripts) {
        const d = join(this.d.root, own);
        if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith(".jsonl")) rmSync(join(d, f), { force: true });
        done.push("conversation logs");
      }
    }
    if (what.sessions) {
      await this.d.paperclip.json("POST", `/agents/${a.id}/runtime-state/reset-session`, {});
      done.push("current conversations (the agent starts fresh)");
    }
    return { done };
  }
}

export class MemoryError extends Error {}

export function registerMemory(app: Hono, m: Memory) {
  const fail = (c: Context, e: unknown) => c.json({ error: (e as Error).message }, e instanceof MemoryError ? 422 : 500);
  app.get("/api/agents/:id/memory", async (c) => {
    try { return c.json(await m.overview(c.req.param("id"))); } catch (e) { return fail(c, e); }
  });
  app.get("/api/agents/:id/memory/note", async (c) => {
    try { return c.json({ text: await m.read(c.req.param("id"), c.req.query("scope") ?? "", c.req.query("file") ?? "") }); } catch (e) { return fail(c, e); }
  });
  app.delete("/api/agents/:id/memory/note", async (c) => {
    try { await m.removeNote(c.req.param("id"), c.req.query("scope") ?? "", c.req.query("file") ?? ""); return c.json({ ok: true }); } catch (e) { return fail(c, e); }
  });
  app.post("/api/agents/:id/memory/forget", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { notes?: boolean; transcripts?: boolean; sessions?: boolean } | null;
    try { return c.json(await m.forget(c.req.param("id"), b ?? {})); } catch (e) { return fail(c, e); }
  });
}
