---
name: devai-knowledge
description: >
  Company knowledge base — approved, project-independent lessons
  (pitfalls, proven recipes, wrong assumptions) collected from all agents. Scan the
  section headings at the start of a non-trivial issue and read the sections that
  match the kind of work (planning, engineering, security, testing, web, tooling).
---

# Company knowledge base

**What belongs here:** recurring problems, surprising-but-verified results and solutions that transfer to a **different, future project**. Not here: project facts, one-off incidents, trivia, anything that only made sense in one codebase.

**Entry format** — one bullet, short:
`**Rule.** Why (what went wrong / what works). → How to apply. _Scope:_ where it applies (stack/tool/version if relevant). _Evidence:_ test/repro/doc link or "seen N times". _Checked:_ YYYY-MM-DD.`
- Evidence must be verifiable (a failing-then-passing test, a reproducible scenario, documentation, or repeated independent observations). An agent's statement alone is not evidence. Unconfirmed ideas are marked `_Hypothesis_` or stay in `LESSONS.md` until confirmed.
- Before proposing, remove secrets, personal data, client details, internal URLs and project names that the rule does not need.

**How entries get here:** agents record candidates in their own `LESSONS.md` as transferable rules without task references (CORE §7), and put the same text as `Lesson:` / `PLAYBOOK-PROPOSAL:` in the final comment of the source issue — that comment is where the evidence lives. → The CEO curates in the weekly retrospective (generalize, dedupe, verify evidence in the source issues, drop project-specific) → **board approval** → the board adds it here (Console → Knowledge); agents then delete the promoted rule from their own `LESSONS.md`. Agents and the CEO never edit this skill directly.

**Starter entries** ship with DevAI: general, well-documented pitfalls of agent work and web development, marked _Starter_ instead of carrying evidence and a date. Treat them like any other entry; the board may edit or remove them. Entries the board adds use the full format above.

**Curation:** target ≤ ~100 entries. When it grows: merge related entries, archive rarely useful ones to the bottom section, replace outdated ones (keep the new `Checked` date) instead of adding contradictions. Re-check entries tied to tool/API versions when those versions change.

## Planning and process
- **Create dependent tasks already blocked.** A child task created as `todo` wakes its assignee at once, before its prerequisites exist. → Create it as `blocked` with `blockedByIssueIds` set in the same request. _Scope:_ Paperclip task planning. _Starter._
- **A functional PASS is not a security review.** Acceptance checks exercise the happy path; injection and access flaws pass them unnoticed. → Put escaping, injection and authorization checks into the acceptance criteria up front, and keep the security checklist in every code review. _Scope:_ any user-facing feature. _Starter._

## Engineering
- **Commit each logical step at once in a shared workspace.** Another agent's `git add -A` sweeps your uncommitted files into its commit. → Small early commits; check `git status` and `git log` before continuing. _Scope:_ projects where several agents share one workspace. _Starter._
- **Never bind `undefined` as an SQL parameter.** `node:sqlite` throws at runtime on `undefined`; other drivers silently store NULL or fail. → Build parameters from a defaults-merged object and pass `null` explicitly. _Scope:_ Node `node:sqlite` and similar drivers. _Starter._
- **Bound every in-memory structure keyed by external input.** A rate limiter, cache or map keyed by user-supplied values grows without limit and becomes a memory DoS. → Cap key length, sweep expired entries on write, hard-cap the size with eviction. _Scope:_ caches, limiters, maps keyed by external input. _Starter._

## Security
- **HTML escaping does not protect data inside inline event handlers.** The HTML parser decodes entities before the JavaScript runs, so escaped data in `onclick="…"` can still break out. → Never put data in `on*=` attributes or inline scripts; use external scripts with `data-*` attributes; test that no `on*=` attribute is rendered. _Scope:_ server-rendered HTML. _Starter._
- **Gate CSRF verification on the HTTP method.** A CSRF check in a shared auth guard also rejects GET pages that only render forms. → Verify tokens only for state-changing methods; tests submit a real token taken from the rendered page. _Scope:_ cookie-session web apps. _Starter._

## Testing and verification
- **Mark a figure that is still changing as provisional.** When you quote a number whose period is not closed (today's price, a running total, month-to-date cost, a vote in progress) → give its timestamp and say it is not final, or wait for the close. Why: the number changes after it is written and the claim turns false. _Scope:_ any report, research or post with live numbers. _Starter._

## Web / UI
- **A strict CSP also blocks `style="…"` attributes.** Removing `'unsafe-inline'` from `style-src` silently unstyles every element with inline styles. → One external stylesheet and classes; assert that rendered pages contain no `<style` and no `style="`. _Scope:_ any CSP hardening. _Starter._

## Tooling and environment
- **Background a long-running process as its own statement.** `a && cmd &` backgrounds the whole list, so `$!` is the subshell and `kill $!` misses the app. → Start the process alone; confirm `/proc/$!/cmdline` shows the app. _Scope:_ POSIX shells in agent runs. _Starter._
- **Kill the exact app PID, not `npm`.** Killing `npm start` leaves the child process holding the port (EADDRINUSE on the next start). → Run `node …` directly and kill that PID; when `ps` or `lsof` are missing, inspect `/proc/*/cmdline`. _Scope:_ Node services started in agent runs. _Starter._

## Archive (kept for reference, rarely needed)
_(empty)_
