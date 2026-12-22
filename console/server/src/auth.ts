import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { verifyPassword } from "./password.js";

export const SESSION_COOKIE = "dc_session";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function clientIp(c: Context): string {
  // Console is reached only through Caddy, which sets X-Forwarded-For to the client address.
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

// Login throttling per client IP: 5 failures within 15 minutes lock it for 15 minutes.
export class LoginLimiter {
  private byIp = new Map<string, { fails: number; windowStart: number; lockedUntil: number }>();
  constructor(private maxFails = 5, private windowMs = 15 * 60_000, private lockMs = 15 * 60_000) {}

  lockedFor(ip: string, now = Date.now()): number {
    const e = this.byIp.get(ip);
    return e && e.lockedUntil > now ? e.lockedUntil - now : 0;
  }
  fail(ip: string, now = Date.now()) {
    const e = this.byIp.get(ip);
    if (!e || now - e.windowStart > this.windowMs) {
      this.byIp.set(ip, { fails: 1, windowStart: now, lockedUntil: 0 });
      return;
    }
    e.fails += 1;
    if (e.fails >= this.maxFails) e.lockedUntil = now + this.lockMs;
  }
  success(ip: string) {
    this.byIp.delete(ip);
  }
}

export class Sessions {
  constructor(private db: DatabaseSync, private days: number) {}

  create(userAgent: string): string {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.db
      .prepare("INSERT INTO sessions (token_hash, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?)")
      .run(sha256(token), now, now + this.days * 86_400_000, now, userAgent.slice(0, 200));
    return token;
  }
  valid(token: string | undefined): boolean {
    if (!token) return false;
    const row = this.db.prepare("SELECT expires_at, last_seen_at FROM sessions WHERE token_hash = ?").get(sha256(token)) as
      | { expires_at: number; last_seen_at: number }
      | undefined;
    const now = Date.now();
    if (!row || row.expires_at < now) return false;
    if (now - row.last_seen_at > 60_000) {
      this.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(now, sha256(token));
    }
    return true;
  }
  revoke(token: string | undefined) {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }
  revokeOthers(token: string) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash <> ?").run(sha256(token));
  }
  list(current?: string) {
    const cur = current ? sha256(current) : "";
    return (this.db.prepare("SELECT token_hash, created_at, last_seen_at, user_agent FROM sessions WHERE expires_at > ? ORDER BY last_seen_at DESC").all(Date.now()) as {
      token_hash: string; created_at: number; last_seen_at: number; user_agent: string;
    }[]).map((r) => ({ id: r.token_hash.slice(0, 12), createdAt: r.created_at, lastSeenAt: r.last_seen_at, userAgent: r.user_agent, current: r.token_hash === cur }));
  }
  revokeById(idPrefix: string) {
    if (/^[0-9a-f]{12}$/.test(idPrefix)) this.db.prepare("DELETE FROM sessions WHERE substr(token_hash, 1, 12) = ?").run(idPrefix);
  }
}

export interface AuthDeps {
  sessions: Sessions;
  limiter: LoginLimiter;
  passwordHash: () => string;
  secureCookies: boolean;
  days: number;
}

export async function login(c: Context, deps: AuthDeps) {
  const ip = clientIp(c);
  const locked = deps.limiter.lockedFor(ip);
  if (locked) return c.json({ error: "too_many_attempts", retryAfterSec: Math.ceil(locked / 1000) }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { password?: unknown };
  const password = typeof body.password === "string" ? body.password : "";
  const ok = password.length > 0 && password.length <= 256 && (await verifyPassword(password, deps.passwordHash()));
  if (!ok) {
    deps.limiter.fail(ip);
    await new Promise((r) => setTimeout(r, 400));
    return c.json({ error: "invalid_password" }, 401);
  }
  deps.limiter.success(ip);
  const token = deps.sessions.create(c.req.header("user-agent") ?? "");
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true, secure: deps.secureCookies, sameSite: "Lax", path: "/", maxAge: deps.days * 86_400,
  });
  return c.json({ ok: true });
}

export function logout(c: Context, deps: AuthDeps) {
  deps.sessions.revoke(getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

// Every /api/* route except login needs a session; state-changing requests also need an allowed Origin.
export function requireSession(deps: AuthDeps, allowedOrigins: string[]): MiddlewareHandler {
  return async (c, next) => {
    if (!SAFE.has(c.req.method)) {
      const origin = c.req.header("origin");
      if (!origin || !allowedOrigins.includes(origin)) return c.json({ error: "bad_origin" }, 403);
    }
    if (!deps.sessions.valid(getCookie(c, SESSION_COOKIE))) return c.json({ error: "unauthorized" }, 401);
    await next();
  };
}
