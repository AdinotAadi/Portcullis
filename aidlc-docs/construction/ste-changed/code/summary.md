# Code Summary: STE check in a project with no commit

## What changed
- `scripts/aidlc_ste_check.py`: the constant `HARNESS_DIRS`, and the functions `harness_dir`, `split_paths`, `has_commit` and `select_files`. `changed_files` now returns the kept files and a count of skipped files for each harness folder. `run` prints one line `skipped <n> harness file(s): no commit yet (<folders>)` when a skip happens. 6 self-test cases are new (19 in all). After the QA-AD audit, `repo_prefix` and a pathspec fix a false pass when `--root` is a subfolder of the repository (finding STE-1-01).
- `.aidlc-rule-details/common/simplified-technical-english.md`: step 3 of "How to apply" describes the skip and says to pass a skipped file as an argument.
- `.aidlc-rule-details/operations/reviewer-discipline.md`: RD-9 now comes before RD-10.
- `CHANGELOG.md`: entry 1.5.2.

## Evidence
- `python scripts/aidlc_ste_check.py --selftest` ends OK (19 cases).
- `python scripts/aidlc_hook_selftest.py` ends ALL OK.
- `python scripts/aidlc_ste_check.py --changed` ends `QA-STE: PASS` (3 files, 0 hard).

## What I did not do and did not check
- The freeze of the tests is advisory. The tests are in the same file as the code, so the frozen-test guard cannot hash them.
- Rows 2 to 4 of the red checkpoint ran by hand, because the self-test runner stops at the first failure.
- The SonarQube complexity warning for `selftest()` (23, many nested test functions) is older than this change. I did not change it.
- A project folder named `scripts/` is skipped until the first commit. The user accepted this risk.
- `aidlc-docs/project-profile.md` does not exist in this repository, so no version was recorded there.
