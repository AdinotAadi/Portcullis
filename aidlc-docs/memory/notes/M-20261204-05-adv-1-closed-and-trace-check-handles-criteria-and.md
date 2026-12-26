# ADV-1 closed and trace check handles criteria and inspection (1.5.3)

- id: M-20261204-05
- date: 2026-12-04
- stage: Construction (harness change)
- tags: ste, trace, adv1
- status: active

## Summary
aidlc_ste_check.py reads no environment variable for the linter (ADV-1 closed). Lookup: root/shared-skills, then ~/.claude/skills.
aidlc_trace_check.py skips IDs under an acceptance heading, accepts (verified by inspection: <evidence>) and a spec row may trace a criterion.
Version 1.5.3. Third change of the pilot series, fast-tracked approvals granted by the user.

## Detail
User answers: remove the override entirely (no --linter option), split criteria by heading, mark inspection on the requirement. Found during generation: a placeholder in the docs matched the mark, and a trace to a criterion became dangling. Both fixed test-first.

## Evidence
aidlc-docs/construction/adv1-trace/ (spec, red-checkpoint.md, code/summary.md), plan aidlc-docs/construction/plans/adv1-trace-code-generation-plan.md, audit.md entries of 2026-12-05.

## Verification
verified against code: yes, 2026-12-04
