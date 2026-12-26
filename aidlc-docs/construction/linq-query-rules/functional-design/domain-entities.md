# Domain Entities: linq-query-rules

The building blocks of the ruleset. They describe the structure of the Markdown deliverable and of the records produced when the rules are applied.

## Entities

### Topic
- **Fields**: letter (A to R), name, rule IDs.
- **Instances**: A to P as requested (16 topics), plus Q (error handling and resilience) and R (raw SQL and Dapper) added by requirements FR-5 to FR-7.
- **Relationship**: a Topic has one or more Rules.

### Rule
- **Fields**: id (`LINQ-NN`, flat, stable, never reused), topic, title, statement (MUST / MUST NOT), waivable (W/N), rationale, good example (C#, generic domain), bad example (C#), generated-SQL note (where relevant), edge cases, EF Core 8 note (where behaviour differs), verification criteria, extension tie (optional), verified-claim references (V1 to V18).
- **Invariants**: ids are unique and contiguous from LINQ-01 to LINQ-55; every id used anywhere in the document, the wiring text or a waiver list exists; the non-waivable set is exactly LINQ-20, -21, -31, -32, -43, -53.

### Waiver
- **Fields**: marker `LINQ-EXCEPTION`, rule id, reason, location (the query it sits on).
- **Validity**: see `business-logic-model.md`, section 5.

### Finding
- **Fields**: rule id, description, stage, location, status (open or resolved), source (non-compliance or invalid waiver).
- **Behaviour**: an open finding blocks stage completion; it is logged in `audit.md`.

### Compliance Summary
- **Fields**: stage, list of (rule id, status of compliant / non-compliant / waived / N/A, reason).
- **Placement**: in the stage completion message, with a "LINQ Findings" section when any rule is non-compliant.

### Stage Hook
- **Fields**: target file, insertion text (see `business-rules.md`, section 4).
- **Invariant**: each hook refers to the rule file and never copies its content.

### Verification Evidence
- **Fields**: claim or rule, command or method, result (passed / failed / changed / unverified), note.
- **Placement**: the Build and Test summary.

## Relationships
- Topic 1..n Rule.
- Rule 0..n Waiver (a waiver names one rule).
- Rule 0..n Finding.
- Stage 1..1 Compliance Summary (when query code is in scope), containing one entry per applicable Rule.
- Rule 0..n Verification Evidence (through V-claims).

## Testable Properties (PBT-01)
No PBT properties identified for this unit. The deliverable is a Markdown document with no function, transformation or stateful component. The document's own invariants (unique contiguous ids, valid cross-references, the exact non-waivable set, matching wiring text) are deterministic checks that a script verifies in Build and Test as example-based checks, not generated-input property tests. The property-based oracle testing described in LINQ-49 is content of the ruleset, not a test of this unit.
