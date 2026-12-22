import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, pc } from "./api";
import { useCompanyId } from "./data";
import type { Comment, Issue } from "./types";

// In Paperclip each agent has one chat with the board; Console splits it into threads at "/new" markers.
// A new thread is a marker plus a reset of the agent's conversation for that chat, so the agent starts fresh.
// Thread titles are stored in Console. Agent notes do not depend on threads or chats (the agent's Memory tab).

export interface ChatIssue extends Issue {
  conversationBoundaryCommentId: string | null;
  updatedAt: string;
}

export interface Topic {
  key: string; // `${issueId}:${startCommentId | "root"}`
  issueId: string;
  agentId: string;
  startId: string | null;
  startAt: string | null; // messages strictly after
  endAt: string | null; // and strictly before
  comments: Comment[];
  title: string;
  lastAt: string;
  active: boolean;
}

export const isReset = (c: Comment) => !c.authorAgentId && c.body.trim() === "/new";
/** Notes Paperclip itself adds to a thread (retries, blocking): neither the board's nor an agent's message. */
export const isSystem = (c: Pick<Comment, "authorType">) => c.authorType === "system";
export const isMine = (c: Comment) => !c.authorAgentId && !isSystem(c);

export function splitTopics(issue: ChatIssue, comments: Comment[], titles: Record<string, string>): Topic[] {
  const live = comments.filter((c) => !c.deletedAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const topics: Topic[] = [];
  let cur: Topic = mk(issue, null, null);
  for (const c of live) {
    if (isReset(c)) {
      cur.endAt = c.createdAt;
      topics.push(cur);
      cur = mk(issue, c.id, c.createdAt);
      continue;
    }
    cur.comments.push(c);
    if (!isReset(c)) cur.lastAt = c.createdAt;
  }
  topics.push(cur);
  topics.forEach((t, i) => {
    t.active = i === topics.length - 1;
    const firstUser = t.comments.find((c) => isMine(c) && !isReset(c));
    t.title = titles[t.key] || (firstUser ? clip(firstUser.body) : t.active ? "New thread" : "Thread");
  });
  return topics;
}

function mk(issue: ChatIssue, startId: string | null, startAt: string | null): Topic {
  return {
    key: `${issue.id}:${startId ?? "root"}`, issueId: issue.id, agentId: issue.conversationAgentId ?? issue.assigneeAgentId ?? "",
    startId, startAt, endAt: null, comments: [], title: "", lastAt: startAt ?? issue.createdAt, active: false,
  };
}

function clip(s: string) {
  const t = s.replace(/^>.*$/gm, "").replace(/\[@[^\]]*]\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  return t.length > 48 ? `${t.slice(0, 48)}…` : t || "Thread";
}

export function useChats() {
  const cid = useCompanyId();
  return useQuery({ queryKey: ["chats", cid], queryFn: () => pc.get<ChatIssue[]>(`/companies/${cid}/chats`), enabled: !!cid });
}

export function useTopicTitles() {
  return useQuery({ queryKey: ["meta", "topics"], queryFn: () => api.get<Record<string, string>>("/api/meta/topics") });
}

// When each chat was last opened: issueId → ISO time.
export function useSeen() {
  return useQuery({ queryKey: ["meta", "seen"], queryFn: () => api.get<Record<string, string>>("/api/meta/seen") });
}

export async function markSeen(issueId: string, at: string) {
  await api.put(`/api/meta/seen/${issueId}`, { value: at });
}

// A new agent reply: its last message is later than both your last message and the last view.
export function hasUnread(t: Topic, seenAt: string | undefined) {
  if (!t.active) return false;
  let agentAt = "";
  let mineAt = "";
  for (const c of t.comments) {
    if (isReset(c) || isSystem(c)) continue;
    if (c.authorAgentId) agentAt = c.createdAt;
    else mineAt = c.createdAt;
  }
  return !!agentAt && agentAt > mineAt && agentAt > (seenAt ?? "");
}

// Thread messages without the "/new" markers, for counters and the "empty thread" check.
export const realMessages = (t: Topic) => t.comments.filter((c) => !isReset(c));

// How many messages the agent currently holds in context: everything after the last "/new".
export function memoryCount(t: Topic) {
  let n = 0;
  for (const c of t.comments) n = isReset(c) ? 0 : n + 1;
  return n;
}

export function useChatComments(issueIds: string[]) {
  return useQuery({
    queryKey: ["chats", "comments", ...issueIds],
    queryFn: async () => Object.fromEntries(await Promise.all(issueIds.map(async (id) => [id, await pc.get<Comment[]>(`/issues/${id}/comments`)] as const))),
    enabled: issueIds.length > 0,
  });
}

// Open (or create) the chat with an agent; Paperclip creates it on first access.
export async function ensureChat(cid: string, agentId: string): Promise<ChatIssue> {
  return pc.post<ChatIssue>(`/companies/${cid}/chats/${agentId}`);
}

export async function startNewTopic(issueId: string, agentId?: string) {
  await pc.post(`/issues/${issueId}/comments`, { body: "/new", clientRequestId: crypto.randomUUID() });
  if (agentId) await pc.post(`/agents/${agentId}/runtime-state/reset-session`, { taskKey: issueId }).catch(() => undefined);
}

export function useInvalidateChats() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["chats"] });
    void qc.invalidateQueries({ queryKey: ["issue"] });
    void qc.invalidateQueries({ queryKey: ["meta", "topics"] });
  };
}
