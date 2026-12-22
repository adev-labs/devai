import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import type { Agent } from "../types";
import { Markdown } from "./Markdown";
import { fileSize, timeAgo } from "../format";
import { useUi } from "./ui";

// Memory tab: what the agent remembers independently of chats and issues, and how to erase it.
interface Note { scope: string; scopeLabel: string; file: string; name: string; description: string; type: string; modified: string | null; size: number }
interface Stats { count: number; bytes: number; newest: string | null }
interface MemoryData { claude: boolean; notes: Note[]; transcripts: Stats | null }

const TYPE: Record<string, string> = { user: "about you", feedback: "your instructions", project: "about the work", reference: "links" };

export function AgentMemory({ agent }: { agent: Agent }) {
  const q = useQuery({ queryKey: ["memory", agent.id], queryFn: () => api.get<MemoryData>(`/api/agents/${agent.id}/memory`) });
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const [open, setOpen] = useState<{ note: Note; text: string } | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["memory", agent.id] });
  const noteQs = (n: Note) => `scope=${encodeURIComponent(n.scope)}&file=${encodeURIComponent(n.file)}`;

  const show = async (n: Note) => {
    try { setOpen({ note: n, text: (await api.get<{ text: string }>(`/api/agents/${agent.id}/memory/note?${noteQs(n)}`)).text }); } catch (e) { toast((e as Error).message); }
  };
  const remove = async (n: Note) => {
    const shared = n.scope.includes("workspaces-") && !n.scope.includes(agent.id);
    if (!(await confirm({ title: `Delete the note "${n.name}"?`, text: `${agent.name} will no longer know it.${shared ? " This is a shared project note: no Claude agent working in the project will know it." : ""}`, ok: "Delete", danger: true }))) return;
    try { await api.del(`/api/agents/${agent.id}/memory/note?${noteQs(n)}`); toast("Note deleted"); setOpen(null); refresh(); } catch (e) { toast((e as Error).message); }
  };
  const forget = async (what: Record<string, boolean>, title: string, text: string, msg: string) => {
    if (!(await confirm({ title, text, ok: "Forget", danger: true }))) return;
    try { await api.post(`/api/agents/${agent.id}/memory/forget`, what); toast(msg); refresh(); } catch (e) { toast((e as Error).message); }
  };

  const d = q.data;
  const groups = new Map<string, Note[]>();
  for (const n of d?.notes ?? []) groups.set(n.scopeLabel, [...(groups.get(n.scopeLabel) ?? []), n]);

  return (
    <div className="msgs" style={{ gap: 12 }}>
      <div className="note small">What {agent.name} remembers <b>independently of chats</b>: deleting a chat or a thread does not erase it. The agent writes down what matters (your decisions, agreements, facts about the work) so it does not ask again. You can view and delete it here.</div>
      {q.isLoading && <div className="skeleton" />}

      {d && d.claude && (
        <section className="card list">
          <div className="lhead"><b>Notes</b> <span className="small muted">· the agent rereads them in every conversation</span></div>
          {[...groups.entries()].map(([label, notes]) => (
            <div key={label}>
              <div className="small muted" style={{ padding: "6px 0 2px" }}>{label}</div>
              {notes.map((n) => (
                <div key={`${n.scope}/${n.file}`} className="li" style={{ alignItems: "flex-start" }}>
                  <div style={{ flex: 1, minWidth: 0, cursor: "pointer" }} onClick={() => void show(n)}>
                    <b>{n.name}</b> {n.type && <span className="chip">{TYPE[n.type] ?? n.type}</span>}
                    {n.description && <div className="small">{n.description}</div>}
                    <div className="small muted">{n.modified ? timeAgo(n.modified) : ""}</div>
                  </div>
                  <button className="btn sm" onClick={() => void show(n)}>Open</button>
                  <button className="btn sm ghost" onClick={() => void remove(n)}>Delete</button>
                </div>
              ))}
            </div>
          ))}
          {!d.notes.length && <div className="empty">No notes.</div>}
        </section>
      )}
      {d && !d.claude && <div className="card small">{agent.name} keeps no notes: its memory is its lessons and current conversations (below).</div>}

      <section className="card stack s8">
        <b>Conversations</b>
        <div className="small muted">Progress on issues and chats that the agent resumes on its next run{d?.transcripts?.count ? ` · logs: ${d.transcripts.count}, ${fileSize(d.transcripts.bytes)}, last ${timeAgo(d.transcripts.newest)}` : ""}.</div>
        <div className="row">
          <button className="btn" onClick={() => void forget({ sessions: true }, "Start from a clean slate?", `${agent.name} forgets the progress of all current conversations and issues and rereads them on the next run. Notes and lessons stay.`, "Done: the agent starts from a clean slate")}>Start from a clean slate</button>
          {d?.claude && !!d.transcripts?.count && <button className="btn ghost" onClick={() => void forget({ sessions: true, transcripts: true }, "Delete conversation logs?", "The logs are deleted from the server for good. Notes and lessons stay.", "Logs deleted")}>Delete logs</button>}
        </div>
      </section>

      <section className="card row">
        <div className="sp"><b>Lessons</b><div className="small muted">rules the agent drew from its work</div></div>
        <Link className="btn sm" to="?tab=rules">Open</Link>
      </section>

      {d?.claude && (
        <button className="btn sm ghost" style={{ alignSelf: "flex-start", color: "var(--danger)" }} onClick={() => void forget({ notes: true, transcripts: true, sessions: true }, `Forget everything for ${agent.name}?`, "Personal notes and conversation logs are deleted and the agent starts from a clean slate. Lessons, role rules and shared project notes stay.", "Memory cleared")}>Forget everything…</button>
      )}

      {open && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div className="modal" style={{ width: "min(760px, 100%)" }} role="dialog" aria-label={open.note.name}>
            <div className="row"><b style={{ flex: 1, fontSize: 17 }}>{open.note.name}</b><button className="btn sm ghost" onClick={() => setOpen(null)} aria-label="Close">✕</button></div>
            <Markdown text={open.text.replace(/^---[\s\S]*?---\n/, "")} />
            <div className="row"><span className="sp" /><button className="btn ghost" onClick={() => void remove(open.note)}>Delete note</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
