import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { pc } from "../api";
import { agentColor, agentInitials, money, subscriptionOf, agentLevel } from "../agents";
import { Dropdown, Sheet, useIsMobile, useUi } from "./ui";
import { useAgents } from "../data";
import { api } from "../api";
import { modelPrice, useRefreshSetup, useSetup, useTeamModels, type TeamModel } from "../setup";
import type { Agent } from "../types";

export function AgentSettings({ agent, onClose, onTogglePause }: { agent: Agent; onClose: () => void; onTogglePause: () => void }) {
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const nav = useNavigate();
  const mobile = useIsMobile();
  const refresh = useRefreshSetup();
  const cfg = agent.adapterConfig ?? {};
  const team = useTeamModels();
  const ready = useSetup().data?.agents.find((a) => a.id === agent.id);
  const options = team.data?.models ?? [];
  const curModel = typeof cfg.model === "string" ? cfg.model : "";
  const [model, setModel] = useState(curModel);
  const info = options.find((m) => m.id === model);
  const curLevel = agentLevel(agent);
  const [level, setLevel] = useState(curLevel);
  const levels = info?.levels ?? [];
  const effLevel = levels.includes(level) ? level : levels.includes("medium") ? "medium" : levels[0] ?? "";
  const [budget, setBudget] = useState(String(agent.budgetMonthlyCents / 100));
  const [busy, setBusy] = useState(false);
  const skills = useQuery({ queryKey: ["agent", agent.id, "skills"], queryFn: () => pc.get<unknown>(`/agents/${agent.id}/skills`) });
  const sub = subscriptionOf(info ? { adapterType: info.adapter } : agent);
  const quotaMates = useAgents().data?.filter((a) => a.id !== agent.id && sub && subscriptionOf(a) === sub).map((a) => a.name) ?? [];
  const skillNames = useMemo(() => {
    // desiredSkills keys look like "owner/repo/slug"; only the last part is shown.
    const d = skills.data as { desiredSkills?: string[] } | undefined;
    return (d?.desiredSkills ?? []).map((k) => k.split("/").pop() ?? k).filter(Boolean);
  }, [skills.data]);

  // The current model first, then the same provider, then the rest by provider and name.
  const curProvider = options.find((m) => m.id === curModel)?.provider;
  const rank = (m: TeamModel) => (m.id === curModel ? 0 : m.provider === curProvider ? 1 : 2);
  const sorted = [...options].sort((a, b) => rank(a) - rank(b) || a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name));
  const modelOptions = [
    ...sorted.map((m) => ({ value: m.id, label: m.name, sub: [m.provider, modelPrice(m)].filter(Boolean).join(" · ") })),
    ...(curModel && !options.some((m) => m.id === curModel) ? [{ value: curModel, label: curModel, sub: `not available now${ready?.reason ? `: ${ready.reason}` : ""}` }] : []),
  ];
  const refreshCatalog = async () => {
    await api.post("/api/models/refresh");
    toast("Updating the model list");
    setTimeout(refresh, 20_000);
  };

  const save = async () => {
    setBusy(true);
    try {
      let changed = false;
      if (model && (model !== curModel || (effLevel && effLevel !== curLevel))) {
        await api.post("/api/team/models", { items: [{ agentId: agent.id, model, level: effLevel || null }] });
        changed = true;
      }
      const cents = Math.round(Number(budget.replace(",", ".")) * 100);
      if (!sub && Number.isFinite(cents) && cents >= 0 && cents !== agent.budgetMonthlyCents) {
        await pc.patch(`/agents/${agent.id}/budgets`, { budgetMonthlyCents: cents });
        changed = true;
      }
      if (changed) {
        void qc.invalidateQueries({ queryKey: ["agents"] });
        refresh();
        toast("Saved; applies from the next run");
      }
      onClose();
    } catch (e) {
      toast(`Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: `Remove ${agent.name}?`, text: "The agent stops working and leaves the team; its issues stay and can be given to someone else. Its direct reports move to its manager. This cannot be undone.", ok: "Remove", danger: true }))) return;
    setBusy(true);
    try {
      const r = await api.post<{ reassigned: string[] }>(`/api/agents/${agent.id}/remove`);
      toast(`${agent.name} was removed${r.reassigned.length ? `; ${r.reassigned.join(", ")} now report to the manager` : ""}`);
      void qc.invalidateQueries({ queryKey: ["agents"] });
      refresh();
      onClose();
      nav("/team");
    } catch (e) {
      toast(`Not removed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <>
      <div className="small muted">How the agent works, not what it does. Changes apply from the next run.</div>
      {ready?.ready === false && <div className="note">{agent.name} cannot work now: {ready.reason}. <Link to="/settings/models" onClick={onClose}>Models and accounts ›</Link></div>}
      <section><div className="lbl">Model</div>
        <Dropdown full label="Model" value={model} options={modelOptions} onChange={(v) => setModel(v)} disabled={team.isLoading} />
        <div className="small muted" style={{ marginTop: 6 }}>
          Models of every connected provider{team.data?.generatedAt ? ` (list updated ${new Date(team.data.generatedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})` : ""}. More providers: <Link to="/settings/models" onClick={onClose}>Models and accounts</Link>. <button className="linkbtn" onClick={() => void refreshCatalog()}>Refresh list</button>
        </div>
      </section>
      <section>
        <div className="lbl">Reasoning level</div>
        {levels.length ? (
          <div className="row g6">{levels.map((l) => <button key={l} className={effLevel === l ? "pill on" : "pill"} onClick={() => setLevel(l)}>{l}</button>)}</div>
        ) : <div className="small muted">This model has no configurable level.</div>}
      </section>
      <section>
        <div className="lbl">Monthly budget</div>
        {sub ? <div className="small">{sub} subscription: spends no money, uses the plan's limits{quotaMates.length ? ` together with ${quotaMates.join(", ")}` : ""}.</div> : (
          <div className="row"><input style={{ width: 110 }} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} aria-label="Budget in dollars" /><span className="small muted">$ · spent {money(agent.spentMonthlyCents)} · the agent pauses when it is reached; 0 means no limit of its own (the company limit still applies)</span></div>
        )}
      </section>
      <section><div className="lbl">Skills</div><div className="row g6">{skillNames.length ? skillNames.map((s) => <span key={s} className="chip">{s}</span>) : <span className="small muted">{skills.isLoading ? "loading…" : "—"}</span>}</div></section>
      <section><div className="lbl">Role, lessons, memory</div><div className="small">In the "Role and lessons" and "Memory" tabs on the agent page.</div></section>
      <section className="row">
        <button className="btn sm" onClick={onTogglePause}>{agent.status === "paused" ? "Resume agent" : "Pause agent"}</button>
        {agent.role !== "ceo" && <button className="btn sm danger" disabled={busy} onClick={() => void remove()}>Remove from the team</button>}
      </section>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Save</button></div>
    </>
  );
  if (mobile) return <Sheet title={`Settings: ${agent.name}`} onClose={onClose}>{body}</Sheet>;
  return (
    <div className="drawer-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" aria-label={`Settings: ${agent.name}`}>
        <div className="row"><div className="av" style={{ background: agentColor(agent) }}>{agentInitials(agent)}</div><b className="sp">Settings: {agent.name}</b><button className="btn sm ghost" aria-label="Close" onClick={onClose}>✕</button></div>
        {body}
      </aside>
    </div>
  );
}
