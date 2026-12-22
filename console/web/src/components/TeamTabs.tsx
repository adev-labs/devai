import { NavLink } from "react-router-dom";

// The team and the models it works on are one page with two views.
export function TeamTabs() {
  return (
    <nav className="tabs" aria-label="Team views">
      <NavLink end to="/team" className={({ isActive }) => (isActive ? "tab on" : "tab")}>Agents</NavLink>
      <NavLink to="/team/models" className={({ isActive }) => (isActive ? "tab on" : "tab")}>Models</NavLink>
    </nav>
  );
}
