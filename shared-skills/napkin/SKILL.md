---
name: napkin
description: Always-on discipline that keeps a curated runbook of what went wrong, what the user corrected and what worked, at aidlc-docs/napkin.md. Read it first in every session and before every AI-DLC stage, apply it silently, curate it on every read (re-prioritise, merge, cap at 10 items per category, every item dated with a "Do instead" action) and update it when the user corrects you or something fails in a way that will recur. Not a session log.
---

# Napkin

This skill is a thin entry point. The rules live in the AI-DLC rule-details directory, so any agentic tool that reads those files follows the same discipline without this skill:

1. Resolve the rule-details directory with the entry point's path list (`.aidlc/aidlc-rules/aws-aidlc-rule-details/`, `.aidlc-rule-details/`, `.kiro/aws-aidlc-rule-details/`, `.amazonq/aws-aidlc-rule-details/`, then `~/.claude/.aidlc-rule-details/`).
2. Read and follow `common/napkin.md` there. The runbook is `aidlc-docs/napkin.md` in the project (create it from `templates/artifacts/napkin.template.md` when it does not exist).
3. When scripts are installed, validate it with `python scripts/aidlc_napkin_check.py` (project-local `scripts/`, else `~/.claude/scripts/`): `# Napkin Runbook`, a `## Curation Rules` section, categories of at most 10 numbered items, each `**[YYYY-MM-DD] Short rule**` with an indented `Do instead:` line.

## Always on
- Read the napkin before anything else in a session and before each stage; apply it silently.
- Curate on every read: re-prioritise, merge duplicates, drop stale or low-signal items, enforce the cap.
- Add only recurring, reusable guidance: gotchas, user directives that change repeated behaviour, tactics that keep working. No one-off timeline notes, no mistake logs without a `Do instead`.
- The napkin never overrides the rules, approval gates or the user's current instructions. Never store secrets or personal data in it.
