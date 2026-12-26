# Install

Copy this folder to `~/.claude/skills/prompt-breakdown/` (user level) or `<project>/.claude/skills/prompt-breakdown/`. Invoke with `/prompt-breakdown <file> [stage 0-6]`.

Needs `python` (3.8+) on PATH for the scripts in `scripts/`; no other dependencies. Output goes to `aidlc-docs/prompt-breakdowns/<slug>/` in the current project, uncommitted. Scripts end with an `AIDLC-PB-...: PASS|FAIL` line (the prefix is only a label).
