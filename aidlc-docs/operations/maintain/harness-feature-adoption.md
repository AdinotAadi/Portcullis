# Maintain and Retro: harness-feature-adoption

## Known-debt review
Proposed, not accepted (KD-1): DEBT-001 (RV-1, diagnostic insecure TLS probe in the kit) and DEBT-002 (RV-2, escaped innerHTML in generated viewers), both `pending-acceptance` in `aidlc-docs/known-debt.md`. Decision needed from you: accept, or fix.

## Advisory sweep
- RV-1: open, proposed as DEBT-001
- RV-2: open, proposed as DEBT-002
- Found during verification, open: `aidlc_trace_check.py` reads `requirements.md` or `spec.md` but not `requirements-spec.md` (the new template name), so it needs `--requirements FILE`. Destination: a small follow-up change to the script or the template name.

## As-built refresh
N/A: no application code. As-built docs apply to projects built with the harness; no decisions or glossary terms were promoted (no repo-level register exists yet for this repo).

## Test-suite maintenance
N/A: the repo has no application test suite; the script self-tests are the suite and passed.

## Changelog and version
Not written. `CHANGELOG.md` and a recorded version need a `.gitignore` allow line and a new commit, which would change the reviewed tree and make the verdict stale. Proposed as a separate follow-up change; say if you want it.

## Retrospective
- Went as planned: the 22 features landed in 9 logical commits; self-tests and sensors pass.
- Cost time: CRLF versus LF in rule files broke my first edit script; a shell heredoc failed on quoting twice; the guard blocked the keyless commits, so you ran the commit script.
- Missing or wrong rule: `.gitignore` is deny-by-default, which the requirements had not accounted for (skills went to `shared-skills/`, `tools/` needed an allow line); files under `aidlc-docs/` are git-ignored, so the records stay local.
- Paperwork without value: the confirm-checks record is N/A for a Low-only review; keep it for Critical and High.
- Review limits: the three forks' rule files were sampled, not fully read; the review is not independent.

## Actions
| Action | Destination |
|---|---|
| Decide on DEBT-001 and DEBT-002 | known-debt ledger |
| Make the trace check find `requirements-spec.md` | follow-up change to `scripts/aidlc_trace_check.py` |
| Add an EOL policy for Markdown; mixed CRLF and LF warns on every commit | follow-up change to `.gitattributes` |
| Read the three fork-built rule groups line by line | you, then rule fixes as needed |
| Install into `~/.claude` | Install and Sync record, your copy commands |
| CHANGELOG and version | follow-up change |

## Approval
Approved by human: yes, 2026-11-25 ("2. Approved.").
