#!/usr/bin/env python3
"""Apply company/company.json to Paperclip: company settings, company skills and agents
(instructions, adapter, heartbeat, permissions, budgets, skills). Idempotent.

Run: devai-local sync [--force] [--dry-run] [--push-runtime] [--pull]
--force         overwrite AGENTS.md and skill files even if they were edited in Console since the last sync
--dry-run       only show what would change
--push-runtime  overwrite adapter, model, reasoning level and budgets with the values from company.json
--pull          only print the current adapter, model and reasoning level of each agent (JSON), to update company.json

Adapter, model, reasoning level (adapterType, model, variant, effort) and budgets (company and agents)
belong to Console and the Paperclip panel: sync leaves them alone for existing agents unless --push-runtime is given.
company.json sets them only when an agent is created and serves as a snapshot that --pull refreshes.
"""
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DEVAI_HOME = os.path.expanduser(os.environ.get("DEVAI_HOME", "~/DevAI"))
API = os.environ.get("PAPERCLIP_API", "http://localhost:8430/api")
TOKEN = open(os.environ.get("PAPERCLIP_BOARD_KEY_FILE", os.path.join(DEVAI_HOME, "secrets", "board-api-key"))).read().strip()
STATE_FILE = os.path.join(os.environ.get("SYNC_STATE_DIR", os.path.join(DEVAI_HOME, "state", "company")), ".sync-state.json")
FORCE = "--force" in sys.argv
DRY = "--dry-run" in sys.argv
PUSH_RUNTIME = "--push-runtime" in sys.argv
PULL = "--pull" in sys.argv
RUNTIME_KEYS = ("model", "variant", "effort")
ENGINE_INDEPENDENT = ("env", "timeoutSec", "graceSec")


def api(method, path, body=None, ok_missing=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        if ok_missing and e.code == 404:
            return None
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read().decode()[:600]}")


def write(method, path, body):
    if DRY:
        print(f"   [dry-run] {method} {path}")
        return None
    return api(method, path, body)


def items(resp):
    if isinstance(resp, list):
        return resp
    for k in ("items", "agents", "skills", "secrets", "data"):
        if isinstance(resp, dict) and isinstance(resp.get(k), list):
            return resp[k]
    return []


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def read(rel):
    with open(os.path.join(HERE, rel), encoding="utf-8") as f:
        return f.read()


spec = json.loads(read("company.json"))
# Placeholders in instructions and skills; the values come from $DEVAI_HOME/config.env (devai-local setup).
PLACEHOLDERS = {
    "{{BOARD_LANGUAGE}}": os.environ.get("DEVAI_BOARD_LANGUAGE") or spec.get("boardLanguage") or "English",
}


def fill(text):
    for k, v in PLACEHOLDERS.items():
        text = text.replace(k, v)
    return text
companies = items(api("GET", "/companies"))
if not companies:
    raise SystemExit("Paperclip has no company yet: run devai-local setup first")
C = companies[0]["id"]

if PULL:
    snapshot = {}
    for a in items(api("GET", f"/companies/{C}/agents")):
        if a.get("status") == "terminated":
            continue
        cfg = a.get("adapterConfig") or {}
        snapshot[a["name"]] = {"adapterType": a["adapterType"], **{k: cfg[k] for k in RUNTIME_KEYS if k in cfg}}
    print(json.dumps(snapshot, ensure_ascii=False))
    sys.exit(0)
state = json.load(open(STATE_FILE)) if os.path.exists(STATE_FILE) else {}

# 1. Company
print("== company")
co = spec["company"]
# Name, description and budget are set once; after that they belong to Console and a sync does not roll them back.
first = not state.get("company:initialized")
write("PATCH", f"/companies/{C}", {k: co[k] for k in (("name", "description") if first else ()) + ("requireBoardApprovalForNewAgents",)})
if first or PUSH_RUNTIME:
    write("PATCH", f"/companies/{C}/budgets", {"budgetMonthlyCents": co["budgetMonthlyCents"]})
if not DRY:
    state["company:initialized"] = True

# 2. Company skills
print("== company skills")
skill_keys = {}
existing_skills = items(api("GET", f"/companies/{C}/skills"))


def skill_files(d):
    """Every .md file of a skill (SKILL.md and nested ones): relative path → text."""
    out = {}
    base = os.path.join(HERE, d)
    for root, _dirs, files in os.walk(base):
        for f in sorted(files):
            if f.endswith(".md") and not f.startswith("._"):  # ._* are macOS metadata files
                rel = os.path.relpath(os.path.join(root, f), base)
                out[rel.replace(os.sep, "/")] = fill(read(os.path.join(d, rel)))
    return out


for s in spec["companySkills"]:
    files = skill_files(s["dir"])
    md = files["SKILL.md"]
    digest = sha("".join(f"{k}\n{v}" for k, v in sorted(files.items())))
    found = next((x for x in existing_skills if x.get("slug") == s["slug"]), None)
    changed = state.get(f"skill:{s['slug']}") != digest or FORCE
    if not found:
        print(f" + create skill {s['slug']}")
        found = write("POST", f"/companies/{C}/skills", {
            "name": s["name"], "slug": s["slug"], "markdown": md, "sharingScope": "company",
            "authorName": "DevAI board",
        }) or {"key": f"<new>/{s['slug']}", "id": None}
    elif changed:
        print(f" ~ update skill {s['slug']}")
    else:
        print(f" = skill {s['slug']} unchanged")
    if changed and found.get("id"):
        # Repository files are overwritten unless the board edited them in Console since the last sync (then they are
        # kept, like AGENTS.md); files maintained by Console (such as PERMISSIONS.md) are left alone.
        for rel, content in files.items():
            key = f"skill-file:{s['slug']}/{rel}"
            if state.get(key) and not FORCE:
                remote = api("GET", f"/companies/{C}/skills/{found['id']}/files?path={rel}", ok_missing=True) or {}
                if sha(remote.get("content", "")) != state[key]:
                    print(f"   ! {rel} of {s['slug']} was edited in Console; kept. Rerun with --force to replace it with the repository version.")
                    continue
            write("PATCH", f"/companies/{C}/skills/{found['id']}/files", {"path": rel, "content": content})
            if not DRY:
                state[key] = sha(content)
    if not DRY:
        state[f"skill:{s['slug']}"] = digest
    skill_keys[f"@company/{s['slug']}"] = found["key"]


# Paperclip catalog skills referenced by agents are installed into the company once.
wanted = {k for a in spec["agents"] for k in a.get("skills", [])} | set(spec.get("baseSkills", []))
installed = {x.get("key") for x in existing_skills}
missing = sorted(k for k in wanted if k.startswith(("paperclipai/bundled/", "paperclipai/optional/")) and k not in installed)
if missing:
    catalog = {c["key"]: c["id"] for c in items(api("GET", "/skills/catalog"))}
    for k in missing:
        if k not in catalog:
            sys.exit(f"skill {k} is not in the Paperclip catalog: fix company.json")
        print(f" + install catalog skill {k}")
        write("POST", f"/companies/{C}/skills/install-catalog", {"catalogSkillId": catalog[k]})


def resolve_skills(keys):
    return [skill_keys.get(k, k) for k in keys]


# 3. Agents
secret_ids = {s["key"]: s["id"] for s in items(api("GET", f"/companies/{C}/secrets"))}

print("== agents")
core = read("shared/CORE.md")
agents = {a["name"]: a for a in items(api("GET", f"/companies/{C}/agents")) if a.get("status") != "terminated"}

for a in spec["agents"]:
    name = a["name"]
    if a.get("bench") and not a.get("active"):
        # A bench role: prepared but not hired ("active": true in company.json hires it on the next sync).
        print(f" · bench {name} (not hired)")
        continue
    instructions = fill(core.rstrip() + "\n\n---\n\n" + read(a["roleFile"]))
    reports_to = agents.get(a["reportsTo"], {}).get("id", "<new>") if a["reportsTo"] else None
    runtime = {"heartbeat": a["heartbeat"]}
    skills = resolve_skills(spec["baseSkills"] + a["skills"])
    adapter_config = dict(a["adapterConfig"])
    current_env = ((agents.get(name) or {}).get("adapterConfig") or {}).get("env") or {}
    if name not in agents or PUSH_RUNTIME:
        # Secrets go only to agents that list them (secretEnv: ENV_VAR -> secret key), on hire. After that the
        # bindings belong to Console (Models and accounts, Keys), so a later sync keeps the agent's env as it is.
        refs = {var: {"type": "secret_ref", "secretId": secret_ids[key], "version": "latest"}
                for var, key in a.get("secretEnv", {}).items() if key in secret_ids}
        adapter_config["env"] = {**current_env, **refs}
    else:
        adapter_config["env"] = current_env
    fields = {
        "role": a["role"], "title": a["title"], "icon": a["icon"], "reportsTo": reports_to,
        "capabilities": a["capabilities"], "adapterType": a["adapterType"],
        "adapterConfig": adapter_config, "runtimeConfig": runtime,
    }

    agent = agents.get(name)
    if not agent:
        print(f" + create {name}")
        # The company requires approval for new agents, so even the board hires through a request + approve.
        hire = write("POST", f"/companies/{C}/agent-hires", {
            "name": name, **fields, "desiredSkills": skills,
            "budgetMonthlyCents": a["budgetMonthlyCents"], "permissions": a["permissions"],
            "instructionsBundle": {"entryFile": "AGENTS.md", "files": {"AGENTS.md": instructions}},
        })
        if DRY:
            agents[name] = {"id": "<new>"}
            continue
        agent = hire.get("agent") or hire
        approval = hire.get("approval") or {}
        if approval.get("id") and approval.get("status") not in ("approved",):
            print(f"   approve hire {name}")
            api("POST", f"/approvals/{approval['id']}/approve", {"decisionNote": "Approved by the board via company sync (config in git)."})
        agents[name] = api("GET", f"/agents/{agent['id']}")
        state[f"agents-md:{name}"] = sha(instructions)
    else:
        print(f" ~ update {name}")
        patch = dict(fields)
        if not PUSH_RUNTIME:
            # Adapter, model and reasoning belong to the panel: not overwritten, only reported when they differ.
            current = agent.get("adapterConfig") or {}
            drift = [f"{k}: panel={current.get(k)!r} repo={a['adapterConfig'].get(k)!r}"
                     for k in RUNTIME_KEYS if current.get(k) != a["adapterConfig"].get(k)]
            if agent.get("adapterType") != a["adapterType"]:
                drift.insert(0, f"adapterType: panel={agent.get('adapterType')!r} repo={a['adapterType']!r}")
            if drift:
                print("   runtime from the panel kept (" + "; ".join(drift) + "); run with --pull to update company.json")
            patch.pop("adapterType")
            if agent.get("adapterType") == a["adapterType"]:
                patch["adapterConfig"] = {k: v for k, v in adapter_config.items() if k not in RUNTIME_KEYS}
            else:
                # The agent runs on another engine now: settings of the repo's engine (Claude flags, turn limits)
                # would break its runs, so only engine-independent ones are sent.
                patch["adapterConfig"] = {k: v for k, v in adapter_config.items() if k in ENGINE_INDEPENDENT}
        write("PATCH", f"/agents/{agent['id']}", patch)
        remote = api("GET", f"/agents/{agent['id']}/instructions-bundle/file?path=AGENTS.md", ok_missing=True)
        remote_text = (remote or {}).get("content", "")
        last = state.get(f"agents-md:{name}")
        if remote_text == instructions:
            print("   AGENTS.md unchanged")
        elif last and sha(remote_text) != last and not FORCE:
            print(f"   ! AGENTS.md of {name} was edited outside git; skipped. Review it, port the changes to the repo, rerun with --force.")
        else:
            print("   AGENTS.md updated")
            base = {"baseHash": remote["contentHash"]} if remote else {"baseRevisionId": None}
            write("PUT", f"/agents/{agent['id']}/instructions-bundle/file",
                  {"path": "AGENTS.md", "content": instructions, "clearLegacyPromptTemplate": True, **base})
            if not DRY:
                state[f"agents-md:{name}"] = sha(instructions)
        write("POST", f"/agents/{agent['id']}/skills/sync", {"mode": "replace", "desiredSkills": skills})

    aid = agents[name]["id"]
    if DRY and aid == "<new>":
        continue
    write("PATCH", f"/agents/{aid}/permissions", a["permissions"])
    if PUSH_RUNTIME:  # an agent's budget is set on hire, later in Console (agent settings)
        write("PATCH", f"/agents/{aid}/budgets", {"budgetMonthlyCents": a["budgetMonthlyCents"]})

# 4. Routines: created once by title; later changes are made in Paperclip and are not rolled back.
print("== routines")
existing_routines = {r["title"] for r in items(api("GET", f"/companies/{C}/routines"))}
for r in spec.get("routines", []):
    if r["title"] in existing_routines:
        continue
    owner = agents.get(r["agent"], {}).get("id")
    if not owner or owner == "<new>":
        print(f"   {r['title']}: agent {r['agent']} does not exist yet, skipped")
        continue
    print(f"   {r['title']} created ({r['cron']}, {os.environ.get('DEVAI_TZ') or 'UTC'})")
    created = write("POST", f"/companies/{C}/routines", {"title": r["title"], "description": r["description"], "assigneeAgentId": owner})
    if created:
        write("POST", f"/routines/{created['id']}/triggers",
              {"kind": "schedule", "cronExpression": r["cron"], "timezone": os.environ.get("DEVAI_TZ") or "UTC"})

if not DRY:
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    with open(STATE_FILE, "w") as f:
        json.dump(state, f, indent=2)

# 5. Result
print("== result")
for a in items(api("GET", f"/companies/{C}/agents")):
    if a.get("status") == "terminated":
        continue
    cfg = a.get("adapterConfig") or {}
    hb = (a.get("runtimeConfig") or {}).get("heartbeat", {})
    level = cfg.get("effort") or cfg.get("variant") or "-"
    print(f" {a['name']:<18} {a['status']:<9} {a['adapterType']:<15} {cfg.get('model') or '':<30} "
          f"level={level:<8} timer={hb.get('enabled')} budget=${(a.get('budgetMonthlyCents') or 0) / 100:.2f}")
