---
name: ponytail
description: Minimal-code discipline for implementation. Before writing anything, walk a ladder of cheaper options (does it need to exist, does the codebase already have it, standard library, native platform feature, installed dependency, one line, minimum working code) and stop at the first rung that holds. Levels lite, full, ultra, off. Use when the user invokes /ponytail or says "keep this minimal", "don't over-engineer this" or "what is the smallest change that works". Never cuts validation, error handling, security or accessibility.
disable-model-invocation: true
---

# Ponytail

This skill is a thin entry point. The ladder is part of the AI-DLC Code Generation stage, defined in the rule-details directory so any agentic tool follows it:

1. Resolve the rule-details directory with the entry point's path list (`.aidlc/aidlc-rules/aws-aidlc-rule-details/`, `.aidlc-rule-details/`, `.kiro/aws-aidlc-rule-details/`, `.amazonq/aws-aidlc-rule-details/`, then `~/.claude/.aidlc-rule-details/`).
2. Read and follow `construction/minimal-code-ladder.md` there. Inside an AI-DLC change the plan records the rung chosen for each new file, component or dependency; used by hand outside a run, state the rung in your reply.

## Levels (set in session)
- `lite`: run the ladder silently; mention it only when a rung changes the plan
- `full`: default; state which rung you stopped at and why the rungs above did not hold
- `ultra`: full, plus what you considered and rejected at each rung
- `off`: stop applying it for this session

## The floor
Validation, error handling, security and accessibility are never what you cut. If applying the ladder would require dropping one, the ladder has gone too far: stop and say so. Never skip a rung by asserting it ("the codebase probably has this"): searching is the rung.

## Attribution
The ladder is derived from [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) (MIT), used with attribution.
