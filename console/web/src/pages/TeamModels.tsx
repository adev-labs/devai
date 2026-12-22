import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { agentColor, agentInitials, agentLevel } from "../agents";
import { Shell } from "../components/Shell";
import { TeamTabs } from "../components/TeamTabs";
import { Dropdown, useUi } from "../components/ui";
import { useAgents } from "../data";
import { useModelLabel } from "../models";
import { modelPrice, searchLabel, useRefreshSetup, useSetup, useTeamModels, type TeamModel } from "../setup";
import { HostWarning } from "./Connections";

// Which model each agent uses, for the whole team at once. Suggestions are a starting point: the board reviews them.

const TIER: Record<string, [string, string]> = {
  lead: ["Lead", "plans, reviews and decides: the strongest model pays off"],
  builder: ["Builder", "writes code and designs: a strong model at a moderate price"],
  support: ["Support", "research, content, checks: a fast and cheap model is enough"],
};

// Reasoning levels as engines name them; deeper thinking is slower and uses more tokens or quota.
const LEVEL: Record<string, [string, string]> = {
  none: ["Off", "no extra thinking, fastest"], minimal: ["Minimal", "fastest, simple edits"], low: ["Low", "routine work"], medium: ["Medium", "balanced, a good default"],
  high: ["High", "planning, reviews, hard bugs"], xhigh: ["Extra high", "the hardest problems, slow"], max: ["Max", "the hardest problems, slowest"],
};

interface Pick { model: string; level: string }

export function TeamModels() {
  const { data: agents = [] } = useAgents();
  const setup = useSetup();
  const team = useTeamModels();
  const nav = useNavigate();
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const modelLabel = useModelLabel();
  const models = useMemo(() => team.data?.models ?? [], [team.data]);
  const byId = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const ready = new Map((setup.data?.agents ?? []).map((a) => [a.id, a]));
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [busy, setBusy] = useState(false);

  const current = (id: string): Pick => {
    const a = agents.find((x) => x.id === id);
    const cfg = a?.adapterConfig ?? {};
    return { model: typeof cfg.model === "string" ? cfg.model : "", level: a ? agentLevel(a) : "" };
  };
  const suggestion = (id: string): Pick | null => {
    const s = team.data?.suggestions[id];
    return s ? { model: s.model, level: s.level ?? "" } : null;
  };
  // Start from the current model where it works, otherwise from the suggestion.
  useEffect(() => {
    if (!team.data || !agents.length || Object.keys(picks).length) return;
    const init: Record<string, Pick> = {};
    for (const a of agents) {
      const cur = current(a.id);
      init[a.id] = byId.has(cur.model) && ready.get(a.id)?.ready !== false ? cur : suggestion(a.id) ?? cur;
    }
    setPicks(init);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fill the picks once, when the data arrives
  }, [team.data, agents.length]);

  const levelFor = (m: TeamModel | undefined, want: string) => (m?.levels.length ? (m.levels.includes(want) ? want : m.levels.includes("medium") ? "medium" : m.levels[0]!) : "");
  const set = (id: string, model: string, level?: string) => setPicks((p) => ({ ...p, [id]: { model, level: levelFor(byId.get(model), level ?? p[id]?.level ?? "") } }));
  const changed = agents.filter((a) => {
    const p = picks[a.id]; const c = current(a.id);
    return p && p.model && (p.model !== c.model || (p.level && p.level !== c.level));
  });
  const useSuggested = () => setPicks((p) => Object.fromEntries(agents.map((a) => [a.id, suggestion(a.id) ?? p[a.id] ?? current(a.id)])));
  const setAllTo = (model: string) => setPicks(Object.fromEntries(agents.map((a) => [a.id, { model, level: levelFor(byId.get(model), a.role === "ceo" || a.role === "cto" ? "high" : "medium") }])));

  const apply = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ updated: string[] }>("/api/team/models", { items: changed.map((a) => ({ agentId: a.id, model: picks[a.id]!.model, level: picks[a.id]!.level || null })) });
      toast(`Updated: ${r.updated.join(", ")}`);
      refresh();
      nav("/team");
    } catch (e) {
      toast(`Not applied: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const options = [...models].sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name)).map((m) => ({ value: m.id, label: m.name, sub: [m.provider, modelPrice(m)].filter(Boolean).join(" · ") }));
  const noModels = team.data && !models.length;

  return (
    <Shell title="Team" subtitle="which model each agent works on">
      <div className="content">
        <TeamTabs />
        <HostWarning setup={setup.data} />
        {noModels ? (
          <div className="card empty">No models are available yet. <Link to="/settings/models">Connect a provider or the Claude subscription</Link>; models appear here within a minute.</div>
        ) : (
          <>
            <section className="card stack">
              <div className="small">
                Suggestions come from what is connected now: <b>leads</b> get the strongest model, <b>builders</b> a strong one at a moderate price, <b>support</b> roles an inexpensive capable one. Review them, change any row, then apply.
                Prices are per 1M output tokens; agents also have monthly budgets (agent settings).
              </div>
              <div className="row">
                <button className="btn sm" onClick={useSuggested} disabled={!team.data}>Use suggestions</button>
                <div style={{ flex: "1 1 240px", maxWidth: 320 }}><Dropdown full label="Same model for everyone" value={"" as string} options={[{ value: "", label: "Same model for everyone…" }, ...options]} onChange={(v) => v && setAllTo(v)} /></div>
                <span className="sp" />
                <Link className="small" to="/settings/models">Connect more providers ›</Link>
              </div>
            </section>
            <section className="card tmlist">
              <div className="tmrow head"><span className="tm-agent">Agent</span><span className="tm-now">Now</span><span className="tm-model">Model</span><span className="tm-level">Reasoning</span></div>
              {agents.map((a) => {
                const p = picks[a.id];
                const m = p ? byId.get(p.model) : undefined;
                const r = ready.get(a.id);
                const tier = TIER[r?.tier ?? "support"]!;
                const cur = current(a.id);
                const curName = byId.get(cur.model)?.name ?? modelLabel(a).split(" · ")[0];
                const sug = suggestion(a.id);
                return (
                  <div key={a.id} className="tmrow">
                    <div className="tm-agent row nowrap">
                      <div className="av" style={{ background: agentColor(a) }}>{agentInitials(a)}</div>
                      <div style={{ minWidth: 0 }}><b title={a.name}>{a.name}</b><div className="small muted" title={tier[1]}>{tier[0]} · {a.title ?? a.role}</div></div>
                    </div>
                    <div className="tm-now small">
                      <div>{curName || "—"}</div>
                      {r?.ready === false ? <span className="small t-danger">{r.reason}</span> : r?.ready ? <span className="small" style={{ color: "var(--ok)" }}>ready</span> : null}
                      {r && <div className="small muted">web: <Link to="/settings/models#search">{searchLabel(r)}</Link></div>}
                    </div>
                    <div className="tm-model">
                      <div className="tmcap">Model</div>
                      <Dropdown full label={`Model for ${a.name}`} value={p?.model ?? ""} options={p?.model && !byId.has(p.model) ? [{ value: p.model, label: p.model, sub: "not available" }, ...options] : options} onChange={(v) => set(a.id, v)} />
                      <div className="small muted" style={{ marginTop: 4 }}>
                        {m ? modelPrice(m) : ""}
                        {sug && p?.model !== sug.model && <> · <button className="linkbtn" onClick={() => set(a.id, sug.model, sug.level)}>suggested: {byId.get(sug.model)?.name ?? sug.model}</button></>}
                      </div>
                    </div>
                    <div className="tm-level">
                      <div className="tmcap">Reasoning</div>
                      {m?.levels.length
                        ? <Dropdown full label={`Reasoning for ${a.name}`} value={p?.level ?? ""} options={m.levels.map((l) => ({ value: l, label: LEVEL[l]?.[0] ?? l, sub: LEVEL[l]?.[1] }))} onChange={(l) => setPicks((x) => ({ ...x, [a.id]: { model: p!.model, level: l } }))} />
                        : <span className="tm-fixed small muted" title="This model has no reasoning setting">Not adjustable</span>}
                    </div>
                  </div>
                );
              })}
            </section>
            <div className="row">
              <span className="small muted">{changed.length ? `${changed.length} ${changed.length === 1 ? "change" : "changes"}: they apply from each agent's next run.` : "No changes."}</span>
              <span className="sp" />
              <button className="btn" onClick={() => nav("/team")}>Cancel</button>
              <button className="btn pri" disabled={busy || !changed.length} onClick={() => void apply()}>Apply</button>
            </div>
          </>
        )}
      </div>
    </Shell>
  );
}
