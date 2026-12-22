import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { lazy, StrictMode, Suspense, useEffect, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "./api";
import { LiveProvider } from "./live";
import { Login } from "./pages/Login";
import { UiProvider } from "./components/ui";
import { NewTaskProvider } from "./components/NewTask";
import { registerServiceWorker } from "./push";
import "./styles.css";
import "./components.css";

// Page translation in the browser (Google Translate and others) replaces the text nodes React owns. React then fails to
// remove them or insert next to them, and the page stops responding. These guards let it carry on.
const { removeChild, insertBefore } = Node.prototype;
Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
  return child.parentNode === this ? (removeChild.call(this, child) as T) : child;
};
Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, ref: Node | null): T {
  return insertBefore.call(this, node, ref && ref.parentNode === this ? ref : null) as T;
};

// Each page is its own chunk, loaded on first visit.
function page<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] as ComponentType })));
}
const Overview = page(() => import("./pages/Overview"), "Overview");
const More = page(() => import("./pages/More"), "More");
const Chats = page(() => import("./pages/Chats"), "Chats");
const Tasks = page(() => import("./pages/Tasks"), "Tasks");
const TaskPage = page(() => import("./pages/TaskPage"), "TaskPage");
const Inbox = page(() => import("./pages/Inbox"), "Inbox");
const Projects = page(() => import("./pages/Projects"), "Projects");
const ProjectPage = page(() => import("./pages/Projects"), "ProjectPage");
const Artifacts = page(() => import("./pages/Artifacts"), "Artifacts");
const ArtifactView = page(() => import("./pages/Artifacts"), "ArtifactView");
const Team = page(() => import("./pages/Team"), "Team");
const TeamModels = page(() => import("./pages/TeamModels"), "TeamModels");
const AgentPage = page(() => import("./pages/AgentPage"), "AgentPage");
const Costs = page(() => import("./pages/Costs"), "Costs");
const Routines = page(() => import("./pages/Routines"), "Routines");
const Knowledge = page(() => import("./pages/Knowledge"), "Knowledge");
const Settings = page(() => import("./pages/Settings"), "Settings");

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (n, err) => !(err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) && n < 2,
    },
  },
});

// No session: go to login; a 401 on any request does the same.
// A Paperclip-style link (/DEV/issues/DEV-2) opens the issue page.
function IssueLink() {
  const { ident = "" } = useParams();
  return <Navigate to={`/tasks/${ident}`} replace />;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const nav = useNavigate();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.get("/api/auth/me"), retry: false, staleTime: 60_000 });
  useEffect(() => {
    const onUnauthorized = () => nav("/login", { replace: true });
    window.addEventListener("console:unauthorized", onUnauthorized);
    return () => window.removeEventListener("console:unauthorized", onUnauthorized);
  }, [nav]);
  if (me.isLoading) return null;
  if (me.isError) return <Navigate to="/login" replace />;
  return <LiveProvider><UiProvider><NewTaskProvider>{children}</NewTaskProvider></UiProvider></LiveProvider>;
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      {/* Shared artifact link: no Console login needed. */}
      <Route
        path="*"
        element={
          <RequireAuth>
            <Suspense fallback={null}>
            <Routes>
              <Route path="/" element={<Overview />} />
              <Route path="/more" element={<More />} />
              <Route path="/chats" element={<Chats />} />
              <Route path="/chats/:agentId" element={<Chats />} />
              <Route path="/chats/:agentId/:topicKey" element={<Chats />} />
              <Route path="/tasks" element={<Tasks />} />
              <Route path="/tasks/:id" element={<TaskPage />} />
              <Route path="/inbox" element={<Inbox />} />
              <Route path="/projects" element={<Projects />} />
              <Route path="/projects/:id" element={<ProjectPage />} />
              <Route path="/artifacts" element={<Artifacts />} />
              <Route path="/art/:id" element={<ArtifactView />} />
              <Route path="/team" element={<Team />} />
              <Route path="/team/models" element={<TeamModels />} />
              <Route path="/team/:id" element={<AgentPage />} />
              <Route path="/costs" element={<Costs />} />
              <Route path="/routines" element={<Routines />} />
              <Route path="/knowledge" element={<Knowledge />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/settings/:section" element={<Settings />} />
              <Route path="/:prefix/issues/:ident" element={<IssueLink />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
          </RequireAuth>
        }
      />
    </Routes>
  );
}

registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
