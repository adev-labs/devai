import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { LoginLimiter, Sessions } from "../src/auth.js";
import { openDb } from "../src/db.js";
import { EventHub } from "../src/events.js";
import { isAllowed, Paperclip, PaperclipError } from "../src/paperclip.js";
import { hashPassword, verifyPassword } from "../src/password.js";

const ORIGIN = "http://localhost:8420";

async function makeApp(companyId: () => Promise<string> = async () => "company-1") {
  const db = openDb(mkdtempSync(join(tmpdir(), "console-test-")));
  const hash = await hashPassword("correct horse battery");
  const calls: string[] = [];
  const paperclip = new Paperclip("http://paperclip.invalid", () => "board-key");
  // Stub the network: the proxy must not go out in tests.
  (paperclip as unknown as { proxy: Paperclip["proxy"] }).proxy = async (c, path) => {
    if (!isAllowed(c.req.method, path)) return c.json({ error: "not_allowed" }, 403);
    calls.push(`${c.req.method} ${path}`);
    return c.json({ proxied: path });
  };
  const app = createApp({
    auth: { sessions: new Sessions(db, 30), limiter: new LoginLimiter(3), passwordHash: () => hash, secureCookies: true, days: 30 },
    paperclip,
    events: new EventHub(paperclip, async () => "company-1"),
    allowedOrigins: [ORIGIN],
    webDist: "/nonexistent",
    companyId,
    db,
  });
  return { app, calls };
}

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
  body: JSON.stringify(body),
});

test("password: the hash verifies, a wrong password does not", async () => {
  const h = await hashPassword("correct horse battery");
  assert.ok(await verifyPassword("correct horse battery", h));
  assert.ok(!(await verifyPassword("wrong", h)));
  assert.ok(!(await verifyPassword("x", "garbage")));
});

test("the API is closed without a session and open after login", async () => {
  const { app } = await makeApp();
  assert.equal((await app.request("/api/bootstrap")).status, 401);
  const res = await app.request("/api/auth/login", post({ password: "correct horse battery" }));
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie") ?? "";
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /Secure/i);
  assert.match(cookie, /SameSite=Lax/i);
  const session = cookie.split(";")[0]!;
  const ok = await app.request("/api/bootstrap", { headers: { cookie: session } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { companyId: "company-1", eventsConnected: false, realtime: false });
});

test("wrong password → 401, after a series → 429 lock", async () => {
  const { app } = await makeApp();
  for (let i = 0; i < 3; i++) {
    assert.equal((await app.request("/api/auth/login", post({ password: "nope" }, { "x-forwarded-for": "1.2.3.4" }))).status, 401);
  }
  const locked = await app.request("/api/auth/login", post({ password: "correct horse battery" }, { "x-forwarded-for": "1.2.3.4" }));
  assert.equal(locked.status, 429);
  // another address is not locked
  assert.equal((await app.request("/api/auth/login", post({ password: "correct horse battery" }, { "x-forwarded-for": "5.6.7.8" }))).status, 200);
});

test("a state-changing request from a foreign Origin is refused even with a session", async () => {
  const { app } = await makeApp();
  const res = await app.request("/api/auth/login", post({ password: "correct horse battery" }));
  const session = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  const evil = await app.request("/api/pc/issues/abc/comments", post({ body: "hi" }, { cookie: session, origin: "https://evil.example" }));
  assert.equal(evil.status, 403);
  const noOrigin = await app.request("/api/pc/issues/abc/comments", { method: "POST", headers: { cookie: session } });
  assert.equal(noOrigin.status, 403);
  const good = await app.request("/api/pc/issues/abc/comments", post({ body: "hi" }, { cookie: session }));
  assert.equal(good.status, 200);
});

test("logout ends the session", async () => {
  const { app } = await makeApp();
  const res = await app.request("/api/auth/login", post({ password: "correct horse battery" }));
  const session = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  assert.equal((await app.request("/api/auth/logout", post({}, { cookie: session }))).status, 200);
  assert.equal((await app.request("/api/bootstrap", { headers: { cookie: session } })).status, 401);
});

test("allowlist of Paperclip requests", () => {
  assert.ok(isAllowed("GET", "/companies/c1/issues"));
  assert.ok(isAllowed("POST", "/issues/i1/comments"));
  assert.ok(isAllowed("DELETE", "/issues/i1"));
  assert.ok(isAllowed("POST", "/approvals/a1/reject"));
  assert.ok(isAllowed("POST", "/agents/a1/pause"));
  assert.ok(isAllowed("GET", "/heartbeat-runs/r1/events"));
  // closed: instance, secret values, deleting agents, access, path traversal
  assert.ok(!isAllowed("POST", "/instance/database-backups"));
  assert.ok(!isAllowed("POST", "/agents/me/secrets/github_token/value"));
  assert.ok(!isAllowed("DELETE", "/agents/a1"));
  assert.ok(!isAllowed("GET", "/companies/c1/invites"));
  assert.ok(!isAllowed("GET", "/companies/c1/../../instance"));
  assert.ok(!isAllowed("POST", "/issues/i1/admin/force-release"));
  // skills are read-only through the proxy: standards are edited via /api/knowledge, PERMISSIONS.md by the Console server
  assert.ok(isAllowed("GET", "/companies/c1/skills/s1/files"));
  assert.ok(!isAllowed("PATCH", "/companies/c1/skills/s1/files"));
  assert.ok(isAllowed("POST", "/secrets/x1/rotate"));
  assert.ok(!isAllowed("GET", "/secrets/x1/usage"));
});

test("polling: the first snapshot is silent, then only changes", () => {
  const hub = new EventHub(new Paperclip("http://x.invalid", () => "k"), async () => "c1");
  const got: string[] = [];
  hub.subscribe((e) => got.push(`${e.type}:${JSON.stringify(e.payload)}`));
  hub.diff([{ id: "a1", entityType: "issue" }], [{ id: "r1", status: "running", agentId: "g1" }], [{ id: "g1", name: "A", status: "running" }]);
  assert.equal(got.length, 0);
  hub.diff(
    [{ id: "a2", entityType: "approval" }, { id: "a1", entityType: "issue" }],
    [{ id: "r1", status: "succeeded", agentId: "g1" }, { id: "r2", status: "queued", agentId: "g2" }],
    [{ id: "g1", name: "A", status: "idle" }],
  );
  assert.deepEqual(got.map((g) => g.split(":")[0]), ["activity.logged", "heartbeat.run.status", "heartbeat.run.queued", "agent.status"]);
  hub.diff([{ id: "a2" }, { id: "a1" }], [{ id: "r1", status: "succeeded", agentId: "g1" }], null);
  assert.equal(got.length, 4);
});

test("Console storage: only known namespaces, after login", async () => {
  const { app } = await makeApp();
  assert.equal((await app.request("/api/meta/topics")).status, 401);
  const res = await app.request("/api/auth/login", post({ password: "correct horse battery" }));
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  const put = (path: string, value: unknown) => app.request(path, { method: "PUT", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ value }) });
  assert.equal((await put("/api/meta/topics/abc", "Landing")).status, 200);
  assert.equal((await put("/api/meta/secrets/x", "nope")).status, 400);
  const got = await (await app.request("/api/meta/topics", { headers: { cookie } })).json();
  assert.deepEqual(got, { abc: "Landing" });
});

test("password change and standing permissions", async () => {
  const { registerFeatures, effectivePasswordHash } = await import("../src/features.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "console-feat-")));
  const fileHash = await hashPassword("correct horse battery");
  const passwordHash = effectivePasswordHash(db, () => fileHash);
  const sessions = new Sessions(db, 30);
  const paperclip = new Paperclip("http://paperclip.invalid", () => "k");
  const patched: unknown[] = [];
  (paperclip as unknown as { json: Paperclip["json"] }).json = (async (method: string, path: string, body?: unknown) => {
    if (method === "GET" && path.endsWith("/skills")) return [{ id: "s1", slug: "devai-playbook" }];
    if (method === "PATCH") { patched.push(body); return {}; }
    return {};
  }) as Paperclip["json"];
  const deps = { db, paperclip, sessions, companyId: async () => "c1", passwordHash, backupsDir: "/nonexistent", triggersDir: mkdtempSync(join(tmpdir(), "trg-")), catalogFile: "/nonexistent.json", publicOrigin: ORIGIN };
  const app = createApp({
    auth: { sessions, limiter: new LoginLimiter(), passwordHash, secureCookies: true, days: 30 },
    paperclip, events: new EventHub(paperclip, async () => "c1"), allowedOrigins: [ORIGIN], webDist: "/nonexistent", companyId: async () => "c1", db,
    extend: (a) => registerFeatures(a, deps),
  });
  const login = async (pw: string) => (await app.request("/api/auth/login", post({ password: pw }, { "x-forwarded-for": Math.random().toString() })));
  const s1 = ((await login("correct horse battery")).headers.get("set-cookie") ?? "").split(";")[0]!;
  const s2 = ((await login("correct horse battery")).headers.get("set-cookie") ?? "").split(";")[0]!;
  // without the correct current password: refused
  assert.equal((await app.request("/api/auth/password", post({ current: "nope", next: "a new long password" }, { cookie: s1 }))).status, 403);
  assert.equal((await app.request("/api/auth/password", post({ current: "correct horse battery", next: "a new long password" }, { cookie: s1 }))).status, 200);
  assert.equal((await login("correct horse battery")).status, 401);
  assert.equal((await login("a new long password")).status, 200);
  // other sessions are ended, the current one stays
  assert.equal((await app.request("/api/bootstrap", { headers: { cookie: s2 } })).status, 401);
  assert.equal((await app.request("/api/bootstrap", { headers: { cookie: s1 } })).status, 200);
  // standing permissions: money, keys, hiring are refused; ordinary ones are published to PERMISSIONS.md
  assert.equal((await app.request("/api/standing", post({ what: "Pay for hosting up to $20" }, { cookie: s1 }))).status, 422);
  assert.equal((await app.request("/api/standing", post({ what: "Create API keys for services" }, { cookie: s1 }))).status, 422);
  for (const what of ["Pay for hosting", "Pay for a domain", "Buy subscriptions up to 5$", "Spend up to 10 USD", "Hire agents", "Delete old issues", "Post on my behalf in Telegram", "Create access tokens", "Remove stale branches", "Store passwords in the repo"]) {
    assert.equal((await app.request("/api/standing", post({ what }, { cookie: s1 }))).status, 422, what);
  }
  for (const what of ["Sign up for free services", "Start previews without asking", "Create test tickets in Jira", "Share progress in the team channel"]) {
    assert.equal((await app.request("/api/standing", post({ what }, { cookie: s1 }))).status, 200, what);
  }
  const ok = await app.request("/api/standing", post({ what: "Sign up for free form services", limits: "no card", projectName: "Landing" }, { cookie: s1 }));
  assert.equal(ok.status, 200);
  const last = patched[patched.length - 1] as { path: string; content: string };
  assert.equal(last.path, "PERMISSIONS.md");
  assert.match(last.content, /Sign up for free form services/);
});

test("password reset from the host: replaces a password changed in Console and ends every session", async () => {
  const { effectivePasswordHash, resetPassword } = await import("../src/features.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "console-reset-")));
  const fileHash = await hashPassword("password from setup");
  const passwordHash = effectivePasswordHash(db, () => fileHash);
  const sessions = new Sessions(db, 30);
  const app = createApp({
    auth: { sessions, limiter: new LoginLimiter(), passwordHash, secureCookies: true, days: 30 },
    paperclip: new Paperclip("http://paperclip.invalid", () => "k"), events: new EventHub(new Paperclip("http://paperclip.invalid", () => "k"), async () => "c1"),
    allowedOrigins: [ORIGIN], webDist: "/nonexistent", companyId: async () => "c1", db,
  });
  const login = async (pw: string) => (await app.request("/api/auth/login", post({ password: pw }, { "x-forwarded-for": Math.random().toString() })));
  resetPassword(db, await hashPassword("password changed in Console"));
  const s1 = ((await login("password changed in Console")).headers.get("set-cookie") ?? "").split(";")[0]!;
  resetPassword(db, await hashPassword("password after reset"));
  assert.equal((await login("password changed in Console")).status, 401);
  assert.equal((await login("password from setup")).status, 401);
  assert.equal((await login("password after reset")).status, 200);
  assert.equal(sessions.valid(s1.split("=")[1]), false);
});

test("deferred delete: run by the server, can be cancelled, survives a restart", async () => {
  const { Deferred } = await import("../src/deferred.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "def-")));
  const calls: string[] = [];
  const pcStub = new Paperclip("http://x.invalid", () => "k");
  (pcStub as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string) => { calls.push(`${m} ${p}`); return m === "GET" ? [] : {}; }) as Paperclip["json"];
  const d1 = new Deferred(db, pcStub, async () => "c1", { warn() {} });
  const a = d1.schedule({ kind: "delete-chat", issueId: "chat1" }, "chat", 50);
  const b = d1.schedule({ kind: "delete-issue", issueId: "iss1" }, "issue", 50);
  assert.equal(d1.cancel(b.id), true);
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(calls.includes("DELETE /issues/chat1"));
  assert.ok(!calls.includes("DELETE /issues/iss1"));
  assert.equal(d1.list().length, 0);
  // "restart": the request is in the database and a new instance completes it
  const c = d1.schedule({ kind: "delete-project", projectId: "p1" }, "project", 60_000);
  db.prepare("UPDATE kv SET value = ? WHERE key = ?").run(JSON.stringify({ ...c, runAt: Date.now() - 1 }), `deferred:${c.id}`);
  const d2 = new Deferred(db, pcStub, async () => "c1", { warn() {} });
  d2.resume();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(calls.includes("DELETE /projects/p1"));
  void a;
});

test("deleting an issue: sub-issues first (deepest first), then the issue itself", async () => {
  const { Deferred } = await import("../src/deferred.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "def2-")));
  const deleted: string[] = [];
  const issues = [
    { id: "root", parentId: null }, { id: "kid", parentId: "root" }, { id: "grand", parentId: "kid" }, { id: "other", parentId: null },
  ];
  const pcStub = new Paperclip("http://x.invalid", () => "k");
  (pcStub as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string) => {
    if (m === "GET" && p === "/companies/c1/issues") return issues;
    if (m === "DELETE") deleted.push(p);
    return m === "GET" ? [] : {};
  }) as Paperclip["json"];
  const d = new Deferred(db, pcStub, async () => "c1", { warn() {} });
  d.schedule({ kind: "delete-issue", issueId: "root" }, "issue", 10);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(deleted, ["/issues/grand", "/issues/kid", "/issues/root"]);
});

test("standing permissions: an expired one leaves PERMISSIONS.md without editing the list", async () => {
  const { sweepExpiredStanding } = await import("../src/features.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "stand-")));
  const paperclip = new Paperclip("http://paperclip.invalid", () => "k");
  const patched: { content: string }[] = [];
  (paperclip as unknown as { json: Paperclip["json"] }).json = (async (method: string, path: string, body?: unknown) => {
    if (method === "GET" && path.endsWith("/skills")) return [{ id: "s1", slug: "devai-playbook" }];
    if (method === "PATCH") patched.push(body as { content: string });
    return {};
  }) as Paperclip["json"];
  const item = (id: string, until: string | null) => ({ id, what: id, limits: "", projectId: null, projectName: null, until, createdAt: "2026-01-01T00:00:00Z" });
  db.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('standing:list', ?, 0)").run(JSON.stringify([item("perm-old", "2020-01-01"), item("perm-live", null)]));
  const deps = { db, paperclip, companyId: async () => "c1" } as unknown as Parameters<typeof sweepExpiredStanding>[0];
  assert.equal(await sweepExpiredStanding(deps), 1);
  assert.match(patched[0]!.content, /perm-live/);
  assert.doesNotMatch(patched[0]!.content, /perm-old/);
  assert.equal(await sweepExpiredStanding(deps), 0); // second run publishes nothing
  assert.equal(patched.length, 1);
});

test("deleting a project: its issues first (sub-issues first), other issues untouched", async () => {
  const { Deferred } = await import("../src/deferred.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "def3-")));
  const deleted: string[] = [];
  const issues = [
    { id: "a", parentId: null, projectId: "p1" }, { id: "a1", parentId: "a", projectId: "p1" }, { id: "b", parentId: null, projectId: "p2" },
  ];
  const pcStub = new Paperclip("http://x.invalid", () => "k");
  (pcStub as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string) => {
    if (m === "GET" && p === "/companies/c1/issues") return issues;
    if (m === "DELETE") deleted.push(p);
    return m === "GET" ? [] : {};
  }) as Paperclip["json"];
  const d = new Deferred(db, pcStub, async () => "c1", { warn() {} });
  d.schedule({ kind: "delete-project", projectId: "p1" }, "project", 10);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(deleted, ["/issues/a1", "/issues/a", "/projects/p1"]);
});

test("push for an agent reply: only an agent comment in a chat, with text and a link to the chat", async () => {
  const { startChatReplyPush } = await import("../src/features.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "push-")));
  const calls: string[] = [];
  const paperclip = new Paperclip("http://paperclip.invalid", () => "k");
  (paperclip as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string) => {
    calls.push(`${m} ${p}`);
    if (p === "/companies/c1/chats") return [{ id: "chat1", conversationAgentId: "ceo" }];
    if (p === "/companies/c1/agents") return [{ id: "ceo", name: "CEO" }];
    if (p.startsWith("/issues/chat1/comments/")) return { body: "**Done.** The plan is in the issue" };
    return {};
  }) as Paperclip["json"];
  const listeners: ((e: { type: string; payload?: Record<string, unknown> }) => void)[] = [];
  const events = { subscribe: (fn: (typeof listeners)[number]) => { listeners.push(fn); return () => {}; } };
  const deps = { db, paperclip, companyId: async () => "c1" } as unknown as Parameters<typeof startChatReplyPush>[0];
  startChatReplyPush(deps, events, () => true);
  const emit = (payload: Record<string, unknown>) => listeners.forEach((l) => l({ type: "activity.logged", payload }));
  emit({ action: "issue.comment_added", actorType: "agent", entityId: "task9", agentId: "eng", details: { commentId: "x" } }); // an issue, not a chat
  emit({ action: "issue.comment_added", actorType: "user", entityId: "chat1", details: { commentId: "y" } }); // my own comment
  emit({ action: "issue.comment_added", actorType: "agent", entityId: "chat1", agentId: "ceo", details: { commentId: "c7" } });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(calls.includes("GET /issues/chat1/comments/c7"));
  assert.ok(!calls.some((c) => c.includes("/comments/x") || c.includes("/comments/y")));
});

test("lessons: issue prefixes are stripped, violations inside the text are only reported", async () => {
  const { stripTaskPrefixes, lintLessons } = await import("../src/lessons.js");
  const src = [
    "# LESSONS — CEO",
    "- 2026-10-14 [DEV-2](/DEV/issues/DEV-2) Create dependent tasks blocked.",
    "- [DEV-38/41] Verify reports at the source.",
    "- 2026-10-16 DEV-5: commit early.",
    "- **Kill the process you started.** When a smoke test runs a server → kill its PID. Why: npm leaves the child. (seen 2×, last 2026-10-14)",
  ].join("\n");
  const { text, stripped } = stripTaskPrefixes(src);
  assert.equal(stripped, 3);
  assert.match(text, /^# LESSONS — CEO\n<!-- lessons:/);
  assert.match(text, /\n- Create dependent tasks blocked\.\n- Verify reports at the source\.\n- commit early\.\n/);
  assert.equal(stripTaskPrefixes(text).text, text); // second run: unchanged
  const issues = lintLessons(["- **Rule.** In DEV-41 the key was missing on Atlas, see commit 0de8322 in src/web/routes.js.", "- Ελέγχετε τις αναφορές στην πηγή.", "- **Good rule.** When X → Y. Why: Z. (seen 1×, last 2026-10-16)"].join("\n"), ["Atlas"]);
  assert.deepEqual(issues.map((i) => i.reasons), [["issue number", "commit hash", "file path", "project \"atlas\""], ["not in English", "not in rule format"]]);
});

test("unhandled errors answer JSON: Paperclip's own message, or that it is not responding", async () => {
  const cases: [Error, number, RegExp][] = [
    [new PaperclipError(422, "Budget must be positive", "PATCH", "/x", "{}"), 422, /Budget must be positive/],
    [new PaperclipError(500, "", "GET", "/x", ""), 502, /Paperclip answered 500/],
    [new TypeError("fetch failed"), 503, /not responding/],
    [new Error("boom"), 500, /details are in its log/],
  ];
  for (const [err, status, text] of cases) {
    const { app } = await makeApp(async () => { throw err; });
    const login = await app.request("/api/auth/login", post({ password: "correct horse battery" }));
    const session = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const original = console.error;
    console.error = () => {};
    const res = await Promise.resolve(app.request("/api/bootstrap", { headers: { cookie: session } })).finally(() => { console.error = original; });
    assert.equal(res.status, status);
    assert.match(((await res.json()) as { error: string }).error, text);
  }
});

test("knowledge: only the text of a company standard is edited, its front matter is kept", async () => {
  const { registerFeatures } = await import("../src/features.js");
  const db = openDb(mkdtempSync(join(tmpdir(), "console-know-")));
  const fileHash = await hashPassword("correct horse battery");
  const sessions = new Sessions(db, 30);
  const paperclip = new Paperclip("http://paperclip.invalid", () => "k");
  const patched: { path: string; content: string }[] = [];
  let live = "---\nname: devai-qa\n---\n\nOld text\n";
  (paperclip as unknown as { json: Paperclip["json"] }).json = (async (method: string, path: string, body?: unknown) => {
    if (method === "GET" && path.endsWith("/skills")) return [{ id: "11111111-1111-4111-8111-111111111111", slug: "devai-qa" }, { id: "22222222-2222-4222-8222-222222222222", slug: "other" }];
    if (method === "GET" && path.includes("/files")) return { content: live };
    if (method === "PATCH") { const b = body as { path: string; content: string }; patched.push(b); live = b.content; }
    return {};
  }) as Paperclip["json"];
  const deps = { db, paperclip, sessions, companyId: async () => "c1", passwordHash: () => fileHash, backupsDir: "/nonexistent", triggersDir: mkdtempSync(join(tmpdir(), "trg-")), catalogFile: "/nonexistent.json", publicOrigin: ORIGIN };
  const app = createApp({
    auth: { sessions, limiter: new LoginLimiter(), passwordHash: () => fileHash, secureCookies: true, days: 30 },
    paperclip, events: new EventHub(paperclip, async () => "c1"), allowedOrigins: [ORIGIN], webDist: "/nonexistent", companyId: async () => "c1", db,
    extend: (a) => registerFeatures(a, deps),
  });
  const cookie = ((await app.request("/api/auth/login", post({ password: "correct horse battery" }))).headers.get("set-cookie") ?? "").split(";")[0]!;
  const put = (id: string, b: unknown) => app.request(`/api/knowledge/${id}`, { method: "PUT", headers: { "content-type": "application/json", origin: ORIGIN, cookie }, body: JSON.stringify(b) });
  assert.equal((await put("11111111-1111-4111-8111-111111111111", { body: "New text", base: "Old text\n" })).status, 200);
  assert.deepEqual(patched[0], { path: "SKILL.md", content: "---\nname: devai-qa\n---\n\nNew text\n" });
  // edited meanwhile, not a company standard, empty text: refused
  assert.equal((await put("11111111-1111-4111-8111-111111111111", { body: "Another", base: "Old text\n" })).status, 409);
  assert.equal((await put("22222222-2222-4222-8222-222222222222", { body: "x", base: "" })).status, 404);
  assert.equal((await put("11111111-1111-4111-8111-111111111111", { body: "  ", base: "New text\n" })).status, 422);
  assert.equal(patched.length, 1);
});
