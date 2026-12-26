# ASD-STE100 style is mandatory for generated documentation

- id: M-20261204-02
- date: 2026-12-04
- stage: Operations (harness change)
- tags: ste100, documentation, diagrams
- status: active

## Summary
All generated documentation follows Simplified Technical English (ASD-STE100 style) and every diagram has one meaning. Rule: common/simplified-technical-english.md. Check: scripts/aidlc_ste_check.py --changed, recorded in the Always-On Context section of aidlc-state.md. Existing documents are not rewritten, only changed passages.

## Detail
The user asked for it so that documentation is easy to understand and diagrams are unambiguous. The source skill is danyuchn/asd-ste100-skill (MIT), chosen by the user over three similar skills. It has a deterministic linter, vendored unchanged. The official ASD dictionary is not included, so output is "STE-style", not certified. The wrapper counts only NEW hard findings for files that exist in HEAD, because existing files have hundreds of findings. Diagram rules: title, at most 15 nodes, labels of at most 6 words, labeled edges, no color-only meaning, a Text alternative line. Alternative rejected: rewriting all existing documents at once, because a rewrite can change the meaning.

## Evidence
- audit.md entries 2026-12-04 (STE request and build)
- rule: common/simplified-technical-english.md; script: scripts/aidlc_ste_check.py; skill: shared-skills/asd-ste100/
- gate: common/gate-policy.md GP-7, field "Documentation style (STE)"

## Verification
verified against code: yes, 2026-12-04
