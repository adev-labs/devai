import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, pc } from "../api";
import { agentColor, agentInitials, money, subscriptionOf } from "../agents";
import { Shell } from "../components/Shell";
import { fileSize, shortTime, timeAgo } from "../format";
import { Dropdown, useUi } from "../components/ui";
import { useChats } from "../chats";
import { useAgents, useCompanyId, useIssues, useProjects } from "../data";
import { enablePush, pushState } from "../push";
import { actionLabel, SERVICE_ACTIONS } from "../activity";
import { HostSection, KeysSection, PreviewsSection } from "./SettingsControl";
import { ModelsSection } from "./Connections";

const SECTIONS: [string, string, string][] = [
  ["models", "Models and accounts", "Claude subscription, model providers, GitHub, tool keys"],
  ["keys", "Agent keys", "keys for other services agents use, and who gets them"],
  ["notify", "Notifications", "push to phone and desktop: what to send"],
  ["log", "Activity log", "who did what: agents and you"],
  ["system", "System", "Paperclip restart, backups, host requests"],
  ["security", "Sign-in security", "Console password, active sessions"],
  ["previews", "Previews", "project addresses and the shared password"],
  ["budgets", "Company and budgets", "company limit and agent limits"],
];

export function Settings() {
  const { section } = useParams();
  const nav = useNavigate();
  const cur = SECTIONS.find(([k]) => k === section);
  if (!cur) {
    return (
      <Shell title="Settings" subtitle="company and system">
        <div className="content">
          <div className="grid2">
            {SECTIONS.map(([k, t, d]) => (
              <Link key={k} to={`/settings/${k}`} className="card clickcard"><h2 className="h2">{t}</h2><div className="small muted">{d}</div></Link>
            ))}
          </div>
        </div>
      </Shell>
    );
  }
  return (
    <Shell title={cur[1]} subtitle="settings">
      <div className="content" style={{ maxWidth: 820 }}>
        <button className="btn sm ghost start" onClick={() => nav("/settings")}>← Settings</button>
        {section === "models" && <ModelsSection />}
        {section === "keys" && <KeysSection />}
        {section === "notify" && <Notify />}
        {section === "log" && <Log />}
        {section === "system" && <System />}
        {section === "security" && <Security />}
        {section === "previews" && <PreviewsSection />}
        {section === "budgets" && <Budgets />}
      </div>
    </Shell>
  );
}

function Notify() {
  const [state, setState] = useState<string>("…");
  const prefs = useQuery({ queryKey: ["meta", "prefs"], queryFn: () => api.get<Record<string, unknown>>("/api/meta/prefs") });
  const notify = (prefs.data?.notify ?? {}) as Record<string, boolean>;
  const qc = useQueryClient();
  const { toast } = useUi();
  useEffect(() => { void pushState().then(setState); }, []);
  const set = async (k: string, v: boolean) => {
    await api.put("/api/meta/prefs/notify", { value: { ...notify, [k]: v } });
    void qc.invalidateQueries({ queryKey: ["meta", "prefs"] });
  };
  const rows: [string, string][] = [["chats", "Agent reply in chat"], ["approvals", "Approval needed"], ["questions", "Agent questions"], ["alerts", "Errors, stuck issues, budget"]];
  return (
    <>
      <section className="card stack">
        <b>Push on this device</b>
        <div className="small muted">{state === "granted" ? "On." : state === "denied" ? "Blocked in the browser settings: allow notifications for this address." : state === "unsupported" ? "This browser does not support push. On iPhone, first add Console to the Home Screen (Share → Add to Home Screen) and open it from there." : "Not on yet."}</div>
        <div className="row">
          {state !== "granted" && state !== "unsupported" && <button className="btn pri" onClick={async () => { try { await enablePush(); setState(await pushState()); toast("Notifications on"); } catch (e) { toast(`Failed: ${(e as Error).message}`); } }}>Turn on notifications</button>}
          {state === "granted" && <button className="btn" onClick={() => void api.post("/api/push/test").then((r) => toast((r as { sent: number }).sent ? "Test notification sent" : "No subscriptions: turn notifications on again"))}>Send a test</button>}
        </div>
      </section>
      <section className="card list">
        {rows.map(([k, l]) => (
          <div key={k} className="li"><span className="sp">{l}</span>
            <button className={notify[k] === false ? "btn sm" : "btn sm ok"} onClick={() => void set(k, notify[k] === false)}>{notify[k] === false ? "Off" : "On"}</button></div>
        ))}
      </section>
      <div className="small muted">Quiet hours are not available yet.</div>
    </>
  );
}

interface Activity { id: string; actorType: string; agentId: string | null; action: string; entityType: string; entityId: string; details: Record<string, unknown> | null; createdAt: string }

function Log() {
  const cid = useCompanyId();
  const { data: agents = [] } = useAgents();
  const { data: issues = [] } = useIssues();
  const [who, setWho] = useState("all");
  const [q, setQ] = useState("");
  const [service, setService] = useState(false);
  // 200 entries load in ~0.3 s; more behind a button (the log is refetched on every event).
  const [limit, setLimit] = useState(200);
  const chats = useChats();
  const { data: projects = [] } = useProjects();
  const chatAgent = new Map((chats.data ?? []).map((c) => [c.id, c.conversationAgentId ?? ""]));
  const log = useQuery({ queryKey: ["activity", "log", cid, who, limit], queryFn: () => pc.get<Activity[]>(`/companies/${cid}/activity?limit=${limit}${who !== "all" && who !== "me" ? `&agentId=${who}` : ""}`), enabled: !!cid });
  // Paperclip does not put the title into deletion events: take it from the creation event of the same object.
  const created = new Map((log.data ?? []).filter((e) => e.action === "issue.created" || e.action === "project.created")
    .map((e) => [e.entityId, [e.details?.identifier, e.details?.title ?? e.details?.name].filter((x) => typeof x === "string").join(" ")]));
  const subject = (r: Activity) => {
    if (r.entityType === "project") {
      const p = projects.find((x) => x.id === r.entityId);
      if (p) return { text: p.name, href: `/projects/${p.id}` };
      const t = (typeof r.details?.name === "string" ? r.details.name : "") || created.get(r.entityId);
      return t ? { text: `${t} (deleted)`, href: null } : null;
    }
    if (r.entityType === "agent") {
      const a = agents.find((x) => x.id === r.entityId);
      return a ? { text: a.name, href: `/team/${a.id}` } : null;
    }
    if (r.entityType !== "issue") return null;
    const chat = chatAgent.get(r.entityId);
    if (chat) return { text: `chat with ${agents.find((a) => a.id === chat)?.name ?? "an agent"}`, href: `/chats/${chat}` };
    const issue = issues.find((i) => i.id === r.entityId);
    if (issue) return { text: `${issue.identifier} ${issue.title}`, href: `/tasks/${issue.id}` };
    const d = r.details ?? {};
    const t = [d.identifier, d.title ?? d.issueTitle].filter((x) => typeof x === "string").join(" ") || created.get(r.entityId);
    return t ? { text: `${t} (deleted)`, href: null } : null;
  };
  const rows = (log.data ?? []).filter((r) => (service || !SERVICE_ACTIONS.has(r.action)) && (who !== "me" || r.actorType === "user") && (!q || actionLabel(r.action).includes(q.toLowerCase()) || (subject(r)?.text.toLowerCase().includes(q.toLowerCase()) ?? false))).slice(0, limit);
  const whoOpts = [{ value: "all", label: "Everyone" }, { value: "me", label: "Only me" }, ...agents.map((a) => ({ value: a.id, label: a.name }))];
  return (
    <>
      <div className="row">
        <Dropdown label="Who" prefix="Who:" value={who} options={whoOpts} onChange={setWho} />
        <input style={{ maxWidth: 280 }} placeholder="Search by issue or action" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={service ? "pill on" : "pill"} onClick={() => setService(!service)} title="sync, environment locks, read marks">Housekeeping</button>
      </div>
      <section className="card list">
        {rows.map((r) => {
          const a = r.agentId ? agents.find((x) => x.id === r.agentId) : undefined;
          const subj = subject(r);
          const known = actionLabel(r.action) !== r.action;
          return (
            <div key={r.id} className="li nowrap">
              <span className="small muted" style={{ flex: "0 0 52px", whiteSpace: "nowrap" }} title={new Date(r.createdAt).toLocaleString(undefined)}>{shortTime(r.createdAt)}</span>
              {a ? <div className="av s" style={{ background: agentColor(a) }}>{agentInitials(a)}</div> : <div className="av s" style={{ background: "#17181C" }}>{r.actorType === "user" ? "Y" : "P"}</div>}
              <div className="fill">
                <b>{a?.name ?? (r.actorType === "user" ? "You" : "Paperclip")}</b> {known ? actionLabel(r.action) : <span className="mono small muted">{r.action}</span>}
                {subj && <> · {subj.href ? <Link to={subj.href}>{subj.text}</Link> : <span className="muted">{subj.text}</span>}</>}
              </div>
            </div>
          );
        })}
        {log.isLoading && <div className="skeleton" style={{ margin: 12 }} />}
        {!log.isLoading && rows.length === 0 && <div className="empty">Nothing found.</div>}
      </section>
      {limit < 500 && (log.data?.length ?? 0) >= limit && <button className="btn start" onClick={() => setLimit(500)}>Show more</button>}
    </>
  );
}

function System() {
  const sys = useQuery({ queryKey: ["system"], queryFn: () => api.get<{ backups: { name: string; size: number; at: string }[]; backupPending: boolean; adminUrl: string | null; paperclip: { version: string | null; commit: string | null; status: string | null } | null }>("/api/system") });
  const { toast } = useUi();
  return (
    <>
      <section className="card stack s8">
        <b>Paperclip</b>
        <div className="small">{sys.data?.paperclip ? `state: ${sys.data.paperclip.status ?? "—"} · version ${sys.data.paperclip.version ?? "—"}${sys.data.paperclip.commit ? ` (${String(sys.data.paperclip.commit).slice(0, 7)})` : ""}` : "…"}</div>
        {sys.data?.adminUrl && <div className="small">Advanced panel for rare system tasks: <a href={sys.data.adminUrl} target="_blank" rel="noreferrer">{sys.data.adminUrl.replace(/^https?:\/\//, "")}</a></div>}
      </section>
      <HostSection />
      <section className="card list">
        <div className="row lhead"><b className="sp">Backups</b>
          <button className="btn sm" disabled={sys.data?.backupPending} onClick={() => void api.post("/api/system/backup").then(() => { toast("The backup starts in a few seconds"); void sys.refetch(); })}>{sys.data?.backupPending ? "Requested…" : "Back up now"}</button></div>
        {(sys.data?.backups ?? []).slice(0, 14).map((b) => (
          <div key={b.name} className="li"><span className="sp">{new Date(b.at).toLocaleString(undefined)}</span><span className="small muted">{fileSize(b.size)}</span><a className="btn sm" href={`/api/system/backups/${b.name}`} download>Download</a></div>
        ))}
        {sys.data && !sys.data.backups.length && <div className="empty">No backups found.</div>}
        <div className="small muted" style={{ padding: "8px 0" }}>Inside: the database, agent data, stack secrets and Console data. Keep a downloaded file somewhere safe.</div>
      </section>
    </>
  );
}

function Security() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const { toast } = useUi();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => api.get<{ id: string; createdAt: number; lastSeenAt: number; userAgent: string; current: boolean }[]>("/api/auth/sessions") });
  const change = async () => {
    try {
      await api.post("/api/auth/password", { current: cur, next });
      toast("Password changed; other sessions ended");
      setCur(""); setNext("");
      void sessions.refetch();
    } catch (e) {
      toast((e as Error).message === "wrong_password" ? "The current password is wrong" : (e as Error).message === "too_short" ? "The new password must be at least 12 characters" : "Failed");
    }
  };
  const device = (ua: string) => /iPhone|iPad/.test(ua) ? "iPhone / iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = (ua: string) => /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /Firefox\//.test(ua) ? "Firefox" : "";
  return (
    <>
      <section className="card stack">
        <b>Change the Console password</b>
        <input type="password" autoComplete="current-password" placeholder="Current password" value={cur} onChange={(e) => setCur(e.target.value)} />
        <input type="password" autoComplete="new-password" placeholder="New password (12+ characters)" value={next} onChange={(e) => setNext(e.target.value)} />
        <button className="btn pri start" disabled={!cur || next.length < 12} onClick={() => void change()}>Change</button>
        <div className="small muted">After the change, only the new password works; the one set during setup no longer does.</div>
      </section>
      <section className="card list">
        <div className="lhead"><b>Active sessions</b></div>
        {(sessions.data ?? []).map((s) => (
          <div key={s.id} className="li"><span className="sp">{device(s.userAgent)} {browser(s.userAgent)} · {timeAgo(new Date(s.lastSeenAt).toISOString())}</span>
            {s.current ? <span className="chip green">this device</span> : <button className="btn sm" onClick={() => void api.del(`/api/auth/sessions/${s.id}`).then(() => { toast("Session ended"); void sessions.refetch(); })}>Log out</button>}
          </div>
        ))}
      </section>
    </>
  );
}

function Budgets() {
  const { data: agents = [] } = useAgents();
  return (
    <>
      <div className="note">The company's monthly limit is changed under Costs (the "change" button next to the amount); an agent's limit is in its settings.</div>
      <section className="card list">
        {agents.map((a) => (
          <Link key={a.id} to={`/team/${a.id}`} className="li"><span className="sp">{a.name}</span><span className="small muted">{subscriptionOf(a) ? `${subscriptionOf(a)} subscription` : a.budgetMonthlyCents ? `${money(a.spentMonthlyCents)} of ${money(a.budgetMonthlyCents)}` : `${money(a.spentMonthlyCents)} · no limit`}</span><span className="muted">›</span></Link>
        ))}
      </section>
      <div className="row"><Link className="btn" to="/costs">Open Costs</Link></div>
    </>
  );
}
