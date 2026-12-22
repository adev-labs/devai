import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useAgents, useIssues } from "../data";
import { ChatgptSheet, ClaudeSheet, GithubSheet } from "../pages/Connections";
import { useRefreshSetup, useSetup, type TeamModels } from "../setup";
import { useUi } from "./ui";

// First steps after installation, on the Overview page until everything is done (or the board hides it).

const HIDDEN = "devai:get-started-hidden";

export function GetStarted() {
  const setup = useSetup();
  const { data: agents = [] } = useAgents();
  const issues = useIssues();
  const { toast } = useUi();
  const refresh = useRefreshSetup();
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN) === "1");
  const [sheet, setSheet] = useState<null | "claude" | "chatgpt" | "github">(null);
  const [busy, setBusy] = useState(false);
  const s = setup.data;
  if (!s || hidden) return null;

  const anyReady = s.agents.some((a) => a.ready === true);
  const allReady = s.agents.length > 0 && s.agents.every((a) => a.ready !== false);
  const hasWork = (issues.data?.length ?? 0) > 0;
  const ceo = agents.find((a) => a.role === "ceo") ?? agents[0];
  const steps = [anyReady, allReady, s.github.connected, hasWork];
  if (steps.every(Boolean)) return null;

  // One click to a working team: the suggested models for every agent that cannot work now.
  const startFree = async () => {
    setBusy(true);
    try {
      const team = await api.get<TeamModels>("/api/team/models");
      const items = s.agents.filter((a) => a.ready !== true && team.suggestions[a.id]).map((a) => ({ agentId: a.id, model: team.suggestions[a.id]!.model, level: team.suggestions[a.id]!.level }));
      if (!items.length) { toast("No free models are available right now"); return; }
      await api.post("/api/team/models", { items });
      toast("The team works on free models now; connect a provider later for stronger ones");
      refresh();
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const hide = () => { localStorage.setItem(HIDDEN, "1"); setHidden(true); };

  const Step = ({ n, done, title, children }: { n: number; done: boolean; title: string; children: ReactNode }) => (
    <div className={done ? "check done" : "check"}>
      <span className="mark">{done ? "✓" : n}</span>
      <div className="body"><div className="ttl">{title}</div>{!done && children}</div>
    </div>
  );

  return (
    <section className="card">
      <div className="row" style={{ marginBottom: 4 }}>
        <h2 className="h2" style={{ margin: 0, flex: 1 }}>Get started</h2>
        <span className="small muted">{steps.filter(Boolean).length} of {steps.length} done</span>
        <button className="btn sm ghost" onClick={hide}>Hide</button>
      </div>
      <div className="checklist">
        <Step n={1} done={anyReady} title="Connect a way to use models">
          <div className="small muted">Agents need models to think. Use your Claude or ChatGPT subscription, an API key from any provider, or start with free models and connect something better later.</div>
          <div className="row">
            <button className="btn sm pri" onClick={() => setSheet("claude")}>Claude subscription</button>
            <button className="btn sm" onClick={() => setSheet("chatgpt")}>ChatGPT subscription</button>
            <Link className="btn sm" to="/settings/models">API key (OpenRouter, OpenAI, Gemini…)</Link>
            {s.catalog.free && <button className="btn sm" disabled={busy} onClick={() => void startFree()}>Start free</button>}
          </div>
        </Step>
        <Step n={2} done={allReady} title="Choose a model for every agent">
          <div className="small muted">{s.agents.filter((a) => a.ready === false).length} agents are on models that are not connected. Suggestions pick a model per role from what you connected.</div>
          <div className="row"><Link className="btn sm pri" to="/team/models">Choose models</Link></div>
        </Step>
        <Step n={3} done={s.github.connected} title="Connect GitHub (optional)">
          <div className="small muted">Agents keep each project in a private repository. Without it projects stay on this computer.</div>
          <div className="row"><button className="btn sm" onClick={() => setSheet("github")}>Connect GitHub</button></div>
        </Step>
        <Step n={4} done={hasWork} title="Give the team its first goal">
          <div className="small muted">Tell the CEO what you want in plain words, for example "a landing page for my bakery with an order form". The CEO plans the work, hands it out and reports back; you approve anything risky or paid.</div>
          {ceo && <div className="row"><Link className="btn sm pri" to={`/chats/${ceo.id}`}>Message the {ceo.name}</Link></div>}
        </Step>
      </div>
      {sheet === "claude" && <ClaudeSheet onClose={() => setSheet(null)} />}
      {sheet === "chatgpt" && <ChatgptSheet setup={s} onClose={() => setSheet(null)} />}
      {sheet === "github" && <GithubSheet setup={s} onClose={() => setSheet(null)} />}
    </section>
  );
}
