# Functional Design Plan: linq-query-rules

Unit: `linq-query-rules` (single unit). Deliverable: a Markdown rule catalogue, not executable code. "Business logic" here means how the ruleset is detected, loaded, applied at each stage, checked and waived; "domain entities" are the ruleset's own building blocks (rule, topic, waiver, finding, compliance summary).

## Plan Steps
- [x] Step 1: Analyze unit context (requirements D1 to D10, FR-1 to FR-16, NFR-1 to NFR-6, execution plan)
- [x] Step 2: Create this plan
- [x] Step 3: Generate context-appropriate questions (below)
- [x] Step 4: Collect and analyze answers (Q1=C wider non-waivable set, Q2=C mixed bounds, Q3=A generic examples only; no ambiguities)
- [x] Step 5: Create `aidlc-docs/construction/linq-query-rules/functional-design/business-logic-model.md` (detect, load, apply, check, waive, report flow)
- [x] Step 6: Create `.../business-rules.md` (the rule catalogue design: IDs, titles, MUST statements, waivable flag, verification, topic, extension tie, wiring wording)
- [x] Step 7: Create `.../domain-entities.md` (Rule, Topic, Waiver, Finding, Compliance summary, Stage hook; fields and relationships)
- [x] Step 8: Include a "Testable Properties" section (PBT-01): no PBT properties identified for a Markdown deliverable, with rationale
- [x] Step 9: Check the design against every topic A to P and FR-6 to FR-8 (extension content); record the extension compliance summary (all 16 topics present, 55 rules, 6 non-waivable)
- [x] Step 10: Present completion message and wait for explicit approval (approved 2026-10-29T08:46:10Z)

## Design Decisions Already Fixed By Requirements (no question needed)
- Rule IDs are flat and stable, `LINQ-01` onward, grouped by topic (NFR-5).
- Every rule is MUST / MUST NOT and blocking; exceptions only through the waiver comment `LINQ-EXCEPTION: <rule-id> <reason>` (D5).
- Each rule has rationale, a Good / Bad C# pair, a generated-SQL note where relevant, edge cases and verification criteria (D7).
- EF Core 9 / .NET 10 baseline with EF Core 8 notes; provider-agnostic (D3, D4).
- Blocking-finding behaviour and the "LINQ Compliance" section mirror the existing extensions (FR-4, FR-15).

## Questions

## Question 1
Some rules protect against injection or data corruption and should never be waivable. I propose these as NON-waivable: parameterized queries / no concatenated SQL (injection safety), and no concurrent use of one `DbContext` instance. Every other rule would be waivable with the waiver comment. Which approach do you want?

A) My proposal: only the injection-safety rules and the `DbContext` concurrency rule are non-waivable; all others are waivable.

B) Every rule is waivable, including those.

C) A wider non-waivable set: also mandatory `CancellationToken` and command timeouts (the resiliency rule) and explicit database error handling (the security rule).

X) Other (please describe after [Answer]: tag below)

[Answer]: C

## Question 2
Several rules need a judgement of "large" or "too many" (page size, number of `Include`s, when to split a query, when a collection is bounded). A blocking rule must be checkable. How should the rules treat this?

A) No fixed numbers. The rule requires the author to state the bound (in the code, plan or review note) and the reviewer checks that a bound exists and is plausible.

B) Fixed defaults in the rules (for example a default maximum page size and a maximum number of collection `Include`s per query), which a waiver can override.

C) Mixed: fixed numbers only for the few that are universally safe (for example a mandatory upper limit on page size, with the value chosen per use), and the stated-bound approach for the rest.

X) Other (please describe after [Answer]: tag below)

[Answer]: C

## Question 3
How much of your real backend should appear in the examples and notes? (The scan found one documented regression, a sync-over-async case and the InMemory provider in tests.)

A) Generic domain only (Order / Customer / Product). Real-code lessons are phrased generically, with no ticket numbers, class names or file names.

B) Generic examples, plus brief notes that name the real references (the IDV-1167 `Task.WhenAll` regression, `SqlDistributedCache`, the InMemory provider in tests).

X) Other (please describe after [Answer]: tag below)

[Answer]: A
