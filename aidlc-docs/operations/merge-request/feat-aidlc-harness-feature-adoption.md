# Merge Request Package: feat/aidlc-harness-feature-adoption

**Approved by human**: pending | **Ticket**: none (personal-project exception; title carries no key) | **Reviewed tree**: a249128bebb5005669747800119e390170ba0f8b

## MR title
```
feat(aidlc): adopt pipeline and test-method capabilities and complete the Operations stage
```

## MR comment
```markdown
## What changed
Adds selected capabilities from two reference pipelines to the harness (no orchestrator, no sub-agents) and replaces the Operations placeholder with eight stages: Commit Plan, Automated Code Review, MR Package, Release Readiness, Install and Sync, Post-Change Verification, Observe and Incident, Maintain and Retro. 11 commits, one logical change each.

## Why
Personal harness improvement requested by the owner: adopt the known-debt ledger, artifact templates, decisions and glossary, project profile, fast-track lane, gate policy, confirm checks, test-first, blast radius, traceability, as-built docs, three-suite model, failure triage, honest coverage, packet-only discipline, Python enforcement scripts, two skills, test templates and an optional UI graph kit; and make Operations a full stage family.

## Files touched
242 files, 72,588 insertions, 49 deletions (git diff --shortstat main...HEAD). Groups: .aidlc-rule-details (common 11, construction 10, operations 6, plus edits to inception and entry points), templates/artifacts (27), templates/testing (20), scripts (9), shared-skills (20), tools/ui-graph-kit (130, source only, 3 MB), CLAUDE.md, AGENTS.md, README.md, CHANGELOG.md, .gitignore, .gitattributes.

## Risk level
- Low to Medium: documentation and optional tooling, no application code. The entry-point wiring (CLAUDE.md, AGENTS.md) changes how the harness behaves once installed; the UI graph kit is large but isolated and not built.

## Tests run
- Unit tests: `python scripts/aidlc_hook_selftest.py` ALL OK (7 new scripts, 2 existing guards, property-style cases); `python scripts/aidlc_trace_check.py --selftest` 4 cases OK
- Integration tests: Not run (hooks not run in a live Claude session; UI graph kit not installed or built)
- Manual checks: `node --check` on the five edited kit files (syntax only); sensor on the review findings file PASS; entry points identical; placeholder wording grep clean; local-only evidence, no pipeline run

## Security considerations
- Secrets changed? No
- Auth/authz changed? No
- Input validation changed? No
- Sensitive data exposed? No
- Local Automated Code Review (rules.json R001-R025): Approve; two Low advisories (RV-1 insecure TLS probe, RV-2 single-quote escaping) were fixed. Scripts use no network, eval or exec; subprocess runs git only.

## Deployment notes
- DB migration: No
- Config change: No (the hook example in templates/ is merged by the user into their own settings)
- Rollback needed: No; revert the merge. User-level copy to ~/.claude is done by the user after merge (Install and Sync record).

## Reviewer notes
11 commits per the approved commit plan v2; the two review fixes were folded into the scripts and kit commits. Local review verdict Approve for tree a249128bebb5005669747800119e390170ba0f8b (equals the pushed tip tree). pipeline-run: NONE yet; the live CI pipeline still runs on the MR. Known gaps: the review is not independent (same author); three fork-built rule groups were sampled, not read line by line; kit comments still mention qalc processes; without --insecure the kit preflight now reports an unverifiable TLS chain as fail instead of warn. Note: the branch was pushed before this package was approved.
```
