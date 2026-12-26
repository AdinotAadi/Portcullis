# Test Spec: scripts (STE check lookup and trace check)

- **Unit**: adv1-trace
- **Component**: `scripts/aidlc_ste_check.py` (linter lookup) and `scripts/aidlc_trace_check.py` (requirement selection, inspection)
- **Derived from**: FR-1 to FR-7, AC-1 to AC-6, plan steps 3 to 7
- **Status**: draft
- **Guards** (all must be true before approval): fully-determined [x] | open questions zero [x] | adapter verdict stated [x] | adjacent behaviour addressed [x] | non-coverage complete [x]

## 1. Unit and Seam Map
- Unit under spec: `find_linter(root)` and `run` in the STE check. `requirement_ids`, `inspected_marks` and `analyze` in the trace check.
- Adapter verdict: NOT an adapter. The trace functions are pure. The lookup reads the file system, and the tests use temporary folders and a patched `HOME_LINTER`.
- Risk-bearing seams: the lookup order and the heading rule. A wrong order could pick an unexpected file. A wrong heading rule would hide a real requirement or count a criterion.

## 2. Collaborator Contracts
| Collaborator | Call | Exact arguments (literal) | Times | Must NOT fire when |
|---|---|---|---|---|
| environment | `os.environ.get` | `AIDLC_STE_LINTER` | 0 | always: the script never reads it |

## 3. Boundaries
| Value | Operator | One below | Exactly at | One above | Source |
|---|---|---|---|---|---|
| Length of the evidence text | at least 3 characters | 2 characters: not accepted | 3 characters: accepted | 5 words: accepted | FR-5, FR-6 |

## 4. Guard Conditions and Suppressed Effects
| Guard engaged | Effect that must NOT occur | Asserted how |
|---|---|---|
| The variable `AIDLC_STE_LINTER` names a file that does not exist | The script must not return UNDECIDABLE because of it | exit PASS for a clean file |
| An ID stands under the heading "Acceptance criteria" | It must not appear as a requirement | `requirement_ids` result |
| A requirement has a marker with 2 characters of evidence | No `INSPECTED` line | `ORPHAN-REQUIREMENT` is in the result |

## 5. Empty and Vacuous Cases
| Check | With zero matching items the unit must | Source |
|---|---|---|
| A requirements file with no "acceptance" heading | count every ID, as before | FR-4 |
| A requirements file with no marker | print no `INSPECTED` line | FR-5 |

## 6. Ordering
None: do not assert the order of the output. Row 9 asserts that the order of the lines inside a section does not change the result.

## 7. Test List
| # | Order | Test name | Asserts (literal) | Fingerprint | Suite | Checkpoint | Expected state at checkpoint | Traces to |
|---|---|---|---|---|---|---|---|---|
| 1 | 1 | env_variable_ignored | `AIDLC_STE_LINTER` points to `nope.py` (absent). `HOME_LINTER` is the real linter. A clean file: exit PASS | `ignores the variable` | unit | red | fails: the variable is read, the file is absent, exit 3 | FR-1 |
| 2 | 2 | no_linter_is_undecidable | `--root` is an empty temporary folder and `HOME_LINTER` is absent. Exit is 3 | `UNDECIDABLE` | unit | green | passes now (existing case, rewritten to patch `HOME_LINTER`) | FR-2 |
| 3 | 3 | acceptance_section_not_requirement | Text: `## Requirements`, line `- **FR-1** a`, `## Acceptance criteria`, line `- **AC-1** (FR-1) x`. `requirement_ids` equals `{'FR-1'}` | `{'FR-1'}` | unit | red | fails: the result also has AC-1 | FR-4 |
| 4 | 4 | inspected_is_covered | Text: `- **FR-2** a text rule (verified by inspection: grep of the rule numbers)`. The plan cites FR-2. No spec row. `analyze` has `('INSPECTED', 'FR-2: grep of the rule numbers')` and no fatal code | `INSPECTED` | unit | red | fails: ORPHAN-REQUIREMENT FR-2 is present and INSPECTED is not | FR-5 |
| 5 | 5 | short_evidence_not_accepted | Marker `(verified by inspection: ab)` for FR-2. `analyze` has `ORPHAN-REQUIREMENT` for FR-2 and no `INSPECTED` | `ab` | unit | green | passes now: no marker is known, so ORPHAN-REQUIREMENT is present | FR-6 |
| 6 | 6 | inspected_still_needs_plan | Marker with good evidence for FR-2. The plan does not cite FR-2. `analyze` has `UNPLANNED-REQUIREMENT` and has no `ORPHAN-REQUIREMENT` for FR-2 | `only FR-1` | unit | red | fails: ORPHAN-REQUIREMENT FR-2 is present | FR-5 |
| 7 | 7 | inspected_may_be_traced | Marker with good evidence for FR-2. A spec row traces FR-2. The plan cites FR-2. No fatal code | `traced too` | unit | green | passes now: a traced requirement has no fatal code | FR-7 |
| 8 | 8 | cli_prints_inspected_and_passes | A feature folder with one requirement that has a marker, a plan and one test-spec for another requirement. `run` returns PASS | `cli inspected` | unit | red | fails: ORPHAN-REQUIREMENT, exit FAIL | FR-5 |
| 9 | 9 | section_order_independent | The lines of the Acceptance section in every order (`itertools.permutations` of 3 lines). `requirement_ids` equals `{'FR-1', 'FR-2'}` each time | `permutations` | unit | red | fails: the result has the AC ids | FR-4 |
| 10 | 10 | placeholder_not_accepted | Marker `(verified by inspection: <evidence>)`. `ORPHAN-REQUIREMENT` for FR-2 and no `INSPECTED` (found when the trace check ran on this change: the description of the marker matched) | `placeholder` | unit | red | fails now: INSPECTED FR-2 with the evidence `<evidence>` (added after the first green run) | FR-6 |
| 11 | 11 | criterion_may_be_traced | A spec row traces `FR-1, AC-1`. AC-1 stands under `## Acceptance criteria`. No fatal code (no `DANGLING-TRACE`) | `AC-1` | unit | red | fails: `DANGLING-TRACE AC-1 is not a requirement` (a QA-AD style finding by me during generation) | FR-4, FR-7 |
| 12 | 12 | fenced_comment_is_not_heading | `## Requirements`, `- **FR-1** a`, `## Acceptance criteria`, a code block with the line `# run it`, then `- **AC-1** (FR-1) x`. `requirement_ids` equals `{'FR-1'}` | `{'FR-1'}` | unit | red | fails: the comment line reset the acceptance flag, so AC-1 counted as a requirement (found by a probe during generation) | FR-4 |

## 8. Adjacent-Behaviour Guards
| Node from impact.md | Tier | Behaviour that must stay unchanged | Test row |
|---|---|---|---|
| `analyze` for tables with `\| FR-1 \|` rows | graph | The table form of requirement IDs | the existing case `ids` |
| `spec_findings` | graph | `DANGLING-TRACE`, `UNTRACED-TEST`, `MISSING-TEST` | the existing cases `findings` and `missing test path` |
| `aidlc_ste_check.py --changed` | graph | the harness skip and the subfolder root | the existing cases of the previous change |

## 9. Non-Coverage
| Not covered | Why | What a future test must assert |
|---|---|---|
| Setext headings | The templates use `#` headings | A heading with an underline ends an Acceptance section |
| FR-3, FR-8 and NFR-1 to NFR-3 | Text or static limits | inspection: a search and the STE check |

## 10. Open Questions
| # | Question | Answer | Status |
|---|---|---|---|
| 1 | none | n/a | closed |
