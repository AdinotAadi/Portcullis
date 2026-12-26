# Unit Test Instructions: ste-changed

## Run
1. Script self-test: `python scripts/aidlc_ste_check.py --selftest`. Expected: `OK: aidlc_ste_check selftest (19 cases)`.
2. All harness self-tests: `python scripts/aidlc_hook_selftest.py`. Expected: the last line is `ALL OK`.

## Results on 2026-12-05
- Step 1: OK, 19 cases (13 old and 6 new).
- Step 2: ALL OK, 29 PASS lines.

## If a test fails
Read the first failure. The runner stops at the first failed case. Fix the cause, then run both commands again.
