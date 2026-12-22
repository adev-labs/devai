import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { modelPatch, type AgentLike } from "../src/connections.js";
import { openDb } from "../src/db.js";
import { Ops } from "../src/ops.js";
import { Paperclip } from "../src/paperclip.js";
import { NATIVE_SEARCH_DEFAULT, readNativeSearch, searchOf, searchPatch, writeNativeSearch } from "../src/search.js";

const ON = { claude: true, codex: true };
const OFF = { claude: false, codex: false };

test("search: the setting defaults to built-in search and is stored per engine", () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "search-")));
  assert.deepEqual(readNativeSearch(db), NATIVE_SEARCH_DEFAULT);
  writeNativeSearch(db, { claude: false, codex: true });
  assert.deepEqual(readNativeSearch(db), { claude: false, codex: true });
});

test("search: Claude agents get WebSearch blocked or unblocked, other arguments stay", () => {
  const blocked = { extraArgs: ["--verbose", "--disallowedTools", "WebSearch"] };
  assert.equal(searchOf("claude_local", blocked), "devai");
  assert.deepEqual(searchPatch("claude_local", blocked, ON), { extraArgs: ["--verbose"] });
  assert.equal(searchPatch("claude_local", blocked, OFF), null);
  assert.deepEqual(searchPatch("claude_local", { extraArgs: ["--verbose"] }, OFF), { extraArgs: ["--verbose", "--disallowedTools", "WebSearch"] });
  assert.equal(searchOf("claude_local", {}), "builtin");
  assert.equal(searchPatch("claude_local", {}, ON), null);
});

test("search: Codex agents switch between live search and a disabled tool", () => {
  assert.deepEqual(searchPatch("codex_local", {}, ON), { search: true, extraArgs: [] });
  assert.equal(searchPatch("codex_local", { search: true }, ON), null);
  const off = searchPatch("codex_local", { search: true }, OFF);
  assert.deepEqual(off, { search: false, extraArgs: ["-c", 'web_search="disabled"'] });
  assert.equal(searchOf("codex_local", off), "devai");
  assert.equal(searchPatch("codex_local", off, OFF), null);
  assert.deepEqual(searchPatch("codex_local", off, ON), { search: true, extraArgs: [] });
});

test("search: agents on API-key models always use DevAI search", () => {
  assert.equal(searchOf("opencode_local", { model: "deepseek/deepseek-flash" }), "devai");
  assert.equal(searchPatch("opencode_local", {}, ON), null);
});

test("search: a model change onto Claude or Codex follows the setting", () => {
  const eng: AgentLike = { id: "e", name: "Engineer", adapterType: "opencode_local", adapterConfig: { model: "deepseek/deepseek-flash", env: {} } };
  const claudeOff = modelPatch(eng, { model: "claude-sonnet-5-5", adapter: "claude_local", level: "medium" }, "c1", OFF) as { adapterConfig: Record<string, unknown> };
  assert.deepEqual(claudeOff.adapterConfig.extraArgs, ["--disallowedTools", "WebSearch"]);
  const claudeOn = modelPatch(eng, { model: "claude-sonnet-5-5", adapter: "claude_local", level: "medium" }, "c1", ON) as { adapterConfig: Record<string, unknown> };
  assert.equal(claudeOn.adapterConfig.extraArgs, undefined);
  const codexOn = modelPatch(eng, { model: "gpt-6.1-sol", adapter: "codex_local", level: "high" }, null, ON) as { adapterConfig: Record<string, unknown> };
  assert.equal(codexOn.adapterConfig.search, true);
});

test("search: Ops brings every agent in line with the setting", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "search-ops-")));
  const patches: { p: string; b: unknown }[] = [];
  const pc = new Paperclip("http://x.invalid", () => "k");
  (pc as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string, b?: unknown) => {
    if (m === "GET" && p === "/companies/c1/agents") {
      return [
        { id: "ceo", name: "CEO", adapterType: "claude_local", adapterConfig: { engine: "cli", extraArgs: ["--disallowedTools", "WebSearch"] } },
        { id: "cx", name: "CTO", adapterType: "codex_local", adapterConfig: { engine: "cli" } },
        { id: "e", name: "Engineer", adapterType: "opencode_local", adapterConfig: {} },
      ];
    }
    if (m === "PATCH") patches.push({ p, b });
    return {};
  }) as Paperclip["json"];
  const ops = new Ops({ db, paperclip: pc, companyId: async () => "c1", triggersDir: mkdtempSync(join(tmpdir(), "t-")), previewsDir: mkdtempSync(join(tmpdir(), "p-")) });
  assert.deepEqual(await ops.applySearch(), ["CEO", "CTO"]);
  assert.deepEqual(patches, [
    { p: "/agents/ceo", b: { adapterConfig: { extraArgs: [] } } },
    { p: "/agents/cx", b: { adapterConfig: { search: true, extraArgs: [] } } },
  ]);
  writeNativeSearch(db, { claude: true, codex: false });
  patches.length = 0;
  await ops.applySearch();
  assert.deepEqual(patches.map((x) => x.p), ["/agents/ceo", "/agents/cx"]);
  assert.deepEqual(patches[1]!.b, { adapterConfig: { search: false, extraArgs: ["-c", 'web_search="disabled"'] } });
});
