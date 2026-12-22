import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAttention, useCompanyName } from "../data";
import { useLive } from "../live";
import { Icon, type IconName } from "./Icon";
import { useNewTask } from "./NewTask";
import { PausedBanner, StopAllButton } from "./StopAll";
import { Bell, Palette, SearchButton } from "./Palette";
import { DeferredFailures } from "./DeferredFailures";
import { useReview } from "./ResultCard";
import { HostWarning } from "../pages/Connections";
import { useSetup } from "../setup";

const MAIN: [string, string, IconName][] = [
  ["/", "Overview", "home"],
  ["/chats", "Chats", "chats"],
  ["/tasks", "Issues", "tasks"],
  ["/inbox", "Waiting for me", "inbox"],
  ["/projects", "Projects", "projects"],
  ["/artifacts", "Artifacts", "artifact"],
];
const ORG: [string, string, IconName][] = [
  ["/team", "Team", "team"],
  ["/costs", "Costs and quotas", "costs"],
  ["/routines", "Schedules", "routines"],
  ["/knowledge", "Knowledge", "knowledge"],
  ["/settings", "Settings", "settings"],
];

export function useLogout() {
  const qc = useQueryClient();
  const nav = useNavigate();
  return async () => {
    await api.post("/api/auth/logout").catch(() => {});
    qc.clear();
    nav("/login");
  };
}

export function Shell({ title, subtitle, actions, children, conversation }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode; conversation?: boolean }) {
  const { data: attention } = useAttention();
  const { connected, realtime } = useLive();
  const waiting = attention?.totalCount ?? 0;
  const toReview = useReview().data?.length ?? 0;
  const companyName = useCompanyName();
  const newTask = useNewTask();
  const setup = useSetup();

  const logout = useLogout();

  const link = ([to, label, icon]: [string, string, IconName]) => (
    <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "nav active" : "nav")}>
      <Icon name={icon} />
      <span>{label}</span>
      {to === "/inbox" && waiting > 0 && <span className="badge warn">{waiting}</span>}
      {to === "/artifacts" && toReview > 0 && <span className="badge" title="new results to review">{toReview}</span>}
    </NavLink>
  );

  return (
    <div className="app">
      <nav className="side" aria-label="Sections">
        <div className="brand">
          <div className="logo">D</div>
          <div>
            <div className="w600">{companyName ?? "DevAI"}</div>
            <div className="small muted">Console</div>
          </div>
        </div>
        <button className="btn pri" style={{ marginBottom: 8 }} onClick={() => newTask.open()}><Icon name="plus" size={16} /> New issue</button>
        {MAIN.map(link)}
        <div className="sect">Company</div>
        {ORG.map(link)}
        <div className="sp" />
        <div className="card" style={{ padding: "10px 12px" }}>
          <div className="conn">
            <span className="dot" style={{ background: connected ? (realtime ? "var(--ok)" : "#c9a400") : "var(--warn)" }} />
            {!connected ? "Offline, reconnecting" : realtime ? "Live updates" : "Updates every 2 s (fallback mode)"}
          </div>
          <div className="row" style={{ marginTop: 6, gap: 4 }}>
            <button className="btn sm ghost" style={{ paddingLeft: 0 }} onClick={logout}>
              <Icon name="logout" size={16} /> Log out
            </button>
            <div className="sp" />
            <NavLink to="/settings/security" className="small muted">Change password</NavLink>
          </div>
        </div>
      </nav>
      <main className={conversation ? "main conv" : "main"}>
        <header className="top">
          <h1>{title}</h1>
          {subtitle && <span className="subt small muted desktop-only">{subtitle}</span>}
          <div className="sp" />
          {actions}
          <SearchButton />
          <Bell />
          <span className="desktop-only"><StopAllButton /></span>
        </header>
        <PausedBanner />
        <div className="banner"><HostWarning setup={setup.data} /></div>
        <DeferredFailures />
        <Palette />
        <div className="scrollarea">{children}</div>
        <nav className="tabbar" aria-label="Sections">
          {([...MAIN.slice(0, 4), ["/more", "More", "more"]] as [string, string, IconName][]).map(([to, label, icon]) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "tb active" : "tb")}>
              <Icon name={icon} size={22} />
              {label === "Waiting for me" ? "Waiting" : label}
              {to === "/inbox" && waiting > 0 && <span className="bd">{waiting}</span>}
            </NavLink>
          ))}
        </nav>
      </main>
    </div>
  );
}
