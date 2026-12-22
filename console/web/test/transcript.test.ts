import assert from "node:assert/strict";
import { test } from "node:test";
import { LogParser, parseLine, toSteps } from "../src/transcript";

const TS = "2026-01-01T00:00:00Z";
const steps = (...events: object[]) => toSteps(events.flatMap((e) => parseLine(JSON.stringify(e), TS)));

test("Claude: a tool call and its result become one finished step", () => {
  const s = steps(
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt" }] } },
  );
  assert.deepEqual(s.map((x) => [x.kind, x.text, x.status, x.detail]), [["command", "ls", "ok", "a.txt"]]);
});

test("Codex: commands, file changes, messages and a failed turn", () => {
  const s = steps(
    { type: "thread.started", thread_id: "x" },
    { type: "item.completed", item: { id: "r", type: "reasoning", text: "Plan" } },
    { type: "item.started", item: { id: "c", type: "command_execution", command: "npm test" } },
    { type: "item.completed", item: { id: "c", type: "command_execution", command: "npm test", aggregated_output: "1 failed\n", exit_code: 1 } },
    { type: "item.completed", item: { id: "f", type: "file_change", changes: [{ kind: "add", path: "a.ts" }, { path: "b.ts" }] } },
    { type: "item.completed", item: { id: "m", type: "agent_message", text: "Done" } },
    { type: "turn.failed", error: { message: "usage limit" } },
  );
  assert.deepEqual(s.map((x) => [x.kind, x.text, x.status]), [
    ["thought", "Plan", undefined],
    ["command", "npm test", "error"],
    ["file", "add a.ts, update b.ts", "ok"],
    ["reply", "Done", undefined],
    ["error", "usage limit", "error"],
  ]);
  assert.equal(s[1]!.detail, "1 failed");
});

test("OpenCode: a tool with its state and an error event", () => {
  const s = steps(
    { type: "tool_use", part: { callID: "1", tool: "read", state: { status: "completed", input: { filePath: "/w/a.md" }, output: "text" } } },
    { type: "error", error: { message: "provider down" } },
  );
  assert.deepEqual(s.map((x) => [x.kind, x.text, x.status]), [["read", "/w/a.md", "ok"], ["error", "provider down", "error"]]);
});

test("ACPX: text deltas join into one reply, repeated tool updates stay one step", () => {
  const s = steps(
    { type: "acpx.text_delta", text: "Hel" },
    { type: "acpx.text_delta", text: "lo" },
    { type: "acpx.tool_call", toolCallId: "t", name: "grep", input: { pattern: "x" } },
    { type: "acpx.tool_call", toolCallId: "t", name: "grep", status: "completed", text: "3 hits" },
  );
  assert.deepEqual(s.map((x) => [x.kind, x.text, x.status]), [["reply", "Hello", undefined], ["search", "x", "ok"]]);
});

test("non-JSON and unknown lines are ignored", () => {
  assert.deepEqual(parseLine("plain text", TS), []);
  assert.deepEqual(parseLine('{"type":"something.else"}', TS), []);
});

test("LogParser: stdout lines split across chunks and fetches are joined; stderr is skipped", () => {
  const row = (stream: string, chunk: string) => JSON.stringify({ ts: TS, stream, chunk }) + "\n";
  const line = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Hi" } });
  const p = new LogParser();
  const all = row("stdout", line.slice(0, 10)) + row("stderr", "noise\n") + row("stdout", line.slice(10) + "\n");
  p.push(all.slice(0, 25));
  assert.equal(p.entries.length, 0);
  p.push(all.slice(25));
  assert.deepEqual(p.entries.map((e) => e.kind), ["assistant"]);
});
