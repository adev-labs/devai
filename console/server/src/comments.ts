import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import type { Paperclip } from "./paperclip.js";

// Deleting messages from issues and chats happens only here, one at a time.
//   Parallel deletes of comments on one issue hang Paperclip: each delete opens a transaction and waits for
//   a free pool connection while the other requests hold a lock on the same issue (deleting a 20-message
//   topic in parallel stopped Paperclip completely).
//   Paperclip lets the board delete only its own messages. Agent replies are hidden by Console instead
//   (kv hidden-comments:<issueId>): they disappear from every Console screen but stay in Paperclip.

const key = (issueId: string) => `hidden-comments:${issueId}`;

export class Comments {
  constructor(private db: DatabaseSync, private pc: Paperclip) {}

  hidden(issueId: string): Set<string> {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key(issueId)) as { value: string } | undefined;
    return new Set(row ? (JSON.parse(row.value) as string[]) : []);
  }

  private hide(issueId: string, ids: string[]) {
    if (!ids.length) return;
    const all = [...new Set([...this.hidden(issueId), ...ids])];
    this.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key(issueId), JSON.stringify(all), Date.now());
  }

  /** Delete (own) or hide (others') messages of an issue, strictly one after another. */
  async remove(issueId: string, ids: string[]): Promise<{ deleted: number; hidden: number; failed: number }> {
    let deleted = 0, failed = 0;
    const hide: string[] = [];
    for (const id of ids) {
      try {
        await this.pc.json("DELETE", `/issues/${issueId}/comments/${id}`);
        deleted++;
      } catch (e) {
        const msg = (e as Error).message;
        if (/→ 403/.test(msg)) hide.push(id); // agent message: only its author may delete it
        else if (/→ 404/.test(msg)) deleted++; // already deleted
        else failed++;
      }
    }
    this.hide(issueId, hide);
    return { deleted, hidden: hide.length, failed };
  }

  /** Drop hidden messages from a Paperclip response. */
  filter<T extends { id: string }>(issueId: string, list: T[]): T[] {
    const h = this.hidden(issueId);
    return h.size ? list.filter((c) => !h.has(c.id)) : list;
  }
}

export function registerComments(app: Hono, c: Comments, paperclip: Paperclip) {
  app.post("/api/comments/remove", async (ctx) => {
    const b = (await ctx.req.json().catch(() => null)) as { issueId?: string; commentIds?: string[] } | null;
    const issueId = String(b?.issueId ?? "");
    const ids = Array.isArray(b?.commentIds) ? b!.commentIds.filter((x) => typeof x === "string" && /^[A-Za-z0-9_-]+$/.test(x)).slice(0, 500) : [];
    if (!/^[A-Za-z0-9_-]+$/.test(issueId) || !ids.length) return ctx.json({ error: "bad_request" }, 400);
    const r = await c.remove(issueId, ids);
    return ctx.json(r, r.failed ? 502 : 200);
  });
  // Issue comments without the hidden ones (registered before the generic /api/pc/* proxy).
  app.get("/api/pc/issues/:id/comments", async (ctx) => {
    const id = ctx.req.param("id");
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return ctx.json({ error: "not_allowed" }, 403);
    const search = new URL(ctx.req.url).search;
    try {
      const list = await paperclip.json<{ id: string }[]>("GET", `/issues/${id}/comments${search}`);
      return ctx.json(Array.isArray(list) ? c.filter(id, list) : list);
    } catch (e) {
      const m = (e as Error).message.match(/→ (\d{3})/);
      return ctx.json({ error: (e as Error).message.slice(0, 300) }, (m ? Number(m[1]) : 502) as 404);
    }
  });
}
