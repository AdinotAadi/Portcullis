# Commit Plan: feat/aidlc-implement-fast-break-test

**Base**: main = origin/main (7eb8972) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-10. User wording: "Don't stop, commit when you are able to do it properly."
Conventional commit only, no trailer. Stage explicit paths only. Do not push.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `feat(aidlc): add the scope lock and the implement-fast flow` | `.aidlc-rule-details/construction/scope-lock.md`, `.aidlc-rule-details/construction/implement-fast.md`, `.aidlc-rule-details/construction/code-generation.md`, `.aidlc-rule-details/common/gate-policy.md`, `.aidlc-rule-details/common/fast-track-lane.md`, `templates/artifacts/plan.template.md`, `scripts/aidlc_scope_check.py`, `shared-skills/implement-fast/SKILL.md`, `shared-skills/implement-fast/INSTALL.md` | scope check selftest PASS (6 cases) |
| 2 | `feat(aidlc): add the active break test stage` | `.aidlc-rule-details/operations/break-test.md`, `.aidlc-rule-details/construction/build-and-test.md`, `templates/artifacts/break-test.template.md`, `templates/artifacts/break-test-authorization.template.md`, `scripts/aidlc_break_scope_check.py`, `shared-skills/break-test/SKILL.md`, `shared-skills/break-test/INSTALL.md` | break scope selftest PASS (8 cases), dummy-project run, sensors PASS |
| 3 | `docs(aidlc): wire the new stage and flow into the entry points and record harness version 1.10.0` | `.aidlc-rule-details/operations/operations.md`, `.aidlc-rule-details/inception/workflow-planning.md`, `CLAUDE.md`, `AGENTS.md`, `CHANGELOG.md`, `scripts/aidlc_hook_selftest.py` | hook self-test ALL OK, changelog has 1.9.0 and 1.10.0 |

**Order**: 1, 2, 3. The files of commit 3 mix both changes (operations.md, workflow-planning.md, the entry points, the changelog and the self-test list). They go last, so every file they name already exists.
**Always-on context**: `aidlc_context_check.py close` PASS. STE check 19 files, 0 hard. Memory check PASS.
**Not in any commit**: `aidlc-docs/` (git-ignored), and the dummy project in the scratchpad.
**Branch**: create `feat/aidlc-implement-fast-break-test` from main. Merge fast-forward only after the commits. Do not push.
**Script**: `C:\Users\aditya.patel\aidlc-commit-implement-fast-break-test.sh`.
