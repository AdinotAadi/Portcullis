# Install

## Claude Code
Copy this folder to `~/.claude/skills/asd-ste100/`. The linter then runs from the installed copy when no project copy exists. Use the skill when you ask for a rewrite in Simplified Technical English.

## Other tools
The skill is optional for them. The rules are in `common/simplified-technical-english.md` in the AI-DLC rule-details folder. Read that file. Then run the check:

```
python scripts/aidlc_ste_check.py --changed
python scripts/aidlc_ste_check.py path/to/document.md
```

The check needs only Python 3. It looks for the linter in `shared-skills/asd-ste100/scripts/ste-lint.py` in the project, then in `~/.claude/skills/asd-ste100/scripts/`.
