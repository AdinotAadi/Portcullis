# Functional Design: Harness Scripts and Hooks (Unit U4, feature F11)

Common contract. Plain Python 3, standard library only, no network, `pathlib`. Exit codes: `0` pass or allow, `1` finding that fails the check, `2` hook block (message on stderr), `3` undecidable (nothing read, template missing, state unparseable). A check that read no input never reports pass. Every script has `--selftest` (exit 0 on success). Shared helpers live in `scripts/aidlc_common.py`.

Hook payload: JSON on stdin with `tool_name`, `tool_input`, `cwd`, `hook_event_name`. The project root is the nearest ancestor of the target path (or `cwd`) containing `aidlc-docs/`.

| Script | Kind | Inputs | Output / exit | Invariants |
|---|---|---|---|---|
| `aidlc_gate_sensors.py` | CLI | artifact files, template dir, plan, known-debt, findings, impact | `PASS`/`FAIL` lines per sensor; 0/1/3 | Template headings are read from template files at runtime, never hardcoded. Missing template means exit 3. Pure functions: same input gives same output; table-row order does not change the verdict. |
| `aidlc_trace_check.py` | CLI | feature dir with requirements, `plan.md`, `test-specs/*.test-spec.md` | findings `ORPHAN-REQUIREMENT`, `UNPLANNED-REQUIREMENT`, `DANGLING-TRACE`, `MISSING-TEST` (fatal), `UNTRACED-TEST` (reported); 0/1/3 | Every requirement ID must trace to a test-spec row and a plan step; a trace to an unknown ID is fatal; no input read is exit 3. |
| `aidlc_radius.py` | CLI | targets, edge list JSON and/or `--scan-root`, optional git co-change, `--ceiling` | table rows plus one `RADIUS` machine line; 0, 3 when no edge source | Tier by resolution: ast/module is graph, history/llm is heuristic, missing is inferred. Strongest edge wins per node. Ceiling caps every edge; co-change is capped at heuristic. Result is independent of edge order. |
| `aidlc_frozen_tests_guard.py` | PreToolUse hook | `aidlc-docs/.frozen-tests` list (one path or `dir/` per line) | exit 2 on write to a listed path | No list or empty list allows. Payload unparseable while a list exists blocks (undecidable). |
| `aidlc_diff_first.py` | Pre/PostToolUse hook | marker `aidlc-docs/.markers/diff-read` holding a hash of `git diff HEAD` | PostToolUse on `git diff`/`git show` writes the marker; PreToolUse on a write to `aidlc-docs/operations/code-review/*.md` needs a marker equal to the current tree hash, else exit 2 | A review file cannot be written before the diff was read, and the marker goes stale when the tree changes. |
| `aidlc_stage_tick_guard.py` | PreToolUse hook | edits to `aidlc-state.md` or `aidlc-docs/**/plans/*.md` | exit 2 if a newly ticked `[x]` line carries no evidence | Evidence is `approved <date>`, `skipped`, `N/A`, or `evidence:`. Only newly ticked lines are judged. |
| `aidlc_session_reinject.py` | SessionStart / PreCompact hook | state, plans, handover, frozen list, marker | reminder text on stdout, always exit 0 | Read-only; complements `aidlc-session-reminder.py`, does not repeat its governance text. |
| `aidlc_hook_selftest.py` | CLI | none | runs all `--selftest`, subprocess hook cases, property cases, registration check; 0/1 | Property cases: tiering is order independent, sensors are idempotent. |

Failure direction: hooks block only what they claim to guard and say why. They are installed by copying `templates/claude-settings-hooks.example.json`; nothing here edits user settings.
