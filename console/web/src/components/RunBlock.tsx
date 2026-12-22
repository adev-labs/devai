import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { pc } from "../api";
import { useLive } from "../live";
import { agentColor, agentInitials } from "../agents";
import { explainRunError } from "../runs";
import { LogParser, toSteps, type Step } from "../transcript";
import type { Agent, IssueRun } from "../types";
import { duration } from "../format";
import { useUi } from "./ui";

const LIVE = new Set(["running", "queued"]);
const KIND_CLS: Record<Step["kind"], string> = {
  thought: "chip amber", reply: "chip", command: "chip purple", read: "chip", file: "chip blue", search: "chip blue",
  Paperclip: "chip", tool: "chip", result: "chip green", error: "chip red",
};

// Run log: loaded in full when expanded; for a live run, new parts are fetched every 1.5 s.
function useRunLog(runId: string, enabled: boolean, live: boolean, hasLog: boolean) {
  const { subscribe } = useLive();
  const parser = useRef(new LogParser());
  const offset = useRef(0);
  const [steps, setSteps] = useState<Step[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let again = false;
    // New log parts are fetched right away on a "log chunk" event; a 5 s timer is the fallback.
    const pull = async () => {
      if (busy) { again = true; return; }
      busy = true;
      if (timer) clearTimeout(timer);
      setLoading(offset.current === 0);
      try {
        for (let i = 0; i < 50 && !stop; i++) {
          const r = await pc.get<{ content: string; nextOffset: number | null }>(`/heartbeat-runs/${runId}/log?offset=${offset.current}&limitBytes=200000`);
          if (r.content) parser.current.push(r.content);
          // On the last chunk Paperclip returns no nextOffset: advance by its byte length ourselves,
          // otherwise the next poll rereads the same chunk and steps get duplicated.
          if (!r.nextOffset || r.nextOffset <= offset.current) {
            offset.current += new TextEncoder().encode(r.content ?? "").length;
            break;
          }
          offset.current = r.nextOffset;
        }
        if (!stop) setSteps(toSteps(parser.current.entries));
      } catch {
        /* the log does not exist yet: retry on the next tick */
      } finally {
        busy = false;
        if (!stop) setLoading(false);
        if (again && !stop) { again = false; void pull(); }
        else if (live && !stop) timer = setTimeout(pull, 5000);
      }
    };
    // The log appears only after the first output: do not request it earlier (that gives 404).
    if (hasLog || !live) void pull();
    else timer = setTimeout(pull, 5000);
    const unsub = live ? subscribe((e) => {
      if (e.type === "heartbeat.run.log" && (e.payload as { runId?: string } | undefined)?.runId === runId) void pull();
    }) : () => {};
    return () => {
      stop = true;
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [runId, enabled, live, subscribe]); // eslint-disable-line react-hooks/exhaustive-deps -- restart polling only for another run or state

  return { steps, loading };
}

function LongText({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  if (text.length <= 220 || full) return <>{text}</>;
  return <>{text.slice(0, 220)}… <button className="linkbtn" onClick={() => setFull(true)}>more</button></>;
}

function hhmm(ts: string) {
  return ts ? new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "";
}

// Merge identical consecutive steps (agents or Paperclip sometimes send the same thing several times).
function dedupe(steps: Step[]): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === s.kind && prev.text === s.text) { if (s.status) prev.status = s.status; continue; }
    out.push(s);
  }
  return out;
}

function readThoughtsPref() {
  try { return localStorage.getItem("run:thoughts") === "1"; } catch { return false; }
}

export function RunBlock({ run, agent }: { run: IssueRun; agent: Agent | undefined }) {
  const live = LIVE.has(run.status);
  const failed = run.status === "failed" || run.status === "timed_out";
  const [open, setOpen] = useState(live);
  const wasLive = useRef(live);
  // A live run is expanded; when it ends it collapses so the agent's reply is visible right below.
  useEffect(() => {
    if (live) setOpen(true);
    else if (wasLive.current) setOpen(false);
    wasLive.current = live;
  }, [live]);
  const { steps: rawSteps, loading } = useRunLog(run.runId, open, live, (run.logBytes ?? 0) > 0);
  const [thoughts, setThoughts] = useState(readThoughtsPref);
  const { confirm, toast } = useUi();
  const all = dedupe(rawSteps);
  const steps = thoughts ? all : all.filter((s) => s.kind !== "thought");
  const lastThought = [...all].reverse().find((s) => s.kind === "thought" || s.kind === "reply");
  const body = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = body.current;
    if (el && live && stick.current) el.scrollTop = el.scrollHeight;
  }, [steps.length, live]);

  const cost = run.usageJson?.billingType === "subscription_included" ? "subscription" : run.usageJson?.costUsd ? `$${run.usageJson.costUsd.toFixed(2)}` : "";
  const label = live ? (run.status === "queued" ? "queued" : "working") : failed ? "run failed" : run.status === "cancelled" ? "run stopped" : "worked";
  const actions = all.filter((s) => s.kind !== "thought" && s.kind !== "reply").length;
  const meta = [duration(run.startedAt, run.finishedAt), actions ? `${actions} ${actions === 1 ? "action" : "actions"}` : "", cost].filter(Boolean).join(" · ");
  const name = agent?.name ?? "Agent";

  const qc = useQueryClient();
  const stopRun = async () => {
    const ok = await confirm({ title: "Stop this run?", text: `${name} interrupts the current step. Uncommitted changes stay in the working folder. The issue stays with the agent: write what to do next.`, ok: "Stop", danger: true });
    if (!ok) return;
    toast("Stopping…");
    try {
      await pc.post(`/heartbeat-runs/${run.runId}/cancel`);
      void qc.invalidateQueries({ queryKey: ["runs"] });
      void qc.invalidateQueries({ queryKey: ["issue-runs"] });
      toast("Run stopped");
    } catch (e) {
      toast(`Could not stop: ${(e as Error).message}`);
    }
  };

  const last = all[all.length - 1];
  const now = last?.status === "running" ? `${last.kind}: ${last.text}` : lastThought ? lastThought.text : "thinking…";
  const toggleThoughts = () => {
    setThoughts(!thoughts);
    try { localStorage.setItem("run:thoughts", thoughts ? "0" : "1"); } catch { /* private mode */ }
  };
  return (
    <div className={live ? "run live" : failed ? "run err" : "run"}>
      <button className="runh" onClick={() => !live && setOpen(!open)} aria-expanded={open}>
        <span className="av s" style={{ background: agent ? agentColor(agent) : "#98A2B3" }}>{agent ? agentInitials(agent) : "?"}</span>
        {live && <span className="dot live" />}
        <span className="sp"><b>{name}</b> {label}</span>
        <span className="small muted">{meta}</span>
        {!live && <span className="small t-accent">{open ? "collapse" : "what it did"}</span>}
      </button>
      {failed && !open && <div className="runwhy small">{explainRunError(run.error, run.status, run.errorCode)}</div>}
      {live && (
        <div className="runnow">
          <span className="small muted">Now:</span>
          <span className="txt">{now.replace(/\s+/g, " ").slice(0, 160)}</span>
          <button className="btn sm" onClick={stopRun}>Stop</button>
        </div>
      )}
      {open && (
        <>
          <div className="runb" ref={body} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
            {loading && <div className="skeleton" style={{ margin: "8px 0" }} />}
            {!loading && steps.length === 0 && <div className="small muted" style={{ padding: "6px 0" }}>{live ? "The agent is starting…" : "No actions in the log."}</div>}
            {steps.map((s, i) => (
              <details className="step" key={i}>
                <summary>
                  <span className="t">{hhmm(s.ts)}</span>
                  <span className={`k ${KIND_CLS[s.kind]}`}>{s.kind}{s.status === "error" ? " ✕" : s.status === "running" ? " …" : ""}</span>
                  <span className={s.kind === "reply" || s.kind === "thought" ? "x prose" : "x"}>{s.text.replace(/\s+/g, " ")}</span>
                </summary>
                <div className="full">
                  <div className={s.kind === "reply" || s.kind === "thought" ? "prose" : "mono"}><LongText text={s.text} /></div>
                  {s.detail && <pre>{s.detail}</pre>}
                </div>
              </details>
            ))}
            {failed && run.error && <div className="step-err"><span className="chip red">error</span> {run.error}</div>}
          </div>
          <div className="runf">
            <button className="linkbtn small" onClick={toggleThoughts}>{thoughts ? "Hide reasoning" : "Show reasoning"}</button>
          </div>
        </>
      )}
    </div>
  );
}
