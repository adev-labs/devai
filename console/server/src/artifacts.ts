import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Context, Hono } from "hono";
import type { Paperclip } from "./paperclip.js";

// Artifacts are what agents show the board: clickable mockups and sites, diagrams (Mermaid/SVG),
// image galleries, documents. Each publish creates a new immutable version; the artifact link
// always points at the latest one, and a version link never changes.
//
// They are served from a separate origin (artOrigin): agents write the mockup code, and it must not run
// on the Console origin, where the board's login lives. Files there are served only behind a signed link, and a
// "bridge" (/_bridge.js) in every page lets Console pick elements for comments.

export type ArtifactKind = "page" | "diagram" | "gallery" | "doc";
export interface ArtifactFile { path: string; data: Uint8Array }

export interface ArtifactsDeps {
  db: DatabaseSync;
  paperclip: Paperclip;
  dir: string;
  artOrigin: string;
  consoleOrigin: string;
  notify?: (msg: { title: string; body: string; url: string }) => Promise<unknown>;
}

const LIMITS = { files: 400, total: 80 * 1024 * 1024, file: 30 * 1024 * 1024 };
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const TRASH_DAYS = 30;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".otf": "font/otf", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
  ".mmd": "text/plain; charset=utf-8", ".map": "application/json", ".wasm": "application/wasm", ".mp4": "video/mp4",
  ".webm": "video/webm", ".pdf": "application/pdf", ".xml": "application/xml",
};

export interface ArtifactRow {
  id: string; slug: string; project_id: string | null; issue_id: string | null; agent_id: string | null;
  title: string; kind: ArtifactKind; latest_version: number; created_at: number; updated_at: number; deleted_at: number | null;
}
interface VersionRow { artifact_id: string; version: number; entry: string; files: string; size: number; note: string | null; issue_id: string | null; agent_id: string | null; created_at: number }
interface CommentRow { id: string; artifact_id: string; version: number; anchor: string | null; body: string; author: string; status: string; forwarded: number; issue_comment_id: string | null; created_at: number }

export function slugify(s: string) {
  const ascii = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const t = ascii.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  // Titles without Latin letters still need distinct slugs, or different artifacts would merge into one.
  return t || (s.trim() ? `artifact-${createHmac("sha256", "slug").update(s.trim()).digest("hex").slice(0, 8)}` : "artifact");
}

/** A safe relative path inside a version, or null. */
export function safePath(p: string): string | null {
  if (!p || p.length > 300 || p.includes("\0") || p.includes("\\")) return null;
  const n = posix.normalize(p.replace(/^\.\/+/, ""));
  if (n.startsWith("/") || n === "." || n.startsWith("../") || n === ".." || n.split("/").some((seg) => seg === ".." || seg === "")) return null;
  if (!/^[\p{L}\p{N}._\-/ ()@+]+$/u.test(n)) return null;
  return n;
}

export function detectKind(entry: string, files: string[]): ArtifactKind {
  const ext = extname(entry).toLowerCase();
  if (ext === ".mmd" || (ext === ".svg" && files.length === 1)) return "diagram";
  if (ext === ".md") return "doc";
  if (files.length > 0 && files.every((f) => IMAGE.test(f) && !f.toLowerCase().endsWith(".svg"))) return "gallery";
  return "page";
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export class Artifacts {
  constructor(private d: ArtifactsDeps) {
    mkdirSync(d.dir, { recursive: true });
  }

  // ---------- signed links ----------
  private key(): Buffer {
    const row = this.d.db.prepare("SELECT value FROM kv WHERE key = 'artifacts:key'").get() as { value: string } | undefined;
    if (row) return Buffer.from(JSON.parse(row.value) as string, "base64");
    const k = randomBytes(32);
    this.d.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('artifacts:key', ?, ?)").run(JSON.stringify(k.toString("base64")), Date.now());
    return k;
  }
  sign(id: string, version: number, ttlMs = 12 * 3600_000): string {
    // The expiry is rounded up to the hour: within an hour the link stays the same, so repeated page requests
    // (refresh every 30 s, previews in lists) do not reload the view; otherwise a document "jumped" while reading.
    const exp = Math.ceil((Date.now() + ttlMs) / 3_600_000) * 3600;
    const mac = createHmac("sha256", this.key()).update(`${id}:${version}:${exp}`).digest("base64url").slice(0, 32);
    return `${exp}.${mac}`;
  }
  verify(id: string, version: number, token: string): boolean {
    const [expS, mac] = token.split(".");
    const exp = Number(expS);
    if (!mac || !Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
    const want = createHmac("sha256", this.key()).update(`${id}:${version}:${exp}`).digest("base64url").slice(0, 32);
    return want.length === mac.length && timingSafeEqual(Buffer.from(want), Buffer.from(mac));
  }
  rawUrl(id: string, version: number, entry: string, ttlMs?: number) {
    return `${this.d.artOrigin}/r/${id}/${version}/${this.sign(id, version, ttlMs)}/${entry.split("/").map(encodeURIComponent).join("/")}`;
  }
  pageUrl(id: string, version?: number) {
    return `${this.d.consoleOrigin}/art/${id}${version ? `?v=${version}` : ""}`;
  }

  // ---------- data ----------
  get(id: string): ArtifactRow | undefined {
    return this.d.db.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as ArtifactRow | undefined;
  }
  versions(id: string): VersionRow[] {
    return this.d.db.prepare("SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC").all(id) as unknown as VersionRow[];
  }
  version(id: string, v: number): VersionRow | undefined {
    return this.d.db.prepare("SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?").get(id, v) as VersionRow | undefined;
  }
  comments(id: string): CommentRow[] {
    return this.d.db.prepare("SELECT * FROM artifact_comments WHERE artifact_id = ? ORDER BY created_at").all(id) as unknown as CommentRow[];
  }
  list(filter: { projectId?: string; issueId?: string; trash?: boolean }): (ArtifactRow & { open_comments: number })[] {
    const where = [filter.trash ? "deleted_at IS NOT NULL" : "deleted_at IS NULL"];
    const args: string[] = [];
    if (filter.projectId) { where.push("project_id = ?"); args.push(filter.projectId); }
    if (filter.issueId) { where.push("id IN (SELECT artifact_id FROM artifact_versions WHERE issue_id = ?)"); args.push(filter.issueId); }
    return this.d.db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM artifact_comments c WHERE c.artifact_id = a.id AND c.status = 'open') AS open_comments FROM artifacts a WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT 500`).all(...args) as unknown as (ArtifactRow & { open_comments: number })[];
  }

  // ---------- publishing (agent) ----------
  async publish(input: { agentId: string; issueId: string; title: string; slug?: string; kind?: ArtifactKind; entry?: string; note?: string; files: ArtifactFile[] }) {
    const files: ArtifactFile[] = [];
    let total = 0;
    for (const f of input.files) {
      const p = safePath(f.path);
      if (!p) throw new ArtifactError(`invalid file path: ${f.path}`);
      if (f.data.byteLength > LIMITS.file) throw new ArtifactError(`file larger than ${LIMITS.file / 1048576} MB: ${p}`);
      total += f.data.byteLength;
      files.push({ path: p, data: f.data });
    }
    if (!files.length) throw new ArtifactError("no files");
    if (files.length > LIMITS.files) throw new ArtifactError(`more than ${LIMITS.files} files`);
    if (total > LIMITS.total) throw new ArtifactError(`more than ${LIMITS.total / 1048576} MB in total`);
    const names = files.map((f) => f.path);
    const entry = (input.entry && safePath(input.entry)) || (names.includes("index.html") ? "index.html" : names.length === 1 ? names[0]! : names.find((n) => /\.(html?|mmd|md|svg)$/i.test(n)) ?? names[0]!);
    if (!names.includes(entry)) throw new ArtifactError(`entry file ${entry} is not among the uploaded files`);
    const kind = input.kind ?? detectKind(entry, names);
    const title = input.title.trim().slice(0, 160) || "Untitled";

    const issue = await this.d.paperclip.json<{ id: string; projectId: string | null; identifier: string }>("GET", `/issues/${input.issueId}`).catch(() => null);
    if (!issue) throw new ArtifactError("issue not found; pass --issue or run from an issue");
    const projectId = issue.projectId ?? null;
    const slug = slugify(input.slug || title);

    const now = Date.now();
    let art = this.d.db.prepare("SELECT * FROM artifacts WHERE COALESCE(project_id, '') = ? AND slug = ?").get(projectId ?? "", slug) as ArtifactRow | undefined;
    if (art?.deleted_at) {
      this.d.db.prepare("UPDATE artifacts SET deleted_at = NULL WHERE id = ?").run(art.id);
    }
    if (!art) {
      const id = randomUUID();
      this.d.db.prepare("INSERT INTO artifacts (id, slug, project_id, issue_id, agent_id, title, kind, latest_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)")
        .run(id, slug, projectId, issue.id, input.agentId, title, kind, now, now);
      art = this.get(id)!;
    }
    const version = art.latest_version + 1;
    const base = join(this.d.dir, art.id, `v${version}`);
    for (const f of files) {
      const target = join(base, f.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, f.data);
    }
    this.d.db.prepare("INSERT INTO artifact_versions (artifact_id, version, entry, files, size, note, issue_id, agent_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(art.id, version, entry, JSON.stringify(names), total, input.note?.slice(0, 1000) ?? null, issue.id, input.agentId, now);
    this.d.db.prepare("UPDATE artifacts SET latest_version = ?, title = ?, kind = ?, updated_at = ?, issue_id = ? WHERE id = ?").run(version, title, kind, now, issue.id, art.id);

    // The link in the issue is a "work product": one per issue + artifact pair, pointing at the latest version.
    const wpKey = `artifact:wp:${issue.id}:${art.id}`;
    if (!this.d.db.prepare("SELECT 1 FROM kv WHERE key = ?").get(wpKey)) {
      await this.d.paperclip.json("POST", `/issues/${issue.id}/work-products`, {
        type: "artifact", provider: "devai-console", externalId: art.id, title, url: this.pageUrl(art.id),
        projectId: projectId ?? undefined, status: "ready_for_review", summary: input.note?.slice(0, 500) ?? null,
      }).then(() => this.d.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, '1', ?)").run(wpKey, now)).catch(() => undefined);
    }
    if (input.agentId !== "board") void this.d.notify?.({ title: `New artifact: ${title}`, body: `${issue.identifier} · version ${version}`, url: `/art/${art.id}` });
    return { id: art.id, version, kind, url: this.pageUrl(art.id), versionUrl: this.pageUrl(art.id, version) };
  }

  // ---------- board review: seen / accepted ----------
  private kvGet<T>(key: string): T | null {
    const r = this.d.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : null;
  }
  private kvSet(key: string, value: unknown) {
    this.d.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, JSON.stringify(value), Date.now());
  }
  markSeen(id: string, version: number) {
    if (version > (this.kvGet<number>(`art:seen:${id}`) ?? 0)) this.kvSet(`art:seen:${id}`, version);
  }
  accepted(id: string) {
    return this.kvGet<{ version: number; at: number }>(`art:accepted:${id}`);
  }
  /** What waits for the board: new versions not yet opened or accepted. */
  review() {
    return this.list({}).filter((a) => {
      const seen = this.kvGet<number>(`art:seen:${a.id}`) ?? 0;
      const acc = this.accepted(a.id)?.version ?? 0;
      return a.latest_version > Math.max(seen, acc);
    }).map((a) => ({ ...a, seen_version: this.kvGet<number>(`art:seen:${a.id}`) ?? 0, accepted: this.accepted(a.id) }));
  }
  /** Publications in an issue, shown as cards in its feed at the moment of publishing. */
  timeline(issueId: string) {
    const rows = this.d.db.prepare(`SELECT v.artifact_id, v.version, v.entry, v.files, v.note, v.agent_id, v.created_at, a.title, a.kind, a.latest_version, a.deleted_at
      FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id WHERE v.issue_id = ? ORDER BY v.created_at`).all(issueId) as unknown as
      { artifact_id: string; version: number; entry: string; files: string; note: string | null; agent_id: string | null; created_at: number; title: string; kind: ArtifactKind; latest_version: number; deleted_at: number | null }[];
    return rows.filter((r) => !r.deleted_at).map((r) => {
      const thumb = r.kind === "gallery" ? (JSON.parse(r.files) as string[])[0] ?? r.entry : r.entry;
      return { artifactId: r.artifact_id, version: r.version, latest: r.latest_version, title: r.title, kind: r.kind, note: r.note, agentId: r.agent_id, createdAt: new Date(r.created_at).toISOString(), thumb: this.rawUrl(r.artifact_id, r.version, thumb), accepted: this.accepted(r.artifact_id) };
    });
  }

  /**
   * Accept: a mark in Console and a reply to the assignee. If an acceptance card from an agent is pending on the
   * issue, it is accepted (Paperclip wakes the assignee). Otherwise, while the issue is open, a short comment.
   */
  async accept(id: string, version: number): Promise<{ how: "card" | "comment" | "mark" }> {
    const art = this.get(id);
    if (!art || art.deleted_at) throw new ArtifactError("artifact not found");
    this.kvSet(`art:accepted:${id}`, { version, at: Date.now() });
    this.markSeen(id, version);
    const issueId = this.version(id, version)?.issue_id ?? art.issue_id;
    if (!issueId) return { how: "mark" };
    const cards = await this.d.paperclip.json<{ id: string; kind: string; status: string; idempotencyKey?: string | null; createdByAgentId?: string | null }[]>("GET", `/issues/${issueId}/interactions`).catch(() => []);
    const pending = (Array.isArray(cards) ? cards : []).filter((c) => c.status === "pending" && c.kind === "request_confirmation" && c.createdByAgentId && !(c.idempotencyKey ?? "").startsWith("console:"));
    if (pending.length === 1) {
      await this.d.paperclip.json("POST", `/issues/${issueId}/interactions/${pending[0]!.id}/accept`, {});
      return { how: "card" };
    }
    const issue = await this.d.paperclip.json<{ status: string }>("GET", `/issues/${issueId}`).catch(() => null);
    if (!issue || issue.status === "done" || issue.status === "cancelled") return { how: "mark" };
    await this.d.paperclip.json("POST", `/issues/${issueId}/comments`, { body: `Accepted: ["${art.title}" v${version}](${this.pageUrl(id, version)}).`, clientRequestId: randomUUID() });
    return { how: "comment" };
  }

  /** An issue document (report, article) as an artifact snapshot: viewing, paragraph comments, Accept. */
  async fromDocument(issueId: string, key: string) {
    const doc = await this.d.paperclip.json<{ key: string; title: string | null; body: string }>("GET", `/issues/${issueId}/documents/${encodeURIComponent(key)}`);
    const issue = await this.d.paperclip.json<{ assigneeAgentId: string | null }>("GET", `/issues/${issueId}`);
    const name = `${slugify(key)}.md`;
    return this.publish({ agentId: issue.assigneeAgentId ?? "board", issueId, title: doc.title || key, slug: `doc-${slugify(key)}`, kind: "doc", files: [{ path: name, data: new TextEncoder().encode(doc.body) }], note: "snapshot of the issue document" });
  }

  // ---------- comments ----------
  async addComment(input: { artifactId: string; version: number; body: string; anchor?: unknown }) {
    const art = this.get(input.artifactId);
    if (!art || art.deleted_at) throw new ArtifactError("artifact not found");
    const body = input.body.trim().slice(0, 4000);
    if (!body) throw new ArtifactError("empty comment");
    const anchor = input.anchor ? JSON.stringify(input.anchor).slice(0, 2000) : null;
    const id = randomUUID();
    this.d.db.prepare("INSERT INTO artifact_comments (id, artifact_id, version, anchor, body, author, created_at) VALUES (?, ?, ?, ?, ?, 'board', ?)")
      .run(id, art.id, input.version, anchor, body, Date.now());
    // A board comment goes to the assignee right away.
    await this.forward(id);
    return id;
  }

  async forward(commentId: string) {
    const c = this.d.db.prepare("SELECT * FROM artifact_comments WHERE id = ?").get(commentId) as CommentRow | undefined;
    if (!c || c.forwarded) return;
    const art = this.get(c.artifact_id)!;
    const v = this.version(art.id, c.version);
    const issueId = v?.issue_id ?? art.issue_id;
    const a = c.anchor ? (JSON.parse(c.anchor) as { label?: string; selector?: string; path?: string; image?: string }) : null;
    const where = a ? [a.label ? `element "${a.label}"` : null, a.selector ? `\`${a.selector}\`` : null, a.path ? `page ${a.path}` : null, a.image ? `image ${a.image}` : null].filter(Boolean).join(", ") : "";
    const text = [
      `Comment on the artifact ["${art.title}" v${c.version}](${this.pageUrl(art.id, c.version)}):`,
      where ? `Where: ${where}` : null,
      "",
      c.body.split("\n").map((l) => `> ${l}`).join("\n"),
      "",
      "Fix it and publish a new version with the same `devai publish … --slug " + art.slug + "`.",
    ].filter((x) => x !== null).join("\n");
    if (!issueId) return;
    const res = await this.d.paperclip.json<{ id: string }>("POST", `/issues/${issueId}/comments`, { body: text, clientRequestId: randomUUID(), reopen: true }).catch(() => null);
    this.d.db.prepare("UPDATE artifact_comments SET forwarded = 1, issue_comment_id = ? WHERE id = ?").run(res?.id ?? null, c.id);
  }

  setCommentStatus(id: string, status: "open" | "resolved") {
    this.d.db.prepare("UPDATE artifact_comments SET status = ? WHERE id = ?").run(status, id);
  }

  // ---------- deletion ----------
  trash(id: string) {
    this.d.db.prepare("UPDATE artifacts SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(Date.now(), id);
  }
  restore(id: string) {
    this.d.db.prepare("UPDATE artifacts SET deleted_at = NULL WHERE id = ?").run(id);
  }
  trashProject(projectId: string) {
    this.d.db.prepare("UPDATE artifacts SET deleted_at = ? WHERE project_id = ? AND deleted_at IS NULL").run(Date.now(), projectId);
  }
  /** Projects deleted in Paperclip go to the trash; from the trash after 30 days for good. */
  async reconcile(companyId: string) {
    const projects = await this.d.paperclip.json<{ id: string }[]>("GET", `/companies/${companyId}/projects`);
    const alive = new Set(projects.map((p) => p.id));
    const owned = this.d.db.prepare("SELECT DISTINCT project_id FROM artifacts WHERE project_id IS NOT NULL AND deleted_at IS NULL").all() as { project_id: string }[];
    for (const r of owned) if (!alive.has(r.project_id)) this.trashProject(r.project_id);
    const old = this.d.db.prepare("SELECT id FROM artifacts WHERE deleted_at IS NOT NULL AND deleted_at < ?").all(Date.now() - TRASH_DAYS * 86_400_000) as { id: string }[];
    for (const r of old) {
      rmSync(join(this.d.dir, r.id), { recursive: true, force: true });
      this.d.db.prepare("DELETE FROM artifacts WHERE id = ?").run(r.id);
    }
  }

  // ---------- serving (art origin) ----------
  /** A version file, or a wrapper page for diagrams and documents. */
  serve(id: string, version: number, rel: string, raw: boolean): { body: Uint8Array | string; type: string } | null {
    const v = this.version(id, version);
    const art = this.get(id);
    if (!v || !art || art.deleted_at) return null;
    const p = safePath(rel || v.entry);
    if (!p) return null;
    const file = join(this.d.dir, id, `v${version}`, p);
    if (!existsSync(file)) return null;
    const ext = extname(p).toLowerCase();
    const data = readFileSync(file);
    if (!raw && p === v.entry && (ext === ".mmd" || ext === ".md" || ext === ".svg")) {
      return { body: wrapper(ext, data.toString("utf8"), art.title), type: "text/html; charset=utf-8" };
    }
    if (ext === ".html" || ext === ".htm") {
      const html = data.toString("utf8");
      const tag = `<script src="/_bridge.js"></script>`;
      return { body: /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${tag}</body>`) : html + tag, type: MIME[ext]! };
    }
    return { body: data, type: MIME[ext] ?? "application/octet-stream" };
  }
}

export class ArtifactError extends Error {}

function wrapper(ext: string, src: string, title: string): string {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>html,body{margin:0;background:#fff;color:#17181c;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:28px 20px}.dia{display:flex;justify-content:center;padding:24px 12px}.dia svg{width:100%!important;max-width:1100px!important;height:auto}
article h1,article h2,article h3{line-height:1.25}article pre{background:#f4f4f2;padding:12px;border-radius:8px;overflow:auto}article code{background:#f4f4f2;padding:1px 4px;border-radius:4px}
article table{border-collapse:collapse}article td,article th{border:1px solid #ddd;padding:6px 10px}article img{max-width:100%}</style></head><body>`;
  if (ext === ".mmd") {
    return `${head}<div class="dia"><pre class="mermaid">${esc(src)}</pre></div>
<script src="https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js"></script>
<script>mermaid.initialize({startOnLoad:true,securityLevel:"strict",theme:"neutral",flowchart:{htmlLabels:false}});</script>
<script src="/_bridge.js"></script></body></html>`;
  }
  if (ext === ".svg") return `${head}<div class="dia">${src}</div><script src="/_bridge.js"></script></body></html>`;
  return `${head}<article class="wrap" id="doc"></article><script type="text/plain" id="src">${src.replace(/<\/script/gi, "<\\/script")}</script>
<script src="https://cdn.jsdelivr.net/npm/marked@15.0.7/marked.min.js"></script>
<script>document.getElementById("doc").innerHTML=marked.parse(document.getElementById("src").textContent);</script>
<script src="/_bridge.js"></script></body></html>`;
}

/** The bridge inside a view: comment mode (element picking), comment pins, a page message. */
export function bridgeScript(parentOrigin: string): string {
  return `(function(){
if (window.parent === window) return;
var P = ${JSON.stringify(parentOrigin)}, mode = "play", pins = [], box = null, layer = null;
function post(m){ m.source = "devai-art"; parent.postMessage(m, P); }
function rel(){ var s = location.pathname.split("/").slice(5).join("/"); return decodeURIComponent(s); }
function cssPath(el){
  if (!el || el.nodeType !== 1) return "";
  var parts = [];
  while (el && el.nodeType === 1 && el !== document.body && parts.length < 12) {
    if (el.id && /^[A-Za-z][\\w-]*$/.test(el.id)) { parts.unshift("#" + el.id); break; }
    var tag = el.tagName.toLowerCase(), i = 1, sib = el;
    while ((sib = sib.previousElementSibling)) if (sib.tagName === el.tagName) i++;
    parts.unshift(tag + ":nth-of-type(" + i + ")");
    el = el.parentElement;
  }
  return parts.join(" > ");
}
function label(el){
  var g = el.closest && el.closest("g.node, g.edgeLabel, g.cluster");
  if (g) el = g;
  var t = (el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title"))) || (el.innerText || el.textContent || "");
  t = String(t).replace(/\\s+/g, " ").trim();
  return t ? t.slice(0, 80) : el.tagName.toLowerCase();
}
function target(el){ var g = el.closest && el.closest("g.node, g.edgeLabel, g.cluster, button, a, input, select, textarea, img, label, h1, h2, h3, li, td, th, p, section, article, header, footer, nav, form"); return g || el; }
function ensure(){
  if (!box) { box = document.createElement("div"); box.style.cssText = "position:fixed;pointer-events:none;border:2px solid #2747D9;background:rgba(39,71,217,.08);border-radius:4px;z-index:2147483646;display:none;transition:all .05s"; document.documentElement.appendChild(box); }
  if (!layer) { layer = document.createElement("div"); layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;z-index:2147483645"; document.documentElement.appendChild(layer); }
}
function show(el){ ensure(); var r = el.getBoundingClientRect(); box.style.display = "block"; box.style.left = r.left - 2 + "px"; box.style.top = r.top - 2 + "px"; box.style.width = r.width + 4 + "px"; box.style.height = r.height + 4 + "px"; }
function draw(){
  ensure(); layer.innerHTML = "";
  var here = rel();
  pins.forEach(function(p){
    if (p.path && p.path !== here) return;
    var el = null; try { el = p.selector ? document.querySelector(p.selector) : null; } catch(e) {}
    var x, y;
    if (el) { var r = el.getBoundingClientRect(); var ox = typeof p.ox === "number" ? p.ox : 1, oy = typeof p.oy === "number" ? p.oy : 0; x = r.left + scrollX + ox * r.width - 11; y = r.top + scrollY + oy * r.height - 11; }
    else if (typeof p.x === "number") { x = p.x * document.documentElement.scrollWidth; y = p.y * document.documentElement.scrollHeight; }
    else return;
    var b = document.createElement("button");
    b.textContent = p.n; b.title = p.text || "";
    b.style.cssText = "position:absolute;left:" + x + "px;top:" + y + "px;width:22px;height:22px;border-radius:11px;border:2px solid #fff;background:" + (p.resolved ? "#16794A" : "#2747D9") + ";color:#fff;font:600 11px system-ui;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.3);padding:0";
    b.onclick = function(e){ e.preventDefault(); e.stopPropagation(); post({ type: "open-comment", id: p.id }); };
    layer.appendChild(b);
  });
}
document.addEventListener("mousemove", function(e){ if (mode === "comment") show(target(e.target)); }, true);
document.addEventListener("click", function(e){
  if (mode !== "comment") return;
  e.preventDefault(); e.stopPropagation();
  var el = target(e.target), r = el.getBoundingClientRect(), doc = document.documentElement;
  post({ type: "pick", anchor: { selector: cssPath(el), label: label(el), path: rel(), x: (e.clientX + scrollX) / doc.scrollWidth, y: (e.clientY + scrollY) / doc.scrollHeight, ox: r.width ? (e.clientX - r.left) / r.width : 0, oy: r.height ? (e.clientY - r.top) / r.height : 0 }, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
}, true);
document.addEventListener("submit", function(e){ if (mode === "comment") e.preventDefault(); }, true);
window.addEventListener("message", function(e){
  if (e.origin !== P || !e.data) return;
  var d = e.data;
  if (d.type === "mode") { mode = d.mode; document.documentElement.style.cursor = mode === "comment" ? "crosshair" : ""; if (mode !== "comment" && box) box.style.display = "none"; }
  if (d.type === "pins") { pins = d.pins || []; draw(); }
  if (d.type === "focus") { try { var el = document.querySelector(d.selector); if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); show(el); setTimeout(function(){ if (mode !== "comment" && box) box.style.display = "none"; }, 1600); } } catch(x) {} }
});
window.addEventListener("resize", draw); window.addEventListener("load", function(){ draw(); setTimeout(draw, 600); });
function ready(){ post({ type: "ready", path: rel(), title: document.title }); }
window.addEventListener("hashchange", ready); window.addEventListener("popstate", ready); ready();
})();`;
}

export function registerArtifactRoutes(app: Hono, a: Artifacts) {
  // Board API (Console session).
  app.get("/api/artifacts", (c) => {
    const rows = a.list({ projectId: c.req.query("projectId") || undefined, issueId: c.req.query("issueId") || undefined, trash: c.req.query("trash") === "1" });
    // Card preview: the latest version's page or the first gallery image (signed link).
    return c.json(rows.map((r) => {
      const v = a.version(r.id, r.latest_version);
      const thumb = v ? (r.kind === "gallery" ? (JSON.parse(v.files) as string[])[0] ?? v.entry : v.entry) : null;
      return { ...r, thumb: v && thumb ? a.rawUrl(r.id, v.version, thumb) : null };
    }));
  });
  app.get("/api/artifacts/review", (c) => c.json(a.review().map((r) => {
    const v = a.version(r.id, r.latest_version);
    const thumb = v ? (r.kind === "gallery" ? (JSON.parse(v.files) as string[])[0] ?? v.entry : v.entry) : null;
    return { ...r, thumb: v && thumb ? a.rawUrl(r.id, v.version, thumb) : null };
  })));
  app.post("/api/artifacts/review/seen-all", (c) => {
    for (const r of a.review()) a.markSeen(r.id, r.latest_version);
    return c.json({ ok: true });
  });
  app.get("/api/artifacts/timeline", (c) => c.json(a.timeline(c.req.query("issueId") ?? "")));
  app.post("/api/artifacts/from-document", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { issueId?: string; key?: string } | null;
    try { return c.json(await a.fromDocument(String(b?.issueId ?? ""), String(b?.key ?? ""))); } catch (e) { return c.json({ error: (e as Error).message }, 422); }
  });
  app.post("/api/artifacts/:id/seen", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { version?: number } | null;
    a.markSeen(c.req.param("id"), Number(b?.version) || 0);
    return c.json({ ok: true });
  });
  app.post("/api/artifacts/:id/accept", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { version?: number } | null;
    try { return c.json(await a.accept(c.req.param("id"), Number(b?.version) || 1)); } catch (e) { return c.json({ error: (e as Error).message }, 422); }
  });
  app.get("/api/artifacts/:id", (c) => {
    const art = a.get(c.req.param("id"));
    if (!art) return c.json({ error: "not_found" }, 404);
    const versions = a.versions(art.id).map((v) => ({ ...v, files: JSON.parse(v.files) as string[], url: a.rawUrl(art.id, v.version, v.entry), base: a.rawUrl(art.id, v.version, "") }));
    return c.json({ ...art, versions, accepted: a.accepted(art.id), comments: a.comments(art.id).map((x) => ({ ...x, anchor: x.anchor ? JSON.parse(x.anchor) : null })) });
  });
  app.post("/api/artifacts/:id/comments", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { version?: number; body?: string; anchor?: unknown } | null;
    try {
      return c.json({ id: await a.addComment({ artifactId: c.req.param("id"), version: Number(b?.version) || 1, body: String(b?.body ?? ""), anchor: b?.anchor }) });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 422);
    }
  });
  app.patch("/api/artifacts/:id/comments/:cid", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { status?: string } | null;
    if (b?.status === "open" || b?.status === "resolved") a.setCommentStatus(c.req.param("cid"), b.status);
    return c.json({ ok: true });
  });
  app.delete("/api/artifacts/:id", (c) => {
    a.trash(c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/artifacts/:id/restore", (c) => {
    a.restore(c.req.param("id"));
    return c.json({ ok: true });
  });
}

export async function serveArt(c: Context, a: Artifacts, consoleOrigin: string): Promise<Response> {
  const headers = (type: string) => ({
    "content-type": type,
    "content-security-policy": `default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https:; img-src * data: blob:; font-src * data:; connect-src *; frame-ancestors ${consoleOrigin}`,
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=300",
  });
  const path = new URL(c.req.url).pathname;
  if (path === "/_bridge.js") return new Response(bridgeScript(consoleOrigin), { headers: headers("text/javascript; charset=utf-8") });
  let m = path.match(/^\/r\/([0-9a-f-]{36})\/(\d+)\/([^/]+)\/?(.*)$/);
  // Absolute paths from built sites (/assets/x.js) are resolved by the Referer of a page of the same version.
  if (!m) {
    const ref = c.req.header("referer");
    const rm = ref ? new URL(ref, "http://x").pathname.match(/^\/r\/([0-9a-f-]{36})\/(\d+)\/([^/]+)\//) : null;
    if (rm) m = [path, rm[1]!, rm[2]!, rm[3]!, path.replace(/^\//, "")] as unknown as RegExpMatchArray;
  }
  if (!m) return new Response("Not found", { status: 404 });
  const [, id, ver, token, rest] = m as unknown as [string, string, string, string, string];
  if (!a.verify(id, Number(ver), token)) return new Response("This link has expired. Open the artifact again from Console.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
  let file: string;
  try { file = decodeURIComponent(rest); } catch { return new Response("Not found", { status: 404 }); }
  const out = a.serve(id, Number(ver), file, new URL(c.req.url).searchParams.has("raw"));
  if (!out) return new Response("Not found", { status: 404 });
  return new Response(out.body as BodyInit, { headers: headers(out.type) });
}
