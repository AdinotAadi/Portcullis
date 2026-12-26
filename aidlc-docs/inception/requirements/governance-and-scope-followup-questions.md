# Follow-up Questions: LINQ Query Ruleset

Your answers were analysed. Six points conflict with each other, with the release rules, or with what the read-only scan of `idv_b2c_backend` found. Please answer each with a letter after the `[Answer]:` tag.

Scan facts used below (verified): all 13 projects target `net10.0`; packages are Microsoft.EntityFrameworkCore 9.0.19, Pomelo.EntityFrameworkCore.MySql 9.0.0, Microsoft.EntityFrameworkCore.SqlServer 9.0.19 and the InMemory provider (tests). No Dapper. One regression is documented in code: `Task.WhenAll` over repositories sharing one scoped `DbContext` (IDV-1167).

## Question 1
You chose .NET 8 / EF Core 8 as the baseline (Q4), but the code you asked me to ground the rules in runs .NET 10 / EF Core 9. Which baseline should the rules use?

A) EF Core 9 / .NET 10 baseline (matches your real code), with short notes where EF Core 8 behaves differently.

B) EF Core 8 / .NET 8 baseline as you answered, plus a compatibility section for EF Core 9 / 10 differences.

C) EF Core 9 baseline with notes for both 8 and 10.

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 2
You chose provider-agnostic (Q3), but the code uses Pomelo MySQL and also references SQL Server. How should provider specifics be handled?

A) Provider-agnostic only, as answered.

B) Provider-agnostic core, plus a short appendix with MySQL (Pomelo) and SQL Server specifics grounded in your code.

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 3
Branch and commits. You asked for `feature/linq-query-rules`, so I renamed the local branch. There is still no Jira key, so under the release rules: the commit guard blocks `git commit -m` without a ticket key on any branch except `wip/NO-TICKET-*`, and push or merge to `main` stays blocked. How do you want to proceed?

A) I will give you a ticket key now (any real key you use to track this work). It goes into commit messages, and push and merge are allowed.

B) Work on `wip/NO-TICKET-linq-query-rules` for the commits (local only), and rename to `feature/linq-query-rules` at the end once I have a key.

C) Stay on `feature/linq-query-rules` with no key; I leave all changes uncommitted for you to commit yourself, and nothing is pushed.

X) Other (please describe after [Answer]: tag below)

[Answer]: C

## Question 4
You chose an always-on common rule (Q1 = B). `CLAUDE.md` loads every common rule at the start of every workflow, which would load a C# / EF Core document even for unrelated work. How should it load?

A) List it under Common Rules but load it only when C# / .NET / EF Core code is present or being changed (saves context).

B) Load it at the start of every workflow, regardless of stack.

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 5
You opted in to the Security, Resiliency and Property-Based Testing extensions. The deliverable is a Markdown ruleset with no deployed workload, so most of their rules (encryption, load balancers, DR, multi-region, rollback and so on) do not apply to this change and will be marked N/A with a reason. Three of them do apply to the CONTENT of the ruleset. May I include them?

(a) Security: rules requiring parameterized queries and safe `FromSql` use (SECURITY-05), and explicit error handling around every database call (SECURITY-15).

(b) Resiliency: rules requiring explicit command timeouts and `CancellationToken` use on every database call, and defined behaviour when the database is unavailable (RESILIENCY-10).

(c) Property-based testing: a verification rule for oracle / property tests of query logic, for example comparing a LINQ-to-Entities query against the same predicate evaluated with LINQ to Objects over generated data, using FsCheck for .NET (PBT-05, PBT-09).

A) Yes, include (a), (b) and (c).

B) Include (a) and (b) only; no property-based testing content.

C) Include (a) only.

X) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 6
You chose hard MUST / MUST NOT rules (Q5 = A). Some LINQ rules have legitimate exceptions (for example `Count()` on a small bounded collection, or a deliberate sync-over-async in a synchronous interface such as `IDistributedCache`, which your code has). How should exceptions work?

A) MUST rules with a documented waiver: a code comment `LINQ-EXCEPTION: <rule-id> <reason>` that reviewers check. Without it the rule is blocking.

B) MUST rules with no exception mechanism; any exception is a change to the ruleset itself.

X) Other (please describe after [Answer]: tag below)

[Answer]: A
