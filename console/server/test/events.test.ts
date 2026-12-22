import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { openDb } from "../src/db.js";
import { EventHub } from "../src/events.js";
import { Paperclip } from "../src/paperclip.js";

test("live events: the key is issued automatically, events arrive over WebSocket, a revoked key is replaced", async () => {
  let valid = "tok-1";
  let issued = 0;
  const http = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/companies/c1/agents") return res.end(JSON.stringify([{ id: "ceo", name: "CEO", role: "ceo", status: "idle" }]));
    if (req.method === "POST" && req.url === "/api/agents/ceo/keys") {
      issued++;
      valid = `tok-${issued}`;
      res.statusCode = 201;
      return res.end(JSON.stringify({ id: `k${issued}`, token: valid }));
    }
    if (req.method === "DELETE") return res.end("{}");
    res.end("[]");
  });
  const wss = new WebSocketServer({ noServer: true });
  http.on("upgrade", (req, socket, head) => {
    if (req.headers.authorization !== `Bearer ${valid}`) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => ws.send(JSON.stringify({ type: "heartbeat.run.log", payload: { runId: "r1", chunk: "hi" } })));
  });
  await new Promise<void>((r) => http.listen(0, r));
  const port = (http.address() as AddressInfo).port;
  const db = openDb(mkdtempSync(join(tmpdir(), "ev-")));
  const pc = new Paperclip(`http://127.0.0.1:${port}`, () => "board");
  const hub = new EventHub(pc, async () => "c1", { db, wsBase: `ws://127.0.0.1:${port}`, log: { warn() {}, error() {} } });
  const got: string[] = [];
  const first = new Promise<void>((resolve) => hub.subscribe((e) => { got.push(e.type); if (e.type === "heartbeat.run.log") resolve(); }));
  hub.start();
  await first;
  assert.equal(hub.wsConnected, true);
  assert.equal(issued, 1);
  // the key was "revoked": Console must issue a new one and reconnect
  valid = "revoked";
  hub["ws"]?.terminate();
  await new Promise<void>((resolve) => {
    const t = setInterval(() => { if (issued === 2 && hub.wsConnected) { clearInterval(t); resolve(); } }, 50);
  });
  assert.equal(issued, 2);
  hub.stop();
  wss.close();
  http.close();
});
