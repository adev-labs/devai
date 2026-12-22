import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Markdown } from "./Markdown";
import { useUi } from "./ui";
import { api } from "../api";
import type { Agent } from "../types";

// Role and lessons: the role (the agent's part of AGENTS.md) and its lessons (LESSONS.md, written by the agent itself) are
// edited here; the company rules are shared by every agent, so a change there is written to all of them.
export function RulesTab({ agent }: { agent: Agent }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const q = useQuery({ queryKey: ["agent", agent.id, "instructions"], queryFn: () => api.get<{ rules: string | null; rulesHash: string | null; company: string | null; role: string | null; lessons: string | null; lessonsHash: string | null; issues: { line: string; reasons: string[] }[]; stripped: number }>(`/api/agents/${agent.id}/instructions`) });
  const [draft, setDraft] = useState<string | null>(null);
  const [roleDraft, setRoleDraft] = useState<string | null>(null);
  const [companyDraft, setCompanyDraft] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const { confirm } = useUi();
  const saveRole = async () => {
    if (roleDraft === null) return;
    setBusy(true);
    try {
      await api.put(`/api/agents/${agent.id}/role`, { content: roleDraft, baseHash: q.data?.rulesHash ?? null });
      toast("Role saved; applies from the next run");
      setRoleDraft(null);
    } catch (e) {
      toast((e as Error).message === "changed" ? "The instructions changed meanwhile; the new version is loaded, make your edit again" : `Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["agent", agent.id, "instructions"] });
    }
  };
  const saveCompany = async () => {
    if (companyDraft === null) return;
    if (!(await confirm({ title: "Change the rules for every agent?", text: "The company rules are part of every agent's instructions. The change applies from each agent's next run.", ok: "Save for all" }))) return;
    setBusy(true);
    try {
      const r = await api.put<{ updated: string[] }>("/api/company/rules", { content: companyDraft });
      toast(`Company rules saved for ${r.updated.length} agents`);
      setCompanyDraft(null);
      void qc.invalidateQueries({ queryKey: ["agent"] });
    } catch (e) {
      toast(`Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (draft === null) return;
    setBusy(true);
    try {
      await api.put(`/api/agents/${agent.id}/lessons`, { content: draft, baseHash: q.data?.lessonsHash ?? null });
      toast("Lessons saved; the agent reads them at the start of its next run");
      setDraft(null);
    } catch (e) {
      toast((e as Error).message === "changed" ? `${agent.name} has just added lessons itself; the new version is loaded, make your edit again` : `Not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["agent", agent.id, "instructions"] });
    }
  };
  if (q.isLoading) return <div className="msgs"><div className="skeleton" /></div>;
  const lines = (q.data?.lessons ?? "").split("\n").filter((l) => l.startsWith("- ")).length;
  const issues = q.data?.issues ?? [];
  return (
    <div className="msgs">
      {(issues.length > 0 || (q.data?.stripped ?? 0) > 0) && (
        <section className="note" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <b>Lessons must be rules, not issue history (CORE §7)</b>
          {(q.data?.stripped ?? 0) > 0 && <div className="small">Console has already removed issue references from line starts {q.data!.stripped} times: {agent.name} has not learned the format yet.</div>}
          {issues.map((it, i) => (
            <div key={i} className="small"><span className="chip amber" style={{ marginRight: 6 }}>{it.reasons.join(", ")}</span>{it.line.length > 160 ? `${it.line.slice(0, 160)}…` : it.line}</div>
          ))}
          {issues.length > 0 && <div className="small muted">Rewrite them yourself (Edit) or wait for the retrospective, where the CEO asks the agent to rewrite them.</div>}
        </section>
      )}
      <section className="card stack s8">
        <div className="row"><b>Role</b><span className="small muted">what {agent.name} does and how; read at the start of every run</span><span className="sp" />
          {roleDraft === null && q.data?.role != null && <button className="btn sm" onClick={() => setRoleDraft(q.data?.role ?? "")}>Edit</button>}</div>
        {roleDraft === null
          ? (q.data?.role ? <Markdown className="small" text={q.data.role} /> : <div className="small muted">No instructions file.</div>)
          : <>
              <textarea style={{ minHeight: 360, fontFamily: "var(--mono)", fontSize: 12 }} value={roleDraft} onChange={(e) => setRoleDraft(e.target.value)} />
              <div className="small muted">Markdown. Keep it about this role: responsibilities, what to hand to whom, what "done" means. Rules for everyone belong in the company rules below.</div>
              <div className="row"><span className="sp" /><button className="btn" onClick={() => setRoleDraft(null)}>Cancel</button><button className="btn pri" disabled={busy || !roleDraft.trim()} onClick={() => void saveRole()}>Save</button></div>
            </>}
      </section>
      <section className="card stack s8">
        <div className="row"><b>Lessons</b><span className="small muted">{lines} · the agent reads them at the start of every run; a new rule only if it helps on another project</span><span className="sp" />
          {draft === null && <button className="btn sm" onClick={() => setDraft(q.data?.lessons ?? "")}>Edit</button>}</div>
        {draft === null
          ? (q.data?.lessons ? <Markdown className="small" text={q.data.lessons} /> : <div className="small muted">No lessons yet.</div>)
          : <>
              <textarea style={{ minHeight: 280, fontFamily: "var(--mono)", fontSize: 12 }} value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="small muted">Format: "- **Rule.** When situation → what to do. Why: reason. (seen N×, last YYYY-MM-DD)", in English. No issue numbers, links, project names or hashes. Up to 30 rules.</div>
              <div className="row"><span className="sp" /><button className="btn" onClick={() => setDraft(null)}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Save</button></div>
            </>}
      </section>
      <section className="card stack s8">
        <div className="row"><b>Company rules</b><span className="small muted">shared by every agent: how the team works, approvals, reporting</span><span className="sp" />
          {companyDraft === null && <button className="btn sm ghost" onClick={() => setRulesOpen(!rulesOpen)}>{rulesOpen ? "Collapse" : "Show"}</button>}
          {companyDraft === null && rulesOpen && q.data?.company && <button className="btn sm" onClick={() => setCompanyDraft(q.data?.company ?? "")}>Edit</button>}</div>
        {companyDraft !== null
          ? <>
              <textarea style={{ minHeight: 420, fontFamily: "var(--mono)", fontSize: 12 }} value={companyDraft} onChange={(e) => setCompanyDraft(e.target.value)} />
              <div className="row"><span className="small muted">Saved into the instructions of every agent.</span><span className="sp" /><button className="btn" onClick={() => setCompanyDraft(null)}>Cancel</button><button className="btn pri" disabled={busy || !companyDraft.trim()} onClick={() => void saveCompany()}>Save for all agents</button></div>
            </>
          : rulesOpen && (q.data?.company ? <Markdown className="small" text={q.data.company} /> : <div className="small muted">No company rules in this agent's instructions.</div>)}
      </section>
    </div>
  );
}
