import type { DatabaseSync } from "node:sqlite";
import type { EventHub } from "./events.js";
import type { Paperclip } from "./paperclip.js";

// Supervision of issue trees. Paperclip can wake a "watchdog" agent when nothing in an issue tree
// is running or queued (Task Watchdog). Console assigns the CEO as watchdog on every active root
// issue and removes it once the issue is closed; otherwise Paperclip would wake the CEO again for a
// finished tree. Chats, mail threads and the watchdog's own review issues are left alone.

interface IssueRow {
  id: string;
  parentId: string | null;
  status: string;
  assigneeAgentId: string | null;
  conversationAgentId?: string | null;
  originKind?: string | null;
}

const ACTIVE = new Set(["todo", "in_progress", "in_review", "blocked"]);
const TERMINAL = new Set(["done", "cancelled"]);
const SKIP_ORIGINS = new Set(["chat_channel", "task_watchdog"]);

export const WATCHDOG_INSTRUCTIONS = `You supervise this task tree. Paperclip woke you because nothing in it is running or queued.
Find out why in at most ~10 tool calls, fix the cause, and stop:
1. Someone is waiting on a prose comment or an @-mention (mentions never wake anyone) → answer it, or create the missing path: an interaction with addresseeAgentId for a quick answer, or a child issue assigned to the right owner plus blockedByIssueIds.
2. An issue is in_progress/blocked with no live path (no assignee run, no real blocker, no pending card) → reassign it, set a real blocker, or wake the assignee with a precise comment on its own issue.
3. The assignee failed repeatedly, looped, or reported results you cannot verify → check the primary source yourself, then fix the plan, reassign, or take the step over.
4. The only waits are pending board cards or the whole tree is done/cancelled → change nothing.
Do not redo finished work. Close this review issue with one short comment in the board's language (CORE §1) saying what you found and changed.`;

export class Watchdogs {
  private ceoId: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(
    private pc: Paperclip,
    private companyId: () => Promise<string>,
    private db: DatabaseSync,
    private log: Pick<Console, "log" | "warn"> = console,
  ) {}

  start(events: EventHub) {
    // Issue changes arrive as events, so reconcile almost at once; once a minute as a safety net.
    events.subscribe((e) => {
      if (e.type === "activity.logged" && (e.payload as { entityType?: string } | undefined)?.entityType === "issue") this.soon(1000);
    });
    this.soon(5000);
  }

  private soon(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.reconcile().finally(() => this.soon(60_000)), ms);
  }

  private mark(issueId: string, on: boolean) {
    if (on) this.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, '1', ?) ON CONFLICT(key) DO NOTHING").run(`watchdog:${issueId}`, Date.now());
    else this.db.prepare("DELETE FROM kv WHERE key = ?").run(`watchdog:${issueId}`);
  }
  private marked(issueId: string) {
    return !!this.db.prepare("SELECT 1 FROM kv WHERE key = ?").get(`watchdog:${issueId}`);
  }

  async reconcile() {
    if (this.running) return;
    this.running = true;
    try {
      const cid = await this.companyId();
      if (!this.ceoId) {
        const agents = await this.pc.json<{ id: string; role?: string }[]>("GET", `/companies/${cid}/agents`);
        this.ceoId = agents.find((a) => a.role === "ceo")?.id ?? null;
        if (!this.ceoId) return;
      }
      const issues = await this.pc.json<IssueRow[]>("GET", `/companies/${cid}/issues`);
      for (const i of issues) {
        if (i.parentId || i.conversationAgentId || SKIP_ORIGINS.has(i.originKind ?? "")) continue;
        if (ACTIVE.has(i.status) && i.assigneeAgentId && !this.marked(i.id)) {
          const existing = await this.pc.json<{ id: string } | null>("GET", `/issues/${i.id}/watchdog`);
          if (!existing) {
            await this.pc.json("PUT", `/issues/${i.id}/watchdog`, { agentId: this.ceoId, instructions: WATCHDOG_INSTRUCTIONS });
            this.log.log(`watchdog: CEO supervision enabled for ${i.id}`);
          }
          this.mark(i.id, true);
        } else if (TERMINAL.has(i.status) && this.marked(i.id)) {
          await this.pc.json("DELETE", `/issues/${i.id}/watchdog`).catch(() => null);
          this.mark(i.id, false);
          this.log.log(`watchdog: supervision removed from closed ${i.id}`);
        }
      }
    } catch (err) {
      this.log.warn("watchdog reconcile failed:", (err as Error).message);
    } finally {
      this.running = false;
    }
  }
}
