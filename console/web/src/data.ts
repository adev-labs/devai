import { useQuery } from "@tanstack/react-query";
import { api, pc } from "./api";
import { byHierarchy } from "./agents";
import type { Agent, Approval, Dashboard, HeartbeatRun, Issue, Project } from "./types";

export function useBootstrap() {
  return useQuery({
    queryKey: ["bootstrap"],
    queryFn: () => api.get<{ companyId: string; eventsConnected: boolean }>("/api/bootstrap"),
    staleTime: Infinity,
  });
}

function useCompany() {
  return useBootstrap().data?.companyId;
}

export function useAgents() {
  const cid = useCompany();
  return useQuery({ queryKey: ["agents", cid], queryFn: async () => byHierarchy(await pc.get<Agent[]>(`/companies/${cid}/agents`)), enabled: !!cid });
}

export function useAgentMap() {
  const { data } = useAgents();
  return new Map((data ?? []).map((a) => [a.id, a]));
}

export function useDashboard() {
  const cid = useCompany();
  return useQuery({ queryKey: ["dashboard", cid], queryFn: () => pc.get<Dashboard>(`/companies/${cid}/dashboard`), enabled: !!cid });
}

export function useBadges() {
  const cid = useCompany();
  return useQuery({
    queryKey: ["badges", cid],
    queryFn: () => pc.get<{ inbox: number; approvals: number; failedRuns: number }>(`/companies/${cid}/sidebar-badges`),
    enabled: !!cid,
  });
}

export function useActiveRuns() {
  const cid = useCompany();
  return useQuery({
    queryKey: ["runs", "active", cid],
    queryFn: async () => {
      const runs = await pc.get<HeartbeatRun[]>(`/companies/${cid}/heartbeat-runs?limit=50`);
      return runs.filter((r) => r.status === "running" || r.status === "queued");
    },
    enabled: !!cid,
  });
}

export function useIssues(params = "") {
  const cid = useCompany();
  return useQuery({ queryKey: ["issues", cid, params], queryFn: () => pc.get<Issue[]>(`/companies/${cid}/issues${params}`), enabled: !!cid });
}

export function useIssue(id: string | undefined) {
  return useQuery({ queryKey: ["issue", id], queryFn: () => pc.get<Issue>(`/issues/${id}`), enabled: !!id });
}

export function useProjects() {
  const cid = useCompany();
  return useQuery({ queryKey: ["projects", cid], queryFn: () => pc.get<Project[]>(`/companies/${cid}/projects`), enabled: !!cid });
}

export function useApprovals() {
  const cid = useCompany();
  return useQuery({ queryKey: ["approvals", cid], queryFn: () => pc.get<Approval[]>(`/companies/${cid}/approvals`), enabled: !!cid });
}

export function useAttention() {
  const cid = useBootstrap().data?.companyId;
  return useQuery({
    queryKey: ["attention", cid],
    queryFn: () => pc.get<{ items: import("./types").AttentionItem[]; totalCount: number }>(`/companies/${cid}/attention?limit=100`),
    enabled: !!cid,
  });
}

export function useCompanyId() {
  return useBootstrap().data?.companyId;
}

export function useCompanyName() {
  const cid = useCompany();
  return useQuery({ queryKey: ["company", cid], queryFn: () => pc.get<{ name: string }>(`/companies/${cid}`), enabled: !!cid, staleTime: 300_000 }).data?.name;
}
