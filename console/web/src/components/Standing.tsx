import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { useProjects } from "../data";
import { timeAgo } from "../format";
import { Dropdown, useUi } from "./ui";

export interface Standing { id: string; what: string; limits: string; projectId: string | null; projectName: string | null; until: string | null; createdAt: string }

export function useStanding() {
  return useQuery({ queryKey: ["standing"], queryFn: () => api.get<Standing[]>("/api/standing") });
}

export function StandingList() {
  const { data = [], isLoading } = useStanding();
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  const revoke = async (s: Standing) => {
    if (!(await confirm({ title: "Revoke the permission?", text: `"${s.what}": agents will ask every time again.`, ok: "Revoke", danger: true }))) return;
    await api.del(`/api/standing/${s.id}`).then(() => { toast("Permission revoked"); void qc.invalidateQueries({ queryKey: ["standing"] }); }).catch((e) => toast(`Failed: ${(e as Error).message}`));
  };
  return (
    <>
      <div className="note">A standing permission is your consent, given in advance, to a <b>narrow</b> class of actions: a project, limits, a term. Agents see the list in their rules and cite the permission. It cannot cover spending money, keys and secrets, hiring, deleting data or publishing on your behalf.</div>
      {isLoading && <div className="skeleton" />}
      {data.map((s) => (
        <article key={s.id} className="card row">
          <div style={{ flex: 1, minWidth: 240 }}><b>{s.what}</b><div className="small muted">{s.projectName ?? "any project"} · {s.limits || "no extra limits"} · added {timeAgo(s.createdAt)}</div></div>
          <span className="chip">{s.until ? `until ${new Date(s.until).toLocaleDateString(undefined)}` : "until revoked"}</span>
          <button className="btn sm danger" onClick={() => void revoke(s)}>Revoke</button>
        </article>
      ))}
      {!isLoading && data.length === 0 && <div className="card empty">No permissions: agents ask every time. A new one is created from a specific request: "Approve and allow similar in advance…".</div>}
    </>
  );
}

// Dialog: approve the current request and save a narrow permission for similar ones.
export function StandingModal({ suggestion, onApprove, onClose }: { suggestion: string; onApprove: () => Promise<void>; onClose: () => void }) {
  const { data: projects = [] } = useProjects();
  const [what, setWhat] = useState(suggestion);
  const [limits, setLimits] = useState("");
  const [project, setProject] = useState("any");
  const [term, setTerm] = useState("month");
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const qc = useQueryClient();
  const save = async () => {
    setBusy(true);
    try {
      const days = term === "week" ? 7 : term === "month" ? 30 : term === "quarter" ? 90 : null;
      const until = days ? new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10) : null;
      const p = projects.find((x) => x.id === project);
      await api.post("/api/standing", { what, limits, projectId: p?.id ?? null, projectName: p?.name ?? null, until });
      await onApprove();
      toast("Approved and permission saved");
      void qc.invalidateQueries({ queryKey: ["standing"] });
      onClose();
    } catch (e) {
      toast((e as Error).message === "forbidden_class" ? "This cannot be allowed in advance: money, keys, hiring, deletion, publishing on your behalf" : `Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-bg">
      <div className="modal" role="dialog" aria-label="Allow similar in advance">
        <div className="row"><b style={{ flex: 1, fontSize: 17 }}>Approve and allow similar in advance</b><button className="btn sm ghost" aria-label="Close" onClick={onClose}>✕</button></div>
        <div className="small muted">This request will be approved. Agents can do similar things without asking, within these limits only.</div>
        <div><label htmlFor="sw">What is allowed</label><input id="sw" value={what} onChange={(e) => setWhat(e.target.value)} /></div>
        <div className="grid2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
          <div><div className="lbl">Project</div><Dropdown full label="Project" value={project} options={[{ value: "any", label: "Any project" }, ...projects.filter((p) => !p.archivedAt).map((p) => ({ value: p.id, label: p.name }))]} onChange={setProject} /></div>
          <div><div className="lbl">Term</div><Dropdown full label="Term" value={term} options={[{ value: "week", label: "1 week" }, { value: "month", label: "1 month" }, { value: "quarter", label: "3 months" }, { value: "forever", label: "until revoked" }]} onChange={setTerm} /></div>
        </div>
        <div><label htmlFor="sl">Limits</label><input id="sl" placeholder="For example: free plans only, at most 2 services" value={limits} onChange={(e) => setLimits(e.target.value)} /></div>
        <div className="note">No permission can cover: spending money, keys and secrets, hiring, deleting data, publishing on your behalf.</div>
        <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !what.trim()} onClick={() => void save()}>Approve and save</button></div>
      </div>
    </div>
  );
}
