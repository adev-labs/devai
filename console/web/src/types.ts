// Only the Paperclip fields Console uses.

export type AgentStatus = "idle" | "running" | "paused" | "error" | "pending_approval" | "terminated" | string;

export interface Agent {
  id: string;
  name: string;
  role: string;
  title: string | null;
  status: AgentStatus;
  adapterType: string;
  adapterConfig: { model?: string; variant?: string; effort?: string; [k: string]: unknown } | null;
  budgetMonthlyCents: number;
  spentMonthlyCents: number;
  pauseReason: string | null;
  errorReason?: string | null;
  lastHeartbeatAt?: string | null;
  runtimeConfig?: { heartbeat?: { enabled?: boolean; intervalSec?: number } } | null;
  urlKey: string;
  reportsTo: string | null;
}

export interface Dashboard {
  agents: { active: number; running: number; paused: number; error: number };
  tasks: { open: number; inProgress: number; blocked: number; done: number };
  costs: { monthSpendCents: number; monthBudgetCents: number; monthUtilizationPercent: number };
  pendingApprovals: number;
  budgets?: { activeIncidents: number; pendingApprovals: number; pausedAgents: number; pausedProjects: number };
}

export interface HeartbeatRun {
  id: string;
  agentId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "timed_out" | string;
  invocationSource: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt?: string;
  error: string | null;
  contextSnapshot?: { issueId?: string; [k: string]: unknown } | null;
}

export interface Issue {
  id: string;
  identifier: string;
  title: string;
  status: string;
  projectId: string | null;
  parentId: string | null;
  assigneeAgentId: string | null;
  conversationAgentId: string | null;
  priority: string | null;
  updatedAt: string;
  createdAt: string;
  originKind?: string | null;
  /** The agent's current run for this issue (Paperclip includes it in lists). */
  activeRun?: { id?: string; status?: string } | null;
}

export interface Project {
  id: string;
  name: string;
  description: string | null;
  status: string;
  archivedAt: string | null;
  taskCount?: number;
}

export interface Approval {
  id: string;
  type: string;
  status: string;
  requestedByAgentId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface LiveEvent {
  type: string;
  payload?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface Comment {
  id: string;
  issueId: string;
  authorAgentId: string | null;
  authorUserId: string | null;
  authorType: string;
  body: string;
  createdAt: string;
  deletedAt: string | null;
  createdByRunId: string | null;
}

export interface IssueRun {
  runId: string;
  status: string;
  agentId: string;
  adapterType: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  error: string | null;
  errorCode: string | null;
  usageJson: { costUsd?: number; billingType?: string } | null;
  logBytes: number | null;
}

export interface Interaction {
  id: string;
  issueId: string;
  kind: "suggest_tasks" | "ask_user_questions" | "request_confirmation" | "request_checkbox_confirmation" | "request_item_verdicts" | "connection_intent" | string;
  status: "pending" | "accepted" | "rejected" | "answered" | "expired" | "cancelled" | string;
  title: string | null;
  summary: string | null;
  createdByAgentId: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface Attachment {
  id: string;
  issueId: string;
  issueCommentId: string | null;
  contentType: string;
  byteSize: number;
  originalFilename: string | null;
  createdAt: string;
  contentPath: string;
}

export interface AttentionSubject { kind: string; id: string; title: string | null; identifier: string | null; status: string | null; metadata?: Record<string, unknown> | null }
export interface AttentionItem {
  id: string;
  sourceKind: string;
  subject: AttentionSubject;
  whyNow: string;
  severity: string;
  activityAt: string;
  relatedIssue: AttentionSubject | null;
  project: { id: string; name: string } | null;
  originAgentName: string | null;
  decisionVerbs: { id: string; label: string }[];
}

export interface IssueRef { id: string; identifier: string; title: string; status: string }

export interface IssueFull extends Issue {
  description: string | null;
  executionRunId: string | null;
  checkoutRunId: string | null;
  createdByAgentId: string | null;
  createdByUserId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  /** Issues this one waits for, and issues waiting for it. */
  blockedBy?: IssueRef[];
  blocks?: IssueRef[];
  workProducts?: { id: string; type: string; provider?: string | null; title?: string | null; url?: string | null; externalId?: string | null }[];
}
