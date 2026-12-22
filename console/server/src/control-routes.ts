import type { Hono } from "hono";
import type { Ops } from "./ops.js";
import { RequestError, type AgentRequests, type RequestRow } from "./requests.js";
import { SecretError, type SecretsAdmin } from "./secrets-admin.js";

// Board routes (Console session): keys and access, agent requests, the ops catalog.
export function registerControlRoutes(app: Hono, d: { secrets: SecretsAdmin; requests: AgentRequests; ops: Ops }) {
  const fail = (e: unknown) => ({ error: (e as Error).message, known: e instanceof SecretError || e instanceof RequestError });
  const view = (r: RequestRow) => ({ ...r, payload: JSON.parse(r.payload) as unknown });

  app.get("/api/keys", async (c) => c.json(await d.secrets.overview()));
  app.post("/api/keys", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { name?: string; key?: string; value?: string; description?: string; agentIds?: string[] } | null;
    try {
      return c.json({ id: await d.secrets.create({ name: String(b?.name ?? ""), key: String(b?.key ?? ""), value: String(b?.value ?? ""), description: b?.description, agentIds: b?.agentIds ?? [] }) });
    } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.put("/api/keys/:id/bindings", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { env?: string; agentIds?: string[] } | null;
    try { await d.secrets.bind(c.req.param("id"), String(b?.env ?? ""), b?.agentIds ?? []); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.post("/api/keys/:id/rotate", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { value?: string } | null;
    try { await d.secrets.rotate(c.req.param("id"), String(b?.value ?? "")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.delete("/api/keys/:id", async (c) => {
    try { await d.secrets.remove(c.req.param("id")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.post("/api/provider-keys", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { name?: string; value?: string } | null;
    try { d.secrets.setProviderKey(String(b?.name ?? ""), String(b?.value ?? "")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });

  app.delete("/api/provider-keys/:name", (c) => {
    try { d.secrets.removeProviderKey(c.req.param("name")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });

  app.get("/api/requests", (c) => c.json({ pending: d.requests.pending().map(view), recent: d.requests.recent().map(view) }));
  app.post("/api/requests/:id/fulfil", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { value?: string } | null;
    try { await d.requests.fulfilSecret(c.req.param("id"), String(b?.value ?? "")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.post("/api/requests/:id/approve", async (c) => {
    try { await d.requests.approveOp(c.req.param("id")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.post("/api/requests/:id/reject", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { reason?: string } | null;
    try { await d.requests.reject(c.req.param("id"), String(b?.reason ?? "")); return c.json({ ok: true }); } catch (e) { const f = fail(e); return c.json(f, f.known ? 422 : 500); }
  });
  app.get("/api/ops/catalog", (c) => c.json(d.ops.catalog()));
  app.get("/api/ops/status", async (c) => c.json({ host: d.ops.hostStatus(), previews: await d.ops.previews() }));
  // Board buttons in Settings → System.
  app.post("/api/ops/restart-paperclip", (c) => { d.ops.trigger("paperclip-restart", { reason: "board, Console" }); return c.json({ ok: true }); });
  // Shared preview password: the host hashes it (bcrypt) and reloads Caddy; the plain value is not stored.
  app.post("/api/ops/preview-password", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { password?: string } | null;
    const pw = String(b?.password ?? "");
    if (pw.length < 10 || /[\n\r]/.test(pw)) return c.json({ error: "the password must be at least 10 characters, on one line" }, 422);
    d.ops.trigger("preview-password", { password: pw });
    return c.json({ ok: true });
  });
  app.post("/api/ops/reload-previews", async (c) => { const r = await d.ops.reconcile(); d.ops.trigger("caddy-reload"); return c.json({ ok: true, fixed: r.fixed }); });
}
