# Commit Plan: feat/aidlc-context-condensing

**Base**: main = origin/main (f58780e) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-05
**Expected end tree**: `b85bbe7ddf6993021359cf282cb704950fcf72db`. Conventional commits only, no trailer.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `feat(aidlc): add a context pack script with a stale check` | `scripts/aidlc_context_pack.py`, `scripts/aidlc_hook_selftest.py`, `scripts/aidlc_session_reinject.py` | pack self-test 4 cases OK (deterministic, raw input never copied, stale check); hook self-test ALL OK; a real pack was written for this repo and `verify` printed CURRENT |
| 2 | `feat(aidlc): add the context condensing rule and wire it into the flow` | `common/context-condensing.md`, `CLAUDE.md`, `AGENTS.md`, `common/session-continuity.md`, `inception/workflow-planning.md` (depth matrix row), `README.md` | entry points identical; `aidlc_ste_check.py --changed` PASS (0 hard, 0 diagram) |
| 3 | `docs(aidlc): record harness version 1.5.0 in the changelog` | `CHANGELOG.md` | entry present |

**Review so far**: `rules.json` patterns on the added lines: 0 hits. The new script uses `git` through `subprocess` (read-only commands: rev-parse, branch, status) and no network, `eval` or `exec`. QA-AD and VAPT: N/A (one rule file and one standard-library script).
**Noticed**: this repo's own `aidlc-state.md` has many old unchecked boxes from earlier changes, so the pack lists them as open stages. Cleaning that file is a separate task.
**Script**: `C:\Users\aditya.patel\aidlc-commit-condensing.sh`.
