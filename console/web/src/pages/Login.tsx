import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../api";

export function Login() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const qc = useQueryClient();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post("/api/auth/login", { password });
      await qc.invalidateQueries();
      nav("/", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const sec = Number((err.body as { retryAfterSec?: number })?.retryAfterSec ?? 900);
        setError(`Too many attempts. Try again in ${Math.ceil(sec / 60)} min.`);
      } else if (err instanceof ApiError && err.status === 401) setError("Wrong password");
      else setError("Server unavailable, try again");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="card" onSubmit={submit} style={{ padding: 24 }}>
        <div className="row">
          <div className="logo">D</div>
          <div>
            <div className="w600">DevAI Console</div>
            <div className="small muted">board sign-in</div>
          </div>
        </div>
        <div>
          <label htmlFor="pw">Password</label>
          <input id="pw" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <div className="err" role="alert">{error}</div>}
        <button className="btn pri" type="submit" disabled={busy || !password}>{busy ? "Checking…" : "Sign in"}</button>
      </form>
    </div>
  );
}
