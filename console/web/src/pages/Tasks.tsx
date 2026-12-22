import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type DragEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { pc } from "../api";
import { agentColor, agentInitials } from "../agents";
import { Shell } from "../components/Shell";
import { Dropdown, Sheet, useIsMobile, useUi } from "../components/ui";
import { useDeferred } from "../deferred";
import { useNewTask } from "../components/NewTask";
import { useAgents, useAttention, useIssues, useProjects } from "../data";
import { isUrgent, statusChip, statusColor, statusLabel, STATUSES } from "../issues";
import type { Issue } from "../types";

const BOARD_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done"];

// 1 issue, 2 issues.
export function tasksWord(n: number) {
  if (n === 1) return `${n} issue`;
  return `${n} issues`;
}

export function Tasks() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") ?? (localStorage.getItem("console.tasksView") || "board");
  const proj = params.get("project") ?? "all";
  const who = params.get("who") ?? "all";
  const waits = params.get("waits") === "1";
  const hideDone = params.get("hideDone") === "1";
  const showCancelled = params.get("cancelled") === "1";
  const issues = useIssues();
  const { data: agents = [] } = useAgents();
  const { data: projects = [] } = useProjects();
  const attention = useAttention();
  const mobile = useIsMobile();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useUi();
  const newTask = useNewTask();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // The "Done" column grows without limit: show the latest ones, the rest behind a button.
  const [allDone, setAllDone] = useState<Record<string, boolean>>({});
  const DONE_LIMIT = 5;
  const [dropCol, setDropCol] = useState<string | null>(null);
  const [filters, setFilters] = useState(false);

  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const waitingIds = useMemo(() => new Set((attention.data?.items ?? []).map((i) => i.relatedIssue?.id ?? (i.subject.kind === "issue" ? i.subject.id : "")).filter(Boolean)), [attention.data]);
  const deferred = useDeferred();
  const all = (issues.data ?? []).filter((i) => !deferred.hidesIssue(i.id));
  const children = useMemo(() => {
    const m = new Map<string, Issue[]>();
    for (const i of all) if (i.parentId) m.set(i.parentId, [...(m.get(i.parentId) ?? []), i]);
    return m;
  }, [all]);
  const byId = useMemo(() => new Map(all.map((i) => [i.id, i])), [all]);

  const filtered = all.filter((i) =>
    (proj === "all" || (proj === "none" ? !i.projectId : i.projectId === proj)) &&
    (who === "all" || (who === "none" ? !i.assigneeAgentId : i.assigneeAgentId === who)) &&
    (!waits || waitingIds.has(i.id)) &&
    (showCancelled || i.status !== "cancelled") &&
    (!hideDone || i.status !== "done"),
  );
  const lanes = [
    ...projects.filter((p) => proj === "all" || proj === p.id).map((p) => ({ id: p.id, name: p.archivedAt ? `${p.name} · archived` : p.name })),
    ...(proj === "all" || proj === "none" ? [{ id: "none", name: "No project" }] : []),
  ].map((l) => ({ ...l, items: filtered.filter((i) => (l.id === "none" ? !i.projectId || !projects.some((p) => p.id === i.projectId) : i.projectId === l.id)) }))
    .filter((l) => l.items.length > 0 || proj === l.id);

  const move = async (issue: Issue, status: string) => {
    if (issue.status === status) return;
    const prev = issue.status;
    try {
      await pc.patch(`/issues/${issue.id}`, { status });
      void qc.invalidateQueries({ queryKey: ["issues"] });
      toast({
        text: `${issue.identifier}: ${statusLabel(status)}`,
        undo: () => void pc.patch(`/issues/${issue.id}`, { status: prev }).then(() => qc.invalidateQueries({ queryKey: ["issues"] })),
      });
    } catch (e) {
      toast(`Could not change the status: ${(e as Error).message}`);
    }
  };

  const onDrop = (e: DragEvent, status: string, lane: string) => {
    e.preventDefault();
    setDropCol(null);
    const id = e.dataTransfer.getData("text/issue");
    const issue = byId.get(id);
    if (!issue) return;
    const from = issue.projectId && projects.some((p) => p.id === issue.projectId) ? issue.projectId : "none";
    if (from !== lane) return toast("Dragging changes only the status. An issue cannot move to another project: create it there again or ask an agent.");
    void move(issue, status);
  };

  const card = (i: Issue) => {
    const a = i.assigneeAgentId ? agentMap.get(i.assigneeAgentId) : undefined;
    const subs = children.get(i.id) ?? [];
    const doneN = subs.filter((s) => s.status === "done").length;
    const parent = i.parentId ? byId.get(i.parentId) : undefined;
    const live = !!i.activeRun;
    return (
      <article key={i.id} className="tcard" draggable={!mobile} onDragStart={(e) => e.dataTransfer.setData("text/issue", i.id)}>
        <div className="row g6">
          <span className="mono">{i.identifier}</span>
          {isUrgent(i.priority) && <span className="chip red">Urgent</span>}
          {waitingIds.has(i.id) && <span className="chip amber">waiting for you</span>}
          {i.originKind === "task_watchdog" && <span className="chip" title="CEO check: work in the issue tree has stopped">watchdog</span>}
          {i.status === "cancelled" && <span className="chip">cancelled</span>}
          {live && <span className="dot live" title="An agent is working on the issue" />}
          <span className="sp" />
          {a && <div className="av s" style={{ background: agentColor(a) }} title={a.name}>{agentInitials(a)}</div>}
        </div>
        <Link className="tlink" to={`/tasks/${i.id}`}>{i.title}</Link>
        {parent && <span className="small muted">↳ in {parent.identifier}</span>}
        {subs.length > 0 && (
          <>
            <button className="btn ghost sm" style={{ alignSelf: "flex-start", padding: 0, minHeight: 0 }} onClick={() => setExpanded({ ...expanded, [i.id]: !expanded[i.id] })}>
              {expanded[i.id] ? "▾" : "▸"} Subissues {doneN}/{subs.length}
            </button>
            {expanded[i.id] && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, borderTop: "1px dashed var(--line)", paddingTop: 6 }}>
                {subs.map((s) => (
                  <Link key={s.id} to={`/tasks/${s.id}`} className="row small" style={{ gap: 6, color: "var(--ink)", textDecoration: "none" }}>
                    <span className="dot" style={{ background: statusColor(s.status) }} />{s.title}
                  </Link>
                ))}
              </div>
            )}
          </>
        )}
      </article>
    );
  };

  const projectOpts = [{ value: "all", label: "All projects", sub: "lanes per project" }, ...projects.filter((p) => !p.archivedAt).map((p) => ({ value: p.id, label: p.name })), { value: "none", label: "No project" }];
  const whoOpts = [{ value: "all", label: "Everyone" }, ...agents.map((a) => ({ value: a.id, label: a.name })), { value: "none", label: "Unassigned", sub: "nobody works on unassigned issues" }];
  const effectiveView = mobile ? "list" : view;
  const activeCount = [proj !== "all", who !== "all", waits, hideDone, showCancelled].filter(Boolean).length;

  return (
    <Shell title="Issues" subtitle={proj === "all" ? "all projects" : projectOpts.find((o) => o.value === proj)?.label}
      actions={<button className="btn sm pri" aria-label="New issue" onClick={() => newTask.open({ projectId: proj !== "all" && proj !== "none" ? proj : undefined })}>{mobile ? "+" : "+ Issue"}</button>}>
      <div className="content">
        {mobile ? (
          // Phone: one row with the filter button and active filters as chips (tap a chip to clear it).
          <div className="row" style={{ gap: 6, flexWrap: "nowrap", overflowX: "auto" }}>
            <button className="btn sm" onClick={() => setFilters(true)}>Filters{activeCount ? ` · ${activeCount}` : ""}</button>
            {proj !== "all" && <button className="chip blue" onClick={() => set("project", null)}>{projectOpts.find((o) => o.value === proj)?.label} ✕</button>}
            {who !== "all" && <button className="chip blue" onClick={() => set("who", null)}>{whoOpts.find((o) => o.value === who)?.label} ✕</button>}
            {waits && <button className="chip blue" onClick={() => set("waits", null)}>waiting for me ✕</button>}
            {hideDone && <button className="chip blue" onClick={() => set("hideDone", null)}>hide done ✕</button>}
            {showCancelled && <button className="chip blue" onClick={() => set("cancelled", null)}>with cancelled ✕</button>}
          </div>
        ) : (
        <div className="row">
          {!mobile && (
            <div className="seg" role="group" aria-label="View">
              <button className={view === "board" ? "on" : ""} onClick={() => { set("view", "board"); localStorage.setItem("console.tasksView", "board"); }}>Board</button>
              <button className={view === "list" ? "on" : ""} onClick={() => { set("view", "list"); localStorage.setItem("console.tasksView", "list"); }}>List</button>
            </div>
          )}
          <Dropdown label="Project" prefix="Project:" value={proj} options={projectOpts} onChange={(v) => set("project", v === "all" ? null : v)} />
          <Dropdown label="Assignee" prefix="Who:" value={who} options={whoOpts} onChange={(v) => set("who", v === "all" ? null : v)} />
          <button className={waits ? "pill on" : "pill"} onClick={() => set("waits", waits ? null : "1")}>Waiting for me</button>
          <button className={hideDone ? "pill on" : "pill"} onClick={() => set("hideDone", hideDone ? null : "1")}>Hide done</button>
          <button className={showCancelled ? "pill on" : "pill"} onClick={() => set("cancelled", showCancelled ? null : "1")}>Cancelled</button>
        </div>
        )}
        {filters && (
          <Sheet title="Filters" onClose={() => setFilters(false)}>
            <div><div className="lbl">Project</div><Dropdown full label="Project" value={proj} options={projectOpts} onChange={(v) => set("project", v === "all" ? null : v)} /></div>
            <div><div className="lbl">Assignee</div><Dropdown full label="Assignee" value={who} options={whoOpts} onChange={(v) => set("who", v === "all" ? null : v)} /></div>
            <div className="row">
              <button className={waits ? "pill on" : "pill"} onClick={() => set("waits", waits ? null : "1")}>Waiting for me</button>
              <button className={hideDone ? "pill on" : "pill"} onClick={() => set("hideDone", hideDone ? null : "1")}>Hide done</button>
              <button className={showCancelled ? "pill on" : "pill"} onClick={() => set("cancelled", showCancelled ? null : "1")}>Cancelled</button>
            </div>
            <button className="btn pri" onClick={() => setFilters(false)}>Show</button>
          </Sheet>
        )}

        {issues.isLoading && <div className="skeleton" style={{ width: "50%" }} />}
        {issues.isError && <div className="err">Could not load issues. <button className="btn sm" onClick={() => issues.refetch()}>Retry</button></div>}
        {!issues.isLoading && lanes.length === 0 && (
          <div className="card empty">
            {hideDone && all.some((i) => i.status === "done") ? <>No active issues: all are done. <button className="linkbtn" onClick={() => set("hideDone", null)}>Show done</button></> : "No issues match this filter."}
          </div>
        )}

        {effectiveView === "board" && lanes.map((l) => (
          <section className="lane" key={l.id}>
            <div className="row"><b style={{ fontSize: 15 }}>{l.name}</b><span className="small muted">{tasksWord(l.items.length)}</span><span className="sp" />
              {l.id !== "none" && <Link className="btn sm ghost" to={`/projects/${l.id}`}>Open project ›</Link>}</div>
            <div className="board">
              {(showCancelled ? [...BOARD_STATUSES, "cancelled"] : BOARD_STATUSES).map((st) => {
                const full = l.items.filter((i) => i.status === st);
                const capped = (st === "done" || st === "cancelled") && !allDone[`${l.id}:${st}`] && full.length > DONE_LIMIT;
                const cs = capped ? [...full].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, DONE_LIMIT) : full;
                return (
                  <section key={st} className={`${dropCol === `${l.id}:${st}` ? "col drop" : "col"}${cs.length ? "" : " empty"}`} aria-label={statusLabel(st)}
                    onDragOver={(e) => { e.preventDefault(); setDropCol(`${l.id}:${st}`); }} onDragLeave={() => setDropCol(null)} onDrop={(e) => onDrop(e, st, l.id)}>
                    <div className="colh"><span className="dot" style={{ background: statusColor(st) }} />{statusLabel(st)}<span className="muted w500">{full.length}</span></div>
                    {cs.map(card)}
                    {capped && <button className="btn sm ghost" onClick={() => setAllDone({ ...allDone, [`${l.id}:${st}`]: true })}>{full.length - DONE_LIMIT} more</button>}
                  </section>
                );
              })}
            </div>
          </section>
        ))}
        {effectiveView === "board" && lanes.length > 0 && <div className="small muted">Drag a card to another column to change its status. A blue dot means an agent is working on the issue now.</div>}

        {effectiveView === "list" && lanes.map((l) => (
          <section className="card" key={l.id} style={{ padding: mobile ? "4px 14px" : 0 }}>
            {mobile ? (
              <>
                <div className="row" style={{ padding: "10px 0 2px" }}><b>{l.name}</b><span className="small muted">{l.items.length}</span></div>
                {l.items.filter((i) => !i.parentId || !l.items.some((x) => x.id === i.parentId)).map((i) => {
                  const subs = children.get(i.id) ?? [];
                  const a = i.assigneeAgentId ? agentMap.get(i.assigneeAgentId) : undefined;
                  return (
                    <Link key={i.id} to={`/tasks/${i.id}`} className="li" style={{ minHeight: 56 }}>
                      <span className={statusChip(i.status)}>{statusLabel(i.status)}</span>
                      <div className="fill">
                        <div className="w500">{i.title}</div>
                        <div className="small muted">{i.identifier}{a ? ` · ${a.name}` : ""}{subs.length ? ` · subissues ${subs.filter((s) => s.status === "done").length}/${subs.length}` : ""}{waitingIds.has(i.id) ? " · waiting for you" : ""}</div>
                      </div>
                      <span className="muted">›</span>
                    </Link>
                  );
                })}
              </>
            ) : (
              <div className="scroll">
                <table className="tbl">
                  <thead><tr><th>{l.name}</th><th>Status</th><th>Assignee</th><th>Updated</th></tr></thead>
                  <tbody>
                    {treeRows(l.items, children).map(({ issue: i, depth }) => (
                      <tr key={i.id} className="clk" onClick={() => nav(`/tasks/${i.id}`)}>
                        <td style={{ paddingLeft: 10 + depth * 22 }}>{depth ? "↳ " : ""}<span className="mono">{i.identifier}</span> {i.title}{isUrgent(i.priority) && <span className="chip red ml6">Urgent</span>}</td>
                        <td><span className={statusChip(i.status)}>{statusLabel(i.status)}</span></td>
                        <td>{i.assigneeAgentId ? agentMap.get(i.assigneeAgentId)?.name : "—"}</td>
                        <td className="small muted">{new Date(i.updatedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </div>
    </Shell>
  );
}

// A tree inside a lane: roots are issues without a parent in the same set.
function treeRows(items: Issue[], children: Map<string, Issue[]>) {
  const ids = new Set(items.map((i) => i.id));
  const out: { issue: Issue; depth: number }[] = [];
  const walk = (i: Issue, depth: number) => {
    out.push({ issue: i, depth });
    for (const c of children.get(i.id) ?? []) if (ids.has(c.id)) walk(c, depth + 1);
  };
  for (const i of items) if (!i.parentId || !ids.has(i.parentId)) walk(i, 0);
  return out;
}

export const ALL_STATUSES = STATUSES;
