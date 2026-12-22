import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { timeAgo } from "../format";
import { Sheet, useUi } from "../components/ui";
import { useAgents } from "../data";
import { useRefreshSetup, useSetup, type ProviderInfo, type SetupStatus } from "../setup";
import { useOpsStatus } from "./SettingsControl";

// Models and accounts: subscriptions, model providers, GitHub and tool keys in one place.
// Key values go to the host (providers.env) or to Paperclip's encrypted store and are never shown again.

const err = (e: unknown) => (e as Error).message;

function Status({ on, text }: { on: boolean; text?: string }) {
  return <span className={on ? "chip green" : "chip"}>{text ?? (on ? "Connected" : "Not connected")}</span>;
}

/** Saving a provider key recreates Paperclip on the host: show that it is in progress and how it ended. */
function HostProgress() {
  const ops = useOpsStatus(true);
  const queued = (ops.data?.host.queued ?? []).some((q) => q.action === "provider-key");
  const last = (ops.data?.host.results ?? []).find((r) => r.action === "provider-key" || r.action === "models-now" || r.action === "paperclip-restart");
  if (queued) return <div className="note">Saving the key and restarting Paperclip (about a minute). Running agents pause and continue on their own.</div>;
  if (last && Date.now() - Date.parse(last.at) < 10 * 60_000) return <div className={last.ok ? "small muted" : "err"}>{timeAgo(last.at)}: {last.message}</div>;
  return null;
}

export function HostWarning({ setup }: { setup: SetupStatus | undefined }) {
  if (!setup || setup.host.alive) return null;
  return (
    <div className="err">
      <b>The DevAI background service is not running.</b> Console cannot save model keys, make backups or open previews without it.
      Run <span className="mono">devai-local install</span> in a terminal{setup.host.seen ? ` (last seen ${timeAgo(setup.host.seen)})` : ""}.
    </div>
  );
}

export function ModelsSection() {
  const setup = useSetup(true);
  const [sheet, setSheet] = useState<null | { kind: "claude" } | { kind: "chatgpt" } | { kind: "github" } | { kind: "key"; p: ProviderInfo | null }>(null);
  const { toast, confirm } = useUi();
  const refresh = useRefreshSetup();
  const s = setup.data;
  const notReady = (s?.agents ?? []).filter((a) => a.ready === false);

  const removeKey = async (p: ProviderInfo) => {
    if (!(await confirm({ title: `Remove the ${p.name} key?`, text: "Agents on its models stop working until you connect it again or pick other models. Paperclip restarts (about a minute).", ok: "Remove", danger: true }))) return;
    try { await api.del(`/api/provider-keys/${p.env}`); toast("Removing the key"); refresh(); } catch (e) { toast(err(e)); }
  };
  const disconnect = async (what: "claude" | "chatgpt" | "github") => {
    const t = {
      claude: ["Disconnect the Claude subscription?", "Claude agents stop working until you connect it again or pick other models for them."],
      chatgpt: ["Disconnect ChatGPT?", "Codex agents stop working until you sign in again or pick other models for them."],
      github: ["Disconnect GitHub?", "Agents lose access to GitHub; projects stay local."],
    }[what];
    if (!(await confirm({ title: t[0]!, text: t[1]!, ok: "Disconnect", danger: true }))) return;
    try { await api.del(`/api/connections/${what}`); toast(what === "chatgpt" ? "Disconnecting in a few seconds" : "Disconnected"); refresh(); } catch (e) { toast(err(e)); }
  };

  if (setup.isLoading) return <div className="skeleton" />;
  if (!s) return <div className="err">Could not load the status: {err(setup.error)}</div>;
  return (
    <>
      <HostWarning setup={s} />
      {notReady.length > 0 && (
        <div className="note">
          {notReady.length === s.agents.length
            ? <>No agent can work yet. Connect the Claude subscription or a model provider below, then <Link to="/team/models">choose models for the team</Link>.</>
            : <>{notReady.length} of {s.agents.length} agents cannot work ({notReady.slice(0, 3).map((a) => `${a.name}: ${a.reason}`).join("; ")}{notReady.length > 3 ? "…" : ""}). Connect their provider or <Link to="/team/models">choose other models</Link>.</>}
        </div>
      )}

      <section className="card stack">
        <div className="row"><div className="sp"><h2 className="h2 m0">Claude subscription</h2><div className="small muted">Your Claude Pro or Max plan, for agents on Claude models. No per-token cost; agents share the plan's limits with your own Claude use.</div></div><Status on={s.claude.connected} /></div>
        {s.claude.connected && <div className="small muted">Updated {timeAgo(s.claude.updatedAt)}{s.claude.agents.length ? ` · used by ${s.claude.agents.join(", ")}` : " · no agent uses Claude models now"}</div>}
        <div className="row">
          <button className={s.claude.connected ? "btn sm" : "btn sm pri"} onClick={() => setSheet({ kind: "claude" })}>{s.claude.connected ? "Replace token" : "Connect"}</button>
          {s.claude.connected && <button className="btn sm ghost" onClick={() => void disconnect("claude")}>Disconnect</button>}
        </div>
      </section>

      <section className="card stack">
        <div className="row"><div className="sp"><h2 className="h2 m0">ChatGPT subscription <span className="chip amber">experimental</span></h2><div className="small muted">Your ChatGPT Plus or Pro plan, for agents on OpenAI models through Codex. No per-token cost; agents share the plan's limits with your own ChatGPT use.</div></div><Status on={s.chatgpt.connected} text={s.chatgpt.login?.status === "waiting" ? "Signing in" : undefined} /></div>
        {s.chatgpt.connected && <div className="small muted">{s.chatgpt.agents.length ? `Used by ${s.chatgpt.agents.join(", ")}` : "No agent uses ChatGPT models now"}</div>}
        <div className="row">
          {!s.chatgpt.connected && <button className="btn sm pri" onClick={() => setSheet({ kind: "chatgpt" })}>{s.chatgpt.login?.status === "waiting" ? "Continue sign-in" : "Connect"}</button>}
          {s.chatgpt.connected && <button className="btn sm ghost" onClick={() => void disconnect("chatgpt")}>Disconnect</button>}
        </div>
      </section>

      <section className="card stack">
        <div><h2 className="h2 m0">Model providers</h2><div className="small muted">API keys, paid per token by the provider. One is enough; OpenRouter gives access to models of every major lab with a single key.{s.catalog.free ? " Free OpenCode Zen models work without any key." : ""}</div></div>
        <HostProgress />
        <div className="ptiles">
          {s.providers.map((p) => (
            <div key={p.id} className={p.connected ? "ptile on" : "ptile"}>
              <div className="row g6"><b className="sp">{p.name}</b>{p.recommended && !p.connected && <span className="chip blue">Recommended</span>}{p.connected && <Status on />}</div>
              {p.note && <div className="small muted">{p.note}</div>}
              <div className="row" style={{ gap: 6, marginTop: "auto" }}>
                <button className="btn sm" onClick={() => setSheet({ kind: "key", p })}>{p.connected ? "Replace" : "Add key"}</button>
                {p.connected && <button className="btn sm ghost" onClick={() => void removeKey(p)}>Remove</button>}
                <span className="sp" />
                <a className="small" href={p.url} target="_blank" rel="noreferrer">Get a key ↗</a>
              </div>
            </div>
          ))}
        </div>
        {s.otherKeys.length > 0 && <div className="small muted">Other keys: {s.otherKeys.map((k) => <span key={k} className="mono" style={{ marginRight: 8 }}>{k}</span>)}</div>}
        <div className="row"><button className="btn sm ghost" onClick={() => setSheet({ kind: "key", p: null })}>Another provider…</button><span className="sp" /><Link className="btn sm" to="/team/models">Choose models for the team ›</Link></div>
      </section>

      <section className="card stack">
        <div className="row"><div className="sp"><h2 className="h2 m0">GitHub</h2><div className="small muted">Agents keep every project in a private repository and push their work. Optional: without it projects stay on this computer.</div></div><Status on={s.github.connected} /></div>
        {s.github.connected && <div className="small muted">Owner {s.github.owner ?? "not set"} · {s.github.agentIds.length ? `${s.github.agentIds.length} agents have access` : "no agent has access"}</div>}
        <div className="row">
          <button className={s.github.connected ? "btn sm" : "btn sm pri"} onClick={() => setSheet({ kind: "github" })}>{s.github.connected ? "Change" : "Connect"}</button>
          {s.github.connected && <button className="btn sm ghost" onClick={() => void disconnect("github")}>Disconnect</button>}
        </div>
      </section>

      <SearchSection s={s} />

      <section className="card stack">
        <div><h2 className="h2 m0">Tools</h2><div className="small muted">Optional services agents use for research and content.</div></div>
        {s.tools.map((p) => (
          <div key={p.id} className="li">
            <div style={{ flex: 1, minWidth: 200 }}><b>{p.name}</b><div className="small muted">{p.note}</div></div>
            {p.connected && <Status on />}
            <button className="btn sm" onClick={() => setSheet({ kind: "key", p })}>{p.connected ? "Replace" : "Add key"}</button>
            {p.connected && <button className="btn sm ghost" onClick={() => void removeKey(p)}>Remove</button>}
            <a className="small" href={p.url} target="_blank" rel="noreferrer">Get a key ↗</a>
          </div>
        ))}
        <div className="small muted">Keys for anything else an agent needs (Stripe, a mail service…) are in <Link to="/settings/keys">Settings → Agent keys</Link>.</div>
      </section>

      {sheet?.kind === "claude" && <ClaudeSheet onClose={() => setSheet(null)} />}
      {sheet?.kind === "chatgpt" && <ChatgptSheet setup={s} onClose={() => setSheet(null)} />}
      {sheet?.kind === "github" && <GithubSheet setup={s} onClose={() => setSheet(null)} />}
      {sheet?.kind === "key" && <ProviderSheet p={sheet.p} onClose={() => setSheet(null)} />}
    </>
  );
}

/** How agents search the web: the built-in search of Claude Code and Codex where the board allows it, DevAI search otherwise. */
function SearchSection({ s }: { s: SetupStatus }) {
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const [busy, setBusy] = useState(false);
  const deepseek = s.providers.find((p) => p.id === "deepseek")?.connected ?? false;
  const tavily = s.tools.find((p) => p.id === "tavily")?.connected ?? false;
  const devaiAgents = s.agents.filter((a) => a.search === "devai").map((a) => a.name);
  const ref = useRef<HTMLElement>(null);
  // Opened from an agent's "web:" link (Team → Models): bring this section into view.
  useEffect(() => { if (window.location.hash === "#search") ref.current?.scrollIntoView({ block: "start" }); }, []);
  const set = async (patch: { claude?: boolean; codex?: boolean }) => {
    setBusy(true);
    try {
      const r = await api.put<{ updated: string[] }>("/api/connections/search", patch);
      toast(r.updated.length ? `Updated: ${r.updated.join(", ")}` : "Saved");
      refresh();
    } catch (e) { toast(err(e)); } finally { setBusy(false); }
  };
  const claudeCost = s.claude.connected ? "Included in your Claude plan: searches count toward its limits." : s.search.anthropicKey ? "Claude agents run on your Anthropic key: Anthropic bills about $10 per 1,000 searches plus tokens." : "Applies once Claude agents are connected.";
  const engine = (label: string, on: boolean, note: string, agents: string[], key: "claude" | "codex") => (
    <label className="li" style={{ cursor: "pointer", alignItems: "flex-start", flexWrap: "nowrap", fontWeight: 400, margin: 0 }}>
      <input type="checkbox" style={{ width: "auto", marginTop: 3 }} checked={on} disabled={busy} onChange={(e) => void set({ [key]: e.target.checked })} />
      <span style={{ flex: 1 }}><b>{label}</b><div className="small muted">{note}{agents.length ? ` Agents: ${agents.join(", ")}.` : ""}</div></span>
    </label>
  );
  return (
    <section className="card stack" id="search" ref={ref}>
      <div><h2 className="h2 m0">Web search</h2><div className="small muted">Claude and ChatGPT agents can use the search built into their engines. Agents on API-key models (DeepSeek, Gemini, OpenRouter and others) use DevAI search: the models' own search tools do not work inside an agent.</div></div>
      <div>
        {engine("Claude agents use Claude's own search", s.search.claude, claudeCost, s.claude.agents, "claude")}
        {engine("Codex agents use ChatGPT's own search", s.search.codex, s.chatgpt.connected ? "Included in your ChatGPT plan: searches count toward its limits." : "Applies once ChatGPT is connected.", s.chatgpt.agents, "codex")}
      </div>
      <div className="small">
        <b>DevAI search</b>{devaiAgents.length ? <span className="muted"> · {devaiAgents.join(", ")}</span> : null}
        <div className="muted">Tries services in turn and moves on when one fails or reaches its limit: You.com and Exa (free, a shared daily limit), DeepSeek Search {deepseek ? "(your DeepSeek key, about $0.75 per 1,000 searches)" : "(add a DeepSeek key above to enable it)"}, Tavily {tavily ? "(your key)" : "(optional key below)"}. It is also the fallback when a built-in search is off or fails.</div>
      </div>
    </section>
  );
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

// One screen: the sign-in starts with the window (the host job runs `claude setup-token` and shows its link), the board
// signs in on claude.com and pastes the code Claude shows; a pasted code is sent at once. A token made with
// `claude setup-token` elsewhere can be pasted instead. Closing the window stops an unfinished sign-in.
export function ClaudeSheet({ onClose }: { onClose: () => void }) {
  const setup = useSetup(true);
  const login = setup.data?.claude.login ?? null;
  const connected = setup.data?.claude.connected ?? false;
  const [mode, setMode] = useState<"signin" | "token">("signin");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const started = useRef(false);
  const finished = useRef(false);
  const wasConnected = useRef<boolean | null>(null);
  const start = async () => {
    started.current = true;
    setCode("");
    try { await api.post("/api/connections/claude/login"); refresh(); } catch (e) { toast(err(e)); }
  };
  useEffect(() => {
    if (!setup.data || started.current) return;
    if (!login || login.status === "failed") void start();
    else started.current = true;
  }, [setup.data]); // eslint-disable-line react-hooks/exhaustive-deps -- start once, when the status is known
  const done = (text: string) => { finished.current = true; toast(text); onClose(); };
  useEffect(() => {
    if (wasConnected.current === false && connected) done("Claude connected; choose Claude models for agents in Team → Models");
    if (setup.data) wasConnected.current = connected;
  }, [connected, setup.data]); // eslint-disable-line react-hooks/exhaustive-deps -- react to the connection only
  const close = () => {
    if (started.current && !finished.current) void api.post("/api/connections/claude/cancel").catch(() => undefined).then(refresh);
    onClose();
  };
  const sendCode = async (value: string) => {
    setBusy(true);
    try {
      const r = await api.post<{ connected?: boolean }>("/api/connections/claude/code", { code: value });
      if (r.connected) done("Claude connected; choose Claude models for agents in Team → Models");
      else refresh();
    } catch (e) { toast(err(e)); } finally { setBusy(false); }
  };
  const saveToken = async () => {
    setBusy(true);
    try {
      const r = await api.put<{ agents: number }>("/api/connections/claude", { token });
      done(r.agents ? `Claude connected for ${r.agents} agents` : "Claude connected; choose Claude models for agents in Team → Models");
    } catch (e) { toast(err(e)); } finally { setBusy(false); }
  };
  // A whole code (or a token) pasted into the field is sent right away.
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const v = e.clipboardData.getData("text").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9_-]{20,}#[A-Za-z0-9_-]{8,}$/.test(v) && !v.startsWith("sk-ant-")) return;
    e.preventDefault();
    setCode(v);
    void sendCode(v);
  };
  const checking = login?.status === "checking" || busy;
  const failed = login?.status === "failed";
  return (
    <Sheet title="Connect the Claude subscription" onClose={close}>
      {mode === "signin" ? (
        <>
          <div className="small muted">Uses your Claude Pro or Max plan. Nothing needs to be installed.</div>
          <div className="stack">
            <div className="small"><b>1.</b> Sign in with the Claude account that has the plan.</div>
            <div>
              {login?.url && !failed
                ? <a className="btn pri" href={login.url} target="_blank" rel="noreferrer">Sign in with Claude ↗</a>
                : failed
                  ? <button className="btn pri" onClick={() => void start()}>Try again</button>
                  : <button className="btn pri" disabled>Preparing the sign-in…</button>}
            </div>
            {!login?.url && !failed && <div key="preparing" className="small muted">Usually a few seconds; up to a minute right after DevAI starts.</div>}
            {failed && <div key={login?.message} className="err small">{login?.message}</div>}
            <div className="small"><b>2.</b> Claude then shows a code: copy it and paste it here.</div>
            <div className="row nowrap">
              <input className="fill" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} onPaste={onPaste} placeholder="Paste the code from Claude" aria-label="Code from Claude" disabled={!login?.url || failed || checking} />
              <button className="btn" disabled={!login?.url || failed || checking || code.trim().length < 10} onClick={() => void sendCode(code.trim())}>Connect</button>
            </div>
            {login?.url && !failed && (
              <div key={checking ? "checking" : "waiting"} className="small muted">
                {checking ? "Checking the code with Claude…" : login.message ?? (login.expiresAt ? `The sign-in works until ${hhmm(login.expiresAt)}.` : "")}
              </div>
            )}
          </div>
          <div className="row"><button className="linkbtn small" onClick={() => setMode("token")}>I have a token from claude setup-token</button><span className="sp" /><button className="btn" onClick={close}>Cancel</button></div>
        </>
      ) : (
        <>
          <div className="small">Paste the token that <span className="mono">claude setup-token</span> printed on a computer with <a href="https://docs.claude.com/en/docs/claude-code/setup" target="_blank" rel="noreferrer">Claude Code</a> (it starts with <span className="mono">sk-ant-</span>).</div>
          <input type="password" autoComplete="off" autoFocus value={token} onChange={(e) => setToken(e.target.value)} placeholder="sk-ant-…" aria-label="Claude token" />
          <div className="row"><button className="linkbtn small" onClick={() => setMode("signin")}>Sign in from here instead</button><span className="sp" /><button className="btn" onClick={close}>Cancel</button><button className="btn pri" disabled={busy || !token.trim()} onClick={() => void saveToken()}>Connect</button></div>
        </>
      )}
      <div className="small muted">The token is valid for a year and is stored encrypted. Only agents on Claude models receive it.</div>
    </Sheet>
  );
}

// The same one-screen flow for ChatGPT: the device sign-in starts with the window; the board opens the OpenAI page,
// enters the one-time code shown here, and the window notices the sign-in by itself.
export function ChatgptSheet({ setup: initial, onClose }: { setup: SetupStatus; onClose: () => void }) {
  const live = useSetup(true);
  const setup = live.data ?? initial;
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const login = setup.chatgpt.login;
  const started = useRef(false);
  const finished = useRef(false);
  const wasConnected = useRef(setup.chatgpt.connected);
  const start = async () => {
    started.current = true;
    try { await api.post("/api/connections/chatgpt"); refresh(); } catch (e) { toast(err(e)); }
  };
  useEffect(() => {
    if (started.current) return;
    if (!login || login.status === "failed") void start();
    else started.current = true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- start once, with the window
  useEffect(() => {
    if (setup.chatgpt.connected && !wasConnected.current) { finished.current = true; toast("ChatGPT connected; choose ChatGPT models for agents in Team → Models"); onClose(); }
    wasConnected.current = setup.chatgpt.connected;
  }, [setup.chatgpt.connected]); // eslint-disable-line react-hooks/exhaustive-deps -- react to the connection only
  const close = () => {
    if (started.current && !finished.current) void api.post("/api/connections/chatgpt/cancel").catch(() => undefined).then(refresh);
    onClose();
  };
  const failed = login?.status === "failed";
  const ready = !!(login?.code && login.url) && !failed;
  return (
    <Sheet title="Connect the ChatGPT subscription" onClose={close}>
      <div className="note small">Experimental: Codex agents are new in DevAI. If something does not work, please report it.</div>
      <div className="stack">
        <div className="small"><b>1.</b> Open the OpenAI sign-in and sign in with your ChatGPT Plus or Pro account.</div>
        <div>
          {ready
            ? <a className="btn pri" href={login!.url!} target="_blank" rel="noreferrer">Open the ChatGPT sign-in ↗</a>
            : failed
              ? <button className="btn pri" onClick={() => void start()}>Try again</button>
              : <button className="btn pri" disabled>Getting a code from OpenAI…</button>}
        </div>
        {failed && <div key={login?.message} className="err small">{login?.message}</div>}
        <div className="small"><b>2.</b> Enter this code there:</div>
        <div className="row">
          <span key={login?.code ?? "none"} className="mono" style={{ fontSize: 26, letterSpacing: 2, color: ready ? "var(--ink)" : "var(--muted)" }}>{ready ? login!.code : "––––-––––"}</span>
          {ready && <button className="btn sm" onClick={() => void navigator.clipboard.writeText(login!.code!).then(() => toast("Code copied"))}>Copy</button>}
        </div>
        {ready && <div key="waiting" className="small muted">This window closes by itself after the sign-in{login?.expiresAt ? `; the code works until ${hhmm(login.expiresAt)}` : ""}.</div>}
      </div>
      <div className="row"><span className="sp" /><button className="btn" onClick={close}>Cancel</button></div>
    </Sheet>
  );
}

export function ProviderSheet({ p, onClose }: { p: ProviderInfo | null; onClose: () => void }) {
  const [name, setName] = useState(p?.env ?? "");
  const [value, setValue] = useState("");
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const valid = /^[A-Z][A-Z0-9_]*_(API_KEY|ACCESS_KEY)$/.test(name);
  const save = async () => {
    try { await api.post("/api/provider-keys", { name, value }); toast("Saving the key: Paperclip restarts, models appear in about a minute"); refresh(); onClose(); } catch (e) { toast(err(e)); }
  };
  return (
    <Sheet title={p ? `${p.name} key` : "Another provider"} onClose={onClose}>
      {p ? <div className="small">Create a key at <a href={p.url} target="_blank" rel="noreferrer">{new URL(p.url).hostname}</a> and paste it here.{p.note ? ` ${p.note}.` : ""}</div> : (
        <>
          <div className="small">Any provider OpenCode supports: enter the variable it reads its key from (see <a href="https://opencode.ai/docs/providers/" target="_blank" rel="noreferrer">the provider list</a>).</div>
          <input className="mono" placeholder="PROVIDER_API_KEY" value={name} onChange={(e) => setName(e.target.value.toUpperCase().trim())} aria-label="Variable name" />
          {name && !valid && <div className="small err">The name must end with _API_KEY or _ACCESS_KEY</div>}
        </>
      )}
      <input type="password" autoComplete="off" autoFocus={!!p} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Paste the key" aria-label="Key" />
      <div className="small muted">Saving restarts Paperclip (about a minute); running agents continue on their own. The key is stored on this computer only.</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!valid || !value.trim()} onClick={() => void save()}>Save</button></div>
    </Sheet>
  );
}

export function GithubSheet({ setup, onClose }: { setup: SetupStatus; onClose: () => void }) {
  const { data: agents = [] } = useAgents();
  const [token, setToken] = useState("");
  const [owner, setOwner] = useState(setup.github.owner ?? "");
  // By default the CTO and engineers push, as the company playbook describes.
  const [ids, setIds] = useState<string[]>(setup.github.connected ? setup.github.agentIds : agents.filter((a) => ["cto", "engineer"].includes(a.role ?? "")).map((a) => a.id));
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put<{ owner: string | null }>("/api/connections/github", { token, owner, agentIds: ids });
      toast(`GitHub connected${r.owner ? `: repositories go to ${r.owner}` : ""}`);
      refresh(); onClose();
    } catch (e) { toast(err(e)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="GitHub" onClose={onClose}>
      <div className="small">
        Create a token at <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">github.com → Settings → Developer settings</a>: a fine-grained token with access to all repositories and the permissions Administration, Contents and Pull requests (read and write), or a classic token with the <span className="mono">repo</span> scope.
      </div>
      <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={setup.github.connected ? "New token (leave empty to keep the current one)" : "github_pat_… or ghp_…"} aria-label="GitHub token" />
      <label className="small" htmlFor="gho">Owner of new repositories: your user name or an organization (empty: the token's user)</label>
      <input id="gho" value={owner} onChange={(e) => setOwner(e.target.value.trim())} placeholder="user-or-org" />
      <div className="small">Agents with access</div>
      <div className="row g6">
        {agents.map((a) => {
          const on = ids.includes(a.id);
          return <button key={a.id} type="button" className={on ? "pill on" : "pill"} onClick={() => setIds(on ? ids.filter((x) => x !== a.id) : [...ids, a.id])}>{a.name}</button>;
        })}
      </div>
      <div className="small muted">New repositories are private. Making one public, deleting or transferring it always needs your approval.</div>
      <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || (!setup.github.connected && !token.trim())} onClick={() => void save()}>{setup.github.connected ? "Save" : "Connect"}</button></div>
    </Sheet>
  );
}
