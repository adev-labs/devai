import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { LiveEvent } from "./types";

type Listener = (e: LiveEvent) => void;
interface LiveCtx {
  connected: boolean;
  realtime: boolean;
  subscribe: (fn: Listener) => () => void;
}

const Ctx = createContext<LiveCtx>({ connected: false, realtime: false, subscribe: () => () => {} });

// Which data a Paperclip event makes stale; React Query refetches it.
function keysFor(e: LiveEvent): string[][] {
  const t = e.type;
  if (t === "heartbeat.run.log" || t === "heartbeat.run.event") return []; // the run block handles its own log
  if (t.startsWith("heartbeat.run.")) {
    const issueId = (e.payload as { issueId?: unknown } | undefined)?.issueId;
    return [["runs"], ["agents"], ["dashboard"], ["issues"], typeof issueId === "string" ? ["issue", issueId] : ["issue"]];
  }
  if (t === "agent.status") return [["agents"], ["dashboard"]];
  if (t === "activity.logged") {
    // Any action can touch the issue feed, the inbox and counters: refresh what is on screen.
    const entity = String((e.payload as { entityType?: unknown } | undefined)?.entityType ?? "");
    const keys: string[][] = [["dashboard"], ["badges"], ["activity"], ["attention"], ["issues"], ["issue"], ["chats"], ["approvals"]];
    if (entity === "project") keys.push(["projects"]);
    if (entity === "agent") keys.push(["agents"]);
    if (entity === "routine") keys.push(["routines"]);
    return keys;
  }
  return [];
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const listeners = useRef(new Set<Listener>());
  const [connected, setConnected] = useState(false);
  const [realtime, setRealtime] = useState(false);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let pending = new Set<string>();
    let flush: ReturnType<typeof setTimeout> | null = null;

    const open = () => {
      es = new EventSource("/api/events");
      es.addEventListener("hello", (m) => {
        const h = JSON.parse((m as MessageEvent).data) as { connected?: boolean; realtime?: boolean };
        setConnected(Boolean(h.connected));
        setRealtime(Boolean(h.realtime));
        void qc.invalidateQueries();
      });
      es.addEventListener("live", (m) => {
        const e = JSON.parse((m as MessageEvent).data) as LiveEvent;
        if (e.type === "console.connection") {
          setConnected(Boolean(e.payload?.connected));
          setRealtime(Boolean(e.payload?.realtime));
        }
        for (const fn of listeners.current) fn(e);
        for (const k of keysFor(e)) pending.add(JSON.stringify(k));
        // Coalesce a burst of events into one refresh.
        if (!flush) {
          flush = setTimeout(() => {
            for (const k of pending) void qc.invalidateQueries({ queryKey: JSON.parse(k) });
            pending = new Set();
            flush = null;
          }, 150);
        }
      });
      es.onerror = () => {
        setConnected(false);
        es?.close();
        retry = setTimeout(open, 3000);
      };
    };
    open();
    return () => {
      es?.close();
      if (retry) clearTimeout(retry);
      if (flush) clearTimeout(flush);
    };
  }, [qc]);

  const value: LiveCtx = {
    connected,
    realtime,
    subscribe: (fn) => {
      listeners.current.add(fn);
      return () => listeners.current.delete(fn);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useLive = () => useContext(Ctx);
