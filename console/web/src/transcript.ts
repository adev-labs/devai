// Parses an agent run log into readable steps.
// The line parsing logic is ported from Paperclip (MIT License, Copyright (c) 2025 Paperclip AI):
// packages/adapter-utils/src/acpx-engine/ui.ts, packages/adapters/{claude-local,opencode-local,codex-local}/src/ui/parse-stdout.ts.

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : null);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const json = (s: string): Rec | null => {
  try {
    return rec(JSON.parse(s));
  } catch {
    return null;
  }
};
const stringify = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (v == null) return "";
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
};

export type Entry =
  | { kind: "assistant" | "thinking"; ts: string; text: string; delta?: boolean }
  | { kind: "tool_call"; ts: string; name: string; input: unknown; id?: string }
  | { kind: "tool_result"; ts: string; id: string; content: string; isError: boolean }
  | { kind: "result"; ts: string; costUsd: number; isError: boolean; text: string }
  | { kind: "error"; ts: string; text: string };

function parseAcpx(p: Rec, ts: string): Entry[] {
  const type = str(p.type);
  if (type === "acpx.text_delta") {
    const text = str(p.text);
    if (!text) return [];
    const ch = str(p.channel) || str(p.stream);
    return [{ kind: ch === "thought" || ch === "thinking" ? "thinking" : "assistant", ts, text, delta: true }];
  }
  if (type === "acpx.tool_call") {
    const status = str(p.status);
    const id = str(p.toolCallId) || str(p.toolUseId) || str(p.id);
    const name = str(p.name, "tool");
    const out: Entry[] = [{ kind: "tool_call", ts, name, input: p.input ?? (str(p.text) ? { text: str(p.text) } : {}), id: id || undefined }];
    if (status === "completed" || status === "failed" || status === "cancelled") {
      out.push({ kind: "tool_result", ts, id: id || name, content: str(p.text) || status, isError: status !== "completed" });
    }
    return out;
  }
  if (type === "acpx.tool_result") {
    return [{ kind: "tool_result", ts, id: str(p.toolCallId) || str(p.toolUseId) || str(p.id) || str(p.name), content: stringify(p.content ?? p.output ?? p.error), isError: p.isError === true || p.error !== undefined }];
  }
  if (type === "acpx.result") return [{ kind: "result", ts, costUsd: num(p.costUsd), isError: p.isError === true, text: str(p.summary) || str(p.stopReason) }];
  if (type === "acpx.error") return [{ kind: "error", ts, text: str(p.message) }];
  return [];
}

function parseClaude(p: Rec, ts: string): Entry[] {
  const type = str(p.type);
  if (type === "assistant" || type === "user") {
    const content = Array.isArray(rec(p.message)?.content) ? (rec(p.message)!.content as unknown[]) : [];
    const out: Entry[] = [];
    for (const raw of content) {
      const b = rec(raw);
      if (!b) continue;
      const bt = str(b.type);
      if (bt === "text" && type === "assistant" && str(b.text)) out.push({ kind: "assistant", ts, text: str(b.text) });
      else if (bt === "thinking" && str(b.thinking)) out.push({ kind: "thinking", ts, text: str(b.thinking) });
      else if (bt === "tool_use") out.push({ kind: "tool_call", ts, name: str(b.name, "tool"), input: b.input ?? {}, id: str(b.id) || undefined });
      else if (bt === "tool_result") {
        const c = Array.isArray(b.content) ? (b.content as unknown[]).map((x) => str(rec(x)?.text)).join("\n") : str(b.content);
        out.push({ kind: "tool_result", ts, id: str(b.tool_use_id), content: c, isError: b.is_error === true });
      }
    }
    return out;
  }
  if (type === "result") return [{ kind: "result", ts, costUsd: num(p.total_cost_usd), isError: p.is_error === true, text: str(p.result) }];
  return [];
}

function parseOpenCode(p: Rec, ts: string): Entry[] {
  const type = str(p.type);
  const part = rec(p.part);
  if (type === "text" && str(part?.text).trim()) return [{ kind: "assistant", ts, text: str(part?.text).trim() }];
  if (type === "reasoning" && str(part?.text).trim()) return [{ kind: "thinking", ts, text: str(part?.text).trim() }];
  if (type === "tool_use" && part) {
    const state = rec(part.state);
    const id = str(part.callID) || str(part.id);
    const out: Entry[] = [{ kind: "tool_call", ts, name: str(part.tool, "tool"), input: state?.input ?? {}, id: id || undefined }];
    const status = str(state?.status);
    if (status === "completed" || status === "error") {
      out.push({ kind: "tool_result", ts, id: id || str(part.tool), content: str(state?.output) || str(state?.error) || str(part.title), isError: status === "error" });
    }
    return out;
  }
  if (type === "step_finish") return [{ kind: "result", ts, costUsd: num(part?.cost), isError: false, text: "" }];
  if (type === "error") return [{ kind: "error", ts, text: str(rec(p.error)?.message) || str(p.message) || "error" }];
  return [];
}

const failed = (status: string) => status === "failed" || status === "errored" || status === "error" || status === "cancelled";
const errorText = (v: unknown): string => {
  if (typeof v === "string") return v;
  const r = rec(v);
  return r ? str(r.message) || str(r.error) || str(r.code) || stringify(r) : "";
};

// Codex CLI (`codex exec --json`): thread.*, turn.* and item.* events.
function parseCodex(p: Rec, ts: string): Entry[] {
  const type = str(p.type);
  if (type === "turn.completed") return [{ kind: "result", ts, costUsd: num(p.total_cost_usd), isError: p.is_error === true, text: str(p.result) }];
  if (type === "turn.failed") return [{ kind: "result", ts, costUsd: num(p.total_cost_usd), isError: true, text: errorText(p.error ?? p.message) }];
  if (type !== "item.started" && type !== "item.completed") return [];
  const item = rec(p.item);
  if (!item) return [];
  const done = type === "item.completed";
  const id = str(item.id);
  switch (str(item.type)) {
    case "agent_message": return done && str(item.text) ? [{ kind: "assistant", ts, text: str(item.text) }] : [];
    case "reasoning": return done && str(item.text) ? [{ kind: "thinking", ts, text: str(item.text) }] : [];
    case "command_execution": {
      const command = str(item.command);
      if (!done) return [{ kind: "tool_call", ts, name: "command", input: { command }, id: id || command }];
      const exit = typeof item.exit_code === "number" ? item.exit_code : null;
      const out = str(item.aggregated_output).replace(/\s+$/, "");
      return [{ kind: "tool_result", ts, id: id || command, content: out || (exit !== null ? `exit code ${exit}` : "done"), isError: (exit !== null && exit !== 0) || failed(str(item.status)) }];
    }
    case "file_change": {
      if (!done) return [];
      const files = (Array.isArray(item.changes) ? item.changes : []).map((c) => rec(c)).filter((c): c is Rec => !!c).map((c) => `${str(c.kind, "update")} ${str(c.path)}`);
      return [{ kind: "tool_call", ts, name: "edit", input: { files }, id: id || "edit" }, { kind: "tool_result", ts, id: id || "edit", content: files.join("\n") || "files changed", isError: false }];
    }
    case "tool_use": case "mcp_tool_call": {
      const name = str(item.name) || str(item.tool) || "tool";
      if (!done) return [{ kind: "tool_call", ts, name, input: item.input ?? item.arguments ?? {}, id: id || name }];
      const raw = item.content ?? item.output ?? item.result ?? item.error;
      return [{ kind: "tool_result", ts, id: id || name, content: errorText(raw) || `${name} done`, isError: item.is_error === true || failed(str(item.status)) }];
    }
    case "error": return done ? [{ kind: "error", ts, text: errorText(item.message ?? item.error) || "error" }] : [];
    default: return [];
  }
}

export function parseLine(line: string, ts: string): Entry[] {
  const p = json(line);
  if (!p) return [];
  const type = str(p.type);
  if (type.startsWith("acpx.")) return parseAcpx(p, ts);
  if (type.startsWith("item.") || type.startsWith("turn.") || type.startsWith("thread.")) return parseCodex(p, ts);
  if (type === "assistant" || type === "user" || type === "result" || type === "system") return parseClaude(p, ts);
  return parseOpenCode(p, ts);
}

// The Paperclip log is NDJSON: {ts, stream, chunk}. stdout chunks are joined and split into lines at \n.
export class LogParser {
  private buf = "";
  private rowBuf = "";
  entries: Entry[] = [];

  // The log is fetched by byte ranges, so the last line of a chunk may be incomplete: keep it until the next one.
  push(ndjson: string) {
    const text = this.rowBuf + ndjson;
    const cut = text.lastIndexOf("\n");
    this.rowBuf = cut >= 0 ? text.slice(cut + 1) : text;
    const complete = cut >= 0 ? text.slice(0, cut) : "";
    for (const row of complete.split("\n")) {
      if (!row.trim()) continue;
      const r = json(row);
      if (!r) continue;
      const ts = str(r.ts);
      if (str(r.stream) !== "stdout") continue;
      this.buf += str(r.chunk);
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (line.startsWith("{")) this.entries.push(...parseLine(line, ts));
      }
    }
  }
}

// ---------- Steps for the feed ----------

export interface Step {
  ts: string;
  kind: "thought" | "reply" | "command" | "read" | "file" | "search" | "Paperclip" | "tool" | "result" | "error";
  text: string;
  detail?: string;
  status?: "ok" | "error" | "running";
}

function inputSummary(name: string, input: unknown): Pick<Step, "kind" | "text"> {
  const i = rec(input) ?? {};
  const n = name.toLowerCase();
  const files = Array.isArray(i.files) ? i.files.map((f) => str(f)).filter(Boolean).join(", ") : "";
  const path = str(i.file_path) || str(i.filePath) || str(i.path) || str(i.notebook_path) || files;
  if (n === "bash" || n.includes("shell") || n === "execute" || str(i.command)) return { kind: "command", text: str(i.command) || str(i.text) || name };
  if (n === "read" || n.includes("read")) return { kind: "read", text: path || str(i.text) || name };
  if (/(edit|write|patch|multiedit|create)/.test(n)) return { kind: "file", text: path || str(i.text) || name };
  if (/(grep|glob|search|find)/.test(n) && !/web|tavily/.test(n)) return { kind: "search", text: str(i.pattern) || str(i.query) || name };
  if (/(web|tavily|fetch|browse)/.test(n)) return { kind: "search", text: str(i.query) || str(i.url) || name };
  if (/paperclip|call_api/.test(n)) {
    const m = str(i.method);
    const p = str(i.path);
    return { kind: "Paperclip", text: m || p ? `${m} ${p}`.trim() : name.replace(/^mcp__paperclip__/, "") };
  }
  return { kind: "tool", text: str(i.text) || name };
}

export function toSteps(entries: Entry[]): Step[] {
  const steps: Step[] = [];
  const byId = new Map<string, Step>();
  let text: Step | null = null;
  for (const e of entries) {
    if (e.kind === "assistant" || e.kind === "thinking") {
      const kind = e.kind === "thinking" ? "thought" : "reply";
      if (text && text.kind === kind) text.text += e.delta ? e.text : `\n${e.text}`;
      else {
        text = { ts: e.ts, kind, text: e.text };
        steps.push(text);
      }
      continue;
    }
    text = null;
    if (e.kind === "tool_call") {
      const s: Step = { ts: e.ts, ...inputSummary(e.name, e.input), status: "running" };
      const prev = e.id ? byId.get(e.id) : undefined;
      if (prev) {
        // ACPX sends updates for the same call: update the step instead of duplicating it.
        if (s.text && s.text !== e.name) prev.text = s.text;
        continue;
      }
      steps.push(s);
      if (e.id) byId.set(e.id, s);
    } else if (e.kind === "tool_result") {
      const s = byId.get(e.id);
      if (s) {
        s.status = e.isError ? "error" : "ok";
        s.detail = e.content.slice(0, 4000);
      }
    } else if (e.kind === "result") {
      if (e.isError) steps.push({ ts: e.ts, kind: "error", text: e.text || "the run ended with an error", status: "error" });
    } else if (e.kind === "error") {
      steps.push({ ts: e.ts, kind: "error", text: e.text, status: "error" });
    }
  }
  // The agent's final reply shows in the feed as a separate message; only intermediate steps stay here.
  return steps.filter((s) => s.text.trim());
}
