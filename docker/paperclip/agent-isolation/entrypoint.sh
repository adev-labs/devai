#!/bin/sh
# Image entrypoint for Paperclip with agent isolation. Runs as root, prepares permissions and switches
# to the node user, like the stock docker-entrypoint.sh but without a recursive
# `chown -R node /paperclip` (which would take the agent's files away from it on every start).
#
# /paperclip layout:
#   closed to agents:    secrets, backups and server data (instances/default/data), locks,
#                        the /paperclip root (Paperclip code and npm cache), server configs;
#   writable by agents:  workspaces, previews, agent home folders (instructions, memory),
#                        the shared Claude config, their own home /paperclip/.agent-home;
#   readable by agents:  skills and the run skill bundles (runtime-context-assets).
set -e
H=/paperclip
I=$H/instances/default

if [ "$(id -u)" -ne 0 ]; then exec "$@"; fi

# Folders written by both the server and the agents: owned by node, agent access through ACLs,
# including new files (default ACL).
shared_rw() {
  for d in "$@"; do
    mkdir -p "$d"
    chown node:node "$d"
    setfacl -R -m u:agent:rwX -m g::rwX "$d"
    setfacl -R -d -m u:agent:rwX -m g::rwX -m u:node:rwX "$d"
  done
}

# The agent's home.
A=$H/.agent-home
if [ ! -d "$A" ]; then
  mkdir -p "$A/.config" "$A/.local/share" "$A/.local/state" "$A/.cache" "$A/.npm"
  chown -R agent:node "$A"
fi
chown agent:node "$A"
shared_rw "$A"

mkdir -p $H/workspaces $H/previews $I/workspaces $I/projects $I/companies
shared_rw $H/workspaces $H/previews $I/workspaces $I/projects $I/companies $H/.claude

# The ChatGPT sign-in for Codex agents (/paperclip/.codex) belongs to the server, which checks it before a run. The agent
# gets read and write access to the sign-in file only while Codex runs are active (as-agent): Codex refreshes the token
# in place. No run is active at start, so access left by a crash is removed.
mkdir -p $H/.codex
rm -rf $H/.codex/.runs
setfacl -R -b $H/.codex
chown -R node:node $H/.codex
chmod 700 $H/.codex

# Entering instances/default only grants passage to what is allowed; closed folders are 700.
# On a fresh volume mkdir above creates these as root, so the owner is set explicitly.
chown node:node $H/instances $I
chmod 750 $H/instances $I
for d in $I/secrets $I/locks $I/ai-local-logins $I/data; do
  [ -d "$d" ] && chmod 700 "$d"
done
if [ -d $I/runtime-context-assets ]; then
  chmod 750 $I/runtime-context-assets
  setfacl -R -m u:agent:rX $I/runtime-context-assets
  setfacl -R -d -m u:agent:rX -m u:node:rwX $I/runtime-context-assets
fi

# The /paperclip root and Paperclip's npm cache (it holds the server adapter code) are not writable by agents.
chown node:node $H
chmod 755 $H
# Files root left there (image build, maintenance) would make npm fail for the server.
find $H/.npm ! -user node -exec chown node:node {} + 2>/dev/null || true
find $H/.npm -perm /g+w -exec chmod g-w {} + 2>/dev/null || true

exec gosu node "$@"
