# Test Spec: aidlc_ste_check

- **Unit**: ste-changed
- **Component**: `scripts/aidlc_ste_check.py` (`--changed` selection)
- **Derived from**: FR-1 to FR-5, AC-1 to AC-4, plan steps 3 to 6
- **Status**: draft
- **Guards** (all must be true before approval): fully-determined [x] | open questions zero [x] | adapter verdict stated [x] | adjacent behaviour addressed [x] | non-coverage complete [x]

## 1. Unit and Seam Map
- Unit under spec: `run(argv)` with `--changed`, and the pure function `split_paths(rels, committed)`.
- Adapter verdict: NOT an adapter. `split_paths` is pure. `run` calls git through `subprocess`, and the tests use a real temporary repository.
- Risk-bearing seams: the decision "a commit exists or not", and the prefix match. A wrong match would hide a project document or check a harness file.

## 2. Collaborator Contracts
| Collaborator | Call | Exact arguments (literal) | Times | Must NOT fire when |
|---|---|---|---|---|
| git | `status --porcelain -uall` | as before | 1 | never changed |
| git | `rev-parse --verify -q HEAD` | fixed arguments | 1 | not applicable |

## 3. Boundaries
| Value | Operator | One below | Exactly at | One above | Source |
|---|---|---|---|---|---|
| Skipped count n | n > 0 prints the skip line | n = 0: no line | n = 1: line | n = 3: line | FR-2 |

## 4. Guard Conditions and Suppressed Effects
| Guard engaged | Effect that must NOT occur | Asserted how |
|---|---|---|
| The repository has a commit | No file is skipped and no skip line is printed | `'skipped' not in out` |
| A file is passed as an argument | It is not skipped | the file name is in the output |
| The path is `templates/custom/n.md` (not an exact harness path) | It is not skipped | counted in `checked N files` |

## 5. Empty and Vacuous Cases
| Check | With zero matching items the unit must | Source |
|---|---|---|
| No harness file in a repository with no commit | print no skip line | FR-2 |

## 6. Ordering
None: do not assert the order of the output lines. Row 5 asserts that the order of the input list does not change the result.

## 7. Test List
| # | Order | Test name | Asserts (literal) | Fingerprint | Suite | Checkpoint | Expected state at checkpoint | Traces to |
|---|---|---|---|---|---|---|---|---|
| 1 | 1 | no_commit_skips_harness | Repository with no commit. Untracked: `scripts/x.md`, `.aidlc-rule-details/y.md`, `shared-skills/z.md` (each with a semicolon, a hard finding), `docs/new.md` and `templates/custom/n.md` (clean). Exit PASS. Output has `checked 2 files` and `skipped 3 harness file(s): no commit yet (.aidlc-rule-details/, scripts/, shared-skills/)` | `skipped 3 harness file(s)` | unit | red | fails: no skip line, and the semicolon files give exit FAIL | FR-1, FR-2, FR-5 |
| 2 | 2 | no_skip_line_when_nothing_skipped | Repository with no commit, only `docs/new.md` (clean). Exit PASS. `'skipped' not in out` | `not in out` | unit | green | passes now (no skip line exists) | FR-2 |
| 3 | 3 | commit_present_checks_harness | Repository with a commit. New file `.aidlc-rule-details/a.md` with a semicolon. Exit FAIL. Output has `.aidlc-rule-details/a.md`. `'skipped' not in out` | `a.md` | unit | green | passes now (old behavior) | FR-3 |
| 4 | 4 | explicit_file_checked | Repository with no commit. `--changed` and the explicit path `scripts/x.md` (a semicolon). Exit FAIL. Output has `scripts/x.md` | `scripts/x.md` | unit | green | passes now (all files are listed) | FR-4 |
| 5 | 5 | split_order_independent | `split_paths` with `committed` False, for every permutation of the 4 paths `docs/a.md`, `scripts/b.md`, `shared-skills/c.md`, `templates/custom/d.md`. The kept list sorted is `['docs/a.md', 'templates/custom/d.md']` and the skipped count is `{'scripts/': 1, 'shared-skills/': 1}` each time. With `committed` True, nothing is skipped | `permutations` | unit | red | fails: `split_paths` does not exist (AttributeError, the unimplemented seam) | FR-1 |
| 6 | 6 | root_is_subfolder | Repository with no commit. `--root sub`. Untracked: `sub/docs/a.md` (a semicolon) and `sub/scripts/x.md` (a semicolon). Exit FAIL. Output has `a.md`, `checked 1 files` and `skipped 1 harness file(s): no commit yet (scripts/)` | `--root sub` | unit | red | fails now: `checked 0 files` and exit PASS (QA-AD finding STE-1-01) | FR-1, FR-3, STE-1-01 |

## 8. Adjacent-Behaviour Guards
| Node from impact.md | Tier | Behaviour that must stay unchanged | Test row |
|---|---|---|---|
| `check_file`, `head_hard` | graph | The per-file check and the "existing findings not counted" rule | the existing case `existing findings not counted` |
| `excluded()` | graph | `audit.md` and `napkin.md` stay excluded | the existing case `--changed excludes audit.md` |

## 9. Non-Coverage
| Not covered | Why | What a future test must assert |
|---|---|---|
| A failing `git rev-parse` because git is missing | `git status` fails first and `run` already returns UNDECIDABLE (existing behavior) | exit 3 when git is missing |
| Rule text (FR-6, FR-7) | Text, no code | a grep of the headings and rule numbers |

## 10. Open Questions
| # | Question | Answer | Status |
|---|---|---|---|
| 1 | none | n/a | closed |
