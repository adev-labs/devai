import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { Shell } from "../components/Shell";
import { timeAgo } from "../format";
import { Dropdown, Menu, Sheet, useIsMobile, useUi } from "../components/ui";
import { useAgentMap, useProjects } from "../data";

// Agent artifacts, in the spirit of Claude artifacts: a live view of a mockup/diagram/document, a comment mode
// (click an element → the comment goes to the assignee's issue), versions, phone/desktop sizes.
// The view itself is served from a separate origin (http://127.0.0.1:8420) in an iframe and talks to Console via a postMessage bridge.

export type ArtKind = "page" | "diagram" | "gallery" | "doc";
export interface ArtRow { id: string; slug: string; project_id: string | null; issue_id: string | null; agent_id: string | null; title: string; kind: ArtKind; latest_version: number; updated_at: number; deleted_at: number | null; open_comments: number; thumb: string | null }
interface Anchor { selector?: string; label?: string; path?: string; x?: number; y?: number; ox?: number; oy?: number; image?: string }
interface ArtVersion { version: number; entry: string; files: string[]; size: number; note: string | null; issue_id: string | null; agent_id: string | null; created_at: number; url: string; base: string }
interface ArtComment { id: string; version: number; anchor: Anchor | null; body: string; author: "board"; status: "open" | "resolved"; forwarded: number; created_at: number }
interface ArtFull extends ArtRow { versions: ArtVersion[]; comments: ArtComment[]; accepted: { version: number; at: number } | null }
interface Pin { id: string; n: number; selector?: string; path?: string; x?: number; y?: number; ox?: number; oy?: number; text: string; resolved: boolean }

const KIND: Record<ArtKind, string> = { page: "Mockup", diagram: "Diagram", gallery: "Gallery", doc: "Document" };
const iso = (ms: number) => new Date(ms).toISOString();
type Device = "desktop" | "tablet" | "phone";
const DEVICE_W: Record<Device, number | null> = { desktop: null, tablet: 820, phone: 390 };

export function useArtifacts(filter: { projectId?: string; issueId?: string; trash?: boolean } = {}) {
  const q = new URLSearchParams();
  if (filter.projectId) q.set("projectId", filter.projectId);
  if (filter.issueId) q.set("issueId", filter.issueId);
  if (filter.trash) q.set("trash", "1");
  return useQuery({ queryKey: ["artifacts", filter], queryFn: () => api.get<ArtRow[]>(`/api/artifacts?${q}`) });
}

// ---------- view: iframe with a bridge, or a gallery ----------
function Stage({ version, kind, mode, pins, device, onPick, onOpenComment, focus }: {
  version: ArtVersion; kind: ArtKind; mode: "play" | "comment"; pins: Pin[]; device: Device;
  onPick: (a: Anchor) => void; onOpenComment: (id: string) => void; focus: { selector: string; n: number } | null;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const origin = useMemo(() => new URL(version.url).origin, [version.url]);
  const [ready, setReady] = useState(0);
  const send = useCallback((m: unknown) => ref.current?.contentWindow?.postMessage(m, origin), [origin]);
  const cb = useRef({ onPick, onOpenComment });
  cb.current = { onPick, onOpenComment };
  useEffect(() => {
    const h = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== ref.current?.contentWindow) return;
      const d = e.data as { source?: string; type?: string; anchor?: Anchor; id?: string };
      if (d?.source !== "devai-art") return;
      if (d.type === "ready") setReady((n) => n + 1);
      if (d.type === "pick" && d.anchor) cb.current.onPick(d.anchor);
      if (d.type === "open-comment" && d.id) cb.current.onOpenComment(d.id);
    };
    window.addEventListener("message", h);
    return () => window.removeEventListener("message", h);
  }, [origin]);
  useEffect(() => { send({ type: "mode", mode }); }, [send, mode, ready]);
  useEffect(() => { send({ type: "pins", pins }); }, [send, pins, ready]);
  useEffect(() => { if (focus) send({ type: "focus", selector: focus.selector }); }, [send, focus]);

  const w = DEVICE_W[device];
  if (kind === "gallery") {
    return (
      <div className="artstage">
        <div className="artgal">
          {version.files.map((f) => {
            const n = pins.filter((p) => p.path === f);
            return (
              <figure key={f} className={mode === "comment" ? "pick" : ""} onClick={() => mode === "comment" && onPick({ image: f, path: f, label: f })}>
                <img src={version.base + f.split("/").map(encodeURIComponent).join("/")} alt={f} loading="lazy" />
                <figcaption className="small muted">{f}{n.length > 0 && <span className="artpinchip">{n.map((p) => p.n).join(", ")}</span>}</figcaption>
              </figure>
            );
          })}
        </div>
      </div>
    );
  }
  return (
    <div className={`artstage ${device}`}>
      <div className="artdev" style={w ? { width: w } : undefined}>
        <iframe
          ref={ref}
          key={version.url}
          src={version.url}
          title="Artifact"
          // No allow-top-navigation: mockup code cannot navigate Console away.
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          allow="clipboard-write"
        />
      </div>
    </div>
  );
}

// ---------- list ----------
export function Artifacts() {
  const [params, setParams] = useSearchParams();
  const projectId = params.get("project") ?? "all";
  const trash = params.get("trash") === "1";
  const { data: projects = [] } = useProjects();
  const agents = useAgentMap();
  const list = useArtifacts({ projectId: projectId === "all" ? undefined : projectId, trash });
  const set = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const opts = [{ value: "all", label: "All projects" }, ...projects.map((p) => ({ value: p.id, label: p.name }))];
  return (
    <Shell title="Artifacts" subtitle="agent mockups, diagrams and documents">
      <div className="content">
        <div className="row">
          <Dropdown label="Project" value={projectId} options={opts} onChange={(v) => set("project", v === "all" ? null : v)} />
          <button className={trash ? "pill on" : "pill"} onClick={() => set("trash", trash ? null : "1")}>Trash</button>
        </div>
        <ArtGrid rows={list.data ?? []} loading={list.isLoading} agents={agents} projects={projects} trash={trash} />
        {!trash && (
          <div className="note small">An agent publishes an artifact with <span className="mono">devai publish</span>; the link appears on its issue. A comment on an artifact goes straight to the assignee. Trash keeps deleted items for 30 days.</div>
        )}
      </div>
    </Shell>
  );
}

function ArtGrid({ rows, loading, agents, projects, trash }: { rows: ArtRow[]; loading: boolean; agents: ReturnType<typeof useAgentMap>; projects: { id: string; name: string }[]; trash?: boolean }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  if (loading) return <div className="skeleton" />;
  if (!rows.length) return <div className="empty card">{trash ? "Trash is empty." : "No artifacts yet."}</div>;
  return (
    <div className="artgrid">
      {rows.map((r) => (
        <div key={r.id} className="card artcard">
          <Link to={`/art/${r.id}`} className="artthumb" aria-label={r.title}>
            {r.thumb && (r.kind === "gallery"
              ? <img src={r.thumb} alt="" loading="lazy" />
              : <iframe src={r.thumb} title="" loading="lazy" tabIndex={-1} sandbox="allow-scripts allow-same-origin" />)}
          </Link>
          <div style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
            <div className="row g6 nowrap">
              <Link to={`/art/${r.id}`} style={{ flex: 1, minWidth: 0, fontWeight: 600, color: "inherit", textDecoration: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</Link>
              {r.open_comments > 0 && <span className="badge warn" title="open comments">{r.open_comments}</span>}
            </div>
            <div className="small muted">{KIND[r.kind]} · v{r.latest_version} · {agents.get(r.agent_id ?? "")?.name ?? "agent"} · {timeAgo(iso(r.updated_at))}</div>
            {r.project_id && <div className="small muted">{projects.find((p) => p.id === r.project_id)?.name ?? ""}</div>}
            {trash && <button className="btn sm start" onClick={() => void api.post(`/api/artifacts/${r.id}/restore`).then(() => { toast("Restored"); void qc.invalidateQueries({ queryKey: ["artifacts"] }); })}>Restore</button>}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A compact artifact list for project and issue pages. */
export function ArtifactStrip({ projectId, issueId }: { projectId?: string; issueId?: string }) {
  const list = useArtifacts({ projectId, issueId });
  const agents = useAgentMap();
  const rows = list.data ?? [];
  if (!rows.length) return null;
  return (
    <section className="card list">
      <div className="row lhead"><b className="sp">Artifacts</b>{projectId && <Link className="small" to={`/artifacts?project=${projectId}`}>all</Link>}</div>
      {rows.slice(0, 8).map((r) => (
        <Link key={r.id} to={`/art/${r.id}`} className="li">
          <span className="chip">{KIND[r.kind]}</span>
          <span className="fill">{r.title} <span className="small muted">v{r.latest_version} · {agents.get(r.agent_id ?? "")?.name ?? ""} · {timeAgo(iso(r.updated_at))}</span></span>
          {r.open_comments > 0 && <span className="badge warn">{r.open_comments}</span>}
          <span className="muted">›</span>
        </Link>
      ))}
    </section>
  );
}

// ---------- viewer ----------
export function ArtifactView() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const mobile = useIsMobile();
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const agents = useAgentMap();
  const q = useQuery({ queryKey: ["artifact", id], queryFn: () => api.get<ArtFull>(`/api/artifacts/${id}`), refetchInterval: 30_000 });
  const art = q.data;
  const vNum = Number(params.get("v")) || art?.latest_version || 0;
  const fresh = art?.versions.find((v) => v.version === vNum) ?? art?.versions[0];
  // The view keeps the first URL received for a version: data refreshes (comments every 30 s) must not
  // reload a document being read. A new URL is taken only when the version changes.
  const pinned = useRef<{ key: string; url: string; base: string } | null>(null);
  if (fresh && pinned.current?.key !== `${art!.id}:${fresh.version}`) pinned.current = { key: `${art!.id}:${fresh.version}`, url: fresh.url, base: fresh.base };
  const version = fresh && pinned.current ? { ...fresh, url: pinned.current.url, base: pinned.current.base } : fresh;
  // ?mode=comment: arrived from a result card via the "Comment" button.
  const [mode, setMode] = useState<"play" | "comment">(params.get("mode") === "comment" ? "comment" : "play");
  const [device, setDevice] = useState<Device>(() => { try { return (localStorage.getItem("art:device") as Device) || "desktop"; } catch { return "desktop"; } });
  const [panel, setPanel] = useState(!mobile);
  const [draft, setDraft] = useState<{ anchor: Anchor | null; body: string } | null>(null);
  const [focus, setFocus] = useState<{ selector: string; n: number } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => { try { localStorage.setItem("art:device", device); } catch { /* private mode */ } }, [device]);
  // Opened means seen: the version leaves "To review".
  useEffect(() => {
    if (!art || !version) return;
    void api.post(`/api/artifacts/${art.id}/seen`, { version: version.version }).then(() => qc.invalidateQueries({ queryKey: ["artifacts", "review"] }));
  }, [art?.id, version?.version]); // eslint-disable-line react-hooks/exhaustive-deps -- report a view once per version

  const comments = useMemo(() => art?.comments ?? [], [art?.comments]);
  const numbered = useMemo(() => comments.map((c, i) => ({ ...c, n: i + 1 })), [comments]);
  const pins: Pin[] = useMemo(() => numbered.filter((c) => c.anchor && c.version === version?.version)
    .map((c) => ({ id: c.id, n: c.n, selector: c.anchor!.selector, path: c.anchor!.image ?? c.anchor!.path, x: c.anchor!.x, y: c.anchor!.y, ox: c.anchor!.ox, oy: c.anchor!.oy, text: c.body, resolved: c.status === "resolved" })), [numbered, version?.version]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["artifact", id] });

  if (q.isError) return <Shell title="Artifact"><div className="content"><div className="empty card">Artifact not found. <Link to="/artifacts">All artifacts</Link></div></div></Shell>;
  if (!art || !version) return <Shell title="Artifact"><div className="content"><div className="skeleton" /></div></Shell>;

  const setVersion = (v: number) => { const p = new URLSearchParams(params); if (v === art.latest_version) p.delete("v"); else p.set("v", String(v)); setParams(p, { replace: true }); };
  const send = async () => {
    if (!draft?.body.trim()) return;
    try {
      await api.post(`/api/artifacts/${art.id}/comments`, { version: version.version, body: draft.body, anchor: draft.anchor });
      setDraft(null);
      setMode("play");
      toast(art.issue_id ? "Comment sent to the assignee's issue" : "Comment saved");
      refresh();
    } catch (e) { toast(`Not sent: ${(e as Error).message}`); }
  };
  const openComment = (cid: string) => {
    const c = comments.find((x) => x.id === cid);
    setActive(cid);
    setPanel(true);
    if (!c) return;
    if (c.version !== version.version) setVersion(c.version);
    if (c.anchor?.selector) setFocus({ selector: c.anchor.selector, n: Date.now() });
  };
  const remove = async () => {
    if (!(await confirm({ title: "Delete the artifact?", text: "It goes to the trash for 30 days, and share links stop working.", ok: "Delete", danger: true }))) return;
    await api.del(`/api/artifacts/${art.id}`);
    void qc.invalidateQueries({ queryKey: ["artifacts"] });
    toast({ text: "Artifact moved to trash", undo: () => void api.post(`/api/artifacts/${art.id}/restore`).then(() => { void qc.invalidateQueries({ queryKey: ["artifacts"] }); refresh(); }) });
    nav("/artifacts");
  };
  const vOpts = art.versions.map((v) => ({ value: String(v.version), label: `v${v.version}${v.version === art.latest_version ? " · latest" : ""}`, sub: [v.note, timeAgo(iso(v.created_at))].filter(Boolean).join(" · ") }));
  const author = agents.get(version.agent_id ?? art.agent_id ?? "");
  const openCount = comments.filter((c) => c.status === "open").length;
  const isAccepted = !!art.accepted && art.accepted.version >= version.version;
  const accept = async () => {
    try {
      const r = await api.post<{ how: "card" | "comment" | "mark" }>(`/api/artifacts/${art.id}/accept`, { version: version.version });
      toast(r.how === "card" ? "Accepted; the assignee got the answer on the acceptance card" : r.how === "comment" ? "Accepted; the assignee will see it on the issue" : "Marked as accepted");
      refresh();
      void qc.invalidateQueries({ queryKey: ["artifacts"] });
    } catch (e) { toast(`Failed: ${(e as Error).message}`); }
  };
  // "Needs changes": a general comment not tied to an element (goes to the assignee and reopens the issue).
  const needsChanges = () => {
    setPanel(true); setMode("play"); setDraft({ anchor: null, body: draft?.body ?? "" });
    setTimeout(() => document.getElementById("art-comment")?.focus(), 50);
  };

  const panelBody = (
    <CommentsPanel
      comments={numbered} current={version.version} active={active} draft={draft} setDraft={setDraft} onSend={() => void send()}
      onOpen={openComment} onChanged={refresh} artId={art.id} hasIssue={!!(version.issue_id ?? art.issue_id)}
    />
  );

  return (
    <Shell title={art.title} subtitle={`${KIND[art.kind]} · ${author?.name ?? "agent"}`} conversation>
      <div className="artview">
        <div className="arttool">
          <button className="btn sm ghost" aria-label="Back" onClick={() => (history.length > 1 ? nav(-1) : nav("/artifacts"))}>←</button>
          {mobile && <b className="artttl">{art.title}</b>}
          <Dropdown label="Version" value={String(version.version)} options={vOpts} onChange={(v) => setVersion(Number(v))} />
          {art.kind !== "gallery" && (
            <div className="seg" role="group" aria-label="Mode">
              <button className={mode === "play" ? "on" : ""} onClick={() => setMode("play")}>View</button>
              <button className={mode === "comment" ? "on" : ""} onClick={() => { setMode("comment"); setPanel(true); }}>Comment</button>
            </div>
          )}
          {art.kind === "gallery" && <button className={mode === "comment" ? "pill on" : "pill"} onClick={() => setMode(mode === "comment" ? "play" : "comment")}>Comment</button>}
          {!mobile && art.kind !== "gallery" && (
            <div className="seg" role="group" aria-label="Screen">
              <button className={device === "desktop" ? "on" : ""} onClick={() => setDevice("desktop")} title="Desktop">Desktop</button>
              <button className={device === "tablet" ? "on" : ""} onClick={() => setDevice("tablet")} title="Tablet, 820 px">Tablet</button>
              <button className={device === "phone" ? "on" : ""} onClick={() => setDevice("phone")} title="Phone, 390 px">Phone</button>
            </div>
          )}
          <span className="sp" />
          {version.version === art.latest_version && (isAccepted
            ? <span className="chip green">Accepted</span>
            : <>
              <button className="btn sm pri" onClick={() => void accept()}>Accept</button>
              <button className="btn sm" onClick={needsChanges}>Needs changes</button>
            </>)}
          <button className={panel ? "btn sm on" : "btn sm"} onClick={() => setPanel(!panel)}>{mobile ? <Icon name="chats" size={16} /> : "Comments"}{openCount > 0 && <span className="badge warn ml6">{openCount}</span>}</button>
          <Menu items={[
            { label: "Open in a new tab", sub: "without the Console panel; the link is valid for 12 h", onClick: () => window.open(version.url, "_blank", "noopener") },
            { label: "Issue", hidden: !(version.issue_id ?? art.issue_id), onClick: () => nav(`/tasks/${version.issue_id ?? art.issue_id}`) },
            { label: "Delete", danger: true, onClick: () => void remove() },
          ]} />
        </div>
        {mode === "comment" && <div className="arthint small">{art.kind === "gallery" ? "Click an image to leave a comment." : "Hover and click an element to attach a comment to it. \"View\" makes the page clickable again."}</div>}
        {version.version !== art.latest_version && <div className="arthint small warn">This is version {version.version} of {art.latest_version}. <button className="linkbtn" onClick={() => setVersion(art.latest_version)}>Open the latest</button></div>}
        <div className="artbody">
          <Stage version={version} kind={art.kind} mode={mode} pins={pins} device={mobile ? "desktop" : device} focus={focus}
            onPick={(anchor) => { setDraft({ anchor, body: draft?.body ?? "" }); setPanel(true); }} onOpenComment={openComment} />
          {panel && !mobile && <aside className="artside">{panelBody}</aside>}
        </div>
      </div>
      {panel && mobile && <Sheet title="Comments" onClose={() => { setPanel(false); setDraft(null); }}>{panelBody}</Sheet>}
    </Shell>
  );
}

function anchorText(a: Anchor | null) {
  if (!a) return "the whole artifact";
  return a.image ? `image ${a.image}` : `"${a.label ?? a.selector ?? "element"}"${a.path && a.path !== "index.html" ? ` · ${a.path}` : ""}`;
}

function CommentsPanel({ comments, current, active, draft, setDraft, onSend, onOpen, onChanged, artId, hasIssue }: {
  comments: (ArtComment & { n: number })[]; current: number; active: string | null;
  draft: { anchor: Anchor | null; body: string } | null; setDraft: (d: { anchor: Anchor | null; body: string } | null) => void;
  onSend: () => void; onOpen: (id: string) => void; onChanged: () => void; artId: string; hasIssue: boolean;
}) {
  const [showResolved, setShowResolved] = useState(false);
  const { toast } = useUi();
  const patch = async (cid: string, body: Record<string, unknown>, msg: string) => {
    await api.patch(`/api/artifacts/${artId}/comments/${cid}`, body);
    toast(msg);
    onChanged();
  };
  const visible = comments.filter((c) => showResolved || c.status === "open").slice().reverse();
  const resolved = comments.filter((c) => c.status === "resolved").length;
  return (
    <div className="artcomments">
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12 }}>
        <div className="small muted">Comment on: <b>{anchorText(draft?.anchor ?? null)}</b>{draft?.anchor && <button className="linkbtn small ml6" onClick={() => setDraft({ anchor: null, body: draft.body })}>unattach</button>}</div>
        <textarea id="art-comment" rows={3} placeholder="What to change? For example: make the button larger and higher-contrast" value={draft?.body ?? ""}
          onChange={(e) => setDraft({ anchor: draft?.anchor ?? null, body: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) onSend(); }} />
        <div className="row">
          <span className="small muted sp">{hasIssue ? "goes to the assignee's issue and reopens it" : "the artifact has no issue: the comment stays here only"}</span>
          <button className="btn pri sm" disabled={!draft?.body.trim()} onClick={onSend}>Send</button>
        </div>
      </div>
      {visible.map((c) => (
        <div key={c.id} className={`card artc ${c.id === active ? "on" : ""} ${c.status}`} onClick={() => onOpen(c.id)}>
          <div className="row g6">
            <span className="artpin">{c.n}</span>
            <b className="small">You</b>
            <span className="small muted">v{c.version}{c.version !== current ? " (another version)" : ""} · {timeAgo(iso(c.created_at))}</span>
          </div>
          <div className="small muted">{anchorText(c.anchor)}</div>
          <div style={{ whiteSpace: "pre-wrap" }}>{c.body}</div>
          <div className="row g6" onClick={(e) => e.stopPropagation()}>
            {c.status === "open"
              ? <button className="btn sm" onClick={() => void patch(c.id, { status: "resolved" }, "Marked resolved")}>Resolve</button>
              : <button className="btn sm ghost" onClick={() => void patch(c.id, { status: "open" }, "Reopened")}>Reopen</button>}
            {c.forwarded === 1 && <span className="small muted">sent to the issue</span>}
          </div>
        </div>
      ))}
      {!comments.length && <div className="small muted" style={{ padding: 8 }}>No comments yet. Turn on "Comment" and click an element of the mockup.</div>}
      {resolved > 0 && <button className="linkbtn small start" onClick={() => setShowResolved(!showResolved)}>{showResolved ? "Hide resolved" : `Show resolved (${resolved})`}</button>}
    </div>
  );
}
