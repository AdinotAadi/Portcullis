# Requirements Verification Questions: LINQ Query Ruleset

Request: create a ruleset (Markdown) for forming LINQ queries so they are fast, efficient and robust, and wire it into the AI-DLC workflow. Personal workflow, not delivered to a client.

Please answer every question by writing your choice after the `[Answer]:` tag. For multi-select questions, list all letters that apply (for example `A, C, D`).

## Question 1
Where should the ruleset live and how should the workflow use it?

A) Opt-in extension under `extensions/` (its own `.opt-in.md` prompt plus a rules file). It is offered at Requirements Analysis and enforced only if you opt in.

B) Always-on common rule (`common/linq-query-rules.md`), loaded for any C# / .NET work.

C) Reference document only (not enforced), linked from the code generation rules.

D) Always-on for C# projects only: loaded automatically when Workspace Detection finds C# / .NET code, skipped otherwise.

X) Other (please describe after [Answer]: tag below)

[Answer]: B

## Question 2
Which kinds of LINQ should the rules cover?

A) EF Core (LINQ to Entities) only.

B) EF Core plus LINQ to Objects (in-memory collections).

C) EF Core, LINQ to Objects, and guidance on when to drop to raw SQL / Dapper.

X) Other (please describe after [Answer]: tag below)

[Answer]: C

## Question 3
Which database provider(s) should the rules assume?

A) MySQL (for example Pomelo EF Core provider).

B) SQL Server.

C) Both MySQL and SQL Server, with provider-specific notes.

D) Provider-agnostic only.

X) Other (please describe after [Answer]: tag below)

[Answer]: D

## Question 4
Which .NET and EF Core versions is the baseline?

A) .NET 8 / EF Core 8.

B) .NET 9 / EF Core 9.

C) Mixed: rules note differences between older (6/7) and current versions.

D) Not sure (please check the repos listed in Question 11).

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 5
How strict should the rules be?

A) Hard rules only: MUST / MUST NOT, blocking at code generation and review.

B) Tiered: MUST (blocking), SHOULD (justify a deviation), MAY (advisory).

C) Advisory guidance only.

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 6
Which topics should be covered? (multi-select)

A) Query shape and projection (`Select` only what is needed, avoid over-fetching).

B) Filtering and pagination (filter before materializing, keyset vs offset paging).

C) N+1 and loading strategy (`Include`, split queries, explicit loading).

D) Change tracking (`AsNoTracking`, identity resolution).

E) Client vs server evaluation (what translates to SQL, what silently runs in memory).

F) `IQueryable` vs `IEnumerable` boundaries and deferred execution pitfalls.

G) Async and cancellation (`ToListAsync`, `CancellationToken`).

H) Joins, `GroupBy`, set operations and aggregates.

I) Index friendliness (sargable predicates, avoiding functions on indexed columns).

J) Parameterization and injection safety (`FromSql` interpolation, dynamic filters).

K) Compiled queries and caching.

L) Bulk operations (`ExecuteUpdate` / `ExecuteDelete`).

M) Null handling and robustness (empty sequences, `First` vs `FirstOrDefault` vs `Single`).

N) `DbContext` lifetime and concurrency (no concurrent async calls on one context, for example via `Task.WhenAll`).

O) Verification (query logging, inspecting generated SQL, integration tests against a real database).

P) LINQ to Objects performance (`Any` vs `Count`, multiple enumeration, allocations).

X) Other (please describe after [Answer]: tag below)

[Answer]: X, all.

## Question 7
How should each rule be presented?

A) Rule, short rationale, and a Good / Bad C# code pair (with a note on the generated SQL where relevant).

B) Rule and short rationale only.

C) Rules as a compact checklist table, with a separate appendix of examples.

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 8
Which workflow stages should reference the ruleset? (multi-select)

A) Code Generation plan (a checklist step for any query code).

B) Automated Code Review (LINQ-specific checks alongside `rules.json`).

C) Build and Test (a query verification step: inspect SQL, run against a real database).

D) NFR Requirements / Design (performance targets and query patterns).

E) None, standalone reference.

X) Other (please describe after [Answer]: tag below)

[Answer]: A, B, C, D.

## Question 9
Because there is no Jira ticket, this work follows the no-ticket deviation path: the branch `wip/NO-TICKET-linq-query-rules` stays local and cannot be pushed or merged. How do you want to proceed?

A) Keep it local only (no push, no merge to `main`).

B) I will supply a ticket key later so it can be pushed and merged. Keep working now.

X) Other (please describe after [Answer]: tag below)

[Answer]: X, do not use "NO-TICKET-linq-query-rules", use "feature/linq-query-rules".

## Question 10
How detailed should the document be?

A) Concise: about 1 to 2 pages, a checklist.

B) Standard: roughly 5 to 8 pages with examples.

C) Comprehensive reference: every rule with rationale, examples and edge cases.

X) Other (please describe after [Answer]: tag below)

[Answer]: C

## Question 11
Should the rules be grounded in your real code?

A) Yes, read-only scan of `idv-b2c-backend` (and any other path you name) for existing LINQ patterns and known problems, and reflect them in the rules.

B) No, general best-practice rules only.

X) Other (please give the repo or path after [Answer]: tag below)

[Answer]: A

## Question: Security Extensions
Should security extension rules be enforced for this project?

A) Yes: enforce all SECURITY rules as blocking constraints (recommended for production-grade applications)

B) No: skip all SECURITY rules (suitable for PoCs, prototypes, and experimental projects)

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question: Resiliency Extensions
Should the resiliency baseline be applied to this project?

**What this extension is.** Enabling it applies a set of directional, design-time best practices for building resilient systems, derived from the AWS Well-Architected Framework (Reliability Pillar). It does not make a workload production-ready and does not certify any availability, RTO or RPO target.

A) Yes: apply the resiliency baseline as directional best practices and design-time guidance

B) No: skip the resiliency baseline (suitable for PoCs, prototypes, and experimental projects)

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question: Property-Based Testing Extension
Should property-based testing (PBT) rules be enforced for this project?

A) Yes: enforce all PBT rules as blocking constraints (recommended for projects with business logic, data transformations, serialization, or stateful components)

B) Partial: enforce PBT rules only for pure functions and serialization round-trips

C) No: skip all PBT rules (suitable for simple CRUD applications, UI-only projects, or thin integration layers with no significant business logic)

X) Other (please describe after [Answer]: tag below)

[Answer]: A
