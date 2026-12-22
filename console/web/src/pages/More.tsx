import { Link } from "react-router-dom";
import { Shell, useLogout } from "../components/Shell";
import { StopAllButton } from "../components/StopAll";

const ITEMS: [string, string][] = [
  ["/projects", "Projects"],
  ["/artifacts", "Artifacts"],
  ["/team", "Team"],
  ["/costs", "Costs and quotas"],
  ["/routines", "Schedules"],
  ["/knowledge", "Knowledge"],
  ["/settings", "Settings"],
  ["/settings/log", "Activity log"],
  ["/settings/security", "Password and sessions"],
];

// "More" exists only on phones: sections that did not fit into the bottom bar.
export function More() {
  const logout = useLogout();
  return (
    <Shell title="More">
      <div className="content">
        <section className="card" style={{ padding: "2px 14px" }}>
          {ITEMS.map(([to, label], i) => (
            <Link key={to} to={to} className="li" style={i === 0 ? { borderTop: 0 } : undefined}>
              <span className="sp">{label}</span>
              <span className="muted">›</span>
            </Link>
          ))}
        </section>
        <div className="row"><StopAllButton /><span className="small muted">emergency stop for all agents</span></div>
        <button className="btn start" onClick={() => void logout()}>Log out</button>
        <div className="card small"><b>As an app</b><div className="muted" style={{ marginTop: 4 }}>In the browser: Share → Add to Home Screen. Console then opens without the address bar and can send notifications (Settings → Notifications).</div></div>
      </div>
    </Shell>
  );
}
