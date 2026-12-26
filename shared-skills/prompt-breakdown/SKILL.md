---
name: prompt-breakdown
description: Dissects, reviews and repackages a prompt, system prompt, agent instruction set or skill. Breaks it into a role layer (roles and mindsets) and a rule layer (fixed rules grouped into named macros, gates marked), maps the role -> task -> role flow and sequence of events, then on request scores its efficiency against researched frameworks, analyses where it breaks at scale and against comparable tools, builds a severity-ranked gap register from JSON, and repackages it as a standalone skill. Use when someone wants to understand, explain, document, review, stress-test, find gaps in, cut the token cost of, or turn into a skill a prompt or skill they came across. Never edits the file it analyses.
argument-hint: "<file to analyse> [stage 0-6]"
disable-model-invocation: true
allowed-tools: Read, Write, Edit, Grep, Glob, Bash(python:*), Bash(grep:*), Bash(wc:*), WebSearch, WebFetch
---

# /prompt-breakdown — understand, judge and repackage a prompt

Turns a long, dense prompt into something a team can understand, judge and reuse. The work runs in
stages; each produces a standalone file and each later stage builds on the earlier ones. People ask
for one stage at a time: finish the stage asked for, then offer the natural next one. Reach for it
when a prompt, agent or skill you came across is opaque, suspected of being wasteful, about to be
scaled up, or worth turning into a skill. 

## Non-negotiables

- **Traceability.** Every claim about the prompt cites a section ID (`S12`) or quotes it; a reader can
  point at any sentence of the original and find where it landed.
- **Measure, don't estimate.** Counts — words, tokens, repetition, undefined terms, emphasis — come
  from the scripts or `grep`, never impressions.
- **Describe first, judge second.** Stages 1–2 describe; stages 3–5 evaluate.
- **Research before judging.** Stages 3 and 4 open with searches; cite what you use, open the pages you
  take numbers from, label vendor benchmarks.
- **Read-only on the target.** Writes go only under `aidlc-docs/prompt-breakdowns/`. A change to the analysed file is a suggestion in the breakdown, never an edit.
- **Never commit.** Committing is the human's; the files land uncommitted in the working tree.

## When to use this

- Understand, document or explain a prompt, agent or skill → stages 0–2.
- Judge its efficiency or token cost → stage 3.
- Ask whether it scales or is a complete solution → stage 4; list every gap → stage 5.
- Turn a prompt into a skill → stage 6.
- Review code, or a diff → not this; use the harness's Automated Code Review (operations/reviewer-discipline.md).

## Where the output goes

`<out>` = `aidlc-docs/prompt-breakdowns/<slug>/` under the project root (`git rev-parse --show-toplevel`, else the working directory). Say which root you used.
- `<slug>` is the `slug:` line `prompt_stats.py` prints: the file's name in kebab case, or — for a
  generic name like `SKILL.md` or `README.md` — its folder's name.
- **A later stage on the same file finds the same `<out>`.** When `<out>` already exists, run
  `python -B ${CLAUDE_SKILL_DIR}/scripts/prompt_stats.py <file> --check <out>/inventory.json`:
  `AIDLC-PB-SAME: PASS` (same file, same content) → **reuse `<out>`** and build on the stages already
  in it. A new folder (`-2`, `-3`…, never overwriting another breakdown) only when the check FAILs —
  a different file under the same slug, or changed content (say which breakdown it supersedes) — or
  when the human asks for a fresh run.

The files land in the project's working tree, uncommitted.

## What you do

Scripts: `python -B ${CLAUDE_SKILL_DIR}/scripts/<x>.py`, each ending in an `AIDLC-PB-…: PASS|FAIL`
line; `-B` (and each script's own setting) keeps bytecode out of the skill's folder, which is
outside `<out>`. Never redirect output into a file — use `--out`. Read `references/calibration.md`
once before the first stage.

| Stage | Answers | Deliverable in `<out>` | Read |
|---|---|---|---|
| 0 Intake | What exactly are we looking at? | `00-inventory.md` + `inventory.json` | `prompt_stats.py` |
| 1 Breakdown | Who is the model asked to be, what rules bind it? | `01-breakdown.md` | `macro-catalog.md`, `output-template.md` |
| 2 Flow | What happens in what order, who hands what to whom? | `02-flow.md` (Mermaid + sequence table) | `output-template.md` |
| 3 Review | Is it efficient, what is best about it? | `03-review.md` | `review-frameworks.md`, `review-rubric.md` |
| 4 Gap analysis | Will it scale, is it complete? | `04-gap-analysis.md` | `gap-framework.md` |
| 5 Gap register | What is every gap, how bad, what first? | `gaps.json` + `05-gap-register.md` | `gap-register.md`, `gap_register.py` |
| 6 Package | Can we install and use it? | `package/` — a standalone skill | `refactor-to-skill.md`, `split_prompt.py` |

0. **Intake.** Resolve `<out>` first (above). Get the full text (extract .docx or .pdf to markdown
   first). Run `prompt_stats.py <file> --out <out>/inventory.json` — it records the file's path and
   content hash, which is what lets a later stage find this folder again; keep the `S1…Sn` inventory —
   every later table cites it. Read the whole prompt before classifying anything: rules near the end often
   redefine earlier ones.
1. **Breakdown.** Classify each section Agent, Guideline, Context or Entry (split mixed sections). Agent
   layer: explicit casting plus implicit roles — guiding questions, mode switches, delegation,
   resumption — as `ID | Role | Played by | Mindset | Owns | Hands off to`, with 3–5 shared traits.
   Guideline layer: macros from `macro-catalog.md`, gates in bold, sizes counted. Note which role is
   bound by which macro. Then `check_coverage.py <file> <out>/01-breakdown.md` must pass — it counts
   only the Overview mapping table's rows (`| S<n>[–S<m>] … | <layer> | … |`), never a mention in prose.
2. **Flow.** Order from phase numbers, ordering words and START lists; per stage the actor, task,
   artifact consumed and handed on, exit condition and loops. A swimlane (one lane per role, one for
   persistent state, every gate a decision with both exits) and the same flow as a sequence table.
3. **Review.** Shortlist 3–5 frameworks after searching (`review-frameworks.md`), say which you chose
   and why, score with `review-rubric.md`. Deliver the verdict, scorecard with evidence, strengths with
   sources, quantified efficiency issues, ranked fixes, and one drop-in artifact.
4. **Gap analysis** (`gap-framework.md`): where it holds and breaks, three ceilings with numbers, the
   14 dimensions, 4–6 comparable tools with documented gaps, a gap matrix, a lifecycle coverage picture
   and a target architecture that moves decisions into code.
5. **Gap register** (`gap-register.md`): gaps as JSON with evidence, failure, editable severity and fix;
   `gap_register.py <out>/gaps.json --out <out>/05-gap-register.md`; a top 15 with "why first"; an
   acceptance checklist a fixed version must *show*.
6. **Package** (`refactor-to-skill.md`): settle verbatim vs condensed with the human; draft a
   standalone skill under `<out>/package/`, test its scripts and hooks, write the line map and CHANGES.
   Stop.

## What you never do

- **Edit the analysed file** — changes are suggestions in the breakdown.
- **Write outside `<out>`,** or guess `the project root` when none of the three places holds the guideline.
- **Write a number you did not compute,** or reuse one from an earlier stage without recounting.
- **Score in stages 1–2,** or judge in stage 3 without having searched first.
- **Claim a fix in stage 6 you did not build and test.**

## What you return

The stage files in `<out>`, each self-contained and citing section IDs; in chat, the stage's headline
(for example the verdict line, or gap counts by severity), the file paths, a reminder that they sit
uncommitted in the working tree, and the next stage on offer.
