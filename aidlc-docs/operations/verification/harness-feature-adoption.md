# Post-Change Verification: harness-feature-adoption

## Checks
| Behaviour | Check | Command | Result | Evidence |
|---|---|---|---|---|
| Scripts and hooks work | all self-tests | `python scripts/aidlc_hook_selftest.py` | Pass (exit 0, ALL OK) | run at tip 6c4f75e, 2026-11-25 |
| Entry points identical | compare | `cmp CLAUDE.md AGENTS.md` | Pass | identical |
| Sensor on a real artifact | sections check | `python scripts/aidlc_gate_sensors.py sections <findings.md> templates/artifacts/review-findings.template.md` | Pass | PASS |
| Working tree equals reviewed tree | status | `git status --short`, `git rev-parse HEAD^{tree}` | Pass | clean; 3a132459f245c610d0bf8c12ba585cbecfee728e |
| Operations placeholder wording gone | grep | case-insensitive `placeholder` near Operations | Pass | none |
| Hooks fire in a live Claude session | install and trigger | not run | Not run | needs the user's settings |
| Installed `~/.claude` copy matches | drift compare after copy | not run | Not run | copy not performed |
| UI graph kit builds | `npm install` and build | not run | Not run | not installed by design |

## Regression checks
N/A: no impact.md for this change (no application code; blast radius N/A for Markdown and standalone scripts).

## Failures and triage
None among the checks run.

## Coverage honesty
Runtime-proven: the self-test cases and the sensor run. By inspection only: the Markdown rules, the cross-references (script check, 0 new unresolved) and the three forks' rule files (sampled, not read line by line).

## Rollback plan
Nothing is pushed or installed, so rollback is local: note the tip (6c4f75e), then `git reset --hard main` on the branch, or delete the branch. Trigger: the self-test fails after the install copy, or a guard blocks work unexpectedly in a project. Decider: the user. Verified by re-running the self-test and `git log`. Not rehearsed.

## Status record
The change is committed locally in 9 commits and reviewed (Approve). It is not pushed, merged or installed. Verified: self-tests, entry-point equality, sensor, clean tree. Not verified: live hooks, installed copy, the kit. No claim is made about behaviour in a live session.

## Approval
Approved by human: yes, 2026-11-25 ("2. Approved.").
