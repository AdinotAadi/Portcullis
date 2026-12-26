# AI-DLC State Tracking

Cleaned up on 2026-12-05. The old file is in `aidlc-docs/state-archive/aidlc-state-before-cleanup-20261205.md`. Facts below come from `audit.md`, the git history and the plan files. Approvals are copied from `audit.md`: a stage is ticked only when the user approved it, or when it is marked as skipped with a reason.

## Project Information
- **Project Type**: Brownfield (rules and tooling repository, no application code)
- **Start Date**: 2026-10-29T08:16:48Z
- **Current Stage**: None open. The last completed change is ADV-1 and the trace check (harness 1.5.3, merged to main and pushed to GitLab 2026-12-05, installed)
- **Harness version**: 1.5.3 (see `CHANGELOG.md`)

## Workspace State
- **Existing Code**: Yes (Python scripts; rule files are Markdown)
- **Reverse Engineering Needed**: No (no application code)
- **Workspace Root**: D:\Code\Tests Scripts\Modded AIDLC\modded-aws-aidlc
- **Branch**: main, equal to origin/main at 01936a3 (fast-forward merge of fix/aidlc-adv1-trace-check, 2026-12-05)

## Change Governance
- **Jira Ticket(s)**: N/A (GitHub Issues used instead of Jira)
- **Issue Tracker**: GitHub Issues (`https://github.com/AdinotAadi/Portcullis/issues`)
- **Ticket Verification**: n/a (GitHub Issues)
- **Origin**: personal open-source IAM/PAM project (Portcullis)
- **Exception (GitHub Issues instead of Jira, no placeholders)**: the user stated on 2026-12-26 that there will never be Jira tickets for Portcullis and that work will be tracked using GitHub Issues (`#<id>`), with zero placeholders in MRs/PRs or branch names. Applies to every change in Portcullis.
- **Commit rules (standing user rule, 2026-11-25)**: conventional commits only. Never a `Co-Authored-By` line or any other attribution trailer. One commit per logical change.
- **Evidence Status (G1)**: Not applicable (non-fix change)
- **Backport Table**: n/a
- **Health-Check Owner Status**: N/A
- **Change Type**: feature (harness changes)
- **Target Code Line(s)**: n/a
- **Customer-Facing**: No
- **On-Prem Specific**: No
- **Pipeline Run**: NONE (changes reach main by MR or by a direct push that the user chooses)
- **Gates** (Open/Pass/Fail/Deviation): G0 Deviation | G1 Pass (N/A) | G2 Deviation (no ticket key in commits, user exception) | G3 Not applicable | G4 Not applicable (not customer-reachable)

## Extension Configuration
| Extension | Enabled | Decided At |
|---|---|---|
| Security Baseline | Yes | Requirements Analysis (user answer A, 2026-10-29) |
| Resiliency Baseline | Yes | Requirements Analysis (user answer A, 2026-10-29) |
| Property-Based Testing | Yes (full enforcement) | Requirements Analysis (user answer A, 2026-10-29) |

## Code Location Rules
- **Application Code**: Workspace root (NEVER in aidlc-docs/)
- **Documentation**: aidlc-docs/ only (this folder is git-ignored in this repository, so the records are local files)
- **Structure patterns**: See code-generation.md Critical Rules

## Current Change: STE check for projects with no commit (second pilot, Standard depth, started 2026-12-05)
- **Branch**: fix/aidlc-ste-no-commit-changed (from main e07eb9f, local only)
- **Depth**: Standard. The user passes every gate. Hooks are registered.
- **Questions**: aidlc-docs/inception/requirements/requirement-verification-questions-ste-changed.md
- [ ] Requirements Analysis (answers received, `requirements-ste-changed.md` written, awaiting approval)
- [ ] Workflow Planning
- [x] Code Generation (test-first) (done 2026-12-05, awaiting approval of the completion message)
- [ ] Build and Test
- [x] QA-AD Audit (approved 2026-12-05), VAPT Scan (approved 2026-12-05), Commit Plan (approved 2026-12-05, commits e83c369 5bfe2db e903f26 f1834f3), Automated Code Review (Approve, approved 2026-12-05)
- [x] Merge Request Package: N/A (the user merges directly, 2026-12-05)
- **Code review gate**: open, tree 6d24e23339778e5aaac261b30cccbdadda08ac1e
- [x] Merge to main (ff, pushed to GitLab a67c4a7), Install and Sync (applied 2026-12-05, nothing differs)
- [x] Post-Change Verification and Maintain and Retro (approved 2026-12-05, pilot 2 closed). Release Readiness and Observe and Incident: N/A

## Current Change: ADV-1 and trace check (third change of the pilot series, Standard depth, started 2026-12-05)
- **Branch**: fix/aidlc-adv1-trace-check (from main a67c4a7, local only)
- **Requirements**: aidlc-docs/inception/requirements/requirements-adv1-trace.md. **Plan**: aidlc-docs/inception/plans/execution-plan-adv1-trace.md
- [x] Requirements Analysis and Workflow Planning (approved 2026-12-05)
- [ ] Code Generation (test-first)
- [ ] Build and Test
- [ ] QA-AD Audit, VAPT Scan, Commit Plan, Automated Code Review
- [ ] Install and Sync, Post-Change Verification, Maintain and Retro

## Change History
Each change below was approved by the user at its gates. "Direct push" means that the user chose to push main without an MR package and without an approved review verdict.

| Date | Change | Version | Route to main | Notes |
|---|---|---|---|---|
| 2026-10-29 | LINQ query rules | n/a | MR merged (f1dbe1c, d9d2d94) | All stages approved. Merge Request Package and Release Readiness skipped (no ticket, not customer-reachable). Automated Code Review: verdict Approve |
| 2026-11-18 / 2026-11-19 | Commit Plan stage, local review before MR | n/a | On main (8af2023, 9cbfc7b); the route is not recorded in the files I could read | One commit per logical change. Review must end in Approve before an MR |
| 2026-11-25 | Harness feature adoption (22 features, Operations in 8 stages) | 1.1.0 | MR merged (b417f0a) | Requirements, plan, Build and Test, Commit Plan, Code Review and Operations records approved. Debt entries DEBT-001 and DEBT-002 fixed, not accepted |
| 2026-11-25 | QA-AD Audit and VAPT Scan as Operations stages 1 and 2 | 1.2.0 | MR merged (9da3ca4) | OWASP SCP v2.1 ruleset from the aidlc_pipeline main branch. The MR text was used by the user without a separate approval wording |
| 2026-11-30 | QA-AD completion gate made mandatory, `gate.py` | 1.2.1 | MR merged (08d6312) | |
| 2026-12-04 | Napkin, session memory, minimal-code ladder, evidence on every run, ASD-STE100 documentation style | 1.3.0, 1.3.1, 1.4.0 | Direct push (0e4b7e3) | No MR package and no approved review verdict. Pattern scans and self-tests only |
| 2026-12-04 | SonarQube findings fixed in 9 scripts (no behavior change) | n/a | Direct push (f58780e) | One S8786 warning on `CD_RE` in the governance guard may remain. The user must reopen the files in VS Code to confirm |
| 2026-12-05 | Context condensing rule and context pack script | 1.5.0 | Direct push (951b4bd) | |
| 2026-12-05 | STE check skips harness files without a commit, subfolder root fix, RD order | 1.5.2 | Local fast-forward merge, push to GitLab (a67c4a7) | Pilot 2 at Standard depth, all gates passed by the user. QA-AD found and fixed STE-1-01. Review verdict Approve (tree 6d24e23, then one spacing commit). GitHub backup not updated |

## Open Items
- **User-level install**: current at 1.5.2 (applied 2026-12-05, backup ~/.claude/backup-aidlc-20261204-124515). Hooks beyond the governance guard and the session reminder are not registered yet: see ~/settings.proposed.json and ~/settings.hooks.diff.
- **Sonar**: findings for the files changed on 2026-12-04 are not re-checked. Reopen the files in VS Code and read the Problems tab.
- **Known debt**: DEBT-001 and DEBT-002 are resolved (see `known-debt.md`).
- **Not done on purpose**: conversion of old documents to STE (the check counts only new findings), QA-AD and VAPT runs on the harness changes themselves (N/A: rule files and scripts).
- **Advisory ADV-1** (AIDLC-SEC-0004, `AIDLC_STE_LINTER`): open, the user decides.
- **Retro actions**: trace check N/A marker, self-test runner continues after a failure, GitHub backup push (see `aidlc-docs/operations/maintain/ste-no-commit-changed.md`).
- **Optional**: delete merged local branches (`feat/aidlc-*`, `fix/aidlc-*`) and the scratch scripts in the home folder (`aidlc-commit-*.sh`).

## Always-On Context
- **Napkin read**: 2026-12-10, 19 entries at the start of the 1.9.0 and 1.10.0 change, no change at close
- **Napkin curated this run**: no change, the napkin check passes
- **Memory index read**: 2026-12-10, 8 notes
- **Memory notes written this run**: M-20261210-01, and M-20261208-01 repaired
- **Minimal-code ladder**: N/A: rule, template and script files only, no application code
- **Documentation style (STE)**: checked 19 files, 0 hard, 0 diagram
