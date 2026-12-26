# Gap framework (Stage 4)

Use when the user asks whether a prompt or skill will scale, or whether it is a complete solution for its domain.

## Contents
- Where it holds and where it breaks
- Ceilings at scale
- The 14 dimensions
- Comparable tools
- Gap matrix
- Lifecycle coverage picture
- Target architecture

## Where it holds and where it breaks

Table: `Situation | Holds? | Why`. Include at least: the smallest realistic scope, the largest realistic scope, repeated use (every change), and the domain's real question (for QA: "is the product correct for users?").

## Ceilings at scale

Check three, with numbers where you can:

1. **Context:** what lands in the coordinating agent's context as scope grows (for example, subagent summaries of ~1–2k tokens × agents × passes).
2. **Coordination:** work that cannot be split cleanly by the prompt's partitioning (for example, workflows that cross domains).
3. **Termination and cost:** whether "done" is defined and checkable, and what comparable harnesses cost.

## The 14 dimensions

| ID | Dimension | The test |
| --- | --- | --- |
| D1 | Context economy | Each agent sees only what its job needs, loaded just in time |
| D2 | Delegation contract | Every subagent gets objective, scope, tools, output format, boundaries |
| D3 | Decisions in code | Thresholds, tallies, coverage and done-gates are computed by a program |
| D4 | Producer is not the judge | Work is judged by agents that did not produce it; judges are calibrated |
| D5 | Sharding and scale strategy | Explicit split plan, including work that spans shards |
| D6 | Change-scoped mode | Can re-run on only what changed, reusing prior state |
| D7 | Cost and effort budget | Spend bounded and scaled to size |
| D8 | Least privilege and fencing | Narrowest tools per role; external text treated as data |
| D9 | Dynamic verification | Exercises the real system, not only reads it |
| D10 | Oracle | A source of truth for intended behaviour |
| D11 | Precision–recall policy | Explicit noise threshold, exclusions and precedents |
| D12 | Domain scope breadth | Which parts of the domain are covered; gaps declared |
| D13 | Evals | Measured against a baseline; tuned from logs |
| D14 | Workflow integration | Output lands where the work happens (CI, tickets, PRs), deduped across runs |

D1–D8 decide whether it scales; D9–D14 decide whether it is complete. Adapt the wording of D9–D12 to the domain (for a writing prompt, "dynamic verification" might be user testing).

## Comparable tools

Find 4–6 shipped tools or skills in the same domain with documented limits (official READMEs, engineering posts, independent comparisons). Table: `Tool | Shape | What it does well | Documented gap | Lesson for this prompt`. Note when figures come from a vendor's own benchmark.

## Gap matrix

`ID | Dimension | Gap (High / Medium / Low / Covered) | What the prompt does today`. Lead with how many are high, and the single gap most likely to surprise the user.

## Lifecycle coverage picture

Lay the domain's lifecycle out as 3–5 stages (for QA: before code, static review, dynamic testing, continuous QA). Under each, list the practices with a status: Strong, Partial, Missing, or Excluded by design. Draw it with a key, and put the status word on each box, not just a colour.

## Target architecture

Keep the prompt's best part as the brief for one unit of work, and move orchestration, state and pass/fail decisions into code. Table: `# | Layer | Runs as | What it adds or replaces | Closes (dimensions)`, then a suggested build order and a reminder to re-test which layers are load-bearing when the model changes.
