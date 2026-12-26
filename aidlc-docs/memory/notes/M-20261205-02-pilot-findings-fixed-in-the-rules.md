# Pilot findings fixed in the rules

- id: M-20261205-02
- date: 2026-12-05
- stage: Operations (harness change)
- tags: pilot, rules
- status: active

## Summary
A fresh agent ran a small project (wordstat) through the flow with simulated approvals. The evidence checks passed and QA-AD found a real bug. The pilot also found rule conflicts and gaps. They are fixed in harness 1.5.1. A second pilot at Standard depth with the extra hooks registered is still open.

## Detail
The pilot covered only the Minimal depth on the fast-track lane. It did not cover Standard or Comprehensive depth, the design stages, real approvals or the extra hooks. Fixed: audit order, SIMULATED approvals, BLOCKING debt, review summary length, QA-AD repro and superseded returns, no-commit repositories, fast-track eligibility and file location, project profile creation, one diagram for each phase, memory Verification line, performance file, MR package wording, and a --disable option in the STE check. Not fixed on purpose: the heavy diagram in the old process overview (existing document), prompt-first approval logging in the pilot (it is a rule for real runs).

## Evidence
- audit.md entries 2026-12-05 (pilot and fixes)
- pilot project in the scratchpad (pilot_proj), checked with the context, memory, napkin and STE scripts
- CHANGELOG.md, version 1.5.1

## Verification
verified against code: yes, 2026-12-05
