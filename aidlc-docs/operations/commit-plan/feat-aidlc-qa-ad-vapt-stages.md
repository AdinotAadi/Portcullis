# Commit Plan: feat/aidlc-qa-ad-vapt-stages

**Base**: main (b417f0a, includes the merged harness-adoption MR) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-11-25 (audit.md)
**Expected end tree**: `040abae96de6fcb761d65d85dce5b09a8d8cd029`
**Excluded**: `aidlc-docs/` (git-ignored). Commit messages: conventional commits only, no `Co-Authored-By` or other trailer (standing user rule, Commit Plan rule 14).

| # | Message | Purpose | Files | Why grouped | Verified |
|---|---|---|---|---|---|
| 1 | `feat(aidlc): add VAPT scan stage with the OWASP security ruleset` | VAPT Scan rule, the OWASP SCP v2.1 ruleset (from the aidlc_pipeline main branch, with an adoption note), report template and the `/vapt-scan` skill | `.aidlc-rule-details/operations/vapt-scan.md`, `.aidlc-rule-details/operations/security-ruleset.md`, `templates/artifacts/vapt-report.template.md`, `shared-skills/vapt-scan/SKILL.md` | One capability: the scan, its standard, its record and its entry point | section sensor PASS on a filled copy of the template |
| 2 | `feat(aidlc): add QA-AD audit stage` | Inline functional bug audit: rule, 7 reference files, 2 unchanged stdlib scripts and a schema, 2 templates and the `/qa-ad-audit` skill | `.aidlc-rule-details/operations/qa-ad-audit.md`, `.aidlc-rule-details/operations/qa-ad-audit/`, `scripts/qa_ad/`, `templates/artifacts/qa-ad-status.template.md`, `templates/artifacts/qa-ad-report.template.md`, `shared-skills/qa-ad-audit/` | One capability | scripts smoke-tested (`loc_count.py`, `coverage_check.py`); sensor PASS on filled templates |
| 3 | `feat(aidlc): run QA-AD audit and VAPT scan before the commit plan` | Make them Operations stages 1-2 (ten stages), started from Build and Test Step 8.4, blocking on Critical/High; depth matrix rows | `.aidlc-rule-details/operations/operations.md`, `.aidlc-rule-details/construction/build-and-test.md`, `.aidlc-rule-details/common/{fast-track-lane,process-overview,release-governance,terminology,welcome-message}.md`, `.aidlc-rule-details/inception/{workflow-planning,workspace-detection}.md`, `CLAUDE.md`, `AGENTS.md`, `README.md` | Pure wiring of commits 1-2; after them so every file it names exists | `cmp CLAUDE.md AGENTS.md` identical; hook self-test ALL OK |
| 4 | `docs(aidlc): record harness version 1.2.0 in the changelog` | Changelog entry | `CHANGELOG.md` | One file, one purpose | entry present |

**Order**: 1 and 2 are independent; 3 after both; 4 last.
**Verification at the tip**: tree equals `040abae9...`, `python scripts/aidlc_hook_selftest.py` ends ALL OK, entry points identical. Intermediate commits: file presence only.
**Script**: `C:\Users\aditya.patel\aidlc-commit-qa-vapt.sh` (new commits on top of main, no history rewriting, no push, no trailer).
