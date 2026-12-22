import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { HireSheet } from "../components/HireSheet";
import { TeamTabs } from "../components/TeamTabs";
import { useSetup } from "../setup";
import { useModelLabel } from "../models";
import { agentColor, agentInitials, agentStatus, money, subscriptionOf } from "../agents";
import { Shell } from "../components/Shell";
import { useIsMobile } from "../components/ui";
import { useActiveRuns, useAgents, useIssues } from "../data";
import { useChats } from "../chats";

export function Team() {
  const { data: agents = [], isLoading } = useAgents();
  const modelLabel = useModelLabel();
  const runs = useActiveRuns();
  const { data: issues = [] } = useIssues();
  const nav = useNavigate();
  const mobile = useIsMobile();
  const chats = useChats();
  const [hiring, setHiring] = useState(false);
  const ready = new Map((useSetup().data?.agents ?? []).map((a) => [a.id, a]));
  const blocked = [...ready.values()].filter((a) => a.ready === false).length;
  const why = (id: string) => { const r = ready.get(id); return r?.ready === false ? r.reason : null; };
  const chatIds = new Set((chats.data ?? []).map((c) => c.id));
  const doing = (agentId: string) => {
    const r = runs.data?.find((x) => x.agentId === agentId);
    const iid = r?.contextSnapshot?.issueId;
    const issue = iid ? issues.find((i) => i.id === iid) : undefined;
    if (!r) return "—";
    if (r.status === "queued") return "queued";
    return iid && chatIds.has(iid) ? "replying in chat" : issue ? `${issue.identifier} ${issue.title}` : "working";
  };
  const budget = (a: (typeof agents)[number]) => (subscriptionOf(a) ? `${subscriptionOf(a)} quota` : a.budgetMonthlyCents ? `${money(a.spentMonthlyCents)} / ${money(a.budgetMonthlyCents)}` : `${money(a.spentMonthlyCents)} · no limit`);
  const pct = (a: (typeof agents)[number]) => (a.budgetMonthlyCents ? Math.min(100, (a.spentMonthlyCents / a.budgetMonthlyCents) * 100) : 0);

  return (
    <Shell title="Team" subtitle={agents.length ? `${agents.length} ${agents.length === 1 ? "agent" : "agents"}` : undefined} actions={<><button className="btn sm pri" aria-label="Add agent" onClick={() => setHiring(true)}>{mobile ? "+ Add" : "Add agent"}</button></>}>
      <div className="content">
        <TeamTabs />
        {blocked > 0 && (
          <div className="note row">
            <span className="sp">{blocked === agents.length ? "No agent can work yet: connect a model provider or the Claude subscription, then choose models." : `${blocked} ${blocked === 1 ? "agent cannot" : "agents cannot"} work: their model provider is not connected.`}</span>
            <Link className="btn sm" to="/settings/models">Connect</Link><Link className="btn sm pri" to="/team/models">Choose models</Link>
          </div>
        )}
        {isLoading && <div className="skeleton" style={{ width: "50%" }} />}
        {mobile ? (
          <section className="card" style={{ padding: "2px 14px" }}>
            {agents.map((a, i) => {
              const st = agentStatus(a);
              return (
                <button key={a.id} className="li" style={i === 0 ? { borderTop: 0 } : undefined} onClick={() => nav(`/team/${a.id}`)}>
                  <div className="av" style={{ background: agentColor(a) }}>{agentInitials(a)}</div>
                  <div className="fill"><b>{a.name}</b><div className="small muted">{modelLabel(a)}</div>{why(a.id) && <div className="small t-danger">{why(a.id)}</div>}</div>
                  <span className={st.cls}>{st.label}</span><span className="muted">›</span>
                </button>
              );
            })}
          </section>
        ) : (
          <div className="card scroll" style={{ padding: 0 }}>
            <table className="tbl">
              <thead><tr><th>Agent</th><th>Status</th><th>Working on</th><th>Model · reasoning</th><th>Monthly budget</th><th /></tr></thead>
              <tbody>
                {agents.map((a) => {
                  const st = agentStatus(a);
                  return (
                    <tr key={a.id} className="clk" onClick={() => nav(`/team/${a.id}`)}>
                      <td><div className="row nowrap"><div className="av" style={{ background: agentColor(a) }}>{agentInitials(a)}</div><div><b>{a.name}</b><div className="small muted">{a.title ?? a.role}</div></div></div></td>
                      <td><span className={st.cls}>{st.label}</span></td>
                      <td className="small">{doing(a.id)}</td>
                      <td className="small">{modelLabel(a)}{why(a.id) && <div className="t-danger">{why(a.id)}</div>}</td>
                      <td style={{ minWidth: 130 }}><div className="bar"><span style={{ width: `${pct(a)}%` }} /></div><div className="small muted" style={{ marginTop: 3 }}>{budget(a)}</div></td>
                      <td className="small muted">Open ›</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="small muted">Click an agent for its page: current work, chat, issues, runs, role and lessons. The Models tab sets models for the whole team at once.</div>
      </div>
      {hiring && <HireSheet onClose={() => setHiring(false)} />}
    </Shell>
  );
}
