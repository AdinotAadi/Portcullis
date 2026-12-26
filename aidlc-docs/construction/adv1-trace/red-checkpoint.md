# Red Checkpoint: adv1-trace

- **Date (UTC)**: 2026-12-05
- **Test command**: `python scripts/aidlc_trace_check.py --selftest` and `python scripts/aidlc_ste_check.py --selftest`
- **Test spec(s)**: `aidlc-docs/construction/adv1-trace/test-specs/scripts.test-spec.md`

## 1. Per-Row Result
The trace check runner prints every failed case, so rows 3 to 9 show in one run. The STE runner stops at the first failure, so I read row 1 from its output.

| Spec row | Test name | Expected | Actual | Failure reason observed | Right reason? |
|---|---|---|---|---|---|
| 1 | env_variable_ignored | red | failed | `assert rc == EXIT_PASS, 3`: the variable names a missing file, so the lookup returns None (UNDECIDABLE) | yes |
| 2 | no_linter_is_undecidable | green | passes (existing case, not yet rewritten) | n/a | yes |
| 3 | acceptance_section_not_requirement | red | failed | the result contains AC-1 | yes |
| 4 | inspected_is_covered | red | failed | no INSPECTED line, ORPHAN-REQUIREMENT FR-2 is present | yes |
| 5 | short_evidence_not_accepted | green | passed | ORPHAN-REQUIREMENT FR-2, no INSPECTED | yes |
| 6 | inspected_still_needs_plan | red | failed | ORPHAN-REQUIREMENT FR-2 is present | yes |
| 7 | inspected_may_be_traced | green | passed | no fatal code | yes |
| 8 | cli_prints_inspected_and_passes | red | failed | `FAIL: 2 requirement(s)`, exit FAIL | yes |
| 9 | section_order_independent | red | failed | the AC ids are in the result for every order | yes |

## 2. Resolutions
| Row | Problem | Resolution | Decided by |
|---|---|---|---|
| none | none | none | me |

## 3. Frozen Files
N/A: the tests are cases inside the scripts, the same files as the code. The rows in the spec are the fixed part. I do not edit the test code of rows 1 to 9 during implementation. Row 2 and the helper `go` are the exception: they patch `HOME_LINTER` (plan step 5). Rows 10 and 11 came later (see the code summary).

## 4. Freeze Enforcement
- Guard installed: no. The freeze is advisory for this unit.

## 5. Refactor Phase
- Status: pending (plan step 7)
