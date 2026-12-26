# QA-AD Audit Report: adv1-trace-20261205

## Header
- Run: adv1-trace-20261205. Audited state id: in `sid.txt`. Scope: `scripts/aidlc_ste_check.py` and `scripts/aidlc_trace_check.py`. Depth: Standard.
- Status: AUDIT_COMPLETE.

## Executive summary
- 0 findings in the audited state. 0 items need verification. 0 unreviewed areas.
- One defect came up in generation. It was fixed test-first before the audited state. A comment line in a code block ended an acceptance section (test row 12).

## Prioritised findings
None.

## Findings in detail
None. The defect of the generation stage: a `#` comment line in a code block reset the "acceptance" flag. Then a later AC id counted as a requirement. The fix skips fenced blocks.

## Needs verification
N/A: none.

## Fixes and debt
No blocking item. No debt entry.

## Highest-risk components
`id_lines` and `requirement_lines` in the trace check (the heading and fence rules). No finding remains there.

## Workflow assessment
| Workflow | Status | Important issues |
|---|---|---|
| linter lookup | Healthy | none |
| requirement selection and marks | Healthy | none |
| spec trace and dangling check | Healthy | none |

## Test coverage gaps
Setext headings have no test (not supported). A mark with a closing bracket in the evidence has no test.

## Rejected findings
| Candidate | Reason | Lens citations |
|---|---|---|
| A mark is easy to write (3 characters) | By design (FR-5). The reported list is the control | oracle lens |
| `Path.home()` at import can raise | The old code had the same failure at call time | code lens |
| A closing bracket cuts the evidence | The rest of the text still counts, and it is documented | code lens |

## Coverage summary
- Production LOC in scope: 747 of 747 reviewed (100.0%). Excluded: none. Tests reviewed: the self-test cases in the same files (20 and 14).
- Domains and workflows: 2 shards and 3 workflows, first pass COMPLETE. Second pass: N/A (no Critical component).
- Tests and repros run: both self-tests, the hook self-test and a trace check on the documents of this change.
- Remaining gaps: Windows-only behavior was not run on another platform.
- Independence: one session ran the audit and wrote the code, so independence is weak. The user is the tie-breaker. The user also granted fast-tracked approvals for this change.
- Out of scope by design: security (VAPT scan), performance, accessibility, UX, compatibility and style.
- Last gate line: `QA-AD-GATE: SCRIPTED CHECKS PASS`.

AUDIT_COMPLETE

## Appendix
- Shard map: STE-1 and TRC-1, no findings.
- Confirm-check results: none.
