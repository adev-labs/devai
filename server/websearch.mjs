#!/usr/bin/env node
// websearch: web search for agents with automatic failover between services.
// Services: You.com (free MCP, ~100 queries/day), Exa (free MCP, rate-limited),
// DeepSeek Search (DEEPSEEK_API_KEY, $0.75 per 1000 queries), Tavily (key, ~1000 credits/month).
// If a service is down, hits its limit or finds nothing, the next one is used.
// Usage: websearch "query" [-n 5] [--verify] [--only you|exa|deepseek|tavily]
// Two orders:
//   topic search (default): You.com → DeepSeek → Exa → Tavily: fresh news with dates;
//   --verify (fact check):   Exa → DeepSeek → You.com → Tavily: primary sources first.
// WEBSEARCH_ORDER overrides the order.

const args = process.argv.slice(2);
let n = 5;
let only = null;
let verify = false;
const words = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "-n") n = Math.max(1, Math.min(20, Number(args[++i]) || 5));
  else if (args[i] === "--only") only = args[++i];
  else if (args[i] === "--verify") verify = true;
  else if (args[i] === "-h" || args[i] === "--help") usage(0);
  else words.push(args[i]);
}
const query = words.join(" ").trim();
if (!query) usage(2);

function usage(code) {
  console.error('usage: websearch "query" [-n 5] [--verify] [--only you|exa|deepseek|tavily]');
  process.exit(code);
}

const TIMEOUT_MS = 25_000;
const clip = (s, max = 600) => (s && s.length > max ? `${s.slice(0, max)}…` : s ?? "");

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${clip(text, 200)}`);
  return text;
}

// MCP over HTTP: the reply comes as SSE (`data: {...}`) or as plain JSON.
async function mcpCall(url, name, args) {
  const text = await post(url, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const messages = text.includes("data:")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)))
    : [JSON.parse(text)];
  const reply = messages.find((m) => m.id === 1 || m.result || m.error);
  if (!reply) throw new Error("empty reply");
  if (reply.error) throw new Error(reply.error.message ?? JSON.stringify(reply.error));
  const content = (reply.result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  if (reply.result?.isError) throw new Error(clip(content, 200) || "service error");
  return content;
}

const providers = {
  async you() {
    const raw = await mcpCall("https://api.you.com/mcp?profile=free", "you-search", { query, count: n });
    const data = JSON.parse(raw).results ?? {};
    return [...(data.web ?? []), ...(data.news ?? [])].slice(0, n).map((r) => ({
      title: r.title,
      url: r.url,
      date: r.page_age ?? r.age ?? null,
      snippet: (r.contents?.highlights ?? [r.description]).filter(Boolean).join(" … "),
    }));
  },
  async exa() {
    const raw = await mcpCall("https://mcp.exa.ai/mcp", "web_search_exa", { query, objective: query, numResults: n });
    // Exa sometimes sends errors (such as rate limits) as plain text, without isError.
    if (raw.trim() && !/^URL: /m.test(raw)) throw new Error(`unexpected reply: ${clip(raw.trim(), 150)}`);
    return raw
      .split(/\n---\n/)
      .map((block) => {
        const field = (k) => block.match(new RegExp(`^${k}: (.*)$`, "m"))?.[1]?.trim() ?? null;
        const highlights = block.split(/^Highlights:\s*$/m)[1] ?? block.split(/^Text:\s*$/m)[1] ?? "";
        return { title: field("Title"), url: field("URL"), date: field("Published"), snippet: highlights.trim() };
      })
      .filter((r) => r.url)
      .slice(0, n);
  },
  async deepseek() {
    if (!process.env.DEEPSEEK_API_KEY) throw new Error("no DEEPSEEK_API_KEY");
    // DeepSeek search: its own index; each result has an authority level (0–4) and relevance (0–3).
    const raw = await post(
      "https://api.deepseek.com/v1/tools/search",
      { query: query.slice(0, 128), count: n },
      { authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    );
    // DeepSeek returns the same article in several translations: keep one per publisher,
    // and only Latin-script titles when the query itself is in Latin script.
    const latinQuery = !/[^\u0000-\u024F]/.test(query);
    const seen = new Set();
    return (JSON.parse(raw).results ?? []).filter((r) => {
      if (latinQuery && /[^\u0000-\u024F\u2000-\u206F\u20A0-\u20CF]/.test(r.title ?? "")) return false;
      const host = String(r.url).replace(/^https?:\/\/(www\.)?/, "").split("/")[0];
      const brand = host.split(".").slice(-2, -1)[0] ?? host;
      if (seen.has(brand)) return false;
      seen.add(brand);
      return true;
    }).map((r) => ({
      title: r.title,
      url: r.url,
      date: r.date ?? null,
      meta: `authority ${r.authority ?? "?"}/4 · relevance ${typeof r.rerank_score === "number" ? r.rerank_score.toFixed(1) : "?"}/3${r.site_name ? ` · ${r.site_name}` : ""}`,
      snippet: r.summary || r.snippet,
    }));
  },
  async tavily() {
    if (!process.env.TAVILY_API_KEY) throw new Error("no TAVILY_API_KEY");
    const raw = await post(
      "https://api.tavily.com/search",
      { query, search_depth: "basic", max_results: n },
      { authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
    );
    return (JSON.parse(raw).results ?? []).map((r) => ({ title: r.title, url: r.url, date: r.published_date ?? null, snippet: r.content }));
  },
};

const order = only ? [only] : (process.env.WEBSEARCH_ORDER ?? (verify ? "exa,deepseek,you,tavily" : "you,deepseek,exa,tavily")).split(",").map((s) => s.trim());
const failures = [];
for (const name of order) {
  const run = providers[name];
  if (!run) {
    failures.push(`${name}: unknown service`);
    continue;
  }
  try {
    const results = await run();
    if (!results.length) {
      failures.push(`${name}: nothing found`);
      continue;
    }
    if (failures.length) console.error(`websearch: switched to ${name} (${failures.join("; ")})`);
    console.log(`provider: ${name}\nquery: ${query}\n`);
    results.forEach((r, i) => {
      console.log(`${i + 1}. ${r.title ?? "(untitled)"}\n   ${r.url}${r.date ? `\n   date: ${r.date}` : ""}${r.meta ? `\n   ${r.meta}` : ""}\n   ${clip(r.snippet).replace(/\s*\n\s*/g, " ")}\n`);
    });
    process.exit(0);
  } catch (err) {
    failures.push(`${name}: ${clip(err.message ?? String(err), 200)}`);
  }
}
console.error(`websearch: all services failed: ${failures.join("; ")}`);
process.exit(1);
