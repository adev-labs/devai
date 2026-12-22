import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAgents } from "../data";
import { modelPrice, useRefreshSetup, useTeamModels } from "../setup";
import { Dropdown, Sheet, useUi } from "./ui";

// Hire an agent. It starts from an existing agent as a template (skills, permissions, schedule, engine settings)
// and gets its own name, role text and model. The board approves the hire at once.

const ROLES: [string, string][] = [
  ["engineer", "Engineer"], ["designer", "Designer"], ["qa", "QA"], ["researcher", "Researcher"], ["security", "Security"],
  ["devops", "DevOps"], ["pm", "Product manager"], ["cmo", "Marketing"], ["cfo", "Finance"], ["general", "Other"],
];

function roleDraft(title: string, manager: string): string {
  return `# Role: ${title || "<title>"}

You <one sentence: what you are responsible for>. You report to ${manager || "<manager>"}.

## What you do
- <the kind of issues you take>
- <how you approach them>

## What you deliver
- <the result of an issue: code, a document, a review…>

## Rules
- <limits: what you never do, when you ask first>
- End of each issue: \`Lesson: <rule>\` only if it passes the three questions of CORE §7, otherwise \`Lesson: none\`.
`;
}

export function HireSheet({ onClose }: { onClose: () => void }) {
  const { data: agents = [] } = useAgents();
  const team = useTeamModels();
  const refresh = useRefreshSetup();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useUi();
  const cto = agents.find((a) => a.role === "cto") ?? agents.find((a) => a.role === "ceo");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [role, setRole] = useState("engineer");
  const [reportsTo, setReportsTo] = useState(cto?.id ?? "");
  const pickTemplate = (r: string) => (agents.find((a) => a.role === r) ?? agents.find((a) => a.role === "engineer") ?? agents.find((a) => a.role !== "ceo"))?.id ?? "";
  const [templateId, setTemplateId] = useState(() => pickTemplate("engineer"));
  const suggested = team.data?.suggestions[templateId];
  const [model, setModel] = useState("");
  const [level, setLevel] = useState("");
  const [budget, setBudget] = useState("3");
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const models = team.data?.models ?? [];
  const effModel = model || suggested?.model || models[0]?.id || "";
  const info = models.find((m) => m.id === effModel);
  const levels = info?.levels ?? [];
  const effLevel = levels.includes(level) ? level : suggested?.model === effModel && suggested.level && levels.includes(suggested.level) ? suggested.level : levels.includes("medium") ? "medium" : levels[0] ?? "";
  const manager = agents.find((a) => a.id === reportsTo)?.name ?? "";
  const roleText = text ?? roleDraft(title || name, manager);
  const filled = !/<[^>\n]+>/.test(roleText.replace(/`Lesson: <rule>`/g, ""));
  const ok = name.trim() && effModel && templateId && filled && roleText.trim().length >= 40;

  const hire = async () => {
    setBusy(true);
    try {
      const cents = Math.round(Number(budget.replace(",", ".")) * 100);
      const r = await api.post<{ id: string }>("/api/agents", {
        name: name.trim(), title: title.trim(), role, reportsTo: reportsTo || null, templateId, roleText,
        model: effModel, level: effLevel || null, budgetCents: Number.isFinite(cents) ? cents : 300,
      });
      toast(`${name.trim()} joined the team`);
      void qc.invalidateQueries({ queryKey: ["agents"] });
      refresh();
      onClose();
      nav(`/team/${r.id}`);
    } catch (e) {
      toast(`Not hired: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Add an agent" onClose={onClose}>
      <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 160 }}>
          <label className="small" htmlFor="hn">Name</label>
          <input id="hn" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nova" maxLength={60} />
        </div>
        <div style={{ flex: 2, minWidth: 200 }}>
          <label className="small" htmlFor="ht">Title</label>
          <input id="ht" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Mobile Engineer" />
        </div>
      </div>
      <div className="small">Kind of work</div>
      <div className="row g6">
        {ROLES.map(([k, l]) => <button key={k} type="button" className={role === k ? "pill on" : "pill"} onClick={() => { setRole(k); setTemplateId(pickTemplate(k)); setModel(""); }}>{l}</button>)}
      </div>
      <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="small">Reports to</div>
          <Dropdown full label="Manager" value={reportsTo} options={agents.map((a) => ({ value: a.id, label: a.name, sub: a.title ?? a.role }))} onChange={setReportsTo} />
        </div>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="small">Start from</div>
          <Dropdown full label="Template agent" value={templateId} options={agents.filter((a) => a.role !== "ceo").map((a) => ({ value: a.id, label: a.name, sub: a.title ?? a.role }))} onChange={(v) => { setTemplateId(v); setModel(""); }} />
        </div>
      </div>
      <div className="small muted">The new agent gets the template's skills, permissions and schedule, and the company rules. Access to GitHub and other services is granted separately in Models and accounts.</div>
      <div className="small">Model</div>
      <Dropdown full label="Model" value={effModel} disabled={team.isLoading || !models.length}
        options={models.map((m) => ({ value: m.id, label: m.name, sub: [m.provider, modelPrice(m)].filter(Boolean).join(" · ") }))} onChange={(v) => { setModel(v); setLevel(""); }} />
      {!models.length && !team.isLoading && <div className="note">No models are available yet: connect a provider in Models and accounts first.</div>}
      {levels.length > 0 && <div className="row g6"><span className="small muted">Reasoning</span>{levels.map((l) => <button key={l} type="button" className={effLevel === l ? "pill on" : "pill"} onClick={() => setLevel(l)}>{l}</button>)}</div>}
      {!info?.subscription && (
        <label className="small row g6">Monthly budget <input style={{ width: 90 }} inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} /> $ · the agent pauses when it is reached</label>
      )}
      <label className="small" htmlFor="hr">Role</label>
      <textarea id="hr" className="mono" style={{ minHeight: 240 }} value={roleText} onChange={(e) => setText(e.target.value)} />
      <div className="small muted">{filled ? "The role is the agent's own part of its instructions; it can be changed later on the agent page." : "Replace every <placeholder> with the agent's real duties."}</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !ok} onClick={() => void hire()}>{busy ? "Hiring…" : "Hire"}</button></div>
    </Sheet>
  );
}
