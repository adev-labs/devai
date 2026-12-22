import type { Hono } from "hono";
import type { AgentIdentity } from "./agent-auth.js";
import type { Paperclip } from "./paperclip.js";
import { ArtifactError, type Artifacts, type ArtifactFile, type ArtifactKind } from "./artifacts.js";
import type { Ops } from "./ops.js";
import { RequestError, type AgentRequests } from "./requests.js";

// API for agents (the devai command inside the Paperclip container). Auth is the agent's run token, which
// Console verifies with Paperclip. An agent has no rights beyond what is listed here.
export function registerAgentApi(app: Hono, d: {
  verify: (authorization: string | undefined) => Promise<AgentIdentity | null>;
  paperclip: Paperclip; companyId: () => Promise<string>;
  artifacts: Artifacts; ops: Ops; requests: AgentRequests;
}) {
  // Only from inside the docker network: a request through Caddy (from outside) carries X-Forwarded-For, so this API "does not exist" there.
  app.use("/api/agent/*", async (c, next) => {
    if (c.req.header("x-forwarded-for") || c.req.header("x-forwarded-host")) return c.json({ error: "not found" }, 404);
    await next();
  });
  const auth = async (authorization: string | undefined) => {
    const agent = await d.verify(authorization);
    if (!agent || agent.companyId !== (await d.companyId())) return null;
    return agent;
  };
  // The issue the agent works from must belong to our company, otherwise it is refused.
  const issueOf = async (raw: unknown): Promise<string | null> => {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id) return null;
    const issue = await d.paperclip.json<{ id: string; companyId: string }>("GET", `/issues/${encodeURIComponent(id)}`).catch(() => null);
    return issue && issue.companyId === (await d.companyId()) ? issue.id : null;
  };

  app.get("/api/agent/whoami", async (c) => {
    const agent = await auth(c.req.header("authorization"));
    return agent ? c.json(agent) : c.json({ error: "unauthorized" }, 401);
  });

  app.get("/api/agent/ops", async (c) => {
    if (!(await auth(c.req.header("authorization")))) return c.json({ error: "unauthorized" }, 401);
    return c.json(d.ops.catalog());
  });

  app.post("/api/agent/ops", async (c) => {
    const agent = await auth(c.req.header("authorization"));
    if (!agent) return c.json({ error: "unauthorized" }, 401);
    const b = (await c.req.json().catch(() => null)) as { action?: string; params?: Record<string, unknown>; why?: string; issue?: string } | null;
    try {
      const issueId = await issueOf(b?.issue ?? c.req.header("x-paperclip-task"));
      const r = await d.requests.requestOp({ agentId: agent.id, agentName: agent.name, issueId }, String(b?.action ?? ""), (b?.params ?? {}) as Record<string, unknown>, String(b?.why ?? ""));
      return c.json(r, r.status === "failed" ? 422 : 200);
    } catch (e) {
      return c.json({ error: (e as Error).message }, e instanceof RequestError ? 422 : 500);
    }
  });

  app.post("/api/agent/secret-request", async (c) => {
    const agent = await auth(c.req.header("authorization"));
    if (!agent) return c.json({ error: "unauthorized" }, 401);
    const b = (await c.req.json().catch(() => null)) as { key?: string; title?: string; why?: string; how?: string; issue?: string } | null;
    try {
      const issueId = await issueOf(b?.issue ?? c.req.header("x-paperclip-task"));
      return c.json(await d.requests.requestSecret({ agentId: agent.id, agentName: agent.name, issueId }, { key: String(b?.key ?? ""), title: b?.title, why: String(b?.why ?? ""), how: b?.how }));
    } catch (e) {
      return c.json({ error: (e as Error).message }, e instanceof RequestError ? 422 : 500);
    }
  });

  app.post("/api/agent/artifacts", async (c) => {
    const agent = await auth(c.req.header("authorization"));
    if (!agent) return c.json({ error: "unauthorized" }, 401);
    const form = await c.req.parseBody({ all: true }).catch(() => null);
    if (!form) return c.json({ error: "expected multipart/form-data" }, 400);
    const str = (k: string) => (typeof form[k] === "string" ? (form[k] as string) : undefined);
    const raw = form.file;
    const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
    // Relative paths come in a separate "paths" field (multipart parsers may cut a file name down to its base name).
    let paths: unknown = null;
    try { paths = JSON.parse(str("paths") ?? "null"); } catch { /* missing: use the file names */ }
    const files: ArtifactFile[] = await Promise.all(list.map(async (f, i) => ({
      path: Array.isArray(paths) && typeof paths[i] === "string" ? (paths[i] as string) : f.name,
      data: new Uint8Array(await f.arrayBuffer()),
    })));
    const kind = str("kind");
    try {
      const issueId = await issueOf(str("issue") ?? c.req.header("x-paperclip-task"));
      if (!issueId) return c.json({ error: "an issue is required: run from an issue or pass --issue" }, 422);
      const r = await d.artifacts.publish({
        agentId: agent.id, issueId, title: str("title") ?? "", slug: str("slug"), entry: str("entry"), note: str("note"), files,
        kind: kind && ["page", "diagram", "gallery", "doc"].includes(kind) ? (kind as ArtifactKind) : undefined,
      });
      return c.json(r);
    } catch (e) {
      return c.json({ error: (e as Error).message }, e instanceof ArtifactError ? 422 : 500);
    }
  });
}
