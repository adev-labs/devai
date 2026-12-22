---
name: devai-research
description: >
  Company research and analytics standard — framing questions, source quality,
  verification, citing, comparisons, market/competitor research and working with
  numbers. Use for any research, investigation, comparison, competitive analysis,
  data analysis or fact-finding task, and before making factual claims in reports.
---

# Research & analytics standard

## 1. Frame before you search
- Write the question as one sentence and the decision it feeds ("Which X should we use for Y given Z?"). Define what a good-enough answer looks like and a search budget sized to the question: 1–3 searches for a quick fact, ~10 by default, more for a deep comparison (say why). Search with your engine's own web search tool if you have one, otherwise with the `websearch` command (CORE §2, `devai-playbook` §4).
- Use memory and the knowledge base as a starting point, not as truth: prices, versions, limits and API details from memory must be re-checked if they matter and are older than a few weeks.

## 2. Sources — in order of trust
1. Primary: official docs, specs, source code/repos, changelogs, pricing pages, laws/regulations, original datasets, company filings.
2. Reputable secondary: established tech media, peer-reviewed papers, well-known industry reports.
3. Community: forums, Reddit, HN, Stack Overflow, blog posts — signals and anecdotes only.
4. Avoid as sole evidence: SEO content farms, AI-generated listicles, vendor comparison pages about their own competitors.

## 3. Verification rules
- Citation depth matches the task: in a research document, every important or changeable fact (prices, limits, versions, legal/API details, statistics) has a URL and the date you checked it; common knowledge and quick answers do not need a link per sentence.
- Important facts need one primary source or two **independent** secondary sources — two sites reprinting the same press release or copying each other count as one.
- Note the date of each source; flag anything older than 12 months for fast-moving topics.
- If sources conflict, show both and explain which you trust and why. If you cannot verify, say "unverified".
- Separate **facts** (sourced), **estimates** (with method), and **opinions/recommendations** (labeled as yours).

## 4. Working with numbers
- State units, period, geography and source for every number. Show the calculation for any derived figure.
- Sanity-check orders of magnitude (does the market size exceed global GDP? do percentages sum to 100?).
- Prefer ranges with assumptions over false precision. Never invent a number to fill a gap.
- For your own data analysis: describe the dataset (size, period, gaps), clean it explicitly, keep the script, and report confidence and limitations.

## 5. Comparisons
- Use this structure when there really are several options; a simple question gets a direct answer, not a table.
- Criteria first (derived from the decision), then options. Typical criteria: fit to requirements, cost (incl. limits/overages), license, maintenance/activity, ecosystem, security/compliance, lock-in, learning curve.
- Table with a short verdict per option, then a recommendation with the main trade-off and what would change the recommendation.

## 6. Deliverable
A quick question → answer in the issue comment (with key sources). A substantial research, comparison, architecture or purchasing decision → issue document `research`:
1. Answer (2–5 lines) + confidence (high/medium/low)
2. Key findings with sources
3. Comparison table (if applicable)
4. Risks, unknowns, what to verify next
5. Sources list (URL + checked date)
For the board, publish the same document as an artifact (`devai publish research.md --title "…" --slug research-<topic>`) — it can be read and commented paragraph by paragraph; the issue document stays the source for agents.
Save only durable, reusable facts to memory, always with source and checked-date; treat them as needing re-verification later.
