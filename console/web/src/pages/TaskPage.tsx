import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, pc } from "../api";
import type { ArtRow } from "./Artifacts";
import { agentColor, agentInitials, subscriptionOf } from "../agents";
import { Conversation } from "../components/Conversation";
import { Markdown } from "../components/Markdown";
import { Shell } from "../components/Shell";
import { Dropdown, Menu, Sheet, useIsMobile, useUi } from "../components/ui";
import { useAgents, useIssues, useProjects } from "../data";
import { cancelDeferred, scheduleDelete } from "../deferred";
import { isUrgent, statusColor, statusLabel, STATUSES } from "../issues";
import type { IssueFull } from "../types";

interface Doc { id: string; key: string; title: string | null; body: string; updatedAt: string }

export function TaskPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { confirm, toast } = useUi();
  const mobile = useIsMobile();
  const issue = useQuery({ queryKey: ["issue", id, "self"], queryFn: () => pc.get<IssueFull>(`/issues/${id}`) });
  const docs = useQuery({ queryKey: ["issue", id, "documents"], queryFn: () => pc.get<Doc[]>(`/issues/${id}/documents`) });
  const arts = useQuery({ queryKey: ["artifacts", { issueId: issue.data?.id }], queryFn: () => api.get<ArtRow[]>(`/api/artifacts?issueId=${issue.data!.id}`), enabled: !!issue.data?.id });
  const cost = useQuery({ queryKey: ["issue", id, "cost"], queryFn: () => pc.get<{ costCents?: number; totalCostCents?: number; runCount?: number }>(`/issues/${id}/cost-summary`) });
  const { data: agents = [] } = useAgents();
  const { data: projects = [] } = useProjects();
  const { data: all = [] } = useIssues();
  const [details, setDetails] = useState(false);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const i = issue.data;
  // Opened by number (DEV-2): go to the issue's permanent address.
  useEffect(() => { if (i && id !== i.id) nav(`/tasks/${i.id}`, { replace: true }); }, [i, id, nav]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["issue", id] });
    void qc.invalidateQueries({ queryKey: ["issues"] });
  };
  const patch = async (body: Record<string, unknown>, done: string) => {
    try {
      await pc.patch(`/issues/${id}`, body);
      toast(done);
      refresh();
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  if (issue.isError) {
    return (
      <Shell title="Issue">
        <div className="content"><div className="card empty">The issue was not found or was deleted. <Link to="/tasks">To issues</Link></div></div>
      </Shell>
    );
  }
  if (!i) return <Shell title="Issue"><div className="content"><div className="skeleton" style={{ width: "50%" }} /></div></Shell>;

  const assignee = agents.find((a) => a.id === i.assigneeAgentId);
  const project = projects.find((p) => p.id === i.projectId);
  const parent = all.find((x) => x.id === i.parentId);
  const subs = all.filter((x) => x.parentId === i.id);
  // All descendants are deleted with the issue (Paperclip does not delete a parent with subissues).
  const descendants = (() => {
    const out: string[] = [];
    const walk = (pid: string) => { for (const x of all) if (x.parentId === pid) { out.push(x.id); walk(x.id); } };
    walk(i.id);
    return out.length;
  })();
  const blockers = i.blockedBy ?? [];
  const blocking = i.blocks ?? [];
  const creator = i.createdByAgentId ? agents.find((a) => a.id === i.createdByAgentId)?.name ?? "agent" : i.createdByUserId ? "you" : "Paperclip";
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  // Console artifacts get their own block (with previews and comments); other results are links.
  const links = (i.workProducts ?? []).filter((w) => w.url && !/\/art\/[0-9a-f-]{36}/.test(w.url));
  const costCents = cost.data?.totalCostCents ?? cost.data?.costCents;

  const restart = async () => {
    if (!assignee) return toast("The issue has no assignee");
    const ok = await confirm({ title: "Restart the issue?", text: `${assignee.name} forgets its progress on this issue and rereads the description, discussion and documents. Code in the repository and files stay. Use it when the agent is confused or going in circles.`, ok: "Restart" });
    if (!ok) return;
    try {
      await pc.post(`/agents/${assignee.id}/runtime-state/reset-session`, { taskKey: i.id });
      toast("Issue memory reset; the agent starts over from its next run");
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };
  const remove = async () => {
    const ok = await confirm({ title: `Delete the issue ${i.identifier}?`, text: `The issue and its discussion will be deleted${descendants ? `, together with its subissues (${descendants}): Paperclip does not keep subissues without a parent` : ""}. Agent work on them stops. Commits in the repository stay. If the issue is simply not needed, "Cancel issue" is better.`, ok: descendants ? `Delete (${descendants + 1})` : "Delete", danger: true });
    if (!ok) return;
    // The server deletes after 10 seconds; until then it can be undone.
    try {
      const did = await scheduleDelete({ kind: "delete-issue", issueId: i.id }, `issue ${i.identifier}`);
      void qc.invalidateQueries({ queryKey: ["deferred"] });
      toast({ text: `${i.identifier} deleted`, undo: () => void cancelDeferred(did).then(() => qc.invalidateQueries({ queryKey: ["deferred"] })) });
      nav("/tasks");
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  // Paperclip itself reopens a closed or blocked issue when you write in it, and wakes the assignee.
  const reopenHint = assignee && (i.status === "done" || i.status === "cancelled")
    ? `The issue is closed: your message moves it back to "To do" and wakes ${assignee.name}.`
    : assignee && i.status === "blocked" ? `The issue is blocked: your message removes the block and wakes ${assignee.name}.` : undefined;

  const panel = (inSheet: boolean) => (
    <>
      <div className="ctxsec"><div className="lbl">Project</div>{project ? <Link to={`/projects/${project.id}`}>{project.name}</Link> : <span className="small muted">no project</span>}</div>
      {!inSheet && <div className="ctxsec"><div className="lbl">Assignee</div>
        {assignee ? <Link to={`/team/${assignee.id}`} className="chip" style={{ alignSelf: "flex-start", textDecoration: "none" }}><span className="av s" style={{ background: agentColor(assignee), width: 18, height: 18, flexBasis: 18, fontSize: 8 }}>{agentInitials(assignee)}</span>{assignee.name}</Link> : <span className="small muted">unassigned</span>}
      </div>}
      {(parent || blockers.length > 0 || blocking.length > 0) && (
        <div className="ctxsec"><div className="lbl">Relations</div>
          {parent && <div className="small">part of <Link to={`/tasks/${parent.id}`}>{parent.identifier} {parent.title}</Link></div>}
          {blockers.map((b) => <div key={b.id} className="small">{b.status === "done" ? "waited for" : "waits for"} <Link to={`/tasks/${b.id}`}>{b.identifier}</Link> {b.title} · {statusLabel(b.status)}</div>)}
          {blocking.map((b) => <div key={b.id} className="small">blocks <Link to={`/tasks/${b.id}`}>{b.identifier}</Link> {b.title} · {statusLabel(b.status)}</div>)}
        </div>
      )}
      {subs.length > 0 && (
        <div className="ctxsec"><div className="lbl">Subissues · {subs.filter((s) => s.status === "done").length}/{subs.length}</div>
          {subs.map((s) => <Link key={s.id} to={`/tasks/${s.id}`} className="subrow small"><span className="dot" style={{ background: statusColor(s.status) }} />{s.title}</Link>)}
        </div>
      )}
      <div className="ctxsec"><div className="lbl">Description and criteria</div>
        {i.description ? <Markdown className="small" text={i.description.length > 1200 ? `${i.description.slice(0, 1200)}…` : i.description} /> : <span className="small muted">no description</span>}
        <div className="row" style={{ gap: 12 }}>
          {i.description && i.description.length > 1200 && <button className="linkbtn small" onClick={() => setDoc({ id: "description", key: "description", title: `${i.identifier} · description`, body: i.description ?? "", updatedAt: i.updatedAt })}>Show all</button>}
          <button className="linkbtn small" onClick={() => setEditing(i.description ?? "")}>Edit</button>
        </div>
      </div>
      {(docs.data ?? []).length > 0 && (
        <div className="ctxsec"><div className="lbl">Documents</div>
          {docs.data!.map((d) => <button key={d.id} className="btn sm ghost" style={{ justifyContent: "flex-start", paddingLeft: 0 }} onClick={() => setDoc(d)}>{d.title || d.key}</button>)}
        </div>
      )}
      {(arts.data ?? []).length > 0 && (
        <div className="ctxsec"><div className="lbl">Artifacts</div>
          {arts.data!.map((a) => <Link key={a.id} to={`/art/${a.id}`} className="small">{a.title} <span className="muted">v{a.latest_version}</span>{a.open_comments > 0 && <span className="badge warn ml6">{a.open_comments}</span>}</Link>)}
        </div>
      )}
      {links.length > 0 && (
        <div className="ctxsec"><div className="lbl">Results</div>
          {links.map((w) => <a key={w.id} className="small" href={w.url!} target="_blank" rel="noreferrer">{w.title || (w.type === "commit" ? `commit ${w.externalId?.slice(0, 7) ?? ""}` : w.type)}</a>)}
        </div>
      )}
      <div className="ctxsec"><div className="lbl">History</div>
        <div className="small">created {day(i.createdAt)} · {creator}</div>
        {i.startedAt && <div className="small">started {day(i.startedAt)}</div>}
        {i.completedAt && <div className="small">done {day(i.completedAt)}</div>}
        {i.cancelledAt && <div className="small">cancelled {day(i.cancelledAt)}</div>}
      </div>
      <div className="ctxsec"><div className="lbl">Issue spend</div><div className="small">{costCents != null ? `$${(costCents / 100).toFixed(2)}` : "—"}{cost.data?.runCount ? ` · ${cost.data.runCount} runs` : ""}</div></div>
    </>
  );

  return (
    <Shell title={i.identifier} subtitle={project?.name} conversation>
      <div className="cpage">
        <div className="chead">
          <button className="btn sm ghost" onClick={() => (history.length > 1 ? nav(-1) : nav("/tasks"))}>←</button>
          <span className="ttl">{mobile && <span className="mono" style={{ marginRight: 6 }}>{i.identifier}</span>}{i.title}</span>
          {isUrgent(i.priority) && <span className="chip red">Urgent</span>}
          <span className="sp" />
          {!mobile && <Dropdown label="Status" prefix="Status:" value={i.status} options={STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))} onChange={(v) => patch({ status: v }, `Status: ${statusLabel(v)}`)} />}
          {!mobile && (
            <Dropdown label="Assignee" prefix="Who:" value={i.assigneeAgentId ?? ""}
              options={[{ value: "", label: "Unassigned" }, ...agents.map((a) => ({ value: a.id, label: a.name, sub: subscriptionOf(a) ? `uses ${subscriptionOf(a)} quota` : a.status === "running" ? "busy now" : "idle" }))]}
              onChange={(v) => patch({ assigneeAgentId: v || null }, v ? `Assignee: ${agents.find((a) => a.id === v)?.name}` : "Assignee removed")} />
          )}
          {mobile && <button className="btn sm" onClick={() => setDetails(true)}>Details</button>}
          <Menu items={[
            { label: isUrgent(i.priority) ? "Unmark urgent" : "Mark urgent", onClick: () => patch({ priority: isUrgent(i.priority) ? "medium" : "critical" }, "Saved") },
            { label: "Rename", onClick: () => setRenaming(i.title) },
            { label: "Edit description", onClick: () => setEditing(i.description ?? "") },
            { label: "Restart the issue…", sub: "the agent forgets its progress; code and documents stay", onClick: restart, hidden: !assignee },
            { label: "Cancel issue", sub: "stays in history with status \"Cancelled\"", onClick: () => patch({ status: "cancelled" }, "Issue cancelled") },
            { label: "Delete issue…", danger: true, onClick: remove },
          ]} />
        </div>
        <div className="csplit">
          <section className="ccol">
            <Conversation issueId={i.id} placeholder={assignee ? `Message to the issue: ${assignee.name} will see it…` : "Comment on the issue…"} emptyText="No messages in this issue yet." composerHint={reopenHint} />
          </section>
          <aside className="cctx">{panel(false)}</aside>
        </div>
      </div>

      {details && (
        <Sheet title={`${i.identifier} · details`} onClose={() => setDetails(false)}>
          <div><div className="lbl">Status</div>
            <div className="row g6">{STATUSES.map((s) => <button key={s} className={i.status === s ? "pill on" : "pill"} onClick={() => patch({ status: s }, `Status: ${statusLabel(s)}`)}>{statusLabel(s)}</button>)}</div>
          </div>
          <div><div className="lbl">Assignee</div>
            <Dropdown full label="Assignee" value={i.assigneeAgentId ?? ""} options={[{ value: "", label: "Unassigned" }, ...agents.map((a) => ({ value: a.id, label: a.name, sub: subscriptionOf(a) ? `uses ${subscriptionOf(a)} quota` : "" }))]}
              onChange={(v) => patch({ assigneeAgentId: v || null }, "Assignee changed")} />
          </div>
          {panel(true)}
        </Sheet>
      )}
      {doc && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setDoc(null)}>
          <div className="modal" style={{ width: "min(820px, 100%)" }} role="dialog" aria-label={doc.title || doc.key}>
            <div className="row"><b style={{ flex: 1, fontSize: 17 }}>{doc.title || doc.key}</b>
              {doc.id !== "description" && <button className="btn sm" title="like an artifact: comments on paragraphs, Accept" onClick={async () => {
                try {
                  const r = await api.post<{ id: string }>("/api/artifacts/from-document", { issueId: i.id, key: doc.key });
                  setDoc(null);
                  nav(`/art/${r.id}`);
                } catch (e) { toast(`Failed: ${(e as Error).message}`); }
              }}>Open with comments</button>}
              <button className="btn sm ghost" onClick={() => setDoc(null)} aria-label="Close">✕</button></div>
            <Markdown text={doc.body} />
          </div>
        </div>
      )}
      {renaming !== null && (
        <div className="modal-bg">
          <div className="modal" role="dialog" aria-label="Issue title">
            <b style={{ fontSize: 17 }}>Issue title</b>
            <input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && renaming.trim()) void patch({ title: renaming.trim() }, "Title saved").then(() => setRenaming(null)); }} />
            <div className="row"><span className="sp" /><button className="btn" onClick={() => setRenaming(null)}>Cancel</button>
              <button className="btn pri" disabled={!renaming.trim()} onClick={async () => { await patch({ title: renaming.trim() }, "Title saved"); setRenaming(null); }}>Save</button></div>
          </div>
        </div>
      )}
      {editing !== null && (
        <div className="modal-bg">
          <div className="modal" role="dialog" aria-label="Issue description">
            <b style={{ fontSize: 17 }}>Description and criteria</b>
            <textarea style={{ minHeight: 220, maxHeight: "60vh" }} value={editing} onChange={(e) => setEditing(e.target.value)} />
            <div className="small muted">The agent sees the new description on its next run. To have it applied at once, write in the issue.</div>
            <div className="row"><span className="sp" /><button className="btn" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn pri" onClick={async () => { await patch({ description: editing }, "Description saved"); setEditing(null); }}>Save</button></div>
          </div>
        </div>
      )}
    </Shell>
  );
}
