# SonarQube findings fixed from hook messages; IDE tool needs open files

- id: M-20261204-03
- date: 2026-12-04
- stage: Operations (harness change)
- tags: sonarqube, refactor
- status: active

## Summary
The user asked to fix the SonarQube findings that the VS Code extension flagged. The diagnostics tool returned an empty list because the files were not open in the editor. I fixed the findings that the hook messages showed earlier: cognitive complexity and duplicated literals in aidlc_trace_check.py, a duplicated literal in aidlc_session_reinject.py. Other findings are still unknown until the user opens the files or pastes the Problems panel.

## Detail
Known findings, from the PostToolUse hook messages: python:S3776 in aidlc_trace_check.py (cognitive complexity 30 and 17, limit 15), python:S1192 for the literals plan.md and a.test-spec.md in that file, python:S1192 for napkin.md in aidlc_session_reinject.py. The fork also reported regex-complexity warnings in aidlc_ste_check.py, without line numbers. Fix method: split the long functions into small helpers with the same behavior, and use named constants. The self-tests prove the behavior is unchanged. Not touched: the vendored linter ste-lint.py and the unchanged qa_ad scripts (third-party files).

## Evidence
- audit.md entry 2026-12-04 (sonar findings)
- files: scripts/aidlc_trace_check.py, scripts/aidlc_session_reinject.py
- napkin entry about the diagnostics tool

## Verification
verified against code: yes, 2026-12-04
