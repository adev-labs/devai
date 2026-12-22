// Paperclip issue statuses → Console labels and colors.
export const STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

const META: Record<string, [string, string, string]> = {
  backlog: ["Backlog", "#98A2B3", "chip"],
  todo: ["To do", "#2747D9", "chip blue"],
  in_progress: ["In progress", "#6941C6", "chip purple"],
  in_review: ["In review", "#B54708", "chip amber"],
  blocked: ["Blocked", "#B42318", "chip red"],
  done: ["Done", "#16794A", "chip green"],
  cancelled: ["Cancelled", "#98A2B3", "chip"],
};

export const statusLabel = (s: string) => META[s]?.[0] ?? s;
export const statusColor = (s: string) => META[s]?.[1] ?? "#98A2B3";
export const statusChip = (s: string) => META[s]?.[2] ?? "chip";
export const isUrgent = (priority: string | null) => priority === "critical";
