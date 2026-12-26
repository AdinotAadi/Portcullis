# Commit Plan: fix/aidlc-pilot-findings

**Base**: main = origin/main (ae79348) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-05
**Expected end tree**: `993fe92cf5033f4bf0bac42d63edc409e2864c40`. Conventional commits only, no trailer.
**Source**: the pilot (fresh agent, project wordstat, simulated approvals, Minimal depth), see audit.md 2026-12-05.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `feat(aidlc): add a disable option to the STE check script` | `scripts/aidlc_ste_check.py` | wrapper self-test 13 cases OK (new case: `--disable semicolon` passes a file that fails without it); hook self-test ALL OK |
| 2 | `fix(aidlc): fix the rule conflicts and gaps that the pilot found` | `CLAUDE.md`, `AGENTS.md`, `scripts/qa_ad/finding.schema.json` (one description text), `common/{fast-track-lane,gate-policy,session-memory,simplified-technical-english}.md`, `construction/build-and-test.md`, `inception/{workflow-planning,workspace-detection}.md`, `operations/{operations,qa-ad-audit,security-ruleset,vapt-scan}.md` | `aidlc_ste_check.py --changed` PASS (0 hard, 0 diagram); entry points identical; schema is valid JSON |
| 3 | `docs(aidlc): record harness version 1.5.1 in the changelog` | `CHANGELOG.md` | entry present |

**Pilot items covered**: 1 audit order, 2 SIMULATED approvals, 3 BLOCKING debt, 4 summary sentences, 5 QA-AD repro and superseded returns, 6 repositories with no commit, 7 fast-track eligibility, 8 file location and project profile, 9 out-of-scope controls, 10 diagrams (one for each phase) and the `--disable` option, 11 small points (memory line, performance file, MR wording).
**Not changed on purpose**: the old process-overview diagram (existing document), prompt-first approval logging (a rule for real runs), the emoji in the welcome message.
**Review so far**: `rules.json` pattern scan on the added lines: 0 hits. QA-AD and VAPT: N/A (rule text and one small option in a standard-library script).
**Script**: `C:\Users\aditya.patel\aidlc-commit-pilot-fixes.sh`.
