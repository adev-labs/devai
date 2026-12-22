import type { DatabaseSync } from "node:sqlite";

// Web search of agents. Claude Code and Codex have their own search tool; the board turns it on or off per engine.
// Agents without it (OpenCode: API-key models of every provider) use the `websearch` command, which also covers
// DeepSeek's Search API: DeepSeek's in-model search tools cannot be combined with the tools an agent works with.
//   claude_local: the WebSearch tool, blocked with `--disallowedTools WebSearch` when off.
//   codex_local:  `search: true` runs `codex --search` (live results); off adds `-c web_search="disabled"`.

export interface NativeSearch { claude: boolean; codex: boolean }
export const NATIVE_SEARCH_DEFAULT: NativeSearch = { claude: true, codex: true };

const KEY = "search:native";
const CLAUDE_OFF = ["--disallowedTools", "WebSearch"];
const CODEX_OFF = ["-c", 'web_search="disabled"'];

export function readNativeSearch(db: DatabaseSync): NativeSearch {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(KEY) as { value: string } | undefined;
  if (!row) return { ...NATIVE_SEARCH_DEFAULT };
  const v = JSON.parse(row.value) as Partial<NativeSearch>;
  return { claude: v.claude ?? NATIVE_SEARCH_DEFAULT.claude, codex: v.codex ?? NATIVE_SEARCH_DEFAULT.codex };
}

export function writeNativeSearch(db: DatabaseSync, v: NativeSearch) {
  db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .run(KEY, JSON.stringify({ claude: !!v.claude, codex: !!v.codex }), Date.now());
}

/** Whether the agent's engine has its own search and whether it is on now. */
export function searchOf(adapterType: string, cfg: Record<string, unknown> | null): "builtin" | "devai" {
  const args = Array.isArray(cfg?.extraArgs) ? (cfg.extraArgs as unknown[]).map(String) : [];
  if (adapterType === "claude_local") return hasPair(args, CLAUDE_OFF) ? "devai" : "builtin";
  if (adapterType === "codex_local") return hasPair(args, CODEX_OFF) ? "devai" : "builtin";
  return "devai";
}

/** The adapterConfig fields that bring an agent's built-in search in line with the setting, or null when it already is. */
export function searchPatch(adapterType: string, cfg: Record<string, unknown> | null, s: NativeSearch): Record<string, unknown> | null {
  const args = Array.isArray(cfg?.extraArgs) ? (cfg.extraArgs as unknown[]).map(String) : [];
  if (adapterType === "claude_local") {
    const want = s.claude;
    if (want !== hasPair(args, CLAUDE_OFF)) return null;
    return { extraArgs: want ? withoutPair(args, CLAUDE_OFF) : [...args, ...CLAUDE_OFF] };
  }
  if (adapterType === "codex_local") {
    const want = s.codex;
    if (want === !hasPair(args, CODEX_OFF) && cfg?.search === want) return null;
    return { search: want, extraArgs: want ? withoutPair(args, CODEX_OFF) : hasPair(args, CODEX_OFF) ? args : [...args, ...CODEX_OFF] };
  }
  return null;
}

function hasPair(args: string[], pair: string[]): boolean {
  return args.some((a, i) => a === pair[0] && args[i + 1] === pair[1]);
}

function withoutPair(args: string[], pair: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === pair[0] && args[i + 1] === pair[1]) { i++; continue; }
    out.push(args[i]!);
  }
  return out;
}
