# Build and Test Summary: Harness Feature Adoption and Operations Overhaul

**Date**: 2026-11-25 | **Branch**: feat/aidlc-harness-feature-adoption (uncommitted) | **Evidence class**: local-only (no pipeline; personal harness)

## Built
- U1: `operations/operations.md` (8-stage index, Step 3b, stages 5-8 pointers), 5 new operations rule files, 5 operations templates
- U2: 7 `common/` rule files, 14 further templates, depth matrix (workflow-planning Step 2.6)
- U3 (fork): 8 `construction/` rule files, 8 templates, edits to code-generation.md and build-and-test.md
- U4 (fork): 9 scripts in `scripts/`, Functional Design, hook settings example
- U5/U6 (fork): `shared-skills/` (2 skills), `templates/testing/` (19 files), `tools/ui-graph-kit/` (3.0 MB, source only)
- Wiring: CLAUDE.md = AGENTS.md, process-overview, welcome-message, terminology, workspace-detection, workflow-planning, release-governance stage order, README, .gitignore (allow `tools/`, ignore `node_modules`, `dist`, `__pycache__`)

## Checks and results
| Check | Command / method | Result |
|---|---|---|
| Hook and script self-tests | `python scripts/aidlc_hook_selftest.py` | ALL OK (7 new scripts, 2 legacy self-tests, 4 hook registrations, property-style cases) |
| Sensor negative and positive | `aidlc_gate_sensors.py sections` on an unfilled and a filled copy of a template | unfilled: FAIL exit 1 (placeholder, guidance); filled: PASS exit 0 |
| Entry points identical | `cmp CLAUDE.md AGENTS.md` | identical |
| Operations placeholder wording | grep `placeholder` (case-insensitive) near Operations across rules, entry points, README | none left |
| NFR-1 no agents | grep sub-agent, orchestrator, Agent tool, dispatch over all added files | only explicit exclusion statements (fast-track-lane, session-resume notes) |
| Cross-references | script over backticked paths in rule files | 0 new unresolved; 7 pre-existing `collaboration/*.md` references are project-time files |
| Scripts safety | grep for network, `eval`, `exec`, `os.system` | none; `subprocess` only runs `git` (and self-test runs the scripts) |
| LINQ rules untouched | `git diff --stat` | `common/linq-query-rules.md` not modified |

## Not run, stated plainly
- The earlier ad-hoc "28/28 LINQ invariant checks" script is not in the repo, so it was not re-run; the file it checks is unmodified.
- The UI graph kit was not installed, built or tested (`npm install` not run, by design). Its source still contains qalc-process comments (kit README says so).
- Hooks were not installed into a live Claude session; only stdin/exit-code behaviour was tested.
- The sensors and trace check were tested on fixtures, not on real filled artifacts of this repo.
- Property-Based Testing extension: applied to script self-tests (order independence, idempotence); Security and Resiliency baselines are N/A for Markdown, checked for scripts via the safety grep (no network, no shell execution).

## Residuals carried (see requirements R1-R6)
Inline confirm checks are not independent; frozen tests need the hooks installed; skills live in `shared-skills/`; kit adds 3 MB.
