# Choosing review frameworks (Stage 3)

No single published framework covers an agentic, multi-agent, multi-session prompt. Shortlist several, use two or three as primary lenses, and say why each was chosen or dropped.

## How to shortlist

1. **Search first.** Run 3–5 searches, for example: "<model vendor> prompting best practices", "<vendor> multi-agent system lessons", "<vendor> long-running agent harness", "multi-agent LLM failure taxonomy", "<domain> AI tool comparison false positives". Open the pages you will cite.
2. **Prefer, in order:** the model vendor's own guidance for the model the prompt targets; an empirical failure taxonomy; engineering write-ups of systems with the same shape (orchestrator–worker, long-running, evaluator); an installed review skill if one exists, for its verdict scale.
3. **Drop** generic single-turn templates (role–task–format checklists) for agentic prompts: they say nothing about handoffs, state or stopping.
4. **Write the shortlist table:** `Candidate | What it judges | Fit for this prompt | Used for`.

## Frameworks that worked for an agentic QA prompt (October 2026)

| Candidate | Use it for |
| --- | --- |
| MAST, multi-agent system failure taxonomy (Cemri et al., arXiv 2503.13657) | Failure modes in three groups: specification, inter-agent misalignment, task verification. Primary lens for any multi-agent prompt |
| Anthropic, "How we built our multi-agent research system" | Delegation quality (objective, output format, tools, boundaries), effort scaling, token cost (~15× chat), parallelism fit |
| Anthropic, "Effective harnesses for long-running agents" | Progress files, read-first start-up, premature "done", JSON vs markdown state |
| Anthropic, "Harness design for long-running application development" | Generator vs evaluator separation, QA calibration, sprint contracts, cost of harnesses |
| Anthropic, "Effective context engineering for AI agents" | Context rot, just-in-time loading, subagent summaries, canonical examples over laundry lists |
| Claude prompting best practices (platform docs) | Clarity, context and reasons, positive framing, over-emphasis on newer models |
| Claude skill authoring best practices (platform docs) | Concise SKILL.md, progressive disclosure, degrees of freedom, evaluations first |
| An installed skill-review skill (e.g. a skills-qa skill) | Borrow its verdict bands (Ready / Some Concern / Material Concerns) even if its domain differs |

Re-search each time: guidance moves, and newer posts may supersede these.
