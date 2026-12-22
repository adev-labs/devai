import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// A secret comes from the NAME variable or from the file whose path is in NAME_FILE.
function secret(name: string): string {
  const file = process.env[`${name}_FILE`];
  if (file) return readFileSync(file, "utf8").trim();
  return (process.env[name] ?? "").trim();
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  paperclipUrl: (process.env.PAPERCLIP_URL ?? "http://paperclip:3100").replace(/\/$/, ""),
  boardKey: secret("PAPERCLIP_BOARD_KEY"),
  passwordHash: secret("CONSOLE_PASSWORD_HASH"),
  // The only origin allowed to send state-changing requests (CSRF protection on top of SameSite).
  publicOrigin: process.env.CONSOLE_PUBLIC_ORIGIN ?? "http://localhost:8420",
  extraOrigins: (process.env.CONSOLE_DEV_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  dataDir: process.env.CONSOLE_DATA_DIR ?? "./data",
  secureCookies: process.env.CONSOLE_INSECURE_COOKIES !== "1",
  webDist: process.env.CONSOLE_WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url)),
  sessionDays: 30,
  backupsDir: process.env.CONSOLE_BACKUPS_DIR ?? "/backups",
  triggersDir: process.env.CONSOLE_TRIGGERS_DIR ?? "/triggers",
  catalogFile: process.env.CONSOLE_CATALOG_FILE ?? "/catalog/models.json",
  // Artifacts are served from a separate origin: agents write their code, and it must not run
  // on the Console origin, where the board's login lives.
  artOrigin: (process.env.CONSOLE_ART_ORIGIN ?? "http://127.0.0.1:8420").replace(/\/$/, ""),
  artifactsDir: process.env.CONSOLE_ARTIFACTS_DIR ?? "/data/artifacts",
  // Caddy routes for project previews (Caddy mounts this directory read-only).
  previewsDir: process.env.CONSOLE_PREVIEWS_DIR ?? "/previews",
  // Preview URL ({slug} and/or {port}) and port range; default http://127.0.0.1:{port}, 4101-4110.
  previewUrl: process.env.CONSOLE_PREVIEW_URL || undefined,
  previewPorts: process.env.CONSOLE_PREVIEW_PORTS || undefined,
  // Link to the stock Paperclip panel (settings, cards that can only be resolved there).
  adminUrl: process.env.CONSOLE_ADMIN_URL ?? "http://localhost:8430",
  // Push signature (VAPID subject): an https URL or mailto. Console on http://localhost can use only mailto.
  vapidSubject: process.env.CONSOLE_VAPID_SUBJECT || undefined,
  // Memory of Claude agents (notes and conversation logs).
  agentMemoryDir: process.env.CONSOLE_AGENT_MEMORY_DIR ?? "/agent-memory/claude",
};

export function assertConfig() {
  const missing = [
    ["PAPERCLIP_BOARD_KEY", config.boardKey],
    ["CONSOLE_PASSWORD_HASH", config.passwordHash],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`Missing: ${missing.join(", ")}`);
}
