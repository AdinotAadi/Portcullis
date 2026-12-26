# Install

Copy this folder to `~/.claude/skills/qa-ad-audit/` (user level) or `<project>/.claude/skills/qa-ad-audit/` (project level). Invoke with `/qa-ad-audit`.

The skill is only an entry point. It needs, from this harness:
- `.aidlc-rule-details/operations/qa-ad-audit.md` and the folder `.aidlc-rule-details/operations/qa-ad-audit/`
- `.aidlc-rule-details/common/confirm-checks.md`
- `scripts/qa_ad/` (`loc_count.py`, `coverage_check.py`, `finding.schema.json`), project-local or under `~/.claude/scripts/qa_ad/`; Python 3 with the standard library only
- `templates/artifacts/qa-ad-status.template.md`, `qa-ad-report.template.md` and `confirm-record.template.md`

No hooks are installed or required: the original skill's write-scope and command guards do not exist here, so the safety rules in `operations/qa-ad-audit/safety-rules.md` are conduct. There are no sub-agents; one session does all the work, so the confirm checks are not independent.

After copying, check by hand: run `python -I scripts/qa_ad/loc_count.py . --out <anywhere outside the project>/loc.json` once; it should end with `QA-AD-LOC: PASS`.
