# Harness 1.9.0 and 1.10.0 scope lock, implement-fast and active break test

- id: M-20261210-01
- date: 2026-12-10
- stage: Operations (harness change)
- tags: scope-lock, implement-fast, break-test
- status: active

## Summary
Harness 1.9.0 adds a scope lock (SL-1 to SL-7, aidlc_scope_check.py) and /implement-fast (one question batch, one bundled approval). Harness 1.10.0 adds stage 2c, the Active Break Test (AB-1 to AB-9). A proven break blocks the Commit Plan. Targets are in-process, localhost and loopback only.

## Detail
User choices: one bundled approval, fast-track size limits, script check only (no hook). Break test: a proven break blocks, cases live in the run folder, the stage runs at Standard and above. The user wanted active attack testing of owned code that a classifier had blocked before. Authorization record plus sandbox scope is the answer. Nothing evades a classifier. A dummy run found 2 defects and closed in 1 round.

## Evidence
Audit entry Harness 1.9.0 and 1.10.0 in audit.md. Commit plan feat-aidlc-implement-fast-break-test.md. Dummy run report in the scratchpad dummy-breaktest folder.

## Verification
verified against code: yes, 2026-12-10
