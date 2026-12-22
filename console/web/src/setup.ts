import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// Models and accounts (server: connections.ts): what is connected, which agents can work, and model suggestions.

export interface ProviderInfo { id: string; name: string; env: string; url: string; note?: string; recommended?: boolean; connected: boolean }
export interface AgentReadiness { id: string; name: string; role: string | null; tier: "lead" | "builder" | "support"; adapterType: string; model: string | null; search: "builtin" | "devai"; ready: boolean | null; reason?: string; fix?: "claude" | "chatgpt" | "provider" | "model" }
export interface SetupStatus {
  host: { seen: string | null; alive: boolean };
  catalog: { generatedAt: string | null; models: number; free: boolean };
  claude: { connected: boolean; updatedAt: string | null; agents: string[]; login: null | { status: "starting" | "waiting" | "checking" | "failed"; url?: string | null; expiresAt?: string; message?: string } };
  chatgpt: { connected: boolean; at: string | null; agents: string[]; login: null | { status: "waiting" | "failed"; url?: string | null; code?: string | null; expiresAt?: string; message?: string } };
  github: { connected: boolean; updatedAt: string | null; owner: string | null; agentIds: string[] };
  providers: ProviderInfo[];
  tools: ProviderInfo[];
  search: { claude: boolean; codex: boolean; anthropicKey: boolean };
  otherKeys: string[];
  keysUpdatedAt: string | null;
  agents: AgentReadiness[];
}

export function useSetup(poll = false) {
  return useQuery({ queryKey: ["setup"], queryFn: () => api.get<SetupStatus>("/api/setup"), refetchInterval: poll ? 5_000 : 30_000 });
}

export interface TeamModel { id: string; adapter: string; name: string; provider: string; levels: string[]; input: number | null; output: number | null; subscription: boolean; released: string | null }
export interface TeamModels { generatedAt: string | null; models: TeamModel[]; suggestions: Record<string, { model: string; adapter: string; level: string | null }> }

export function useTeamModels() {
  return useQuery({ queryKey: ["team-models"], queryFn: () => api.get<TeamModels>("/api/team/models"), staleTime: 30_000 });
}

/** After a connection changes: everything that depends on agents, keys or models. */
export function useRefreshSetup() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["setup", "team-models", "agents", "keys", "models", "ops"]) void qc.invalidateQueries({ queryKey: [k] });
  };
}

/** Where an agent searches the web, in words. */
export function searchLabel(a: Pick<AgentReadiness, "adapterType" | "search">): string {
  if (a.search === "builtin") return a.adapterType === "codex_local" ? "ChatGPT's own search" : "Claude's own search";
  return "DevAI search";
}

export function modelPrice(m: Pick<TeamModel, "subscription" | "input" | "output">): string {
  if (m.subscription) return "subscription";
  if (m.output === 0 && (m.input ?? 0) === 0) return "free";
  if (m.input != null && m.output != null) return `$${m.input} / $${m.output} per 1M`;
  return "";
}
