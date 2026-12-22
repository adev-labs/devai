import type { Agent } from "./types";

// Agent look and labels.
const COLORS: Record<string, string> = {
  CEO: "#0E7C86", CTO: "#4C3BAE", Engineer: "#2747D9", "QA Engineer": "#B5476B", Designer: "#A2367F",
  "Security Engineer": "#2E6B3F", "Content Manager": "#C2410C", Researcher: "#8A5A12", "Data Analyst": "#475467",
};
const FALLBACK = ["#0E7C86", "#4C3BAE", "#2747D9", "#B5476B", "#A2367F", "#2E6B3F", "#C2410C", "#8A5A12", "#475467"];

export function agentColor(a: Pick<Agent, "name">): string {
  if (COLORS[a.name]) return COLORS[a.name]!;
  let h = 0;
  for (const ch of a.name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK[h % FALLBACK.length]!;
}

export function agentInitials(a: Pick<Agent, "name">): string {
  const words = a.name.split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

const SUBSCRIPTIONS: Record<string, string> = { claude_local: "Claude", codex_local: "ChatGPT" };

/** The subscription an agent runs on (it spends the plan's limits, not money), or null for pay-per-token models. */
export function subscriptionOf(a: Pick<Agent, "adapterType">): string | null {
  return SUBSCRIPTIONS[a.adapterType] ?? null;
}

/** The agent's reasoning level; each engine keeps it under its own key. */
export function agentLevel(a: Pick<Agent, "adapterConfig">): string {
  const cfg = a.adapterConfig ?? {};
  const v = cfg.effort ?? cfg.modelReasoningEffort ?? cfg.variant;
  return typeof v === "string" ? v : "";
}

export function agentStatus(a: Agent): { label: string; cls: string } {
  switch (a.status) {
    case "running": return { label: "Running", cls: "chip blue" };
    case "paused": return { label: "Paused", cls: "chip amber" };
    case "error": return { label: "Error", cls: "chip red" };
    case "pending_approval": return { label: "Awaiting hire", cls: "chip amber" };
    default: return { label: "Idle", cls: "chip" };
  }
}

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

const PROJECT_STATUS: Record<string, [string, string]> = {
  backlog: ["Backlog", "chip"],
  planned: ["Planned", "chip"],
  in_progress: ["In progress", "chip purple"],
  active: ["In progress", "chip purple"],
  completed: ["Done", "chip green"],
  paused: ["Paused", "chip amber"],
  cancelled: ["Cancelled", "chip"],
  archived: ["Archived", "chip"],
};

// Project statuses Paperclip accepts.
export const PROJECT_STATUSES = ["backlog", "planned", "in_progress", "completed", "cancelled"] as const;

export function projectStatus(status: string): { label: string; cls: string } {
  const [label, cls] = PROJECT_STATUS[status] ?? [status, "chip"];
  return { label, cls };
}

/** The org chart order: the top of the hierarchy first, then each manager's reports (leads before others, by name). */
export function byHierarchy<T extends Pick<Agent, "id" | "name" | "reportsTo" | "role">>(agents: T[]): T[] {
  const ids = new Set(agents.map((a) => a.id));
  const lead = (a: T) => (a.role === "ceo" ? 0 : a.role === "cto" ? 1 : 2);
  const kids = (parent: string | null) => agents
    .filter((a) => (parent === null ? !a.reportsTo || !ids.has(a.reportsTo) : a.reportsTo === parent))
    .sort((a, b) => lead(a) - lead(b) || a.name.localeCompare(b.name));
  const out: T[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null) => {
    for (const a of kids(parent)) {
      if (seen.has(a.id)) continue;
      seen.add(a.id); out.push(a); walk(a.id);
    }
  };
  walk(null);
  return out.length === agents.length ? out : [...out, ...agents.filter((a) => !seen.has(a.id))];
}
