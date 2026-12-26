# Commit Plan: feat/aidlc-napkin-memory-ladder

**Base**: origin/main (08d6312, harness 1.2.1) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-04 (audit.md)
**Expected end tree**: `1169f52d190a062ddedcf889ccf5d8e119051eae`. Conventional commits only, no trailers.
**User decisions**: claude-mem as "protocol plus optional plugin adapter"; napkin at `aidlc-docs/napkin.md`, always on; ponytail in the Code Generation plan and steps (advisory in review).

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `feat(aidlc): add always-on napkin runbook with a structure checker` | `common/napkin.md`, `templates/artifacts/napkin.template.md`, `scripts/aidlc_napkin_check.py`, `shared-skills/napkin/` | napkin self-test 7 cases OK; the template passes the checker |
| 2 | `feat(aidlc): add file-based session memory with optional claude-mem adapter notes` | `common/session-memory.md`, `common/session-memory-adapters.md`, `templates/artifacts/memory-index.template.md`, `memory-note.template.md`, `scripts/aidlc_memory.py`, `shared-skills/session-memory/` | memory self-test 8 cases OK; index template equals an empty rebuild; scaffolded note headings equal the template |
| 3 | `feat(aidlc): add the minimal-code ladder to code generation and review` | `construction/minimal-code-ladder.md`, `templates/artifacts/plan.template.md`, `construction/code-generation.md`, `operations/reviewer-discipline.md` (RD-9), `common/fast-track-lane.md`, `shared-skills/ponytail/` | references resolve; plan template keeps its earlier sections and adds one |
| 4 | `feat(aidlc): wire the napkin, session memory and ladder into the entry points and session flow` | `CLAUDE.md`, `AGENTS.md`, `README.md`, `common/session-continuity.md`, `common/process-overview.md`, `common/welcome-message.md`, `inception/workspace-detection.md`, `inception/workflow-planning.md` (depth matrix), `operations/maintain-and-retro.md`, `scripts/aidlc_session_reinject.py`, `scripts/aidlc_hook_selftest.py` | `cmp CLAUDE.md AGENTS.md` identical; hook self-test ALL OK |
| 5 | `docs(aidlc): record harness version 1.3.0 in the changelog` | `CHANGELOG.md` | entry present |

**Order**: 1, 2, 3 are independent; 4 after them (it registers their scripts and references their rules); 5 last.
**Review so far**: `rules.json` patterns on the added lines: 1 hit, a deliberate fake secret string inside the memory script's own self-test (R011 pattern, test fixture, not a finding). The new scripts use no network, `subprocess`, `eval` or `exec`. QA-AD and VAPT were not run on this change (N/A: rule files plus two small stdlib scripts).
**Script**: `C:\Users\aditya.patel\aidlc-commit-napkin-memory.sh` (no push; the branch has no upstream configured).

---

## Follow-up v2 (2026-12-04): evidence on every run
**Approved by human**: yes, 2026-12-04 (audit.md). Commits 1-5 above were made by the assistant at the user's request (tip 36bbc74, tree 1169f52d... as reviewed). The user then required that the three practices are used on every run, so evidence became a gate.
**Expected end tree**: `6211255e1dc7e4604cb430e7b23cee0fa899889d`.

| # | Message | Files | Verified |
|---|---|---|---|
| 6 | `feat(aidlc): add a check script for the always-on context evidence of a run` | `scripts/aidlc_context_check.py`, `scripts/aidlc_hook_selftest.py` | self-test 8 cases OK; hook self-test ALL OK; the check passes on this repo's own state (start and close) after it first caught a malformed memory note verification line |
| 7 | `feat(aidlc): require napkin, session memory and ladder evidence on every run` | `CLAUDE.md`, `AGENTS.md`, `README.md`, `common/{fast-track-lane,gate-policy,napkin,session-continuity,session-memory}.md`, `construction/{build-and-test,minimal-code-ladder}.md`, `inception/{workflow-planning,workspace-detection}.md`, `operations/{maintain-and-retro,operations}.md` | entry points identical; GP-7; Build and Test Step 8.3; state template section; at least one memory note per run |
| 8 | `docs(aidlc): record harness version 1.3.1 in the changelog` | `CHANGELOG.md` | entry present |

**Script**: `C:\Users\aditya.patel\aidlc-commit-context-gate.sh` (no push, no trailer). `aidlc-docs/napkin.md`, `aidlc-docs/memory/` and the state edits are git-ignored local files (this repo ignores `aidlc-docs/`).

---

## Follow-up v3 (2026-12-04): Simplified Technical English for all generated documentation
**Approved by human**: yes, 2026-12-04 (audit.md). Commits 6-8 (7c1db1d, 35f4fbd, 0b25edd) were made at the user's request and match the reviewed tree 6211255e....
**Expected end tree**: `1d03c3bac170feb407bff5b26f0110e4925e3796`.
**Source**: danyuchn/asd-ste100-skill (MIT), chosen by the user; commit c5026c9; linter and SKILL.md vendored unchanged (hash-checked).

| # | Message | Files | Verified |
|---|---|---|---|
| 9 | `feat(aidlc): add the asd-ste100 skill and a documentation style check script` | `shared-skills/asd-ste100/` (vendored skill, linter, NOTICE, INSTALL), `scripts/aidlc_ste_check.py`, `scripts/aidlc_hook_selftest.py` | wrapper self-test 12 cases OK; vendored linter self-test OK; hook self-test ALL OK |
| 10 | `feat(aidlc): add the Simplified Technical English rule with diagram clarity rules` | `common/simplified-technical-english.md`, `common/content-validation.md`, `common/artifact-templates.md` (AT-7), `operations/reviewer-discipline.md` (RD-10) | the rule file itself passes the style check with 0 hard findings |
| 11 | `feat(aidlc): require the documentation style check as evidence on every run` | `CLAUDE.md`, `AGENTS.md`, `scripts/aidlc_context_check.py`, `common/gate-policy.md`, `inception/workflow-planning.md`, `inception/workspace-detection.md`, `construction/build-and-test.md`, `common/process-overview.md`, `common/welcome-message.md` | context check self-test 9 cases OK; entry points identical; `aidlc_ste_check.py --changed` PASS (0 hard, 0 diagram) |
| 12 | `docs(aidlc): record harness version 1.4.0 in the changelog` | `CHANGELOG.md`, `README.md` | entry present |

**Policy shown by the check**: files that exist in HEAD count only NEW hard findings (existing documents hold hundreds, for example `common/` 456). `--strict` counts all. Existing documents are not rewritten.
**Review so far**: `rules.json` patterns on the added lines (vendored linter excluded): 0 hits. The vendored linter has no network, subprocess, `eval` or `exec`. QA-AD and VAPT: N/A (rule files, one vendored MIT script and one wrapper script).
**Script**: `C:\Users\aditya.patel\aidlc-commit-ste100.sh` (no push, no trailer).
