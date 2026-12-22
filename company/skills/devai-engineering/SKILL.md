---
name: devai-engineering
description: >
  Company engineering standard — design and architecture choices, clean code,
  testing, dependencies, performance, documentation and repository hygiene. Use
  when designing, writing, refactoring or reviewing any code, scripts or tests.
---

# Engineering standard

Goal: software that is correct, simple, easy to change and safe to run. When a rule here conflicts with the project's existing conventions, follow the project and note the deviation.

## 1. Before writing code
- Restate the outcome and the acceptance criteria in your own words. If you cannot, the issue is not ready (playbook → Definition of Ready).
- Read the existing code around the change first: conventions, helpers that already exist, tests that cover it. Reuse before you write.
- Using a library or framework API you are not sure about (new version, rarely used option) → read its current docs first: `docs "<library>" "<topic>"` (`devai-playbook` §8a). Model memory of APIs is often one major version behind.
- Pick the smallest design that meets today's requirements. No speculative abstractions, plugin systems or config for needs nobody stated.
- For anything bigger than ~200 lines or touching data/auth/money: write a 5–10 line design note in the issue first (approach, alternatives rejected, risks).

## 2. Code
- **Names** say what a thing is or does; no abbreviations except universal ones (`id`, `url`). Booleans read as questions (`isActive`, `hasAccess`).
- **Functions** do one thing. Guideline, not a rule: around 40 lines and ≤ 4 parameters (options object beyond that). A longer function that reads top-to-bottom is better than one split into fragments you have to jump between. Return early instead of nesting.
- **Modules** have one responsibility; dependencies point inward (domain logic does not import HTTP/DB details). No circular imports.
- **Errors**: never swallow. Either handle meaningfully, or add context and rethrow. Validate at boundaries (HTTP input, env, files, external APIs); trust nothing from outside.
- **State**: prefer pure functions and explicit inputs. Time, randomness, network and filesystem are injected so they can be faked in tests.
- **Config** comes from environment variables, validated at startup with clear error messages and documented in `.env.example`. No magic constants scattered in code.
- **Comments** explain *why*, not *what*. Delete dead code and commented-out code — git remembers.
- **Formatting/lint**: if the project has a formatter/linter, run it. Adding one is a decision for the skeleton: worth it for projects expected to grow or be maintained by several agents (stack standard, e.g. Prettier + ESLint, ruff); unnecessary for a small script or a one-off. The CTO decides and records it in the architecture document.
- **Types**: TypeScript or JSDoc types/Python type hints for public functions in new projects unless the CTO decided otherwise.

## 3. Tests
- Every behavior change ships with tests. Bug fix → a regression test that fails before the fix.
- Pyramid: many fast unit tests for logic; integration tests for HTTP/DB/scheduler seams; a few end-to-end/browser checks for critical user flows.
- Test behavior through public interfaces, not private internals. One reason to fail per test; descriptive names (`rejects login after 5 failed attempts`).
- Deterministic: fake clocks, seeded randomness, local fake servers instead of the internet. No `sleep`-based waiting — wait for a condition with a timeout.
- Cover the unhappy paths: invalid input, empty state, limits, timeouts, concurrency, restart/persistence.
- The whole suite runs with one documented command and passes before every handoff. Never delete or weaken a test to go green.

## 4. Dependencies
- Prefer the standard library and the platform. Add a dependency only if it saves real effort; justify it in the commit message.
- Choose maintained, widely used, permissive license (MIT/Apache/BSD/ISC). "Maintained" means issues and security reports get handled and it works with current runtimes — a stable, finished library with rare releases is fine; an abandoned one with open security issues is not. Pin versions via the lockfile; commit the lockfile.
- Check for known vulnerabilities when adding or upgrading (see `devai-security` §1 Dependencies) — a clean audit is a signal, not a proof of safety.

## 5. Performance (enough, not heroic)
- Know the expected scale (users, rows, requests/min) if it matters; if nobody knows, state an assumption. Do not optimize for load you have no evidence of.
- What is *not* premature: avoiding cheap-to-avoid traps — N+1 queries, unbounded lists (paginate/limit), loading whole files/tables into memory, heavy synchronous work on request paths.
- Every in-memory cache, queue or map has a size limit and eviction. Every network call has a timeout.
- Measure before optimizing: add a timing log or benchmark, then change.

## 6. Data
- Schema changes go through migrations that are idempotent and safe to re-run. Never destroy data without a backup path.
- Indexes for every column used in frequent lookups/sorting. Use transactions for multi-step writes.
- Store times in UTC (ISO 8601); convert only for display.

## 7. Operations
- `/healthz` (or equivalent) for services; structured logs (JSON or key=value) with level, no secrets or personal data.
- Graceful shutdown on SIGTERM: stop accepting work, finish in-flight work with a timeout, close resources.
- README: what it is, quick start, configuration table, how to test, known limitations. Keep it true — update it in the same change.

## 8. Packages and environment
- Project-level dependencies (devDependencies, a project venv) are fine when justified. No global installs, no system packages, no changes to the Paperclip installation.
- Changes to anything running for real users (production deploys, migrations on live data, DNS, public endpoints) are board-gated (CORE §5) unless a standing approval covers them.

## 9. Repository hygiene
- One logical change per commit, message `type(scope): summary` + why. Push per the project's workflow (default in this company: push to the project's private repo when closing the issue — playbook §5; a task may say otherwise, e.g. "no GitHub").
- `.gitignore` covers dependencies, build output, local data, `.env`, editor/agent folders (`.claude/`).
- Scratch scripts and notes do not belong in the repo — use the issue documents or `/tmp`, and delete them when done.

## 10. Self-review before handoff (copy into your final comment)
- [ ] Acceptance criteria met, each with evidence
- [ ] Tests added/updated; full suite green (paste the summary line)
- [ ] Lint/format/type-check clean
- [ ] Security checklist (`devai-security` §1) — relevant items checked, rest N/A
- [ ] No debug output, dead code, TODOs without an issue link, scratch files
- [ ] README/config docs updated
- [ ] Committed and pushed
