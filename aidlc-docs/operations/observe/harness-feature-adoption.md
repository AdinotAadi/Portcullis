# Observe and Incident: harness-feature-adoption

## Applicability
N/A: nothing is deployed or monitored; the change is rule files, templates, scripts and an optional tool kept in a git repository.

## Signal plan
N/A: no service. For your own working experience, the signs that something is wrong are the hook self-test failing (`python scripts/aidlc_hook_selftest.py`), a guard blocking an edit you expect to be allowed, or the sensors failing a correctly filled artifact. Owner: you.

## Runbook
N/A: no pageable change. First check for any of those signs: re-run the self-test, then follow the rollback in the Post-Change Verification record.

## Incident log
None.

## Approval
Approved by human: yes, 2026-11-25 ("2. Approved.").
