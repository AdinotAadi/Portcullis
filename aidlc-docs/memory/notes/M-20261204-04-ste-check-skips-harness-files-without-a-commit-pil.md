# STE check skips harness files without a commit; pilot 2 findings

- id: M-20261204-04
- date: 2026-12-04
- stage: Construction (harness change)
- tags: ste, pilot, traceability
- status: active

## Summary
aidlc_ste_check.py --changed now skips the copied harness folders when the repository has no commit, and prints one skip line.
Explicit file arguments are always checked. With a commit nothing changes. Version 1.5.2 (second pilot, Standard depth).
Pilot 2 finding: aidlc_trace_check.py gives a fatal result for text-only requirements and for AC ids. It has no N/A marker.

## Detail
User chose answers A to all four questions: skip only when no commit, exact five paths, print one line, fix RD order as its own commit. Ruled out: a --harness flag and automatic harness detection. The tests live in the same file as the code, so the frozen-test guard cannot freeze them. The self-test runner stops at the first failure.

## Evidence
aidlc-docs/construction/ste-changed/ (test spec, red-checkpoint.md, impact.md, build-and-test/), plan aidlc-docs/construction/plans/ste-changed-code-generation-plan.md, audit.md entries of 2026-12-05.

## Verification
verified against code: yes, 2026-12-04
