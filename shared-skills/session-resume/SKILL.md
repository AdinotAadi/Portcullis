---
name: session-resume
description: Writes the generated "Current state" section of aidlc-docs/collaboration/HANDOVER.md, so a fresh session can resume work a stalled one left behind. Locates the project root, the stalled transcript and the docs, reads them inline with narrow reads, deduplicates against the docs, verifies every claim against the real repository rather than the transcript, marks each one verified, unverifiable or wrong, and writes at most sixty lines. Use when a session's context has gone stale, when handing work to a new session, or when someone asks where we left off or wants a handover note. Not a changelog, not a design document and not a replacement for the project docs; anything the docs already cover becomes a link rather than prose.
disable-model-invocation: true
allowed-tools: Read, Grep, Glob, Edit, Write, Bash(git status:*), Bash(git log:*), Bash(git rev-parse:*), Bash(ls:*)
---

# Session resume: write the section that lets a fresh session carry on

A session's context has gone stale: it was compacted, closed, or ran too long to trust. The work is real and partly done, but the only record is a transcript nobody wants to re-read. This skill turns it into one generated section, `## Current state (generated)`, inside `aidlc-docs/collaboration/HANDOVER.md`: the smallest text that lets the next session pick the work up where it stopped.

There is one handover file, not two. `HANDOVER.md` belongs to the harness (`common/collaboration-traceability.md`); this skill only owns the block between its two marker lines and never touches the rest of the file.

## Non-negotiables

- **Docs win; state files are authoritative.** `aidlc-docs/aidlc-state.md` decides phase, stage and approvals. If the transcript or an older HANDOVER disagrees with it, with `git status`, or with the plans, report the discrepancy; never silently pick one.
- **Verify against the repository, not the transcript.** The transcript records what was believed. A claim reaches the file only as ✅ verified (say how), ⚠️ unverifiable (say what would settle it) or ❌ wrong (give the correction).
- **Narrow reads, inline.** No sub-agents. Read the transcript in bounded slices (search for the last objective, the last decisions, the final tool results), never the whole file when it is large, and say what you skipped.
- **Never invent a path.** Choose the most likely candidate and say you chose it. A missing transcript is the one case to ask about.
- **Never commit.** The file lands in the working tree; committing is the human's.
- **Write scope.** Only `aidlc-docs/collaboration/HANDOVER.md`, and inside it only the generated block. Never create a second state file.

## When to use this

- A session was compacted, closed or abandoned mid-task and you want to continue.
- Handing a task to a colleague or a cold session.
- "Where are we on X?" or "write a handover".
- Not for long-term decision records (docs or an ADR), not for a changelog, not when the previous session is still live in context.

## Run parameters

| Parameter | Default | Notes |
|---|---|---|
| transcript | most recent `.jsonl` in this project's `~/.claude/projects/` folder, excluding the current session | A path given by the human wins |
| docs | `CLAUDE.md`, `AGENTS.md`, `README*`, `.md` under `aidlc-docs/`, `docs/`, `doc/`, `adr/` | Exclude `node_modules`, vendor, build output |
| output | `aidlc-docs/collaboration/HANDOVER.md`, section `## Current state (generated)` | Revised in place; created with the standard header if the file is missing |
| budgets | 60 lines for the section; 100 words for your chat report | Ceilings, not targets |

## What you do

1. **Locate.** Project root (`git rev-parse --show-toplevel`, else the working directory); the transcript; the docs; the output path. Use any path the human gave. No transcript found: say so and ask whether to continue from the docs and repository alone; a docs-only run is valid and must be labelled so in the source line.
2. **Extract the session state** from the transcript only: objective, completed, in progress, next action, decisions with reasons, files and artifacts with exact paths, open questions and unanswered asks, claims the work depends on. Mark anything ambiguous "unclear".
3. **Map the docs:** each doc file with its headings, plus every statement about current status, versions or next steps (those go stale). Read `aidlc-state.md` and the active plan first.
4. **Deduplicate.** Covered by the docs: a link (file + heading). Missing from them: "Decisions not yet in docs". Conflicting: "Contradictions with docs and state".
5. **Verify** every file, artifact and dependency claim: `git status`, `git log`, targeted reads, and commands only if quick (read-only, under about a minute, no installs, no network, no build). Slower: ⚠️ with the command named.
6. **Write** the section from `templates/current-state.template.md`, between the markers `<!-- session-resume:begin -->` and `<!-- session-resume:end -->`. Existing block: drop what is no longer true, do not append.
7. **Re-read it once.** Every statement is verified, ⚠️, or a doc link. One correction pass, then surface what is unsettled.
8. **Report, at most 100 words:** where the section is, the next action, assumptions made while locating inputs, every ❌ and every contradiction with the docs.

## What you never do

- Dump the transcript into the file, or record a transcript claim as fact.
- Copy what the docs already say.
- Rewrite the human-written parts of HANDOVER.md.
- Ask the human for a path you could choose and declare.

## Known limits

- One transcript: a task spread over several stalled sessions is not stitched together.
- Verification is as good as the repository: work never written to disk reads ⚠️.
- Without delegated readers, a very large transcript is sampled, not read in full; the source line says "sampled".
