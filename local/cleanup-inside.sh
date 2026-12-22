#!/bin/sh
# Weekly cleanup inside the paperclip container (devai-local ops, as root). Removes only disposable data:
# agent npm/npx caches, /tmp files older than 2 days, run logs older than 60 days, Claude conversation logs
# unchanged for 45 days, OpenCode sessions unchanged for 30+ days, and Paperclip's internal dumps older than 3 days.
# Memory notes (memory/), the database and backups are left alone.
rm -rf /paperclip/.npm/_npx /paperclip/.npm/_cacache /paperclip/.agent-home/.npm/_npx /paperclip/.agent-home/.npm/_cacache
find /tmp -mindepth 1 -maxdepth 1 \( -user node -o -user agent \) -mtime +2 ! -name cc-socks -exec rm -rf {} + 2>/dev/null || true
find /paperclip/instances/default/data/run-logs /paperclip/instances/default/data/workspace-operation-logs \
  -type f -mtime +60 -delete 2>/dev/null || true
find /paperclip/.agent-home/.claude/projects -mindepth 2 -maxdepth 2 \( -name "*.jsonl" -o -type d ! -name memory \) -mtime +45 -exec rm -rf {} + 2>/dev/null || true
sudo -u agent env HOME=/paperclip/.agent-home sh -c '
  cutoff=$(( $(date +%s) * 1000 - 30 * 86400000 ))
  opencode session list --format json 2>/dev/null | node -e "let s=\"\";process.stdin.on(\"data\",d=>s+=d).on(\"end\",()=>{for(const x of JSON.parse(s||\"[]\"))if(x.updated<$cutoff)console.log(x.id)})" |
    while read -r id; do opencode session delete "$id" >/dev/null 2>&1 || true; done
  opencode db "VACUUM" >/dev/null 2>&1 || true
' || true
# Paperclip's own hourly database dumps grow large; devai-local backup makes the real backups.
find /paperclip/instances/default/data/backups -type f -mtime +3 -delete 2>/dev/null || true
echo "cleanup inside: ok"
