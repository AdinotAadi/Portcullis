---
name: session-memory
description: Always-on file-based session memory for the AI-DLC. Reads the index at aidlc-docs/memory/index.md at session start, retrieves in three layers (index rows, then a note's summary, then the full note) and writes a short compressed note after a stage, a decision, a failure or before a session ends. Plain Markdown, no hooks or database, so any agentic tool can use it. Memory is not evidence: verify against the code before relying on a note.
---

# Session memory

This skill is a thin entry point. The protocol lives in the AI-DLC rule-details directory so any agentic tool follows it:

1. Resolve the rule-details directory with the entry point's path list (`.aidlc/aidlc-rules/aws-aidlc-rule-details/`, `.aidlc-rule-details/`, `.kiro/aws-aidlc-rule-details/`, `.amazonq/aws-aidlc-rule-details/`, then `~/.claude/.aidlc-rule-details/`).
2. Read and follow `common/session-memory.md` there (and `common/session-memory-adapters.md` if the optional claude-mem plugin is in use). Templates are `templates/artifacts/memory-note.template.md` and `memory-index.template.md`.

## Three-layer retrieval (cheapest first)
1. **Index**: `python scripts/aidlc_memory.py search <terms> [--tag t] [--stage s]` prints index rows only (id, date, stage, tags, status, title). Without scripts, read `aidlc-docs/memory/index.md`.
2. **Summary**: `python scripts/aidlc_memory.py get <id>` prints a note's metadata and its Summary only.
3. **Detail**: `python scripts/aidlc_memory.py get <id> --full`, or open `aidlc-docs/memory/notes/<id>-<slug>.md`, only for the ids that matter.

## Writing
`python scripts/aidlc_memory.py new --stage "<stage>" --tags a,b --title "<title>"` writes a scaffold note and updates the index. Fill every placeholder (Summary at most 5 lines, Detail, Evidence pointing at `audit.md`, plans and commits, Verification), then run `python scripts/aidlc_memory.py check`. Never store secrets, personal data or raw user input; that belongs in nothing, or in `audit.md` where the rules say so.

## Memory is not evidence
A note says what was believed when it was written. Verify it against the current code and files before acting on it; code wins. Superseded notes stay, marked `superseded by <id>`.
