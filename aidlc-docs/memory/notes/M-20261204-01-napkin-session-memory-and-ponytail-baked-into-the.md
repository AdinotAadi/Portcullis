# Napkin, session memory and ponytail baked into the flow

- id: M-20261204-01
- date: 2026-12-04
- stage: Operations (harness change)
- tags: napkin, session-memory, ponytail, aidlc
- status: active

## Summary
Napkin (always on, aidlc-docs/napkin.md), file-based session memory (aidlc-docs/memory/) and the minimal-code ladder are rule files plus plain files, usable by any tool. Each run records evidence in the "Always-On Context" section of aidlc-state.md and passes scripts/aidlc_context_check.py (start and close). claude-mem is an optional adapter only.

## Detail
The user chose: claude-mem as "protocol plus optional plugin adapter" (file notes stay the source of truth), napkin at aidlc-docs/napkin.md always on, ponytail inside the Code Generation plan and steps (advisory in review, RD-9). Then the user required that all three are used on every run, so evidence became a gate (GP-7): start check at the first stage and on resume, close check before the Build and Test approval, the Commit Plan and at Maintain and Retro; at least one memory note per run at every depth. Alternatives rejected: wrapping the real claude-mem plugin only (not tool-neutral), a project-root napkin (clutter), ponytail as a blocking review rule (friction).

## Evidence
- audit.md entries 2026-12-04 (change request, answers, build, approval, strengthening)
- commits 4d81b55, e28e24d, 0b50132, 97a4e26, 36bbc74 on feat/aidlc-napkin-memory-ladder
- rules: common/napkin.md, common/session-memory.md, common/session-memory-adapters.md, construction/minimal-code-ladder.md, common/gate-policy.md (GP-7)

## Verification
verified against code: yes, 2026-12-04
