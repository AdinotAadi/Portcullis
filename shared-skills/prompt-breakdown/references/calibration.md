# Calibration — depth, tone and the usual arc

> Read once, before the first stage of a run. A reference for depth, not a template to copy.

## The usual arc

Users ask one stage at a time; expect this order and offer the next stage when one is done.

| Ask | Stage | Typical output size |
|---|---|---|
| "Break this prompt down / map its agent flow" | 0–2 | inventory, 5–8 roles, 8–14 macros, a swimlane and a sequence table |
| "Is it efficient? What is best about it?" | 3 | 10-row scorecard, 6–8 strengths with sources, efficiency table, 6–8 ranked fixes + one drop-in |
| "Will it scale? Is it complete?" | 4 | holds/breaks table, three ceilings with numbers, 14-dimension matrix, 4–6 comparable tools, target architecture |
| "Extensive gap register" | 5 | 60–100 gaps in 10–15 categories, top 15, 15–25 acceptance items |
| "Package it as a skill" | 6 | standalone skill folder + line map + CHANGES (+ an AI-DLC proposal when asked) |

## Reference run — a multi-agent functional QA audit prompt

4,513 words, ~7.5k tokens, 73 sections (`prompt_stats.py`). It later became `qa-ad-audit`.

- **Breakdown.** ~15% agent layer, ~85% guideline layer. Six roles, three of them implicit: an
  adversarial *mode* of the specialist, a sceptic the lead switches into, and a session resumer.
  Thirteen macros, five of them gates. State file named 29 times.
- **Structural notes worth emulating** — factual, cited, no judgement yet: "findings.md is introduced
  once and never given a schema"; "completion criteria are stated three times (16, 12 and 18 items)";
  "no template for what the lead passes to a subagent"; "three confidence levels in the finding
  format, two produced by validation".
- **Review.** Some Concern, 35/50. Strongest: verification and termination (5). Weakest: delegation
  contract, cost control, economy (2 each). ~1,050 words (23%) restate the completion criteria.
- **Gap analysis.** Holds for a module one agent can read end to end; breaks at repository scale because
  correlation, validation and the gate all run in one lead context. 9 of 14 dimensions high; the most
  surprising one was the missing test oracle. Full register data: `assets/example-gaps.json` (98 gaps,
  13 categories, 23 high).
- **Package.** The first version kept the original verbatim with "Added in v2" notes; adopting it into
  an earlier pipeline found what that left behind — a safety hook that failed open on Windows (python3-only
  JSON extraction), contradictions the agent still read on every run, a judge tally with no script, and
  a coverage gate a directory entry could game. The lesson for Stage 6: test every hook on the
  machine it will run on, and prove every script against a broken fixture.

## What made it work

- **Measure early, reuse the numbers.** The section inventory and keyword counts fed every stage.
- **Describe first, judge later.** Stage 1 stays factual; scoring waits for Stage 3.
- **Research before judging,** citing what you use and labelling vendor benchmarks.
- **One output folder,** stage files cross-referencing stable IDs (G9, A4, D3, SC-01).
- **Severity editable,** counts regenerated from JSON.

## Pitfalls

- Numbers drift between stages (13 vs 14 fields) — recount from source when reusing a figure.
- Attribute each claim to the source that actually makes it.
- Platform limits change (subagent nesting, concurrency, hook features) — cite the current page, phrase
  limits as "documented as of <date>", never as permanent facts.
