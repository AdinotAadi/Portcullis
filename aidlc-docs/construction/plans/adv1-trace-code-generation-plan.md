# Code Generation Plan: Linter lookup (ADV-1) and trace check

Unit: one unit (two scripts, two text files and the CHANGELOG). Depth: Standard. Requirements: `aidlc-docs/inception/requirements/requirements-adv1-trace.md`.

## Governance checks (G2)
- Ticket: none (standing exception). Commits follow the Commit Plan: conventional format, no trailer, one logical change per commit.
- No backport, migration or On-Prem step applies.

## Steps
- [x] 1. Derive the test spec `aidlc-docs/construction/adv1-trace/test-specs/scripts.test-spec.md` (FR-1 to FR-7). Approved with this plan. (approved 2026-12-05)
- [x] 2. Run the planned-set blast radius and write `aidlc-docs/construction/adv1-trace/impact.md`. (evidence: impact.md written)
- [x] 3. Write the new self-test cases in `scripts/aidlc_ste_check.py` and `scripts/aidlc_trace_check.py` exactly as the spec says. (evidence: 8 cases added, red run in red-checkpoint.md)
- [x] 4. Red checkpoint: run both self-tests and each new case by hand. Write `aidlc-docs/construction/adv1-trace/red-checkpoint.md`. (evidence: red-checkpoint.md)
- [x] 5. Implement FR-1 to FR-3 in `scripts/aidlc_ste_check.py`: remove the environment lookup, add the constant `HOME_LINTER`, change the docstring, and make the self-test set `HOME_LINTER` instead of the variable. (evidence: HOME_LINTER constant, find_linter has no environment lookup, selftest 20 cases OK)
- [x] 6. Implement FR-4 to FR-7 in `scripts/aidlc_trace_check.py`: heading rule in `requirement_ids`, new function `inspected_marks`, new finding `INSPECTED`. (evidence: line_id, id_lines, requirement_ids, criteria_ids, inspected_marks, INSPECTED finding, selftest 13 cases OK)
- [x] 7. Run all self-tests until they pass (green). Refactor: check the complexity of each new or changed function and the repeated literals. (evidence: all self-tests and hook self-test pass, repeated literals and the regex simplified, no new IDE warning in changed functions at last edit)
- [x] 8. Update `construction/traceability.md` and `templates/artifacts/requirements-spec.template.md` (FR-8). (evidence: traceability.md step 2 and notes, template guidance line)
- [x] 9. Add the CHANGELOG entry `1.5.3`. (evidence: CHANGELOG 1.5.3)
- [x] 10. Write the code summary `aidlc-docs/construction/adv1-trace/code/summary.md`. (evidence: code/summary.md)

## File set
| Task | File set | Wave |
|---|---|---|
| 1 | `aidlc-docs/construction/adv1-trace/test-specs/scripts.test-spec.md` | W1 |
| 2 | `aidlc-docs/construction/adv1-trace/impact.md` | W2 |
| 3, 5, 7 | `scripts/aidlc_ste_check.py` | W3 |
| 3, 6, 7 | `scripts/aidlc_trace_check.py` | W4 |
| 4 | `aidlc-docs/construction/adv1-trace/red-checkpoint.md` | W5 |
| 8 | `.aidlc-rule-details/construction/traceability.md`, `templates/artifacts/requirements-spec.template.md` | W6 |
| 9 | `CHANGELOG.md` | W7 |
| 10 | `aidlc-docs/construction/adv1-trace/code/summary.md` | W8 |

## Tests
The test spec has 9 rows. Each row is a self-test case in one of the two scripts. The hook self-test runs both, so it must end ALL OK.

## Blast radius
Planned set. A search for `requirement_ids` and `aidlc_trace_check` found these callers: `analyze` and `run` in the same script, the hook self-test list, and text references in `build-and-test.md`, `traceability.md` and `README.md`. A search for `AIDLC_STE_LINTER` found only `scripts/aidlc_ste_check.py`. Nothing parses the output of either script. Details are in `impact.md` (step 2).

## Traceability
| Requirement | Step | Test row |
|---|---|---|
| FR-1 | 5 | 1 |
| FR-2 | 5 | 2 |
| FR-3 | 5 | none: inspection (a search of `scripts/`) |
| FR-4 | 6 | 3, 9 |
| FR-5 | 6 | 4, 6, 8 |
| FR-6 | 6 | 5 |
| FR-7 | 6 | 7 |
| FR-8 | 8 | none: inspection (a grep of the command line and the marker text) |
| NFR-1, NFR-2, NFR-3 | 7 | none: inspection |
| NFR-4 | 7 | none: inspection, the self-tests and the hook self-test |

## Minimal-code ladder
Level: `full`.
| Addition | Rung | Evidence |
|---|---|---|
| New file | none | No new code file. The change is in two existing scripts |
| `HOME_LINTER` constant in `aidlc_ste_check.py` | 7 (minimum code) | Rung 2 search: `grep -n "claude" scripts/aidlc_ste_check.py` shows the same path built inline in `find_linter`. The constant replaces that inline path and the environment lookup, so the change removes code. Rung 1: the override does not need to exist (user answer) |
| `inspected_marks` in `aidlc_trace_check.py` | 7 | Rung 2 search: `grep -n "inspection" scripts/*.py` finds no existing handler. Rung 3: the `re` module does the match, one regular expression |
| Heading rule in `requirement_ids` | 6 (a few lines in an existing function) | Rung 2 search: `requirement_ids` already loops over lines. A section flag fits there, so no new function |
| New dependency | rung 1: none needed | Standard library only (NFR-1) |

Not done on purpose: no `--linter` option, no new finding types except `INSPECTED`.
Not checked: Markdown headings written in setext style (underlines) are not read as headings. The templates use `#` headings.
