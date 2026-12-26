---
name: implement-fast
description: One-run implementation of a small, well-scoped change. The assistant scans first and asks every question once. Then it makes only the locked change, runs every gate and asks for one bundled approval. Use when the user types /implement-fast with a task. It weakens no gate, never commits and never pushes. Large, contract, dependency or security changes go to the full AI-DLC flow.
disable-model-invocation: true
---

# Implement Fast

This skill is a thin entry point. The flow is part of the AI-DLC Construction phase, defined in the rule-details directory so any agentic tool follows it:

1. Resolve the rule-details directory with the entry point's path list (`.aidlc/aidlc-rules/aws-aidlc-rule-details/`, `.aidlc-rule-details/`, `.kiro/aws-aidlc-rule-details/`, `.amazonq/aws-aidlc-rule-details/`, then `~/.claude/.aidlc-rule-details/`).
2. Read and follow `construction/implement-fast.md`, `construction/scope-lock.md`, `construction/fix-loop.md` and `common/fast-track-lane.md` there.
3. Use the scope check: `python scripts/aidlc_scope_check.py <scope-lock-file>`.

The task is the text after `/implement-fast`. If the task is large, touches a contract, adds a dependency or changes a security area, say so and offer the full flow. Do not start.
