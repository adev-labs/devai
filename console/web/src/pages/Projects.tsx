import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArtifactStrip } from "./Artifacts";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { pc } from "../api";
import { money, projectStatus, PROJECT_STATUSES } from "../agents";
import { Icon } from "../components/Icon";
import { Markdown } from "../components/Markdown";
import { useNewTask } from "../components/NewTask";
import { Shell } from "../components/Shell";
import { timeAgo } from "../format";
import { Dropdown, Menu, useUi } from "../components/ui";
import { useCompanyId, useIssues, useProjects } from "../data";
import { cancelDeferred, scheduleDelete, useDeferred } from "../deferred";
import { statusChip, statusLabel } from "../issues";
import { tasksWord } from "./Tasks";

interface RuntimeService { id: string; serviceName: string; status: string; url: string | null; port: number | null; command: string | null; updatedAt?: string }
interface Workspace { id: string; name: string; cwd: string | null; repoUrl: string | null; isPrimary: boolean; runtimeServices: RuntimeService[] | null; runtimeConfig?: { workspaceRuntime?: { services?: { name: string }[] } } | null }

// "of 1 issue", "of 5 issues".
const ofTasks = (n: number) => `${n} ${n === 1 ? "issue" : "issues"}`;

function useProjectCosts() {
  const cid = useCompanyId();
  return useQuery({
    queryKey: ["costs", "by-project", cid],
    enabled: !!cid,
    queryFn: () => pc.get<{ projectId: string; costCents: number }[]>(`/companies/${cid}/costs/by-project`),
  });
}

// Create a project or edit its name and description. Creating one wakes no agent.
function ProjectModal({ project, onClose }: { project?: { id: string; name: string; description: string | null }; onClose: () => void }) {
  const cid = useCompanyId();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useUi();
  const [name, setName] = useState(project?.name ?? "");
  const [desc, setDesc] = useState(project?.description ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      if (project) {
        await pc.patch(`/projects/${project.id}`, { name: name.trim(), description: desc.trim() || null });
        toast("Saved");
      } else {
        const p = await pc.post<{ id: string }>(`/companies/${cid}/projects`, { name: name.trim(), ...(desc.trim() ? { description: desc.trim() } : {}), idempotencyKey: crypto.randomUUID() });
        nav(`/projects/${p.id}`);
        toast("Project created");
      }
      void qc.invalidateQueries({ queryKey: ["projects"] });
      onClose();
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-bg">
      <div className="modal" role="dialog" aria-label={project ? "Project" : "New project"}>
        <div className="row"><b style={{ flex: 1, fontSize: 17 }}>{project ? "Name and description" : "New project"}</b><button className="btn sm ghost" aria-label="Close" onClick={onClose}>✕</button></div>
        <div><label htmlFor="pn">Name</label><input id="pn" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Studio landing page" /></div>
        <div><label htmlFor="pd">Description <span className="muted" style={{ fontWeight: 400 }}>(agents read it as the project context)</span></label>
          <textarea id="pd" style={{ minHeight: 140 }} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Goal, audience, links, important constraints" /></div>
        {!project && <div className="small muted">The project starts empty. Add issues with "New issue in project": discuss with an agent or create one right away.</div>}
        <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !name.trim()} onClick={() => void save()}>{project ? "Save" : "Create project"}</button></div>
      </div>
    </div>
  );
}

export function Projects() {
  const { data: projects = [], isLoading } = useProjects();
  const { data: issues = [] } = useIssues();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const deferred = useDeferred();
  const list = projects.filter((p) => !deferred.hidesProject(p.id) && (archived ? !!p.archivedAt : !p.archivedAt));
  return (
    <Shell title="Projects" actions={<button className="btn sm pri" onClick={() => setCreating(true)}>+ New project</button>}>
      <div className="content">
        <div className="seg start" role="group" aria-label="Which projects"><button className={archived ? "" : "on"} onClick={() => setArchived(false)}>Active</button><button className={archived ? "on" : ""} onClick={() => setArchived(true)}>Archive</button></div>
        {isLoading && <div className="skeleton" style={{ width: "40%" }} />}
        {!isLoading && list.length === 0 && <div className="card empty">{archived ? "The archive is empty. Archived projects appear here and can be restored." : "No projects. Create the first one with \"+ New project\"."}</div>}
        <div className="grid2">
          {list.map((p) => {
            const its = issues.filter((i) => i.projectId === p.id && i.status !== "cancelled");
            const done = its.filter((i) => i.status === "done").length;
            const st = projectStatus(p.status);
            return (
              <Link key={p.id} to={`/projects/${p.id}`} className="card clickcard stack">
                <div className="row"><b style={{ fontSize: 15 }}>{p.name}</b><span className={st.cls}>{st.label}</span></div>
                {p.description && <div className="small muted">{p.description.slice(0, 160)}</div>}
                <div className="bar"><span style={{ width: `${its.length ? (done / its.length) * 100 : 0}%` }} /></div>
                <div className="small muted">{done} of {ofTasks(its.length)} done</div>
              </Link>
            );
          })}
        </div>
      </div>
      {creating && <ProjectModal onClose={() => setCreating(false)} />}
    </Shell>
  );
}

export function ProjectPage() {
  const { id = "" } = useParams();
  const { data: projects = [] } = useProjects();
  const { data: issues = [] } = useIssues();
  const p = projects.find((x) => x.id === id);
  const qc = useQueryClient();
  const nav = useNavigate();
  const { confirm, toast } = useUi();
  const newTask = useNewTask();
  const ws = useQuery({ queryKey: ["projects", id, "workspaces"], queryFn: () => pc.get<Workspace[]>(`/projects/${id}/workspaces`), refetchInterval: 10_000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const costs = useProjectCosts();
  if (!p) return <Shell title="Project"><div className="content">{projects.length ? <div className="card empty">Project not found. <Link to="/projects">To projects</Link></div> : <div className="skeleton" />}</div></Shell>;

  const its = issues.filter((i) => i.projectId === p.id && i.status !== "cancelled");
  const done = its.filter((i) => i.status === "done").length;
  const services = (ws.data ?? []).flatMap((w) => (w.runtimeServices ?? []).map((s, idx) => ({ ...s, ws: w, idx })));
  const repos = (ws.data ?? []).map((w) => w.repoUrl).filter(Boolean) as string[];

  const svc = async (wsId: string, idx: number, action: "start" | "stop" | "restart") => {
    setBusy(`${wsId}:${idx}:${action}`);
    try {
      await pc.post(`/projects/${p.id}/workspaces/${wsId}/runtime-services/${action}`, { serviceIndex: idx });
      toast(action === "start" ? "Starting the preview…" : action === "stop" ? "Preview stopped" : "Restarting with the latest version…");
      void qc.invalidateQueries({ queryKey: ["projects", id, "workspaces"] });
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const archive = async () => {
    await pc.patch(`/projects/${p.id}`, { archivedAt: p.archivedAt ? null : new Date().toISOString() }).then(() => {
      toast(p.archivedAt ? "Project restored from the archive" : "Project archived");
      void qc.invalidateQueries({ queryKey: ["projects"] });
    }).catch((e) => toast(`Failed: ${(e as Error).message}`));
  };
  const cost = costs.data?.find((c) => c.projectId === p.id);
  const allTasks = issues.filter((i) => i.projectId === p.id).length;
  const setStatus = (v: string) => pc.patch(`/projects/${p.id}`, { status: v }).then(() => {
    toast(`Status: ${projectStatus(v).label}`);
    void qc.invalidateQueries({ queryKey: ["projects"] });
  }).catch((e) => toast(`Failed: ${(e as Error).message}`));

  const remove = async () => {
    // Paperclip does not delete a project with recorded spend: agent cost accounting must be kept.
    if (cost) {
      const ok = await confirm({ title: "This project cannot be deleted", text: `"${p.name}" already has agent spend (${money(cost.costCents)}), and Paperclip keeps cost records and does not delete such projects. You can archive it: the project disappears from lists, and issues, code and history are kept.`, ok: p.archivedAt ? "Got it" : "Archive" });
      if (ok && !p.archivedAt) await archive();
      return;
    }
    const ok = await confirm({ title: `Delete the project "${p.name}"?`, text: `The project${allTasks ? ` and all its issues (${allTasks}) with their discussions` : ""} will be deleted. Agent work on them stops. Code stays on GitHub. To only hide it from the list, use "Archive".`, ok: allTasks ? `Delete the project and ${tasksWord(allTasks)}` : "Delete project", danger: true });
    if (!ok) return;
    try {
      const did = await scheduleDelete({ kind: "delete-project", projectId: p.id }, `project "${p.name}"`);
      void qc.invalidateQueries({ queryKey: ["deferred"] });
      toast({ text: "Project deleted", undo: () => void cancelDeferred(did).then(() => qc.invalidateQueries({ queryKey: ["deferred"] })) });
      nav("/projects");
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  return (
    <Shell title={p.name} subtitle="project" actions={<Menu label="Project actions" items={[
      { label: "New issue in project", onClick: () => newTask.open({ projectId: p.id }) },
      { label: "Name and description…", onClick: () => setEditing(true) },
      { label: p.archivedAt ? "Restore from archive" : "Archive", sub: "hide from the list, everything is kept", onClick: archive },
      { label: "Delete project…", danger: true, onClick: remove },
    ]} />}>
      <div className="content">
        <div className="row">
          <Link className="btn sm ghost" to="/projects">← Projects</Link>
          <Dropdown label="Project status" prefix="Status:" value={p.status} options={PROJECT_STATUSES.map((v) => ({ value: v, label: projectStatus(v).label }))} onChange={(v) => void setStatus(v)} />
          <span className="small muted">{done} of {ofTasks(its.length)} done{cost ? ` · spend ${money(cost.costCents)}` : ""}</span>
        </div>
        <div className="grid2">
          <section className="card stack s8">
            <h2 className="h2" style={{ marginBottom: 0 }}>Preview</h2>
            {ws.isLoading && <div className="skeleton" />}
            {!ws.isLoading && services.length === 0 && <div className="small muted">None yet. An agent starts the preview itself (devai preview ensure); the address appears here.</div>}
            {services.map((s) => {
              const running = s.status === "running" || s.status === "healthy" || s.status === "starting";
              return (
                <div key={s.id} className="row g6 nowrap">
                  <span className="dot" style={{ background: running ? "var(--ok)" : "#98A2B3" }} title={running ? "Running" : "Stopped"} />
                  <div className="fill">
                    {s.url && running ? <a href={s.url} target="_blank" rel="noreferrer" style={{ display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.url.replace(/^https?:\/\//, "")}</a> : <span className="muted">{s.serviceName} · {running ? "running" : "stopped"}</span>}
                  </div>
                  <button className="ib" disabled={!!busy} aria-label={running ? "Stop" : "Start"} title={running ? "Stop" : "Start"} onClick={() => void svc(s.ws.id, s.idx, running ? "stop" : "start")}><Icon name={running ? "stop" : "play"} size={16} /></button>
                  {running && <button className="ib" disabled={!!busy} aria-label="Restart" title="Restart to pick up the latest code (a running preview shows the old version until restarted)" onClick={() => void svc(s.ws.id, s.idx, "restart")}><Icon name="restart" size={16} /></button>}
                  {s.url && <button className="ib" aria-label="Copy link" title="Copy link" onClick={() => navigator.clipboard.writeText(s.url!).then(() => toast("Link copied"))}><Icon name="copy" size={16} /></button>}
                </div>
              );
            })}
            {services.some((s) => s.url) && <div className="small muted">Sign in with the shared preview password (Settings → Previews).</div>}
          </section>
          <section className="card stack s8">
            <h2 className="h2" style={{ marginBottom: 0 }}>About the project</h2>
            {p.description ? (
              <div className={aboutOpen ? "" : "clamp2"}><Markdown className="small" text={p.description} /></div>
            ) : <div className="small muted">No description.</div>}
            {p.description && p.description.length > 140 && <button className="linkbtn small start" onClick={() => setAboutOpen(!aboutOpen)}>{aboutOpen ? "collapse" : "more"}</button>}
            {repos.map((r) => <a key={r} className="small" href={r} target="_blank" rel="noreferrer">{r.replace(/^https?:\/\/(www\.)?/, "")}</a>)}
            {(ws.data ?? []).filter((w) => w.cwd).map((w) => <div key={w.id} className="small muted">Working folder: <span className="mono">{w.cwd}</span></div>)}
          </section>
        </div>
        <ArtifactStrip projectId={p.id} />
        <section className="card list">
          <div className="row" style={{ padding: "10px 0 2px" }}><b>Issues</b><span className="sp" /><Link className="btn sm ghost" to={`/tasks?project=${p.id}`}>On the board ›</Link></div>
          {its.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 15).map((i) => (
            <Link key={i.id} to={`/tasks/${i.id}`} className="li"><span className={statusChip(i.status)}>{statusLabel(i.status)}</span><span className="mono desktop-only">{i.identifier}</span><span className="fill">{i.title}</span><span className="small muted desktop-only">{timeAgo(i.updatedAt)}</span></Link>
          ))}
          {its.length > 15 && <Link className="li small" to={`/tasks?project=${p.id}&view=list`}>{its.length - 15} more: all project issues ›</Link>}
          {its.length === 0 && <div className="empty">No issues yet. <button className="linkbtn" onClick={() => newTask.open({ projectId: p.id })}>New issue in project</button></div>}
        </section>
      </div>
      {editing && <ProjectModal project={p} onClose={() => setEditing(false)} />}
    </Shell>
  );
}
