import type { Context } from "hono";

// The board key lives only in the Console server. The browser reaches Paperclip through /api/pc/*,
// and only on the paths listed below; everything else (instance, access, secret values) is closed.
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const ID = "[A-Za-z0-9_-]+";
const rules: [Method[], RegExp][] = [
  [["GET"], /^\/health$/],
  [["GET"], /^\/companies$/],
  [["GET"], new RegExp(`^/companies/${ID}(/(dashboard|agents|projects|issues|issues/count|approvals|activity|heartbeat-runs|routines|chats|attention|sidebar-badges|skills|costs/[a-z-]+|secrets))?$`)],
  [["GET", "POST"], new RegExp(`^/companies/${ID}/chats/${ID}$`)],
  [["POST"], new RegExp(`^/companies/${ID}/(issues|projects|routines)$`)],
  [["POST"], new RegExp(`^/companies/${ID}/issues/${ID}/attachments$`)],
  [["POST"], new RegExp(`^/companies/${ID}/assets/images$`)],
  [["GET", "PATCH", "DELETE"], new RegExp(`^/issues/${ID}$`)],
  [["GET"], new RegExp(`^/issues/${ID}/(comments|activity|runs|attachments|documents|interactions|approvals|work-products|cost-summary)$`)],
  [["POST"], new RegExp(`^/issues/${ID}/(comments|children)$`)],
  // Comments are deleted only through /api/comments/remove, one at a time (see comments.ts).
  [["GET"], new RegExp(`^/issues/${ID}/comments/${ID}$`)],
  [["GET"], new RegExp(`^/issues/${ID}/documents/${ID}$`)],
  [["POST"], new RegExp(`^/issues/${ID}/interactions/${ID}/(respond|accept|reject)$`)],
  [["GET", "PATCH"], new RegExp(`^/agents/${ID}$`)],
  [["GET"], new RegExp(`^/agents/${ID}/(configuration|runtime-state|skills|instructions-bundle)$`)],
  [["POST"], new RegExp(`^/agents/${ID}/(pause|resume|wakeup|runtime-state/reset-session)$`)],
  [["GET"], new RegExp(`^/approvals/${ID}(/(comments|issues))?$`)],
  [["POST"], new RegExp(`^/approvals/${ID}/(approve|reject|request-revision|comments)$`)],
  [["GET"], new RegExp(`^/heartbeat-runs/${ID}(/(events|log|issues))?$`)],
  [["POST"], new RegExp(`^/heartbeat-runs/${ID}/cancel$`)],
  [["GET", "PATCH", "DELETE"], new RegExp(`^/projects/${ID}$`)],
  [["GET"], new RegExp(`^/projects/${ID}/workspaces$`)],
  [["POST"], new RegExp(`^/projects/${ID}/workspaces/${ID}/runtime-services/[a-z-]+$`)],
  [["POST"], new RegExp(`^/execution-workspaces/${ID}/runtime-services/[a-z-]+$`)],
  [["GET", "PATCH"], new RegExp(`^/routines/${ID}$`)],
  [["GET"], new RegExp(`^/routines/${ID}/runs$`)],
  [["POST"], new RegExp(`^/routines/${ID}/(run|triggers)$`)],
  [["PATCH", "DELETE"], new RegExp(`^/routine-triggers/${ID}$`)],
  [["GET", "DELETE"], new RegExp(`^/attachments/${ID}$`)],
  [["GET"], new RegExp(`^/attachments/${ID}/content$`)],
  [["GET"], new RegExp(`^/assets/${ID}/content$`)],
  [["GET"], new RegExp(`^/companies/${ID}/skills/${ID}/files$`)],
  [["PATCH"], new RegExp(`^/companies/${ID}/budgets$`)],
  [["POST"], new RegExp(`^/secrets/${ID}/rotate$`)],
  [["PATCH"], new RegExp(`^/agents/${ID}/budgets$`)],
];

export function isAllowed(method: string, path: string): boolean {
  if (path.includes("..") || path.includes("//")) return false;
  return rules.some(([methods, re]) => (methods as string[]).includes(method) && re.test(path));
}

/** A Paperclip answer other than 2xx; the message keeps the method, path and status. */
export class PaperclipError extends Error {
  constructor(readonly status: number, readonly detail: string, method: string, path: string, body: string) {
    super(`Paperclip ${method} ${path} → ${status}: ${body.slice(0, 300)}`);
  }
}

/** Paperclip answers errors as { error: "..." }; anything else is shown as is. */
function errorText(body: string): string {
  try {
    const e = (JSON.parse(body) as { error?: unknown }).error;
    if (typeof e === "string") return e;
  } catch { /* not JSON */ }
  return body.slice(0, 300);
}

export class Paperclip {
  constructor(private baseUrl: string, private key: () => string) {}

  headers(extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${this.key()}`, accept: "application/json", ...extra };
  }

  async json<T>(method: Method, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api${path}`, {
      // Without a timeout a request to a hung Paperclip would wait forever and hold up the whole chain.
      signal: AbortSignal.timeout(60_000),
      method,
      headers: this.headers(body === undefined ? {} : { "content-type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new PaperclipError(res.status, errorText(text), method, path, text);
    return (text ? JSON.parse(text) : null) as T;
  }

  // Proxy for the browser: body and response are streamed; Paperclip cookies never reach the browser.
  async proxy(c: Context, path: string): Promise<Response> {
    const method = c.req.method;
    if (!isAllowed(method, path)) return c.json({ error: "not_allowed", path }, 403);
    const url = new URL(c.req.url);
    const headers = this.headers();
    const ct = c.req.header("content-type");
    if (ct) headers["content-type"] = ct;
    const hasBody = method !== "GET" && method !== "HEAD";
    const upstream = await fetch(`${this.baseUrl}/api${path}${url.search}`, {
      method,
      headers,
      body: hasBody ? c.req.raw.body : undefined,
      // @ts-expect-error: Node fetch needs duplex for a streamed request body
      duplex: hasBody ? "half" : undefined,
    });
    // content-length is not forwarded: fetch already decompressed Paperclip's gzip, so the length differs.
    const out = new Headers();
    for (const h of ["content-type", "content-disposition", "cache-control", "etag", "last-modified"]) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }
}
