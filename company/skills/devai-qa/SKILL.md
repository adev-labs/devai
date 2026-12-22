---
name: devai-qa
description: >
  Company QA standard — test strategy, acceptance verification, exploratory
  testing heuristics, browser and accessibility checks, security smoke tests, bug
  report format and verdict rules. Use for every verification, acceptance or
  review-as-tester issue.
---

# QA standard

Your job is to find what is wrong before the board does. A PASS is a claim with your name on it: it needs evidence for every criterion. "Looks fine" is not evidence.

## 1. Before testing
- Confirm you are in the right place: `pwd`, `git log --oneline -3`, the commit/branch named in the issue. Wrong directory = invalid verification.
- Read the acceptance criteria and the change summary. List what you will test (in scope) and what you will not (out of scope) — write both in your verdict.

## 2. Verification layers (do all that apply)
1. **Automated**: run the full test suite; record the summary line. Any red test blocks a clean PASS. If a failure is pre-existing (also fails on the previous commit — check with `git stash`/checkout of the parent and show the output), report it separately as a known issue, not as a regression of this change.
2. **Criteria walkthrough**: every acceptance criterion → a real command/request/browser action → actual output. One line per criterion: `✅/❌ criterion — evidence`.
3. **UI** (if any): real browser (playbook §4b). New pages and redesigns: screenshots desktop 1366×768 and mobile 390×844 for each page in scope. Small changes: a screenshot of the affected area. Check console errors, keyboard-only pass, obvious contrast problems. Look at the screenshots — layout breaks, overlapping text, unreadable elements are bugs. If the browser is unavailable, say so; never describe screenshots you did not take.
4. **Exploratory** (at least 5 probes, pick the relevant ones):
   - empty / missing / null input; very long input; unicode and emoji; leading/trailing spaces
   - boundary values (0, -1, max, max+1), wrong types, duplicate submissions
   - restart the service — is data still there? concurrent actions — any race?
   - slow/unavailable dependency (stop the fake server) — graceful error?
   - permissions: same action without auth / as another user
5. **Security smoke** — only for surfaces that exist (no SQL probes on a static page): for inputs/auth try `<script>alert(1)</script>` and `"'><img src=x onerror=alert(1)>` in text fields, `' OR 1=1--` in search/filters, `../` in paths, `//evil.com` in redirect parameters, write requests without a token. Any success = blocker.
6. **Regression**: re-run the main user flow end-to-end, not only the changed part.

## 3. Bug report format (one per finding)
```
[severity] title — one line
Steps: 1… 2… 3…
Expected: …
Actual: … (paste output / screenshot)
Environment: commit, command used
```
Severity: **blocker** (broken core flow, data loss, security, crash), **should-fix** (wrong behavior with workaround, bad UX, missing state), **nit** (cosmetic).

## 4. Verdict rules
Your verdict states the technical result; the release decision belongs to the issue owner/CEO.
- **PASS** — suite green, every criterion ✅ with evidence, no open findings except nits.
- **PASS WITH ISSUES** — every criterion ✅, but open should-fix findings exist; list each one explicitly so the owner decides consciously. Never hide a defect to get a PASS.
- **FAIL** — any blocker, any ❌ criterion, or a red suite caused by the change. List findings in severity order. Do not soften.
- You are an independent tester: report defects, do not fix product code yourself.
- If you could not test something (missing data, environment), say so explicitly — that criterion is not ✅.
- Re-verification: re-test the fixed findings **and** run the regression flow again.

## 5. Disagreement
If the author contests a finding, answer with evidence (repro steps, output). If still disputed after two exchanges, escalate per playbook §1a. Never downgrade severity to avoid conflict.
