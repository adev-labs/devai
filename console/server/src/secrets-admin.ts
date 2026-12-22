import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Paperclip } from "./paperclip.js";
import type { Ops } from "./ops.js";

// Keys and access, managed from Console without editing files on the host.
//   Agent keys (GitHub, Stripe, the Claude token…) live in Paperclip's encrypted store; the agent receives a
//   key as an environment variable through a secret_ref in its configuration.
//   Model keys (DeepSeek, Gemini, Tavily…) are needed by the Paperclip server itself and live in providers.env
//   on the host; Console hands over a new value as a request, and the host writes it and recreates the container.

interface Secret { id: string; name: string; key: string; description?: string | null; latestVersion: number; updatedAt: string; lastRotatedAt: string | null }
interface Agent { id: string; name: string; adapterConfig: Record<string, unknown> | null }
type EnvValue = string | { type: "secret_ref"; secretId: string; version?: string } | { type: string };

const KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
// Names that agent isolation (/opt/agent-isolation/as-agent) strips from the environment are the server's own
// secrets. An agent key under such a name would never reach the agent, so these names are refused.
const RESERVED_RE = /^(BETTER_AUTH_.*|.*JWT_SECRET.*|.*SIGNING_SECRET.*|.*SIGNING_KEY.*|DATABASE_.*|POSTGRES_.*|PG.*PASS.*|PAPERCLIP_.*|.*MASTER_KEY.*)$/;
/** null if the name is fine, otherwise an explanation for the board or the agent. */
export function envNameProblem(name: string): string | null {
  if (!KEY_RE.test(name)) return "the variable name must use uppercase Latin letters, digits and _, for example STRIPE_API_KEY";
  if (RESERVED_RE.test(name)) return `${name} is reserved by the Paperclip server and would not reach the agent; prefix it with the app name, for example APP_${name.replace(/^PAPERCLIP_/, "")}`;
  return null;
}
export const PROVIDER_KEY_RE = /^[A-Z][A-Z0-9_]*_(API_KEY|ACCESS_KEY)$/;

export class SecretsAdmin {
  constructor(private d: { paperclip: Paperclip; companyId: () => Promise<string>; ops: Ops; triggersDir: string }) {}

  private async list(): Promise<Secret[]> {
    const cid = await this.d.companyId();
    const r = await this.d.paperclip.json<Secret[] | { items: Secret[] }>("GET", `/companies/${cid}/secrets`);
    return Array.isArray(r) ? r : r.items;
  }
  private async agents(): Promise<Agent[]> {
    const cid = await this.d.companyId();
    return this.d.paperclip.json<Agent[]>("GET", `/companies/${cid}/agents`);
  }

  /** Keys, plus which agents use them and under which variable name. */
  async overview() {
    const [secrets, agents] = await Promise.all([this.list(), this.agents()]);
    const bindings = new Map<string, { agentId: string; agentName: string; env: string }[]>();
    for (const a of agents) {
      const env = ((a.adapterConfig ?? {}).env ?? {}) as Record<string, EnvValue>;
      for (const [name, v] of Object.entries(env)) {
        if (typeof v === "object" && v && v.type === "secret_ref" && "secretId" in v) {
          bindings.set(v.secretId, [...(bindings.get(v.secretId) ?? []), { agentId: a.id, agentName: a.name, env: name }]);
        }
      }
    }
    return {
      secrets: secrets.map((s) => ({ id: s.id, name: s.name, key: s.key, description: s.description ?? null, version: s.latestVersion, updatedAt: s.lastRotatedAt ?? s.updatedAt, bindings: bindings.get(s.id) ?? [] })),
      providers: this.providerStatus(),
    };
  }

  /** Names (no values) of the model keys on the host; the host writes this file (devai-local ops). */
  providerStatus(): { names: string[]; updatedAt: string | null } {
    try {
      return JSON.parse(readFileSync(join(this.d.triggersDir, "state", "providers.json"), "utf8")) as { names: string[]; updatedAt: string | null };
    } catch {
      return { names: [], updatedAt: null };
    }
  }

  async create(input: { name: string; key: string; value: string; description?: string; agentIds: string[]; env?: string; storeKey?: string }) {
    const key = input.key.trim().toUpperCase();
    const problem = envNameProblem(key);
    if (problem) throw new SecretError(problem);
    if (!input.value.trim()) throw new SecretError("empty value");
    const cid = await this.d.companyId();
    const created = await this.d.paperclip.json<{ id: string }>("POST", `/companies/${cid}/secrets`, {
      name: input.name.trim().slice(0, 120) || key, key: (input.storeKey ?? key).toLowerCase(), value: input.value.trim(), description: input.description?.slice(0, 500) || undefined,
    });
    await this.bind(created.id, input.env?.trim().toUpperCase() || key, input.agentIds);
    return created.id;
  }

  /**
   * Bind the key to these agents under every name in `envs` (and unbind it from the others). Plain values in `plain`
   * (for example GITHUB_OWNER) follow the same agents.
   */
  async bindMany(secretId: string, envs: string[], agentIds: string[], plain?: Record<string, string>) {
    for (const e of envs) { const problem = envNameProblem(e); if (problem) throw new SecretError(problem); }
    for (const a of await this.agents()) {
      const cfg = a.adapterConfig ?? {};
      const cur = { ...((cfg.env ?? {}) as Record<string, EnvValue>) };
      const before = JSON.stringify(cur);
      const want = agentIds.includes(a.id);
      for (const [name, v] of Object.entries(cur)) {
        const isThis = typeof v === "object" && v && v.type === "secret_ref" && "secretId" in v && v.secretId === secretId;
        if (isThis && (!want || !envs.includes(name))) delete cur[name];
      }
      for (const k of Object.keys(plain ?? {})) if (!want || !plain![k]) delete cur[k];
      if (want) {
        for (const e of envs) cur[e] = { type: "secret_ref", secretId, version: "latest" };
        for (const [k, v] of Object.entries(plain ?? {})) if (v) cur[k] = v;
      }
      if (JSON.stringify(cur) !== before) await this.d.paperclip.json("PATCH", `/agents/${a.id}`, { adapterConfig: { ...cfg, env: cur } });
    }
  }

  /** Bind the key to these agents as variable `env` (and unbind it from the others). */
  async bind(secretId: string, env: string, agentIds: string[]) {
    const problem = envNameProblem(env);
    if (problem) throw new SecretError(problem);
    for (const a of await this.agents()) {
      const cfg = a.adapterConfig ?? {};
      const cur = { ...((cfg.env ?? {}) as Record<string, EnvValue>) };
      const want = agentIds.includes(a.id);
      let changed = false;
      for (const [name, v] of Object.entries(cur)) {
        const isThis = typeof v === "object" && v && v.type === "secret_ref" && "secretId" in v && v.secretId === secretId;
        if (isThis && (!want || name !== env)) { delete cur[name]; changed = true; }
      }
      if (want && !(typeof cur[env] === "object" && (cur[env] as { secretId?: string }).secretId === secretId)) {
        cur[env] = { type: "secret_ref", secretId, version: "latest" };
        changed = true;
      }
      if (changed) await this.d.paperclip.json("PATCH", `/agents/${a.id}`, { adapterConfig: { ...cfg, env: cur } });
    }
  }

  async rotate(secretId: string, value: string) {
    if (!value.trim()) throw new SecretError("empty value");
    await this.d.paperclip.json("POST", `/secrets/${secretId}/rotate`, { value: value.trim() });
  }

  async remove(secretId: string) {
    const ov = await this.overview();
    const s = ov.secrets.find((x) => x.id === secretId);
    if (!s) throw new SecretError("key not found");
    if (s.bindings.length) throw new SecretError(`the key is in use by ${s.bindings.map((b) => b.agentName).join(", ")}; unbind it first`);
    await this.d.paperclip.json("DELETE", `/secrets/${secretId}`);
  }

  /** A key requested by an agent: rotate it if the agent already has that variable, otherwise create it. */
  async upsertForAgent(input: { agentId: string; key: string; name: string; value: string; description?: string }) {
    const agent = (await this.agents()).find((a) => a.id === input.agentId);
    if (!agent) throw new SecretError("agent not found");
    const v = ((agent.adapterConfig ?? {}).env as Record<string, EnvValue> | undefined)?.[input.key];
    if (typeof v === "object" && v && v.type === "secret_ref" && "secretId" in v) {
      await this.rotate(v.secretId, input.value);
      return v.secretId;
    }
    // The store key is unique per company, so the same variable of different agents gets separate entries.
    return this.create({ name: input.name, key: input.key, value: input.value, description: input.description, agentIds: [input.agentId], storeKey: `${input.key}_${input.agentId.slice(0, 8)}` });
  }

  /** Model key (DeepSeek/Gemini/Tavily…): a request to the host to write providers.env and recreate Paperclip. */
  setProviderKey(name: string, value: string) {
    if (!PROVIDER_KEY_RE.test(name)) throw new SecretError("the name must end with _API_KEY or _ACCESS_KEY, for example DEEPSEEK_API_KEY");
    if (!value.trim() || /[\n\r]/.test(value)) throw new SecretError("the value must be a single line");
    this.d.ops.trigger("provider-key", { name, value: value.trim() });
  }

  removeProviderKey(name: string) {
    if (!PROVIDER_KEY_RE.test(name)) throw new SecretError("unknown key name");
    this.d.ops.trigger("provider-key", { name, remove: true });
  }
}

export class SecretError extends Error {}
