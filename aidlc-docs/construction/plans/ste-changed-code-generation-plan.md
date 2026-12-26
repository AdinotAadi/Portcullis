# Code Generation Plan: STE check in a project with no commit

Unit: one unit (`aidlc_ste_check.py` and two rule files). Depth: Standard. Requirements: `aidlc-docs/inception/requirements/requirements-ste-changed.md`.

## Governance checks (G2)
- Ticket: none (standing exception). Commits follow the Commit Plan: conventional format, no trailer, one logical change per commit.
- No backport, migration or On-Prem step applies (not customer-reachable).

## Steps
- [x] 1. Derive the test spec `aidlc-docs/construction/ste-changed/test-specs/aidlc_ste_check.test-spec.md` (FR-1 to FR-5). Approved with this plan. (approved 2026-12-05 with the plan)
- [x] 2. Run the planned-set blast radius and write `aidlc-docs/construction/ste-changed/impact.md`. (evidence: impact.md written)
- [x] 3. Write the new self-test cases in `scripts/aidlc_ste_check.py` exactly as the spec says. (evidence: 5 cases added, selftest runs 18 cases)
- [x] 4. Red checkpoint: run `python scripts/aidlc_ste_check.py --selftest`. Rows 1 and 5 must fail for the reason in the spec. Rows 2, 3 and 4 must pass. Write `aidlc-docs/construction/ste-changed/red-checkpoint.md`. Freeze the tests. (evidence: red-checkpoint.md (rows 1 and 5 red for the right reason, rows 2-4 green))
- [x] 5. Implement in `scripts/aidlc_ste_check.py` (FR-1 to FR-5): constant `HARNESS_DIRS`, functions `harness_dir`, `split_paths`, `has_commit`, and a change to `changed_files` and `run`. (evidence: HARNESS_DIRS, harness_dir, split_paths, has_commit, select_files added)
- [x] 6. Run the self-test until all cases pass (green). (evidence: selftest OK (18 cases), hook selftest ALL OK)
- [x] 7. Refactor: check that no function has a cognitive complexity above 15 and that no string literal repeats. (evidence: run() split into select_files, repeated literals moved to NEW_DOC and X_DOC. The IDE complexity warning for run() gone)
- [x] 8. Update `common/simplified-technical-english.md`, "How to apply", step 3 (FR-6). Update the installed copy only through the install script, never by hand. (evidence: step 3 of How to apply updated)
- [x] 9. Reorder RD-9 and RD-10 in `operations/reviewer-discipline.md` (FR-7). This is its own commit. (evidence: RD-9 now before RD-10 (grep))
- [x] 10. Add the CHANGELOG entry `1.5.2` and update the version in `aidlc-docs/project-profile.md`. (evidence: CHANGELOG 1.5.2 added. N/A for project-profile.md: the file does not exist in this repository)
- [x] 11. Write the code summary `aidlc-docs/construction/ste-changed/code/summary.md`. (evidence: code/summary.md written)

- [x] 12. Fix for QA-AD finding STE-1-01 (user decision A, 2026-12-05). Add test-spec row 6 (`--root` set to a subfolder, FR-1 and FR-3) and a self-test case. Run it red. (evidence: test-spec row 6 and self-test case, red: checked 0 files)
- [x] 13. Fix `changed_files`: run `git status` with the pathspec `.` and remove the `git rev-parse --show-prefix` value from each path. Run the self-test until it passes. (evidence: repo_prefix added, changed_files uses pathspec and removeprefix, selftest 19 cases OK)
- [x] 14. Re-audit shard STE-1: new return `STE-1-R1.json` at the new state id. Move `STE-1.json` to `findings-superseded/`. Run the gate again. (evidence: STE-1-R1.json, old return in findings-superseded, gate SCRIPTED CHECKS PASS)
- [x] 15. Update the code summary, the CHANGELOG entry and the Build and Test summary with the fix. (evidence: summary, CHANGELOG and Build and Test summary updated)

## File set
| Task | File set | Wave |
|---|---|---|
| 1 | `aidlc-docs/construction/ste-changed/test-specs/aidlc_ste_check.test-spec.md` | W1 |
| 2 | `aidlc-docs/construction/ste-changed/impact.md` | W2 |
| 3, 5, 6, 7 | `scripts/aidlc_ste_check.py` (the steps run one after the other, so no shared-file clash) | W3 |
| 4 | `aidlc-docs/construction/ste-changed/red-checkpoint.md` | W4 |
| 8 | `.aidlc-rule-details/common/simplified-technical-english.md` | W5 |
| 9 | `.aidlc-rule-details/operations/reviewer-discipline.md` | W6 |
| 10 | `CHANGELOG.md`, `aidlc-docs/project-profile.md` | W7 |
| 11 | `aidlc-docs/construction/ste-changed/code/summary.md` | W8 |

## Tests
The test spec is the first artifact (step 1). It has 5 rows. Each row is a self-test case in the script. The hook self-test (`python scripts/aidlc_hook_selftest.py`) runs the script self-test, so it must end ALL OK.

## Blast radius
Planned set. A search for `changed_files`, `has_commit`, `HARNESS_DIRS` and `split_paths` in all `.py`, `.md` and `.json` files found one caller: `run()` in the same script (line 323). Other files call the script as a command: the rule `common/simplified-technical-english.md`, `scripts/aidlc_hook_selftest.py` and the Build and Test stage. Only people read the output text of `--changed`. Details are in `impact.md` (step 2).

## Traceability
| Requirement | Step | Test row |
|---|---|---|
| FR-1, FR-5 | 5 | 1 |
| FR-2 | 5 | 1, 2 |
| FR-3 | 5 | 3 |
| FR-4 | 5 | 4 |
| FR-1 (the order of the list does not matter) | 5 | 5 |
| FR-6 | 8 | none: a text change, checked by the STE check and a grep |
| FR-7 | 9 | none: a text change, checked by a grep (AC-5) |
| NFR-2 | 7 | none: checked by reading and by the IDE diagnostics |
| NFR-3 | 11 | the STE check |
| NFR-4 | 6 | the self-test and the hook self-test |

## Minimal-code ladder
Level: `full`.
| Addition | Rung | Evidence |
|---|---|---|
| New file | none | No new file in the code. The change is in an existing script |
| `HARNESS_DIRS` constant | 7 (minimum code) | Rung 2 search: `grep -rn "harness" scripts/*.py` finds no existing list of harness paths. Rung 3: the standard library has no such list |
| `harness_dir`, `split_paths` | 7 | Rung 2 search: the only path filter is `excluded()`, which has a different job (file names that are never checked). Rung 3: `str.startswith` with a tuple does the match, so no regex and no `fnmatch` |
| `has_commit` | 6 (one call) | Rung 2 search: `head_hard` runs `git show HEAD:...` but it does not report whether HEAD exists. A new one-call function is smaller than a change to its return value |
| New dependency | rung 1: none needed | Standard library only (NFR-1) |

Not done on purpose: no `--harness` flag and no automatic detection of the harness repository (the user chose answer A to questions 1 and 2).
Not checked: folder names with different letter case on Windows. Git reports paths as stored, so the match is exact.
