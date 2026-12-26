# Commit Plan: fix/aidlc-ste-no-commit-changed

**Base**: main = origin/main (e07eb9f) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-05
Conventional commit only, no trailer (rule 14). No message in this plan or in the script has a trailer.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `fix(aidlc): skip harness files in the STE check when no commit exists` | `scripts/aidlc_ste_check.py` (the version without the subfolder fix, see below), `.aidlc-rule-details/common/simplified-technical-english.md` | The script version of this commit passes the self-test with 18 cases (run in a temporary copy). The rule text matches FR-6 |
| 2 | `fix(aidlc): find changed files when the STE check root is a subfolder` | `scripts/aidlc_ste_check.py` (final version) | Self-test 19 cases OK. Hook self-test ALL OK. The repro of STE-1-01 now fails the check as it must |
| 3 | `fix(aidlc): put reviewer discipline rule RD-9 before RD-10` | `.aidlc-rule-details/operations/reviewer-discipline.md` | A grep of the rule numbers gives 1 to 10 in order (AC-5) |
| 4 | `docs(aidlc): record harness version 1.5.2 in the changelog` | `CHANGELOG.md` | The entry lists the changes of commits 1 to 3 |

## Why these groups
- Commits 1 and 2 touch one file. They are two logical changes: a new skip rule, and a fix for an older defect that the QA-AD audit found (STE-1-01). I split them with the intermediate blob recipe (rule 7). The file for commit 1 is the final file without the `repo_prefix` function, without the pathspec and `removeprefix` change, and without test row 6. It is saved as `C:\Users\aditya.patel\aidlc-ste-intermediate.py`. The script puts it in the index for commit 1 and then stages the real file for commit 2.
- The rule text for step 3 goes with commit 1, because it describes the skip rule.
- Commit 3 is an independent fix (user answer 4A).
- The CHANGELOG is one commit after the code, as for version 1.5.1.

## Excluded
- `aidlc-docs/` (git-ignored, local records).
- Nothing else. The working tree has 4 changed files and no untracked file outside `aidlc-docs/`.

## After the commits
- `git log --oneline e07eb9f..HEAD` must show the 4 subjects above.
- The working tree must be clean. `git diff HEAD` must be empty, so the tree equals the tested tree (hash `95925cb7b2545fa6df0962280f622b49ee64458e` of the diff to e07eb9f).
- Run `python scripts/aidlc_ste_check.py --selftest` and `python scripts/aidlc_hook_selftest.py` at the final commit. Intermediate commits: commit 1 is verified in a temporary copy, commits 3 and 4 are text only.
- Nothing is pushed.

**Script**: `C:\Users\aditya.patel\aidlc-commit-ste-no-commit.sh` (you run it).
