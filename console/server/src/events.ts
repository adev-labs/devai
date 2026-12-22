import type { DatabaseSync } from "node:sqlite";
import WebSocket from "ws";
import type { Paperclip } from "./paperclip.js";

export type LiveEvent = { type: string; payload?: Record<string, unknown>; [k: string]: unknown };
type Listener = (e: LiveEvent) => void;

interface ActivityRow { id: string; entityType?: string; entityId?: string; action?: string; [k: string]: unknown }
interface RunRow { id: string; status: string; agentId: string; contextSnapshot?: { issueId?: string } | null }
interface AgentRow { id: string; status: string; name: string; role?: string }

const KEY_NAME = "DevAI Console — live events";

// Live Paperclip events → browsers (SSE /api/events).
// Main path: the Paperclip WebSocket, which delivers events as they happen (statuses, comments,
// run steps and logs). The WebSocket does not accept the board key, so Console keeps a separate agent key
// (used only to read the stream; stored in the Console database next to the more powerful board key).
// Fallback: API polling every 15 s, and every 2 s while the WebSocket is down.
export class EventHub {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private wsDelay = 1000;
  private stopped = false;
  private seenActivity = new Set<string>();
  private runStatus = new Map<string, string>();
  private agentStatus = new Map<string, string>();
  private primed = false;
  private tick = 0;
  connected = false; // any link to Paperclip at all
  wsConnected = false; // events arrive in real time

  constructor(
    private pc: Paperclip,
    private companyId: () => Promise<string>,
    private opts: { db?: DatabaseSync; wsBase?: string; log?: Pick<Console, "warn" | "error"> } = {},
  ) {}

  private get log() {
    return this.opts.log ?? console;
  }

  start() {
    this.stopped = false;
    if (this.opts.db && this.opts.wsBase) void this.connectWs();
    this.schedulePoll(0);
  }

  stop() {
    this.stopped = true;
    this.ws?.close();
    if (this.pollTimer) clearTimeout(this.pollTimer);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get subscribers() {
    return this.listeners.size;
  }

  private emit(e: LiveEvent) {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch (err) {
        this.log.error("event listener failed", err);
      }
    }
  }

  private setConnected(v: boolean) {
    if (v !== this.connected) {
      this.connected = v;
      this.emit({ type: "console.connection", payload: { connected: v, realtime: this.wsConnected } });
    }
  }

  // ---------- WebSocket ----------
  private kvGet(key: string) {
    return (this.opts.db?.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }
  private kvSet(key: string, value: string) {
    this.opts.db?.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, value, Date.now());
  }

  private async eventsToken(cid: string, renew = false): Promise<string> {
    const saved = renew ? null : this.kvGet("pc:eventsKey");
    if (saved) return (JSON.parse(saved) as { token: string }).token;
    const agents = await this.pc.json<AgentRow[]>("GET", `/companies/${cid}/agents`);
    const owner = agents.find((a) => a.role === "ceo" || a.name === "CEO") ?? agents[0];
    if (!owner) throw new Error("no agents to own the events key");
    const old = saved ? null : this.kvGet("pc:eventsKey");
    if (old) {
      const o = JSON.parse(old) as { agentId: string; keyId: string };
      await this.pc.json("DELETE", `/agents/${o.agentId}/keys/${o.keyId}`).catch(() => {});
    }
    const key = await this.pc.json<{ id: string; token: string }>("POST", `/agents/${owner.id}/keys`, { name: KEY_NAME });
    this.kvSet("pc:eventsKey", JSON.stringify({ token: key.token, keyId: key.id, agentId: owner.id }));
    return key.token;
  }

  private async connectWs(renew = false) {
    if (this.stopped) return;
    let token: string;
    let cid: string;
    try {
      cid = await this.companyId();
      token = await this.eventsToken(cid, renew);
    } catch (err) {
      this.log.warn("paperclip events key:", (err as Error).message);
      setTimeout(() => void this.connectWs(), this.nextDelay());
      return;
    }
    const ws = new WebSocket(`${this.opts.wsBase}/api/companies/${cid}/events/ws`, { headers: { authorization: `Bearer ${token}` } });
    this.ws = ws;
    let rejected = false;
    ws.on("unexpected-response", (_req, res) => {
      // 401/403: the key was revoked, issue a new one.
      rejected = res.statusCode === 401 || res.statusCode === 403;
      ws.terminate();
    });
    ws.on("open", () => {
      this.wsDelay = 1000;
      this.wsConnected = true;
      this.setConnected(true);
      this.emit({ type: "console.connection", payload: { connected: true, realtime: true } });
      this.schedulePoll(15_000);
    });
    ws.on("message", (data) => {
      let e: LiveEvent;
      try {
        e = JSON.parse(data.toString()) as LiveEvent;
      } catch {
        return;
      }
      if (e.type === "activity.logged") {
        const id = String((e.payload as { id?: unknown } | undefined)?.id ?? "");
        if (id) this.seenActivity.add(id);
      }
      this.emit(e);
    });
    ws.on("error", (err) => this.log.warn("paperclip events ws:", err.message));
    ws.on("close", () => {
      const was = this.wsConnected;
      this.wsConnected = false;
      if (was) this.emit({ type: "console.connection", payload: { connected: this.connected, realtime: false } });
      if (this.stopped) return;
      this.schedulePoll(0);
      setTimeout(() => void this.connectWs(rejected), rejected ? 1000 : this.nextDelay());
    });
  }

  private nextDelay() {
    const d = this.wsDelay;
    this.wsDelay = Math.min(this.wsDelay * 2, 30_000);
    return d;
  }

  // ---------- polling (fallback) ----------
  private schedulePoll(ms: number) {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.poll(), ms);
  }

  async poll() {
    try {
      const cid = await this.companyId();
      const [activity, runs] = await Promise.all([
        this.pc.json<ActivityRow[]>("GET", `/companies/${cid}/activity?limit=50`),
        this.pc.json<RunRow[]>("GET", `/companies/${cid}/heartbeat-runs?limit=40`),
      ]);
      const agents = this.tick++ % 3 === 0 ? await this.pc.json<AgentRow[]>("GET", `/companies/${cid}/agents`) : null;
      this.diff(activity, runs, agents);
      this.setConnected(true);
    } catch (err) {
      this.log.warn("paperclip poll:", (err as Error).message);
      this.setConnected(false);
    } finally {
      if (!this.stopped) this.schedulePoll(this.wsConnected ? 15_000 : this.listeners.size ? 2000 : 10_000);
    }
  }

  diff(activity: ActivityRow[], runs: RunRow[], agents: AgentRow[] | null) {
    const first = !this.primed;
    for (const row of [...activity].reverse()) {
      if (this.seenActivity.has(row.id)) continue;
      this.seenActivity.add(row.id);
      if (!first) this.emit({ type: "activity.logged", payload: row });
    }
    if (this.seenActivity.size > 2000) this.seenActivity = new Set(activity.map((a) => a.id));
    for (const r of runs) {
      const prev = this.runStatus.get(r.id);
      if (prev !== r.status) {
        this.runStatus.set(r.id, r.status);
        if (!first) this.emit({ type: prev ? "heartbeat.run.status" : "heartbeat.run.queued", payload: { runId: r.id, status: r.status, agentId: r.agentId, issueId: r.contextSnapshot?.issueId ?? null } });
      }
    }
    if (this.runStatus.size > 500) this.runStatus = new Map(runs.map((r) => [r.id, r.status]));
    if (agents) {
      for (const a of agents) {
        const prev = this.agentStatus.get(a.id);
        if (prev !== a.status) {
          this.agentStatus.set(a.id, a.status);
          if (prev !== undefined) this.emit({ type: "agent.status", payload: { agentId: a.id, status: a.status } });
        }
      }
    }
    this.primed = true;
  }
}
