import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import type { Ops } from "./ops.js";
import type { Paperclip } from "./paperclip.js";
import type { DatabaseSync } from "node:sqlite";
import { SecretError, type SecretsAdmin } from "./secrets-admin.js";
import { NATIVE_SEARCH_DEFAULT, readNativeSearch, searchOf, searchPatch, writeNativeSearch, type NativeSearch } from "./search.js";

// Models and accounts: what the board connects so that agents can work, and which model each agent uses.
//   Claude subscription: the company secret claude_oauth_token, given to every Claude agent as CLAUDE_CODE_OAUTH_TOKEN.
//   ChatGPT subscription (experimental): Codex signed in inside the Paperclip container (device code, run by the host job).
//   GitHub: the company secret github_token (GH_TOKEN, GITHUB_TOKEN) plus GITHUB_OWNER, for the agents the board picks.
//   API providers: keys in providers.env on the host (OpenCode reads them from the Paperclip environment).
// An agent is ready when its model is in the catalog of models its engine can use right now.

export interface Provider { id: string; name: string; env: string; url: string; note?: string; recommended?: boolean }

/** OpenCode providers with the key variable OpenCode reads (models.dev). Any other *_API_KEY works too. */
export const PROVIDERS: Provider[] = [
  { id: "openrouter", name: "OpenRouter", env: "OPENROUTER_API_KEY", url: "https://openrouter.ai/keys", note: "One key for hundreds of models from every major lab", recommended: true },
  { id: "opencode", name: "OpenCode Zen", env: "OPENCODE_API_KEY", url: "https://opencode.ai/auth", note: "Free models work without a key; the key unlocks the paid ones" },
  { id: "anthropic", name: "Anthropic", env: "ANTHROPIC_API_KEY", url: "https://console.anthropic.com/settings/keys", note: "Claude models, paid per token" },
  { id: "openai", name: "OpenAI", env: "OPENAI_API_KEY", url: "https://platform.openai.com/api-keys", note: "GPT models, paid per token; a ChatGPT plan connects above" },
  { id: "google", name: "Google Gemini", env: "GEMINI_API_KEY", url: "https://aistudio.google.com/apikey", note: "Has a free tier" },
  { id: "deepseek", name: "DeepSeek", env: "DEEPSEEK_API_KEY", url: "https://platform.deepseek.com/api_keys", note: "Low prices; also improves web search for agents" },
  { id: "xai", name: "xAI", env: "XAI_API_KEY", url: "https://console.x.ai", note: "Grok models" },
  { id: "mistral", name: "Mistral", env: "MISTRAL_API_KEY", url: "https://console.mistral.ai/api-keys" },
  { id: "moonshotai", name: "Moonshot", env: "MOONSHOT_API_KEY", url: "https://platform.moonshot.ai/console/api-keys", note: "Kimi models" },
  { id: "zai", name: "Z.ai", env: "ZHIPU_API_KEY", url: "https://z.ai/manage-apikey/apikey-list", note: "GLM models" },
  { id: "alibaba", name: "Alibaba Cloud", env: "DASHSCOPE_API_KEY", url: "https://modelstudio.console.alibabacloud.com", note: "Qwen models" },
  { id: "groq", name: "Groq", env: "GROQ_API_KEY", url: "https://console.groq.com/keys", note: "Very fast open models" },
  { id: "fireworks-ai", name: "Fireworks", env: "FIREWORKS_API_KEY", url: "https://fireworks.ai/account/api-keys" },
  { id: "deepinfra", name: "DeepInfra", env: "DEEPINFRA_API_KEY", url: "https://deepinfra.com/dash/api_keys" },
];

/** Keys for agent tools (not models). */
export const TOOL_KEYS: Provider[] = [
  { id: "tavily", name: "Tavily", env: "TAVILY_API_KEY", url: "https://app.tavily.com", note: "One more service for DevAI search; agents search without it too" },
  { id: "pexels", name: "Pexels", env: "PEXELS_API_KEY", url: "https://www.pexels.com/api/", note: "Free stock photos for sites and content" },
  { id: "unsplash", name: "Unsplash", env: "UNSPLASH_ACCESS_KEY", url: "https://unsplash.com/developers", note: "Free stock photos for sites and content" },
];

/** Monthly limit, in cents, for an agent moved from the subscription to a paid model. */
export const PAID_DEFAULT_BUDGET = 1000;
export const CLAUDE_SECRET = "claude_oauth_token";
export const GITHUB_SECRET = "github_token";
const CLAUDE_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
const GITHUB_ENVS = ["GH_TOKEN", "GITHUB_TOKEN"];

export interface CatalogEntry {
  adapter: string; name: string; levels: string[]; key: "variant" | "effort" | "modelReasoningEffort";
  input?: number | null; output?: number | null; subscription?: boolean;
  reasoning?: boolean; toolcall?: boolean; textOnly?: boolean; released?: string | null; context?: number | null; status?: string | null;
}
export type Catalog = Record<string, CatalogEntry>;

export interface AgentLike {
  id: string; name: string; role?: string | null; status?: string;
  adapterType: string; adapterConfig: Record<string, unknown> | null;
}
type EnvValue = string | { type: string; secretId?: string; value?: string };

export function readCatalog(file: string): { generatedAt: string | null; models: Catalog } {
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as { generatedAt?: string; models?: Catalog };
    return { generatedAt: c.generatedAt ?? null, models: c.models ?? {} };
  } catch {
    return { generatedAt: null, models: {} };
  }
}

export function providerOf(model: string): string {
  return model.includes("/") ? model.split("/")[0]! : "anthropic";
}
export function providerName(id: string): string {
  return PROVIDERS.find((p) => p.id === id)?.name ?? id;
}
/** Who provides a catalog model, for people: a subscription or an API provider. */
export function sourceName(id: string, adapter: string): string {
  if (adapter === "claude_local") return "Claude subscription";
  if (adapter === "codex_local") return "ChatGPT subscription";
  return providerName(providerOf(id));
}
const LEVEL_KEY: Record<string, string> = { claude_local: "effort", codex_local: "modelReasoningEffort" };
export const levelKey = (adapter: string) => LEVEL_KEY[adapter] ?? "variant";

const envOf = (a: AgentLike) => ((a.adapterConfig ?? {}).env ?? {}) as Record<string, EnvValue>;
const isRef = (v: EnvValue | undefined): v is { type: string; secretId: string } => typeof v === "object" && v !== null && v.type === "secret_ref" && typeof v.secretId === "string";

export interface Readiness { ready: boolean | null; reason?: string; fix?: "claude" | "chatgpt" | "provider" | "model" }

/** Whether an agent can start a run now, and what to do if not. null: unknown (an engine Console does not manage). */
export function readiness(a: AgentLike, ctx: { catalog: Catalog; providerKeys: Set<string>; claudeSecretId: string | null; chatgpt?: boolean }): Readiness {
  const model = typeof a.adapterConfig?.model === "string" ? a.adapterConfig.model : "";
  if (a.adapterType === "claude_local") {
    const ref = envOf(a)[CLAUDE_ENV];
    if ((isRef(ref) && (!ctx.claudeSecretId || ref.secretId === ctx.claudeSecretId)) || ctx.providerKeys.has("ANTHROPIC_API_KEY")) return { ready: true };
    return { ready: false, reason: "Claude is not connected", fix: "claude" };
  }
  if (a.adapterType === "codex_local") return ctx.chatgpt ? { ready: true } : { ready: false, reason: "ChatGPT is not connected", fix: "chatgpt" };
  if (a.adapterType === "opencode_local") {
    if (!model) return { ready: false, reason: "no model chosen", fix: "model" };
    if (ctx.catalog[model]?.adapter === "opencode_local") return { ready: true };
    // No catalog yet (first minutes after setup): nothing to judge by.
    if (!Object.keys(ctx.catalog).length) return { ready: null };
    const p = PROVIDERS.find((x) => x.id === providerOf(model));
    if (p && !ctx.providerKeys.has(p.env)) return { ready: false, reason: `${p.name} is not connected`, fix: "provider" };
    return { ready: false, reason: `the model ${model} is not available`, fix: "model" };
  }
  return { ready: null };
}

// ---------- model suggestions ----------

export type Tier = "lead" | "builder" | "support";
const TIER_BY_ROLE: Record<string, Tier> = { ceo: "lead", cto: "lead", engineer: "builder", security: "builder", designer: "builder", devops: "builder" };
export function tierOf(a: Pick<AgentLike, "role">): Tier {
  return TIER_BY_ROLE[a.role ?? ""] ?? "support";
}

// Families of the major labs: suggestions prefer them over little-known models with similar prices.
const MAJOR = /(claude|anthropic|gpt|openai|gemini|google|deepseek|grok|x-ai|mistral|kimi|moonshot|qwen|glm|z-ai|big-pickle)/i;
const SPECIAL = /(health|legal|vision|image|video|audio|tts|speech|embed|guard|realtime|transcri|search|ocr|instruct-only)/i;

export interface Suggestion { model: string; adapter: string; level: string | null }

function pickLevel(levels: string[], want: string[]): string | null {
  for (const w of want) if (levels.includes(w)) return w;
  return levels.length ? levels[Math.floor(levels.length / 2)]! : null;
}

/**
 * A starting point the board reviews before applying: a model per tier from what is connected now.
 * Lead roles (CEO, CTO) get a subscription when one is connected (Claude first, then ChatGPT), otherwise the strongest affordable model;
 * builders a strong mid-priced model; support roles an inexpensive capable one. Only free models: the best free one.
 */
export function suggest(agents: AgentLike[], catalog: Catalog, claudeConnected: boolean, chatgptConnected = false): Map<string, Suggestion> {
  const oc = Object.entries(catalog)
    // "~" ids are floating aliases (the model behind them changes without notice): never suggested.
    .filter(([id, m]) => m.adapter === "opencode_local" && !id.includes("~") && m.toolcall !== false && m.textOnly !== false && m.status !== "deprecated" && !SPECIAL.test(id) && !SPECIAL.test(m.name))
    .map(([id, m]) => ({ id, ...m, price: Number(m.output ?? 0), date: Date.parse(m.released ?? "") || 0 }));
  // Recent models only: within eight months of the newest model of the same provider.
  const newest = new Map<string, number>();
  for (const m of oc) newest.set(providerOf(m.id), Math.max(newest.get(providerOf(m.id)) ?? 0, m.date));
  const recent = oc.filter((m) => !m.date || m.date >= (newest.get(providerOf(m.id)) ?? 0) - 240 * 86_400_000);
  const paid = recent.filter((m) => m.price > 0);
  const pool = paid.length ? paid : recent;
  const score = (m: (typeof pool)[number]) => (MAJOR.test(m.id) ? 2 : 0) + (m.reasoning ? 1 : 0);
  const best = (list: typeof pool, key: (m: (typeof pool)[number]) => number) =>
    [...list].sort((a, b) => score(b) - score(a) || key(a) - key(b) || b.date - a.date || a.id.localeCompare(b.id))[0];

  // Free only: everyone gets one free model. Big Pickle is OpenCode's long-standing free model; other free models come
  // and go, and some fail at the provider, so a major lab's newest one is only the fallback.
  const free = oc.find((m) => /big-pickle/.test(m.id) && m.price === 0) ?? best(pool, () => 0);
  const byTier: Record<Tier, (typeof pool)[number] | undefined> = {
    lead: paid.length ? best(paid.filter((m) => m.price <= 30), (m) => -m.price) : free,
    builder: paid.length ? best(paid.filter((m) => m.price <= 30), (m) => Math.abs(Math.log((m.price + 0.1) / 8))) : free,
    // Support roles (QA, research) still verify and reason: an inexpensive capable model, not the cheapest one.
    support: paid.length ? best(paid, (m) => Math.abs(Math.log((m.price + 0.1) / 2))) : free,
  };
  const claude = Object.entries(catalog).filter(([, m]) => m.adapter === "claude_local").map(([id, m]) => ({ id, ...m }));
  // The newest Sonnet: strong enough for planning and review, and it spends the subscription quota slower than Opus.
  const sonnet = claude.filter((m) => /sonnet/.test(m.id)).sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0] ?? claude[0];
  // Codex lists its models newest and strongest first.
  const codex = Object.entries(catalog).filter(([, m]) => m.adapter === "codex_local").map(([id, m]) => ({ id, ...m }))[0];

  const out = new Map<string, Suggestion>();
  for (const a of agents) {
    const tier = tierOf(a);
    if (tier === "lead" && claudeConnected && sonnet) {
      out.set(a.id, { model: sonnet.id, adapter: "claude_local", level: pickLevel(sonnet.levels, ["medium"]) });
      continue;
    }
    if (tier === "lead" && chatgptConnected && codex) {
      out.set(a.id, { model: codex.id, adapter: "codex_local", level: pickLevel(codex.levels, ["medium"]) });
      continue;
    }
    const m = byTier[tier] ?? byTier.builder ?? byTier.support;
    if (!m) continue;
    out.set(a.id, { model: m.id, adapter: "opencode_local", level: pickLevel(m.levels, tier === "support" ? ["low", "minimal", "medium"] : ["high", "medium"]) });
  }
  return out;
}

// ---------- applying a model ----------

const CLAUDE_DEFAULTS = { maxTurnsPerRun: 80, engine: "cli" };
// The CLI engine runs `codex` through the agent isolation (ACP would run it as the server). Codex's own sandbox is off:
// like Claude, the agent is confined by its user, the container and the firewall.
const CODEX_DEFAULTS = { engine: "cli", dangerouslyBypassApprovalsAndSandbox: true };
const ENGINE_DEFAULTS: Record<string, Record<string, unknown>> = { claude_local: CLAUDE_DEFAULTS, codex_local: CODEX_DEFAULTS };

/** The PATCH body that puts an agent on a model, switching the engine when the model belongs to another one. */
export function modelPatch(a: AgentLike, target: Suggestion, claudeSecretId: string | null, search: NativeSearch = NATIVE_SEARCH_DEFAULT): Record<string, unknown> {
  const cfg = a.adapterConfig ?? {};
  const keep = { timeoutSec: cfg.timeoutSec ?? 1800, graceSec: cfg.graceSec ?? 15 };
  const env = { ...envOf(a) };
  if (target.adapter === "claude_local" && claudeSecretId) env[CLAUDE_ENV] = { type: "secret_ref", secretId: claudeSecretId, version: "latest" } as EnvValue;
  if (target.adapter !== "claude_local") delete env[CLAUDE_ENV];
  const key = levelKey(target.adapter);
  if (target.adapter === a.adapterType) {
    const adapterConfig: Record<string, unknown> = { model: target.model, [key]: target.level, env };
    return { adapterConfig };
  }
  const base = { ...(ENGINE_DEFAULTS[target.adapter] ?? {}), ...keep };
  const web = searchPatch(target.adapter, {}, search) ?? {};
  return { adapterType: target.adapter, adapterConfig: { ...base, ...web, model: target.model, ...(target.level ? { [key]: target.level } : {}), env } };
}

// ---------- service ----------

interface Secret { id: string; key: string; name: string; lastRotatedAt?: string | null; updatedAt: string }
export interface ClaudeLogin { status: "starting" | "waiting" | "checking" | "failed"; url?: string | null; expiresAt?: string; message?: string }
export interface ChatgptState { connected: boolean; login: null | { status: "waiting" | "failed"; url?: string | null; code?: string | null; expiresAt?: string; message?: string }; at: string | null }

export class Connections {
  constructor(private d: { paperclip: Paperclip; companyId: () => Promise<string>; secrets: SecretsAdmin; ops: Ops; db: DatabaseSync; catalogFile: string; triggersDir: string; fetch?: typeof fetch }) {}

  private async agents(): Promise<AgentLike[]> {
    const cid = await this.d.companyId();
    const list = await this.d.paperclip.json<AgentLike[]>("GET", `/companies/${cid}/agents`);
    return list.filter((a) => a.status !== "terminated");
  }
  private async secretsList(): Promise<Secret[]> {
    const cid = await this.d.companyId();
    const r = await this.d.paperclip.json<Secret[] | { items: Secret[] }>("GET", `/companies/${cid}/secrets`);
    return Array.isArray(r) ? r : r.items;
  }
  private providerKeys(): { names: string[]; updatedAt: string | null } {
    try { return JSON.parse(readFileSync(join(this.d.triggersDir, "state", "providers.json"), "utf8")); } catch { return { names: [], updatedAt: null }; }
  }
  /** Codex sign-in state, written by the host job: signed in or not, and a sign-in in progress with its code. */
  chatgpt(): ChatgptState {
    try { return JSON.parse(readFileSync(join(this.d.triggersDir, "state", "chatgpt.json"), "utf8")) as ChatgptState; } catch { return { connected: false, login: null, at: null }; }
  }
  /** When the host background job last ran (it writes a heartbeat every few seconds while it runs). */
  hostSeen(): string | null {
    try { return (JSON.parse(readFileSync(join(this.d.triggersDir, "state", "host.json"), "utf8")) as { at?: string }).at ?? null; } catch { return null; }
  }

  /** Claude sign-in in progress (written by the host job): the link to open, or why it failed. */
  // The host job answers a start or a cancel within seconds; until it does, the state it left before is out of date.
  private claudeAsked: { action: "start" | "code" | "cancel"; at: number } | null = null;
  claudeLogin(): ClaudeLogin | null {
    let state: { login: ClaudeLogin | null; at?: string } = { login: null };
    try { state = JSON.parse(readFileSync(join(this.d.triggersDir, "state", "claude.json"), "utf8")) as typeof state; } catch { /* no sign-in yet */ }
    const asked = this.claudeAsked;
    if (asked && Date.now() - asked.at < 120_000 && (!state.at || Date.parse(state.at) < asked.at)) return asked.action === "cancel" ? null : asked.action === "code" ? { ...state.login, status: "checking", message: undefined } : { status: "starting" };
    return state.login;
  }
  /** The token from a finished Claude sign-in, left by the host job: stored as the subscription once, then removed. */
  private async pickUpClaudeToken() {
    const file = join(this.d.triggersDir, "state", "claude-token");
    if (!existsSync(file)) return;
    const token = readFileSync(file, "utf8").trim();
    rmSync(file, { force: true });
    await this.connectClaude(token);
  }

  async status() {
    await this.pickUpClaudeToken().catch(() => undefined);
    const [agents, secrets] = await Promise.all([this.agents(), this.secretsList()]);
    const catalog = readCatalog(this.d.catalogFile);
    const claude = secrets.find((s) => s.key === CLAUDE_SECRET) ?? null;
    const github = secrets.find((s) => s.key === GITHUB_SECRET) ?? null;
    const keys = this.providerKeys();
    const providerKeys = new Set(keys.names);
    const seen = this.hostSeen();
    const githubAgents = agents.filter((a) => GITHUB_ENVS.some((e) => { const v = envOf(a)[e]; return isRef(v) && v.secretId === github?.id; }));
    const owner = githubAgents.map((a) => envOf(a).GITHUB_OWNER).find((v): v is string => typeof v === "string") ?? null;
    const models = Object.values(catalog.models);
    const chatgpt = this.chatgpt();
    return {
      host: { seen, alive: !!seen && Date.now() - Date.parse(seen) < 3 * 60_000 },
      catalog: { generatedAt: catalog.generatedAt, models: models.length, free: Object.entries(catalog.models).some(([id, m]) => m.adapter === "opencode_local" && Number(m.output ?? 0) === 0 && id.startsWith("opencode/")) },
      claude: { connected: !!claude, updatedAt: claude ? claude.lastRotatedAt ?? claude.updatedAt : null, agents: agents.filter((a) => a.adapterType === "claude_local").map((a) => a.name), login: this.claudeLogin() },
      chatgpt: { ...chatgpt, agents: agents.filter((a) => a.adapterType === "codex_local").map((a) => a.name) },
      github: { connected: !!github, updatedAt: github ? github.lastRotatedAt ?? github.updatedAt : null, owner, agentIds: githubAgents.map((a) => a.id) },
      providers: PROVIDERS.map((p) => ({ ...p, connected: providerKeys.has(p.env) })),
      tools: TOOL_KEYS.map((p) => ({ ...p, connected: providerKeys.has(p.env) })),
      search: { ...readNativeSearch(this.d.db), anthropicKey: providerKeys.has("ANTHROPIC_API_KEY") },
      otherKeys: keys.names.filter((n) => n !== "GOOGLE_GENERATIVE_AI_API_KEY" && !PROVIDERS.some((p) => p.env === n) && !TOOL_KEYS.some((p) => p.env === n)),
      keysUpdatedAt: keys.updatedAt,
      agents: agents.map((a) => ({ id: a.id, name: a.name, role: a.role ?? null, tier: tierOf(a), adapterType: a.adapterType, model: typeof a.adapterConfig?.model === "string" ? a.adapterConfig.model : null, search: searchOf(a.adapterType, a.adapterConfig), ...readiness(a, { catalog: catalog.models, providerKeys, claudeSecretId: claude?.id ?? null, chatgpt: chatgpt.connected }) })),
    };
  }

  /** Every model an agent can be put on now, from all engines, plus a suggested model per agent. */
  async teamModels() {
    const [agents, secrets] = await Promise.all([this.agents(), this.secretsList()]);
    const catalog = readCatalog(this.d.catalogFile);
    const claudeConnected = secrets.some((s) => s.key === CLAUDE_SECRET) || this.providerKeys().names.includes("ANTHROPIC_API_KEY");
    const chatgptConnected = this.chatgpt().connected;
    const models = Object.entries(catalog.models)
      .filter(([, m]) => m.adapter === "opencode_local" || (m.adapter === "claude_local" && claudeConnected) || (m.adapter === "codex_local" && chatgptConnected))
      .map(([id, m]) => ({ id, adapter: m.adapter, name: m.name, provider: sourceName(id, m.adapter), levels: m.levels, input: m.input ?? null, output: m.output ?? null, subscription: !!m.subscription, released: m.released ?? null }));
    const sug = suggest(agents, catalog.models, claudeConnected, chatgptConnected);
    return { generatedAt: catalog.generatedAt, models, suggestions: Object.fromEntries(sug) };
  }

  /** Put agents on models (the engine follows the model). */
  async applyModels(items: { agentId: string; model: string; level?: string | null }[]) {
    const [agents, secrets] = await Promise.all([this.agents(), this.secretsList()]);
    const catalog = readCatalog(this.d.catalogFile).models;
    const claudeId = secrets.find((s) => s.key === CLAUDE_SECRET)?.id ?? null;
    const done: string[] = [];
    for (const it of items) {
      const a = agents.find((x) => x.id === it.agentId);
      const m = catalog[it.model];
      if (!a) throw new SecretError("agent not found");
      if (!m) throw new SecretError(`the model ${it.model} is not available; refresh the model list`);
      const level = it.level && m.levels.includes(it.level) ? it.level : m.levels.length ? pickLevel(m.levels, ["medium"]) : null;
      await this.d.paperclip.json("PATCH", `/agents/${a.id}`, modelPatch(a, { model: it.model, adapter: m.adapter, level }, claudeId, readNativeSearch(this.d.db)));
      // An agent that ran on the subscription has no money limit; on a paid model it gets one, changeable on its page.
      const paid = !m.subscription && ((m.input ?? 0) > 0 || (m.output ?? 0) > 0);
      if (paid && !(a as AgentLike & { budgetMonthlyCents?: number }).budgetMonthlyCents) {
        await this.d.paperclip.json("PATCH", `/agents/${a.id}/budgets`, { budgetMonthlyCents: PAID_DEFAULT_BUDGET });
      }
      done.push(a.name);
    }
    return { updated: done };
  }

  // ---------- web search ----------
  /** Turns the built-in search of Claude or Codex agents on or off; the agents follow at once. */
  async setSearch(input: Partial<NativeSearch>) {
    const cur = readNativeSearch(this.d.db);
    const next = { claude: typeof input.claude === "boolean" ? input.claude : cur.claude, codex: typeof input.codex === "boolean" ? input.codex : cur.codex };
    writeNativeSearch(this.d.db, next);
    return { ...next, updated: await this.d.ops.applySearch() };
  }

  // ---------- Claude subscription ----------
  // Sign-in from Console: the host job runs `claude setup-token` in the Paperclip container and reports the link; the
  // board signs in, pastes the code Claude shows, and the token comes back to Console (pickUpClaudeToken).
  claudeLoginStart() { this.requireHost(); this.d.ops.trigger("claude-login"); this.claudeAsked = { action: "start", at: Date.now() }; return { ok: true }; }
  async claudeLoginCode(code: string) {
    const c = code.replace(/\s+/g, "");
    // A token pasted into the code field is what the board meant to connect.
    if (c.startsWith("sk-ant-")) {
      await this.connectClaude(c);
      this.d.ops.trigger("claude-cancel");
      this.claudeAsked = { action: "cancel", at: Date.now() };
      return { ok: true, connected: true };
    }
    this.requireHost();
    if (!/^[A-Za-z0-9#_-]{10,600}$/.test(c)) throw new SecretError("paste the whole code Claude showed after the sign-in");
    this.d.ops.trigger("claude-code", { code: c });
    this.claudeAsked = { action: "code", at: Date.now() };
    return { ok: true };
  }
  claudeLoginCancel() { this.d.ops.trigger("claude-cancel"); this.claudeAsked = { action: "cancel", at: Date.now() }; return { ok: true }; }

  async connectClaude(token: string) {
    const t = token.trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(t)) throw new SecretError("this does not look like a Claude token: run claude setup-token and paste the line that starts with sk-ant-");
    const existing = (await this.secretsList()).find((s) => s.key === CLAUDE_SECRET);
    const agents = (await this.agents()).filter((a) => a.adapterType === "claude_local").map((a) => a.id);
    if (existing) {
      await this.d.secrets.rotate(existing.id, t);
      await this.d.secrets.bindMany(existing.id, [CLAUDE_ENV], agents);
    } else {
      await this.d.secrets.create({ name: "Claude subscription", key: CLAUDE_ENV, storeKey: CLAUDE_SECRET, value: t, description: "Token from claude setup-token", agentIds: agents });
    }
    return { agents: agents.length };
  }
  async disconnectClaude() {
    const existing = (await this.secretsList()).find((s) => s.key === CLAUDE_SECRET);
    if (!existing) return;
    await this.d.secrets.bindMany(existing.id, [CLAUDE_ENV], []);
    await this.d.paperclip.json("DELETE", `/secrets/${existing.id}`);
  }

  // ---------- ChatGPT subscription (experimental) ----------
  // The host job runs the sign-in; Console asks for it and shows the link and code from chatgpt.json.
  chatgptLogin() {
    this.requireHost();
    this.d.ops.trigger("chatgpt-login");
  }
  chatgptCancel() {
    this.d.ops.trigger("chatgpt-cancel");
  }
  chatgptLogout() {
    this.requireHost();
    this.d.ops.trigger("chatgpt-logout");
  }
  private requireHost() {
    const seen = this.hostSeen();
    if (!seen || Date.now() - Date.parse(seen) > 3 * 60_000) throw new SecretError("the DevAI background job is not running, so this cannot be done now; run devai-local install in a terminal");
  }

  // ---------- GitHub ----------
  async connectGithub(input: { token?: string; owner?: string; agentIds: string[] }) {
    const existing = (await this.secretsList()).find((s) => s.key === GITHUB_SECRET);
    let owner = (input.owner ?? "").trim();
    const token = (input.token ?? "").trim();
    if (!token && !existing) throw new SecretError("enter a GitHub token");
    if (token) {
      const login = await this.githubLogin(token);
      if (!owner) owner = login;
    }
    if (owner && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) throw new SecretError("the owner must be a GitHub user or organization name");
    let id = existing?.id;
    if (existing && token) await this.d.secrets.rotate(existing.id, token);
    if (!id) id = await this.d.secrets.create({ name: "GitHub", key: "GH_TOKEN", storeKey: GITHUB_SECRET, value: token, description: "Repositories of company projects", agentIds: [] });
    await this.d.secrets.bindMany(id, GITHUB_ENVS, input.agentIds, owner ? { GITHUB_OWNER: owner } : undefined);
    return { owner: owner || null };
  }
  async disconnectGithub() {
    const existing = (await this.secretsList()).find((s) => s.key === GITHUB_SECRET);
    if (!existing) return;
    await this.d.secrets.bindMany(existing.id, GITHUB_ENVS, [], { GITHUB_OWNER: "" });
    await this.d.paperclip.json("DELETE", `/secrets/${existing.id}`);
  }
  private async githubLogin(token: string): Promise<string> {
    const f = this.d.fetch ?? fetch;
    const r = await f("https://api.github.com/user", { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "DevAI" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!r) throw new SecretError("GitHub did not answer; check the internet connection and try again");
    if (r.status === 401) throw new SecretError("GitHub rejected this token");
    if (!r.ok) throw new SecretError(`GitHub answered ${r.status}`);
    return ((await r.json()) as { login: string }).login;
  }
}

export function registerConnections(app: Hono, c: Connections) {
  const fail = (e: unknown) => ({ error: (e as Error).message, known: e instanceof SecretError });
  const run = async (fn: () => Promise<unknown>) => {
    try { return { status: 200 as const, body: (await fn()) ?? { ok: true } }; } catch (e) { const f = fail(e); return { status: f.known ? (422 as const) : (500 as const), body: f }; }
  };
  app.get("/api/setup", async (ctx) => ctx.json(await c.status()));
  app.get("/api/team/models", async (ctx) => ctx.json(await c.teamModels()));
  app.post("/api/team/models", async (ctx) => {
    const b = (await ctx.req.json().catch(() => null)) as { items?: { agentId: string; model: string; level?: string | null }[] } | null;
    const r = await run(() => c.applyModels(Array.isArray(b?.items) ? b.items : []));
    return ctx.json(r.body, r.status);
  });
  app.put("/api/connections/search", async (ctx) => {
    const b = (await ctx.req.json().catch(() => null)) as Partial<NativeSearch> | null;
    const r = await run(() => c.setSearch(b ?? {}));
    return ctx.json(r.body, r.status);
  });
  app.put("/api/connections/claude", async (ctx) => {
    const b = (await ctx.req.json().catch(() => null)) as { token?: string } | null;
    const r = await run(() => c.connectClaude(String(b?.token ?? "")));
    return ctx.json(r.body, r.status);
  });
  app.post("/api/connections/claude/login", async (ctx) => { const r = await run(async () => c.claudeLoginStart()); return ctx.json(r.body, r.status); });
  app.post("/api/connections/claude/code", async (ctx) => {
    const b = (await ctx.req.json().catch(() => null)) as { code?: unknown } | null;
    const r = await run(async () => c.claudeLoginCode(String(b?.code ?? "")));
    return ctx.json(r.body, r.status);
  });
  app.post("/api/connections/claude/cancel", async (ctx) => { const r = await run(async () => c.claudeLoginCancel()); return ctx.json(r.body, r.status); });
  app.delete("/api/connections/claude", async (ctx) => { const r = await run(() => c.disconnectClaude()); return ctx.json(r.body, r.status); });
  app.post("/api/connections/chatgpt", async (ctx) => { const r = await run(async () => c.chatgptLogin()); return ctx.json(r.body, r.status); });
  app.post("/api/connections/chatgpt/cancel", async (ctx) => { const r = await run(async () => c.chatgptCancel()); return ctx.json(r.body, r.status); });
  app.delete("/api/connections/chatgpt", async (ctx) => { const r = await run(async () => c.chatgptLogout()); return ctx.json(r.body, r.status); });
  app.put("/api/connections/github", async (ctx) => {
    const b = (await ctx.req.json().catch(() => null)) as { token?: string; owner?: string; agentIds?: string[] } | null;
    const r = await run(() => c.connectGithub({ token: b?.token, owner: b?.owner, agentIds: Array.isArray(b?.agentIds) ? b.agentIds.map(String) : [] }));
    return ctx.json(r.body, r.status);
  });
  app.delete("/api/connections/github", async (ctx) => { const r = await run(() => c.disconnectGithub()); return ctx.json(r.body, r.status); });
}
