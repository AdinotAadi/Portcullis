# Macro catalog

Standard macro families for the Guideline layer. Use these names where they fit so breakdowns of different prompts line up. A prompt rarely has all of them; a long agentic prompt typically has 8–14.

## Contents
1. Scope lens
2. State protocol
3. Discovery
4. Partitioning and allocation
5. Checklist / taxonomy
6. Procedure
7. Scenario set
8. Verification
9. Independence
10. Stopping gate
11. Output contract
12. Execution behaviour
13. Tool-use rules
14. Safety and boundaries
15. Kinds (Filter, Checklist, Procedure, Rule, Contract, Gate)

---

## 1. Scope lens
**Fixes:** what counts as in-scope work and what is explicitly out.
**Recognise by:** "This is NOT…", "Do not focus on…", "only report…", exclusion lists.
**Size:** count of in-scope classes and excluded classes.
**Usual kind:** Filter.

## 2. State protocol
**Fixes:** what the agent persists outside its context (progress files, logs, notes), when it writes, when it reads, and how it resumes.
**Recognise by:** file names (status.md, progress.txt, notes.json), "update after…", "read first", "resume from", "if interrupted".
**Size:** required sections/fields, number of update triggers, resume steps.
**Usual kind:** Gate (when completion depends on the file being accurate) or Rule.

## 3. Discovery
**Fixes:** what the agent must inspect or map before doing the main work.
**Recognise by:** "first inspect", "determine", "map", inventory lists of things to find.
**Size:** items to determine, artifacts to read.
**Usual kind:** Checklist.

## 4. Partitioning and allocation
**Fixes:** how work is split and who gets which part; how many agents; how effort scales.
**Recognise by:** "divide into", "assign", "spawn", "scale agents by", "every area must have an owner".
**Size:** allocation factors, partition rules.
**Usual kind:** Rule.

## 5. Checklist / taxonomy
**Fixes:** the categories of thing to look for or produce.
**Recognise by:** headed lists under "Look for", "Consider", "Check".
**Size:** categories × items (give both).
**Usual kind:** Checklist.

## 6. Procedure
**Fixes:** a specific method with ordered steps (trace a path, run a test, follow a chain).
**Recognise by:** arrows (A → B → C), numbered steps, "for every X, examine…".
**Size:** steps or hops × lenses.
**Usual kind:** Procedure.

## 7. Scenario set
**Fixes:** concrete situations to replay against the work (failure cases, user behaviours, edge inputs).
**Recognise by:** "What happens if…", lists of "user clicks twice", "network fails".
**Size:** scenario count.
**Usual kind:** Checklist.

## 8. Verification
**Fixes:** how outputs are challenged before being accepted; confidence labels; what gets rejected.
**Recognise by:** "validate", "challenge", "is it reachable", "only report as CONFIRMED when", rejection logs.
**Size:** challenge questions, confidence levels.
**Usual kind:** Gate.

## 9. Independence
**Fixes:** requirements that a later pass or reviewer is not anchored on earlier work.
**Recognise by:** "second pass", "fresh reasoning", "different agents", "do not repackage".
**Size:** focus areas for the independent pass.
**Usual kind:** Rule.

## 10. Stopping gate
**Fixes:** when the agent may declare itself done — and, as important, the false signals it must not treat as done.
**Recognise by:** "do not declare complete until", "only when ALL", checklists of completion criteria, "if any item is NO", INCOMPLETE fallbacks.
**Size:** criteria count, checklist items, named false-completion signals.
**Usual kind:** Gate. Note every place the gate is restated — long prompts often repeat it two or three times.

## 11. Output contract
**Fixes:** the exact shape of deliverables: templates, required fields, severity scales, report sections.
**Recognise by:** "For every finding provide", markdown templates, "use this format", rubric definitions.
**Size:** fields per item, levels in each scale, report sections.
**Usual kind:** Contract (a Gate if output is checked before release).

## 12. Execution behaviour
**Fixes:** general conduct: autonomy, persistence, what not to ask the user, effort vs speed, no premature hand-back.
**Recognise by:** "Do not ask me", "do not stop after", "do not provide a plan and stop", "use tools extensively".
**Size:** rule count.
**Usual kind:** Rule, sometimes Gate.

## 13. Tool-use rules
**Fixes:** which tools to use, when, and with what limits (search before answering, run tests, don't modify production).
**Recognise by:** named tools, "run", "create temporary", "do not modify".
**Size:** rule count.
**Usual kind:** Rule.

## 14. Safety and boundaries
**Fixes:** what the agent must never do regardless of task (destructive actions, data exposure, policy limits).
**Recognise by:** "never delete", "do not push", permission and approval language.
**Size:** rule count.
**Usual kind:** Gate.

---

## 15. Kinds

| Kind | Meaning | Visual cue in breakdown |
| --- | --- | --- |
| Filter | Narrows what counts | plain |
| Checklist | Items to look at or cover | plain |
| Procedure | Ordered method | plain |
| Rule | Standing constraint on behaviour | plain |
| Contract | Required output shape | plain |
| **Gate** | Blocks progress or completion until a condition holds | **bold** |

A macro can be a Gate even if the prompt does not call it one — the test is whether failing it is supposed to stop or loop the work.
