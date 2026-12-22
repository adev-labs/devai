#!/usr/bin/env node
// devai: the agents' command for what an agent cannot and must not do on the host by itself:
// show the board a result (artifact), run a project preview, ask for a key or a host action.
// It talks to DevAI Console (inside the docker network) with the current run token (PAPERCLIP_API_KEY).
// Installed into the Paperclip image as /usr/local/bin/devai (local/paperclip.Dockerfile).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const CONSOLE = (process.env.DEVAI_CONSOLE_URL || "http://console:3000").replace(/\/$/, "");
const TOKEN = process.env.PAPERCLIP_API_KEY || "";
const TASK = process.env.PAPERCLIP_TASK_ID || "";

const HELP = `devai: artifacts, previews, keys and host actions through DevAI Console.

  devai publish <file|folder> --title "Home page, option B" [--slug home] [--entry index.html]
                [--kind page|diagram|doc|gallery] [--note "what changed"]
      Show the board a result: a page or mockup (HTML+CSS+JS), a diagram (.mmd/.svg), a document (.md),
      an image gallery. The same --slug = a new version of the same artifact (history and comments are kept).
      The link appears in the issue; the board's comments on the artifact arrive as issue comments.

  devai preview ensure --command "npm start" [--health /healthz] [--env NAME=value ...]
      Live preview of the issue's project; ensure and status print the URL (access: the board's shared password).
      The app listens on $PORT at 0.0.0.0. Secrets are not accepted in --env; use devai secret request.
  devai preview start|stop|restart|status

  devai secret request NAME --why "reason" [--title "Stripe, test mode"] [--how "where to get it"]
      Ask the board for a key. The board enters the value in Console; it then reaches you as the environment
      variable NAME on your next run. Never write the value into issues, comments or files.

  devai ops list
  devai ops run <action> [--params '{"…":"…"}'] --why "reason"
      A host action from the allowlist. Risky ones wait for the board's button: the issue goes to review
      and you wake up with the answer.

  devai whoami

  Common flags: --issue <id> (default: the current issue, $PAPERCLIP_TASK_ID), --json.`;

const SKIP = new Set(["node_modules", ".git", ".next", ".cache", ".turbo", "__pycache__", ".venv"]);
const MAX_FILES = 400;

function parse(argv) {
  const pos = [];
  const flags = { env: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") flags.json = true;
    else if (a === "-h" || a === "--help") flags.help = true;
    else if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
      const v = inline ?? argv[++i];
      if (v === undefined) die(`flag --${k} needs a value`);
      if (k === "env") flags.env.push(v);
      else flags[k] = v;
    } else pos.push(a);
  }
  return { pos, flags };
}

function die(msg, code = 2) {
  process.stderr.write(`devai: ${msg}\n`);
  process.exit(code);
}

async function call(method, path, body, isForm = false) {
  if (!TOKEN) die("no run token (PAPERCLIP_API_KEY): devai works only inside an agent run");
  const headers = { authorization: `Bearer ${TOKEN}` };
  if (TASK) headers["x-paperclip-task"] = TASK;
  if (body && !isForm) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(`${CONSOLE}${path}`, { method, headers, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  } catch (e) {
    die(`Console is unreachable (${CONSOLE}): ${e.cause?.code ?? e.cause?.message ?? e.message}. Do not work around it; report it in the issue.`, 3);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 300) }; }
  if (!res.ok) die(`${res.status}: ${data.error ?? data.result?.message ?? text.slice(0, 300)}`, res.status === 401 ? 4 : 1);
  return data;
}

function out(flags, data, human) {
  process.stdout.write(flags.json ? `${JSON.stringify(data, null, 2)}\n` : `${human}\n`);
}

function walk(root) {
  const st = statSync(root);
  if (st.isFile()) return [{ path: basename(root), abs: root }];
  const files = [];
  const go = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name) || e.name.startsWith(".")) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) go(abs);
      else if (e.isFile()) {
        files.push({ path: relative(root, abs).split("\\").join("/"), abs });
        if (files.length > MAX_FILES) die(`more than ${MAX_FILES} files in the folder; publish the built result (dist/), not the sources`);
      }
    }
  };
  go(root);
  return files;
}

async function publish(pos, flags) {
  const target = pos[0];
  if (!target) die("name a file or folder: devai publish ./dist --title \"…\"");
  if (!flags.title) die("--title is required: it is what the board sees");
  const root = resolve(target);
  const files = walk(root);
  if (!files.length) die("no files to publish");
  const fd = new FormData();
  for (const k of ["title", "slug", "kind", "entry", "note", "issue"]) if (flags[k]) fd.set(k, flags[k]);
  fd.set("paths", JSON.stringify(files.map((f) => f.path)));
  for (const f of files) fd.append("file", new Blob([readFileSync(f.abs)]), basename(f.path));
  const r = await call("POST", "/api/agent/artifacts", fd, true);
  out(flags, r, `Published: "${flags.title}", version ${r.version} (${r.kind}).\n${r.url}\nThe link is already in the issue. For a new version use the same --slug${flags.slug ? ` (${flags.slug})` : ""}.`);
}

async function ops(action, params, why, flags) {
  const r = await call("POST", "/api/agent/ops", { action, params, why: why ?? "", issue: flags.issue });
  if (r.status === "pending") out(flags, r, "Waiting for the board: a card is on the issue and the issue is in review. You will wake up with the answer; end this run, do not wait in a loop.");
  else if (r.status === "failed") { out(flags, r, `Not done: ${r.result?.message ?? "?"}`); process.exit(1); }
  else out(flags, r, r.result?.message ?? "Done.");
}

const { pos, flags } = parse(process.argv.slice(2));
const [cmd, sub, ...rest] = pos;
if (!cmd || flags.help || cmd === "help") { process.stdout.write(`${HELP}\n`); process.exit(0); }

switch (cmd) {
  case "whoami": {
    const r = await call("GET", "/api/agent/whoami");
    out(flags, r, `${r.name} (${r.role}), issue: ${TASK || "-"}`);
    break;
  }
  case "publish":
    await publish([sub, ...rest].filter(Boolean), flags);
    break;
  case "preview": {
    const action = sub || "status";
    if (!["ensure", "start", "stop", "restart", "status"].includes(action)) die("devai preview ensure|start|stop|restart|status");
    const params = {};
    if (action === "ensure") {
      if (!flags.command) die("--command is required, for example --command \"npm start\"");
      params.command = flags.command;
      if (flags.health) params.health = flags.health;
      if (flags.env.length) {
        params.env = Object.fromEntries(flags.env.map((kv) => {
          const i = kv.indexOf("=");
          if (i < 1) die(`--env expects NAME=value, got: ${kv}`);
          return [kv.slice(0, i), kv.slice(i + 1)];
        }));
      }
    }
    await ops(`preview.${action}`, params, flags.why, flags);
    break;
  }
  case "secret": {
    if (sub !== "request" || !rest[0]) die("devai secret request NAME --why \"…\"");
    if (!flags.why) die("--why is required: the board must know why the key is needed");
    const r = await call("POST", "/api/agent/secret-request", { key: rest[0], title: flags.title, why: flags.why, how: flags.how, issue: flags.issue });
    out(flags, r, r.duplicate
      ? `A request for ${rest[0]} is already waiting for the board; no need to repeat it.`
      : `Key request ${rest[0]} sent to the board: a card is on the issue and the issue is in review. When the board enters the value you will wake up with the key in $${rest[0]}. End this run.`);
    break;
  }
  case "ops": {
    if (sub === "list" || !sub) {
      const r = await call("GET", "/api/agent/ops");
      out(flags, r, r.map((a) => `${a.name}${a.approval ? "  [needs board approval]" : ""}\n    ${a.summary}\n    params: ${a.params}`).join("\n"));
    } else if (sub === "run") {
      if (!rest[0]) die("devai ops run <action> --why \"…\"");
      let params = {};
      if (flags.params) { try { params = JSON.parse(flags.params); } catch { die("--params must be a JSON object"); } }
      await ops(rest[0], params, flags.why, flags);
    } else die("devai ops list | devai ops run <action>");
    break;
  }
  default:
    die(`unknown command "${cmd}". devai help`);
}
