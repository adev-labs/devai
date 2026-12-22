import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Paperclip } from "./paperclip.js";
import { slugify } from "./artifacts.js";
import { readNativeSearch, searchPatch } from "./search.js";

// Ops: host actions agents need for their work but must not perform themselves.
// An agent asks → safe actions run at once, risky ones wait for the board's button (AgentRequests).
// Console never does anything that needs root on the host: it drops a request into /triggers, and
// `devai-local ops` (local/devai-local) runs it from an allowlist.

export const AS_AGENT = "/opt/agent-isolation/as-agent";

// A preview or job command always goes through isolation, wrapped in single quotes: Paperclip runs it in a
// shell as its own user with the server secrets in the environment, and "$SECRET" in double quotes
// would expand before the environment is cleaned.
export function isolate(command: string): string {
  return `${AS_AGENT} sh -c '${command.replace(/'/g, `'\\''`)}'`;
}
// Counts as isolated only in exactly this form: "as-agent true; evil" does not pass.
const ISOLATED_RE = new RegExp(`^${AS_AGENT.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} sh -c '[^']*'(?:\\\\''[^']*')*$`);
export function isIsolated(command: string): boolean {
  return ISOLATED_RE.test(command.trim());
}
// Preview URL template with {slug} (address by project name) and/or {port} (service port).
// Default http://127.0.0.1:{port}: a different host from Console, so Console login cookies (host localhost)
// never reach preview code written by agents. Ports are the ones Caddy publishes (local/docker-compose.yml).
export const DEFAULT_PREVIEW_URL = "http://127.0.0.1:{port}";
export const DEFAULT_PREVIEW_PORTS: [number, number] = [4101, 4110];

export interface OpsDeps {
  db: DatabaseSync;
  paperclip: Paperclip;
  companyId: () => Promise<string>;
  triggersDir: string;
  previewsDir: string;
  previewUrl?: string;
  previewPorts?: [number, number];
  log?: Pick<Console, "log" | "warn">;
  notify?: (m: { title: string; body: string; url: string }) => Promise<unknown>;
}

/** "4101-4110" → [4101, 4110]; otherwise null. */
export function parsePortRange(s: string | undefined): [number, number] | null {
  const m = (s ?? "").trim().match(/^(\d{4,5})-(\d{4,5})$/);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  return a >= 1024 && b <= 65535 && a <= b ? [a, b] : null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
function previewUrlRe(template: string): RegExp {
  return new RegExp(`^${escapeRe(template).replace("\\{slug\\}", "(?<slug>[a-z0-9-]+)").replace("\\{port\\}", "(?<port>\\d+)")}/?$`);
}
const DEFAULT_PREVIEW_RE = previewUrlRe(DEFAULT_PREVIEW_URL);

export interface OpContext { agentId: string; agentName: string; issueId: string | null }
export interface OpResult { ok: boolean; message: string; data?: Record<string, unknown> }
interface Action {
  name: string;
  summary: string;
  approval: boolean;
  params: string;
  run: (p: Record<string, unknown>, ctx: OpContext) => Promise<OpResult>;
}

interface ServiceConfig {
  name: string; command: string; cwd?: string; env?: Record<string, string>;
  port?: { type: "fixed"; value: number }; expose?: { type: "url"; urlTemplate: string; tailscaleHttps?: boolean };
  lifecycle?: string; readiness?: { type: "http"; urlTemplate: string };
}
interface Workspace { id: string; cwd: string | null; isPrimary?: boolean; runtimeConfig?: { workspaceRuntime?: { services?: ServiceConfig[]; jobs?: { name: string; command: string; cwd?: string }[] } } | null; runtimeServices?: { id: string; serviceName: string; status: string; url: string | null; port: number | null }[] | null }

// A project preview is the "Preview" service, or a service exposed on a preview URL.
function isPreview(s: ServiceConfig, re: RegExp = DEFAULT_PREVIEW_RE): boolean {
  return s.name === "Preview" || re.test(s.expose?.urlTemplate ?? "");
}
function previewOf(ws: Workspace, re?: RegExp) {
  const services = ws.runtimeConfig?.workspaceRuntime?.services ?? [];
  const index = services.findIndex((s) => isPreview(s, re));
  const config = index >= 0 ? services[index]! : null;
  const runtime = config ? (ws.runtimeServices ?? []).find((r) => r.serviceName === config.name) ?? null : null;
  return { index, config, runtime };
}

/**
 * Claude-only settings left on an agent that now runs on another engine (OpenCode and Codex reject Claude's flags, so
 * every run fails at start). Returns the config without them, or null when there is nothing to remove.
 */
export function withoutForeignSettings(adapterType: string, cfg: Record<string, unknown>): Record<string, unknown> | null {
  if (adapterType === "claude_local") return null;
  const out = { ...cfg };
  let changed = false;
  for (const k of ["maxTurnsPerRun", "effort"]) if (k in out) { delete out[k]; changed = true; }
  if (Array.isArray(out.extraArgs) && out.extraArgs.some((x) => x === "--disallowedTools" || x === "--allowedTools")) { delete out.extraArgs; changed = true; }
  return changed ? out : null;
}

interface AgentConfig { id: string; name: string; adapterType: string; adapterConfig: Record<string, unknown> | null }

export class Ops {
  readonly actions: Record<string, Action>;

  private readonly previewTemplate: string;
  private readonly previewRe: RegExp;
  private readonly ports: [number, number];

  constructor(private d: OpsDeps) {
    this.previewTemplate = d.previewUrl || DEFAULT_PREVIEW_URL;
    if (!/\{(slug|port)\}/.test(this.previewTemplate)) throw new Error(`preview URL has neither {slug} nor {port}: ${this.previewTemplate}`);
    this.previewRe = previewUrlRe(this.previewTemplate);
    this.ports = d.previewPorts ?? DEFAULT_PREVIEW_PORTS;
    mkdirSync(d.previewsDir, { recursive: true });
    if (!readdirSync(d.previewsDir).some((f) => f.endsWith(".caddy"))) writeFileSync(join(d.previewsDir, "_empty.caddy"), "# project previews appear here (written by Console)\n");
    const a = (x: Action) => x;
    this.actions = {
      "preview.ensure": a({
        name: "preview.ensure", approval: false, params: '{"command":"npm start","port"?:4101,"health"?:"/healthz","env"?:{"KEY":"value"}}',
        summary: "Create or update the preview of the issue's project (the command prints the URL). The command runs in the project workspace as the agent; the app takes its port from PORT.",
        run: (p, ctx) => this.ensurePreview(p, ctx),
      }),
      "preview.start": a({ name: "preview.start", approval: false, params: "{}", summary: "Start the preview of the issue's project.", run: (_p, ctx) => this.previewAction("start", ctx) }),
      "preview.stop": a({ name: "preview.stop", approval: false, params: "{}", summary: "Stop the preview of the issue's project.", run: (_p, ctx) => this.previewAction("stop", ctx) }),
      "preview.restart": a({ name: "preview.restart", approval: false, params: "{}", summary: "Restart the preview to pick up new code.", run: (_p, ctx) => this.previewAction("restart", ctx) }),
      "preview.status": a({ name: "preview.status", approval: false, params: "{}", summary: "Status and URL of the issue's project preview.", run: (_p, ctx) => this.previewStatus(ctx) }),
      "server.restart-paperclip": a({
        name: "server.restart-paperclip", approval: true, params: '{"reason":"…"}',
        summary: "Restart Paperclip (all running agent runs are interrupted). Board approval only.",
        run: async (p) => { this.trigger("paperclip-restart", { reason: String(p.reason ?? "") }); return { ok: true, message: "Paperclip restarts in a few seconds." }; },
      }),
    };
  }

  /** Host requests: still queued (without content: a key request carries the value) and recent results. */
  hostStatus() {
    let queued: { action: string; at: number }[] = [];
    try {
      queued = readdirSync(this.d.triggersDir).filter((f) => f.endsWith(".json")).map((f) => {
        const m = f.match(/^(\d{13})-([a-z-]+)-[0-9a-f]{8}\.json$/);
        return { action: m?.[2] ?? f, at: Number(m?.[1] ?? 0) };
      });
    } catch { /* directory not created yet */ }
    let results: { action: string; ok: boolean; message: string; at: string }[] = [];
    try { results = JSON.parse(readFileSync(join(this.d.triggersDir, "state", "results.json"), "utf8")); } catch { /* the host has not run anything yet */ }
    // A request older than 3 minutes means the host background job is not running (devai-local install).
    const stuck = queued.some((q) => q.at && Date.now() - q.at > 3 * 60_000);
    return { queued, results: results.slice(0, 20), stuck };
  }

  /** Previews of all projects: URL, port and service state. */
  async previews() {
    const rows = this.d.db.prepare("SELECT key, value FROM kv WHERE key LIKE 'previews:%'").all() as { key: string; value: string }[];
    const cid = await this.d.companyId();
    const projects = await this.d.paperclip.json<{ id: string; name: string }[]>("GET", `/companies/${cid}/projects`).catch(() => []);
    return Promise.all(rows.map(async (r) => {
      const projectId = r.key.slice("previews:".length);
      const { slug, port } = JSON.parse(r.value) as { slug: string; port: number };
      const ws = await this.d.paperclip.json<Workspace[]>("GET", `/projects/${projectId}/workspaces`).catch(() => [] as Workspace[]);
      const svc = ws.map((w) => previewOf(w, this.previewRe)).find((x) => x.config)?.runtime;
      return { projectId, projectName: projects.find((p) => p.id === projectId)?.name ?? null, url: this.previewUrl(slug, port), port, status: svc?.status ?? "stopped" };
    }));
  }

  catalog() {
    return Object.values(this.actions).map(({ name, summary, approval, params }) => ({ name, summary, approval, params }));
  }

  /** A request to the host (root). The action name must be on the devai-local ops allowlist. */
  trigger(action: "caddy-reload" | "paperclip-restart" | "provider-key" | "preview-password" | "chatgpt-login" | "chatgpt-cancel" | "chatgpt-logout" | "claude-login" | "claude-code" | "claude-cancel", payload: Record<string, unknown> = {}) {
    mkdirSync(this.d.triggersDir, { recursive: true });
    // Time first: the host takes requests in name order, which is then the order they were made.
    const file = join(this.d.triggersDir, `${Date.now()}-${action}-${randomUUID().slice(0, 8)}.json`);
    // Written aside and renamed: the host polls the folder and must never read half a request.
    writeFileSync(`${file}.part`, JSON.stringify({ action, ...payload, at: new Date().toISOString() }), { mode: 0o600 });
    renameSync(`${file}.part`, file);
  }

  // ---------- previews ----------
  private async projectOf(ctx: OpContext) {
    if (!ctx.issueId) throw new OpError("an issue is required (PAPERCLIP_TASK_ID): the preview belongs to its project");
    const issue = await this.d.paperclip.json<{ projectId: string | null }>("GET", `/issues/${ctx.issueId}`);
    if (!issue.projectId) throw new OpError("the issue has no project; previews are created per project");
    const project = await this.d.paperclip.json<{ id: string; name: string; urlKey?: string }>("GET", `/projects/${issue.projectId}`);
    const workspaces = await this.d.paperclip.json<Workspace[]>("GET", `/projects/${project.id}/workspaces`);
    const ws = workspaces.find((w) => w.isPrimary) ?? workspaces[0];
    if (!ws) throw new OpError("the project has no workspace");
    return { project, ws };
  }

  private allocation(projectId: string, name: string) {
    const key = `previews:${projectId}`;
    const row = this.d.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
    const current = row ? (JSON.parse(row.value) as { slug: string; port: number }) : null;
    const inRange = (port: number) => port >= this.ports[0] && port <= this.ports[1];
    if (current && inRange(current.port)) return current;
    // New project, or the preview port range was changed in config.env: take the first free port in the range.
    const used = (this.d.db.prepare("SELECT key, value FROM kv WHERE key LIKE 'previews:%' AND key <> ?").all(key) as { value: string }[])
      .map((r) => JSON.parse(r.value) as { slug: string; port: number });
    let port: number = this.ports[0];
    while (used.some((u) => u.port === port)) port++;
    if (port > this.ports[1]) throw new OpError("no free preview ports left");
    let slug = current?.slug ?? slugify(name).slice(0, 40), i = 2;
    if (!current) while (used.some((u) => u.slug === slug) || slug === "art") slug = `${slugify(name).slice(0, 36)}-${i++}`;
    const alloc = { slug, port };
    this.d.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(alloc), Date.now());
    return alloc;
  }

  previewUrl(slug: string, port: number): string {
    return this.previewTemplate.replace("{slug}", slug).replace("{port}", String(port));
  }

  /** Caddy route for a preview: the preview URL (for example http://127.0.0.1:<port>) →
   *  the service port (behind the shared password). An https URL is written without a scheme so Caddy issues a certificate. */
  private writeRoute(slug: string, port: number): boolean {
    const file = join(this.d.previewsDir, `${slug}.caddy`);
    const u = new URL(this.previewUrl(slug, port));
    const site = u.protocol === "https:" ? u.host : `http://${u.host}`;
    const body = `${site} {\n\timport preview paperclip:${port}\n}\n`;
    if (existsSync(file) && readFileSync(file, "utf8") === body) return false;
    writeFileSync(file, body);
    return true;
  }

  async ensurePreview(p: Record<string, unknown>, ctx: OpContext): Promise<OpResult> {
    const command = String(p.command ?? "").trim();
    if (!command || command.length > 500 || /[\n\r]/.test(command)) throw new OpError("a start command on one line is required, for example \"npm start\"");
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries((p.env ?? {}) as Record<string, unknown>)) {
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(k) || typeof v !== "string" || v.length > 500) throw new OpError(`invalid variable ${k}`);
      if (/SECRET|PASSWORD|TOKEN|KEY/i.test(k)) throw new OpError(`secrets (${k}) do not go into preview settings; request the key with devai secret request`);
      env[k] = v;
    }
    const { project, ws } = await this.projectOf(ctx);
    const { slug, port } = this.allocation(project.id, project.urlKey || project.name);
    const health = typeof p.health === "string" && p.health.startsWith("/") ? p.health : null;
    const url = this.previewUrl(slug, port);
    const service: ServiceConfig = {
      name: "Preview", cwd: ".", lifecycle: "shared", command: isolate(command),
      env: { ...env, PORT: String(port), HOST: "0.0.0.0" },
      port: { type: "fixed", value: port }, expose: { type: "url", urlTemplate: url, tailscaleHttps: false },
      ...(health ? { readiness: { type: "http" as const, urlTemplate: `http://127.0.0.1:${port}${health}` } } : {}),
    };
    const runtime = ws.runtimeConfig?.workspaceRuntime ?? {};
    const others = (runtime.services ?? []).filter((s) => !isPreview(s, this.previewRe));
    // Variables of the previous preview (never secrets: those are refused above) are kept unless the agent overrides them.
    const prev = previewOf(ws, this.previewRe).config;
    if (prev?.env) service.env = { ...prev.env, ...service.env };
    await this.d.paperclip.json("PATCH", `/projects/${project.id}/workspaces/${ws.id}`, {
      runtimeConfig: { ...(ws.runtimeConfig ?? {}), workspaceRuntime: { ...runtime, services: [service, ...others] } },
    });
    if (this.writeRoute(slug, port)) this.trigger("caddy-reload");
    const started = await this.d.paperclip.json("POST", `/projects/${project.id}/workspaces/${ws.id}/runtime-services/restart`, { serviceIndex: 0 })
      .then(() => true).catch(() => this.d.paperclip.json("POST", `/projects/${project.id}/workspaces/${ws.id}/runtime-services/start`, { serviceIndex: 0 }).then(() => true).catch(() => false));
    return {
      ok: true,
      message: `Preview ${url} ${started ? "is starting" : "is configured (start failed; check the command: devai preview status)"}. Access uses the shared preview password. A new URL starts working within seconds.`,
      data: { url, port, slug },
    };
  }

  private async previewAction(action: "start" | "stop" | "restart", ctx: OpContext): Promise<OpResult> {
    const { project, ws } = await this.projectOf(ctx);
    const idx = previewOf(ws, this.previewRe).index;
    if (idx < 0) throw new OpError("no preview yet; run devai preview ensure --command \"…\" first");
    await this.d.paperclip.json("POST", `/projects/${project.id}/workspaces/${ws.id}/runtime-services/${action}`, { serviceIndex: idx });
    return { ok: true, message: { start: "Preview is starting.", stop: "Preview stopped.", restart: "Preview is restarting with the current code." }[action] };
  }

  private async previewStatus(ctx: OpContext): Promise<OpResult> {
    const { ws } = await this.projectOf(ctx);
    const { config, runtime: svc } = previewOf(ws, this.previewRe);
    if (!config) return { ok: true, message: "No preview configured.", data: { configured: false } };
    const status = svc?.status ?? "stopped";
    const url = svc?.url ?? config.expose?.urlTemplate ?? null;
    const port = svc?.port ?? config.port?.value ?? null;
    return { ok: true, message: `Preview: ${status}${url ? ` · ${url}` : ""}${port ? ` · locally http://127.0.0.1:${port}` : ""}${status === "stopped" ? "; start it with devai preview start" : ""}`, data: { status, url, port } };
  }

  // ---------- security invariants ----------
  /**
   * Every service and job command of a project must go through as-agent; otherwise code from the agent's
   * repository would run as the platform with all its keys. Anything found is rewritten.
   * Also writes Caddy routes for previews configured earlier.
   */
  async reconcile(): Promise<{ fixed: string[] }> {
    const cid = await this.d.companyId();
    const projects = await this.d.paperclip.json<{ id: string; name: string }[]>("GET", `/companies/${cid}/projects`);
    const fixed: string[] = [];
    let reload = false;
    for (const project of projects) {
      const workspaces = await this.d.paperclip.json<Workspace[]>("GET", `/projects/${project.id}/workspaces`).catch(() => [] as Workspace[]);
      for (const ws of workspaces) {
        const rt = ws.runtimeConfig?.workspaceRuntime;
        if (!rt) continue;
        let changed = false;
        const wrap = <T extends { command: string }>(x: T): T => {
          if (isIsolated(x.command)) return x;
          changed = true;
          fixed.push(`${project.name}: ${x.command}`);
          return { ...x, command: isolate(x.command) };
        };
        const services = (rt.services ?? []).map(wrap);
        const jobs = (rt.jobs ?? []).map(wrap);
        if (changed) {
          await this.d.paperclip.json("PATCH", `/projects/${project.id}/workspaces/${ws.id}`, { runtimeConfig: { ...ws.runtimeConfig, workspaceRuntime: { ...rt, services, jobs } } });
        }
        for (const s of services) {
          const m = s.expose?.urlTemplate?.match(this.previewRe);
          if (!m || !s.port?.value) continue;
          const slug = m.groups?.slug ?? slugify(project.name).slice(0, 40);
          if (slug === "art" || (m.groups?.port && Number(m.groups.port) !== s.port.value)) continue;
          reload = this.writeRoute(slug, s.port.value) || reload;
          // A preview configured outside Console is recorded too, so a new one does not take its port.
          this.d.db.prepare("INSERT OR IGNORE INTO kv (key, value, updated_at) VALUES (?, ?, ?)").run(`previews:${project.id}`, JSON.stringify({ slug, port: s.port.value }), Date.now());
        }
      }
    }
    if (reload) this.trigger("caddy-reload");
    // Claude and Codex agents must use the CLI engine, where the `claude`/`codex` command goes through isolation. The ACP
    // engine (Paperclip's default) runs the agent's commands and file operations as the server itself, bypassing isolation
    // and with all its keys.
    const agents = await this.d.paperclip.json<AgentConfig[]>("GET", `/companies/${cid}/agents`).catch(() => [] as AgentConfig[]);
    for (const a of agents) {
      const clean = withoutForeignSettings(a.adapterType, a.adapterConfig ?? {});
      if (clean) {
        await this.d.paperclip.json("PATCH", `/agents/${a.id}`, { adapterConfig: clean, replaceAdapterConfig: true });
        fixed.push(`${a.name}: Claude settings removed`);
        a.adapterConfig = clean;
      }
      if ((a.adapterType !== "claude_local" && a.adapterType !== "codex_local") || (a.adapterConfig ?? {}).engine === "cli") continue;
      await this.d.paperclip.json("PATCH", `/agents/${a.id}`, { adapterConfig: { engine: "cli" } });
      fixed.push(`${a.name}: ${a.adapterType === "codex_local" ? "Codex" : "Claude"} engine → cli`);
    }
    if (fixed.length) this.d.log?.warn(`ops: fixed for isolation: ${fixed.join("; ")}`);
    await this.applySearch(agents);
    return { fixed };
  }

  /** Brings every agent's built-in web search in line with the board's setting; returns the agents changed. */
  async applySearch(list?: AgentConfig[]): Promise<string[]> {
    const agents = list ?? await this.d.paperclip.json<AgentConfig[]>("GET", `/companies/${await this.d.companyId()}/agents`);
    const setting = readNativeSearch(this.d.db);
    const changed: string[] = [];
    for (const a of agents) {
      const patch = searchPatch(a.adapterType, a.adapterConfig, setting);
      if (!patch) continue;
      await this.d.paperclip.json("PATCH", `/agents/${a.id}`, { adapterConfig: patch });
      a.adapterConfig = { ...(a.adapterConfig ?? {}), ...patch };
      changed.push(a.name);
    }
    return changed;
  }

  start() {
    const tick = () => void this.reconcile().catch((e: Error) => this.d.log?.warn("ops reconcile failed:", e.message));
    setTimeout(tick, 15_000).unref();
    setInterval(tick, 10 * 60_000).unref();
    setInterval(() => this.announceHostEvents(), 60_000).unref();
  }

  /** The host restarted a hung Paperclip by itself: tell the board (once per event). */
  announceHostEvents() {
    const seen = Number((this.d.db.prepare("SELECT value FROM kv WHERE key = 'ops:announced-at'").get() as { value: string } | undefined)?.value ?? 0);
    const fresh = this.hostStatus().results.filter((r) => r.action === "paperclip-autoheal" && Date.parse(r.at) > seen);
    if (!fresh.length) return;
    const latest = Math.max(...fresh.map((r) => Date.parse(r.at)));
    this.d.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('ops:announced-at', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(String(latest), Date.now());
    for (const r of fresh) void this.d.notify?.({ title: r.ok ? "Paperclip restarted automatically" : "Paperclip is not responding", body: r.message, url: "/settings/system" });
  }

  removeRoute(slug: string) {
    rmSync(join(this.d.previewsDir, `${slug}.caddy`), { force: true });
    this.trigger("caddy-reload");
  }
}

export class OpError extends Error {}
