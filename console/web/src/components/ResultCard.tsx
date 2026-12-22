import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api";
import { timeAgo } from "../format";

// Agent result (artifact) card: preview, title, version and actions, wherever it is viewed:
// in the issue and chat feeds (at publication time) and in "To review" on the Overview.

export type ResultKind = "page" | "diagram" | "gallery" | "doc";
const KIND: Record<ResultKind, string> = { page: "Mockup", diagram: "Diagram", gallery: "Gallery", doc: "Document" };

export interface TimelineEntry { artifactId: string; version: number; latest: number; title: string; kind: ResultKind; note: string | null; agentId: string | null; createdAt: string; thumb: string; accepted: { version: number; at: number } | null }

export function useTimeline(issueId: string) {
  return useQuery({ queryKey: ["artifacts", "timeline", issueId], queryFn: () => api.get<TimelineEntry[]>(`/api/artifacts/timeline?issueId=${encodeURIComponent(issueId)}`), refetchInterval: 30_000 });
}

export function ResultCard({ id, title, kind, version, latest, note, thumb, who, at, accepted, compact }: {
  id: string; title: string; kind: ResultKind; version: number; latest?: number; note?: string | null; thumb: string | null;
  who?: string; at?: string; accepted?: { version: number } | null; compact?: boolean;
}) {
  const href = `/art/${id}${latest && version !== latest ? `?v=${version}` : ""}`;
  const isAccepted = accepted && accepted.version >= version;
  return (
    <div className={compact ? "rcard compact" : "rcard"}>
      <Link to={href} className="rthumb" aria-label={`Open "${title}"`}>
        {thumb && (kind === "gallery"
          ? <img src={thumb} alt="" loading="lazy" />
          : <iframe src={thumb} title="" loading="lazy" tabIndex={-1} sandbox="allow-scripts allow-same-origin" />)}
      </Link>
      <div className="rbody">
        <div className="row g6 nowrap">
          <span className="chip">{KIND[kind]}</span>
          <Link to={href} className="rtitle">{title}</Link>
        </div>
        <div className="small muted">
          v{version}{latest && latest > version ? ` · v${latest} available` : ""}{who ? ` · ${who}` : ""}{at ? ` · ${timeAgo(at)}` : ""}
          {isAccepted && <span className="chip green ml6">accepted</span>}
        </div>
        {note && <div className="small">{note}</div>}
        <div className="row" style={{ gap: 6, marginTop: 2 }}>
          <Link className="btn sm pri" to={href}>Open</Link>
          <Link className="btn sm" to={`${href}${href.includes("?") ? "&" : "?"}mode=comment`}>Comment</Link>
        </div>
      </div>
    </div>
  );
}

interface ReviewRow { id: string; title: string; kind: ResultKind; latest_version: number; seen_version: number; agent_id: string | null; project_id: string | null; updated_at: number; open_comments: number; thumb: string | null; accepted: { version: number } | null }

export function useReview() {
  return useQuery({ queryKey: ["artifacts", "review"], queryFn: () => api.get<ReviewRow[]>("/api/artifacts/review"), refetchInterval: 60_000 });
}

/** Overview: new agent results you have not opened yet. Opening or accepting one removes the card. */
export function ReviewQueue({ agentName }: { agentName: (id: string | null) => string | undefined }) {
  const q = useReview();
  const qc = useQueryClient();
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return (
    <section className="card stack">
      <div className="row"><b className="sp">To review · {rows.length}</b>
        <button className="linkbtn small" onClick={() => void api.post("/api/artifacts/review/seen-all").then(() => qc.invalidateQueries({ queryKey: ["artifacts", "review"] }))}>mark all as seen</button>
        <Link className="small" to="/artifacts">all results</Link></div>
      <div className="rgrid">
        {rows.slice(0, 6).map((r) => (
          <ResultCard key={r.id} compact id={r.id} title={r.title} kind={r.kind} version={r.latest_version} thumb={r.thumb}
            who={r.agent_id === "board" ? "from the issue document" : agentName(r.agent_id)} at={new Date(r.updated_at).toISOString()} accepted={r.accepted}
            note={r.seen_version ? `new version (you saw v${r.seen_version})` : null} />
        ))}
      </div>
      {rows.length > 6 && <Link className="small" to="/artifacts">{rows.length - 6} more</Link>}
    </section>
  );
}
