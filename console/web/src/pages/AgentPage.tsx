import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { pc } from "../api";
import { useModelLabel } from "../models";
import { agentColor, agentInitials, agentStatus, money, subscriptionOf } from "../agents";
import { splitTopics, useChatComments, useChats } from "../chats";
import { Conversation } from "../components/Conversation";
import { AgentMemory } from "../components/AgentMemory";
import { Shell } from "../components/Shell";
import { duration, timeAgo } from "../format";
import { useIsMobile, useUi } from "../components/ui";
import { useActiveRuns, useAgents, useCompanyId, useIssues } from "../data";
import { statusChip, statusLabel } from "../issues";
import { useSetup } from "../setup";
import type { Agent, HeartbeatRun } from "../types";
import { AgentSettings } from "../components/AgentSettings";
import { RulesTab } from "../components/AgentRules";


export function AgentPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const { data: agents = [] } = useAgents();
  const agent = agents.find((a) => a.id === id);
  const modelLabel = useModelLabel();
  const runs = useActiveRuns();
  const { data: issues = [] } = useIssues();
  const nav = useNavigate();
  const mobile = useIsMobile();
  const qc = useQueryClient();
  const { confirm, toast } = useUi();
  const [settings, setSettings] = useState(false);
  const readyInfo = useSetup().data?.agents.find((a) => a.id === id);
  const live = runs.data?.find((r) => r.agentId === id);
  const tab = params.get("tab") ?? (live ? "now" : "chat");

  if (!agent) return <Shell title="Agent"><div className="content">{agents.length ? <div className="card empty">Agent not found. <Link to="/team">To the team</Link></div> : <div className="skeleton" />}</div></Shell>;
  const st = agentStatus(agent);
  const paused = agent.status === "paused";

  const togglePause = async () => {
    if (!paused) {
      const ok = await confirm({ title: `Pause ${agent.name}?`, text: "The agent finishes its current step and stops. New issues wait until you resume it.", ok: "Pause" });
      if (!ok) return;
    }
    try {
      await pc.post(`/agents/${agent.id}/${paused ? "resume" : "pause"}`);
      toast(paused ? `${agent.name} is working again` : `${agent.name} is paused`);
      void qc.invalidateQueries({ queryKey: ["agents"] });
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  const tabs: [string, string][] = [["now", live ? "Working on ●" : "Working on"], ["chat", "Chat"], ["tasks", "Issues"], ["runs", "Runs"], ["memory", "Memory"], ["rules", "Role and lessons"]];
  const hb = agent.runtimeConfig?.heartbeat;
  const schedule = hb?.enabled && hb.intervalSec ? `every ${hb.intervalSec >= 3600 ? `${Math.round(hb.intervalSec / 3600)} h` : `${Math.round(hb.intervalSec / 60)} min`} if there is work` : "none: events only (issue, message, reply)";
  return (
    <Shell title={agent.name} subtitle="team" conversation={tab === "now" || tab === "chat"}>
      <div className="cpage">
        <div className="chead">
          <button className="btn sm ghost" aria-label="Back" onClick={() => (history.length > 1 ? nav(-1) : nav("/team"))}>←</button>
          <div className="av" style={{ background: agentColor(agent), width: 36, height: 36, flexBasis: 36 }}>{agentInitials(agent)}</div>
          <div style={{ minWidth: 0, flex: mobile ? 1 : undefined }}><div className="ttl">{agent.name}</div><div className="small muted ellipsis">{modelLabel(agent)}</div></div>
          {!mobile && <span className={st.cls}>{st.label}</span>}
          <span className="sp" />
          {!mobile && <button className="btn sm" onClick={togglePause}>{paused ? "Resume" : "Pause"}</button>}
          <button className="btn sm" onClick={() => setSettings(true)}>{mobile ? "Settings" : "Agent settings"}</button>
        </div>
        {readyInfo?.ready === false && agent.status !== "error" && (
          <div className="note row" style={{ margin: "8px 16px 0" }}>
            <span className="sp">{agent.name} cannot work: {readyInfo.reason}.</span>
            {readyInfo.fix === "model" ? <button className="btn sm" onClick={() => setSettings(true)}>Choose a model</button> : <Link className="btn sm" to="/settings/models">Connect</Link>}
          </div>
        )}
        {agent.status === "error" && <div className="err" style={{ margin: "8px 16px 0" }}>{agent.name} is in an error state and takes no work{agent.errorReason ? `: ${agent.errorReason}` : "."} Recent runs are in the Runs tab.</div>}
        <div className="tabs" style={{ padding: "0 16px", background: "#fff" }}>
          {tabs.map(([k, l]) => <button key={k} className={tab === k ? "tab on" : "tab"} onClick={() => setParams({ tab: k }, { replace: true })}>{l}</button>)}
        </div>
        <div className="csplit">
          <section className="ccol">
            {tab === "now" && <NowTab agent={agent} run={live} />}
            {tab === "chat" && <ChatTab agent={agent} />}
            {tab === "tasks" && (
              <div className="msgs">
                {issues.filter((i) => i.assigneeAgentId === agent.id && i.status !== "cancelled").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((i) => (
                  <Link key={i.id} to={`/tasks/${i.id}`} className="li"><span className={statusChip(i.status)}>{statusLabel(i.status)}</span><span className="mono">{i.identifier}</span><span className="sp">{i.title}</span></Link>
                ))}
                {!issues.some((i) => i.assigneeAgentId === agent.id) && <div className="empty">No issues.</div>}
              </div>
            )}
            {tab === "runs" && <RunsTab agent={agent} />}
            {tab === "memory" && <AgentMemory agent={agent} />}
            {tab === "rules" && <RulesTab agent={agent} />}
          </section>
          {!mobile && (
            <aside className="cctx">
              <div className="ctxsec"><div className="lbl">Status</div><span className={st.cls} style={{ alignSelf: "flex-start" }}>{st.label}</span>{agent.pauseReason && <div className="small muted">{agent.pauseReason}</div>}{agent.errorReason && agent.status === "error" && <div className="small t-danger">{agent.errorReason}</div>}
                {agent.lastHeartbeatAt && <div className="small muted">last run {timeAgo(agent.lastHeartbeatAt)}</div>}</div>
              <div className="ctxsec"><div className="lbl">Scheduled check</div><div className="small">{schedule}</div></div>
              <div className="ctxsec"><div className="lbl">Model and reasoning</div><div className="small">{modelLabel(agent)}</div><button className="btn sm ghost" style={{ alignSelf: "flex-start", paddingLeft: 0 }} onClick={() => setSettings(true)}>Change in settings</button></div>
              <div className="ctxsec"><div className="lbl">Monthly budget</div>
                {subscriptionOf(agent) ? <div className="small">{subscriptionOf(agent)} subscription: uses quota, not money</div> : <><div className="bar"><span style={{ width: `${agent.budgetMonthlyCents ? Math.min(100, (agent.spentMonthlyCents / agent.budgetMonthlyCents) * 100) : 0}%` }} /></div><div className="small muted">{money(agent.spentMonthlyCents)} {agent.budgetMonthlyCents ? `of ${money(agent.budgetMonthlyCents)}` : "· no limit"}</div></>}
              </div>
              <div className="ctxsec"><div className="lbl">Queue</div>
                {issues.filter((i) => i.assigneeAgentId === agent.id && ["todo", "in_progress", "blocked"].includes(i.status)).slice(0, 5).map((i) => <Link key={i.id} className="small" to={`/tasks/${i.id}`}>{i.identifier} {i.title}</Link>)}
                {!issues.some((i) => i.assigneeAgentId === agent.id && ["todo", "in_progress", "blocked"].includes(i.status)) && <div className="small muted">empty</div>}
              </div>
            </aside>
          )}
        </div>
      </div>
      {settings && <AgentSettings agent={agent} onClose={() => setSettings(false)} onTogglePause={togglePause} />}
    </Shell>
  );
}

function NowTab({ agent, run }: { agent: Agent; run: HeartbeatRun | undefined }) {
  const issueId = run?.contextSnapshot?.issueId;
  const { data: issues = [] } = useIssues();
  const issue = issues.find((i) => i.id === issueId);
  const nav = useNavigate();
  if (!run || !issueId) {
    return (
      <div className="msgs">
        <div className="empty">{agent.name} is idle now.
          <div style={{ marginTop: 10 }}><button className="btn" onClick={() => nav(`?tab=chat`)}>Write in chat</button></div>
        </div>
      </div>
    );
  }
  return (
    <Conversation
      issueId={issueId}
      placeholder={`Message to issue ${issue?.identifier ?? ""}: ${agent.name} sees it at the next step…`}
      extraTop={<div className="sysl">{issue ? <>working on&nbsp;<Link to={`/tasks/${issue.id}`}>{issue.identifier} {issue.title}</Link></> : "working"}</div>}
    />
  );
}

function ChatTab({ agent }: { agent: Agent }) {
  const chats = useChats();
  const chat = chats.data?.find((c) => c.conversationAgentId === agent.id);
  const comments = useChatComments(chat ? [chat.id] : []);
  const topics = chat ? splitTopics(chat, comments.data?.[chat.id] ?? [], {}) : [];
  const active = topics[topics.length - 1];
  if (chats.isLoading) return <div className="msgs"><div className="skeleton" /></div>;
  if (!chat || !active) {
    return <div className="msgs"><div className="empty">No chat with {agent.name} yet.<div style={{ marginTop: 10 }}><Link className="btn pri" to={`/chats/${agent.id}`}>Message {agent.name}</Link></div></div></div>;
  }
  return (
    <Conversation issueId={chat.id} chat hiddenBefore={active.startAt} placeholder={`Write to ${agent.name}…`}
      extraTop={<div className="small muted" style={{ textAlign: "center" }}>Current thread · <Link to={`/chats/${agent.id}`}>open in Chats</Link></div>} />
  );
}

function RunsTab({ agent }: { agent: Agent }) {
  const cid = useCompanyId();
  const { data: issues = [] } = useIssues();
  const chats = useChats();
  const chatIds = new Set((chats.data ?? []).map((c) => c.id));
  const SOURCE: Record<string, string> = { timer: "scheduled check", assignment: "issue assigned", on_demand: "manual run", automation: "issue event" };
  const runs = useQuery({ queryKey: ["runs", "agent", agent.id], queryFn: () => pc.get<(HeartbeatRun & { usageJson?: { costUsd?: number; billingType?: string } | null })[]>(`/companies/${cid}/heartbeat-runs?agentId=${agent.id}&limit=40`), enabled: !!cid });
  const label: Record<string, [string, string]> = { running: ["running", "chip blue"], queued: ["queued", "chip blue"], succeeded: ["succeeded", "chip green"], failed: ["failed", "chip red"], cancelled: ["stopped", "chip"], timed_out: ["timed out", "chip red"] };
  return (
    <div className="msgs">
      {runs.isLoading && <div className="skeleton" />}
      {(runs.data ?? []).map((r) => {
        const [l, c] = label[r.status] ?? [r.status, "chip"];
        const issueId = r.contextSnapshot?.issueId;
        const issue = issues.find((i) => i.id === issueId);
        const inChat = !!issueId && chatIds.has(issueId);
        const cost = r.usageJson?.billingType === "subscription_included" ? "subscription" : r.usageJson?.costUsd ? `$${r.usageJson.costUsd.toFixed(2)}` : "";
        const row = (
          <>
            <span className={c}>{l}</span>
            <span style={{ flex: 1, minWidth: 160 }}>{timeAgo(r.startedAt ?? r.createdAt)} · {r.status === "succeeded" && !(r as { logBytes?: number | null }).logBytes ? "memory reset (housekeeping, no model)" : inChat ? "chat reply" : issue ? `${issue.identifier} ${issue.title}` : issueId ? "issue deleted" : SOURCE[r.invocationSource] ?? r.invocationSource}</span>
            <span className="small muted">{[duration(r.startedAt, r.finishedAt), cost].filter(Boolean).join(" · ")}</span>
            {r.error && <div className={r.status === "failed" || r.status === "timed_out" ? "small" : "small muted"} style={{ flexBasis: "100%", color: r.status === "failed" || r.status === "timed_out" ? "var(--danger)" : undefined }}>{r.error.slice(0, 200)}</div>}
          </>
        );
        return inChat ? <Link key={r.id} to={`/chats/${agent.id}`} className="li">{row}</Link> : issue ? <Link key={r.id} to={`/tasks/${issue.id}`} className="li">{row}</Link> : <div key={r.id} className="li">{row}</div>;
      })}
      {runs.data?.length === 0 && <div className="empty">No runs yet.</div>}
      <div className="small muted">A click opens the issue or chat, where this run expands step by step.</div>
    </div>
  );
}
