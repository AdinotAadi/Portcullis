# Code Summary: Linter lookup (ADV-1) and trace check

## What changed
- `scripts/aidlc_ste_check.py`: the constant `HOME_LINTER` and a lookup that reads no environment variable (FR-1 to FR-3). The self-test patches `HOME_LINTER`. New case: the variable is ignored. 20 cases in all.
- `scripts/aidlc_trace_check.py`: `id_lines`, `requirement_ids`, `criteria_ids` and `inspected_marks` (FR-4 to FR-7). New finding `INSPECTED`. A spec row may trace an acceptance criterion. 13 cases in all (9 new).
- `.aidlc-rule-details/construction/traceability.md`: the command line and the findings that the script has, the acceptance rule and the mark (FR-8).
- `templates/artifacts/requirements-spec.template.md`: one guidance line.
- `CHANGELOG.md`: entry 1.5.3.

## Evidence
- Self-tests: STE check 20 cases OK, trace check 13 cases OK, hook self-test ALL OK.
- `python scripts/aidlc_ste_check.py --changed` ends `QA-STE: PASS`.
- The trace check on the documents of this change: `PASS`, 12 requirements, the six static ones listed as INSPECTED.

## Found during generation (test-first, not a hidden change)
- The description of the mark in FR-5 matched the mark rule (evidence `<evidence>`). A placeholder is now rejected (row 10).
- A spec row that traced an acceptance criterion became `DANGLING-TRACE`. A criterion is now a valid trace target (row 11).

## What I did not do and did not check
- The freeze of the tests is advisory (tests share a file with the code).
- AC-3 (a search of `scripts/` for the variable gives no result) is amended: the name stays in one self-test case that proves the script ignores it.
- Headings in setext style (underlined) are not read. A `#` comment line inside a code block ends an acceptance section. A real requirement under a heading with the word "acceptance" is skipped. A mark cannot contain a closing bracket.
- A mark is easy to write. The `INSPECTED` lines are the list that the user reviews.
