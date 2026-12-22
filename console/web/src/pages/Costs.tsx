import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { pc } from "../api";
import { agentColor, agentInitials, money, subscriptionOf } from "../agents";
import { Shell } from "../components/Shell";
import { useIsMobile, useUi } from "../components/ui";
import { useAgents, useCompanyId } from "../data";
import { useModelName } from "../models";


interface CostRow { agentId: string; agentName: string; costCents: number; apiRunCount: number; subscriptionRunCount: number; inputTokens: number; outputTokens: number }
interface ProjectCost { projectId: string | null; projectName?: string | null; costCents: number }
interface ModelCost { provider: string; model: string; costCents: number; inputTokens: number; outputTokens: number; subscriptionRunCount: number }
interface WindowSpend { provider: string; window: string; costCents: number; inputTokens: number; cachedInputTokens: number; outputTokens: number }

// 1 234 567 tokens → "1.2M".
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 })}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

export function Costs() {
  const modelName = useModelName();
  const cid = useCompanyId();
  const [period, setPeriod] = useState<"month" | "week" | "day">("month");
  const from = useMemo(() => {
    const d = new Date();
    if (period === "month") return new Date(d.getFullYear(), d.getMonth(), 1).toISOString();
    if (period === "week") return new Date(d.getTime() - 7 * 86_400_000).toISOString();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  }, [period]);
  const q = `?from=${encodeURIComponent(from)}`;
  const summary = useQuery({ queryKey: ["costs", "summary", cid, from], queryFn: () => pc.get<{ spendCents: number; budgetCents: number }>(`/companies/${cid}/costs/summary${q}`), enabled: !!cid });
  const byAgent = useQuery({ queryKey: ["costs", "agents", cid, from], queryFn: () => pc.get<CostRow[]>(`/companies/${cid}/costs/by-agent${q}`), enabled: !!cid });
  const byProject = useQuery({ queryKey: ["costs", "projects", cid, from], queryFn: () => pc.get<ProjectCost[]>(`/companies/${cid}/costs/by-project${q}`), enabled: !!cid });
  const byModel = useQuery({ queryKey: ["costs", "models", cid, from], queryFn: () => pc.get<ModelCost[]>(`/companies/${cid}/costs/by-provider${q}`), enabled: !!cid });
  // Paperclip cannot read the remaining subscription limit (the /usage command does not work in the container),
  // so Claude token use over rolling windows is shown instead; Anthropic counts the limit the same way.
  const windows = useQuery({ queryKey: ["costs", "windows", cid], queryFn: () => pc.get<WindowSpend[]>(`/companies/${cid}/costs/window-spend`), enabled: !!cid });
  const claudeWin = (w: string) => windows.data?.find((x) => x.provider === "anthropic" && x.window === w);
  const { data: agents = [] } = useAgents();
  const mobile = useIsMobile();
  const subAgents = agents.filter((a) => subscriptionOf(a)).map((a) => a.name);
  const subRuns = (byAgent.data ?? []).filter((r) => agents.find((a) => a.id === r.agentId && subscriptionOf(a))).reduce((s, r) => s + r.subscriptionRunCount + r.apiRunCount, 0);
  const [budgetEdit, setBudgetEdit] = useState<string | null>(null);
  const { toast } = useUi();
  const qc = useQueryClient();
  const saveBudget = async () => {
    const cents = Math.round(Number(String(budgetEdit).replace(",", ".")) * 100);
    if (!Number.isFinite(cents) || cents < 0) return toast("Enter an amount in dollars");
    await pc.patch(`/companies/${cid}/budgets`, { budgetMonthlyCents: cents }).then(() => { toast("Company limit saved"); setBudgetEdit(null); void qc.invalidateQueries({ queryKey: ["costs"] }); void qc.invalidateQueries({ queryKey: ["dashboard"] }); })
      .catch((e) => toast(`Failed: ${(e as Error).message}`));
  };

  return (
    <Shell title="Costs and quotas" subtitle={period === "month" ? "this month" : period === "week" ? "7 days" : "today"}>
      <div className="content">
        <div className="row">
          <div className="seg" role="group" aria-label="Period">
            {(["month", "week", "day"] as const).map((p) => <button key={p} className={period === p ? "on" : ""} onClick={() => setPeriod(p)}>{p === "month" ? "Month" : p === "week" ? "Week" : "Day"}</button>)}
          </div>
        </div>
        <div className="grid4">
          <div className="card kpi"><div className="small muted">Money (API)</div><div className="v">{summary.data ? money(summary.data.spendCents) : "…"}</div>
            {budgetEdit === null ? <div className="small muted keep">limit {summary.data ? money(summary.data.budgetCents) : "…"} per month · <button className="linkbtn" onClick={() => setBudgetEdit(String((summary.data?.budgetCents ?? 0) / 100))}>change</button></div> : (
              <div className="row" style={{ marginTop: 6 }}><input style={{ width: 90 }} value={budgetEdit} onChange={(e) => setBudgetEdit(e.target.value)} inputMode="decimal" aria-label="Limit in dollars" /><button className="btn sm pri" onClick={() => void saveBudget()}>OK</button></div>
            )}
          </div>
          <div className="card kpi"><div className="small muted">Runs on subscriptions</div><div className="v">{byAgent.data ? subRuns : "…"}</div><div className="small muted">{subAgents.join(", ") || "—"} · plan limits, not money</div></div>
          <div className="card kpi"><div className="small muted">Claude: tokens in 5 h</div>
            <div className="v">{windows.data ? tokens((claudeWin("5h")?.inputTokens ?? 0) + (claudeWin("5h")?.outputTokens ?? 0)) : "…"}</div>
            <div className="small muted keep">7 days {windows.data ? tokens((claudeWin("7d")?.inputTokens ?? 0) + (claudeWin("7d")?.outputTokens ?? 0)) : "…"} · without cache. Paperclip cannot see the exact remaining limit.</div></div>
        </div>
        <section className="card">
          <h2 className="h2">By agent</h2>
          {byAgent.isLoading && <div className="skeleton" />}
          {(byAgent.data ?? []).sort((a, b) => b.costCents - a.costCents).map((r) => {
            const a = agents.find((x) => x.id === r.agentId);
            const sub = a ? subscriptionOf(a) : null;
            const amount = sub ? `${r.subscriptionRunCount + r.apiRunCount} runs · subscription` : `${money(r.costCents)}${a?.budgetMonthlyCents ? ` / ${money(a.budgetMonthlyCents)}` : ""}`;
            const bar = sub ? null : <div className="bar" style={{ flex: 1, minWidth: 60 }} title="share of the agent's monthly budget"><span style={{ width: `${a?.budgetMonthlyCents ? Math.min(100, (r.costCents / a.budgetMonthlyCents) * 100) : 0}%` }} /></div>;
            return mobile ? (
              <Link key={r.agentId} to={a ? `/team/${a.id}` : "/team"} className="li" style={{ flexDirection: "column", alignItems: "stretch", gap: 6, flexWrap: "nowrap" }}>
                <div className="row nowrap">
                  {a && <div className="av s" style={{ background: agentColor(a) }}>{agentInitials(a)}</div>}
                  <span className="sp">{r.agentName}</span><span className="small muted">{amount}</span>
                </div>
                {!sub && <div className="bar" title="share of the agent's monthly budget"><span style={{ width: `${a?.budgetMonthlyCents ? Math.min(100, (r.costCents / a.budgetMonthlyCents) * 100) : 0}%` }} /></div>}
              </Link>
            ) : (
              <Link key={r.agentId} to={a ? `/team/${a.id}` : "/team"} className="row" style={{ padding: "6px 0", flexWrap: "nowrap", color: "inherit", textDecoration: "none" }}>
                {a && <div className="av s" style={{ background: agentColor(a) }}>{agentInitials(a)}</div>}
                <div style={{ width: 140 }}>{r.agentName}</div>
                {bar ?? <div className="small muted sp">{sub} subscription: uses quota, not money</div>}
                <div className="small muted" style={{ width: 160, textAlign: "right" }}>{amount}</div>
              </Link>
            );
          })}
          {byAgent.data?.length === 0 && <div className="small muted">No spend in this period.</div>}
        </section>
        <section className="card">
          <h2 className="h2">By project</h2>
          {(byProject.data ?? []).map((r, i) => <div key={r.projectId ?? i} className="row" style={{ padding: "4px 0" }}><span className="sp">{r.projectName ?? (r.projectId ? "project" : "no project")}</span><span className="small muted">{money(r.costCents)}</span></div>)}
          {byProject.data?.length === 0 && <div className="small muted">No spend in this period.</div>}
        </section>
        <section className="card">
          <h2 className="h2">By model</h2>
          {(byModel.data ?? []).filter((r) => r.costCents > 0 || r.subscriptionRunCount > 0).sort((a, b) => b.costCents - a.costCents).map((r) => (
            <div key={`${r.provider}:${r.model}`} className="row" style={{ padding: "4px 0", flexWrap: "nowrap" }}>
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.model}>{modelName(r.model, r.provider)}</span>
              <span className="small muted" style={{ whiteSpace: "nowrap" }}>{tokens(r.inputTokens + r.outputTokens)} tokens · {r.subscriptionRunCount ? `subscription, ${r.subscriptionRunCount} runs` : money(r.costCents)}</span>
            </div>
          ))}
          {byModel.data?.length === 0 && <div className="small muted">No spend in this period.</div>}
        </section>
      </div>
    </Shell>
  );
}
