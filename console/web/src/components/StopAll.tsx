import { useQueryClient } from "@tanstack/react-query";
import { pc } from "../api";
import { useActiveRuns, useAgents } from "../data";
import { useUi } from "./ui";

// Emergency pause: all agents paused, running runs stopped. Issues and statuses do not change.
export function useStopAll() {
  const { data: agents = [] } = useAgents();
  const runs = useActiveRuns();
  const { confirm, toast } = useUi();
  const qc = useQueryClient();
  const allPaused = agents.length > 0 && agents.every((a) => a.status === "paused");
  const run = async () => {
    if (allPaused) {
      await Promise.allSettled(agents.map((a) => pc.post(`/agents/${a.id}/resume`)));
      toast("Agents are working again");
    } else {
      const ok = await confirm({ title: "Stop all agents?", text: "Current runs are interrupted and no new ones start. Issues and their statuses are kept. Resume with the same button.", ok: "Stop all", danger: true });
      if (!ok) return;
      await Promise.allSettled(agents.filter((a) => a.status !== "paused").map((a) => pc.post(`/agents/${a.id}/pause`)));
      await Promise.allSettled((runs.data ?? []).map((r) => pc.post(`/heartbeat-runs/${r.id}/cancel`)));
      toast("All agents paused");
    }
    void qc.invalidateQueries({ queryKey: ["agents"] });
    void qc.invalidateQueries({ queryKey: ["runs"] });
  };
  return { allPaused, run };
}

export function StopAllButton() {
  const { allPaused, run } = useStopAll();
  return <button className={allPaused ? "btn sm ok" : "btn sm danger"} onClick={() => void run()}>{allPaused ? "Resume all" : "Stop all"}</button>;
}

export function PausedBanner() {
  const { allPaused, run } = useStopAll();
  if (!allPaused) return null;
  return <div className="note row" style={{ margin: "12px 24px 0" }}><b>All agents are paused.</b> No new runs will start.<span className="sp" /><button className="btn sm" onClick={() => void run()}>Resume all</button></div>;
}
