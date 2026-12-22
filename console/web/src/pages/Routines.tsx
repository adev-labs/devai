import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, pc } from "../api";
import { subscriptionOf } from "../agents";
import { Shell } from "../components/Shell";
import { fileSize, timeAgo } from "../format";
import { Menu, useIsMobile, useUi } from "../components/ui";
import { useAgents, useCompanyId } from "../data";
import { cronText } from "../cron";
import { ScheduleSheet } from "../components/ScheduleSheet";

interface Routine { id: string; title: string; description: string | null; status: string; assigneeAgentId: string | null; triggers: { id: string; label: string | null; cronExpression: string | null; nextRunAt: string | null; enabled: boolean; timezone?: string | null }[]; lastTriggeredAt: string | null; activeIssue: { id: string; identifier: string } | null }

export function Routines() {
  const cid = useCompanyId();
  const routines = useQuery({ queryKey: ["routines", cid], queryFn: async () => (await pc.get<Routine[]>(`/companies/${cid}/routines`)).filter((r) => r.status !== "archived"), enabled: !!cid });
  const [edit, setEdit] = useState<null | { r?: Routine }>(null);
  const { data: agents = [] } = useAgents();
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  const sys = useQuery({ queryKey: ["system"], queryFn: () => api.get<{ backups: { name: string; at: string; size: number }[]; backupPending: boolean }>("/api/system") });
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast(done);
      void qc.invalidateQueries({ queryKey: ["routines"] });
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    }
  };
  const days = cronText;
  const lastBackup = sys.data?.backups[0];
  const mobile = useIsMobile();
  const when = (r: Routine) => r.triggers.map((t) => days(t.cronExpression) || t.label).join(", ");
  // Each trigger runs in its own time zone: show the next run there, so "Mon 10:00" and "next" match.
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const otherTz = [...new Set((routines.data ?? []).flatMap((r) => r.triggers.map((t) => t.timezone).filter((z): z is string => !!z && z !== browserTz)))].join(", ");
  const next = (r: Routine) => r.triggers[0]?.nextRunAt ? new Date(r.triggers[0].nextRunAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: r.triggers[0].timezone || undefined }) : "";
  const runNow = async (r: Routine) => {
    const a = agents.find((x) => x.id === r.assigneeAgentId);
    if (await confirm({ title: `Run "${r.title}" now?`, text: `${a?.name ?? "The agent"} starts working at once${a && subscriptionOf(a) ? `; this uses ${subscriptionOf(a)} quota` : ""}.`, ok: "Run" })) void act(() => pc.post(`/routines/${r.id}/run`, {}), "Started");
  };
  const remove = async (r: Routine) => {
    if (await confirm({ title: `Delete "${r.title}"?`, text: "The schedule stops; issues it already opened stay.", ok: "Delete", danger: true })) void act(() => pc.patch(`/routines/${r.id}`, { status: "archived" }), "Schedule deleted");
  };
  const sheet = edit && <ScheduleSheet routine={edit.r} onClose={() => setEdit(null)} onDone={() => void qc.invalidateQueries({ queryKey: ["routines"] })} />;
  const newButton = <button className="btn sm pri" aria-label="New schedule" onClick={() => setEdit({})}>{mobile ? "+ New" : "New schedule"}</button>;
  const togglePause = (r: Routine) => void act(() => pc.patch(`/routines/${r.id}`, { status: r.status === "paused" ? "active" : "paused" }), r.status === "paused" ? "Schedule enabled" : "Schedule paused");
  const backupNow = () => void api.post("/api/system/backup").then(() => { toast("The backup starts in a few seconds"); void sys.refetch(); });
  if (mobile) {
    return (
      <Shell title="Schedules" actions={newButton}>
        <div className="content">
          {(routines.data ?? []).map((r) => (
            <article key={r.id} className="card stack s8">
              <div className="row"><b className="sp">{r.title}</b><span className={r.status === "paused" ? "chip amber" : "chip green"}>{r.status === "paused" ? "paused" : "active"}</span></div>
              <div className="small muted">{agents.find((x) => x.id === r.assigneeAgentId)?.name ?? "—"} · {when(r)}{next(r) ? ` · next ${next(r)}` : ""}</div>
              <div className="row"><button className="btn sm sp" onClick={() => void runNow(r)}>Run now</button><button className="btn sm sp" onClick={() => togglePause(r)}>{r.status === "paused" ? "Enable" : "Pause"}</button><button className="btn sm" onClick={() => setEdit({ r })}>Edit</button><button className="btn sm ghost" onClick={() => void remove(r)}>Delete</button></div>
            </article>
          ))}
          <article className="card stack s8">
            <div className="row"><b className="sp">Backup</b><span className="chip green">daily</span></div>
            <div className="small muted">every day, the last 14 are kept{lastBackup ? ` · last ${timeAgo(lastBackup.at)}` : ""}</div>
            <button className="btn sm" disabled={sys.data?.backupPending} onClick={backupNow}>{sys.data?.backupPending ? "Requested…" : "Back up now"}</button>
          </article>
          <article className="card"><b>Cleanup</b><div className="small muted">weekly · caches and temporary files</div></article>
          <article className="card"><b>Model catalog</b><div className="small muted">daily · models, levels, prices</div></article>
          {otherTz && <div className="small muted">Schedule times are in {otherTz}.</div>}
        </div>
        {sheet}
      </Shell>
    );
  }
  return (
    <Shell title="Schedules" subtitle="recurring work" actions={newButton}>
      <div className="content">
        <div className="card scroll" style={{ padding: 0 }}>
          <table className="tbl">
            <thead><tr><th>What</th><th>Who</th><th>When</th><th>Last run</th><th>State</th><th /></tr></thead>
            <tbody>
              {(routines.data ?? []).map((r) => {
                const a = agents.find((x) => x.id === r.assigneeAgentId);
                const paused = r.status === "paused";
                return (
                  <tr key={r.id}>
                    <td title={r.description ?? undefined}><b>{r.title}</b></td>
                    <td>{a?.name ?? "—"}</td>
                    <td className="small">{when(r)}{next(r) && <div className="muted">next: {next(r)}</div>}</td>
                    <td className="small muted">{r.activeIssue ? <Link to={`/tasks/${r.activeIssue.id}`}>{r.activeIssue.identifier}</Link> : r.lastTriggeredAt ? timeAgo(r.lastTriggeredAt) : "not yet"}</td>
                    <td><span className={paused ? "chip amber" : "chip green"}>{paused ? "paused" : "active"}</span></td>
                    <td><div className="row nowrap">
                      <button className="btn sm" onClick={() => void runNow(r)}>Run now</button>
                      <button className="btn sm" onClick={() => togglePause(r)}>{paused ? "Enable" : "Pause"}</button>
                      <Menu items={[{ label: "Edit", onClick: () => setEdit({ r }) }, { label: "Delete", danger: true, onClick: () => void remove(r) }]} />
                    </div></td>
                  </tr>
                );
              })}
              <tr>
                <td><b>Backup</b><div className="small muted">database, agent data, Console → DevAI backups folder; the last 14 are kept</div></td><td>System</td><td className="small">daily, and on demand</td>
                <td className="small muted">{lastBackup ? `${timeAgo(lastBackup.at)} · ${fileSize(lastBackup.size)}` : "—"}</td>
                <td><span className="chip green">active</span></td>
                <td><button className="btn sm" disabled={sys.data?.backupPending} onClick={backupNow}>{sys.data?.backupPending ? "Requested…" : "Back up now"}</button></td>
              </tr>
              <tr><td><b>Cleanup</b><div className="small muted">caches, temporary files, expired logs</div></td><td>System</td><td className="small">weekly</td><td /><td><span className="chip green">active</span></td><td /></tr>
              <tr><td><b>Model catalog</b><div className="small muted">which models are available, their levels and prices</div></td><td>System</td><td className="small">daily</td><td /><td><span className="chip green">active</span></td><td /></tr>
            </tbody>
          </table>
        </div>
        <div className="small muted">{otherTz ? `Schedule times are in ${otherTz}. ` : ""}{routines.data?.length === 0 ? "No agent schedules. " : ""}New schedule adds recurring work for any agent; the CEO can also set one up when asked in chat (for example, "a cost report every Friday").</div>
      </div>
      {sheet}
    </Shell>
  );
}
