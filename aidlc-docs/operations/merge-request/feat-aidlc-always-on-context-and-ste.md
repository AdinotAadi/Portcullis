# Merge Request Package: napkin, session memory, ladder, STE, every-run evidence, Sonar fixes

**Approved by human**: not used (the user pushed main directly on 2026-12-04, without an MR) | **Ticket**: none (personal-project exception) | **Tip**: 0e4b7e3, tree d43346580aa88e3d2e707ca1cf1a676f77cd4300 | **Source**: fix/aidlc-sonar-findings (same tip as local main) | **Target**: main

Link (source and target set):
https://repo.arconnet.com/adityap/modded-aws-aidlc/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix%2Faidlc-sonar-findings&merge_request%5Btarget_branch%5D=main

Push first: `git push --set-upstream origin fix/aidlc-sonar-findings`. Do not push local `main` directly: it is the same commits and would skip the MR.

## MR title
```
feat(aidlc): add napkin, session memory, minimal-code ladder and STE documentation style, used on every run
```

## MR comment
```markdown
## What changed
Adds five tool-neutral practices to the harness and makes the first three plus the documentation style evidenced on every run (harness 1.3.0 to 1.4.0):
- **Napkin** (`common/napkin.md`): always-on curated runbook at `aidlc-docs/napkin.md`; `scripts/aidlc_napkin_check.py`
- **Session memory** (`common/session-memory.md`, adapter notes for claude-mem): indexed notes under `aidlc-docs/memory/` with three-layer retrieval; `scripts/aidlc_memory.py`
- **Minimal-code ladder** (`construction/minimal-code-ladder.md`, from ponytail): used in the Code Generation plan and steps; reviewer rule RD-9 (advisory)
- **Simplified Technical English** (`common/simplified-technical-english.md`): all generated documentation and diagrams; vendored skill `shared-skills/asd-ste100/` (danyuchn/asd-ste100-skill, MIT) and `scripts/aidlc_ste_check.py`; RD-10 (advisory), AT-7
- **Evidence on every run**: `## Always-On Context` in `aidlc-state.md`, `scripts/aidlc_context_check.py start|close`, gate policy GP-7, Build and Test Step 8.3
- SonarQube findings fixed in `aidlc_trace_check.py` and `aidlc_session_reinject.py`
14 commits, one logical change each.

## Why
Owner request: make napkin, claude-mem-style memory and ponytail integral and usable by any agentic tool, require their use on every run, write all documentation in ASD-STE100 style with unambiguous diagrams, and clear the SonarQube findings.

## Files touched
48 files, 5,966 insertions, 31 deletions (`git diff --shortstat origin/main...HEAD`). Most lines are the unchanged vendored linter `shared-skills/asd-ste100/scripts/ste-lint.py` (about 3,700 lines). Groups: `.aidlc-rule-details` (common 11, construction 3, operations 3, inception 2), `scripts` (7), `templates/artifacts` (4), `shared-skills` (napkin, ponytail, session-memory, asd-ste100), `CLAUDE.md`, `AGENTS.md`, `README.md`, `CHANGELOG.md`.

## Risk level
- Low to Medium: rules, templates, skills and standard-library scripts; no application code. The entry-point wiring adds blocking checks (GP-7) before stage completions, the Build and Test approval and the Commit Plan once installed.

## Tests run
- Unit tests: `python scripts/aidlc_hook_selftest.py` ALL OK; self-tests: napkin check 7, memory 8, context check 9, STE wrapper 12, trace check 4, session reinject 1; vendored linter self-test OK
- Integration tests: the checks pass on this repo's own run (context `close` PASS, memory check PASS, napkin check PASS, STE check 0 hard and 0 diagram). Not run on a real project yet
- Manual checks: `CLAUDE.md` and `AGENTS.md` identical; pattern scan with `operations/rules.json` (R001-R025) on the added lines: 1 hit, a deliberate fake secret in the memory script's self-test (test fixture); local-only evidence, no pipeline run

## Security considerations
- Secrets changed? No
- Auth/authz changed? No
- Input validation changed? No
- Sensitive data exposed? No
- The vendored linter was read before adoption: standard library only, no network, subprocess, `eval` or `exec`; its hash equals the source commit c5026c9. The new scripts use no network. `aidlc_ste_check.py` and `aidlc_context_check.py` run sibling Python scripts with the same interpreter (`-I`); `AIDLC_STE_LINTER` can point the STE wrapper to another linter (own environment only). The claude-mem adapter notes describe an optional third-party plugin and its privacy defaults (analytics on by default, optional account step); nothing installs it.

## Deployment notes
- DB migration: No
- Config change: No (hook registration stays manual)
- Rollback needed: No (revert the merge). The user-level copy to `~/.claude` is done by the user after merge with `aidlc-install-to-claude.sh` (dry run first)

## Reviewer notes
14 commits per the approved commit plans; the tip tree equals the reviewed trees. Known gaps: no formal review findings file and no user-approved review verdict exist for this branch (pattern scans only); QA-AD and VAPT were not run (N/A: rule files, one vendored MIT script, standard-library scripts); the STE check does not use the official ASD dictionary, so documents are "STE-style", not certified; existing documents hold many hard findings and are not rewritten (the check counts only new findings in files that exist in HEAD); the SonarQube list is incomplete (the VS Code tool returns nothing for files that are not open); third-party files (`ste-lint.py`, `qa_ad` copies) are not changed. pipeline-run: NONE yet. The branch is not pushed yet, so this package comes before the push.
```
