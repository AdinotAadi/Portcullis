# Commit Plan: feat/aidlc-fix-loop-1-8-0

**Base**: main = origin/main (405cdb6) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-08
Conventional commit only, no trailer. Stage explicit paths only. Do not push.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `feat(aidlc): add the agent brief, parallel-agent limits and append helper` | `.aidlc-rule-details/common/parallel-agents.md`, `.aidlc-rule-details/common/session-continuity.md`, `templates/artifacts/agent-brief.template.md`, `scripts/aidlc_agent_brief_check.py`, `scripts/aidlc_append.py`, `scripts/aidlc_hook_selftest.py` | hook self-test ALL OK, both new scripts pass `--selftest` |
| 2 | `feat(aidlc): add the fix-loop rules and the audit depth evidence` | `.aidlc-rule-details/construction/fix-loop.md`, `.aidlc-rule-details/construction/code-generation.md`, `.aidlc-rule-details/common/gate-policy.md`, `.aidlc-rule-details/common/confirm-checks.md`, `.aidlc-rule-details/common/collaboration-traceability.md`, `.aidlc-rule-details/operations/qa-ad-audit.md`, `.aidlc-rule-details/operations/qa-ad-audit/output-contract.md`, `.aidlc-rule-details/operations/vapt-scan.md`, `.aidlc-rule-details/inception/workflow-planning.md`, `.aidlc-rule-details/inception/application-design.md`, `templates/artifacts/qa-ad-report.template.md`, `templates/artifacts/vapt-report.template.md` | rule files read back, STE check: 8 hard findings left (see below) |
| 3 | `docs(aidlc): allow sub-agents with the brief and record harness version 1.8.0` | `CLAUDE.md`, `AGENTS.md`, `CHANGELOG.md` | changelog entry 1.8.0 present |

**Order**: commit 1 first, because the rules in commit 2 and 3 point to its files. No commit leaves a broken reference.
**Why 3 commits**: tooling (1), rules and templates (2), entry points and changelog (3). Each is one logical change.
**Not in any commit**: `aidlc-docs/` (git-ignored: napkin, audit, memory note, this plan).
**Known gap**: the STE check shows 8 hard findings. They are long sentences or semicolons in older lines that the change extended. They are not fixed here.
**Not changed**: the global `~/.claude/CLAUDE.md` still says "No orchestrator or sub-agent is part of this workflow".
**Branch**: create `feat/aidlc-fix-loop-1-8-0` from main before the first commit.
**Script**: `C:\Users\aditya.patel\aidlc-commit-fix-loop.sh` (written after approval).
