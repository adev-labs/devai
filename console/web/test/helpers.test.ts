import assert from "node:assert/strict";
import { test } from "node:test";
import { agentInitials, agentLevel, byHierarchy, subscriptionOf } from "../src/agents";
import { hasUnread, splitTopics, type ChatIssue } from "../src/chats";
import { cronText } from "../src/cron";
import { duration, fileSize, timeAgo } from "../src/format";
import { explainRunError } from "../src/runs";
import { modelPrice } from "../src/setup";
import type { Comment } from "../src/types";

test("cronText: common schedules in words, anything else as is", () => {
  assert.equal(cronText("0 9 * * *"), "daily 09:00");
  assert.equal(cronText("30 8 * * 1-5"), "Mon–Fri 08:30");
  assert.equal(cronText("0 10 * * 1,4"), "Mon, Thu 10:00");
  assert.equal(cronText("0 9 1 * *"), "day 1 of the month 09:00");
  assert.equal(cronText("*/15 * * * *"), "every 15 min");
  assert.equal(cronText("5 * * * *"), "hourly at :05");
  assert.equal(cronText("0 9 * 6 *"), "0 9 * 6 *");
  assert.equal(cronText(null), "");
});

test("agents: initials, subscription and level per engine", () => {
  assert.equal(agentInitials({ name: "QA Engineer" }), "QE");
  assert.equal(agentInitials({ name: "Nova" }), "NO");
  assert.equal(subscriptionOf({ adapterType: "codex_local" }), "ChatGPT");
  assert.equal(subscriptionOf({ adapterType: "opencode_local" }), null);
  assert.equal(agentLevel({ adapterConfig: { modelReasoningEffort: "high" } }), "high");
  assert.equal(agentLevel({ adapterConfig: { variant: undefined } }), "");
});

test("byHierarchy: the CEO first, then each manager's reports; orphans and cycles are kept", () => {
  const a = (id: string, reportsTo: string | null, role = "engineer") => ({ id, name: id, reportsTo, role });
  const order = byHierarchy([a("Zed", "CTO"), a("CTO", "CEO", "cto"), a("Ann", "CEO"), a("CEO", null, "ceo"), a("X", "Y"), a("Y", "X")]);
  assert.deepEqual(order.map((x) => x.id), ["CEO", "CTO", "Zed", "Ann", "X", "Y"]);
});

test("chats: /new starts a thread; an agent reply after the last view is unread", () => {
  const issue = { id: "i", createdAt: "t0", assigneeAgentId: "ag" } as unknown as ChatIssue;
  const c = (id: string, at: string, body: string, agent: string | null = null): Comment =>
    ({ id, issueId: "i", authorAgentId: agent, authorUserId: null, authorType: agent ? "agent" : "user", body, createdAt: at, deletedAt: null, createdByRunId: null });
  const topics = splitTopics(issue, [c("3", "t3", "Answer", "ag"), c("1", "t1", "First question"), c("2", "t2", "/new"), c("4", "t4", "Second")], {});
  assert.deepEqual(topics.map((t) => [t.title, t.comments.length, t.active]), [["First question", 1, false], ["Second", 2, true]]);
  const last = topics[1]!;
  assert.equal(hasUnread(last, undefined), false);
  last.comments.push(c("5", "t5", "Reply", "ag"));
  assert.equal(hasUnread(last, "t4"), true);
  assert.equal(hasUnread(last, "t5"), false);
});

test("format: sizes and durations", () => {
  assert.equal(fileSize(10), "1 KB");
  assert.equal(fileSize(5 * 1048576), "5.0 MB");
  assert.equal(duration("2026-01-01T00:00:00Z", "2026-01-01T00:00:42Z"), "42 s");
  assert.equal(duration("2026-01-01T00:00:00Z", "2026-01-01T01:05:00Z"), "1 h 5 min");
  assert.equal(timeAgo(new Date(Date.now() - 5 * 60000).toISOString()), "5 min ago");
  assert.equal(timeAgo(null), "");
});

test("explainRunError: errors in words the board can act on", () => {
  assert.match(explainRunError(null, "failed", "refresh_token_invalidated"), /ChatGPT sign-in/);
  assert.match(explainRunError('/opt/agent-isolation/as-agent: line 138:   228 Killed                  sudo -n -E -C 255 -u agent -- /usr/bin/setpriv', "failed", "adapter_failed"), /ran out of memory/);
  assert.match(explainRunError("HTTP 401 Unauthorized", "failed"), /rejected the credentials/);
  assert.match(explainRunError("429 rate limit", "failed"), /limit or balance/);
  assert.match(explainRunError(null, "timed_out"), /time limit/);
  assert.equal(explainRunError("custom failure", "failed"), "custom failure");
});

test("modelPrice", () => {
  assert.equal(modelPrice({ subscription: true, input: null, output: null }), "subscription");
  assert.equal(modelPrice({ subscription: false, input: 0, output: 0 }), "free");
  assert.equal(modelPrice({ subscription: false, input: 0.3, output: 1.2 }), "$0.3 / $1.2 per 1M");
});
