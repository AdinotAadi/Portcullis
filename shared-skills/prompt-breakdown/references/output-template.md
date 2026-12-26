# Output template

Fill every bracketed part. Delete a section only if the prompt genuinely has nothing for it (say so in one line rather than leaving an empty heading).

````markdown
# [Prompt name] — Breakdown

## Overview
[One paragraph: size (words, ~tokens), what the prompt turns the model into, the Agent/Guideline split as a rough percentage, and the pipeline spine in one arrow chain.]

| Prompt section | Layer | Role / Macro |
| --- | --- | --- |
| S1 [title] | Guideline | G1 [macro] |
| S2 [title] | Agent | A1 [role] |
| … | … | … |

## Agent layer — who the model is asked to be
[Lead sentence: how many roles, which is permanent, which are spawned or modes.]

| ID | Role | Played by | Mindset / guiding question | Owns | Hands off to |
| --- | --- | --- | --- | --- | --- |
| A1 | [role] | [main session / subagents / mode of A1 / any fresh session] | "[short quote]" | [sections] | [role or artifact] |

### Shared traits
- [3–5 bullets]

## Guideline layer — the rules set in stone
[Lead sentence: how many macros, how many are gates.]

| ID | Macro | Source | What it fixes | Size | Kind |
| --- | --- | --- | --- | --- | --- |
| G1 | [name from macro-catalog.md] | [sections] | [one line] | [counted items] | [kind, **Gate** in bold] |

### How the layers interlock
- [role ↔ macros it is bound by]

## Agent → Task → Agent flow
[diagram]

[One sentence on how to read it: the zig-zag, the loop, where state lives.]

## Sequence of events
| # | Agent | Task | Consumes | Hands on | Exit condition |
| --- | --- | --- | --- | --- | --- |

## Structural notes
- [factual observation] (S__)
````

## Mermaid swimlane template

One `subgraph` per role, one for persistent state. Cross-lane arrows are handoffs; label them with the artifact. Every gate is a `{decision}` with both edges labelled.

````markdown
```mermaid
flowchart TB
  subgraph STATE["State (on disk)"]
    ST[("status.md / notes")]
  end
  subgraph LEAD["A1 Lead"]
    L1["Resume or initialise"] --> L2["Discover and classify"]
    L2 --> L3["Partition and dispatch"]
    L5["Validate findings"]
    G{"Completion gate:<br/>all checks pass?"}
    L7["Final report"]
  end
  subgraph SUB["A2 Specialists (parallel)"]
    S4["First pass per domain"]
  end
  subgraph SECOND["A5 Second pass"]
    S6["Independent pass"]
  end

  L3 -- "assignments" --> S4
  S4 -- "raw findings" --> L5
  L5 -- "validated baseline" --> S6
  S6 -- "new findings" --> G
  G -- "all YES" --> L7
  G -- "any NO" --> L3
  L1 -.-> ST
  L7 -.-> ST
```
````

Keep node labels short (under ~35 characters per line, `<br/>` to break). If the environment can render SVG, a hand-drawn swimlane with a state rail on one side reads better than Mermaid for more than ~8 stages.
