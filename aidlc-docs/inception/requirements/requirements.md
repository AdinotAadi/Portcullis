# Requirements: LINQ Query Ruleset

Date: 2026-10-29. Depth: Standard.

## 1. Intent Analysis
- **User request**: add a ruleset (Markdown) for forming LINQ queries so they are fast, efficient and robust, and wire it into the AI-DLC workflow. Personal workflow, not delivered to a client.
- **Request type**: new feature (documentation / workflow rules).
- **Scope estimate**: multiple components of the rules repository: one new rule file plus small edits to about nine existing rule and entrypoint files. No application code.
- **Complexity estimate**: moderate (the rule content must be technically accurate; the wiring is small).
- **Clarity**: clear after two question rounds. All answers are recorded in `requirement-verification-questions.md` and `governance-and-scope-followup-questions.md`.

## 2. Decisions From The Question Rounds
| # | Decision | Source |
|---|---|---|
| D1 | One new always-listed common rule file, `common/linq-query-rules.md`, loaded only when C# / .NET / EF Core code is present or being changed | Q1=B, F4=A |
| D2 | Scope: EF Core (LINQ to Entities), LINQ to Objects, and guidance on when to drop to raw SQL / Dapper | Q2=C |
| D3 | Baseline EF Core 9 / .NET 10 (matches the real backend), with short notes where EF Core 8 behaves differently | F1=A |
| D4 | Provider-agnostic only; no MySQL or SQL Server appendix | Q3=D, F2=A |
| D5 | Hard rules: MUST / MUST NOT, blocking at code generation and review. Exceptions only through a documented waiver comment `LINQ-EXCEPTION: <rule-id> <reason>` that reviewers check | Q5=A, F6=A |
| D6 | All 16 topics (A to P) are covered, plus the extension-driven content in section 3.4 | Q6 "all", F5=A |
| D7 | Each rule has: ID, rule text, rationale, Good / Bad C# pair, a generated-SQL note where relevant, edge cases and verification criteria. Comprehensive reference | Q7=A, Q10=C |
| D8 | Referenced from: Code Generation plan, Automated Code Review, Build and Test, NFR Requirements / Design | Q8=A,B,C,D |
| D9 | Grounded in a read-only scan of `idv_b2c_backend` (no files there were modified) | Q11=A |
| D10 | Branch `feature/linq-query-rules`, local only. All changes stay uncommitted for the user to commit; nothing is pushed | Q9, F3=C |

## 3. Functional Requirements

### 3.1 Deliverable
- **FR-1** Create `.aidlc-rule-details/common/linq-query-rules.md` containing rules `LINQ-01` onward, grouped by topic, in the format of D7.
- **FR-2** Rules use only MUST / MUST NOT. Each rule states its verification criteria so a reviewer or the model can mark it compliant, non-compliant or N/A.
- **FR-3** The document defines the waiver comment (D5) and states that a waiver without a reason, or for a rule that cannot be waived, is a blocking finding.
- **FR-4** The document defines blocking-finding behaviour consistent with the existing extensions: a "LINQ Findings" section in the stage completion message, no "Continue" option until resolved, and an `audit.md` entry.

### 3.2 Topics (all 16)
A query shape and projection; B filtering and pagination; C N+1 and loading strategy; D change tracking; E client vs server evaluation; F `IQueryable` vs `IEnumerable` and deferred execution; G async and cancellation; H joins, `GroupBy`, set operations and aggregates; I index friendliness (sargable predicates); J parameterization and injection safety; K compiled queries and caching; L bulk operations (`ExecuteUpdate` / `ExecuteDelete`); M null handling and robustness (`First` vs `FirstOrDefault` vs `Single`, empty sequences); N `DbContext` lifetime and concurrency; O verification (query logging, inspecting generated SQL, integration tests against a real database); P LINQ to Objects performance.

### 3.3 Raw SQL / Dapper guidance (D2)
- **FR-5** The document states when LINQ is the right tool and when raw SQL or Dapper is justified, and the safety rules that apply when it is used (parameters only, no string concatenation).

### 3.4 Content driven by the enabled extensions
- **FR-6 (Security)** Rules requiring parameterized queries and safe `FromSql` use (SECURITY-05) and explicit error handling around every database call, failing closed with generic user-facing errors (SECURITY-15).
- **FR-7 (Resiliency)** Rules requiring an explicit command timeout and `CancellationToken` on every database call, and defined behaviour when the database is unavailable (RESILIENCY-10).
- **FR-8 (Property-based testing)** A verification rule for oracle / property tests of query logic: compare a LINQ-to-Entities query with the same predicate evaluated by LINQ to Objects over generated data, using FsCheck for .NET, with seed logging (PBT-05, PBT-08, PBT-09).

### 3.5 Grounding in the real backend (read-only scan, D9)
Examples and notes must use verified facts only:
- `Task.WhenAll` over repositories sharing one scoped `DbContext` was a documented regression (IDV-1167). Use it as the example for the `DbContext` concurrency rule.
- Sync-over-async exists in `SqlDistributedCache` (synchronous `IDistributedCache` members) and `DatabaseTarget`. Use it as the example of a legitimate, waivable exception.
- The EF Core InMemory provider is referenced by tests. State that it must not be used to verify query translation or performance.
- No Dapper and no production raw SQL were found; the raw-SQL guidance is therefore preventive, not remedial.

### 3.6 Workflow wiring (D8)
- **FR-9** `CLAUDE.md` and `AGENTS.md` (kept identical): list `common/linq-query-rules.md` under Common Rules with the conditional load of D1.
- **FR-10** `inception/workspace-detection.md`: record whether C# / .NET / EF Core code is present so the conditional load can be decided and logged.
- **FR-11** `construction/code-generation.md`: add a checklist step for any query code (plan and generation).
- **FR-12** `operations/operations.md` (Automated Code Review): add a supplementary LINQ check list. `operations/rules.json` is NOT edited: it mirrors the organisation's live pipeline and is re-synced, not hand-edited.
- **FR-13** `construction/build-and-test.md`: add a query verification step (inspect generated SQL, run against a real database, record result as passed / failed / not run).
- **FR-14** `construction/nfr-requirements.md` and `construction/nfr-design.md`: add query performance targets and approved query patterns to the questions and outputs, referencing the ruleset.
- **FR-15** Stage completion messages that touch query code include a "LINQ Compliance" section (compliant / non-compliant / N/A per rule), as the extensions do.
- **FR-16** `README.md`: one short paragraph documenting the new rule and its conditional load.

## 4. Non-Functional Requirements
- **NFR-1 Accuracy**: every claim about EF Core behaviour must be correct for EF Core 9 and must note EF Core 8 differences. Claims are checked against the official EF Core documentation and, for the translation and SQL claims, by running the examples (see NFR-2).
- **NFR-2 Verified examples**: every C# example compiles. Generated-SQL notes are checked with `ToQueryString()` against a real provider in a scratch project outside this repository. If the .NET SDK or a provider cannot be run, the affected notes are marked `unverified` in the document and in the build and test summary.
- **NFR-3 Context cost**: the document is loaded only when C# / .NET / EF Core code is present (D1). The wiring edits in other files stay short and refer to the document instead of copying it.
- **NFR-4 Consistency**: the rule format, blocking behaviour and compliance sections match the existing extension files so the model applies them the same way.
- **NFR-5 Maintainability**: rule IDs are stable (`LINQ-NN`), one rule per ID, so findings and waivers can reference them.
- **NFR-6 Honesty about limits**: the document states what it does not guarantee (it does not replace load testing or a database-specific review).

## 5. Out Of Scope
- Changing the backend repository or any application code.
- MySQL / SQL Server specific tuning (D4).
- Editing `operations/rules.json` (FR-12).
- Pushing, merging or releasing (D10, section 6).

## 6. Change Governance (Gate G1)
- **Jira ticket(s)**: MISSING. No-ticket deviation, user stated: "This is not for a project that is to be delivered to a client, this is for my personal workflow." Branch name `feature/linq-query-rules` is a user-directed exception to the ticket-keyed branch rule. This violates the release policy for customer-reaching changes; it is acceptable here only because nothing is delivered to a customer.
- **Consequences**: no push, no merge to `main`, not releasable, and the commit guard blocks the model from committing without a key. Per F3=C the model leaves changes uncommitted and the user commits them.
- **Change type / evidence**: feature. Evidence status: Not applicable (non-fix change). G1: Pass (N/A).
- **Code vs configuration**: documentation and rule change only. No configuration, no migration, no customer environment.
- **Upgrade / install impact**: none for customers. The user must re-sync `~/.claude` to use the new rule globally.
- **Customer communication**: none. Nothing is customer-facing.
- **Release Readiness / MR package**: applicable only if a ticket key is later supplied. Without a key they are not produced.

## 7. Extension Compliance Summary
Extensions enabled: Security, Resiliency, Property-Based Testing (full). The deliverable is a Markdown ruleset with no deployed workload and no executable code, so most rules are N/A. None is a blocking finding.

| Rule | Status | Rationale |
|---|---|---|
| SECURITY-05 | Compliant (requirements) | FR-6 requires parameterized-query rules |
| SECURITY-15 | Compliant (requirements) | FR-6 requires explicit database error handling and fail-closed behaviour |
| SECURITY-01 to 04, 06 to 14 | N/A | No data store, network, endpoint, identity, dependency or deployed component is created or changed |
| RESILIENCY-10 | Compliant (requirements) | FR-7 requires timeouts, cancellation and defined degraded behaviour |
| RESILIENCY-01 to 09, 11 to 15 | N/A | No production workload; the RTO / RPO, change management, deployment, DR and incident questions of the extension do not apply to a Markdown document |
| PBT-05, PBT-08, PBT-09 | Compliant (requirements) | FR-8 requires oracle tests, seed logging and FsCheck as the .NET framework |
| PBT-01 to 04, 06, 07, 10 | N/A | No business logic, transformation or stateful component is generated in this repository |

Compliance with the content rules is re-checked at Code Generation and Build and Test, when the document exists.

## 8. Summary
A single comprehensive common rule file (`LINQ-NN` rules, MUST / MUST NOT, Good / Bad C# pairs, generated-SQL notes, waiver comments, verification criteria) for EF Core 9 / .NET 10 and LINQ to Objects, provider-agnostic, loaded only for C# / .NET work, wired into code generation, code review, build and test and the NFR stages, and grounded in verified facts from `idv_b2c_backend`. It stays on a local branch without a ticket.
