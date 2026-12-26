# Review rubric (Stage 3)

Score each dimension 1 (absent) to 5 (exemplary) with one line of evidence that cites the prompt. Total out of 50; map to a verdict band: 40+ Ready, 30–39 Some Concern, under 30 Material Concerns.

| # | Dimension | Lens | What a 5 looks like |
| --- | --- | --- | --- |
| 1 | Verification and termination | MAST group 3 | Named false-completion signals, a concrete gate, an honest "incomplete" exit, a rejection log |
| 2 | Output contract | Prompt craft | A template with proof fields (repro, expected vs actual, evidence) and a calibrated severity scale |
| 3 | Objective and scope | MAST 1.1 | One clear goal with explicit in- and out-of-scope lists |
| 4 | Role specification | MAST 1.2 | Every role written as a brief: goal, scope, guiding question |
| 5 | State and resumption | Long-running harness | Read-first ritual, verified-only state, pinned to a version, structured format |
| 6 | Internal consistency | Prompt craft | One scale per concept; every file and term defined once |
| 7 | Tone and framing | Vendor best practices | Behaviour + reason; emphasis reserved for true gates |
| 8 | Delegation contract | MAST group 2, multi-agent research | Brief template and return schema for every subagent |
| 9 | Effort scaling and cost | Multi-agent research | Numeric thresholds, agent-count bands, budget and exit |
| 10 | Economy | Prompt craft | Each rule stated once; detail loaded only by who needs it |

## Measurements to compute, not estimate

- Size: words, characters, approximate tokens (`prompt_stats.py`).
- Repetition: find lists or rules stated more than once (search for distinctive phrases; compare checklists) and total their words.
- Undefined thresholds: count vague gate words (`grep -o -i "significant\|major\|important" | wc -l`) and check whether each is defined.
- Emphasis: ALL-CAPS words and "do not / never" counts.
- Undefined artifacts: files or terms mentioned once and never specified.

## Deliverable shape

1. Verdict line (band + total + the two real risks).
2. Method table (shortlist and choice).
3. Scorecard with evidence.
4. Best things about the pipeline, each tied to a source where possible.
5. Efficiency issues table: issue, where, size, why it costs.
6. Ranked fixes: rank, fix, addresses, effort, plus one drop-in artifact (for example a subagent brief template).
