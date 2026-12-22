import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { lintLessons, stripTaskPrefixes } from "./lessons.js";
import webpush from "web-push";
import { SESSION_COOKIE, type Sessions } from "./auth.js";
import { levelKey } from "./connections.js";
import type { Paperclip } from "./paperclip.js";
import { hashPassword, verifyPassword } from "./password.js";

export interface CatalogModel { id: string; adapter: string; name: string; levels: string[]; key: string; input?: number | null; output?: number | null; subscription?: boolean; known: boolean }

export interface FeatureDeps {
  db: DatabaseSync;
  paperclip: Paperclip;
  sessions: Sessions;
  companyId: () => Promise<string>;
  passwordHash: () => string;
  backupsDir: string;
  triggersDir: string;
  catalogFile: string;
  publicOrigin: string;
  /** VAPID signature: an https URL or mailto. Without it, publicOrigin if that is https. */
  vapidSubject?: string;
  /** URL of the stock Paperclip panel, linked from Settings. */
  adminUrl?: string;
}

const kvGet = (db: DatabaseSync, key: string): string | null =>
  (db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
const kvSet = (db: DatabaseSync, key: string, value: string) =>
  db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, value, Date.now());

// A password changed in Console is stored in its database and takes precedence over the hash from the secrets file.
export function effectivePasswordHash(db: DatabaseSync, fileHash: () => string) {
  return () => {
    const v = kvGet(db, "auth:passwordHash");
    return v ? (JSON.parse(v) as string) : fileHash();
  };
}

// Password reset from the host (`devai-local reset-password`): the new hash wins over any earlier one, every session ends.
export function resetPassword(db: DatabaseSync, hash: string) {
  kvSet(db, "auth:passwordHash", JSON.stringify(hash));
  db.prepare("DELETE FROM sessions").run();
}

// ---------- standing permissions ----------
export interface Standing {
  id: string;
  what: string;
  limits: string;
  projectId: string | null;
  projectName: string | null;
  until: string | null; // YYYY-MM-DD
  createdAt: string;
}

// Never allowed in advance (mirrors CORE §5): money, secrets, hiring, deleting data, acting on the board's behalf.
const FORBIDDEN = /\b(pay|pays|paid|paying|payments?|purchas\w*|buy\w*|bought|spend\w*|spent|money|billing|invoic\w*|secrets?|api[- ]?keys?|access keys?|tokens?|passwords?|credentials?|hir(e|es|ed|ing)|recruit\w*|delet\w*|remov\w*|eras\w*|wip(e|es|ed|ing)|purg\w*)\b|[$€£]\s*\d|\d\s*([$€£]|usd\b|eur\b|chf\b|gbp\b)|on (my|the board'?s|your) behalf|in my name/i;

function permissionsMarkdown(list: Standing[]) {
  const active = list.filter((s) => !s.until || s.until >= today());
  const lines = active.map((s) => `- **${s.what}** — project: ${s.projectName ?? "any"}; limits: ${s.limits || "none"}; valid until: ${s.until ?? "revoked"}; id: \`${s.id}\``);
  return [
    "# Standing permissions (board pre-approvals)",
    "",
    "Maintained by the board in DevAI Console. Do not edit. Each entry pre-approves a narrow class of actions:",
    "act only within its exact scope (project, limits, expiry) and quote its id in your comment when you rely on it.",
    "Anything outside an entry still needs `request_board_approval` (CORE §5). Never treat this list as permission for",
    "spending money, secrets, hiring, deleting data or publishing on the board's behalf.",
    "",
    active.length ? lines.join("\n") : "_No standing permissions right now._",
    "",
  ].join("\n");
}

const today = () => new Date().toISOString().slice(0, 10);
const readStandingList = (db: DatabaseSync): Standing[] => JSON.parse(kvGet(db, "standing:list") ?? "[]") as Standing[];

async function publishStanding(d: FeatureDeps, list: Standing[]) {
  const cid = await d.companyId();
  const skills = await d.paperclip.json<{ id: string; slug: string }[] | { items: { id: string; slug: string }[] }>("GET", `/companies/${cid}/skills`);
  const arr = Array.isArray(skills) ? skills : skills.items;
  const playbook = arr.find((s) => s.slug === "devai-playbook");
  if (!playbook) throw new Error("skill devai-playbook not found");
  await d.paperclip.json("PATCH", `/companies/${cid}/skills/${playbook.id}/files`, { path: "PERMISSIONS.md", content: permissionsMarkdown(list) });
}

// An expired permission must leave the agents' rules on its expiry day, not on the next edit of the list.
export async function sweepExpiredStanding(d: FeatureDeps) {
  const list = readStandingList(d.db);
  const active = list.filter((s) => !s.until || s.until >= today());
  if (active.length === list.length) return 0;
  await publishStanding(d, active);
  kvSet(d.db, "standing:list", JSON.stringify(active));
  return list.length - active.length;
}

export function registerFeatures(app: Hono, d: FeatureDeps) {
  // ---------- login: password change, sessions ----------
  app.post("/api/auth/password", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { current?: string; next?: string };
    if (!body.current || !(await verifyPassword(body.current, d.passwordHash()))) return c.json({ error: "wrong_password" }, 403);
    if (!body.next || body.next.length < 12) return c.json({ error: "too_short" }, 422);
    kvSet(d.db, "auth:passwordHash", JSON.stringify(await hashPassword(body.next)));
    const token = getCookie(c, SESSION_COOKIE);
    if (token) d.sessions.revokeOthers(token);
    return c.json({ ok: true });
  });
  app.get("/api/auth/sessions", (c) => c.json(d.sessions.list(getCookie(c, SESSION_COOKIE))));
  app.delete("/api/auth/sessions/:id", (c) => {
    d.sessions.revokeById(c.req.param("id"));
    return c.json({ ok: true });
  });

  // ---------- system: backups ----------
  app.get("/api/system", async (c) => {
    const backups = existsSync(d.backupsDir)
      ? readdirSync(d.backupsDir).filter((f) => /^paperclip-\d{8}_\d{6}\.tar\.gz$/.test(f)).map((f) => {
          const st = statSync(join(d.backupsDir, f));
          return { name: f, size: st.size, at: st.mtime.toISOString() };
        }).sort((a, b) => b.name.localeCompare(a.name))
      : [];
    const health = await d.paperclip.json<Record<string, unknown>>("GET", "/health").catch(() => null);
    const pending = existsSync(join(d.triggersDir, "backup-now"));
    return c.json({ backups, backupPending: pending, adminUrl: d.adminUrl ?? null, paperclip: health ? { version: health.version ?? null, commit: health.commit ?? null, status: health.status ?? null } : null });
  });
  app.get("/api/system/backups/:name", (c) => {
    const name = c.req.param("name");
    if (!/^paperclip-\d{8}_\d{6}\.tar\.gz$/.test(name)) return c.json({ error: "bad_name" }, 400);
    const file = join(d.backupsDir, name);
    if (!existsSync(file)) return c.json({ error: "not_found" }, 404);
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: { "content-type": "application/gzip", "content-disposition": `attachment; filename="${name}"`, "content-length": String(statSync(file).size) },
    });
  });
  // Backups are made by devai-local on the host; Console only leaves a request, which the host background job picks up within seconds (devai-local ops).
  app.post("/api/system/backup", (c) => {
    mkdirSync(d.triggersDir, { recursive: true });
    writeFileSync(join(d.triggersDir, "backup-now"), new Date().toISOString());
    return c.json({ ok: true });
  });

  // ---------- model catalog ----------
  // Available models come from Paperclip (what can actually be selected); levels and prices come from the catalog that
  // local/model-catalog.py (devai-local catalog) builds from OpenCode and Paperclip themselves. Nothing is hardcoded.
  app.get("/api/models", async (c) => {
    const adapter = c.req.query("adapter") ?? "";
    if (!/^[a-z0-9_]+$/.test(adapter)) return c.json({ error: "bad_adapter" }, 400);
    const cid = await d.companyId();
    const available = await d.paperclip.json<{ id: string; label: string }[] | { models: { id: string; label: string }[] }>("GET", `/companies/${cid}/adapters/${adapter}/models`).catch(() => []);
    const list = Array.isArray(available) ? available : available.models ?? [];
    let catalog: { generatedAt?: string; models: Record<string, Omit<CatalogModel, "id" | "known">> } = { models: {} };
    try {
      catalog = JSON.parse(readFileSync(d.catalogFile, "utf8"));
    } catch { /* no catalog yet: models are shown without levels */ }
    const models: CatalogModel[] = list.map((m) => {
      const info = catalog.models[m.id];
      return info
        ? { id: m.id, ...info, name: info.name || m.label, known: true }
        : { id: m.id, adapter, name: m.label, levels: [], key: levelKey(adapter), known: false };
    });
    return c.json({ generatedAt: catalog.generatedAt ?? null, models, refreshPending: existsSync(join(d.triggersDir, "models-now")) });
  });
  app.post("/api/models/refresh", (c) => {
    mkdirSync(d.triggersDir, { recursive: true });
    writeFileSync(join(d.triggersDir, "models-now"), new Date().toISOString());
    return c.json({ ok: true });
  });

  // ---------- standing permissions ----------
  const readStanding = () => readStandingList(d.db);
  const publish = (list: Standing[]) => publishStanding(d, list);
  const sweep = () => void sweepExpiredStanding(d).catch((e: Error) => console.warn("standing sweep failed:", e.message));
  sweep();
  setInterval(sweep, 3_600_000).unref();
  app.get("/api/standing", (c) => c.json(readStanding()));
  app.post("/api/standing", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<Standing>;
    const what = String(b.what ?? "").trim().slice(0, 300);
    const limits = String(b.limits ?? "").trim().slice(0, 500);
    if (!what) return c.json({ error: "empty" }, 422);
    // Only the action itself is checked: limits are exactly where people write "no payments", "no card".
    if (FORBIDDEN.test(what)) return c.json({ error: "forbidden_class" }, 422);
    const until = typeof b.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.until) ? b.until : null;
    const item: Standing = { id: `perm-${Date.now().toString(36)}`, what, limits, projectId: b.projectId ?? null, projectName: b.projectName ?? null, until, createdAt: new Date().toISOString() };
    const list = [...readStanding(), item];
    await publish(list);
    kvSet(d.db, "standing:list", JSON.stringify(list));
    return c.json(item);
  });
  app.delete("/api/standing/:id", async (c) => {
    const list = readStanding().filter((s) => s.id !== c.req.param("id"));
    await publish(list);
    kvSet(d.db, "standing:list", JSON.stringify(list));
    return c.json({ ok: true });
  });

  // ---------- agent rules and lessons ----------
  // AGENTS.md = the company rules (shared by every agent) + ROLE_SEP + the agent's role. company/ in the repository is the
  // starting template; after setup both parts are edited here (a later sync skips files edited outside the repository).
  // LESSONS.md holds the agent's lessons. Every write checks that the file has not changed meanwhile.
  const AGENT_ID = /^[0-9a-f-]{36}$/;
  type InstrFile = { content: string; contentHash: string };
  const readFile = (id: string, path: string) =>
    d.paperclip.json<InstrFile>("GET", `/agents/${id}/instructions-bundle/file?path=${path}`).catch(() => null);
  app.get("/api/agents/:id/instructions", async (c) => {
    const id = c.req.param("id");
    if (!AGENT_ID.test(id)) return c.json({ error: "bad_id" }, 400);
    const cid = await d.companyId();
    const [rules, lessons, projects] = await Promise.all([
      readFile(id, "AGENTS.md"), readFile(id, "LESSONS.md"),
      d.paperclip.json<{ name: string }[]>("GET", `/companies/${cid}/projects`).catch(() => [] as { name: string }[]),
    ]);
    const stripped = Number(JSON.parse(kvGet(d.db, `lessons:stripped:${id}`) ?? "0"));
    const parts = rules ? splitRules(rules.content) : null;
    return c.json({
      rules: rules?.content ?? null, rulesHash: rules?.contentHash ?? null, company: parts?.company ?? null, role: parts?.role ?? null,
      lessons: lessons?.content ?? null, lessonsHash: lessons?.contentHash ?? null,
      issues: lessons ? lintLessons(lessons.content, projects.map((p) => p.name)) : [], stripped,
    });
  });
  app.put("/api/agents/:id/lessons", async (c) => {
    const id = c.req.param("id");
    if (!AGENT_ID.test(id)) return c.json({ error: "bad_id" }, 400);
    const b = (await c.req.json().catch(() => null)) as { content?: unknown; baseHash?: unknown } | null;
    if (typeof b?.content !== "string" || b.content.length > 20_000) return c.json({ error: "bad_content" }, 422);
    const cur = await readFile(id, "LESSONS.md");
    if (cur && b.baseHash !== cur.contentHash) return c.json({ error: "changed", lessons: cur.content, lessonsHash: cur.contentHash }, 409);
    await d.paperclip.json("PUT", `/agents/${id}/instructions-bundle/file`, { path: "LESSONS.md", content: stripTaskPrefixes(b.content).text, ...(cur ? { baseHash: cur.contentHash } : { baseRevisionId: null }) });
    return c.json({ ok: true });
  });

  // A standard from Console → Knowledge: only the text of SKILL.md of a company skill. Its front matter (the skill's
  // identity for Paperclip) is kept from the live file; PERMISSIONS.md stays with publishStanding.
  app.put("/api/knowledge/:skillId", async (c) => {
    const id = c.req.param("skillId");
    if (!AGENT_ID.test(id)) return c.json({ error: "bad_id" }, 400);
    const b = (await c.req.json().catch(() => null)) as { body?: unknown; base?: unknown } | null;
    if (typeof b?.body !== "string" || !b.body.trim() || b.body.length > 100_000 || typeof b.base !== "string") return c.json({ error: "the text is empty or too long" }, 422);
    const cid = await d.companyId();
    const skills = await d.paperclip.json<{ id: string; slug: string }[] | { items: { id: string; slug: string }[] }>("GET", `/companies/${cid}/skills`);
    const skill = (Array.isArray(skills) ? skills : skills.items).find((s) => s.id === id);
    if (!skill?.slug.startsWith("devai-")) return c.json({ error: "not a company standard" }, 404);
    const cur = await d.paperclip.json<{ content: string }>("GET", `/companies/${cid}/skills/${id}/files?path=SKILL.md`);
    const front = cur.content.match(/^---[\s\S]*?---\s*/)?.[0] ?? "";
    if (cur.content.slice(front.length) !== b.base) return c.json({ error: "The text was changed meanwhile: reload the page and edit again." }, 409);
    await d.paperclip.json("PATCH", `/companies/${cid}/skills/${id}/files`, { path: "SKILL.md", content: front + b.body.trimEnd() + "\n" });
    return c.json({ ok: true });
  });

  app.put("/api/agents/:id/role", async (c) => {
    const id = c.req.param("id");
    if (!AGENT_ID.test(id)) return c.json({ error: "bad_id" }, 400);
    const b = (await c.req.json().catch(() => null)) as { content?: unknown; baseHash?: unknown } | null;
    if (typeof b?.content !== "string" || !b.content.trim() || b.content.length > 40_000) return c.json({ error: "the role text is empty or too long" }, 422);
    const cur = await readFile(id, "AGENTS.md");
    if (!cur) return c.json({ error: "the agent has no instructions file" }, 404);
    if (b.baseHash !== cur.contentHash) return c.json({ error: "changed" }, 409);
    const { company } = splitRules(cur.content);
    await d.paperclip.json("PUT", `/agents/${id}/instructions-bundle/file`, { path: "AGENTS.md", content: joinRules(company, b.content), baseHash: cur.contentHash });
    return c.json({ ok: true });
  });
  // The company rules are the same in every agent's AGENTS.md: a change is written to all of them, each keeping its role.
  app.put("/api/company/rules", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { content?: unknown } | null;
    if (typeof b?.content !== "string" || !b.content.trim() || b.content.length > 60_000) return c.json({ error: "the rules are empty or too long" }, 422);
    const cid = await d.companyId();
    const agents = (await d.paperclip.json<{ id: string; name: string; status: string }[]>("GET", `/companies/${cid}/agents`)).filter((a) => a.status !== "terminated");
    const updated: string[] = [];
    for (const a of agents) {
      const cur = await readFile(a.id, "AGENTS.md");
      if (!cur) continue;
      const { role } = splitRules(cur.content);
      await d.paperclip.json("PUT", `/agents/${a.id}/instructions-bundle/file`, { path: "AGENTS.md", content: joinRules(b.content, role), baseHash: cur.contentHash });
      updated.push(a.name);
    }
    return c.json({ updated });
  });

  // ---------- push notifications ----------
  let vapid = kvGet(d.db, "push:vapid");
  if (!vapid) {
    vapid = JSON.stringify(webpush.generateVAPIDKeys());
    kvSet(d.db, "push:vapid", vapid);
  }
  const keys = JSON.parse(vapid) as { publicKey: string; privateKey: string };
  // web-push accepts only https: or mailto:; Console on http://localhost signs with a placeholder mail address.
  const subject = d.vapidSubject ?? (d.publicOrigin.startsWith("https://") ? d.publicOrigin : "mailto:console@devai.invalid");
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
  app.get("/api/push/key", (c) => c.json({ publicKey: keys.publicKey }));
  app.post("/api/push/subscribe", async (c) => {
    const sub = (await c.req.json().catch(() => null)) as { endpoint?: string } | null;
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint)) return c.json({ error: "bad_subscription" }, 422);
    kvSet(d.db, `push:sub:${Buffer.from(sub.endpoint).toString("base64url").slice(-64)}`, JSON.stringify(sub));
    return c.json({ ok: true });
  });
  app.post("/api/push/test", async (c) => {
    const n = await sendPush(d.db, { title: "DevAI Console", body: "Notifications work", url: "/" });
    return c.json({ sent: n });
  });
}

export async function sendPush(db: DatabaseSync, msg: { title: string; body: string; url: string }) {
  const rows = db.prepare("SELECT key, value FROM kv WHERE key LIKE 'push:sub:%'").all() as { key: string; value: string }[];
  let sent = 0;
  for (const r of rows) {
    try {
      await webpush.sendNotification(JSON.parse(r.value), JSON.stringify(msg), { TTL: 3600 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) db.prepare("DELETE FROM kv WHERE key = ?").run(r.key);
    }
  }
  return sent;
}

// An agent reply in a chat → push. The event arrives instantly (Paperclip live events); the chat is
// identified from the chat list, the text from the comment itself. The first 140 characters go into the notification.
export function startChatReplyPush(d: FeatureDeps, events: { subscribe: (fn: (e: { type: string; payload?: Record<string, unknown> }) => void) => () => void }, isEnabled: () => boolean) {
  let chats: { at: number; map: Map<string, string> } | null = null;
  const chatAgent = async (issueId: string) => {
    if (!chats || Date.now() - chats.at > 60_000) {
      const cid = await d.companyId();
      const list = await d.paperclip.json<{ id: string; conversationAgentId: string | null }[]>("GET", `/companies/${cid}/chats`);
      chats = { at: Date.now(), map: new Map(list.filter((c) => c.conversationAgentId).map((c) => [c.id, c.conversationAgentId!])) };
    }
    return chats.map.get(issueId) ?? null;
  };
  events.subscribe((e) => {
    if (e.type !== "activity.logged") return;
    const row = e.payload as { action?: string; actorType?: string; entityId?: string; agentId?: string; details?: { commentId?: string } } | undefined;
    if (row?.action !== "issue.comment_added" || row.actorType !== "agent" || !row.entityId || !isEnabled()) return;
    void (async () => {
      const agentId = await chatAgent(row.entityId!);
      if (!agentId) return; // not a chat: a comment on an issue
      const cid = await d.companyId();
      const agents = await d.paperclip.json<{ id: string; name: string }[]>("GET", `/companies/${cid}/agents`);
      const name = agents.find((a) => a.id === (row.agentId ?? agentId))?.name ?? "Agent";
      const comment = row.details?.commentId
        ? await d.paperclip.json<{ body?: string }>("GET", `/issues/${row.entityId}/comments/${row.details.commentId}`).catch(() => null)
        : null;
      const text = (comment?.body ?? "").replace(/[#*_`>[\]]/g, "").replace(/\s+/g, " ").trim();
      await sendPush(d.db, { title: `${name} replied in chat`, body: text ? (text.length > 140 ? `${text.slice(0, 140)}…` : text) : "New message", url: `/chats/${agentId}` });
    })().catch(() => { /* Paperclip unavailable: skip the notification */ });
  });
}

// New Inbox items → push (every 30 s; the first snapshot is not sent).
export function startAttentionPush(d: FeatureDeps, isEnabled: (kind: string) => boolean) {
  const seen = new Set<string>();
  let primed = false;
  const tick = async () => {
    try {
      const cid = await d.companyId();
      const feed = await d.paperclip.json<{ items: { id: string; sourceKind: string; subject: { title: string | null }; relatedIssue: { id: string; title: string | null } | null; originAgentName: string | null; whyNow: string }[] }>("GET", `/companies/${cid}/attention?limit=100`);
      for (const it of feed.items) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        if (!primed || !isEnabled(it.sourceKind)) continue;
        const title = it.sourceKind === "approval" ? "Approval needed" : it.sourceKind === "issue_thread_interaction" ? "Question from an agent" : "Needs attention";
        await sendPush(d.db, {
          title: `${title}${it.originAgentName ? ` · ${it.originAgentName}` : ""}`,
          body: it.subject.title ?? it.relatedIssue?.title ?? it.whyNow,
          url: it.relatedIssue ? `/tasks/${it.relatedIssue.id}` : "/inbox",
        });
      }
      primed = true;
    } catch {
      /* Paperclip unavailable: try again later */
    } finally {
      setTimeout(tick, 30_000);
    }
  };
  void tick();
}

const ROLE_SEP = "\n\n---\n\n";
/** AGENTS.md as written by company/sync.py: company rules, a separator line, the role. Without the separator it is all role. */
export function splitRules(text: string): { company: string; role: string } {
  const i = text.indexOf(ROLE_SEP);
  return i < 0 ? { company: "", role: text } : { company: text.slice(0, i), role: text.slice(i + ROLE_SEP.length) };
}
export function joinRules(company: string, role: string): string {
  const c = company.trim(), r = role.trim();
  return (c ? c + ROLE_SEP + r : r) + "\n";
}
