# Commit Plan: fix/aidlc-ste-selftest-layout

**Base**: main = origin/main (951b4bd) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-12-05
Conventional commit only, no trailer.

| # | Message | Files | Verified |
|---|---|---|---|
| 1 | `fix(aidlc): find the STE linter in the installed layout during the self-test` | `scripts/aidlc_ste_check.py` | wrapper self-test 12 cases OK in the repo layout and in the installed layout (`~/.claude`); hook self-test ALL OK in both |

**Why**: after `aidlc-install-to-claude.sh --apply` the hook self-test from the installed copy failed (1 failure). The self-test looked for the linter at `<root>/shared-skills/asd-ste100/...`. In `~/.claude` the skill is at `skills/asd-ste100/...`. The wrapper itself finds both places, so only the self-test was wrong. The fix uses `find_linter(root)` first.
**Installed copy**: the fixed file was copied into `~/.claude/scripts/` by hand and is identical to the repo version, so the installed hook self-test passes now (ALL OK).
**Script**: `C:\Users\aditya.patel\aidlc-commit-ste-selftest.sh`.
