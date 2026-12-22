import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { timeAgo } from "../format";
import { useUi } from "./ui";

// Agent requests through Console (devai secret request / devai ops run): a key to enter or a server action
// to allow. In Paperclip this is a regular card on the issue; Console shows its own card instead, with a key
// field (the value goes straight to the secret store).

export interface AgentRequest {
  id: string; kind: "secret" | "op"; agent_id: string; issue_id: string | null; status: "pending" | "done" | "rejected" | "failed";
  interaction_id: string | null; result: string | null; created_at: number; resolved_at: number | null;
  payload: { key?: string; title?: string; why?: string; how?: string; action?: string; summary?: string; params?: Record<string, unknown>; agentName: string };
}

export function useRequests() {
  return useQuery({ queryKey: ["requests"], queryFn: () => api.get<{ pending: AgentRequest[]; recent: AgentRequest[] }>("/api/requests"), refetchInterval: 20_000 });
}

const STATUS: Record<string, [string, string]> = { done: ["Done", "chip green"], rejected: ["Refused", "chip red"], failed: ["Failed", "chip red"] };

export function RequestCard({ req, showTask = true }: { req: AgentRequest; showTask?: boolean }) {
  const [value, setValue] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const qc = useQueryClient();
  const p = req.payload;
  const pending = req.status === "pending";
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["requests"] });
    void qc.invalidateQueries({ queryKey: ["attention"] });
    if (req.issue_id) void qc.invalidateQueries({ queryKey: ["issue", req.issue_id] });
    void qc.invalidateQueries({ queryKey: ["keys"] });
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try { await fn(); toast(msg); done(); } catch (e) { toast(`Failed: ${(e as Error).message}`); } finally { setBusy(false); }
  };
  const fulfil = () => act(() => api.post(`/api/requests/${req.id}/fulfil`, { value }), `Key ${p.key} saved; ${p.agentName} continues`).then(() => setValue(""));
  const approve = () => act(() => api.post(`/api/requests/${req.id}/approve`), "Allowed; the result will appear on the issue");
  const reject = () => act(() => api.post(`/api/requests/${req.id}/reject`, { reason }), "Refusal sent to the agent").then(() => setRejecting(false));

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8, borderColor: pending ? "var(--accent-line)" : undefined }}>
      <div className="row g6">
        <span className={req.kind === "secret" ? "chip blue" : "chip purple"}>{req.kind === "secret" ? "Key needed" : "Server action"}</span>
        {showTask && req.issue_id && <Link className="small" to={`/tasks/${req.issue_id}`}>issue</Link>}
        <span className="sp" />
        <span className="small muted">{p.agentName} · {timeAgo(new Date(req.created_at).toISOString())}</span>
      </div>
      {req.kind === "secret" ? (
        <>
          <div><b>{p.title && p.title !== p.key ? p.title : "Key"}</b> → variable <span className="mono">{p.key}</span></div>
          {p.why && <div className="small"><span className="muted">Why:</span> {p.why}</div>}
          {p.how && <div className="small"><span className="muted">Where to get it:</span> {p.how}</div>}
          {pending && !rejecting && (
            <>
              <input type="password" autoComplete="off" placeholder={`Value of ${p.key}`} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && value.trim()) void fulfil(); }} />
              <div className="small muted">Stored in the encrypted secret store and given only to {p.agentName}. Never post keys in chats or comments.</div>
            </>
          )}
        </>
      ) : (
        <>
          {p.summary && <div><b>{p.summary}</b></div>}
          <div><span className="mono small muted">{p.action}</span>{p.params && Object.keys(p.params).length > 0 && <span className="small mono muted"> {JSON.stringify(p.params).slice(0, 200)}</span>}</div>
          {p.why && <div className="small"><span className="muted">Why:</span> {p.why}</div>}
        </>
      )}
      {pending && rejecting && (
        <textarea rows={2} autoFocus placeholder="Why not, or what to do instead (the agent reads this)" value={reason} onChange={(e) => setReason(e.target.value)} />
      )}
      {pending ? (
        <div className="row">
          {rejecting ? (
            <><button className="btn" disabled={busy} onClick={() => setRejecting(false)}>Back</button><button className="btn dangerfill" disabled={busy} onClick={() => void reject()}>Refuse</button></>
          ) : (
            <>
              <button className="btn" disabled={busy} onClick={() => setRejecting(true)}>Refuse</button>
              {req.kind === "secret"
                ? <button className="btn pri" disabled={busy || !value.trim()} onClick={() => void fulfil()}>Save key</button>
                : <button className="btn pri" disabled={busy} onClick={() => void approve()}>Allow</button>}
            </>
          )}
        </div>
      ) : (
        <div className="row"><span className={STATUS[req.status]?.[1] ?? "chip"}>{STATUS[req.status]?.[0] ?? req.status}</span>{req.result && <span className="small muted">{req.result}</span>}</div>
      )}
    </div>
  );
}
