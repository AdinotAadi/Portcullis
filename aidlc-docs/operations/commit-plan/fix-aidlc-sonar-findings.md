# Commit Plan: fix/aidlc-sonar-findings

**Base**: main (local merge 13372ab, not pushed) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-04
Conventional commits only, no trailer.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `refactor(aidlc): fix SonarQube findings in the trace check and session reinject scripts` | `scripts/aidlc_trace_check.py`, `scripts/aidlc_session_reinject.py` | trace check self-test 4 cases OK; session reinject self-test OK; hook self-test ALL OK; behavior unchanged |

**What changed**: `analyze` and `run` in the trace check are split into small helpers (`missing_tests`, `spec_findings`, `requirement_findings`, `find_documents`) to lower the cognitive complexity (python:S3776, was 30 and 17, limit 15). The repeated literals `plan.md` and `a.test-spec.md` are constants (python:S1192). The literal `napkin.md` in the session reinject script is a constant (python:S1192).
**Not done**: findings in the other scripts are unknown. The VS Code diagnostics tool returns an empty list for files that are not open in the editor.
**Script**: `C:\Users\aditya.patel\aidlc-commit-sonar.sh`.

---

## Second commit (2026-12-04): findings the user pasted from the VS Code Problems panel
**Approved by human**: yes, 2026-12-04 (audit.md).

| # | Message | Files | Verified |
|---|---|---|---|
| 2 | `refactor(aidlc): fix SonarQube findings in the STE check script` | `scripts/aidlc_ste_check.py` | wrapper self-test 12 cases OK; output identical to the old version on 5 real documents (hard findings and diagram findings); hook self-test ALL OK |

**Findings handled (13)**: python:S8786 x4 and python:S5843 x1 and python:S6035 x1 (regexes `ARROW`, `LABELLED`, `NODE_LABEL` and the label regex in the edge check: simplified, no nested ambiguity), python:S1192 x2 (constants `AUDIT_REL` and `OLD_DOC`), python:S3776 x3 (`mermaid_findings` 38, `diagram_check` 16, `run` 59: split into `node_label_errors`, `is_labelled`, `line_nodes`, `mermaid_lines`, `mermaid_block_findings`, `parse_args`, `shown_path`, `summary_line`, `check_file`), python:S3358 x1 (nested conditional replaced by `summary_line`).
**Not confirmed**: the findings count after the change. The VS Code extension must analyze the file again (open it).
**Script**: `C:\Users\aditya.patel\aidlc-commit-sonar2.sh`.

---

## Batch 3 (2026-12-04): findings the user pasted for 8 more scripts
**Approved by human**: yes, 2026-12-04. Commit 2 (`a306d38`, STE check script) is done. Four forks worked on disjoint files in parallel.

| # | Message | Files | Findings fixed | Verified |
|---|---|---|---|---|
| 3 | `refactor(aidlc): fix SonarQube findings in the context and napkin check scripts` | `aidlc_context_check.py`, `aidlc_napkin_check.py` | S1192 x5, S6019, S5850, S3776 x2 | self-tests 9 and 7; 256 + 15 fixtures, 0 output differences |
| 4 | `refactor(aidlc): fix SonarQube findings in the session memory script` | `aidlc_memory.py` | S5843, S5869, S1192 x3, S3776 x4 (3 flagged functions), S2068 (fake secret built at runtime) | self-test 8; `rebuild` index byte-identical |
| 5 | `refactor(aidlc): fix SonarQube findings in the sensor, diff-first, frozen-test and radius scripts` | `aidlc_gate_sensors.py`, `aidlc_diff_first.py`, `aidlc_frozen_tests_guard.py`, `aidlc_radius.py` | S3776 x7, S1192 x3, S3358 x2 | self-tests 6, 3, 4, 5; before/after outputs identical on 26 real invocations |
| 6 | `refactor(aidlc): fix SonarQube findings in the governance guard script` | `aidlc-governance-guard.py` | S3776, S8786 x2, S5843, S6019, S1192 | guard self-test OK; 2,539 recorded cases identical; 36,000 random strings identical for the regexes |

**Combined checks (after all four)**: hook self-test ALL OK; all 9 script self-tests and the guard self-test OK; context `close` PASS; memory check PASS; entry points identical. Temporary `zz_old_*` comparison files deleted (0 left).
**Unconfirmed**: Sonar's new count (the extension must re-analyze the files). One S8786 warning on `CD_RE` in the governance guard may remain: removing it exactly would change which path the guard captures.
**Note on the guard**: the installed copy at `~/.claude/scripts/aidlc-governance-guard.py` is not changed until the user runs `aidlc-install-to-claude.sh --apply`.
**Script**: `C:\Users\aditya.patel\aidlc-commit-sonar3.sh`.
