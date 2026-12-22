import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "./api";

// Deferred deletions run on the Console server (they survive a page reload and a closed tab).
export type DeferredAction =
  | { kind: "delete-issue"; issueId: string }
  | { kind: "delete-project"; projectId: string }
  | { kind: "delete-chat"; issueId: string }
  | { kind: "delete-topic"; issueId: string; commentIds: string[]; resetFirst: boolean };

interface Pending { id: string; action: DeferredAction; runAt: number; label: string }
interface Failed extends Pending { error: string }

export async function scheduleDelete(action: DeferredAction, label: string): Promise<string> {
  const r = await api.post<{ id: string }>("/api/deferred", { action, label });
  return r.id;
}
export async function cancelDeferred(id: string) {
  await api.del(`/api/deferred/${id}`);
}

// Pending requests: what to hide in the UI right now. While any exist, the list refreshes every 2 s,
// and when one completes, the data on screen is refreshed.
export function useDeferred() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["deferred"],
    queryFn: () => api.get<{ pending: Pending[]; failed: Failed[] }>("/api/deferred"),
    refetchInterval: (query) => ((query.state.data?.pending.length ?? 0) > 0 ? 2000 : false),
  });
  const prev = useRef<Set<string>>(new Set());
  useEffect(() => {
    const now = new Set((q.data?.pending ?? []).map((p) => p.id));
    const done = [...prev.current].some((id) => !now.has(id));
    prev.current = now;
    if (done) void qc.invalidateQueries({ predicate: (x) => x.queryKey[0] !== "deferred" });
  }, [q.data, qc]);
  const pending = q.data?.pending ?? [];
  return {
    pending,
    failed: q.data?.failed ?? [],
    hidesIssue: (id: string) => pending.some((p) => (p.action.kind === "delete-issue" || p.action.kind === "delete-chat") && p.action.issueId === id),
    hidesProject: (id: string) => pending.some((p) => p.action.kind === "delete-project" && p.action.projectId === id),
    hidesComment: (id: string) => pending.some((p) => p.action.kind === "delete-topic" && p.action.commentIds.includes(id)),
    refresh: () => void qc.invalidateQueries({ queryKey: ["deferred"] }),
  };
}
