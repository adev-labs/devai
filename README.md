# DevAI

A self-hosted AI software studio: a team of agents (CEO, CTO, engineer, QA, researcher and specialists) that plans, builds, reviews and reports on software projects, and a console where you, the owner, talk to them and make decisions.

![Overview](docs/screenshots/overview.png)

DevAI runs on [Paperclip](https://github.com/paperclipai/paperclip), an open-source control plane for agent companies (org chart, issues, approvals, budgets, heartbeats). It adds three things on top:

- **DevAI Console**, the web UI you work in: chats with agents, live work logs, decisions in one inbox, artifact review with point-and-click comments, models and accounts, team, schedules, costs and backups. Paperclip's own panel stays available, but nothing requires it.
- **Company as code** (`company/`): the starting team, role instructions, shared rules and skills live in the repository; after setup Console edits the live company.
- **A hardened local runtime**: everything runs in Docker on your machine, agents run as an isolated user without platform secrets, and a host firewall lets containers reach only the internet.

Paperclip itself is not modified: the official image is pinned by digest and extended.

## Requirements

| Platform | What you need |
|---|---|
| macOS (Apple Silicon or Intel) | [Homebrew](https://brew.sh), then `brew install colima docker docker-compose docker-buildx jq`. Docker runs inside a dedicated Colima VM; Docker Desktop is not used. |
| Linux | Docker Engine with the compose and buildx plugins ([install](https://docs.docker.com/engine/install/)), your user in the `docker` group, `jq`, `python3`, `sudo`, systemd. |
| Windows | WSL2 with a Linux distribution (Ubuntu recommended), systemd enabled (`/etc/wsl.conf`: `[boot]` `systemd=true`), and Docker Engine installed **inside** the distribution as on Linux. |

Docker Desktop and rootless Docker are refused on purpose: the firewall has to run where Docker's network bridge lives, and both keep it out of reach.

Resources: about 4 CPU cores, 8 GB of memory and 60 GB of disk for the stack (on macOS the VM size is set with `DEVAI_VM_CPU`, `DEVAI_VM_MEMORY`, `DEVAI_VM_DISK` before the first setup).

On macOS, if `docker compose` is not found after the Homebrew install, add the plugin directory to `~/.docker/config.json`:

```json
{ "cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"] }
```

On Linux and WSL2, after `sudo usermod -aG docker $USER` open a new login shell (or run `newgrp docker`) before `setup`; the background job picks up the group by itself.

## Install

```bash
git clone https://github.com/adev-labs/devai.git
cd devai
local/devai-local setup      # first run: 10-15 minutes and a 2-3 GB download, mostly image builds
```

`setup` asks for your time zone, the language agents use with you (English by default) and a Console password (12+ characters). It generates the stack secrets, builds the images, creates the company and its agents from `company/`, puts `devai-local` on your PATH, installs the background job and opens Console at **http://localhost:8420**. If a default port is taken by another program, `setup` picks free ones, saves them and prints the addresses.

For an unattended install pass the password in `DEVAI_CONSOLE_PASSWORD`. If you lose it, `devai-local reset-password` sets a new one and signs out every session.

## Get started

The Console overview shows a four-step checklist; everything happens in the browser.

1. **Connect a way to use models** (Settings → Models and accounts):
   - **Start free**: OpenCode Zen's free models work without any key. Good for trying DevAI; quality and speed vary.
   - **Claude subscription** (Pro or Max): press Connect, then **Sign in with Claude**, sign in and paste the code Claude shows; it connects by itself. Nothing needs to be installed on your computer: the sign-in runs inside DevAI. If you already have a token from `claude setup-token`, paste it instead. Agents on Claude spend the plan's limits, not money.
   - **ChatGPT subscription** (Plus or Pro, *experimental*): press Connect, open the link Console shows and enter the one-time code. Agents on OpenAI models then run through Codex and spend the plan's limits.
   - **API keys** for OpenRouter (one key for hundreds of models), Anthropic, OpenAI, Google Gemini, DeepSeek, xAI, Mistral, Moonshot, Z.ai, Alibaba Cloud, Groq, Fireworks or DeepInfra. Keys stay on your machine (`$DEVAI_HOME/secrets/providers.env`), are never shown again, and can be replaced or removed.
2. **Choose a model for every agent** (Team → Models). Console suggests one per role from what you connected: a subscription or a strong model for the CEO and CTO, a mid-priced one for builders, an inexpensive capable one for support roles. Review and apply.
3. **Connect GitHub** (optional): a token lets the agents you pick keep each project in a private repository. Without it projects stay on this machine.
4. **Message the CEO** with what you want built, in plain words. The CEO plans the work, hands it out and reports back; anything risky or paid comes to you for a decision.

![Models and accounts](docs/screenshots/models.png)

## Working with the team

- **Chats** with any agent, with the live work log of each run. **Waiting for me** collects approvals and questions, and the standing permissions you granted.
- **Team**: model, reasoning level and monthly budget per agent. **Add agent** hires a new one from an existing agent as a template (skills, permissions, company rules) with its own role text; an agent can be paused or removed.
- **Role and lessons** on an agent's page: its role instructions, the company rules shared by every agent, and the lessons it recorded.
- **Schedules**: recurring work for any agent (daily, weekdays, weekly, monthly, every few hours or a cron expression), plus the system jobs.
- **Costs and quotas**: spend by agent, project and model. A budget pauses an agent when reached; the company limit applies on top.
- **Web search**: Claude and Codex agents use the search built into their engines (included in the subscription; switch it off in Settings → Models and accounts → Web search). Agents on API-key models use DevAI search, which tries You.com and Exa (free), DeepSeek Search (with a DeepSeek key) and Tavily (with its key) in turn. Team → Models shows how each agent searches.
- **Settings**: models and accounts, keys for other services agents use, notifications to phone and desktop, the activity log, backups, sign-in security, previews, budgets.

![Team models](docs/screenshots/team-models.png)

## Daily use

| Task | Command |
|---|---|
| Start the stack and open Console | `devai-local` |
| Open Console | `devai-local open` |
| Stop everything (data is kept) | `devai-local down` |
| What is running | `devai-local status` |
| Logs | `devai-local logs paperclip` (or `console`, `db`, `caddy`) |
| Back up now | `devai-local backup` (or the button in Console) |
| Set a new Console password (the old one is lost) | `devai-local reset-password` |
| Restore | `devai-local restore <archive>` |
| After `git pull` | `devai-local update` |
| Apply changes made in `company/` | `devai-local sync --dry-run`, then `devai-local sync` |
| Remove the background job and the PATH link | `devai-local uninstall` |
| Delete DevAI completely: the stack, company data, secrets, backups, the firewall and the VM (the code stays) | `devai-local remove` |
| All commands | `devai-local help` |

Backups run every day and the last 14 are kept in `$DEVAI_HOME/backups`; `DEVAI_AUTO_BACKUP=0` or another `DEVAI_BACKUP_KEEP` in `$DEVAI_HOME/config.env` changes that.

Addresses (bound to 127.0.0.1, reachable only from this machine; default ports shown):

| Address | What |
|---|---|
| http://localhost:8420 | Console |
| http://127.0.0.1:8420 | agent artifacts (a separate host, so Console cookies never reach agent-written code) |
| http://localhost:8430 | stock Paperclip panel, optional (credentials in `$DEVAI_HOME/secrets/paperclip-admin`) |
| http://127.0.0.1:4101-4110 | project previews (user `board`, password in Console → Settings → Previews) |

### Ports and network

Settings in `$DEVAI_HOME/config.env`:

| Setting | Default | What |
|---|---|---|
| `DEVAI_PORT` | `8420` | Console and artifacts |
| `DEVAI_ADMIN_PORT` | `8430` | stock Paperclip panel |
| `DEVAI_PREVIEW_PORTS` | `4101-4110` | project previews, one port per project |
| `DEVAI_SUBNET` | `172.30.42.0/24` | the stack's Docker network; change it before the first `setup` if it overlaps a network you use (VPN, office LAN) |

After changing a port run `devai-local down` and `devai-local`. Before starting, `devai-local` checks that its ports are free and names any port another program holds. Previews move to the new range the next time an agent runs `devai preview ensure`.

Agents keep working while the browser tab is closed, as long as the stack runs and the machine is awake. On macOS the background job keeps the Mac from idle sleep while the stack is up.

## The background job

The background job (`devai-local ops-loop`, kept running by launchd on macOS and a systemd user service on Linux and WSL2) runs `devai-local ops` once a minute and does what Console cannot do from inside a container: saves model keys and recreates Paperclip with them, refreshes the model catalog, reloads preview routes, makes the daily backup and the weekly cleanup, and restarts Paperclip when it stops answering. Console leaves requests in a shared folder; the job picks them up within seconds and reports back. When the job is not running, Console shows a warning with the command that fixes it.

## Architecture

```
browser ──▶ Caddy (127.0.0.1 only: 8420, 8430, 4101-4110 by default)   Docker network br-devai (host firewall)
              ├─ localhost:8420 ──▶ console :3000    DevAI Console: UI + API proxy, holds the board key
              │                       │ Paperclip API with the board key, live events over WebSocket
              ├─ 127.0.0.1:8420 ──▶ console :3000    agent artifacts (separate host)
              ├─ localhost:8430 ──▶ paperclip :3100  agents run inside this container (Claude Code, Codex, OpenCode)
              └─ 127.0.0.1:41xx ──▶ paperclip :41xx  project previews (password)
                                      ▼
                                   db (Postgres 17)
```

```
local/              devai-local, docker-compose.yml, Caddyfile, firewall, first-run bootstrap, model catalog
docker/paperclip/   Paperclip base image: browser for agents, agent tools, as-agent isolation
server/*.mjs        commands available to agents: devai, websearch, webread, docs, photos, rss
console/            DevAI Console: server/ (Hono, Node 24, SQLite) and web/ (React)
company/            the company as code: agents, CORE rules, roles, skills; applied by devai-local sync
```

Data and secrets live outside the repository, in `$DEVAI_HOME` (default `~/DevAI`):

| Path | Contents |
|---|---|
| `secrets/secrets.env` | Postgres password, Paperclip auth and signing secrets |
| `secrets/providers.env` | model and tool keys (`OPENROUTER_API_KEY`, `TAVILY_API_KEY`…), managed from Console |
| `secrets/console.env` | board API key and Console password hash |
| `secrets/board-api-key`, `paperclip-admin`, `preview-password` | sync key, Paperclip panel login, preview password |
| `config.env` | time zone, board language, ports, backup settings |
| `backups/` | backups |
| Docker volumes | database, Paperclip data (including the secret encryption key), Console data, Caddy |

The ChatGPT sign-in is Codex's own file in the Paperclip data (`/paperclip/.codex`); each Codex run gets access to it. The Claude token and the GitHub token are Paperclip company secrets, encrypted in its data; Console binds them to the agents that need them.

## Security

- **Agent isolation.** Agents (Claude Code, Codex, OpenCode) run inside the Paperclip container as the unprivileged user `agent` (`docker/paperclip/agent-isolation/as-agent`), with platform secrets stripped from their environment. Claude and Codex are kept on their CLI engines, which go through this isolation. A company secret reaches an agent only when it is bound to that agent: the Claude token to Claude agents, the GitHub token to the agents you pick. A Claude agent on the subscription never sees an Anthropic API key, so it cannot switch to per-token billing by mistake.
- **Network.** `local/firewall.sh` runs on the Docker host (inside the Colima VM on macOS, on the host on Linux and WSL2) as a systemd unit ordered before Docker. Containers on the stack network reach the internet only: the host, the local network, CGNAT ranges (Tailscale), link-local and host services are rejected, except DNS.
- **Exposure.** All ports are published on 127.0.0.1. On macOS the VM sees only `$DEVAI_HOME/backups` from the Mac.
- **Browser.** Agent-written code (artifacts, previews) is served from `127.0.0.1` while the Console session lives on `localhost`, so login cookies never reach it. Previews are password-protected.
- **Console.** scrypt password hashing with lockout after repeated failures, HttpOnly SameSite cookies, Origin checks on state-changing requests, a strict CSP. The browser reaches Paperclip only through an allowlist of API paths (`console/server/src/paperclip.ts`). Agent text is sanitized with DOMPurify.
- **Control.** Hiring agents, spending money, accounts, secrets and publishing go through board approval (`company/shared/CORE.md` §5). Standing permissions can pre-approve narrow classes of actions and never cover money, keys, hiring, deletion or publishing on your behalf.

## The company

`company/company.json` defines the starting team; each agent's instructions are the shared rules in `company/shared/CORE.md` plus its role file in `company/roles/`.

```
Board (you)
└── CEO                        plans, delegates, reports, weekly retrospective
    ├── CTO                    architecture, milestone reviews, hard problems
    │   ├── Engineer           implementation and tests
    │   ├── QA Engineer        acceptance criteria, independent verification
    │   ├── Designer           UI/UX, design system, mockups (bench)
    │   └── Security Engineer  threat models, security reviews (bench)
    ├── Researcher             sources, comparisons, fact checks
    ├── Content Manager        copy and social posts, published only with approval (bench)
    └── Data Analyst           data, markets, competitors (bench)
```

Bench agents cost nothing until the CEO brings them into an issue. After setup the company belongs to Console: models, budgets, roles, rules, schedules and new agents are changed there, and `devai-local sync` does not overwrite them (`--pull` snapshots the live values into `company.json`, `--push-runtime` forces the repository values).

Skills in `company/skills/` are loaded by agents on demand:

| Skill | Scope |
|---|---|
| `devai-playbook` | review flow, Definition of Ready and Done, git and GitHub, board requests, status templates, Console commands |
| `devai-engineering` | architecture, code quality, tests, dependencies, performance, operations |
| `devai-security` | OWASP review checklist, threat models, severity, safe agent behavior |
| `devai-web` | UX/UI, design systems, WCAG AA, responsive layout, Core Web Vitals, SEO |
| `devai-qa` | verification layers, heuristics, browser checks, bug reports, verdict rules |
| `devai-research` | source quality, verification, numbers, comparisons, report format |
| `devai-integrations` | external services, APIs and webhooks |
| `devai-media` | images: licenses, formats, optimization, alt text |
| `devai-content` | copy and social media |
| `devai-knowledge` | approved lessons that transfer between projects |

Agents record lessons in their own `LESSONS.md`; the CEO curates them in the weekly retrospective (Mondays 10:00 in your time zone), and the board adds the lessons it approves in Console → Knowledge.

Every standard can be edited in Console → Knowledge; agents use the new text from their next run. `./local/devai-local update` keeps sections edited in Console and updates only the ones you did not touch (`./local/devai-local sync --force` replaces them with the repository version).

## Limitations

- **One owner, one machine.** DevAI is a local single-user studio: there are no user accounts or roles, and Console is reachable only from this computer. On Linux one DevAI runs per Docker engine (on macOS each profile has its own VM).
- **Windows through WSL2 is supported but not verified** by the authors; macOS and Linux are. Reports from WSL2 users are welcome.
- **The ChatGPT subscription is experimental.** The sign-in and agent isolation were tested, a full run with a real subscription was not.
- **Built on Paperclip.** DevAI pins the Paperclip image and reads its adapters for the model catalog; a Paperclip update can require changes here (see below).
- **Memory.** An agent's command-line tool can briefly take several GB. With less than the recommended 8 GB the system may stop it; the run then says so, and a retry usually goes through.
- **Free search services can change.** You.com and Exa are used through their free public endpoints with a shared daily limit; a DeepSeek or Tavily key makes DevAI search dependable.
- **Agents make mistakes.** Approvals, budgets and reviews limit the damage, but read what agents publish or deploy on your behalf.

## Updating Paperclip

Put the new digest into `docker/paperclip/Dockerfile` (`FROM`) and a new tag into `local/docker-compose.yml` (`BASE`), then run `devai-local backup` and `devai-local update`.

## Development

Console is a Hono server (`console/server`) and a React app (`console/web`) in one package:

```bash
cd console
npm ci
npm run lint        # ESLint, including the React hooks rules
npm run typecheck   # server, web and tests
npm test            # server and web unit tests (node:test)
npm run build
```

For UI work `npm run dev:web` serves the React app with hot reload and proxies `/api` to a Console server on port 3000 (`npm run dev:server`; its environment is listed in `console/server/src/config.ts`). CI (`.github/workflows/ci.yml`) runs the checks above on Node 22 and 24, shellcheck on the host scripts and agent isolation, and builds the Console image.

## License

[MIT](LICENSE)
