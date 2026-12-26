# Commit plan: feat/aidlc-commit-plan-stage (personal project, no ticket key)
Base: main; Branch: feat/aidlc-commit-plan-stage; Grouping: one commit per logical change (override: none)

| # | Commit message | Purpose (one line) | Files / hunks | Why grouped | Verified |
| --- | --- | --- | --- | --- | --- |
| 1 | feat(aidlc): add commit plan stage with one commit per logical change | Operations stage groups commits by logical change instead of by file | .aidlc-rule-details/operations/operations.md, .aidlc-rule-details/common/collaboration-templates.md, .aidlc-rule-details/common/release-governance.md, .aidlc-rule-details/common/process-overview.md, .aidlc-rule-details/construction/build-and-test.md, .aidlc-rule-details/construction/code-generation.md, .aidlc-rule-details/inception/workflow-planning.md, .aidlc-rule-details/inception/workspace-detection.md, CLAUDE.md, AGENTS.md | The new section, its template and every place that lists or calls the Operations stages describe ONE change; split, an intermediate commit would reference a step that does not exist (and CLAUDE.md must equal AGENTS.md) | invariants 28/28; entrypoints identical; self-tests OK |

Excluded from commits: aidlc-docs/ (not committed by default).
Coverage: every changed file is in exactly one commit: yes (10 of 10)
Intermediate commits build and pass tests: n/a (a single commit)
Approved by human: no (pending)
