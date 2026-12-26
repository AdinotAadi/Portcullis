# Impact: ste-changed

- **Depth**: standard
- **Context mechanism**: plain reference search (`grep`)
- **Contract surfaces touched**: the text output of `--changed` (a new optional line). The exit codes do not change.

## 1. Planned Radius (at code generation planning)
| Node | Reached from | Tier | Resolution (how found) | Plan step or test covering it |
|---|---|---|---|---|
| `run()` in `scripts/aidlc_ste_check.py` | `changed_files` | graph | `grep -rn changed_files`: the only caller, line 323 | step 5, test rows 1 to 4 |
| `selftest()` in the same script | the script | graph | same file | steps 3 and 6 |
| `scripts/aidlc_hook_selftest.py` | runs the script self-test | heuristic | grep `ste_check`: line 22 | step 6 (the hook self-test must end ALL OK) |
| `common/simplified-technical-english.md` step 3 | describes `--changed` | heuristic | grep `--changed` | step 8 |
| Build and Test Step 8.3 and `common/gate-policy.md` GP-7 | tell the user to run `--changed` | inferred | grep `aidlc_ste_check` in `.aidlc-rule-details` | unaffected because they only call the command |
| `~/.claude` install copy | copy of the script and rules | inferred | `operations/install-and-sync.md` | Install and Sync stage |

## 2. Real Radius (after generation, before code review)
| Node | Reached from | Tier | Resolution | Covered by |
|---|---|---|---|---|
| `run()` calls `select_files` (new) | `changed_files` | graph | `git diff` of the script | rows 1 to 4 |
| `selftest()` | the script | graph | same file | 19 cases pass |
| `aidlc_hook_selftest.py` | the script self-test | heuristic | run: ALL OK | step 6 |
| `simplified-technical-english.md`, `reviewer-discipline.md`, `CHANGELOG.md` | text edits | heuristic | `git diff --stat` | steps 8 to 10 |

## 3. Planned Versus Real Differences
| Node | In planned? | Reason for difference |
|---|---|---|
| `select_files` (new function) | no | The refactor in step 7 moved the file selection out of `run()` to keep its cognitive complexity at 15 |
| `repo_prefix` (new function) | no | The fix for QA-AD finding STE-1-01 (plan steps 12 and 13) |

## 4. Contract-Surface Decisions
| Node | Tier | Decision (accept / investigate / adjacent test) | Decided by | Date |
|---|---|---|---|---|
| Output of `--changed` (new line) | inferred | accept: nothing parses the output | the user (answer A to question 3) | 2026-12-05 |

## 5. Advisories Carried From Review
None yet.
