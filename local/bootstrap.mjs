// First-run bootstrap, executed inside the paperclip container by `devai-local setup`:
// admin account → first-admin claim → experimental features → board API key → company → company secrets.
// Input (stdin, JSON): { email, password, company: { name, description }, secrets: [{ key, name, value }] }.
// Output (stdout, JSON): { boardKey, companyId }. Safe to rerun: existing account, claim and company are reused.

const BASE = "http://paperclip:3100";
const ORIGIN = BASE; // a trusted origin: an allowed hostname with the listen port

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const cfg = JSON.parse(raw);

function fail(msg) {
  process.stderr.write(`bootstrap: ${msg}\n`);
  process.exit(1);
}

async function call(method, path, { body, cookie, bearer, ok = [] } = {}) {
  const headers = { accept: "application/json", origin: ORIGIN };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok && !ok.includes(res.status)) fail(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, data, cookies: res.headers.getSetCookie() };
}

const sessionCookie = (cookies) => cookies.map((c) => c.split(";")[0]).join("; ");

// 1. Admin account: sign up, or sign in when the account already exists (rerun).
let auth = await call("POST", "/api/auth/sign-up/email", {
  body: { email: cfg.email, password: cfg.password, name: "Board" }, ok: [400, 422],
});
if (auth.status !== 200) {
  auth = await call("POST", "/api/auth/sign-in/email", { body: { email: cfg.email, password: cfg.password }, ok: [401] });
  if (auth.status !== 200) fail("the admin account exists with a different password");
}
const cookie = sessionCookie(auth.cookies);
if (!cookie) fail("no session cookie after sign-in");

// 2. First instance admin. 409 means someone already claimed it: fine only if it is this account.
const claim = await call("POST", "/api/bootstrap/claim", { cookie, ok: [409] });
if (claim.status === 409) {
  const me = await call("GET", "/api/cli-auth/me", { cookie, ok: [401, 403] });
  if (!me.data?.isInstanceAdmin) fail("this Paperclip instance already has another admin");
}

// Paperclip features Console relies on, off by default: agent chats, project workspaces (previews), decisions.
await call("PATCH", "/api/instance/settings/experimental", {
  cookie, body: { enableAgentChat: true, enableIsolatedWorkspaces: true, enableDecisions: true, enableGoalsSidebarLink: true },
});

// 3. Board API key for Console and company sync, without expiry. A key left by an earlier run is revoked.
const KEY_NAME = "DevAI Console";
const old = (await call("GET", "/api/board-api-keys", { cookie })).data ?? [];
for (const k of old) if (k.name === KEY_NAME && !k.revokedAt) await call("DELETE", `/api/board-api-keys/${k.id}`, { cookie });
const key = await call("POST", "/api/board-api-keys", { cookie, body: { name: KEY_NAME, expiresAt: null } });
const boardKey = key.data?.token;
if (!boardKey) fail("no board key in the response");

// 4. The company: reuse the first one, otherwise create it.
const companies = (await call("GET", "/api/companies", { bearer: boardKey })).data ?? [];
const company = companies[0] ?? (await call("POST", "/api/companies", { bearer: boardKey, body: cfg.company })).data;
if (!company?.id) fail("could not create the company");

// 5. Company secrets (for example the Claude subscription token). Existing keys are rotated.
const existing = (await call("GET", `/api/companies/${company.id}/secrets`, { bearer: boardKey })).data;
const list = Array.isArray(existing) ? existing : existing?.items ?? [];
for (const s of cfg.secrets ?? []) {
  const found = list.find((x) => x.key === s.key);
  if (found) await call("POST", `/api/secrets/${found.id}/rotate`, { bearer: boardKey, body: { value: s.value } });
  else await call("POST", `/api/companies/${company.id}/secrets`, { bearer: boardKey, body: { name: s.name, key: s.key, value: s.value } });
}

process.stdout.write(`${JSON.stringify({ boardKey, companyId: company.id })}\n`);
