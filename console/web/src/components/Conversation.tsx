import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, pc } from "../api";
import { agentColor, agentInitials } from "../agents";
import { isSystem } from "../chats";
import { useAgents } from "../data";
import type { Agent, Approval, Attachment, Comment, Interaction, IssueRun } from "../types";
import { ApprovalCard, InteractionCard } from "./Cards";
import { Composer } from "./Composer";
import { Markdown } from "./Markdown";
import { ResultCard, useTimeline, type TimelineEntry } from "./ResultCard";
import { RunBlock } from "./RunBlock";
import { timeAgo } from "../format";
import { useUi } from "./ui";

export function useThread(issueId: string) {
  const comments = useQuery({ queryKey: ["issue", issueId, "comments"], queryFn: () => pc.get<Comment[]>(`/issues/${issueId}/comments`) });
  const runs = useQuery({ queryKey: ["issue", issueId, "runs"], queryFn: () => pc.get<IssueRun[]>(`/issues/${issueId}/runs`) });
  const interactions = useQuery({ queryKey: ["issue", issueId, "interactions"], queryFn: () => pc.get<Interaction[]>(`/issues/${issueId}/interactions`) });
  const approvals = useQuery({ queryKey: ["issue", issueId, "approvals"], queryFn: () => pc.get<(Approval & { decisionNote?: string | null })[]>(`/issues/${issueId}/approvals`) });
  const attachments = useQuery({ queryKey: ["issue", issueId, "attachments"], queryFn: () => pc.get<Attachment[]>(`/issues/${issueId}/attachments`) });
  return { comments, runs, interactions, approvals, attachments };
}

type Item =
  | { t: "comment"; at: string; c: Comment }
  | { t: "run"; at: string; r: IssueRun }
  | { t: "interaction"; at: string; i: Interaction }
  | { t: "approval"; at: string; a: Approval & { decisionNote?: string | null } }
  | { t: "sys"; at: string; text: string }
  | { t: "result"; at: string; r: TimelineEntry };

const LIVE = new Set(["running", "queued"]);

function attUrl(a: Attachment) {
  return `/api/pc/attachments/${a.id}/content`;
}

function Attachments({ list }: { list: Attachment[] }) {
  if (!list.length) return null;
  return (
    <div className="row" style={{ gap: 6, marginTop: 6 }}>
      {list.map((a) =>
        a.contentType.startsWith("image/") ? (
          <a key={a.id} href={attUrl(a)} target="_blank" rel="noreferrer" title={a.originalFilename ?? ""}>
            <img src={attUrl(a)} alt={a.originalFilename ?? "image"} style={{ maxWidth: 220, maxHeight: 160, borderRadius: 8, border: "1px solid var(--line)" }} />
          </a>
        ) : (
          <a key={a.id} className="att" href={attUrl(a)} target="_blank" rel="noreferrer">{a.originalFilename ?? "file"} · {Math.max(1, Math.round(a.byteSize / 1024))} KB</a>
        ),
      )}
    </div>
  );
}

export function Conversation({ issueId, placeholder, chat, hiddenBefore, hiddenAfter, emptyText, extraTop, onEditComment, readOnly, beforeSend, prefill, onSent, composerHint }: {
  issueId: string;
  placeholder: string;
  chat?: boolean;
  /** Chat thread: show only the messages between these moments. */
  hiddenBefore?: string | null;
  hiddenAfter?: string | null;
  emptyText?: string;
  extraTop?: ReactNode;
  /** Chat: "Edit" your last unanswered message (deletes it and puts the text back into the field). */
  onEditComment?: (c: Comment) => void;
  /** Replaces the input field (an old chat thread). */
  readOnly?: ReactNode;
  beforeSend?: () => Promise<void>;
  prefill?: { text: string; nonce: number } | null;
  onSent?: () => void;
  /** Warning above the input field (for example, that a message reopens the issue). */
  composerHint?: string;
}) {
  const th = useThread(issueId);
  const { data: agentList = [] } = useAgents();
  const agents = useMemo(() => new Map(agentList.map((a) => [a.id, a])), [agentList]);
  const [filter, setFilter] = useState<"all" | "msg">(() => (localStorage.getItem("console.filter") as "all" | "msg") || "all");
  const [reply, setReply] = useState<string | null>(null);
  const { toast } = useUi();
  const qc = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const byComment = useMemo(() => {
    const m = new Map<string, Attachment[]>();
    for (const a of th.attachments.data ?? []) if (a.issueCommentId) m.set(a.issueCommentId, [...(m.get(a.issueCommentId) ?? []), a]);
    return m;
  }, [th.attachments.data]);

  const results = useTimeline(issueId);
  const items = useMemo(() => {
    const list: Item[] = [];
    for (const c of th.comments.data ?? []) if (!c.deletedAt) list.push({ t: "comment", at: c.createdAt, c });
    // Housekeeping runs (memory reset on "/new") call no model and have no log, so they are hidden.
    for (const r of th.runs.data ?? []) if (LIVE.has(r.status) || r.status !== "succeeded" || (r.logBytes ?? 0) > 0) list.push({ t: "run", at: r.startedAt ?? r.createdAt, r });
    for (const i of th.interactions.data ?? []) list.push({ t: "interaction", at: i.createdAt, i });
    for (const a of th.approvals.data ?? []) list.push({ t: "approval", at: a.createdAt, a });
    // Results (artifacts) appear as a card at the moment they were published.
    for (const r of results.data ?? []) list.push({ t: "result", at: r.createdAt, r });
    list.sort((x, y) => x.at.localeCompare(y.at));
    const from = list.filter((x) => (!hiddenBefore || x.at > hiddenBefore) && (!hiddenAfter || x.at < hiddenAfter));
    return from.filter((x) => filter === "all" || x.t !== "run" || LIVE.has(x.r.status));
  }, [th.comments.data, th.runs.data, th.interactions.data, th.approvals.data, results.data, filter, hiddenBefore, hiddenAfter]);

  // Scrolling: stick to the bottom until the user scrolls up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length]);
  useEffect(() => {
    try { localStorage.setItem("console.filter", filter); } catch { /* */ }
  }, [filter]);

  const liveRun = (th.runs.data ?? []).find((r) => LIVE.has(r.status));
  // The view toggle only makes sense when the conversation contains agent work.
  const hasRuns = useMemo(() => (th.runs.data ?? []).some((r) => (!hiddenBefore || (r.startedAt ?? r.createdAt) > hiddenBefore) && (!hiddenAfter || (r.startedAt ?? r.createdAt) < hiddenAfter) && (LIVE.has(r.status) || r.status !== "succeeded" || (r.logBytes ?? 0) > 0)), [th.runs.data, hiddenBefore, hiddenAfter]);
  const liveAgent = liveRun ? agents.get(liveRun.agentId) : undefined;
  const loading = th.comments.isLoading || th.runs.isLoading;
  const myComments = (th.comments.data ?? []).filter((c) => !c.deletedAt);
  // The last message of the visible part: in a chat only it can be edited (if it is yours).
  const lastVisibleId = myComments.filter((c) => c.body.trim() !== "/new" && (!hiddenBefore || c.createdAt > hiddenBefore) && (!hiddenAfter || c.createdAt < hiddenAfter))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.id;

  const deleteComment = async (c: Comment) => {
    if (onEditComment) {
      onEditComment(c);
      return;
    }
    try {
      await api.post("/api/comments/remove", { issueId, commentIds: [c.id] });
      void qc.invalidateQueries({ queryKey: ["issue", issueId] });
      toast("Message deleted");
    } catch (e) {
      toast(`Could not delete: ${(e as Error).message}`);
    }
  };

  const renderItem = (it: Item, idx: number) => {
    if (it.t === "sys") return <div key={`s${idx}`} className="sysl">{it.text}</div>;
    if (it.t === "result") {
      const who = it.r.agentId === "board" ? "from the issue document" : agents.get(it.r.agentId ?? "")?.name;
      return (
        <div key={`r${it.r.artifactId}:${it.r.version}`} className="mrow">
          <ResultCard id={it.r.artifactId} title={it.r.title} kind={it.r.kind} version={it.r.version} latest={it.r.latest} note={it.r.note} thumb={it.r.thumb} who={who} at={it.r.createdAt} accepted={it.r.accepted} />
        </div>
      );
    }
    if (it.t === "run") return <RunBlock key={it.r.runId} run={it.r} agent={agents.get(it.r.agentId)} />;
    if (it.t === "interaction") return <InteractionCard key={it.i.id} it={it.i} agent={it.i.createdByAgentId ? agents.get(it.i.createdByAgentId) : undefined} />;
    if (it.t === "approval") return <ApprovalCard key={it.a.id} ap={it.a} issueId={issueId} agent={it.a.requestedByAgentId ? agents.get(it.a.requestedByAgentId) : undefined} />;
    const c = it.c;
    const atts = byComment.get(c.id) ?? [];
    if (c.body.trim() === "/new") return <div key={c.id} className="sysl">context reset: the agent does not remember the messages above</div>;
    if (isSystem(c)) {
      return (
        <div key={c.id} className="sysnote">
          <div className="small muted"><b>Paperclip</b> · {timeAgo(c.createdAt)}</div>
          <Markdown className="small" text={c.body} />
        </div>
      );
    }
    if (!c.authorAgentId) {
      return (
        <div key={c.id} className="mrow me">
          <div className="mu"><Markdown text={c.body} /></div>
          <Attachments list={atts} />
          <div className="macts">
            <span className="small muted" style={{ padding: "3px 6px" }}>{timeAgo(c.createdAt)}</span>
            <button onClick={() => navigator.clipboard.writeText(c.body).then(() => toast("Copied"))}>Copy</button>
            {!readOnly && (!chat || c.id === lastVisibleId) && <button onClick={() => void deleteComment(c)}>{chat ? "Edit" : "Delete"}</button>}
          </div>
        </div>
      );
    }
    const a: Agent | undefined = agents.get(c.authorAgentId);
    return (
      <div key={c.id} className="mrow">
        <div className="av" style={{ background: a ? agentColor(a) : "#98A2B3" }}>{a ? agentInitials(a) : "?"}</div>
        <div className="fill">
          <div className="mmeta"><b style={{ color: "var(--ink)" }}>{a?.name ?? "Agent"}</b> · {timeAgo(c.createdAt)}</div>
          <div className="bub"><Markdown text={c.body} /></div>
          <Attachments list={atts} />
          <div className="macts">
            <button onClick={() => setReply(c.body.replace(/\s+/g, " ").slice(0, 200))}>Reply</button>
            <button onClick={() => navigator.clipboard.writeText(c.body).then(() => toast("Copied"))}>Copy</button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      {hasRuns && (
        <div className="ctool">
          <div className="seg" role="group" aria-label="What to show">
            <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>Everything, with agent work</button>
            <button className={filter === "msg" ? "on" : ""} onClick={() => setFilter("msg")}>Messages only</button>
          </div>
        </div>
      )}
      <div className="msgs" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}>
        {extraTop}
        {loading && <><div className="skeleton" style={{ width: "60%" }} /><div className="skeleton" style={{ width: "40%" }} /></>}
        {!loading && items.length === 0 && <div className="empty">{emptyText ?? "No messages yet."}</div>}
        {items.map(renderItem)}
      </div>
      {readOnly ?? <Composer
        issueId={issueId}
        beforeSend={beforeSend}
        prefill={prefill}
        onSent={onSent}
        placeholder={placeholder}
        chat={chat}
        reply={reply}
        onClearReply={() => setReply(null)}
        draftKey={`console.draft.${issueId}`}
        liveText={liveRun ? `${liveAgent?.name ?? "The agent"} is working now and will see the message at its next step` : undefined}
        hint={liveRun ? undefined : composerHint}
      />}
    </>
  );
}
