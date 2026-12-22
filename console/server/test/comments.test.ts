import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/db.js";
import { Paperclip } from "../src/paperclip.js";
import { Comments } from "../src/comments.js";

test("messages are deleted strictly one at a time, others' messages are hidden", async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "cm-")));
  const pc = new Paperclip("http://x.invalid", () => "k");
  let inFlight = 0, maxInFlight = 0;
  (pc as unknown as { json: Paperclip["json"] }).json = (async (m: string, p: string) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    const id = p.split("/").pop();
    if (id?.startsWith("agent")) throw new Error(`Paperclip ${m} ${p} → 403: {"error":"Only the comment author can delete comments"}`);
    return {};
  }) as Paperclip["json"];
  const c = new Comments(db, pc);
  const r = await c.remove("i1", ["mine1", "agent1", "mine2", "agent2"]);
  assert.deepEqual(r, { deleted: 2, hidden: 2, failed: 0 });
  assert.equal(maxInFlight, 1, "no parallel deletes");
  assert.deepEqual(c.filter("i1", [{ id: "agent1" }, { id: "x" }, { id: "agent2" }]).map((x) => x.id), ["x"]);
  assert.deepEqual(c.filter("i2", [{ id: "agent1" }]).map((x) => x.id), ["agent1"], "hiding applies to its own issue only");
});
