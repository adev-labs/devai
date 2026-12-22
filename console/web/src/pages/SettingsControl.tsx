import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { timeAgo } from "../format";
import { Sheet, useUi } from "../components/ui";
import { useAgents } from "../data";

// Settings that used to require a shell on the server: agent and model keys, the Paperclip restart,
// the preview password and addresses. Console never shows key values.

interface Binding { agentId: string; agentName: string; env: string }
interface KeyRow { id: string; name: string; key: string; description: string | null; version: number; updatedAt: string; bindings: Binding[] }
interface KeysData { secrets: KeyRow[]; providers: { names: string[]; updatedAt: string | null } }
interface HostResult { action: string; ok: boolean; message: string; at: string }
interface OpsStatus { host: { queued: { action: string; at: number }[]; results: HostResult[]; stuck: boolean }; previews: { projectId: string; projectName: string | null; url: string; port: number; status: string }[] }

const ENV_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const err = (e: unknown) => (e as Error).message;

export function useOpsStatus(poll = false) {
  return useQuery({ queryKey: ["ops", "status"], queryFn: () => api.get<OpsStatus>("/api/ops/status"), refetchInterval: poll ? 5_000 : 30_000 });
}

function AgentPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { data: agents = [] } = useAgents();
  return (
    <div className="row g6">
      {agents.map((a) => {
        const on = value.includes(a.id);
        return <button key={a.id} type="button" className={on ? "pill on" : "pill"} onClick={() => onChange(on ? value.filter((x) => x !== a.id) : [...value, a.id])}>{a.name}</button>;
      })}
    </div>
  );
}

export function KeysSection() {
  const keys = useQuery({ queryKey: ["keys"], queryFn: () => api.get<KeysData>("/api/keys") });
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const [sheet, setSheet] = useState<null | { kind: "add" } | { kind: "rotate"; k: KeyRow } | { kind: "bind"; k: KeyRow } >(null);
  const reload = () => { void qc.invalidateQueries({ queryKey: ["keys"] }); void qc.invalidateQueries({ queryKey: ["ops"] }); };
  const remove = async (k: KeyRow) => {
    if (!(await confirm({ title: `Delete the key "${k.name}"?`, text: "The value is permanently deleted from the store.", ok: "Delete", danger: true }))) return;
    try { await api.del(`/api/keys/${k.id}`); toast("Key deleted"); reload(); } catch (e) { toast(err(e)); }
  };
  const reqs = useQuery({ queryKey: ["requests"], queryFn: () => api.get<{ pending: { id: string; kind: string }[] }>("/api/requests") });
  const pendingSecrets = (reqs.data?.pending ?? []).filter((r) => r.kind === "secret").length;

  return (
    <>
      {pendingSecrets > 0 && <Link to="/inbox" className="note" style={{ display: "block" }}>Agents are waiting for keys: {pendingSecrets}. Enter them in "Waiting for me" ›</Link>}
      <section className="card list">
        <div className="row lhead">
          <div className="sp"><b>Agent keys</b><div className="small muted">Stripe, mail, any service API: the agent gets the key as an environment variable</div></div>
          <button className="btn sm pri" onClick={() => setSheet({ kind: "add" })}>Add</button>
        </div>
        {(keys.data?.secrets ?? []).map((k) => (
          <div key={k.id} className="li" style={{ alignItems: "flex-start" }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <b>{k.name}</b>
              <div className="small muted">version {k.version} · updated {timeAgo(k.updatedAt)}{k.description ? ` · ${k.description}` : ""}</div>
              <div className="row" style={{ gap: 4, marginTop: 4 }}>
                {k.bindings.length
                  ? k.bindings.map((b) => <span key={b.agentId + b.env} className="chip">{b.agentName} · <span className="mono">{b.env}</span></span>)
                  : <span className="small muted">not given to anyone</span>}
              </div>
            </div>
            <div className="row g6">
              <button className="btn sm" onClick={() => setSheet({ kind: "rotate", k })}>Replace</button>
              <button className="btn sm" onClick={() => setSheet({ kind: "bind", k })}>Access</button>
              {!k.bindings.length && <button className="btn sm ghost" onClick={() => void remove(k)}>Delete</button>}
            </div>
          </div>
        ))}
        {keys.isLoading && <div className="skeleton" style={{ margin: 12 }} />}
        {keys.data && !keys.data.secrets.length && <div className="empty">No keys.</div>}
      </section>

      <div className="small muted">Model providers, the Claude subscription and GitHub are in <Link to="/settings/models">Models and accounts</Link>.</div>

      {sheet?.kind === "add" && <AddKey onClose={() => setSheet(null)} onDone={reload} />}
      {sheet?.kind === "rotate" && <RotateKey k={sheet.k} onClose={() => setSheet(null)} onDone={reload} />}
      {sheet?.kind === "bind" && <BindKey k={sheet.k} onClose={() => setSheet(null)} onDone={reload} />}
    </>
  );
}

function AddKey({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [description, setDescription] = useState("");
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const { toast } = useUi();
  const k = key.trim().toUpperCase();
  const ok = ENV_RE.test(k) && value.trim() && name.trim();
  const save = async () => {
    try {
      await api.post("/api/keys", { name, key: k, value, description, agentIds });
      toast(agentIds.length ? "Key saved; agents get it from their next run" : "Key saved");
      onDone(); onClose();
    } catch (e) { toast(err(e)); }
  };
  return (
    <Sheet title="New key" onClose={onClose}>
      <label className="small" htmlFor="kn">Name</label>
      <input id="kn" placeholder="Stripe, test mode" value={name} onChange={(e) => setName(e.target.value)} />
      <label className="small" htmlFor="kk">Environment variable</label>
      <input id="kk" className="mono" placeholder="STRIPE_API_KEY" value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} autoCapitalize="characters" />
      {key && !ENV_RE.test(k) && <div className="small err">Uppercase Latin letters, digits and _, for example STRIPE_API_KEY</div>}
      <label className="small" htmlFor="kv">Value</label>
      <input id="kv" type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Paste the key" />
      <label className="small" htmlFor="kd">Purpose (agents see it in the description)</label>
      <input id="kd" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="test payments for the shop" />
      <div className="small">Give it to</div>
      <AgentPicker value={agentIds} onChange={setAgentIds} />
      <div className="small muted">The value goes straight to Paperclip's encrypted store and is never shown again.</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!ok} onClick={() => void save()}>Save</button></div>
    </Sheet>
  );
}

function RotateKey({ k, onClose, onDone }: { k: KeyRow; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState("");
  const { toast } = useUi();
  const save = async () => {
    try { await api.post(`/api/keys/${k.id}/rotate`, { value }); toast("Key replaced; agents get it from their next run"); onDone(); onClose(); } catch (e) { toast(err(e)); }
  };
  return (
    <Sheet title={`Replace: ${k.name}`} onClose={onClose}>
      <input type="password" autoComplete="off" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="New value" />
      <div className="small muted">The old value stays in the store's version history. If the key leaked, revoke it at the service too.</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!value.trim()} onClick={() => void save()}>Save</button></div>
    </Sheet>
  );
}

function BindKey({ k, onClose, onDone }: { k: KeyRow; onClose: () => void; onDone: () => void }) {
  const [env, setEnv] = useState(k.bindings[0]?.env ?? k.key.toUpperCase().replace(/_[0-9A-F]{8}$/, ""));
  const [agentIds, setAgentIds] = useState(k.bindings.map((b) => b.agentId));
  const { toast } = useUi();
  const save = async () => {
    try { await api.put(`/api/keys/${k.id}/bindings`, { env, agentIds }); toast("Access saved; applies from the agents' next run"); onDone(); onClose(); } catch (e) { toast(err(e)); }
  };
  return (
    <Sheet title={`Access: ${k.name}`} onClose={onClose}>
      <label className="small" htmlFor="be">Environment variable</label>
      <input id="be" className="mono" value={env} onChange={(e) => setEnv(e.target.value.toUpperCase())} />
      <AgentPicker value={agentIds} onChange={setAgentIds} />
      <div className="small muted">Only the checked agents get the key. Removing access does not delete the key.</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!ENV_RE.test(env)} onClick={() => void save()}>Save</button></div>
    </Sheet>
  );
}

/** Settings → System: Paperclip restart and the state of host requests (devai-local ops). */
export function HostSection() {
  const ops = useOpsStatus(true);
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  const restart = async () => {
    if (!(await confirm({ title: "Restart Paperclip?", text: "The container is recreated (~1 min). Running agent runs are interrupted and Paperclip resumes them after start. Use it if the server hangs or does not see a new key.", ok: "Restart" }))) return;
    await api.post("/api/ops/restart-paperclip");
    toast("The restart begins within a few seconds");
    void qc.invalidateQueries({ queryKey: ["ops"] });
  };
  const h = ops.data?.host;
  return (
    <section className="card list">
      <div className="row lhead">
        <div className="sp"><b>System</b><div className="small muted">restart and requests to the host (the DevAI background service runs them within seconds)</div></div>
        <button className="btn sm" onClick={() => void restart()}>Restart Paperclip</button>
      </div>
      {h?.stuck && <div className="note small" style={{ marginBottom: 8 }}>Requests have not run for over 3 minutes: the host background job is not running. In a terminal: <span className="mono">devai-local install</span> (or once: <span className="mono">devai-local ops</span>).</div>}
      {(h?.queued ?? []).map((q, i) => <div key={i} className="li small"><span className="sp">{q.action}</span><span className="muted">queued</span></div>)}
      {(h?.results ?? []).slice(0, 8).map((r, i) => (
        <div key={i} className="li small"><span className="muted" style={{ flex: "0 0 auto" }}>{timeAgo(r.at)}</span><span style={{ flex: 1 }} className={r.ok ? "" : "err"}>{r.message}</span></div>
      ))}
      {h && !h.queued.length && !h.results.length && <div className="small muted" style={{ padding: "4px 0 10px" }}>No requests yet.</div>}
    </section>
  );
}

export function PreviewsSection() {
  const ops = useOpsStatus();
  const [pw, setPw] = useState("");
  const { toast } = useUi();
  const save = async () => {
    try { await api.post("/api/ops/preview-password", { password: pw }); setPw(""); toast("The password changes within a few seconds"); } catch (e) { toast(err(e)); }
  };
  const list = ops.data?.previews ?? [];
  return (
    <>
      <section className="card list">
        <div className="lhead"><b>Addresses</b><div className="small muted">an agent starts a preview itself: devai preview ensure; one address per project</div></div>
        {list.map((p) => {
          const running = ["running", "healthy", "starting"].includes(p.status);
          return (
            <div key={p.projectId} className="li">
              <span className="dot" style={{ background: running ? "var(--ok)" : "#98A2B3" }} />
              <div className="fill">
                <a href={p.url} target="_blank" rel="noreferrer">{p.url.replace(/^https:\/\//, "")}</a>
                <div className="small muted">{p.projectName ?? "project deleted"} · port {p.port} · {running ? "running" : "stopped"}</div>
              </div>
              {p.projectName && <Link className="btn sm" to={`/projects/${p.projectId}`}>Project</Link>}
            </div>
          );
        })}
        {ops.data && !list.length && <div className="empty">No previews yet.</div>}
      </section>
      <section className="card stack s8">
        <b>Shared preview password</b>
        <div className="small muted">Preview addresses are password-protected (user <span className="mono">board</span>). Console stores only the hash, so the old password cannot be shown here, only replaced.</div>
        <input type="password" autoComplete="new-password" placeholder="New password (10+ characters)" value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="btn pri start" disabled={pw.length < 10} onClick={() => void save()}>Change password</button>
      </section>
    </>
  );
}
