import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Paperclip } from "./paperclip.js";
import type { Ops, OpContext, OpResult } from "./ops.js";
import { envNameProblem, type SecretsAdmin } from "./secrets-admin.js";

// Agent requests to the board through Console. Each request is a stock Paperclip card
// (request_confirmation, human only, wakes the assignee on answer) on the agent's issue.
// Console recognizes its cards by idempotencyKey "console:req:<id>" and renders them its own way:
//   secret: a field for the key value (only Paperclip's secret store ever sees the value);
//   op:     a host action with an explanation and an Allow button.
// If the card is accepted in the Paperclip panel instead of Console, the action still runs (onResolved).

export type RequestKind = "secret" | "op";
export interface RequestRow { id: string; kind: RequestKind; agent_id: string; issue_id: string | null; payload: string; status: string; interaction_id: string | null; result: string | null; created_at: number; resolved_at: number | null }
export interface SecretPayload { key: string; title: string; why: string; how: string; agentName: string }
export interface OpPayload { action: string; summary?: string; params: Record<string, unknown>; why: string; agentName: string }

export class AgentRequests {
  constructor(private d: { db: DatabaseSync; paperclip: Paperclip; ops: Ops; secrets: SecretsAdmin; notify?: (m: { title: string; body: string; url: string }) => Promise<unknown> }) {}

  get(id: string) {
    return this.d.db.prepare("SELECT * FROM agent_requests WHERE id = ?").get(id) as RequestRow | undefined;
  }
  byInteraction(interactionId: string) {
    return this.d.db.prepare("SELECT * FROM agent_requests WHERE interaction_id = ?").get(interactionId) as RequestRow | undefined;
  }
  pending() {
    return this.d.db.prepare("SELECT * FROM agent_requests WHERE status = 'pending' ORDER BY created_at DESC").all() as unknown as RequestRow[];
  }
  recent(limit = 50) {
    return this.d.db.prepare("SELECT * FROM agent_requests ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as RequestRow[];
  }

  private async card(id: string, issueId: string, title: string, prompt: string, acceptLabel: string) {
    const it = await this.d.paperclip.json<{ id: string }>("POST", `/issues/${issueId}/interactions`, {
      kind: "request_confirmation",
      idempotencyKey: `console:req:${id}`,
      resolverPolicy: "human_only",
      continuationPolicy: "wake_assignee",
      title: title.slice(0, 200),
      payload: { version: 1, prompt: prompt.slice(0, 4000), acceptLabel, rejectLabel: "Decline", allowDeclineReason: true, supersedeOnUserComment: false },
    });
    this.d.db.prepare("UPDATE agent_requests SET interaction_id = ? WHERE id = ?").run(it.id, id);
    // The issue genuinely waits for the board: a live card exists, so "in review" is a valid status.
    await this.d.paperclip.json("PATCH", `/issues/${issueId}`, { status: "in_review" }).catch(() => undefined);
    return it.id;
  }

  async requestSecret(ctx: OpContext, input: { key: string; title?: string; why: string; how?: string }) {
    const key = input.key.trim().toUpperCase();
    const problem = envNameProblem(key);
    if (problem) throw new RequestError(problem);
    if (!ctx.issueId) throw new RequestError("a key request must come from an issue (PAPERCLIP_TASK_ID)");
    const why = input.why.trim().slice(0, 1000);
    if (!why) throw new RequestError("explain why the key is needed (--why)");
    const existing = (this.d.db.prepare("SELECT * FROM agent_requests WHERE kind = 'secret' AND status = 'pending' AND agent_id = ?").all(ctx.agentId) as unknown as RequestRow[])
      .find((r) => (JSON.parse(r.payload) as SecretPayload).key === key);
    if (existing) return { id: existing.id, status: "pending", duplicate: true };
    const id = randomUUID();
    const payload: SecretPayload = { key, title: (input.title ?? key).trim().slice(0, 120), why, how: (input.how ?? "").trim().slice(0, 1000), agentName: ctx.agentName };
    this.d.db.prepare("INSERT INTO agent_requests (id, kind, agent_id, issue_id, payload, status, created_at) VALUES (?, 'secret', ?, ?, ?, 'pending', ?)").run(id, ctx.agentId, ctx.issueId, JSON.stringify(payload), Date.now());
    await this.card(id, ctx.issueId, `Key needed: ${key}`, [
      `**${ctx.agentName} asks for the key \`${key}\`** (${payload.title}).`,
      `Why: ${why}`,
      payload.how ? `Where to get it: ${payload.how}` : null,
      "",
      "Enter the value in DevAI Console (Inbox): it is saved in the encrypted store and reaches the agent as an environment variable. Do not paste the key into a comment.",
    ].filter((x) => x !== null).join("\n"), "Enter key");
    void this.d.notify?.({ title: `Key needed: ${key}`, body: `${ctx.agentName}: ${why.slice(0, 120)}`, url: "/inbox" });
    return { id, status: "pending" };
  }

  /** An ops action: safe ones run at once, risky ones become a card for the board. */
  async requestOp(ctx: OpContext, action: string, params: Record<string, unknown>, why: string): Promise<{ id?: string; status: "done" | "pending" | "failed"; result?: OpResult }> {
    const a = this.d.ops.actions[action];
    if (!a) throw new RequestError(`unknown action: ${action}. List: devai ops list`);
    if (!a.approval) {
      try {
        return { status: "done", result: await a.run(params, ctx) };
      } catch (e) {
        return { status: "failed", result: { ok: false, message: (e as Error).message } };
      }
    }
    if (!ctx.issueId) throw new RequestError("an action that needs approval must come from an issue (PAPERCLIP_TASK_ID)");
    const id = randomUUID();
    const payload: OpPayload = { action, summary: a.summary, params, why: why.trim().slice(0, 1000), agentName: ctx.agentName };
    this.d.db.prepare("INSERT INTO agent_requests (id, kind, agent_id, issue_id, payload, status, created_at) VALUES (?, 'op', ?, ?, ?, 'pending', ?)").run(id, ctx.agentId, ctx.issueId, JSON.stringify(payload), Date.now());
    await this.card(id, ctx.issueId, `Allow: ${a.summary.slice(0, 120)}`, [
      `**${ctx.agentName} asks to run on the host:** ${a.summary}`,
      `Action: \`${action}\` ${Object.keys(params).length ? `with parameters \`${JSON.stringify(params).slice(0, 300)}\`` : ""}`,
      payload.why ? `Why: ${payload.why}` : null,
      "",
      "Allow: Console runs the action and posts the result to the issue.",
    ].filter((x) => x !== null).join("\n"), "Allow");
    void this.d.notify?.({ title: "Approval needed", body: `${ctx.agentName}: ${a.summary.slice(0, 120)}`, url: "/inbox" });
    return { id, status: "pending" };
  }

  // ---------- board decisions ----------
  private async finish(r: RequestRow, status: "done" | "rejected" | "failed", result: string) {
    this.d.db.prepare("UPDATE agent_requests SET status = ?, result = ?, resolved_at = ? WHERE id = ?").run(status, result, Date.now(), r.id);
  }

  async fulfilSecret(id: string, value: string) {
    const r = this.get(id);
    if (!r || r.kind !== "secret" || r.status !== "pending") throw new RequestError("the request is already closed");
    if (!value.trim()) throw new RequestError("empty value");
    const p = JSON.parse(r.payload) as SecretPayload;
    await this.d.secrets.upsertForAgent({ agentId: r.agent_id, key: p.key, name: p.title === p.key ? `${p.key} (${p.agentName})` : p.title, value: value.trim(), description: p.why });
    await this.finish(r, "done", "key saved and bound");
    if (r.interaction_id && r.issue_id) await this.d.paperclip.json("POST", `/issues/${r.issue_id}/interactions/${r.interaction_id}/accept`, {}).catch(() => undefined);
  }

  async approveOp(id: string) {
    const r = this.get(id);
    if (!r || r.kind !== "op" || r.status !== "pending") throw new RequestError("the request is already closed");
    await this.execute(r);
    if (r.interaction_id && r.issue_id) await this.d.paperclip.json("POST", `/issues/${r.issue_id}/interactions/${r.interaction_id}/accept`, {}).catch(() => undefined);
  }

  private async execute(r: RequestRow) {
    const p = JSON.parse(r.payload) as OpPayload;
    const a = this.d.ops.actions[p.action];
    let result: OpResult;
    try {
      result = a ? await a.run(p.params, { agentId: r.agent_id, agentName: p.agentName, issueId: r.issue_id }) : { ok: false, message: "the action no longer exists" };
    } catch (e) {
      result = { ok: false, message: (e as Error).message };
    }
    await this.finish(r, result.ok ? "done" : "failed", result.message);
    if (r.issue_id) await this.d.paperclip.json("POST", `/issues/${r.issue_id}/comments`, { body: `Ops: ${p.action}: ${result.ok ? "done" : "failed"}. ${result.message}`, clientRequestId: randomUUID() }).catch(() => undefined);
  }

  async reject(id: string, reason: string) {
    const r = this.get(id);
    if (!r || r.status !== "pending") throw new RequestError("the request is already closed");
    await this.finish(r, "rejected", reason.slice(0, 1000));
    if (r.interaction_id && r.issue_id) await this.d.paperclip.json("POST", `/issues/${r.issue_id}/interactions/${r.interaction_id}/reject`, { reason: reason.trim() || "Declined" }).catch(() => undefined);
  }

  /** The card was resolved in the Paperclip panel instead of Console: complete the request. */
  async onResolved(interactionId: string, accepted: boolean) {
    const r = this.byInteraction(interactionId);
    if (!r || r.status !== "pending") return;
    if (!accepted) return this.finish(r, "rejected", "declined in the Paperclip panel");
    if (r.kind === "op") return this.execute(r);
    // A key request cannot be accepted without a value; send the question back to Console.
    await this.finish(r, "failed", "the card was accepted without a key value");
    if (r.issue_id) await this.d.paperclip.json("POST", `/issues/${r.issue_id}/comments`, { body: "The key card was accepted in the Paperclip panel, but a value cannot be entered there. Request the key again; the value is entered in DevAI Console.", clientRequestId: randomUUID() }).catch(() => undefined);
  }
}

export class RequestError extends Error {}
