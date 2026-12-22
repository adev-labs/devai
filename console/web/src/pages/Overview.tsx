import { useQuery } from "@tanstack/react-query";
import { ReviewQueue } from "../components/ResultCard";
import { GetStarted } from "../components/GetStarted";
import { Link } from "react-router-dom";
import { pc } from "../api";
import { useNewTask } from "../components/NewTask";
import { duration, shortTime, timeAgo } from "../format";
import { useIsMobile } from "../components/ui";
import { statusLabel } from "../issues";
import { agentColor, agentInitials, money, projectStatus } from "../agents";
import { useChats } from "../chats";
import { Shell } from "../components/Shell";
import { useActiveRuns, useAgentMap, useAgents, useAttention, useCompanyId, useDashboard, useIssues, useProjects } from "../data";
import type { Agent } from "../types";

function Skeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="stack">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ width: `${80 - i * 15}%` }} />)}
    </div>
  );
}


interface Activity { id: string; actorType: string; agentId: string | null; action: string; entityType: string; entityId: string; details: Record<string, unknown> | null; createdAt: string }

// The feed is collected per object type: agent housekeeping entries (skill, permission and budget sync) come
// in hundreds and would otherwise push everything that matters to a person out of the last N entries.
function useFeed() {
  const cid = useCompanyId();
  return useQuery({
    queryKey: ["activity", cid, "overview"],
    enabled: !!cid,
    queryFn: async () => {
      const get = (type: string, limit: number) => pc.get<Activity[]>(`/companies/${cid}/activity?entityType=${type}&limit=${limit}`);
      const parts = await Promise.all([get("issue", 150), get("approval", 20), get("project", 20), get("agent", 150)]);
      return parts.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
  });
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

export function Overview() {
  const dash = useDashboard();
  const agents = useAgents();
  const agentMap = useAgentMap();
  const runs = useActiveRuns();
  const attention = useAttention();
  const projects = useProjects();
  const feed = useFeed();
  const chats = useChats();
  const issuesQ = useIssues();
  const issues = issuesQ.data ?? [];
  const newTask = useNewTask();
  const mobile = useIsMobile();

  const issueMap = new Map(issues.map((i) => [i.id, i]));
  const chatAgent = new Map((chats.data ?? []).map((c) => [c.id, c.conversationAgentId ?? c.assigneeAgentId ?? ""]));
  // Chat work opens in the chat, not on the issue page.
  const issueHref = (id: string) => (chatAgent.get(id) ? `/chats/${chatAgent.get(id)}` : `/tasks/${id}`);

  const waiting = attention.data?.totalCount ?? 0;
  const busyIds = new Set([...(runs.data ?? []).filter((r) => r.status === "running").map((r) => r.agentId), ...(agents.data ?? []).filter((a) => a.status === "running").map((a) => a.id)]);
  const working = (agents.data ?? []).filter((a) => busyIds.has(a.id));
  const live = (runs.data?.length ?? 0) > 0;

  const count = (st: string) => issues.filter((i) => i.status === st).length;
  const active = issues.filter((i) => ["todo", "in_progress", "in_review", "blocked"].includes(i.status)).length;

  const errored = (agents.data ?? []).filter((a) => a.status === "error");
  const budgetPaused = dash.data?.budgets?.pausedAgents ?? 0;

  const items = (attention.data?.items ?? []).slice(0, 5);
  // Paperclip does not put the title into a deletion event: take it from the creation event of the same issue.
  const createdTitles = new Map((feed.data ?? []).filter((e) => e.action === "issue.created" || e.action === "project.created" || e.action === "agent.hire_created").map((e) => [e.entityId, [str(e.details?.identifier), str(e.details?.title) ?? str(e.details?.name)].filter(Boolean).join(" ")]));
  const events = (feed.data ?? []).map((e) => describe(e, { agentMap, issueMap, chatAgent, issueHref, createdTitles })).filter((x) => x !== null).slice(0, 12);
  const visibleProjects = (projects.data ?? []).filter((p) => !p.archivedAt);

  return (
    <Shell title="Overview" subtitle="what is happening right now" actions={mobile ? <button className="btn sm pri" onClick={() => newTask.open()}>+ Issue</button> : undefined}>
      <div className="content">
        {dash.isError && <div className="err">Could not load Paperclip data. <button className="btn sm" onClick={() => dash.refetch()}>Retry</button></div>}
        <GetStarted />
        {(errored.length > 0 || budgetPaused > 0) && (
          <div className="err" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            {errored.length > 0 && <span>In error: <b>{errored.map((a) => a.name).join(", ")}</b>; the agent takes no work.</span>}
            {budgetPaused > 0 && <span>Paused by budget: <b>{budgetPaused}</b>.</span>}
            <span className="sp" />
            <Link className="btn sm" to={errored.length ? `/team/${errored[0]!.id}` : "/costs"}>Look into it</Link>
          </div>
        )}
        <ReviewQueue agentName={(id) => agents.data?.find((a) => a.id === id)?.name} />
        <div className="grid4">
          <Link to="/team" className="card kpi clickcard">
            <div className="small muted">Working now</div>
            <div className="v">{agents.data ? `${working.length} of ${agents.data.length}` : "…"}</div>
            <div className="small muted">{working.map((a) => a.name).join(", ") || "all idle"}</div>
          </Link>
          <Link to="/inbox" className="card kpi clickcard">
            <div className="small muted">Waiting for you</div>
            <div className="v" style={{ color: waiting ? "var(--warn)" : undefined }}>{attention.data ? waiting : "…"}</div>
            <div className="small muted">approvals and questions</div>
          </Link>
          <Link to="/costs" className="card kpi clickcard">
            <div className="small muted">Spend this month</div>
            <div className="v">
              {dash.data ? money(dash.data.costs.monthSpendCents) : "…"}{" "}
              <span className="small muted">{dash.data ? (dash.data.costs.monthBudgetCents ? `/ ${money(dash.data.costs.monthBudgetCents)}` : "no company limit") : "…"}</span>
            </div>
            <div className="bar mt8">
              <span style={{ width: `${Math.min(100, dash.data?.costs.monthUtilizationPercent ?? 0)}%` }} />
            </div>
          </Link>
          <Link to="/tasks" className="card kpi clickcard">
            <div className="small muted">Issues in progress</div>
            <div className="v">{issuesQ.data ? active : "…"}</div>
            <div className="small muted">{active ? `in progress ${count("in_progress")} · in review ${count("in_review")} · blocked ${count("blocked")}` : `none active · done ${count("done")}`}</div>
          </Link>
        </div>

        <div className="grid2">
          <section className="card">
            <h2 className="h2"><span className={live ? "dot live" : "dot"} style={live ? undefined : { background: "#C7CBD1" }} />In progress now</h2>
            {runs.isLoading && <Skeleton />}
            {runs.data?.length === 0 && <div className="small muted">All agents are idle.</div>}
            {runs.data?.map((r) => {
              const a = agentMap.get(r.agentId);
              const issueId = r.contextSnapshot?.issueId;
              const inChat = !!(issueId && chatAgent.get(issueId));
              const issue = issueId ? issueMap.get(issueId) : undefined;
              return (
                <div key={r.id} className="li">
                  <div className="av" style={{ background: a ? agentColor(a) : "#98A2B3" }}>{a ? agentInitials(a) : "?"}</div>
                  <div className="fill">
                    <div className="w600">{a?.name ?? "Agent"}</div>
                    <div className="small muted ellipsis">
                      {r.status === "queued" ? "queued" : `working ${duration(r.startedAt, null)}`}
                      {inChat ? " · replying in chat" : issue ? ` · ${issue.identifier} ${issue.title}` : ""}
                    </div>
                  </div>
                  {issueId && <Link className="btn sm pri" to={issueHref(issueId)}>{inChat ? "Open chat" : "View work"}</Link>}
                </div>
              );
            })}
          </section>

          <section className="card">
            <h2 className="h2">Waiting for your decision<span className="sp" /><Link className="btn sm ghost" style={{ margin: "-6px 0" }} to="/inbox">All ›</Link></h2>
            {attention.isLoading && <Skeleton />}
            {items.length === 0 && !attention.isLoading && <div className="small muted">Nothing needs your decision.</div>}
            {items.map((it) => (
              <Link key={it.id} to={it.relatedIssue ? issueHref(it.relatedIssue.id) : "/inbox"} className="li">
                <span className={it.sourceKind === "approval" ? "chip purple" : it.sourceKind === "issue_thread_interaction" ? "chip blue" : "chip red"}>
                  {it.sourceKind === "approval" ? "Approval" : it.sourceKind === "issue_thread_interaction" ? "Question" : "Attention"}
                </span>
                <div className="fill"><div className="w500">{it.subject.title ?? it.relatedIssue?.title}</div><div className="small muted">{it.originAgentName ? `from ${it.originAgentName} · ` : ""}{timeAgo(it.activityAt)}</div></div>
                <span className="small muted">›</span>
              </Link>
            ))}
          </section>
        </div>

        <div className="grid2">
          <section className="card">
            <h2 className="h2">Activity</h2>
            {feed.isLoading && <Skeleton rows={3} />}
            {feed.isError && <div className="small muted">Could not load the activity feed.</div>}
            {events.length === 0 && !feed.isLoading && !feed.isError && <div className="small muted">No events yet.</div>}
            {events.map((ev) => {
              const body = (
                <>
                  <span className="small muted" style={{ flex: "0 0 44px", whiteSpace: "nowrap" }}>{shortTime(ev.at)}</span>
                  {ev.agent ? <div className="av s" style={{ background: agentColor(ev.agent) }}>{agentInitials(ev.agent)}</div> : <div className="av s" style={{ background: "#17181C" }}>{ev.who === "You" ? "Y" : "P"}</div>}
                  <div className="fill">
                    <div><b>{ev.who}</b> <span className="muted">·</span> {ev.text}</div>
                    {ev.subject && <div className="small muted ellipsis">{ev.subject}</div>}
                  </div>
                </>
              );
              return ev.href
                ? <Link key={ev.id} to={ev.href} className="li" style={{ padding: "8px", flexWrap: "nowrap" }}>{body}</Link>
                : <div key={ev.id} className="li" style={{ padding: "8px", flexWrap: "nowrap" }}>{body}</div>;
            })}
          </section>

          <section className="card">
            <h2 className="h2">Projects<span className="sp" /><Link className="btn sm ghost" style={{ margin: "-6px 0" }} to="/projects">All ›</Link></h2>
            {projects.isLoading && <Skeleton />}
            {visibleProjects.map((p) => {
              const own = issues.filter((i) => i.projectId === p.id);
              const done = own.filter((i) => i.status === "done").length;
              return (
                <Link key={p.id} to={`/projects/${p.id}`} className="li">
                  <div className="fill">
                    <div className="w600">{p.name}</div>
                    <div className="small muted ellipsis">{own.length ? `${done} of ${own.length} issues done` : p.description?.slice(0, 120)}</div>
                  </div>
                  <span className={projectStatus(p.status).cls}>{projectStatus(p.status).label}</span>
                </Link>
              );
            })}
            {projects.data && visibleProjects.length === 0 && <div className="small muted">No projects yet.</div>}
          </section>
        </div>
      </div>
    </Shell>
  );
}

interface FeedCtx {
  agentMap: Map<string, Agent>;
  issueMap: Map<string, { identifier: string; title: string }>;
  chatAgent: Map<string, string>;
  issueHref: (id: string) => string;
  createdTitles: Map<string, string>;
}
interface FeedItem { id: string; at: string; who: string; agent: Agent | undefined; text: string; subject: string | null; href: string | null }

// A readable description of an event, or null for housekeeping noise. The actor may be
// "You", an agent or Paperclip itself.
function describe(e: Activity, c: FeedCtx): FeedItem | null {
  const d = e.details ?? {};
  const agent = e.agentId ? c.agentMap.get(e.agentId) : undefined;
  const who = e.actorType === "user" ? "You" : agent?.name ?? "Paperclip";
  const base = { id: e.id, at: e.createdAt, who, agent };

  if (e.entityType === "issue") {
    const chatWith = c.chatAgent.get(e.entityId);
    const issue = c.issueMap.get(e.entityId);
    const label = chatWith
      ? `chat with ${c.agentMap.get(chatWith)?.name ?? "an agent"}`
      : issue ? `${issue.identifier} ${issue.title}` : [str(d.identifier), str(d.title) ?? str(d.issueTitle)].filter(Boolean).join(" ") || c.createdTitles.get(e.entityId) || null;
    const href = chatWith || issue ? c.issueHref(e.entityId) : null;
    const item = (text: string, subject: string | null = label) => ({ ...base, text, subject, href });
    switch (e.action) {
      case "issue.created": return item("new issue");
      case "issue.deleted": return item(chatWith ? "chat deleted" : "issue deleted");
      case "issue.comment_added": return item(chatWith ? "message" : "comment");
      case "issue.attachment_added": return item(`file ${str(d.originalFilename) ?? ""}`.trim());
      case "issue.conversation_opened": return { ...item("new chat", `with ${c.agentMap.get(str(d.agentId) ?? "")?.name ?? "an agent"}`), href: str(d.agentId) ? `/chats/${d.agentId}` : null };
      case "issue.document_created": return item(`document "${str(d.title) ?? str(d.key) ?? ""}"`);
      case "issue.work_product_created": return d.type === "commit" ? item("commit") : null;
      case "issue.thread_interaction_created":
        if (e.actorType !== "agent") return null;
        return item(d.addresseeAgentId ? `question for ${c.agentMap.get(String(d.addresseeAgentId))?.name ?? "an agent"}` : "question for you");
      case "issue.thread_interaction_accepted": return item("answer: yes");
      case "issue.thread_interaction_rejected": return item("answer: no");
      case "issue.thread_interaction_answered": return item("answer to a question");
      case "issue.updated":
        // Chat statuses (awaiting reply and so on) are conversation state, not events.
        if (chatWith || typeof d.status !== "string") return null;
        return item(`status → "${statusLabel(d.status)}"`);
      default: return null;
    }
  }
  if (e.entityType === "approval") {
    // A hire the board made itself (setup, Console) is one "hired" entry on the agent, not three approval steps.
    if (str(d.type) === "hire_agent" && e.actorType === "user") return null;
    const text = { "approval.created": "approval requested", "approval.approved": "approved", "approval.rejected": "rejected" }[e.action];
    return text ? { ...base, text, subject: str(d.type) === "hire_agent" ? "agent hire" : null, href: "/inbox" } : null;
  }
  if (e.entityType === "project") {
    const text = { "project.created": "new project", "project.deleted": "project deleted" }[e.action];
    return text ? { ...base, text, subject: str(d.name) ?? c.createdTitles.get(e.entityId) ?? null, href: e.action === "project.created" ? `/projects/${e.entityId}` : null } : null;
  }
  if (e.entityType === "agent") {
    const text = { "agent.hire_created": e.actorType === "user" ? "hired" : "hire requested", "agent.paused": "paused", "agent.resumed": "resumed", "agent.runtime_session_reset": "memory reset", "agent.terminated": "removed from the team" }[e.action];
    const target = c.agentMap.get(e.entityId);
    return text ? { ...base, text, subject: target?.name ?? str(d.name) ?? c.createdTitles.get(e.entityId) ?? null, href: target ? `/team/${target.id}` : null } : null;
  }
  return null;
}
