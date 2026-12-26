# QA-AD Audit Status: ste-changed-20261205

## Run
- Run name: ste-changed-20261205
- Audited state id: `e07eb9f+9d483ceb (re-audit after the fix, first state e07eb9f+d45f657b)`
- Branch: fix/aidlc-ste-no-commit-changed
- Depth: Standard
- Scope list: `scope.txt` (one file: `scripts/aidlc_ste_check.py`)
- Budget: none
- Critical components: none (no authentication, authorisation, payment or data write)
- Extra specs: none
- Date: 2026-12-05

## Intended-behaviour sources
| Source | Path | What it covers |
|---|---|---|
| Requirements | `aidlc-docs/inception/requirements/requirements-ste-changed.md` | FR-1 to FR-7, NFR-1 to NFR-4 |
| Test spec | `aidlc-docs/construction/ste-changed/test-specs/aidlc_ste_check.test-spec.md` | rows 1 to 5 |
| Rule text | `.aidlc-rule-details/common/simplified-technical-english.md` | how `--changed` is used |

## Overall
- Status: AUDIT_COMPLETE
- Current step: Step 11 (approval, after the re-audit)
- Last updated: 2026-12-05
- Last completed task: re-audit STE-1-R1 and completion gate run (`QA-AD-GATE: SCRIPTED CHECKS PASS`)
- Next concrete task: the VAPT scan

## Repository
From `loc.json`: 501 production LOC in 1 file. Test, generated, vendor, config and docs inside the scope: 0. Out of scope: the rest of the repository.

## Architecture map
One standard-library Python command-line script. It calls the vendored STE linter and git through `subprocess`. It has no service, database, queue or network.

## Domains and shards
| Shard | Paths | Production LOC | Workflows | Status | Findings |
|---|---|---|---|---|---|
| STE-1 (first pass), STE-1-R1 (re-audit) | `scripts/aidlc_ste_check.py` | 501 | file selection, harness skip, per-file check | COMPLETE | 1 |

## Workflows
| Workflow | Shards crossed | Callers proven by | First pass | Second pass | Status | Findings |
|---|---|---|---|---|---|---|
| `--changed` file selection | STE-1 | `grep -rn changed_files`: 1 caller (`run`) | COMPLETE | N/A: no Critical component | COMPLETE | STE-1-01 |
| no-commit harness skip | STE-1 | same search | COMPLETE | N/A: no Critical component | COMPLETE | none |
| per-file check and baseline | STE-1 | `grep -rn check_file`: 1 caller (`run`) | COMPLETE | N/A: no Critical component | COMPLETE | none |

## Boundaries
| Boundary | Boundary return or reason N/A | Status | Findings |
|---|---|---|---|
| script to git | read as part of STE-1: `status` and `rev-parse` run with fixed arguments and a timeout | COMPLETE | STE-1-01 |
| script to the vendored linter | N/A: not changed by this change | N/A | none |

## Findings index
| ID | Severity | Final confidence | Component | Confirm record | Status |
|---|---|---|---|---|---|
| STE-1-01 | Medium | CONFIRMED | `scripts/aidlc_ste_check.py` | N/A: Medium, no record needed | fixed (plan steps 12 and 13), re-audited in STE-1-R1: no finding |

## Confirm checks
N/A: no Critical or High finding.

## Blocking items
N/A: none. The one finding is Medium.

## Cited but unowned
None (`coverage_check.py --loc`: 0).

## Rejected
| Candidate | Reason | Lens citations |
|---|---|---|
| A false "no commit yet" skip when `git rev-parse` times out | The skip line is printed, so nothing is hidden. The user sees the line and can pass the files | code lens: `select_files` prints the line |
| Case-insensitive paths on Windows | Git reports paths as stored, and `startswith` matches them as stored | code lens: `harness_dir` |
| A project `scripts/` folder is skipped until the first commit | The user accepted this risk (answer A to question 2) | oracle lens: requirements, Risks |

## Tests and reproductions
| Command or repro | Purpose | Result | Finding |
|---|---|---|---|
| `python scripts/aidlc_ste_check.py --selftest` | unit cases | OK, 19 cases (18 first, 19 after the fix) | none |
| `python scripts/aidlc_hook_selftest.py` | all harness self-tests | ALL OK | none |
| `repro-STE-1-01.sh` | subfolder root | first run: `checked 0 files`, `QA-STE: PASS` (the bug). After the fix: `checked 1 files`, `QA-STE: FAIL` for both roots | STE-1-01 |

## Known gaps
No second pass (no Critical component, as the Standard depth says). Windows-only behavior (path case) was not run on another platform. Paths that git quotes with escapes (non-ASCII names) are still dropped by the `is_file` check, as in the old code.

## Completion gate
- [x] 1. Significant files reviewed (`QA-AD-COVERAGE: PASS 100.0% production LOC reviewed, 0 significant gaps, 0 unknown paths, 0 cited but unowned, 0 errors`)
- [x] 2. Returns valid at the audited state id (`QA-AD-GATE: SCRIPTED CHECKS PASS`)
- [x] 3. Domain reviewed (table above, backed by `findings/STE-1.json`)
- [x] 4. Workflows traced (all COMPLETE)
- [x] 5. Boundaries investigated (table above)
- [x] 6. No incomplete scope (one shard, COMPLETE)
- [x] 7. Confirm records: none needed, no Critical or High
- [x] 8. First pass complete. The second pass is N/A: no Critical component
- [x] 9. Tests run, and the finding reproduced (`repro-STE-1-01.sh`)
- [x] 10. Findings in the last wave: 1 Medium, 0 Critical, 0 High
- [x] 11. Coverage matrix: the shard table
- [x] 12. This file reflects the final state
- [x] 13. Cited but unowned: none. Callers proven by search
- [x] 14. No blocking finding open

## Next actions
1. STE-1-01 is fixed. The user approves the QA-AD stage (given on 2026-12-05 after the re-audit).
2. Run the VAPT scan after the plan steps 14 and 15 finish.
3. Run the VAPT scan.
