import type { DatabaseSync } from "node:sqlite";
import type { Paperclip } from "./paperclip.js";

// Agent lessons (LESSONS.md) are rules, not a log of tasks (CORE §7). The Console guard:
// 1) strips the "date [DEV-12](link)" prefix at the start of a line by itself; that does not change meaning;
// 2) only reports anything else suspicious to the board (lintLessons); only the agent may rewrite a lesson.

export const LESSONS_MARKER = "<!-- lessons: one transferable rule per line, no task IDs, links, project names or commit hashes — CORE §7 -->";

// "- 2026-10-14 [DEV-2](/DEV/issues/DEV-2) …", "- [DEV-38/41] …", "- 2026-10-16 DEV-5: …"
const PREFIX = /^(\s*[-*]\s+)(?:\d{4}-\d{2}-\d{2}\s*)?(?:\[[A-Z]{2,6}-\d+(?:\/\d+)*\](?:\([^)]*\))?|[A-Z]{2,6}-\d+:?)\s*[—:-]?\s*/;

export function stripTaskPrefixes(text: string): { text: string; stripped: number } {
  let stripped = 0;
  const lines = text.split("\n").map((line) => {
    if (!PREFIX.test(line)) return line;
    stripped++;
    return line.replace(PREFIX, "$1");
  });
  let out = lines.join("\n");
  // A format reminder right where the agent writes (not shown in Console).
  if (!out.includes("<!-- lessons:")) {
    const i = out.indexOf("\n");
    out = out.startsWith("#") && i > 0 ? `${out.slice(0, i)}\n${LESSONS_MARKER}${out.slice(i)}` : `${LESSONS_MARKER}\n${out}`;
  }
  return { text: out, stripped };
}

export interface LessonIssue { line: string; reasons: string[] }

export function lintLessons(text: string, projectNames: string[]): LessonIssue[] {
  const names = projectNames.filter((n) => n.length >= 3).map((n) => n.toLowerCase());
  const out: LessonIssue[] = [];
  for (const line of text.split("\n")) {
    if (!/^\s*[-*]\s+/.test(line)) continue;
    const reasons: string[] = [];
    if (/\b[A-Z]{2,6}-\d+\b/.test(line)) reasons.push("issue number");
    if (/\]\(|https?:\/\//.test(line)) reasons.push("link");
    if (/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/.test(line)) reasons.push("commit hash");
    if (/(?:^|[\s`(])[\w.-]+\/[\w./-]+\.(?:js|ts|tsx|py|md|json|css|html|sh|sql|yml|yaml)\b/.test(line)) reasons.push("file path");
    const lower = line.toLowerCase();
    const proj = names.find((n) => new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "u").test(lower));
    if (proj) reasons.push(`project "${proj}"`);
    if (/(?:(?!\p{Script=Latin})\p{L}){4,}/u.test(line.replace(/«[^»]*»|"[^"]*"/g, ""))) reasons.push("not in English");
    if (!/\*\*[^*]+\*\*/.test(line)) reasons.push("not in rule format");
    if (reasons.length) out.push({ line: line.trim(), reasons });
  }
  return out;
}

// Once an hour: strip prefixes for every agent. Write only when the file changed, guarded against races (baseHash).
export class LessonsGuard {
  constructor(private pc: Paperclip, private companyId: () => Promise<string>, private db: DatabaseSync, private log: Pick<Console, "log" | "warn"> = console) {}

  start() {
    const tick = () => void this.sweep().catch((e: Error) => this.log.warn("lessons guard failed:", e.message));
    setTimeout(tick, 20_000).unref();
    setInterval(tick, 3_600_000).unref();
  }

  stripped(agentId: string) {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(`lessons:stripped:${agentId}`) as { value: string } | undefined;
    return row ? Number(JSON.parse(row.value)) : 0;
  }

  async sweep() {
    const cid = await this.companyId();
    const agents = await this.pc.json<{ id: string; name: string }[]>("GET", `/companies/${cid}/agents`);
    for (const a of agents) {
      const file = await this.pc.json<{ content: string; contentHash: string }>("GET", `/agents/${a.id}/instructions-bundle/file?path=LESSONS.md`).catch(() => null);
      if (!file) continue;
      const { text, stripped } = stripTaskPrefixes(file.content);
      if (text === file.content) continue;
      await this.pc.json("PUT", `/agents/${a.id}/instructions-bundle/file`, { path: "LESSONS.md", content: text, baseHash: file.contentHash });
      if (stripped) {
        const total = this.stripped(a.id) + stripped;
        this.db.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(`lessons:stripped:${a.id}`, JSON.stringify(total), Date.now());
        this.log.log(`lessons guard: ${a.name}: removed issue references: ${stripped}`);
      }
    }
  }
}
