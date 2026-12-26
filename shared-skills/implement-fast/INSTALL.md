# Install: implement-fast

Claude Code: copy this folder to `~/.claude/skills/implement-fast/` (user level) or `<project>/.claude/skills/implement-fast/`, then invoke `/implement-fast <task>`. The rule files `construction/implement-fast.md`, `construction/scope-lock.md` and `construction/fix-loop.md` and the script `scripts/aidlc_scope_check.py` must also be installed. No hooks are required.

Other tools: nothing to install. The flow is in the rule-details directory and is loaded through the entry point (`AGENTS.md` or `CLAUDE.md`).
