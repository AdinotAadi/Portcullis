# Merge Request Package: feat/aidlc-qa-ad-vapt-stages

**Approved by human**: pending | **Ticket**: none (personal-project exception) | **Tree**: 040abae96de6fcb761d65d85dce5b09a8d8cd029 (4 commits b067c8f..0a0b709)

Link: https://repo.arconnet.com/adityap/modded-aws-aidlc/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Faidlc-qa-ad-vapt-stages

## MR title
```
feat(aidlc): add QA-AD audit and VAPT scan as pre-commit Operations stages
```

## MR comment
```markdown
## What changed
Adds two Operations stages that run before anything is committed or pushed: QA-AD Audit (inline functional bug audit, ported from the aidlc_pipeline skill without agents) and VAPT Scan (OWASP Secure Coding Practices v2.1 ruleset from the aidlc_pipeline main branch, design and code passes). Operations is now ten stages and the Commit Plan follows the two audits. 4 commits, one logical change each.

## Why
Owner request: bring `/qa-ad-audit` and `/vapt-scan` into the harness and run them before committing and pushing an MR. Both block the Commit Plan on Critical/High findings (BLOCKING band for VAPT) until fixed and re-run.

## Files touched
See `git diff --name-only main...HEAD`: 32 files, 1,682 insertions, 40 deletions. Groups: operations rules (vapt-scan.md, security-ruleset.md, qa-ad-audit.md and 7 reference files), scripts/qa_ad (2 unchanged stdlib scripts and a schema), templates/artifacts (3 new), shared-skills (qa-ad-audit, vapt-scan), and wiring in operations.md, build-and-test.md, CLAUDE.md, AGENTS.md, README.md, CHANGELOG.md and six common/inception rule files.

## Risk level
- Low: rules, templates, skills and two copied stdlib scripts; no application code. The wiring changes how the harness behaves once installed (new blocking stages before the Commit Plan).

## Tests run
- Unit tests: `python scripts/aidlc_hook_selftest.py` ALL OK; `loc_count.py` and `coverage_check.py` smoke-tested on this repo (PASS) and checked byte-identical to the source
- Integration tests: Not run (stages not run end to end on a real project)
- Manual checks: section sensor PASS on filled copies of the three new templates; `CLAUDE.md` and `AGENTS.md` identical; pattern scan with `operations/rules.json` (R001-R025) on the added lines: no hit; local-only evidence, no pipeline run

## Security considerations
- Secrets changed? No
- Auth/authz changed? No
- Input validation changed? No
- Sensitive data exposed? No
- The OWASP ruleset text was read before adoption and contains no executable content; the cloned source repo was read only, nothing from it was executed. The two Python scripts use the standard library only, no network or subprocess calls.

## Deployment notes
- DB migration: No
- Config change: No
- Rollback needed: No (revert the merge). The user-level copy to ~/.claude is done by the user after merge (Install and Sync)

## Reviewer notes
4 commits per the approved commit plan; tip tree equals the reviewed tree. Known gaps: the QA-AD and VAPT stages were not run on this change (N/A: rules and verbatim scripts, no application code); no formal findings file or user-approved review verdict exists for this tree (a pattern scan found nothing); the QA-AD confirm lenses run in one session, so independence is weaker than the original's three blind judges; the VAPT ruleset is the aidlc_pipeline copy, to be confirmed as the intended standard. pipeline-run: NONE yet. The branch was pushed before this package was approved.
```
