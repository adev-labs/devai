import { createHash } from "node:crypto";

// Agents call Console with their run token (PAPERCLIP_API_KEY, a short-lived JWT Paperclip issues per run).
// Console does not trust it on its own: it asks Paperclip whose token it is. An agent cannot impersonate
// another one, and the token expires with the run.
export interface AgentIdentity { id: string; name: string; companyId: string; role: string }

const cache = new Map<string, { agent: AgentIdentity; until: number }>();

export function agentVerifier(paperclipUrl: string) {
  return async (authorization: string | undefined): Promise<AgentIdentity | null> => {
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token || token.length > 4096) return null;
    const key = createHash("sha256").update(token).digest("hex");
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.agent;
    const res = await fetch(`${paperclipUrl.replace(/\/$/, "")}/api/agents/me`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!res?.ok) return null;
    const a = (await res.json().catch(() => null)) as { id?: string; name?: string; companyId?: string; role?: string } | null;
    if (!a?.id || !a.companyId) return null;
    const agent = { id: a.id, name: a.name ?? "Agent", companyId: a.companyId, role: a.role ?? "" };
    cache.set(key, { agent, until: Date.now() + 60_000 });
    if (cache.size > 500) for (const [k, v] of cache) if (v.until < Date.now()) cache.delete(k);
    return agent;
  };
}
