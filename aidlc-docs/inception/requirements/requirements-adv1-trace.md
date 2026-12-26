# Requirements Spec: Linter lookup (ADV-1) and trace check (pilot 2 findings)

## Intent
**What:** Make two fixes that came out of the second pilot.
1. ADV-1: the STE check must not let an environment variable choose the file that it runs.
2. The trace check must handle acceptance criteria and requirements that cannot be tested.

**Why:**
- `scripts/aidlc_ste_check.py` runs the linter file that `AIDLC_STE_LINTER` names. Whoever controls the environment can run any Python file (VAPT advisory AIDLC-SEC-0004).
- `scripts/aidlc_trace_check.py` counts each acceptance criterion (AC-1 ...) as a requirement. It also has no marker for a requirement that is verified by inspection. The pilot got 18 fatal rows for a clean change.
- The rule `construction/traceability.md` says that such a requirement is "marked verified by inspection". The script does not know that mark. The rule also shows a command line that the script does not accept.

**Source:** The second pilot (audit.md, 2026-12-05) and the three answers of the user. Remove the override entirely. Split acceptance criteria by section heading. Mark inspection on the requirement.

## Scope
**In scope**
- `scripts/aidlc_ste_check.py`: the linter lookup and its self-test
- `scripts/aidlc_trace_check.py`: requirement selection, the inspection marker and its self-test
- `construction/traceability.md`: command line, acceptance rule, marker
- `templates/artifacts/requirements-spec.template.md`: one guidance line for the marker
- `CHANGELOG.md`: entry 1.5.3

**Out of scope**
- A `--linter` option (the user chose to remove the override entirely)
- A change to the vendored linter
- New finding types other than `INSPECTED`
- A re-run of old traceability records

## Requirements
**Functional**
- **FR-1** `aidlc_ste_check.py` must not read `AIDLC_STE_LINTER` or any other environment variable to find the linter. It looks in two places in this order: `<root>/shared-skills/asd-ste100/scripts/ste-lint.py`, then `~/.claude/skills/asd-ste100/scripts/ste-lint.py`.
- **FR-2** When neither file exists, the script ends with `UNDECIDABLE` and exit code 3, as before.
- **FR-3** The script docstring must not mention the variable. (verified by inspection: a search of scripts for the variable name)
- **FR-4** `aidlc_trace_check.py` must not count an ID as a requirement when it stands under a heading that contains the word "acceptance" (any letter case). The section ends at the next heading of any level.
- **FR-5** A requirement line that has the text `(verified by inspection: <evidence>)` with at least 3 characters of evidence is covered without a test-spec row. The script prints `INSPECTED <id>: <evidence>` and marks it as reported, not fatal. It still needs a plan step (UNPLANNED-REQUIREMENT stays fatal).
- **FR-6** A marker with empty or shorter evidence does not count. The requirement then follows the normal rule (ORPHAN-REQUIREMENT).
- **FR-7** A test-spec row that traces an inspected requirement is not an error.
- **FR-8** `construction/traceability.md` must show the command line that the script accepts, the findings that it prints, the acceptance rule and the marker. The requirements template must carry one guidance line for the marker. (verified by inspection: a grep of the command line and the marker text)

**Non-functional**
- **NFR-1** Standard library only, no network. (verified by inspection: the imports of both scripts)
- **NFR-2** No function with a cognitive complexity above 15, and no repeated string literal. (verified by inspection: the IDE complexity warnings)
- **NFR-3** All new text follows the STE rule (0 hard findings). (verified by inspection: the STE check on the changed files)
- **NFR-4** All self-tests keep passing, and the hook self-test ends ALL OK. (verified by inspection: the self-tests and the hook self-test)

**Extensions** (state file): Security Baseline, Resiliency Baseline and Property-Based Testing are enabled. Security applies to FR-1 (it closes ADV-1). Resiliency applies to FR-2 (a missing linter ends with exit 3, never with a pass). Property-Based Testing applies to FR-4: the section rule gives the same result for any order of the lines inside a section.

## Open questions
None. The three questions have answers.

## Debt
No entry is pending. ADV-1 is closed by FR-1 when this change is merged.

## Acceptance criteria
- **AC-1** (FR-1) With `AIDLC_STE_LINTER` set to a file that does not exist, the check still finds the real linter and passes a clean file.
- **AC-2** (FR-2) With no linter in the root and none in the home folder, the exit code is 3.
- **AC-3** (FR-3) A search of `scripts/` for `AIDLC_STE_LINTER` gives no result.
- **AC-4** (FR-4) A requirements file with AC-1 under "Acceptance criteria" gives no finding for AC-1.
- **AC-5** (FR-5) A requirement with a marker and 5 words of evidence gives `INSPECTED` and the check passes.
- **AC-6** (FR-6) A marker with empty evidence still gives `ORPHAN-REQUIREMENT`.
- **AC-7** (FR-8) `traceability.md` shows `aidlc_trace_check.py <feature-dir> [--requirements FILE] [--root DIR]`.
- **AC-8** (NFR-3) `python scripts/aidlc_ste_check.py --changed` ends `QA-STE: PASS` for the files of this change.

## Risks and notes
- Any user who set `AIDLC_STE_LINTER` loses that override. A search found no use in the harness. The error message names the two places that the script reads.
- A requirement under a heading with the word "acceptance" that is a real requirement is skipped. The heading rule accepts this risk.
- Depth is Standard. One unit of work.

## Governance
- Ticket: none. The standing no-ticket exception applies (G0 Deviation, G1 not applicable).
- Branch: `fix/aidlc-adv1-trace-check`.
