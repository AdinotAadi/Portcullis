# Maintain and Retro: ste-no-commit-changed

## Known-debt review
No entry was opened. DEBT-001 and DEBT-002 stay resolved.

## Advisory sweep
- ADV-1 (AIDLC-SEC-0004, pre-existing): `find_linter` runs the file that `AIDLC_STE_LINTER` names. Open. The user decides: fix, or known-debt entry as pending-acceptance.
- Closed: the spacing slip in `EXCLUDE_SUFFIX` (commit a67c4a7).

## As-built refresh
N/A: this repository has no as-built map.

## Test-suite maintenance
`aidlc_ste_check.py` has 19 self-test cases. The tests share a file with the code, so the frozen-test guard cannot protect them.

## Changelog and version
Version 1.5.2 is in `CHANGELOG.md`. The user-level install matches it. `aidlc-docs/project-profile.md` does not exist, so no version is recorded there.

## Retrospective
What worked: test-first found the right red reasons. The QA-AD audit found a real defect (a false pass with a subfolder root). The VAPT clause AIDLC-SEC-0003 forced a short threat model for the new `git` calls.
What did not work:
- `aidlc_trace_check.py` gives a fatal result for text-only requirements and counts AC ids as requirements.
- The self-test runner stops at the first failure, so the green rows of a red checkpoint do not show.
- The Edit tool trimmed a trailing space and made the spacing slip.
- The hook messages were the only source of IDE findings. The diagnostics tool returns nothing for files that are not open.
- The QA-AD and VAPT records conflict with the STE synonym rule (heading "Confirm checks"), so they need `--disable synonym-rotation`.

## Actions
| # | Action | Owner |
|---|---|---|
| 1 | Add an N/A marker for static-evidence requirements to the trace check, and ignore AC ids | the user decides if and when |
| 2 | Make the self-test runner continue after a failure, or print each case | the user decides |
| 3 | Decide on ADV-1 | the user |
| 4 | Optional: push the GitHub backup (still at ae79348) | the user |

## Approval
Approved by human: yes, 2026-12-05.
