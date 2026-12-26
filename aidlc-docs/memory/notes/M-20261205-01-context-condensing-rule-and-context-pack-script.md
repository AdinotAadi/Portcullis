# Context condensing rule and context pack script

- id: M-20261205-01
- date: 2026-12-05
- stage: Operations (harness change)
- tags: context, condensing
- status: active

## Summary
The harness has a context condensing rule (common/context-condensing.md) and a script that builds a context pack from files (scripts/aidlc_context_pack.py, with a verify command for a stale pack). audit.md and aidlc-state.md are never condensed. The rule has a checklist before a condensing and a recovery protocol after it.

## Detail
The user asked whether the harness has anything on context condensing. It had only a checkpoint line in session-continuity and the PreCompact reminder hook. The user asked for the rule file and the script. The pack is built without a model from the state file, the plans, the audit titles, the napkin and the memory index. It does not copy raw user input. The verify command compares the git head and the stage. Running the script on this repo showed that its own aidlc-state.md has many old unchecked boxes from earlier changes, so the pack lists them as open stages. Cleaning that state file is a separate task.

## Evidence
- audit.md entries 2026-12-05 (context condensing)
- rule: common/context-condensing.md; script: scripts/aidlc_context_pack.py; reminder in scripts/aidlc_session_reinject.py

## Verification
verified against code: yes, 2026-12-05
