# Impact: adv1-trace

- **Depth**: standard
- **Context mechanism**: plain reference search (`grep`)
- **Contract surfaces touched**: the output of `aidlc_trace_check.py` (a new `INSPECTED` line, fewer fatal lines) and the removal of the variable `AIDLC_STE_LINTER`. The exit codes do not change.

## 1. Planned Radius (at code generation planning)
| Node | Reached from | Tier | Resolution (how found) | Plan step or test covering it |
|---|---|---|---|---|
| `find_linter`, `run`, `selftest` in `scripts/aidlc_ste_check.py` | the variable lookup | graph | `grep -rn AIDLC_STE_LINTER`: only this file | steps 3, 5, rows 1 and 2 |
| `requirement_ids`, `analyze`, `run`, `selftest` in `scripts/aidlc_trace_check.py` | the requirement rule | graph | `grep -rn requirement_ids`: lines 36, 92, 131, 140 | steps 3, 6, rows 3 to 9 |
| `scripts/aidlc_hook_selftest.py` | runs both self-tests | heuristic | grep `aidlc_trace_check` | step 7 |
| `construction/traceability.md`, `construction/build-and-test.md` | describe the command and the findings | heuristic | grep `aidlc_trace_check` in `.aidlc-rule-details` | step 8 (`build-and-test.md` line 260 only calls the script, so no change) |
| `README.md` line 48 | lists the scripts | inferred | grep | unaffected because it only names the script |
| `~/.claude` install copy | copy of both scripts and the rule files | inferred | `operations/install-and-sync.md` | Install and Sync stage |
| Old requirements files with AC ids | tools that read them | inferred | the trace check on the documents of the previous change gave 18 fatal rows | row 3 and the Build and Test run on this change |

## 2. Real Radius (after generation, before code review)
N/A: filled after step 7.

## 3. Planned Versus Real Differences
N/A: filled after step 7.

## 4. Contract-Surface Decisions
| Node | Tier | Decision (accept / investigate / adjacent test) | Decided by | Date |
|---|---|---|---|---|
| Removal of `AIDLC_STE_LINTER` | inferred | accept: no use in the harness, the user chose the removal | the user (answer "Remove the override entirely") | 2026-12-05 |
| New `INSPECTED` line | inferred | accept: nothing parses the output | the user (answer "Marker on the requirement") | 2026-12-05 |

## 5. Advisories Carried From Review
ADV-1 (AIDLC-SEC-0004) is closed by step 5 when this change is merged.
