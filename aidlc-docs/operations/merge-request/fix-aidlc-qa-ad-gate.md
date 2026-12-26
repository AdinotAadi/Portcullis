# Merge Request Package: fix/aidlc-qa-ad-gate

**Approved by human**: yes, 2026-11-30 ("Approved, and merged onto main.") | **Ticket**: none (personal-project exception) | **Tree**: a51b82a1ded21a27a293b987e72a3d89fd6d3bb4 (3 commits 9b783dc..175f73f) | **Target**: main

Link (source and target set):
https://repo.arconnet.com/adityap/modded-aws-aidlc/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix%2Faidlc-qa-ad-gate&merge_request%5Btarget_branch%5D=main

## MR title
```
fix(aidlc): make the QA-AD completion gate mandatory and add a gate script
```

## MR comment
```markdown
## What changed
A QA-AD Audit session finished with `AUDIT_INCOMPLETE` only because it never ran the scripted completion gate. This makes the gate mandatory and cheap to run: the rule now says running it is required and that "the gate was not run" is a violation, not an outcome; `scripts/qa_ad/gate.py` adds `scaffold` (writes a schema-valid shard return, empty findings allowed) and `run` (validates the returns and runs the coverage check in one command, ending `QA-AD-GATE: SCRIPTED CHECKS PASS|FAIL`); an example shard return is added; the new self-test is part of the hook self-test. Version 1.2.1. 3 commits, one logical change each.

## Why
The stage rule already required a script-computed gate, but filling the required JSON returns by hand, including for shards with no findings, was the step sessions skipped. The fix removes the excuse and states the consequence.

## Files touched
7 files, 219 insertions, 4 deletions (`git diff --shortstat origin/main...HEAD`): `.aidlc-rule-details/operations/qa-ad-audit.md`, `.aidlc-rule-details/operations/qa-ad-audit/completion-gate.md`, `.aidlc-rule-details/operations/qa-ad-audit/shard-return.example.json`, `scripts/qa_ad/gate.py`, `scripts/aidlc_hook_selftest.py`, `shared-skills/qa-ad-audit/SKILL.md`, `CHANGELOG.md`.

## Risk level
- Low: one new standard-library script, rule wording and an example file; no application code. QA-AD sessions will now refuse to report an unrun gate as an outcome.

## Tests run
- Unit tests: `python -I scripts/qa_ad/gate.py --selftest` 7 cases OK; `python scripts/aidlc_hook_selftest.py` ALL OK (includes the gate self-test)
- Integration tests: end-to-end on this repo: `loc_count.py` on a scoped list, `gate.py scaffold`, `gate.py run` gave `QA-AD-GATE: SCRIPTED CHECKS PASS`; the example return passes `coverage_check.py --validate`. Not run on a real project audit yet
- Manual checks: `CLAUDE.md` and `AGENTS.md` identical; pattern scan with `operations/rules.json` (R001-R025) on the added lines: no hit; local-only evidence, no pipeline run

## Security considerations
- Secrets changed? No
- Auth/authz changed? No
- Input validation changed? No
- Sensitive data exposed? No
- `gate.py` uses the standard library only, no network; `subprocess` runs only the sibling `coverage_check.py` with the same Python (`-I`). It writes only inside the run directory it is given and never overwrites an existing return.

## Deployment notes
- DB migration: No
- Config change: No
- Rollback needed: No (revert the merge). The user-level copy to ~/.claude is done by the user after merge with `aidlc-install-to-claude.sh` (dry run first)

## Reviewer notes
3 commits per the approved commit plan; tip tree equals the reviewed tree. Known gaps: no formal review findings file or user-approved review verdict exists for this tree (a pattern scan found nothing); the QA-AD and VAPT stages were not run on this change (N/A: rule wording plus one small script); `scaffold` lists every production file under the prefix as reviewed, so the rule tells the session to remove files it did not read in full, which is still on the honour of the session; independence is weaker than the original's blind judges. pipeline-run: NONE yet. This time the branch has not been pushed before this package.
```
