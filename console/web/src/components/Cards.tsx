import { useQueryClient } from "@tanstack/react-query";
import { RequestCard, useRequests } from "./RequestCard";
import { useState } from "react";
import { Link } from "react-router-dom";
import { pc } from "../api";
import type { Agent, Approval, Interaction } from "../types";
import { Markdown } from "./Markdown";
import { StandingModal } from "./Standing";
import { timeAgo } from "../format";
import { useUi } from "./ui";

type Rec = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const arr = (v: unknown) => (Array.isArray(v) ? (v as Rec[]) : []);

const KIND_LABEL: Record<string, string> = {
  ask_user_questions: "Question for you",
  request_confirmation: "Confirmation needed",
  request_checkbox_confirmation: "Confirmation needed",
  suggest_tasks: "Suggested issues",
  request_item_verdicts: "Review needed",
  connection_intent: "Service connection",
};
const STATUS_LABEL: Record<string, [string, string]> = {
  accepted: ["Accepted", "chip green"], answered: ["Answered", "chip green"], rejected: ["Rejected", "chip red"],
  expired: ["Expired", "chip"], cancelled: ["Cancelled", "chip"], failed: ["Failed", "chip red"],
};

function useRefresh(issueId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["issue", issueId] });
    void qc.invalidateQueries({ queryKey: ["attention"] });
    void qc.invalidateQueries({ queryKey: ["badges"] });
  };
}

/** where = "inbox": a card in the inbox has no input field next to it; a free-text answer goes through the link. */
// Cards that Console creates for an agent request (a key, a server action) have their own look.
export function InteractionCard(props: { it: Interaction; agent?: Agent; where?: "thread" | "inbox"; discussHref?: string }) {
  const reqs = useRequests();
  const req = reqs.data?.recent.find((r) => r.interaction_id === props.it.id) ?? reqs.data?.pending.find((r) => r.interaction_id === props.it.id);
  if (req) return <RequestCard req={req} showTask={props.where === "inbox"} />;
  return <PaperclipInteractionCard {...props} />;
}

function PaperclipInteractionCard({ it, agent, where = "thread", discussHref }: { it: Interaction; agent?: Agent; where?: "thread" | "inbox"; discussHref?: string }) {
  const pending = it.status === "pending";
  const p = it.payload ?? {};
  const { toast } = useUi();
  const refresh = useRefresh(it.issueId);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<string[] | null>(null);
  // Suggested issues: all selected by default; unneeded ones can be unchecked.
  const [picked, setPicked] = useState<string[] | null>(null);
  const freeText = where === "inbox"
    ? <span className="small muted">{discussHref ? <>or <Link to={discussHref}>answer in your own words</Link></> : null}</span>
    : null;
  const base = `/issues/${it.issueId}/interactions/${it.id}`;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done);
      refresh();
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const questions = arr(p.questions);
  const tasks = arr(p.tasks);
  const options = arr(p.options);
  const [stLabel, stCls] = STATUS_LABEL[it.status] ?? [it.status, "chip"];

  const toggle = (qid: string, oid: string, multi: boolean) =>
    setAnswers((a) => {
      const cur = a[qid] ?? [];
      return { ...a, [qid]: multi ? (cur.includes(oid) ? cur.filter((x) => x !== oid) : [...cur, oid]) : [oid] };
    });

  return (
    <div className={pending ? "icard hl" : "icard"} id={`interaction-${it.id}`}>
      <div className="row">
        <span className="chip blue">{KIND_LABEL[it.kind] ?? it.kind}</span>
        <span className="small muted">{agent?.name ?? "Agent"} · {timeAgo(it.createdAt)}</span>
        {!pending && <span className={stCls}>{stLabel}</span>}
      </div>
      {(it.title || s(p.prompt) || s(p.title)) && <b>{it.title || s(p.prompt) || s(p.title)}</b>}
      {it.summary && <div className="small">{it.summary}</div>}
      {s(p.detailsMarkdown) && <Markdown className="small" text={s(p.detailsMarkdown)} />}

      {it.kind === "ask_user_questions" && questions.map((q) => {
        const qid = s(q.id);
        const multi = q.selectionMode === "multi";
        return (
          <div key={qid} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="w500">{s(q.prompt)}</div>
            {s(q.helpText) && <div className="small muted">{s(q.helpText)}</div>}
            <div className="row g6">
              {arr(q.options).map((o) => (
                <button key={s(o.id)} disabled={!pending} className={(answers[qid] ?? []).includes(s(o.id)) ? "pill on" : "pill"} onClick={() => toggle(qid, s(o.id), multi)} title={s(o.description)}>
                  {s(o.label)}
                </button>
              ))}
            </div>
            {pending && (q.allowOther || arr(q.options).some((o) => o.freeText && (answers[qid] ?? []).includes(s(o.id)))) && (
              <input placeholder="Your own answer" value={other[qid] ?? ""} onChange={(e) => setOther({ ...other, [qid]: e.target.value })} />
            )}
          </div>
        );
      })}
      {it.kind === "ask_user_questions" && pending && (
        <div className="row">
          <button className="btn sm pri" disabled={busy || questions.some((q) => q.required !== false && !(answers[s(q.id)]?.length || other[s(q.id)]))}
            onClick={() => act(() => pc.post(`${base}/respond`, { answers: questions.map((q) => ({ questionId: s(q.id), optionIds: answers[s(q.id)] ?? [], otherText: other[s(q.id)] || null })) }), "Answer sent; the agent continues")}>
            {s(p.submitLabel) || "Answer"}
          </button>
          {freeText ?? <span className="small muted">or write your answer in your own words below</span>}
        </div>
      )}

      {it.kind === "suggest_tasks" && (
        <div className="small" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {tasks.map((t) => {
            const key = s(t.clientKey);
            const sel = (picked ?? tasks.map((x) => s(x.clientKey))).includes(key);
            const body = <><b>{s(t.title)}</b>{s(t.description) && <span className="muted"> — {s(t.description).slice(0, 140)}</span>}</>;
            return pending && tasks.length > 1
              ? <label key={key} className="row small" style={{ fontWeight: 400, margin: 0, alignItems: "flex-start", flexWrap: "nowrap" }}><input type="checkbox" style={{ width: "auto", marginTop: 3 }} checked={sel} onChange={() => { const cur = picked ?? tasks.map((x) => s(x.clientKey)); setPicked(sel ? cur.filter((x) => x !== key) : [...cur, key]); }} /><span>{body}</span></label>
              : <div key={key}>• {body}</div>;
          })}
          {!pending && arr(it.result?.createdTasks).map((t) => (
            <Link key={s(t.issueId)} to={`/tasks/${s(t.issueId)}`}>{s(t.identifier)} {s(t.title)}</Link>
          ))}
        </div>
      )}

      {it.kind === "request_checkbox_confirmation" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {options.map((o) => {
            const id = s(o.id);
            const sel = checked ?? options.filter((x) => x.defaultSelected !== false).map((x) => s(x.id));
            return (
              <label key={id} className="row small" style={{ fontWeight: 400, margin: 0 }}>
                <input type="checkbox" style={{ width: "auto" }} disabled={!pending} checked={sel.includes(id)} onChange={() => setChecked(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id])} />
                {s(o.label)}
              </label>
            );
          })}
        </div>
      )}

      {pending && ["request_confirmation", "request_checkbox_confirmation", "suggest_tasks"].includes(it.kind) && (
        rejecting ? (
          <div>
            <label htmlFor={`rj-${it.id}`}>{s(p.rejectReasonLabel) || "Why you reject it / what to change"}</label>
            <textarea id={`rj-${it.id}`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The agent gets this and proposes another option" />
            <div className="row mt8">
              <button className="btn sm" onClick={() => setRejecting(false)}>Cancel</button>
              <button className="btn sm dangerfill" disabled={busy || (p.rejectRequiresReason === true && !reason.trim())}
                onClick={() => act(() => pc.post(`${base}/reject`, { reason: reason.trim() || undefined }), "Rejection sent; the agent will propose another option")}>
                Reject and send
              </button>
            </div>
          </div>
        ) : (
          <div className="row">
            <button className="btn sm ok" disabled={busy || (it.kind === "suggest_tasks" && picked !== null && picked.length === 0)} onClick={() => act(() => pc.post(`${base}/accept`, it.kind === "suggest_tasks"
              ? { selectedClientKeys: picked ?? tasks.map((t) => s(t.clientKey)) }
              : it.kind === "request_checkbox_confirmation" ? { selectedOptionIds: checked ?? options.filter((x) => x.defaultSelected !== false).map((x) => s(x.id)) } : {}),
              it.kind === "suggest_tasks" ? "Issues created" : "Confirmed")}>
              {it.kind === "suggest_tasks" ? (picked && picked.length !== tasks.length ? `Create ${picked.length} of ${tasks.length}` : "Yes, create") : s(p.acceptLabel) || "Accept"}
            </button>
            <button className="btn sm" onClick={() => setRejecting(true)}>{s(p.rejectLabel) || "Reject…"}</button>
            {freeText ?? <span className="small muted">a question or changes: just write below</span>}
          </div>
        )
      )}
      {pending && ["request_item_verdicts", "connection_intent"].includes(it.kind) && (
        <div className="small muted">This kind of request is handled in the stock Paperclip panel for now (link: Settings → System).</div>
      )}
      {!pending && s(it.result?.reason) && <div className="small muted">Reason: {s(it.result?.reason)}</div>}
    </div>
  );
}

const APPROVAL_TYPE: Record<string, string> = {
  request_board_approval: "Approval needed", hire_agent: "Agent hire", budget_override: "Budget",
};

export function ApprovalCard({ ap, issueId, agent }: { ap: Approval & { decisionNote?: string | null }; issueId: string; agent?: Agent }) {
  const pending = ap.status === "pending";
  const p = ap.payload ?? {};
  const { toast } = useUi();
  const refresh = useRefresh(issueId);
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [standing, setStanding] = useState(false);
  const act = async (verb: "approve" | "reject", body: Rec, done: string) => {
    setBusy(true);
    try {
      await pc.post(`/approvals/${ap.id}/${verb}`, body);
      toast(done);
      refresh();
      void qc.invalidateQueries({ queryKey: ["approvals"] });
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const result: Record<string, [string, string]> = { approved: ["Approved", "chip green"], rejected: ["Rejected", "chip red"], revision_requested: ["Changes requested", "chip amber"] };
  const [rl, rc] = result[ap.status] ?? [ap.status, "chip"];
  return (
    <div className={pending ? "icard hl" : "icard"} id={`approval-${ap.id}`}>
      <div className="row">
        <span className="chip purple">{APPROVAL_TYPE[ap.type] ?? ap.type}</span>
        <span className="small muted">{agent?.name ?? "Agent"} · {timeAgo(ap.createdAt)}</span>
        {!pending && <span className={rc}>{rl}</span>}
      </div>
      <b>{s(p.title) || "Approval request"}</b>
      {s(p.summary) && <Markdown className="small" text={s(p.summary)} />}
      {!pending && ap.decisionNote && <div className="small muted">Comment: {ap.decisionNote}</div>}
      {pending && (rejecting ? (
        <div>
          <label htmlFor={`ap-${ap.id}`}>Why you reject it / what to change</label>
          <textarea id={`ap-${ap.id}`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="The agent gets this and proposes another option" />
          <div className="row mt8">
            <button className="btn sm" onClick={() => setRejecting(false)}>Cancel</button>
            <button className="btn sm dangerfill" disabled={busy || !note.trim()} onClick={() => act("reject", { decisionNote: note.trim() }, "Rejection with comment sent")}>Reject and send</button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button className="btn sm ok" disabled={busy} onClick={() => act("approve", {}, "Approved; the agent continues")}>Approve</button>
          <button className="btn sm" onClick={() => setRejecting(true)}>Reject…</button>
          {ap.type === "request_board_approval" && <button className="btn sm ghost" onClick={() => setStanding(true)}>Approve and allow similar in advance…</button>}
        </div>
      ))}
      {standing && <StandingModal suggestion={s(p.title)} onClose={() => setStanding(false)} onApprove={async () => { await pc.post(`/approvals/${ap.id}/approve`, { decisionNote: "Approved; similar actions allowed in advance (see PERMISSIONS.md)" }); refresh(); void qc.invalidateQueries({ queryKey: ["approvals"] }); }} />}
    </div>
  );
}
