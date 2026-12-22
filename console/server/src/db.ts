import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Console's own storage: login sessions and what Paperclip does not keep
// (chat topic names, standing approvals, push subscriptions, read markers, artifacts, agent requests).
export function openDb(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "console.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      user_agent TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    -- Artifacts: mockups, diagrams, galleries, documents. Every version is kept; nothing is overwritten.
    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      project_id TEXT,
      issue_id TEXT,
      agent_id TEXT,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      latest_version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS artifacts_slug ON artifacts (COALESCE(project_id, ''), slug);
    CREATE TABLE IF NOT EXISTS artifact_versions (
      artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      entry TEXT NOT NULL,
      files TEXT NOT NULL,
      size INTEGER NOT NULL,
      note TEXT,
      issue_id TEXT,
      agent_id TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (artifact_id, version)
    );
    CREATE TABLE IF NOT EXISTS artifact_comments (
      id TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      anchor TEXT,
      body TEXT NOT NULL,
      author TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      forwarded INTEGER NOT NULL DEFAULT 0,
      issue_comment_id TEXT,
      created_at INTEGER NOT NULL
    );
    -- Agent requests to the board through Console: a key (the board enters the value) or a host action.
    CREATE TABLE IF NOT EXISTS agent_requests (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      issue_id TEXT,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      interaction_id TEXT,
      result TEXT,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER
    );
  `);
  return db;
}
