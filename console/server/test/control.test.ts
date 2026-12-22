import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { openDb } from "../src/db.js";
import { Paperclip } from "../src/paperclip.js";
import { Artifacts, safePath, detectKind, serveArt } from "../src/artifacts.js";
import { Ops, AS_AGENT, isolate, isIsolated, parsePortRange, withoutForeignSettings } from "../src/ops.js";
import { SecretsAdmin } from "../src/secrets-admin.js";
import { AgentRequests } from "../src/requests.js";
import { registerAgentApi } from "../src/agent-api.js";

// Fake Paperclip: records calls and answers minimally.
function fakePaperclip(state: Record<string, unknown> = {}) {
  const calls: { m: string; p: string; b?: unknown }[] = [];
  const pc = new Paperclip("http://x.invalid", () => "k");
  (pc as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string, b?: unknown) => {
    calls.push({ m, p, b });
    if (m === "GET" && /^\/issues\/[^/]+$/.test(p)) return { id: p.split("/")[2], companyId: "c1", projectId: "p1", identifier: "DEV-9" };
    if (m === "GET" && p === "/projects/p1") return { id: "p1", name: "Shop", urlKey: "shop" };
    if (m === "GET" && p === "/projects/p1/workspaces") return state.workspaces ?? [{ id: "w1", cwd: "/paperclip/workspaces/shop", isPrimary: true, runtimeConfig: { workspaceRuntime: { services: [], jobs: [{ name: "Tests", command: "npm test" }] } } }];
    if (m === "GET" && p === "/companies/c1/projects") return [{ id: "p1", name: "Shop" }];
    if (m === "GET" && p === "/companies/c1/agents") return state.agents ?? [{ id: "a1", name: "Engineer", adapterType: "opencode_local", adapterConfig: { env: {} } }, { id: "ceo", name: "CEO", adapterType: "claude_local", adapterConfig: { model: "x" } }, { id: "cto", name: "CTO", adapterType: "claude_local", adapterConfig: { engine: "cli" } }];
    if (m === "GET" && p === "/companies/c1/secrets") return [];
    if (m === "POST" && /\/interactions$/.test(p)) return { id: "int1" };
    if (m === "POST" && p === "/companies/c1/secrets") return { id: "s1" };
    if (m === "POST" && /\/comments$/.test(p)) return { id: "cm1" };
    return {};
  }) as Paperclip["json"];
  return { pc, calls };
}

test("artifacts: paths, versions, signatures, bridge, comments", async () => {
  assert.equal(safePath("../etc/passwd"), null);
  assert.equal(safePath("/abs"), null);
  assert.equal(safePath("a/../../b"), null);
  assert.equal(safePath("assets/app.js"), "assets/app.js");
  assert.equal(detectKind("flow.mmd", ["flow.mmd"]), "diagram");
  assert.equal(detectKind("a.png", ["a.png", "b.jpg"]), "gallery");
  assert.equal(detectKind("index.html", ["index.html", "a.css"]), "page");

  const db = openDb(mkdtempSync(join(tmpdir(), "art-")));
  const { pc, calls } = fakePaperclip();
  const a = new Artifacts({ db, paperclip: pc, dir: mkdtempSync(join(tmpdir(), "artf-")), artOrigin: "https://art.x", consoleOrigin: "https://a.x" });
  const enc = new TextEncoder();
  const r1 = await a.publish({ agentId: "a1", issueId: "i1", title: "Home", files: [{ path: "index.html", data: enc.encode("<html><body><h1>Hi</h1></body></html>") }, { path: "a.css", data: enc.encode("h1{}") }] });
  const r2 = await a.publish({ agentId: "a1", issueId: "i1", title: "Home", files: [{ path: "index.html", data: enc.encode("<html><body>v2</body></html>") }] });
  assert.equal(r1.id, r2.id);
  assert.deepEqual([r1.version, r2.version], [1, 2]);
  assert.equal(calls.filter((c) => c.p === "/issues/i1/work-products").length, 1, "one link per artifact in the issue");
  await assert.rejects(a.publish({ agentId: "a1", issueId: "i1", title: "x", files: [{ path: "../x", data: enc.encode("") }] }));

  // served behind a signed link with the bridge injected; refused without a signature
  const url = new URL(a.rawUrl(r1.id, 1, "index.html"));
  const app = new Hono();
  app.get("*", (c) => serveArt(c, a, "https://a.x"));
  const ok = await app.request(url.pathname);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /<h1>Hi<\/h1><script src="\/_bridge.js"><\/script><\/body>/);
  assert.match(ok.headers.get("content-security-policy") ?? "", /frame-ancestors https:\/\/a\.x/);
  assert.equal((await app.request(`/r/${r1.id}/1/123.bad/index.html`)).status, 403);
  // an absolute asset path is resolved by the page's Referer
  const css = await app.request("/a.css", { headers: { referer: url.href } });
  assert.equal(await css.text(), "h1{}");

  // a board comment goes to the issue
  await a.addComment({ artifactId: r1.id, version: 1, body: "Make the button bigger", anchor: { label: "Buy", selector: "#buy" } });
  const posted = calls.filter((c) => c.p === "/issues/i1/comments");
  assert.equal(posted.length, 1);
  assert.match(String((posted[0]!.b as { body: string }).body), /Buy.*#buy[\s\S]*> Make the button bigger/);
});

test("ops: isolated preview, Caddy route, unwrapped commands get fixed", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "ops-")));
  const { pc, calls } = fakePaperclip();
  const triggers = mkdtempSync(join(tmpdir(), "trg-"));
  const previews = mkdtempSync(join(tmpdir(), "prv-"));
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: triggers, previewsDir: previews });
  const r = await ops.actions["preview.ensure"]!.run({ command: "npm start", health: "/healthz" }, { agentId: "a1", agentName: "Engineer", issueId: "i1" });
  assert.equal(r.data?.url, "http://127.0.0.1:4101");
  const patch = calls.find((c) => c.m === "PATCH" && c.p === "/projects/p1/workspaces/w1")!.b as { runtimeConfig: { workspaceRuntime: { services: { command: string; env: Record<string, string> }[] } } };
  assert.equal(patch.runtimeConfig.workspaceRuntime.services[0]!.command, `${AS_AGENT} sh -c 'npm start'`);
  // a secret in the command is not expanded by the outer shell; anything after the wrapper is not "isolated"
  assert.equal(isolate("echo 'a' $X"), `${AS_AGENT} sh -c 'echo '\\''a'\\'' $X'`);
  assert.ok(isIsolated(isolate("a'b")));
  assert.ok(!isIsolated(`${AS_AGENT} true; evil`));
  assert.ok(!isIsolated(`${AS_AGENT} sh -c 'x' $(evil)`));
  assert.equal(patch.runtimeConfig.workspaceRuntime.services[0]!.env.PORT, "4101");
  assert.equal(readFileSync(join(previews, "shop.caddy"), "utf8"), "http://127.0.0.1:4101 {\n\timport preview paperclip:4101\n}\n");
  assert.ok(readdirSync(triggers).some((f) => /^\d{13}-caddy-reload-/.test(f)));
  await assert.rejects(ops.actions["preview.ensure"]!.run({ command: "npm start", env: { API_TOKEN: "x" } }, { agentId: "a1", agentName: "E", issueId: "i1" }), /secrets/);
  // an unwrapped project job is rewritten; a Claude agent on the ACP engine is switched to CLI
  const { fixed } = await ops.reconcile();
  assert.deepEqual(fixed, ["Shop: npm test", "CEO: Claude engine → cli"]);
  assert.deepEqual(calls.find((c) => c.m === "PATCH" && c.p === "/agents/ceo")!.b, { adapterConfig: { engine: "cli" } });
});

test("ops: custom preview URL template (HTTPS by project name) and custom port range", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "ops-")));
  const { pc } = fakePaperclip();
  const triggers = mkdtempSync(join(tmpdir(), "trg-"));
  const previews = mkdtempSync(join(tmpdir(), "prv-"));
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: triggers, previewsDir: previews, previewUrl: "https://{slug}.preview.example.test", previewPorts: parsePortRange("4201-4210")! });
  const r = await ops.actions["preview.ensure"]!.run({ command: "npm start" }, { agentId: "a1", agentName: "Engineer", issueId: "i1" });
  assert.equal(r.data?.url, "https://shop.preview.example.test");
  // an https URL is written without a scheme: Caddy issues the certificate
  assert.equal(readFileSync(join(previews, "shop.caddy"), "utf8"), "shop.preview.example.test {\n\timport preview paperclip:4201\n}\n");
  assert.deepEqual(parsePortRange("4101-4110"), [4101, 4110]);
  assert.equal(parsePortRange("80-90"), null);
  assert.equal(parsePortRange("4110-4101"), null);
  assert.throws(() => new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: triggers, previewsDir: previews, previewUrl: "http://127.0.0.1:4101" }), /neither \{slug\} nor \{port\}/);
});

test("ops: a preview moves into a new port range and keeps its address name", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "ops-")));
  const { pc } = fakePaperclip();
  const previews = mkdtempSync(join(tmpdir(), "prv-"));
  const ctx = { agentId: "a1", agentName: "Engineer", issueId: "i1" };
  const before = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "trg-")), previewsDir: previews });
  assert.equal((await before.actions["preview.ensure"]!.run({ command: "npm start" }, ctx)).data?.port, 4101);
  const after = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "trg-")), previewsDir: previews, previewPorts: parsePortRange("5001-5010")! });
  const r = await after.actions["preview.ensure"]!.run({ command: "npm start" }, ctx);
  assert.deepEqual([r.data?.port, r.data?.slug, r.data?.url], [5001, "shop", "http://127.0.0.1:5001"]);
  assert.equal(readFileSync(join(previews, "shop.caddy"), "utf8"), "http://127.0.0.1:5001 {\n\timport preview paperclip:5001\n}\n");
});

test("ops: a preview configured outside Console under another name is taken into account", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "ops2-")));
  const old = { name: "Atlas preview", command: `${AS_AGENT} sh -c 'npm start'`, env: { DB_PATH: "/x.sqlite" }, port: { type: "fixed", value: 4101 }, expose: { type: "url", urlTemplate: "http://127.0.0.1:4101" } };
  const { pc, calls } = fakePaperclip({ workspaces: [{ id: "w1", isPrimary: true, runtimeConfig: { workspaceRuntime: { services: [old] } }, runtimeServices: [] }] });
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "t-")), previewsDir: mkdtempSync(join(tmpdir(), "p-")) });
  await ops.reconcile();
  const st = await ops.actions["preview.status"]!.run({}, { agentId: "a1", agentName: "E", issueId: "i1" });
  assert.match(st.message, /stopped · http:\/\/127\.0\.0\.1:4101 · locally http:\/\/127\.0\.0\.1:4101/);
  const r = await ops.actions["preview.ensure"]!.run({ command: "npm run serve" }, { agentId: "a1", agentName: "E", issueId: "i1" });
  assert.equal(r.data?.url, "http://127.0.0.1:4101", "same URL and port, not a new one");
  const patch = calls.filter((c) => c.m === "PATCH").at(-1)!.b as { runtimeConfig: { workspaceRuntime: { services: { name: string; env: Record<string, string> }[] } } };
  const svcs = patch.runtimeConfig.workspaceRuntime.services;
  assert.equal(svcs.length, 1, "the old preview is replaced, not duplicated");
  assert.deepEqual([svcs[0]!.env.PORT, svcs[0]!.env.DB_PATH], ["4101", "/x.sqlite"]);
});

test("agent requests: the board enters the key, it is saved and bound, the card is closed", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "req-")));
  const { pc, calls } = fakePaperclip();
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "t-")), previewsDir: mkdtempSync(join(tmpdir(), "p-")) });
  const secrets = new SecretsAdmin({ paperclip: pc, companyId: async () => "c1", ops, triggersDir: "/nonexistent" });
  const req = new AgentRequests({ db, paperclip: pc, ops, secrets });
  await assert.rejects(req.requestSecret({ agentId: "a1", agentName: "Engineer", issueId: "i1" }, { key: "bad key", why: "x" }));
  // a name that isolation strips from the agent's environment is refused; otherwise the key would silently never arrive
  await assert.rejects(req.requestSecret({ agentId: "a1", agentName: "Engineer", issueId: "i1" }, { key: "DATABASE_URL", why: "x" }), /APP_DATABASE_URL/);
  const { id } = await req.requestSecret({ agentId: "a1", agentName: "Engineer", issueId: "i1" }, { key: "STRIPE_API_KEY", why: "payments", how: "dashboard.stripe.com" });
  const card = calls.find((c) => c.p === "/issues/i1/interactions")!.b as { idempotencyKey: string; resolverPolicy: string };
  assert.equal(card.idempotencyKey, `console:req:${id}`);
  assert.equal(card.resolverPolicy, "human_only");
  assert.ok(!JSON.stringify(calls).includes("sk_live_test"), "the value is nowhere yet");
  await req.fulfilSecret(id, "sk_live_test");
  const created = calls.find((c) => c.p === "/companies/c1/secrets" && c.m === "POST")!.b as { value: string; key: string };
  assert.equal(created.value, "sk_live_test");
  const bind = calls.find((c) => c.m === "PATCH" && c.p === "/agents/a1")!.b as { adapterConfig: { env: Record<string, { secretId: string }> } };
  assert.equal(bind.adapterConfig.env.STRIPE_API_KEY!.secretId, "s1");
  assert.ok(calls.some((c) => c.p === "/issues/i1/interactions/int1/accept"));
  assert.equal(req.get(id)!.status, "done");
  // a risky action only through a card
  const op = await req.requestOp({ agentId: "a1", agentName: "Engineer", issueId: "i1" }, "server.restart-paperclip", {}, "hung");
  assert.equal(op.status, "pending");
});

test("agent API: refused without a run token", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "api-")));
  const { pc } = fakePaperclip();
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "t-")), previewsDir: mkdtempSync(join(tmpdir(), "p-")) });
  const secrets = new SecretsAdmin({ paperclip: pc, companyId: async () => "c1", ops, triggersDir: "/x" });
  const app = new Hono();
  registerAgentApi(app, {
    verify: async (h) => (h === "Bearer good" ? { id: "a1", name: "Engineer", companyId: "c1", role: "engineer" } : null),
    paperclip: pc, companyId: async () => "c1",
    artifacts: new Artifacts({ db, paperclip: pc, dir: mkdtempSync(join(tmpdir(), "x-")), artOrigin: "https://art.x", consoleOrigin: "https://a.x" }),
    ops, requests: new AgentRequests({ db, paperclip: pc, ops, secrets }),
  });
  assert.equal((await app.request("/api/agent/ops")).status, 401);
  assert.equal((await app.request("/api/agent/ops", { headers: { authorization: "Bearer stolen" } })).status, 401);
  const ok = await app.request("/api/agent/ops", { headers: { authorization: "Bearer good" } });
  assert.equal(ok.status, 200);
  assert.ok(((await ok.json()) as { name: string }[]).some((x) => x.name === "preview.ensure"));
  // from outside (through Caddy) the agent API does not exist
  assert.equal((await app.request("/api/agent/ops", { headers: { authorization: "Bearer good", "x-forwarded-for": "1.2.3.4" } })).status, 404);
  // publishing: relative paths from the paths field
  const fd = new FormData();
  fd.set("title", "Diagram"); fd.set("issue", "i1"); fd.set("paths", JSON.stringify(["index.html", "assets/a.css"]));
  fd.append("file", new File(["<html><body>x</body></html>"], "index.html"));
  fd.append("file", new File(["h1{}"], "a.css"));
  const pub = await app.request("/api/agent/artifacts", { method: "POST", headers: { authorization: "Bearer good" }, body: fd });
  assert.equal(pub.status, 200, await pub.clone().text());
  assert.equal(((await pub.json()) as { version: number }).version, 1);
  assert.ok(existsSync);
});

test("devai command: publishing a folder and requesting a key over HTTP", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "cli-")));
  const { pc, calls } = fakePaperclip();
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "t-")), previewsDir: mkdtempSync(join(tmpdir(), "p-")) });
  const secrets = new SecretsAdmin({ paperclip: pc, companyId: async () => "c1", ops, triggersDir: "/x" });
  const artifacts = new Artifacts({ db, paperclip: pc, dir: mkdtempSync(join(tmpdir(), "x-")), artOrigin: "https://art.x", consoleOrigin: "https://a.x" });
  const app = new Hono();
  registerAgentApi(app, { verify: async (h) => (h === "Bearer run" ? { id: "a1", name: "Engineer", companyId: "c1", role: "engineer" } : null), paperclip: pc, companyId: async () => "c1", artifacts, ops, requests: new AgentRequests({ db, paperclip: pc, ops, secrets }) });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const site = mkdtempSync(join(tmpdir(), "site-"));
  mkdirSync(join(site, "assets")); mkdirSync(join(site, "node_modules"));
  writeFileSync(join(site, "index.html"), "<html><body><h1>Shop</h1></body></html>");
  writeFileSync(join(site, "assets", "app.css"), "h1{color:red}");
  writeFileSync(join(site, "node_modules", "big.js"), "x");
  const cli = fileURLToPath(new URL("../../../server/devai.mjs", import.meta.url));
  const run = (args: string[]) => new Promise<{ code: number; out: string; err: string }>((res) => {
    execFile(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH, PAPERCLIP_API_KEY: "run", PAPERCLIP_TASK_ID: "i1", DEVAI_CONSOLE_URL: `http://127.0.0.1:${port}` } }, (e, out, err) => res({ code: e ? Number(e.code ?? 1) : 0, out, err }));
  });
  try {
    const p = await run(["publish", site, "--title", "Shop", "--slug", "shop", "--json"]);
    assert.equal(p.code, 0, p.err);
    const r = JSON.parse(p.out) as { id: string; version: number; kind: string };
    assert.deepEqual([r.version, r.kind], [1, "page"]);
    const files = (db.prepare("SELECT files FROM artifact_versions WHERE artifact_id = ?").get(r.id) as { files: string }).files;
    assert.deepEqual((JSON.parse(files) as string[]).sort(), ["assets/app.css", "index.html"], "node_modules is not published");
    const s = await run(["secret", "request", "STRIPE_API_KEY", "--why", "checkout"]);
    assert.equal(s.code, 0, s.err);
    assert.match(s.out, /sent to the board/);
    assert.ok(calls.some((c) => c.p === "/issues/i1/interactions"));
    const bad = await run(["ops", "run", "server.reboot", "--why", "x"]);
    assert.notEqual(bad.code, 0);
    assert.match(bad.err, /unknown action/);
  } finally {
    server.close();
  }
});

test("result review: pending review, issue feed, Accept", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "rev-")));
  const { pc, calls } = fakePaperclip();
  const a = new Artifacts({ db, paperclip: pc, dir: mkdtempSync(join(tmpdir(), "revf-")), artOrigin: "https://art.x", consoleOrigin: "https://a.x" });
  const enc = new TextEncoder();
  const r = await a.publish({ agentId: "a1", issueId: "i1", title: "Article", files: [{ path: "post.md", data: enc.encode("# Hello") }] });
  assert.equal(r.kind, "doc");
  assert.deepEqual(a.review().map((x) => x.id), [r.id], "a new version waits for review");
  a.markSeen(r.id, 1);
  assert.equal(a.review().length, 0);
  await a.publish({ agentId: "a1", issueId: "i1", title: "Article", files: [{ path: "post.md", data: enc.encode("# Hello v2") }] });
  assert.equal(a.review().length, 1, "v2 is pending review again");
  const tl = a.timeline("i1");
  assert.deepEqual(tl.map((x) => x.version), [1, 2]);
  assert.match(tl[1]!.thumb, /^https:\/\/art\.x\/r\//);
  // accepting without an agent card → a short comment to the assignee
  const res = await a.accept(r.id, 2);
  assert.equal(res.how, "comment");
  assert.match(String((calls.filter((c) => c.p === "/issues/i1/comments").at(-1)!.b as { body: string }).body), /Accepted: \["Article" v2\]/);
  assert.equal(a.review().length, 0);
  assert.equal(a.accepted(r.id)?.version, 2);
});

test("autoheal: Claude settings left on an agent moved to another engine are removed", () => {
  const claudeCfg = { model: "opencode/big-pickle", variant: "max", maxTurnsPerRun: 60, effort: "medium", extraArgs: ["--disallowedTools", "WebSearch"], engine: "cli", timeoutSec: 1200, env: { A: "1" } };
  assert.deepEqual(withoutForeignSettings("opencode_local", claudeCfg), { model: "opencode/big-pickle", variant: "max", engine: "cli", timeoutSec: 1200, env: { A: "1" } });
  assert.equal(withoutForeignSettings("claude_local", claudeCfg), null);
  assert.equal(withoutForeignSettings("opencode_local", { model: "x", extraArgs: ["--foo"] }), null);
});

test("ops: host requests are named so that name order is the order they were made", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "ops3-")));
  const { pc } = fakePaperclip({});
  const dir = mkdtempSync(join(tmpdir(), "t-"));
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: dir, previewsDir: mkdtempSync(join(tmpdir(), "p-")) });
  ops.trigger("claude-login");
  await new Promise((r) => setTimeout(r, 5));
  ops.trigger("claude-code", { code: "x" });
  const names = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  assert.deepEqual(names.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).action), ["claude-login", "claude-code"]);
  assert.deepEqual(ops.hostStatus().queued.map((q) => q.action).sort(), ["claude-code", "claude-login"]);
  assert.ok(ops.hostStatus().queued.every((q) => q.at > 0));
});
