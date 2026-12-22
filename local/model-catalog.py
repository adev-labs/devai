#!/usr/bin/env python3
"""Model catalog for Console: reasoning levels and prices, taken from OpenCode and Paperclip
themselves. Arguments: the output of `opencode models --verbose` and JSON lists of the Claude and Codex models. Prints JSON."""
import datetime
import json
import re
import sys

oc_txt = open(sys.argv[1]).read()
models = {}
# `opencode models --verbose` format: a "provider/model" line followed by a JSON object.
for part in re.split(r"\n(?=[A-Za-z0-9._-]+/[^\n{]+\n\{)", "\n" + oc_txt):
    head, _, body = part.strip().partition("\n")
    if not body.strip().startswith("{"):
        continue
    try:
        d = json.loads(body)
    except Exception:
        continue
    cost = d.get("cost") or {}
    caps = d.get("capabilities") or {}
    models[head.strip()] = {
        "adapter": "opencode_local",
        "name": d.get("name") or head,
        "levels": list((d.get("variants") or {}).keys()),
        "key": "variant",
        "input": cost.get("input"), "output": cost.get("output"), "cacheRead": (cost.get("cache") or {}).get("read"),
        "reasoning": bool(caps.get("reasoning")), "toolcall": bool(caps.get("toolcall")),
        "textOnly": (caps.get("output") or {}).get("text", True) and not any((caps.get("output") or {}).get(k) for k in ("image", "audio", "video")),
        "released": d.get("release_date"), "context": (d.get("limit") or {}).get("context"),
        "status": d.get("status"),
    }
try:
    claude = json.load(open(sys.argv[2]))
except Exception:
    claude = []
for m in claude:
    models[m["id"]] = {"adapter": "claude_local", "name": m["name"], "levels": m["levels"], "key": "effort", "subscription": True}
def codex_name(model_id, label):
    # "gpt-5.6-sol" -> "GPT-5.6 Sol"; labels Paperclip already made readable are kept.
    if label != model_id:
        return label
    parts = model_id.split("-")
    if parts[0] == "gpt" and len(parts) > 1:
        return "GPT-" + parts[1] + "".join(" " + p.capitalize() for p in parts[2:])
    return model_id


try:
    codex = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else []
except Exception:
    codex = []
for m in codex:
    models[m["id"]] = {"adapter": "codex_local", "name": codex_name(m["id"], m["name"]), "levels": m["levels"],
                       "key": "modelReasoningEffort", "subscription": True}
if not models:
    sys.exit(1)  # Paperclip is still starting; keep the previous catalog
print(json.dumps({"generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "models": models}, ensure_ascii=False))
