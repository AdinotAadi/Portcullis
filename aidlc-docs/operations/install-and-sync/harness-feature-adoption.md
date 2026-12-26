# Install and Sync: harness-feature-adoption

## Scope
Put the adopted capabilities from branch feat/aidlc-harness-feature-adoption (tip 6c4f75e, tree 3a132459f245c610d0bf8c12ba585cbecfee728e) into the user-level install at `~/.claude`. Not performed by the assistant: `~/.claude` is the user's global configuration and changes behaviour of every project, so the user runs the copy. Project-local use of this repo needs no copy.

## Copy plan
| Source | Target | Action | Reason | Backup |
|---|---|---|---|---|
| `CLAUDE.md` | `~/.claude/CLAUDE.md` | replace | new entry point (hash 3ae874f2dfbe; installed 9e3623bead91) | `~/.claude/CLAUDE.md.bak-20261125` |
| `.aidlc-rule-details/` (9 changed files, 20 new files) | `~/.claude/.aidlc-rule-details/` | replace 9, add 20 | rules for the 8 operations stages and adopted capabilities | `~/.claude/.aidlc-rule-details.bak-20261125/` |
| `templates/artifacts/`, `templates/testing/` | `~/.claude/templates/` | add | referenced by the rules | none needed (new) |
| `scripts/aidlc_*.py` (9 files) | `~/.claude/scripts/` | add, optional | enforcement scripts; the two existing guard scripts are identical to the installed ones | none needed (new) |
| `shared-skills/session-resume`, `shared-skills/prompt-breakdown` | `~/.claude/skills/` | add, optional | on-demand skills | none needed (new) |
| `templates/claude-settings-hooks.example.json` | the user's own settings | user merges by hand | hook registration; never edited by the assistant | user's own settings backup |

## Version pins
No harness version is recorded yet (no project profile exists for this repo). Pin used here: git tip 6c4f75e8a14c358c80cb6990f6291c7672b7132f. Entry point hash 3ae874f2dfbe (CLAUDE.md equals AGENTS.md).

## Drift table
| File group | Source | Installed | Verdict |
|---|---|---|---|
| CLAUDE.md | 3ae874f2dfbe | 9e3623bead91 | intended (old Operations wording installed) |
| Rule files changed by this change (9) | new | old | intended |
| Rule files added by this change (20) | present | missing | intended |
| Other rule files, ignoring line endings | same | same | none |
| aidlc-governance-guard.py, aidlc-session-reminder.py | same | same | none |
| aidlc_*.py scripts | present | none | intended |

Line endings differ between the repo and the installed copy for several untouched files; content is equal when line endings are ignored. Not treated as drift.

## Hook self-test
`python scripts/aidlc_hook_selftest.py` at tip 6c4f75e: exit 0, last line `ALL OK` (run 2026-11-25). Re-run after the copy, from `~/.claude`.

## Rollback
Delete the added files; restore `CLAUDE.md.bak-20261125` over `CLAUDE.md`; remove `.aidlc-rule-details` and rename `.aidlc-rule-details.bak-20261125` back. Read these steps through before copying.

## Approval
Approved by human: yes, 2026-11-25 ("2. Approved."). The copy into ~/.claude is done by the user with aidlc-install-to-claude.sh.
