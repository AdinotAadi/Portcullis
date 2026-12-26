# Red Checkpoint: ste-changed

- **Date (UTC)**: 2026-12-05
- **Test command**: `python scripts/aidlc_ste_check.py --selftest`
- **Test spec(s)**: `aidlc-docs/construction/ste-changed/test-specs/aidlc_ste_check.test-spec.md`

## 1. Per-Row Result
The self-test runner stops at the first failed case. So I ran rows 2, 3 and 4 by hand in temporary repositories with the same data. I ran row 5 through the self-test, where it also fails.

| Spec row | Test name | Expected (red/green) | Actual | Failure reason observed | Right reason? |
|---|---|---|---|---|---|
| 1 | no_commit_skips_harness | red | failed | The output lists 5 files and 3 hard findings, and it has no skip line. Exit FAIL. The seam (the skip) does not exist | yes |
| 2 | no_skip_line_when_nothing_skipped | green | passed | `checked 1 files, 0 hard`, no skip line (by hand) | yes |
| 3 | commit_present_checks_harness | green | passed | `.aidlc-rule-details/a.md: 1 hard` is checked (by hand) | yes |
| 4 | explicit_file_checked | green | passed | `scripts/x.md` is checked, exit FAIL (by hand) | yes |
| 5 | split_order_independent | red | failed | `NameError: name 'split_paths' is not defined`. The function is the unimplemented seam | yes |

## 2. Resolutions
| Row | Problem (wrong-reason failure, red that passed) | Resolution | Decided by |
|---|---|---|---|
| none | none | none | me |

## 3. Frozen Files
N/A: the tests are cases inside `scripts/aidlc_ste_check.py`, the same file as the code. A hash of the file would change with the implementation. The rows in the spec are the fixed part. I do not edit the test code of rows 1 to 5 during implementation.

## 4. Freeze Enforcement
- Guard installed (`scripts/aidlc_frozen_tests_guard.py`): no
- The freeze is advisory for this unit (stated in the completion summary). The guard needs a separate test file.

## 5. Refactor Phase
- Status: pending (plan step 7)
- Full test command rerun after refactor: pending
