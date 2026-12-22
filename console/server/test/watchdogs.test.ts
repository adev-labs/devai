import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/db.js";
import { Paperclip } from "../src/paperclip.js";
import { Watchdogs } from "../src/watchdogs.js";

test("watchdog: enabled on active root issues, removed from closed ones, chats and mail untouched", async () => {
  const issues = [
    { id: "root", parentId: null, status: "in_progress", assigneeAgentId: "res", originKind: "manual" },
    { id: "child", parentId: "root", status: "todo", assigneeAgentId: "eng", originKind: "manual" },
    { id: "chat", parentId: null, status: "in_review", assigneeAgentId: "ceo", conversationAgentId: "ceo", originKind: "manual" },
    { id: "mail", parentId: null, status: "todo", assigneeAgentId: "ceo", originKind: "chat_channel" },
    { id: "parked", parentId: null, status: "backlog", assigneeAgentId: "res", originKind: "manual" },
  ];
  const calls: string[] = [];
  const watched = new Set<string>();
  const http = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const id = req.url!.match(/^\/api\/issues\/([^/]+)\/watchdog$/)?.[1];
    if (req.url === "/api/companies/c1/agents") return res.end(JSON.stringify([{ id: "ceo", role: "ceo" }, { id: "res", role: "researcher" }]));
    if (req.url === "/api/companies/c1/issues") return res.end(JSON.stringify(issues));
    if (id && req.method === "GET") return res.end(watched.has(id) ? JSON.stringify({ id: "w" }) : "null");
    if (id) {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        calls.push(`${req.method} ${id}${req.method === "PUT" ? ` ${JSON.parse(body).agentId}` : ""}`);
        if (req.method === "PUT") watched.add(id);
        else watched.delete(id);
        res.end("{}");
      });
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const db = openDb(mkdtempSync(join(tmpdir(), "wd-")));
  const quiet = { log: () => {}, warn: () => {} };
  const w = new Watchdogs(new Paperclip(base, () => "k"), async () => "c1", db, quiet);

  await w.reconcile();
  assert.deepEqual(calls, ["PUT root ceo"]);

  await w.reconcile(); // second reconcile: no extra requests
  assert.deepEqual(calls, ["PUT root ceo"]);

  issues[0]!.status = "done";
  await w.reconcile();
  assert.deepEqual(calls, ["PUT root ceo", "DELETE root"]);
  http.close();
});
