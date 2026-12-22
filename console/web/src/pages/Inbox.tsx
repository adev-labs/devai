import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { pc } from "../api";
import { ApprovalCard, InteractionCard } from "../components/Cards";
import { RequestCard, useRequests } from "../components/RequestCard";
import { Shell } from "../components/Shell";
import { StandingList, useStanding } from "../components/Standing";
import { timeAgo } from "../format";
import { useIsMobile } from "../components/ui";
import { useChats } from "../chats";
import { useAgentMap, useApprovals, useAttention, useCompanyId, useIssues } from "../data";
import type { Approval, AttentionItem, Interaction } from "../types";

const KIND: Record<string, [string, string]> = {
  approval: ["Approval", "chip purple"],
  issue_thread_interaction: ["Agent question", "chip blue"],
  recovery_action: ["Issue stuck", "chip red"],
  failed_run: ["Run failed", "chip red"],
  budget_alert: ["Budget", "chip amber"],
  agent_error_alert: ["Agent error", "chip red"],
  blocker_attention: ["Blocker", "chip amber"],
  review: ["Review", "chip amber"],
  decision: ["Decision", "chip purple"],
  productivity_review: ["Agent stalling", "chip amber"],
  join_request: ["Access request", "chip"],
};

// Discussion link: a card from a chat opens the chat, one from an issue opens the issue.
function useIssueHref() {
  const chats = useChats();
  const agents = useAgentMap();
  const chatAgent = new Map((chats.data ?? []).map((c) => [c.id, c.conversationAgentId ?? c.assigneeAgentId ?? ""]));
  return (issueId: string) => {
    const a = chatAgent.get(issueId);
    return a ? { href: `/chats/${a}`, chat: `chat with ${agents.get(a)?.name ?? "the agent"}` } : { href: `/tasks/${issueId}`, chat: null };
  };
}

// The issue an entry belongs to: the related one, the entry itself, or the approval's issue.
export function itemIssueId(item: AttentionItem): string | null {
  if (item.relatedIssue?.id) return item.relatedIssue.id;
  if (item.subject.kind === "issue") return item.subject.id;
  const fromMeta = item.subject.metadata?.issueId;
  return typeof fromMeta === "string" ? fromMeta : null;
}

// Paperclip explanations, rephrased with what to do.
const WHY: [RegExp, string][] = [
  [/in review with a linked pending approval/i, "The issue stopped and waits for your decision on the approval below."],
  [/approval is pending a board decision/i, "Your decision is needed: approve or reject."],
  [/in review/i, "The issue is in review and waits for you: check the result and accept it, or write what to fix."],
  [/blocked/i, "The issue is blocked: open it to see why."],
];
const whyRu = (s: string) => WHY.find(([re]) => re.test(s))?.[1] ?? s;

// Load the request itself (an approval or a question) and show the same card as in the issue feed.
function ItemCard({ item }: { item: AttentionItem }) {
  const agents = useAgentMap();
  const hrefOf = useIssueHref();
  const issueId = itemIssueId(item);
  // "Issue in review": the decision is in its pending approvals and cards, shown right here.
  const linkedApprovals = useQuery({
    queryKey: ["issue", issueId, "approvals"],
    queryFn: () => pc.get<(Approval & { decisionNote?: string | null })[]>(`/issues/${issueId}/approvals`),
    enabled: item.sourceKind === "review" && !!issueId,
  });
  const linkedCards = useQuery({
    queryKey: ["issue", issueId, "interactions"],
    queryFn: () => pc.get<Interaction[]>(`/issues/${issueId}/interactions`),
    enabled: item.sourceKind === "review" && !!issueId,
  });
  const approval = useQuery({
    queryKey: ["approvals", "one", item.subject.id],
    queryFn: () => pc.get<Approval & { decisionNote?: string | null }>(`/approvals/${item.subject.id}`),
    enabled: item.sourceKind === "approval",
  });
  const interactions = useQuery({
    queryKey: ["issue", issueId, "interactions"],
    queryFn: () => pc.get<Interaction[]>(`/issues/${issueId}/interactions`),
    enabled: item.sourceKind === "issue_thread_interaction" && !!issueId,
  });
  const interaction = interactions.data?.find((x) => x.id === item.subject.id);
  const pendingApprovals = (linkedApprovals.data ?? []).filter((a) => a.status === "pending");
  const pendingCards = (linkedCards.data ?? []).filter((c) => c.status === "pending");
  const [label, cls] = KIND[item.sourceKind] ?? [item.sourceKind, "chip"];
  const link = issueId ? hrefOf(issueId) : null;

  return (
    <article className="card stack">
      <div className="row">
        <span className={cls}>{label}</span>
        {link && <Link to={link.href} className="small">{link.chat ?? `${item.relatedIssue?.identifier ?? item.subject.identifier ?? ""} ${item.relatedIssue?.title ?? (item.subject.kind === "issue" ? item.subject.title : "issue") ?? ""}`.trim()}</Link>}
        <span className="sp" />
        <span className="small muted">{item.originAgentName ? `${item.originAgentName} · ` : ""}{timeAgo(item.activityAt)}</span>
      </div>
      {item.sourceKind === "approval" && approval.data && issueId && <ApprovalCard ap={approval.data} issueId={issueId} agent={approval.data.requestedByAgentId ? agents.get(approval.data.requestedByAgentId) : undefined} />}
      {item.sourceKind === "approval" && approval.data && !issueId && <ApprovalCard ap={approval.data} issueId="" agent={approval.data.requestedByAgentId ? agents.get(approval.data.requestedByAgentId) : undefined} />}
      {item.sourceKind === "issue_thread_interaction" && interaction && <InteractionCard it={interaction} where="inbox" discussHref={link?.href} agent={interaction.createdByAgentId ? agents.get(interaction.createdByAgentId) : undefined} />}
      {!["approval", "issue_thread_interaction"].includes(item.sourceKind) && (
        <>
          <b>{item.subject.title ?? item.subject.identifier}</b>
          <div className="small">{whyRu(item.whyNow)}</div>
          {pendingApprovals.map((ap) => <ApprovalCard key={ap.id} ap={ap} issueId={issueId ?? ""} agent={ap.requestedByAgentId ? agents.get(ap.requestedByAgentId) : undefined} />)}
          {pendingCards.map((it) => <InteractionCard key={it.id} it={it} where="inbox" discussHref={link?.href} agent={it.createdByAgentId ? agents.get(it.createdByAgentId) : undefined} />)}
        </>
      )}
      {link && <div><Link className="btn sm ghost" style={{ paddingLeft: 0 }} to={link.href}>{link.chat ? "Open chat ›" : "Open issue ›"}</Link></div>}
    </article>
  );
}

const APPROVAL_TYPE: Record<string, string> = { request_board_approval: "Approval", hire_agent: "Agent hire", budget_override: "Budget" };
const CARD_KIND: Record<string, string> = {
  ask_user_questions: "Question", request_confirmation: "Confirmation", request_checkbox_confirmation: "Confirmation",
  suggest_tasks: "Suggested issues", request_item_verdicts: "Review", connection_intent: "Service connection",
};
const CARD_RESULT: Record<string, [string, string]> = {
  "issue.thread_interaction_accepted": ["Accepted", "chip green"],
  "issue.thread_interaction_answered": ["Answered", "chip green"],
  "issue.thread_interaction_rejected": ["Rejected", "chip red"],
};
interface Activity { id: string; actorType: string; action: string; entityId: string; details: Record<string, unknown> | null; createdAt: string }

function useCardDecisions() {
  const cid = useCompanyId();
  return useQuery({
    queryKey: ["activity", cid, "card-decisions"],
    enabled: !!cid,
    queryFn: async () => (await pc.get<Activity[]>(`/companies/${cid}/activity?entityType=issue&limit=500`)).filter((a) => a.actorType === "user" && a.action in CARD_RESULT),
  });
}

function History() {
  const approvals = useApprovals();
  const cards = useCardDecisions();
  const agents = useAgentMap();
  const { data: issues = [] } = useIssues();
  const hrefOf = useIssueHref();
  const issueMap = new Map(issues.map((i) => [i.id, i]));
  const appr: Record<string, [string, string]> = { approved: ["Approved", "chip green"], rejected: ["Rejected", "chip red"], revision_requested: ["Changes requested", "chip amber"] };
  const rows = [
    ...(approvals.data ?? []).filter((a) => a.status !== "pending").map((a) => ({
      id: a.id, at: a.createdAt, what: a.type === "hire_agent" ? `Agent hire: ${String(a.payload?.title ?? a.payload?.name ?? "")}` : String(a.payload?.title ?? APPROVAL_TYPE[a.type] ?? a.type),
      from: a.requestedByAgentId ? agents.get(a.requestedByAgentId)?.name ?? "agent" : "—", res: appr[a.status] ?? [a.status, "chip"] as [string, string], href: null as string | null,
    })),
    ...(cards.data ?? []).map((e) => {
      const issue = issueMap.get(e.entityId);
      const link = hrefOf(e.entityId);
      return {
        id: e.id, at: e.createdAt, what: `${CARD_KIND[String(e.details?.interactionKind)] ?? "Card"} · ${link.chat ?? (issue ? `${issue.identifier} ${issue.title}` : "issue deleted")}`,
        from: "—", res: CARD_RESULT[e.action]!, href: link.chat || issue ? link.href : null,
      };
    }),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const mobile = useIsMobile();
  if (mobile) {
    return (
      <section className="card" style={{ padding: "2px 14px" }}>
        {rows.map((r, i) => {
          const body = (
            <>
              <div className="fill">
                <div className="w500">{r.what}</div>
                <div className="small muted">{timeAgo(r.at)}{r.from !== "—" ? ` · from ${r.from}` : ""}</div>
              </div>
              <span className={r.res[1]}>{r.res[0]}</span>
            </>
          );
          return r.href ? <Link key={r.id} to={r.href} className="li" style={i === 0 ? { borderTop: 0 } : undefined}>{body}</Link> : <div key={r.id} className="li" style={i === 0 ? { borderTop: 0 } : undefined}>{body}</div>;
        })}
        {rows.length === 0 && !approvals.isLoading && <div className="empty">No decisions yet.</div>}
      </section>
    );
  }
  return (
    <div className="card scroll" style={{ padding: 0 }}>
      <table className="tbl">
        <thead><tr><th>When</th><th>What</th><th>From</th><th>Decision</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="small muted" style={{ whiteSpace: "nowrap" }}>{timeAgo(r.at)}</td>
              <td>{r.href ? <Link to={r.href}>{r.what}</Link> : r.what}</td>
              <td>{r.from}</td>
              <td><span className={r.res[1]}>{r.res[0]}</span></td>
            </tr>
          ))}
          {rows.length === 0 && !approvals.isLoading && <tr><td colSpan={4} className="empty">No decisions yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function Inbox() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "decide";
  const attention = useAttention();
  // Agent requests (a key, a server action) go separately on top; their Paperclip cards are not duplicated.
  const reqs = useRequests();
  const pendingReqs = reqs.data?.pending ?? [];
  const reqCards = new Set((reqs.data?.recent ?? []).map((r) => r.interaction_id).filter(Boolean));
  const raw = (attention.data?.items ?? []).filter((i) => !reqCards.has(i.subject.id));
  const approvalIssues = new Set(raw.filter((i) => i.sourceKind === "approval").map(itemIssueId).filter(Boolean));
  const items = raw.filter((i) => !(i.sourceKind === "review" && approvalIssues.has(i.subject.id)));
  const questions = items.filter((i) => i.sourceKind === "issue_thread_interaction");
  const decide = items.filter((i) => i.sourceKind !== "issue_thread_interaction");
  const standing = useStanding();
  const mobile = useIsMobile();
  const tabs: [string, string][] = mobile
    ? [["decide", `Decisions · ${decide.length + pendingReqs.length}`], ["questions", `Questions · ${questions.length}`], ["history", "History"], ["standing", `Permissions · ${standing.data?.length ?? 0}`]]
    : [["decide", `Awaiting decision · ${decide.length + pendingReqs.length}`], ["questions", `Agent questions · ${questions.length}`], ["history", "Decision history"], ["standing", `Standing permissions · ${standing.data?.length ?? 0}`]];

  return (
    <Shell title="Waiting for me" subtitle="decisions, questions, permissions">
      <div className="content">
        <div className="tabs">
          {tabs.map(([k, l]) => <button key={k} className={tab === k ? "tab on" : "tab"} onClick={() => setParams({ tab: k }, { replace: true })}>{l}</button>)}
        </div>
        {attention.isLoading && <div className="skeleton" style={{ width: "50%" }} />}
        {attention.isError && <div className="err">Could not load the inbox. <button className="btn sm" onClick={() => attention.refetch()}>Retry</button></div>}
        {tab === "decide" && pendingReqs.map((r) => <RequestCard key={r.id} req={r} />)}
        {tab === "decide" && (decide.length ? decide.map((i) => <ItemCard key={i.id} item={i} />) : !attention.isLoading && !pendingReqs.length && <div className="card empty">Nothing awaits your decision.</div>)}
        {tab === "questions" && (questions.length ? questions.map((i) => <ItemCard key={i.id} item={i} />) : !attention.isLoading && <div className="card empty">No questions from agents.</div>)}
        {tab === "standing" && <StandingList />}
        {tab === "history" && <History />}
      </div>
    </Shell>
  );
}
