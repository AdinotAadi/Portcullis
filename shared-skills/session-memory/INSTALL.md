# Install: session-memory

Claude Code: copy this folder to `~/.claude/skills/session-memory/` (user level) or `<project>/.claude/skills/session-memory/`. No hooks are required.

Other tools: nothing to install. The protocol is `common/session-memory.md` in the AI-DLC rule-details directory, loaded through the entry point (`AGENTS.md` or `CLAUDE.md`). Memory is plain Markdown under `aidlc-docs/memory/`.

Optional helper (Python 3, standard library): `python scripts/aidlc_memory.py new|rebuild|search|get|check` from the project root (project-local `scripts/`, else `~/.claude/scripts/`). Without it, edit `index.md` and the notes by hand following the templates.
