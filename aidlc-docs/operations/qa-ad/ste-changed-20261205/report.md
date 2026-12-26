# QA-AD Audit Report: ste-changed-20261205

## Header
- Run: ste-changed-20261205. Audited state id: `e07eb9f+9d483ceb` (re-audit). First state: `e07eb9f+d45f657b`. Scope: `scripts/aidlc_ste_check.py`. Depth: Standard.
- Status: AUDIT_COMPLETE.

## Executive summary
- 1 finding: 0 Critical, 0 High, 1 Medium (CONFIRMED), 0 Low. It is fixed and the shard was re-audited (STE-1-R1): no finding.
- 0 items need verification. 0 unreviewed areas.
- The change itself (the harness skip) has no defect. The finding is in older code that the change touches.

## Prioritised findings
| ID | Severity | Confidence | Component | Bug | Impact | Status |
|---|---|---|---|---|---|---|
| STE-1-01 | Medium | CONFIRMED | `scripts/aidlc_ste_check.py` | `--changed` finds no file when `--root` is a subfolder of the repository | A false `QA-STE: PASS` | new, fixed |

## Findings in detail
**STE-1-01.** `git status --porcelain` prints paths relative to the repository top level. The code joins them to `--root`. When `--root` is a subfolder, `is_file()` is false for each path, so the list is empty and the check passes. The harness skip never sees the paths. Run `repro-STE-1-01.sh` to see it. The old code had the same defect. A normal run from the project root is not affected. The fix is to join the paths to the git top level (`rev-parse --show-toplevel`).

## Needs verification
N/A: none.

## Fixes and debt
No blocking item. The user chose to fix STE-1-01 now ("Option A, then approve and continue"). The fix is plan steps 12 and 13: test row 6 (red, then green) and a change to `changed_files`. The shard was re-audited. The older return is in `findings-superseded/`. No debt entry.

## Highest-risk components
`changed_files` (file selection). It is the only place with a finding.

## Workflow assessment
| Workflow | Status | Important issues |
|---|---|---|
| `--changed` file selection | Minor Issues | STE-1-01 |
| no-commit harness skip | Healthy | none |
| per-file check and baseline | Healthy | none |

## Test coverage gaps
The self-test had no case for `--root` set to a subfolder, which is how STE-1-01 stayed hidden. Row 6 now covers it. No test covers a missing git program for `has_commit`. The code path returns False and the earlier `git status` call already stops the run.

## Rejected findings
| Candidate | Reason | Lens citations |
|---|---|---|
| False "no commit yet" skip after a git timeout | The skip line is printed, so nothing is hidden | code lens |
| Case-insensitive paths on Windows | Git reports paths as stored | code lens |
| A project `scripts/` folder skipped before the first commit | The user accepted the risk (answer A to question 2) | oracle lens |

## Coverage summary
- Production LOC in scope: 501 of 501 reviewed (100.0%). Excluded: none. Tests reviewed: the 19 self-test cases in the same file.
- Domains and workflows: 1 shard and 3 workflows, first pass COMPLETE. Second pass: N/A (no Critical component).
- Tests and repros run: self-test OK (19 cases), hook self-test ALL OK, repro of STE-1-01 (fails before the fix, passes after).
- Remaining gaps: Windows-only behavior was not run on another platform. Paths that git quotes with escapes (non-ASCII names) are still dropped, as in the old code.
- Independence: one session ran the audit and the confirm lenses. The same session wrote the change, so independence is weak. The user is the tie-breaker.
- Out of scope by design: security (VAPT scan), performance, accessibility, UX, compatibility and style.
- Last gate line: `QA-AD-GATE: SCRIPTED CHECKS PASS`.

AUDIT_COMPLETE

## Appendix
- Shard map: STE-1 holds STE-1-01.
- Confirm-check results: none (no Critical or High finding).
