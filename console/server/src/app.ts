import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { login, logout, requireSession, type AuthDeps } from "./auth.js";
import type { DatabaseSync } from "node:sqlite";
import type { EventHub } from "./events.js";
import { PaperclipError, type Paperclip } from "./paperclip.js";

export interface AppDeps {
  auth: AuthDeps;
  paperclip: Paperclip;
  events: EventHub;
  allowedOrigins: string[];
  webDist: string;
  companyId: () => Promise<string>;
  db: DatabaseSync;
  /** Extra /api routes, registered before the catch-all 404. */
  extend?: (app: Hono) => void;
  /** Routes without a Console session (the agent API), registered before the login check. */
  extendPublic?: (app: Hono) => void;
  /** Separate origin for artifacts: every request for this Host goes to handle. */
  art?: { host: string; origin: string; handle: (c: Context) => Promise<Response> };
}

export function createApp(d: AppDeps) {
  const app = new Hono();

  // Errors a route did not handle: Paperclip's own answer when it gave one, otherwise a plain explanation.
  app.onError((err, c) => {
    if (err instanceof PaperclipError) return c.json({ error: err.detail || `Paperclip answered ${err.status}` }, err.status >= 500 ? 502 : (err.status as 400));
    console.error(`${c.req.method} ${c.req.path}:`, err);
    const unreachable = err.name === "TimeoutError" || (err instanceof TypeError && err.message === "fetch failed");
    return c.json({ error: unreachable ? "Paperclip is not responding; it may be restarting. Try again in a minute." : "Console could not complete the request; the details are in its log." }, unreachable ? 503 : 500);
  });

  // Artifact origin: no Console API, no SPA, no cookies; only files behind a signed link.
  if (d.art) {
    const art = d.art;
    app.use("*", async (c, next) => {
      if ((c.req.header("host") ?? "").split(":")[0] === art.host) return art.handle(c);
      await next();
    });
  }

  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: d.art ? ["'self'", "data:", "blob:", d.art.origin] : ["'self'", "data:", "blob:"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameSrc: d.art ? ["'self'", d.art.origin] : ["'self'"],
        mediaSrc: ["'self'", "blob:"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
      },
      referrerPolicy: "same-origin",
      permissionsPolicy: { microphone: ["self"], camera: ["self"], geolocation: [] },
    }),
  );

  app.get("/api/health", (c) => c.json({ ok: true, events: d.events.connected, realtime: d.events.wsConnected }));
  app.post("/api/auth/login", (c) => login(c, d.auth));
  d.extendPublic?.(app);

  app.use("/api/*", requireSession(d.auth, d.allowedOrigins));
  app.post("/api/auth/logout", (c) => logout(c, d.auth));
  app.get("/api/auth/me", (c) => c.json({ ok: true }));

  app.get("/api/bootstrap", async (c) => {
    const companyId = await d.companyId();
    return c.json({ companyId, eventsConnected: d.events.connected, realtime: d.events.wsConnected });
  });

  // Live Paperclip events → browser (SSE). A comment every 15 s keeps the connection open through proxies.
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: string[] = [];
      let wake: (() => void) | null = null;
      const unsubscribe = d.events.subscribe((e) => {
        queue.push(JSON.stringify(e));
        wake?.();
      });
      stream.onAbort(() => {
        unsubscribe();
        wake?.();
      });
      await stream.writeSSE({ event: "hello", data: JSON.stringify({ connected: d.events.connected, realtime: d.events.wsConnected }) });
      while (!stream.aborted) {
        if (!queue.length) {
          await new Promise<void>((r) => {
            const timer = setTimeout(r, 15_000);
            wake = () => { clearTimeout(timer); r(); };
          });
          wake = null;
          if (!queue.length && !stream.aborted) await stream.write(": ping\n\n");
          continue;
        }
        await stream.writeSSE({ event: "live", data: queue.shift()! });
      }
      unsubscribe();
    }),
  );

  // Console data Paperclip does not keep: chat topic names, standing approvals, view settings,
  // when a chat was last read (shared between phone and desktop for unread counts).
  const NS = new Set(["topics", "standing", "prefs", "seen"]);
  app.get("/api/meta/:ns", (c) => {
    const ns = c.req.param("ns");
    if (!NS.has(ns)) return c.json({ error: "bad_namespace" }, 400);
    const rows = d.db.prepare("SELECT key, value FROM kv WHERE key LIKE ?").all(`${ns}:%`) as { key: string; value: string }[];
    return c.json(Object.fromEntries(rows.map((r) => [r.key.slice(ns.length + 1), JSON.parse(r.value) as unknown])));
  });
  app.put("/api/meta/:ns/:key", async (c) => {
    const ns = c.req.param("ns");
    const key = c.req.param("key");
    if (!NS.has(ns) || key.length > 200) return c.json({ error: "bad_key" }, 400);
    const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
    const value = JSON.stringify(body?.value ?? null);
    if (value.length > 20_000) return c.json({ error: "too_large" }, 413);
    d.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(`${ns}:${key}`, value, Date.now());
    return c.json({ ok: true });
  });
  app.delete("/api/meta/:ns/:key", (c) => {
    const ns = c.req.param("ns");
    if (!NS.has(ns)) return c.json({ error: "bad_namespace" }, 400);
    d.db.prepare("DELETE FROM kv WHERE key = ?").run(`${ns}:${c.req.param("key")}`);
    return c.json({ ok: true });
  });

  d.extend?.(app);
  app.all("/api/pc/*", (c) => d.paperclip.proxy(c, c.req.path.slice("/api/pc".length)));
  app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  // UI: hashed assets with a long cache, everything else → index.html (SPA).
  if (existsSync(d.webDist)) {
    const index = readFileSync(join(d.webDist, "index.html"), "utf8");
    app.use("/assets/*", async (c, next) => {
      await next();
      c.header("cache-control", "public, max-age=31536000, immutable");
    });
    app.use("*", serveStatic({ root: d.webDist }));
    app.get("*", (c) => {
      c.header("cache-control", "no-cache");
      return c.html(index);
    });
  }

  return app;
}
