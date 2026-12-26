# Commit Plan: fix/aidlc-qa-ad-gate

**Base**: origin/main (9da3ca4, includes the merged QA-AD and VAPT MR) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-11-30 (audit.md)
**Expected end tree**: `a51b82a1ded21a27a293b987e72a3d89fd6d3bb4`. Conventional commits only, no trailers.
**Why**: a QA-AD Audit session finished with `AUDIT_INCOMPLETE` only because it never ran the scripted completion gate (see audit.md, 2026-11-30).

| # | Message | Purpose | Files | Verified |
|---|---|---|---|---|
| 1 | `feat(aidlc): add QA-AD gate script to scaffold shard returns and run the completion gate` | `gate.py scaffold` writes a schema-valid return (empty findings allowed); `gate.py run` validates returns and runs the coverage check; self-test runs in the hook self-test; an example return | `scripts/qa_ad/gate.py`, `scripts/aidlc_hook_selftest.py`, `.aidlc-rule-details/operations/qa-ad-audit/shard-return.example.json` | `gate.py --selftest` 7 cases OK; example passes `coverage_check.py --validate`; hook self-test ALL OK; end-to-end scoped run on this repo: scaffold then run PASS |
| 2 | `fix(aidlc): require the QA-AD completion gate and forbid reporting it as an incomplete audit` | Rule: running the gate is mandatory, "the gate was not run" is a violation not an outcome, scaffold step for every shard, report must quote the gate result | `.aidlc-rule-details/operations/qa-ad-audit.md`, `.aidlc-rule-details/operations/qa-ad-audit/completion-gate.md`, `shared-skills/qa-ad-audit/SKILL.md` | references resolve; `CLAUDE.md` equals `AGENTS.md` (unchanged) |
| 3 | `docs(aidlc): record harness version 1.2.1 in the changelog` | Changelog entry | `CHANGELOG.md` | entry present |

**Order**: 1 before 2 (the rule names the script), 3 last. **Script**: `C:\Users\aditya.patel\aidlc-commit-qa-gate.sh` (no push; branch has no upstream configured so a plain `git push` cannot target main).
