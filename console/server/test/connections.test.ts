import assert from "node:assert/strict";
import { test } from "node:test";
import { modelPatch, readiness, suggest, type AgentLike, type Catalog } from "../src/connections.js";

const m = (over: Partial<Catalog[string]>): Catalog[string] => ({ adapter: "opencode_local", name: "x", levels: ["low", "medium", "high"], key: "variant", toolcall: true, textOnly: true, reasoning: true, released: "2026-11-01", output: 1, ...over });
const agent = (id: string, role: string, adapterType = "opencode_local", model = "deepseek/deepseek-flash", env: Record<string, unknown> = {}): AgentLike =>
  ({ id, name: id, role, adapterType, adapterConfig: { model, env, timeoutSec: 1200 } });

test("readiness: Claude needs the bound subscription, OpenCode a model from the catalog", () => {
  const catalog: Catalog = { "deepseek/deepseek-flash": m({}), "claude-sonnet-5-5": m({ adapter: "claude_local", key: "effort" }) };
  const ctx = { catalog, providerKeys: new Set(["DEEPSEEK_API_KEY"]), claudeSecretId: "s1" };
  assert.deepEqual(readiness(agent("a", "engineer"), ctx), { ready: true });
  assert.equal(readiness(agent("b", "qa", "opencode_local", "google/gemini-3.8-flash"), ctx).reason, "Google Gemini is not connected");
  assert.equal(readiness(agent("c", "ceo", "claude_local", "claude-sonnet-5-5"), ctx).fix, "claude");
  const bound = agent("d", "ceo", "claude_local", "claude-sonnet-5-5", { CLAUDE_CODE_OAUTH_TOKEN: { type: "secret_ref", secretId: "s1" } });
  assert.equal(readiness(bound, ctx).ready, true);
  // A model of a connected provider that is gone from the catalog.
  assert.equal(readiness(agent("e", "qa", "opencode_local", "deepseek/old"), ctx).fix, "model");
  // No catalog yet: unknown, not "broken".
  assert.equal(readiness(agent("f", "qa"), { ...ctx, catalog: {} }).ready, null);
});

test("suggest: Claude for leads when connected, price tiers otherwise, best free model when nothing is paid", () => {
  const agents = [agent("ceo", "ceo"), agent("eng", "engineer"), agent("res", "researcher")];
  const catalog: Catalog = {
    "claude-sonnet-5": m({ adapter: "claude_local", key: "effort", levels: ["low", "medium", "high"] }),
    "claude-sonnet-5-5": m({ adapter: "claude_local", key: "effort", levels: ["low", "medium", "high"] }),
    "openrouter/anthropic/claude-opus-5-5": m({ output: 20 }),
    "openrouter/openai/gpt-6.3-astra": m({ output: 40 }),
    "openrouter/google/gemini-4-hydrogen": m({ output: 7.5 }),
    "openrouter/deepseek/deepseek-v4-flash": m({ output: 0.6 }),
    "openrouter/obscure/cheap-thing": m({ output: 0.1 }),
    "openrouter/mistralai/mistral-5-nano": m({ output: 0.12 }),
    "openrouter/~moonshotai/kimi-latest": m({ output: 8 }),
    "openrouter/google/gemini-4-healthcare": m({ output: 0.05 }),
    "openrouter/old/model": m({ output: 0.01, released: "2025-01-01" }),
    "opencode/big-pickle": m({ output: 0, context: 200000 }),
  };
  const s = suggest(agents, catalog, true);
  assert.deepEqual(s.get("ceo"), { model: "claude-sonnet-5-5", adapter: "claude_local", level: "medium" });
  assert.equal(s.get("eng")?.model, "openrouter/google/gemini-4-hydrogen");
  assert.equal(s.get("eng")?.level, "high");
  // An inexpensive capable model of a major lab, not the cheapest one, an unknown one, a special-purpose one or an old one.
  assert.equal(s.get("res")?.model, "openrouter/deepseek/deepseek-v4-flash");
  assert.equal(s.get("res")?.level, "low");
  // Without Claude the lead gets the strongest model up to $30 per 1M output tokens.
  assert.equal(suggest(agents, catalog, false).get("ceo")?.model, "openrouter/anthropic/claude-opus-5-5");
  // Free models only.
  const free = suggest(agents, { "opencode/exo-free": m({ output: 0, context: 1048576, released: "2026-12-01" }), "opencode/big-pickle": m({ output: 0, context: 200000, released: "2025-10-17" }) }, false);
  assert.equal(free.get("ceo")?.model, "opencode/big-pickle");
  assert.equal(free.get("res")?.model, "opencode/big-pickle");
  // Without Big Pickle: a major lab's free model before an unknown one with a bigger context.
  const fallback = suggest(agents, { "opencode/exo-free": m({ output: 0, context: 1048576 }), "opencode/deepseek-v4.1-flash-free": m({ output: 0, context: 200000 }) }, false);
  assert.equal(fallback.get("eng")?.model, "opencode/deepseek-v4.1-flash-free");
});

test("modelPatch: same engine changes the model; another engine switches the adapter and the Claude binding", () => {
  const oc = agent("eng", "engineer", "opencode_local", "deepseek/deepseek-flash", { GH_TOKEN: { type: "secret_ref", secretId: "g" } });
  assert.deepEqual(modelPatch(oc, { model: "opencode/big-pickle", adapter: "opencode_local", level: null }, "c1"), {
    adapterConfig: { model: "opencode/big-pickle", variant: null, env: { GH_TOKEN: { type: "secret_ref", secretId: "g" } } },
  });
  const toClaude = modelPatch(oc, { model: "claude-sonnet-5-5", adapter: "claude_local", level: "medium" }, "c1") as { adapterType: string; adapterConfig: Record<string, unknown> };
  assert.equal(toClaude.adapterType, "claude_local");
  assert.equal(toClaude.adapterConfig.effort, "medium");
  assert.equal(toClaude.adapterConfig.timeoutSec, 1200);
  assert.deepEqual((toClaude.adapterConfig.env as Record<string, unknown>).CLAUDE_CODE_OAUTH_TOKEN, { type: "secret_ref", secretId: "c1", version: "latest" });
  const cl = agent("ceo", "ceo", "claude_local", "claude-sonnet-5-5", { CLAUDE_CODE_OAUTH_TOKEN: { type: "secret_ref", secretId: "c1" } });
  const back = modelPatch(cl, { model: "opencode/big-pickle", adapter: "opencode_local", level: null }, "c1") as { adapterConfig: Record<string, unknown> };
  assert.deepEqual(back.adapterConfig.env, {});
  assert.equal(back.adapterConfig.engine, undefined);
});

test("validateHire checks name, role text and budget", async () => {
  const { validateHire, HireError } = await import("../src/team.js");
  const base = { name: "Nova", role: "engineer", templateId: "t", model: "opencode/big-pickle", roleText: "# Role: Mobile\n\nYou build the mobile app and report to the CTO." };
  assert.equal(validateHire(base, ["Atlas"]).title, "Nova");
  assert.equal(validateHire({ ...base, role: "ceo" }, []).role, "general");
  assert.throws(() => validateHire(base, ["nova"]), HireError);
  assert.throws(() => validateHire({ ...base, roleText: "short" }, []), HireError);
  assert.throws(() => validateHire({ ...base, budgetCents: -1 }, []), HireError);
});

test("ChatGPT subscription: Codex agents need the sign-in, use the isolated CLI engine, leads get Codex", () => {
  const catalog: Catalog = {
    "gpt-6.1-sol": m({ adapter: "codex_local", key: "modelReasoningEffort", subscription: true, levels: ["low", "medium", "high"] }),
    "gpt-5.6-sol": m({ adapter: "codex_local", key: "modelReasoningEffort", subscription: true }),
    "opencode/big-pickle": m({ output: 0 }),
  };
  const cx = agent("cto", "cto", "codex_local", "gpt-6.1-sol");
  const ctx = { catalog, providerKeys: new Set<string>(), claudeSecretId: null };
  assert.equal(readiness(cx, ctx).fix, "chatgpt");
  assert.equal(readiness(cx, { ...ctx, chatgpt: true }).ready, true);
  const p = modelPatch(agent("e", "engineer"), { model: "gpt-6.1-sol", adapter: "codex_local", level: "high" }, null) as { adapterType: string; adapterConfig: Record<string, unknown> };
  assert.equal(p.adapterType, "codex_local");
  assert.equal(p.adapterConfig.engine, "cli");
  assert.equal(p.adapterConfig.modelReasoningEffort, "high");
  assert.equal(p.adapterConfig.variant, undefined);
  const s = suggest([agent("ceo", "ceo"), agent("eng", "engineer")], catalog, false, true);
  assert.equal(s.get("ceo")?.model, "gpt-6.1-sol");
  assert.equal(s.get("eng")?.adapter, "opencode_local");
  assert.equal(suggest([agent("ceo", "ceo")], catalog, false, false).get("ceo")?.adapter, "opencode_local");
});
