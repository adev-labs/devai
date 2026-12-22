import { useState } from "react";
import { pc } from "../api";
import { cronText } from "../cron";
import { useAgents, useCompanyId } from "../data";
import { Dropdown, Sheet, useUi } from "./ui";

// Create or change a schedule: what to do, who does it, how often. The frequency is built from plain choices;
// anything else can be entered as a cron expression.

export interface ScheduleRoutine { id: string; title: string; description: string | null; assigneeAgentId: string | null; triggers: { id: string; cronExpression: string | null; timezone?: string | null }[] }

type Mode = "daily" | "weekdays" | "weekly" | "monthly" | "hours" | "custom";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parse(cron: string | null | undefined): { mode: Mode; time: string; day: number; dom: number; every: number; raw: string } {
  const d = { mode: "weekly" as Mode, time: "10:00", day: 1, dom: 1, every: 4, raw: cron ?? "" };
  const p = (cron ?? "").trim().split(/\s+/);
  if (p.length !== 5) return cron ? { ...d, mode: "custom" } : d;
  const [m, h, dom, mon, dow] = p as [string, string, string, string, string];
  const t = /^\d+$/.test(m) && /^\d+$/.test(h) ? `${h.padStart(2, "0")}:${m.padStart(2, "0")}` : null;
  if (mon !== "*") return { ...d, mode: "custom" };
  if (m === "0" && /^\*\/\d+$/.test(h) && dom === "*" && dow === "*") return { ...d, mode: "hours", every: Number(h.slice(2)) };
  if (!t) return { ...d, mode: "custom" };
  if (dom === "*" && dow === "*") return { ...d, mode: "daily", time: t };
  if (dom === "*" && dow === "1-5") return { ...d, mode: "weekdays", time: t };
  if (dom === "*" && /^[0-6]$/.test(dow)) return { ...d, mode: "weekly", time: t, day: Number(dow) };
  if (/^\d+$/.test(dom) && dow === "*") return { ...d, mode: "monthly", time: t, dom: Number(dom) };
  return { ...d, mode: "custom" };
}

function build(s: ReturnType<typeof parse>): string {
  const [h, m] = s.time.split(":").map((x) => String(Number(x)));
  switch (s.mode) {
    case "daily": return `${m} ${h} * * *`;
    case "weekdays": return `${m} ${h} * * 1-5`;
    case "weekly": return `${m} ${h} * * ${s.day}`;
    case "monthly": return `${m} ${h} ${s.dom} * *`;
    case "hours": return `0 */${s.every} * * *`;
    default: return s.raw.trim();
  }
}

export function ScheduleSheet({ routine, onClose, onDone }: { routine?: ScheduleRoutine; onClose: () => void; onDone: () => void }) {
  const cid = useCompanyId();
  const { data: agents = [] } = useAgents();
  const { toast } = useUi();
  const trigger = routine?.triggers[0];
  const tz = trigger?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [title, setTitle] = useState(routine?.title ?? "");
  const [desc, setDesc] = useState(routine?.description ?? "");
  const [agentId, setAgentId] = useState(routine?.assigneeAgentId ?? agents.find((a) => a.role === "ceo")?.id ?? "");
  const [s, setS] = useState(() => parse(trigger?.cronExpression));
  const [busy, setBusy] = useState(false);
  const cron = build(s);
  const cronOk = cron.split(/\s+/).length === 5;
  const ok = title.trim() && desc.trim() && agentId && cronOk;

  const save = async () => {
    setBusy(true);
    try {
      if (routine) {
        await pc.patch(`/routines/${routine.id}`, { title: title.trim(), description: desc.trim(), assigneeAgentId: agentId });
        if (trigger) await pc.patch(`/routine-triggers/${trigger.id}`, { cronExpression: cron, timezone: tz });
        else await pc.post(`/routines/${routine.id}/triggers`, { kind: "schedule", cronExpression: cron, timezone: tz });
      } else {
        const r = await pc.post<{ id: string }>(`/companies/${cid}/routines`, { title: title.trim(), description: desc.trim(), assigneeAgentId: agentId });
        await pc.post(`/routines/${r.id}/triggers`, { kind: "schedule", cronExpression: cron, timezone: tz });
      }
      toast(routine ? "Schedule saved" : "Schedule created");
      onDone(); onClose();
    } catch (e) {
      toast(`Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const modes: [Mode, string][] = [["daily", "Every day"], ["weekdays", "Weekdays"], ["weekly", "Every week"], ["monthly", "Every month"], ["hours", "Every few hours"], ["custom", "Cron"]];
  return (
    <Sheet title={routine ? "Edit schedule" : "New schedule"} onClose={onClose}>
      <label className="small" htmlFor="st">What</label>
      <input id="st" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Weekly competitor review" />
      <label className="small" htmlFor="sd">Instructions for the agent</label>
      <textarea id="sd" style={{ minHeight: 110 }} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What to do each time and what to report back" />
      <div className="small">Who</div>
      <Dropdown full label="Agent" value={agentId} options={agents.map((a) => ({ value: a.id, label: a.name, sub: a.title ?? a.role }))} onChange={setAgentId} />
      <div className="small">How often</div>
      <div className="row g6">{modes.map(([k, l]) => <button key={k} type="button" className={s.mode === k ? "pill on" : "pill"} onClick={() => setS({ ...s, mode: k, raw: k === "custom" && !s.raw ? build(s) : s.raw })}>{l}</button>)}</div>
      <div className="row">
        {s.mode === "weekly" && DAYS.map((d, i) => <button key={d} type="button" className={s.day === i ? "pill on" : "pill"} onClick={() => setS({ ...s, day: i })}>{d}</button>)}
        {s.mode === "monthly" && <label className="small row g6">day <input type="number" min={1} max={28} style={{ width: 70 }} value={s.dom} onChange={(e) => setS({ ...s, dom: Math.min(28, Math.max(1, Number(e.target.value) || 1)) })} /></label>}
        {s.mode === "hours" && <label className="small row g6">every <input type="number" min={1} max={12} style={{ width: 70 }} value={s.every} onChange={(e) => setS({ ...s, every: Math.min(12, Math.max(1, Number(e.target.value) || 1)) })} /> hours</label>}
        {s.mode !== "hours" && s.mode !== "custom" && <label className="small row g6">at <input type="time" value={s.time} onChange={(e) => setS({ ...s, time: e.target.value || "10:00" })} /></label>}
        {s.mode === "custom" && <input className="mono sp" value={s.raw} onChange={(e) => setS({ ...s, raw: e.target.value })} placeholder="0 10 * * 1" aria-label="Cron expression" />}
      </div>
      <div className="small muted">{cronOk ? `${cronText(cron)} · time zone ${tz}` : "A cron expression has five fields: minute hour day month weekday"}. Each run opens an issue for the agent; runs use its model and budget.</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !ok} onClick={() => void save()}>{routine ? "Save" : "Create"}</button></div>
    </Sheet>
  );
}
