import { api } from "../api";
import { useDeferred } from "../deferred";

// When the server fails a deferred deletion, show it instead of losing it silently.
export function DeferredFailures() {
  const d = useDeferred();
  if (!d.failed.length) return null;
  return (
    <div className="err row" style={{ margin: "12px 24px 0" }}>
      {d.failed.map((f) => (
        <span key={f.id} className="row g6">
          Could not delete {f.label}: {f.error}
          <button className="btn sm" onClick={() => void api.del(`/api/deferred-failed/${f.id}`).then(d.refresh)}>Dismiss</button>
        </span>
      ))}
    </div>
  );
}
