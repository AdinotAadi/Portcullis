# Fix-loop rules added in harness 1.8.0

- id: M-20261208-01
- date: 2026-12-08
- stage: Operations (harness change)
- tags: fix-loop, round-limit, agents, audit-depth
- status: active

## Summary
A long audit and fix session did not close. Harness 1.8.0 adds construction/fix-loop.md (FL-1 to FL-17), common/parallel-agents.md, an agent brief template with a lint script, and aidlc_append.py. Open-ended surfaces stop after 2 rounds.

## Detail
User approved the plan with default answers: root-cause note inside fix-loop.md, template in templates/artifacts/, 3 rounds for BOUNDED and 2 for OPEN-ENDED, repo CLAUDE.md and AGENTS.md only (the global ~/.claude/CLAUDE.md was not changed). The STE check still shows 8 hard long-sentence findings in lines that extend older sentences. Nothing is committed yet.

## Evidence
Commits a3ffe6c, 01c171f and 7eb8972 on main. The hook self-test printed ALL OK. The STE check left 8 hard findings in older lines.

## Verification
verified against code: yes, 2026-12-10
