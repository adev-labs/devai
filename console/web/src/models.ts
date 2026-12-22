import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { agentLevel } from "./agents";
import type { Agent } from "./types";

// Models come from Paperclip (what the adapter really offers); levels and prices from the catalog the server
// builds from OpenCode and Paperclip themselves (local/model-catalog.py). A new provider shows up by itself.
export interface CatalogModel {
  id: string;
  adapter: string;
  name: string;
  levels: string[];
  key: "variant" | "effort" | "modelReasoningEffort";
  input?: number | null;
  output?: number | null;
  subscription?: boolean;
  known: boolean;
}

export function useModels(adapter: string | undefined) {
  return useQuery({
    queryKey: ["models", adapter],
    queryFn: () => api.get<{ generatedAt: string | null; models: CatalogModel[]; refreshPending: boolean }>(`/api/models?adapter=${adapter}`),
    enabled: !!adapter,
    staleTime: 5 * 60_000,
  });
}

export function priceLabel(m: CatalogModel) {
  if (m.subscription) return "subscription: uses quota, not money";
  if (m.input != null && m.output != null) return `$${m.input} / $${m.output} per 1M tokens`;
  return m.known ? "" : "no price or level data: refresh the model list";
}

// Friendly name of a model id. Costs report a model with or without its provider prefix, so both are tried.
export function useModelName() {
  const claude = useModels("claude_local");
  const oc = useModels("opencode_local");
  const codex = useModels("codex_local");
  const names = new Map<string, string>();
  for (const m of [...(claude.data?.models ?? []), ...(oc.data?.models ?? []), ...(codex.data?.models ?? [])]) {
    names.set(m.id, m.name);
    const short = m.id.split("/").slice(1).join("/");
    if (short && !names.has(short)) names.set(short, m.name);
  }
  return (id: string, provider?: string | null) => names.get(id) ?? (provider ? names.get(`${provider}/${id}`) : undefined) ?? id;
}

// "model · level" label for any agent.
export function useModelLabel() {
  const name = useModelName();
  return (a: Agent) => {
    const model = typeof a.adapterConfig?.model === "string" ? a.adapterConfig.model : "";
    const level = agentLevel(a);
    const n = model ? name(model) : "—";
    return level ? `${n} · ${level}` : n;
  };
}
