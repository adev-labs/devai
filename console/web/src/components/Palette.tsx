import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useChats } from "../chats";
import { useAgents, useAttention, useIssues, useProjects } from "../data";
import { statusLabel } from "../issues";
import { Icon } from "./Icon";
import { useNewTask } from "./NewTask";
import { useStopAll } from "./StopAll";
import { timeAgo } from "../format";
import { useIsMobile } from "./ui";

interface Item { kind: string; label: string; sub?: string; run: () => void; key?: string }

// Search and commands: ⌘K / Ctrl+K. Issues, projects, agents, chats, sections and actions.
export function Palette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const nav = useNavigate();
  const newTask = useNewTask();
  const stopAll = useStopAll();
  const { data: issues = [] } = useIssues();
  const { data: projects = [] } = useProjects();
  const { data: agents = [] } = useAgents();
  const { data: chats = [] } = useChats();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === "Escape") setOpen(false);
    };
    const o = () => setOpen(true);
    document.addEventListener("keydown", k);
    window.addEventListener("console:palette", o);
    return () => {
      document.removeEventListener("keydown", k);
      window.removeEventListener("console:palette", o);
    };
  }, []);
  useEffect(() => { if (open) { setQ(""); setSel(0); } }, [open]);

  const go = (to: string) => () => nav(to);
  const items = useMemo<Item[]>(() => {
    const actions: Item[] = [
      { kind: "Action", label: "New issue", run: () => newTask.open(), key: "N" },
      { kind: "Action", label: "New chat", run: () => window.dispatchEvent(new Event("console:newchat")) },
      { kind: "Action", label: stopAll.allPaused ? "Resume all agents" : "Stop all agents", run: () => void stopAll.run() },
      ...([["/", "Overview"], ["/chats", "Chats"], ["/tasks", "Issues"], ["/inbox", "Waiting for me"], ["/projects", "Projects"], ["/team", "Team"], ["/costs", "Costs and quotas"], ["/routines", "Schedules"], ["/knowledge", "Knowledge"], ["/settings", "Settings"], ["/settings/log", "Activity log"]] as const)
        .map(([to, l]) => ({ kind: "Section", label: l, run: go(to) })),
    ];
    const s = q.trim().toLowerCase();
    if (!s) return actions;
    const hit = (t: string) => t.toLowerCase().includes(s);
    return [
      ...issues.filter((i) => hit(i.identifier) || hit(i.title)).slice(0, 8).map((i) => ({ kind: "Issue", label: `${i.identifier} ${i.title}`, sub: statusLabel(i.status), run: go(`/tasks/${i.id}`) })),
      ...projects.filter((p) => hit(p.name)).slice(0, 4).map((p) => ({ kind: "Project", label: p.name, run: go(`/projects/${p.id}`) })),
      ...agents.filter((a) => hit(a.name) || hit(a.role)).slice(0, 4).flatMap((a) => [
        { kind: "Agent", label: a.name, sub: "agent page", run: go(`/team/${a.id}`) },
        { kind: "Chat", label: `Message ${a.name}`, run: go(`/chats/${a.id}`) },
      ]),
      ...chats.filter((c) => hit(c.title ?? "")).slice(0, 3).map((c) => ({ kind: "Chat", label: c.title, run: go(`/chats/${c.conversationAgentId}`) })),
      ...actions.filter((a) => hit(a.label)),
    ];
  }, [q, issues, projects, agents, chats, stopAll.allPaused]); // eslint-disable-line react-hooks/exhaustive-deps -- the navigation callbacks do not change the list

  if (!open) return null;
  const choose = (i: Item | undefined) => {
    if (!i) return;
    setOpen(false);
    i.run();
  };
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal" role="dialog" aria-label="Search and commands" style={{ gap: 8 }}>
        <input autoFocus aria-label="Search" placeholder="Issue, project, agent, chat or action…" value={q}
          onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((v) => Math.min(items.length - 1, v + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setSel((v) => Math.max(0, v - 1)); }
            if (e.key === "Enter") choose(items[sel]);
          }} />
        <div ref={listRef} style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: "55vh", overflowY: "auto" }} role="listbox">
          {items.map((it, i) => (
            <button key={`${it.kind}${it.label}${i}`} role="option" aria-selected={i === sel} className={i === sel ? "ddi on" : "ddi"} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
              onMouseEnter={() => setSel(i)} onClick={() => choose(it)}>
              <span className="chip">{it.kind}</span><span className="sp">{it.label}</span>{it.sub && <span className="small muted">{it.sub}</span>}{it.key && <span className="kbd">{it.key}</span>}
            </button>
          ))}
          {items.length === 0 && <div className="small muted" style={{ padding: 10 }}>Nothing found</div>}
        </div>
        <div className="small muted">↑↓ select · Enter open · Esc close</div>
      </div>
    </div>
  );
}

export function SearchButton() {
  const mobile = useIsMobile();
  return (
    <button className={mobile ? "btn sm" : "btn sm srch"} aria-label="Search and commands" onClick={() => window.dispatchEvent(new Event("console:palette"))}>
      <Icon name="search" size={16} />{!mobile && <span className="srch-txt row nowrap" style={{ flex: 1, gap: 8 }}>Search and commands<span className="sp" /><span className="kbd">⌘K</span></span>}
    </button>
  );
}

// Bell: what awaits a decision and what else needs attention. A click goes straight there.
export function Bell() {
  const [open, setOpen] = useState(false);
  const { data } = useAttention();
  const nav = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  const items = data?.items ?? [];
  const label = (k: string) => (k === "approval" ? "Approval needed" : k === "issue_thread_interaction" ? "Agent question" : k === "failed_run" ? "Run failed" : k === "budget_alert" ? "Budget" : "Needs attention");
  return (
    <div style={{ position: "relative" }} ref={ref}>
      <button className="btn sm" aria-label={`Notifications: ${items.length}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M6 8a6 6 0 1112 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 004 0" /></svg>
        {items.length > 0 && <span className="badge warn" style={{ marginLeft: 0 }}>{items.length}</span>}
      </button>
      {open && (
        <div className="menu" style={{ minWidth: mobile ? "calc(100vw - 32px)" : 340, right: mobile ? -60 : 0, maxHeight: "70vh", overflowY: "auto" }}>
          <div className="small muted" style={{ padding: "6px 10px" }}>{items.length ? "Waiting for you" : "No new notifications"}</div>
          {items.slice(0, 10).map((it) => (
            <button key={it.id} className="mi" onClick={() => { setOpen(false); nav(it.relatedIssue ? `/tasks/${it.relatedIssue.id}` : "/inbox"); }}>
              <div className="w500">{label(it.sourceKind)}: {it.subject.title ?? it.relatedIssue?.title}</div>
              <div className="small muted">{it.originAgentName ? `${it.originAgentName} · ` : ""}{timeAgo(it.activityAt)}</div>
            </button>
          ))}
          <button className="mi small t-accent" onClick={() => { setOpen(false); nav("/inbox"); }}>All in "Waiting for me" ›</button>
          <button className="mi small muted" onClick={() => { setOpen(false); nav("/settings/notify"); }}>Set up phone push</button>
        </div>
      )}
    </div>
  );
}
