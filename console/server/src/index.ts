import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { LoginLimiter, Sessions } from "./auth.js";
import { assertConfig, config } from "./config.js";
import { openDb } from "./db.js";
import { EventHub } from "./events.js";
import { Paperclip } from "./paperclip.js";
import { effectivePasswordHash, registerFeatures, startAttentionPush, startChatReplyPush } from "./features.js";
import { Deferred, registerDeferred } from "./deferred.js";
import { Comments, registerComments } from "./comments.js";
import { Memory, registerMemory } from "./memory.js";
import { Watchdogs } from "./watchdogs.js";
import { LessonsGuard } from "./lessons.js";
import { agentVerifier } from "./agent-auth.js";
import { registerAgentApi } from "./agent-api.js";
import { Artifacts, registerArtifactRoutes, serveArt } from "./artifacts.js";
import { registerControlRoutes } from "./control-routes.js";
import { Ops, parsePortRange } from "./ops.js";
import { AgentRequests } from "./requests.js";
import { SecretsAdmin } from "./secrets-admin.js";
import { Connections, registerConnections } from "./connections.js";
import { sendPush } from "./features.js";
import { registerTeam } from "./team.js";
import { readNativeSearch } from "./search.js";

assertConfig();
const db = openDb(config.dataDir);
const paperclip = new Paperclip(config.paperclipUrl, () => config.boardKey);

// Console serves one company: the first one the board key can see.
let companyId: string | null = null;
async function getCompanyId(): Promise<string> {
  if (companyId) return companyId;
  const list = await paperclip.json<{ id: string }[]>("GET", "/companies");
  if (!list[0]) throw new Error("Paperclip has no company yet");
  companyId = list[0].id;
  return companyId;
}

const events = new EventHub(paperclip, getCompanyId, { db, wsBase: config.paperclipUrl.replace(/^http/, "ws") });

const sessions = new Sessions(db, config.sessionDays);
const passwordHash = effectivePasswordHash(db, () => config.passwordHash);
const notify = (m: { title: string; body: string; url: string }) => sendPush(db, m).catch(() => 0);
const artifacts = new Artifacts({ db, paperclip, dir: config.artifactsDir, artOrigin: config.artOrigin, consoleOrigin: config.publicOrigin, notify });
const previewPorts = config.previewPorts ? parsePortRange(config.previewPorts) : null;
if (config.previewPorts && !previewPorts) throw new Error(`CONSOLE_PREVIEW_PORTS: expected a range like "4101-4110", got ${config.previewPorts}`);
const ops = new Ops({
  db, paperclip, companyId: getCompanyId, triggersDir: config.triggersDir, previewsDir: config.previewsDir,
  previewUrl: config.previewUrl, previewPorts: previewPorts ?? undefined, log: console, notify,
});
const secretsAdmin = new SecretsAdmin({ paperclip, companyId: getCompanyId, ops, triggersDir: config.triggersDir });
const requests = new AgentRequests({ db, paperclip, ops, secrets: secretsAdmin, notify });
const deferred = new Deferred(db, paperclip, getCompanyId, console, (projectId) => artifacts.trashProject(projectId));
deferred.resume();
const featureDeps = {
  db, paperclip, sessions, companyId: getCompanyId, passwordHash,
  backupsDir: config.backupsDir, triggersDir: config.triggersDir, catalogFile: config.catalogFile, publicOrigin: config.publicOrigin,
  vapidSubject: config.vapidSubject, adminUrl: config.adminUrl,
};
const app = createApp({
  auth: {
    sessions,
    limiter: new LoginLimiter(),
    passwordHash,
    secureCookies: config.secureCookies,
    days: config.sessionDays,
  },
  paperclip,
  events,
  allowedOrigins: [config.publicOrigin, ...config.extraOrigins],
  webDist: config.webDist,
  companyId: getCompanyId,
  db,
  extend: (a) => {
    registerFeatures(a, featureDeps);
    registerDeferred(a, deferred, db);
    registerComments(a, new Comments(db, paperclip), paperclip);
    registerMemory(a, new Memory({ root: config.agentMemoryDir, paperclip, companyId: getCompanyId }));
    registerArtifactRoutes(a, artifacts);
    registerControlRoutes(a, { secrets: secretsAdmin, requests, ops });
    registerConnections(a, new Connections({ paperclip, companyId: getCompanyId, secrets: secretsAdmin, ops, db, catalogFile: config.catalogFile, triggersDir: config.triggersDir }));
    registerTeam(a, { paperclip, companyId: getCompanyId, catalogFile: config.catalogFile, search: () => readNativeSearch(db) });
  },
  extendPublic: (a) => {
    registerAgentApi(a, { verify: agentVerifier(config.paperclipUrl), paperclip, companyId: getCompanyId, artifacts, ops, requests });
  },
  art: { host: new URL(config.artOrigin).hostname, origin: config.artOrigin, handle: (c) => serveArt(c, artifacts, config.publicOrigin) },
});

// Which events are sent as push notifications is a Console setting (prefs:notify).
startAttentionPush(featureDeps, (kind) => {
  const row = db.prepare("SELECT value FROM kv WHERE key = 'prefs:notify'").get() as { value: string } | undefined;
  const prefs = row ? (JSON.parse(row.value) as Record<string, boolean>) : {};
  const group = kind === "approval" ? "approvals" : kind === "issue_thread_interaction" ? "questions" : "alerts";
  return prefs[group] !== false;
});

// Agent replies in chats are pushed too (turned off in Settings → Notifications).
startChatReplyPush(featureDeps, events, () => {
  const row = db.prepare("SELECT value FROM kv WHERE key = 'prefs:notify'").get() as { value: string } | undefined;
  return (row ? (JSON.parse(row.value) as Record<string, boolean>) : {}).chats !== false;
});

// Agent request cards resolved in the Paperclip panel instead of Console are completed here.
events.subscribe((e) => {
  if (e.type !== "activity.logged") return;
  const row = e.payload as { action?: string; details?: { interactionId?: string } } | undefined;
  const id = row?.details?.interactionId;
  if (!id) return;
  if (row.action === "issue.thread_interaction_accepted") void requests.onResolved(id, true).catch(() => undefined);
  if (row.action === "issue.thread_interaction_rejected") void requests.onResolved(id, false).catch(() => undefined);
});

// Ops: preview and project job commands run only through agent isolation; preview routes go to Caddy.
ops.start();
// Artifacts of deleted projects go to the trash, and from the trash after 30 days for good.
setInterval(() => void getCompanyId().then((cid) => artifacts.reconcile(cid)).catch(() => undefined), 3_600_000).unref();

// Agent lessons: once an hour strip "date [DEV-12]" prefixes (CORE §7); violations show on the agent page.
new LessonsGuard(paperclip, getCompanyId, db).start();

// CEO watchdog over active root issues (Paperclip Task Watchdog).
new Watchdogs(paperclip, getCompanyId, db).start(events);

// Polling survives Paperclip outages: errors only mark the link as lost.
events.start();

serve({ fetch: app.fetch, port: config.port }, (info) => console.log(`DevAI Console listening on port ${info.port}`));
