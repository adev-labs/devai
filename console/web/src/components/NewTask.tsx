import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { subscriptionOf } from "../agents";
import { api, pc } from "../api";
import { ensureChat, isReset, splitTopics, startNewTopic } from "../chats";
import { useAgents, useCompanyId, useProjects } from "../data";
import type { Comment } from "../types";
import { Dropdown, useUi } from "./ui";

interface Opts { agentId?: string; projectId?: string; chat?: boolean }
interface Ctx { open: (opts?: Opts) => void }
const NewTaskCtx = createContext<Ctx>({ open: () => {} });
export const useNewTask = () => useContext(NewTaskCtx);

// "New issue" is a short dialog: project, whom to discuss it with, an optional message and files.
// Then a chat with the agent follows: it asks for details and proposes issues as a card.
export function NewTaskProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Opts | null>(null);
  // "New chat" from anywhere (chat list, search and commands).
  useEffect(() => {
    const h = () => setState({ chat: true });
    window.addEventListener("console:newchat", h);
    return () => window.removeEventListener("console:newchat", h);
  }, []);
  return (
    <NewTaskCtx.Provider value={{ open: (o) => setState(o ?? {}) }}>
      {children}
      {state && <NewTaskModal initial={state} onClose={() => setState(null)} />}
    </NewTaskCtx.Provider>
  );
}

function NewTaskModal({ initial, onClose }: { initial: Opts; onClose: () => void }) {
  const chatMode = !!initial.chat;
  const { data: agents = [] } = useAgents();
  const { data: projects = [] } = useProjects();
  const cid = useCompanyId();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useUi();
  const ceo = agents.find((a) => a.role === "ceo" || a.name === "CEO");
  const [project, setProject] = useState(initial.projectId ?? "none");
  const [newName, setNewName] = useState("");
  const [agentId, setAgentId] = useState(initial.agentId ?? ceo?.id ?? agents[0]?.id ?? "");
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  // "Discuss": a chat with an agent that proposes issues itself; "Issue right away": when it is clear what and for whom.
  const [direct, setDirect] = useState(false);
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState(initial.agentId ?? "");
  const fileRef = useRef<HTMLInputElement>(null);

  const createProject = async () => {
    const p = await pc.post<{ id: string; name: string }>(`/companies/${cid}/projects`, { name: newName.trim(), idempotencyKey: crypto.randomUUID() });
    void qc.invalidateQueries({ queryKey: ["projects"] });
    return p;
  };

  const createTask = async () => {
    if (!cid) return;
    if (!title.trim()) return toast("Enter an issue title");
    if (project === "new" && !newName.trim()) return toast("Name the new project");
    setBusy(true);
    try {
      const projectId = project === "new" ? (await createProject()).id : project !== "none" ? project : undefined;
      // With an assignee it goes straight to "To do" (the agent wakes up); without one, to the backlog.
      const issue = await pc.post<{ id: string; identifier: string }>(`/companies/${cid}/issues`, {
        title: title.trim(),
        ...(text.trim() ? { description: text.trim() } : {}),
        ...(projectId ? { projectId } : {}),
        ...(assignee ? { assigneeAgentId: assignee } : {}),
        status: assignee ? "todo" : "backlog",
      });
      for (const f of files) {
        const fd = new FormData();
        fd.append("file", f, f.name);
        await api.post(`/api/pc/companies/${cid}/issues/${issue.id}/attachments`, fd);
      }
      void qc.invalidateQueries({ queryKey: ["issues"] });
      toast(`${issue.identifier} created`);
      onClose();
      nav(`/tasks/${issue.id}`);
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!cid || !agentId) return;
    if (project === "new" && !newName.trim()) return toast("Name the new project");
    setBusy(true);
    try {
      let projectLine = "";
      if (project === "new") {
        const p = await createProject();
        projectLine = `Project: "${p.name}" (new, id ${p.id}).`;
      } else if (project !== "none") {
        const p = projects.find((x) => x.id === project);
        if (p) projectLine = `Project: "${p.name}" (id ${p.id}).`;
      }
      const chat = await ensureChat(cid, agentId);
      // If the current thread already has messages, start a new thread so the agent does not mix contexts.
      const comments = await pc.get<Comment[]>(`/issues/${chat.id}/comments`);
      const topics = splitTopics(chat, comments, {});
      if (topics[topics.length - 1]?.comments.some((c) => !isReset(c))) await startNewTopic(chat.id);
      const body = [projectLine, text.trim()].filter(Boolean).join("\n\n");
      if (body || files.length) {
        const attachmentIds: string[] = [];
        for (const f of files) {
          const fd = new FormData();
          fd.append("file", f, f.name);
          attachmentIds.push((await api.post<{ id: string }>(`/api/pc/companies/${cid}/issues/${chat.id}/attachments`, fd)).id);
        }
        await pc.post(`/issues/${chat.id}/comments`, { body: body || "(files)", clientRequestId: crypto.randomUUID(), ...(attachmentIds.length ? { attachmentIds } : {}) });
      }
      void qc.invalidateQueries({ queryKey: ["chats"] });
      onClose();
      nav(`/chats/${agentId}`);
    } catch (e) {
      toast(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg">
      <div className="modal" role="dialog" aria-label="New issue">
        <div className="row"><h2 style={{ margin: 0, fontSize: 18, flex: 1 }}>{chatMode ? "New chat" : "New issue"}</h2><button className="btn sm ghost" aria-label="Close" onClick={onClose}>✕</button></div>
        {!chatMode && (
          <div className="seg" role="group" aria-label="How to create the issue">
            <button className={direct ? "" : "on"} onClick={() => setDirect(false)}>Discuss with an agent</button>
            <button className={direct ? "on" : ""} onClick={() => setDirect(true)}>Issue right away</button>
          </div>
        )}
        {direct && (
          <div>
            <div className="lbl">Title</div>
            <input autoFocus placeholder="For example: fix the spacing on the login page" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
        )}
        {!chatMode && <div>
          <div className="lbl">Project</div>
          <Dropdown full label="Project" value={project}
            options={[...projects.filter((p) => !p.archivedAt).map((p) => ({ value: p.id, label: p.name })), { value: "none", label: "No project", sub: "a question or a one-off issue" }, { value: "new", label: "+ New project", add: true }]}
            onChange={setProject} />
          {project === "new" && <input className="mt8" autoFocus placeholder="New project name" value={newName} onChange={(e) => setNewName(e.target.value)} />}
        </div>}
        {direct ? (
          <div>
            <div className="lbl">Assignee</div>
            <Dropdown full label="Assignee" value={assignee}
              options={[{ value: "", label: "Nobody yet", sub: "the issue goes to the backlog" }, ...agents.map((a) => ({ value: a.id, label: a.name, sub: subscriptionOf(a) ? `uses ${subscriptionOf(a)} quota` : a.title ?? a.role }))]}
              onChange={setAssignee} />
          </div>
        ) : (
          <div>
            <div className="lbl">{chatMode ? "With" : "Discuss with"}</div>
            <Dropdown full label="Discuss with" value={agentId}
              options={agents.map((a) => ({ value: a.id, label: a.name, sub: a.id === ceo?.id ? "builds the team and issues itself (recommended)" : a.title ?? a.role }))}
              onChange={setAgentId} />
          </div>
        )}
        <div>
          <div className="lbl">{chatMode ? "Message" : direct ? "Description and definition of done" : "In short, what is needed"} <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></div>
          <div className="cbox">
            {files.length > 0 && <div className="row g6">{files.map((f, i) => <span key={i} className="att">{f.name}<button aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button></span>)}</div>}
            <textarea rows={direct ? 4 : 2} placeholder={chatMode ? "Write to the agent…" : direct ? "What to do and how to tell it is done" : "For example: a one-page site for a studio with a contact form"} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="cbar">
              <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) setFiles([...files, ...Array.from(e.target.files)]); e.target.value = ""; }} />
              <button className="ib" aria-label="Attach files" onClick={() => fileRef.current?.click()}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M21 12.5l-8.4 8.4a5 5 0 01-7-7L14 5.5a3.3 3.3 0 014.7 4.7L10.3 18.6a1.7 1.7 0 01-2.3-2.3L15.6 8.7" /></svg>
              </button>
              <span className="small muted">files and images</span>
            </div>
          </div>
        </div>
        <div className="small muted">{chatMode ? "A new chat thread opens; the agent starts from a clean slate."
          : direct ? (assignee ? `${agents.find((a) => a.id === assignee)?.name ?? "The agent"} gets the issue at once and starts working.` : "The issue goes to the backlog; assign it later.")
          : "The text and files go to the agent as the first message. A chat opens: discuss the details, and the agent proposes issues as a card."}</div>
        <div className="row"><span className="sp" /><button className="btn" onClick={onClose}>Cancel</button>
          {direct
            ? <button className="btn pri" disabled={busy || !title.trim()} onClick={() => void createTask()}>{busy ? "Creating…" : "Create issue"}</button>
            : <button className="btn pri" disabled={busy || !agentId} onClick={() => void start()}>{busy ? "Opening…" : "Start"}</button>}</div>
      </div>
    </div>
  );
}
