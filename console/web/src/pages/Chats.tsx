import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, pc } from "../api";
import { agentColor, agentInitials } from "../agents";
import { ensureChat, hasUnread, markSeen, memoryCount, realMessages, splitTopics, startNewTopic, useChatComments, useChats, useInvalidateChats, useSeen, useTopicTitles, type Topic } from "../chats";
import { Conversation } from "../components/Conversation";
import { Shell } from "../components/Shell";
import { timeAgo } from "../format";
import { Menu, useIsMobile, useUi } from "../components/ui";
import { cancelDeferred, scheduleDelete, useDeferred } from "../deferred";
import { useActiveRuns, useAgents, useCompanyId } from "../data";
import { useModelLabel } from "../models";
import type { Comment, IssueRun } from "../types";

const newChat = () => window.dispatchEvent(new Event("console:newchat"));

export function Chats() {
  const { agentId, topicKey } = useParams();
  const nav = useNavigate();
  const mobile = useIsMobile();
  const chats = useChats();
  const titles = useTopicTitles();
  const { data: agents = [] } = useAgents();
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const ids = (chats.data ?? []).map((c) => c.id);
  const comments = useChatComments(ids);
  const deferred = useDeferred();
  const seen = useSeen();
  const runs = useActiveRuns();
  const answering = new Set((runs.data ?? []).map((r) => r.contextSnapshot?.issueId).filter(Boolean));
  const [q, setQ] = useState("");

  const all = useMemo(() => {
    const out: Topic[] = [];
    for (const c of chats.data ?? []) out.push(...splitTopics(c, comments.data?.[c.id] ?? [], titles.data ?? {}));
    return out;
  }, [chats.data, comments.data, titles.data]);

  // The list shows only threads with messages. An agent's empty current thread is visible only while open.
  const current = agentId
    ? all.find((t) => t.agentId === agentId && (topicKey ? t.key === decodeURIComponent(topicKey) : t.active))
    : undefined;
  // Items being deleted (a server request that can still be undone for 10 s) are hidden at once.
  const alive = (t: Topic) => !deferred.hidesIssue(t.issueId) && realMessages(t).some((c) => !deferred.hidesComment(c.id));
  const listed = all.filter((t) => alive(t) || (t.key === current?.key && !deferred.hidesIssue(t.issueId) && realMessages(t).length === 0)).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  const open = (current && listed.some((t) => t.key === current.key) ? current : undefined) ?? (!agentId && !mobile ? listed[0] : undefined);
  const shown = q ? listed.filter((t) => t.title.toLowerCase().includes(q.toLowerCase()) || t.comments.some((c) => c.body.toLowerCase().includes(q.toLowerCase()))) : listed;
  const withChat = new Set(listed.map((t) => t.agentId));
  const noChat = agents.filter((a) => !withChat.has(a.id));
  const loading = chats.isLoading || (ids.length > 0 && comments.isLoading);

  const list = (
    <aside className="clist" aria-label="Chats">
      <button className="btn pri" onClick={newChat}>+ New chat</button>
      <input aria-label="Search chats" placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} />
      {loading && <div className="skeleton" />}
      {shown.map((t) => {
        const a = agentMap.get(t.agentId);
        const live = t.active && answering.has(t.issueId);
        const unread = open?.key !== t.key && hasUnread(t, seen.data?.[t.issueId]);
        return (
          <Link key={t.key} to={`/chats/${t.agentId}${t.active ? "" : `/${encodeURIComponent(t.key)}`}`} className={open?.key === t.key ? "citem on" : "citem"}>
            <div className="av" style={{ background: a ? agentColor(a) : "#98A2B3" }}>{a ? agentInitials(a) : "?"}</div>
            <div className="fill">
              <div className="row g6 nowrap"><b>{a?.name ?? "Agent"}</b><span className="sp" /><span className="small muted">{timeAgo(t.lastAt)}</span></div>
              <div className="row g6 nowrap">
                {live
                  ? <span className="small" style={{ color: "var(--accent)", display: "inline-flex", alignItems: "center", gap: 6 }}><span className="dot live" />replying…</span>
                  : <span className="small" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flex: 1, minWidth: 0, fontWeight: unread ? 600 : undefined }}>{t.title}{t.active ? "" : " · past thread"}</span>}
                {unread && !live && <span className="dot" style={{ background: "var(--accent)" }} title="New reply" aria-label="New reply" />}
              </div>
            </div>
          </Link>
        );
      })}
      {!loading && q && shown.length === 0 && <div className="small muted" style={{ padding: 8 }}>Nothing found</div>}
      {!q && !loading && noChat.length > 0 && (
        <>
          <div className="sect" style={{ padding: "12px 6px 2px" }}>Start a chat</div>
          {noChat.map((a) => (
            <Link key={a.id} to={`/chats/${a.id}`} className={agentId === a.id ? "citem on" : "citem"}>
              <div className="av" style={{ background: agentColor(a) }}>{agentInitials(a)}</div>
              <div className="fill"><b>{a.name}</b><div className="small muted">{a.title ?? a.role}</div></div>
            </Link>
          ))}
        </>
      )}
    </aside>
  );

  if (mobile && !agentId) {
    return (
      <Shell title="Chats" actions={<button className="btn sm pri" onClick={newChat}>+ New</button>}>
        <div className="content" style={{ paddingTop: 12 }}>{list}</div>
      </Shell>
    );
  }

  const agent = agentId ? agentMap.get(agentId) : undefined;
  return (
    <Shell title="Chats" subtitle="conversations with agents" conversation={!!agentId}>
      <div className="cpage">
        <div className="csplit">
          {!mobile && list}
          <section className="ccol">
            {open ? <TopicView key={open.key} topic={open} topics={all} /> : agent && !loading ? <StartChat agentId={agent.id} /> : (
              <div className="empty" style={{ margin: "auto" }}>{loading ? "Loading…" : "Pick a chat on the left or start a new one."}</div>
            )}
          </section>
          {open && !mobile && <ChatContext topic={open} />}
        </div>
      </div>
      {mobile && agentId && !open && !agent && !loading && <button className="btn" style={{ margin: 16 }} onClick={() => nav("/chats")}>← To chats</button>}
    </Shell>
  );
}

// An agent without a chat: Paperclip creates the chat on first access, which does not wake the agent,
// so it is opened right away without an extra "Start chat" button.
function StartChat({ agentId }: { agentId: string }) {
  const { data: agents = [] } = useAgents();
  const a = agents.find((x) => x.id === agentId);
  const cid = useCompanyId();
  const refresh = useInvalidateChats();
  const nav = useNavigate();
  const mobile = useIsMobile();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!cid || started.current) return;
    started.current = true;
    ensureChat(cid, agentId).then(refresh, (e: Error) => setError(e.message));
  }, [cid, agentId]); // eslint-disable-line react-hooks/exhaustive-deps -- open the chat once per agent
  return (
    <>
      {mobile && <div className="chead"><button className="btn sm ghost" aria-label="To chats" onClick={() => nav("/chats")}>←</button><span className="ttl">{a?.name ?? "Chat"}</span></div>}
      <div className="empty" style={{ margin: "auto" }}>{error ? `Could not open the chat: ${error}` : `Opening the chat with ${a?.name ?? "the agent"}…`}</div>
    </>
  );
}

function TopicView({ topic, topics }: { topic: Topic; topics: Topic[] }) {
  const { data: agents = [] } = useAgents();
  const agent = agents.find((a) => a.id === topic.agentId);
  const nav = useNavigate();
  const mobile = useIsMobile();
  const { confirm, toast } = useUi();
  const qc = useQueryClient();
  const refresh = useInvalidateChats();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<{ text: string; nonce: number } | null>(null);
  const [freshTopic, setFreshTopic] = useState(false);
  const name = agent?.name ?? "the agent";
  const deferred = useDeferred();
  const otherTopics = topics.filter((t) => t.agentId === topic.agentId && t.key !== topic.key && realMessages(t).length > 0);
  const seen = useSeen();
  useEffect(() => {
    if (!topic.active || seen.isLoading || (seen.data?.[topic.issueId] ?? "") >= topic.lastAt) return;
    void markSeen(topic.issueId, new Date().toISOString()).then(() => qc.invalidateQueries({ queryKey: ["meta", "seen"] }));
  }, [topic.issueId, topic.lastAt, topic.active, seen.isLoading]); // eslint-disable-line react-hooks/exhaustive-deps -- mark a thread seen when it changes, not on every refetch of the seen map

  const rename = async () => {
    if (renaming === null) return;
    const title = renaming.trim();
    if (title && title !== topic.title) await api.put(`/api/meta/topics/${encodeURIComponent(topic.key)}`, { value: title }).catch(() => toast("Could not rename"));
    setRenaming(null);
    void qc.invalidateQueries({ queryKey: ["meta", "topics"] });
  };

  // A running agent reply is stopped before deletion, otherwise it would write into the deleted thread.
  const stopRuns = async () => {
    const runs = await pc.get<IssueRun[]>(`/issues/${topic.issueId}/runs`).catch(() => [] as IssueRun[]);
    for (const r of runs.filter((x) => x.status === "running" || x.status === "queued")) await pc.post(`/heartbeat-runs/${r.runId}/cancel`).catch(() => undefined);
  };

  const newTopic = () => {
    if (!realMessages(topic).length) return toast("This thread is already empty: just write");
    setFreshTopic(true);
  };

  const removeTopic = async () => {
    const ok = await confirm({ title: `Delete the thread "${topic.title}"?`, text: `The thread disappears from Console and ${name} stops taking it into account. Your messages are deleted; Paperclip does not allow deleting ${name}'s replies, so they are hidden. Other threads and issues from the chat stay. Anything ${name} wrote into its notes is in the agent's Memory tab.`, ok: "Delete", danger: true });
    if (!ok) return;
    try {
      const id = await scheduleDelete({ kind: "delete-topic", issueId: topic.issueId, commentIds: realMessages(topic).map((c) => c.id), resetFirst: topic.active }, `thread "${topic.title}"`);
      deferred.refresh();
      toast({ text: "Thread deleted", undo: () => void cancelDeferred(id).then(deferred.refresh) });
      nav("/chats");
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  // The whole chat: Paperclip deletes it entirely and creates a new one on next access.
  const removeChat = async () => {
    const ok = await confirm({ title: `Delete the whole chat with ${name}?`, text: `The chat is deleted from Paperclip completely: all threads (${otherTopics.length + 1}) and messages from both sides. ${name} stays on the team, and a new chat can be started at any time. Issues from the chat are not deleted. Agent notes do not depend on the chat: view and delete them in the Memory tab.`, ok: "Delete chat", danger: true });
    if (!ok) return;
    try {
      const id = await scheduleDelete({ kind: "delete-chat", issueId: topic.issueId }, `chat with ${name}`);
      deferred.refresh();
      toast({ text: "Chat deleted", undo: () => void cancelDeferred(id).then(deferred.refresh) });
      nav("/chats");
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  // Only your last unanswered message can be edited: Paperclip does not allow deleting agent replies,
  // and the middle of a conversation cannot honestly be rewritten, since the agent saw what followed.
  const edit = async (c: Comment) => {
    try {
      await stopRuns();
      await api.post("/api/comments/remove", { issueId: topic.issueId, commentIds: [c.id] });
      if (agent) await pc.post(`/agents/${agent.id}/runtime-state/reset-session`, { taskKey: topic.issueId }).catch(() => {});
      setPrefill({ text: c.body, nonce: Date.now() });
      refresh();
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };

  const continueHere = async () => {
    const last = realMessages(topic).slice(-6).map((c) => `> **${c.authorAgentId ? name : c.authorType === "system" ? "Paperclip" : "Me"}:** ${c.body.replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
    const active = topics.find((t) => t.agentId === topic.agentId && t.active);
    if (active && realMessages(active).length) await startNewTopic(topic.issueId, topic.agentId);
    await pc.post(`/issues/${topic.issueId}/comments`, { body: `Continuing the past thread "${topic.title}". Last messages:\n\n${last}`, clientRequestId: crypto.randomUUID() });
    refresh();
    nav(`/chats/${topic.agentId}`);
  };

  return (
    <>
      <div className="chead">
        {mobile && <button className="btn sm ghost" aria-label="To chats" onClick={() => nav("/chats")}>←</button>}
        {renaming !== null ? (
          <input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void rename(); if (e.key === "Escape") setRenaming(null); }} onBlur={() => void rename()} style={{ maxWidth: 360 }} aria-label="Thread title" />
        ) : <span className="ttl">{freshTopic ? "New thread" : topic.title}</span>}
        {agent && <Link className="chip" to={`/team/${agent.id}`} style={{ textDecoration: "none" }}><span className="av s" style={{ background: agentColor(agent), width: 18, height: 18, flexBasis: 18, fontSize: 8 }}>{agentInitials(agent)}</span>{agent.name}</Link>}
        {!mobile && topic.active && <span className="small muted">{freshTopic ? 0 : memoryCount(topic)} msgs in context</span>}
        <span className="sp" />
        <Menu label="Chat actions" items={[
          { label: "Rename thread", onClick: () => setRenaming(topic.title) },
          { label: "New thread", sub: `${name} starts from a clean slate; this thread stays in the list`, onClick: newTopic, hidden: !topic.active },
          { label: "What the agent remembers", sub: "notes and conversations: view and delete", onClick: () => nav(`/team/${topic.agentId}?tab=memory`) },
          { label: "Delete thread…", sub: "only this conversation", danger: true, onClick: removeTopic },
          { label: "Delete the whole chat…", sub: `all threads with ${name}, completely; the agent stays`, danger: true, onClick: removeChat },
        ]} />
      </div>
      <Conversation
        issueId={topic.issueId}
        chat
        hiddenBefore={freshTopic ? new Date().toISOString() : topic.startAt}
        hiddenAfter={topic.endAt}
        placeholder={`Write to ${name}…`}
        emptyText={`${freshTopic ? "New thread. " : ""}A free conversation with ${name}: questions, discussion, ideas. When you agree on work, ${name} proposes issues as a card, and the work continues in those issues.`}
        onEditComment={edit}
        prefill={prefill}
        beforeSend={freshTopic ? async () => { await startNewTopic(topic.issueId, topic.agentId); } : undefined}
        onSent={() => { if (freshTopic) { setFreshTopic(false); refresh(); } }}
        readOnly={topic.active ? undefined : (
          <div className="cwrap"><div className="note row">This is a past thread: the agent no longer remembers it.<span className="sp" /><button className="btn sm pri" onClick={() => void continueHere()}>Continue in a new thread</button></div></div>
        )}
      />
    </>
  );
}

function ChatContext({ topic }: { topic: Topic }) {
  const { data: agents = [] } = useAgents();
  const modelLabel = useModelLabel();
  const agent = agents.find((a) => a.id === topic.agentId);
  if (!agent) return null;
  return (
    <aside className="cctx">
      <div className="ctxsec"><div className="lbl">{agent.name} now</div><div className="small">{agent.status === "running" ? "working" : agent.status === "paused" ? "paused" : "idle"}</div>
        <Link className="small" to={`/team/${agent.id}`}>Agent page</Link></div>
      <div className="ctxsec"><div className="lbl">Model</div><div className="small">{modelLabel(agent)}</div></div>
      <div className="note small">A free chat is for questions and discussion. When you agree, the agent proposes issues as a card; the work happens in those issues.</div>
    </aside>
  );
}
