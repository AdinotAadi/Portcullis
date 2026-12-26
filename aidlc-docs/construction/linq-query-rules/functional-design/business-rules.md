# Business Rules: linq-query-rules (Rule Catalogue Design)

This file designs the catalogue that Code Generation will write into `common/linq-query-rules.md`. Every rule is MUST / MUST NOT and blocking. Waivable rules (`W`) may be waived with `LINQ-EXCEPTION: <rule-id> <reason>`; non-waivable rules (`N`) may not (Question 1 = C).

Decisions applied: EF Core 9 / .NET 10 baseline with EF Core 8 notes; provider-agnostic (relational providers where a relational API is named); examples use a generic Order / Customer / Product domain only, and real-code lessons are phrased generically with no ticket, class or file names (Question 3 = A); judgement calls use a stated bound recorded in the code, plan or review note, and fixed numbers are used only where no number is needed (Question 2 = C).

Brownfield scope: the rules apply to queries added or modified by the change under review. Pre-existing violations elsewhere are listed as informational ("pre-existing") and are not blocking.

## 1. Rule Catalogue
Columns: ID, rule (summary of the MUST statement), W/N, verification (what a reviewer or the model checks), extension tie.

### A. Query shape and projection
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-01 | A read path MUST project to the shape it needs (`Select` to a DTO, anonymous type or scalar), not return whole entities, unless the entity is modified in the same unit of work | W | No read-only query returns an entity type that is never modified | |
| LINQ-02 | A query MUST NOT load a collection navigation only to count it or test it for emptiness; the count or flag MUST be computed in the projection | W | No `Include` of a collection whose only use is `Count`/`Any` | |

### B. Filtering and pagination
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-03 | Filtering MUST happen in the query, before materialization (`ToList`, `ToArray`, `AsEnumerable`, enumeration) | W | No `Where`/`Take` applied to an already materialized or `AsEnumerable` source of a database query | |
| LINQ-04 | Every query that returns a collection to a caller MUST have an explicit upper bound (`Take`, a page size, or a documented bound for a naturally small set). The rule checks that a bound exists, never its value | W | Each collection-returning query shows a bound or a recorded justification | |
| LINQ-05 | Paged queries (`Skip`/`Take`) MUST have a deterministic total order, ending in a unique tie-breaker | W | `OrderBy` present and unique at the end of the ordering | |
| LINQ-06 | Paging that can go deep or over churning data MUST use keyset (seek) pagination; offset paging MUST state its maximum page depth | W | Keyset used, or a maximum depth is recorded | |

### C. N+1 and loading strategy
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-07 | A database query MUST NOT be issued once per element of a collection (N+1); use one query (join, projection, `Include`) or one batched query | W | No awaited query inside a loop or per-item lambda over a sequence | |
| LINQ-08 | Related data MUST be loaded by one explicit strategy per query (projection preferred, then `Include`, then explicit loading); lazy loading MUST NOT be used | W | No lazy-loading proxies configured; no implicit navigation access that triggers a query | |
| LINQ-09 | A query that includes more than one collection navigation MUST declare `AsSplitQuery()` or `AsSingleQuery()` explicitly | W | Explicit declaration present on every such query | |
| LINQ-10 | `Include` MUST NOT be added to a query that projects to a non-entity shape (it has no effect) | W | No `Include` followed by a non-entity `Select` | |

### D. Change tracking
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-11 | A query whose results are not modified MUST use `AsNoTracking()` (or `AsNoTrackingWithIdentityResolution()` when the graph repeats entities), unless no-tracking is the documented context default | W | No-tracking evident per read-only query, or the context default is documented | |

### E. Client vs server evaluation
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-12 | Predicates, orderings and groupings MUST translate to SQL. Client-only work MUST come after an explicit materialization boundary on an already filtered and bounded result | W | No untranslatable call in `Where`/`OrderBy`/`GroupBy`; the boundary is explicit | |
| LINQ-13 | Untranslatable calls in the outermost `Select` (client evaluation of the final projection) MUST be marked in a code comment and MUST NOT depend on columns used for filtering or ordering | W | Comment present; no filter/order dependency | |
| LINQ-14 | Case-sensitivity and culture behaviour of string comparisons MUST be explicit (collation, an explicit comparison, or a documented provider default) | W | Each string equality or search states or documents its semantics | |

### F. IQueryable vs IEnumerable and deferred execution
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-15 | Predicates and selectors passed to query operators MUST be `Expression<Func<...>>`, never `Func<...>` (a delegate forces client evaluation) | W | No delegate-typed parameter feeding a database query | |
| LINQ-16 | A deferred query or `IEnumerable<T>` MUST be enumerated once; materialize once if reused | W | No query variable enumerated twice | |
| LINQ-17 | `IQueryable<T>` MUST leave the data-access layer only when the contract states that callers compose and enumerate it; otherwise return a bounded, materialized result | W | Public signatures returning `IQueryable<T>` carry that contract | |
| LINQ-18 | A deferred query MUST NOT capture mutable state or loop variables that change before enumeration | W | No such capture in a query that is enumerated later | |

### G. Async and cancellation
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-19 | Database calls in async paths MUST use the async operators and MUST NOT block (`.Result`, `.Wait()`, `GetAwaiter().GetResult()`) | W | No blocking call on a database task in an async path | |
| LINQ-20 | Every async database call MUST pass the `CancellationToken` the calling path provides. Where a framework interface supplies none (a synchronous interface member), `CancellationToken.None` is allowed ONLY together with LINQ-21 | N | Token passed on every async call, or the documented no-token case with a command timeout | RESILIENCY-10 |
| LINQ-21 | Every database command MUST run under a bounded command timeout (context default or a per-operation override) | N | Timeout configured and documented for the context | RESILIENCY-10 |
| LINQ-22 | A query task MUST NOT be left un-awaited or discarded | W | No discarded or fire-and-forget database task | |

### H. Joins, GroupBy, set operations and aggregates
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-23 | Existence and emptiness checks on the database MUST use `Any`/`AnyAsync`, not `Count() > 0` and not materializing the rows | W | No count or materialization used only as an emptiness test | |
| LINQ-24 | Entities MUST be related inside the query (navigation or key join), not by running two queries and joining in memory | W | No in-memory join of two database results where one query could express it | |
| LINQ-25 | `GroupBy` MUST end in a key plus translatable aggregates; groups MUST NOT be enumerated as element collections on unbounded data | W | Projection after `GroupBy` is aggregates only, or the input is bounded and the bound recorded | |
| LINQ-26 | Set operations MUST run server side on bounded inputs; `Concat` MUST be preferred over `Union` when duplicates are impossible or acceptable | W | Choice of `Union` vs `Concat` justified; inputs bounded | |

### I. Index friendliness
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-27 | Predicates on an indexed column MUST be sargable: do not wrap the column in a function or expression (case conversion, date parts, arithmetic); compare the raw column to a range or value | W | No function or arithmetic applied to the filtered column | |
| LINQ-28 | Leading-wildcard string matches (`Contains`, `EndsWith`) on tables that can be large MUST state the bound or the supporting search structure | W | Bound or search structure recorded | |
| LINQ-29 | For each new or changed query that filters or sorts on non-key columns, the serving index MUST be recorded, or the reason none is needed | W | Record present in the plan, design or code comment | |
| LINQ-30 | A local collection used in `Contains` (IN list) MUST have a stated upper bound | W | Bound recorded for each such collection | |

### J. Parameterization and injection safety
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-31 | Every externally supplied value MUST reach the database as a parameter. SQL text MUST NOT be built by concatenation or non-parameterizing interpolation. Raw SQL MUST use the parameterizing APIs | N | No concatenated SQL; raw SQL shows parameters | SECURITY-05 |
| LINQ-32 | Dynamic filters and sorts MUST be built from an allow-list of known members mapped to expression builders; caller-supplied member names or directions MUST NOT be used directly | N | An allow-list exists for every dynamic filter or sort | SECURITY-05 |

### K. Compiled queries and caching
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-33 | For a query on a high-frequency path, the decision whether to use a compiled query MUST be recorded (with the measurement that justified it) | W | Decision recorded for each such query | |
| LINQ-34 | Per-request values MUST NOT be embedded as constants in dynamically built expression trees (they pollute the query cache); use parameters or captured variables | W | No per-request `Expression.Constant` in dynamic builders | |
| LINQ-35 | Cached query results MUST define key, expiry and invalidation, and MUST NOT include tracked entities | W | Cache entry design records the three; cached values are not tracked entities | |

### L. Bulk operations
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-36 | Updating or deleting many rows by a predicate MUST use `ExecuteUpdateAsync` / `ExecuteDeleteAsync`, not a load-modify-save loop | W | No load-and-loop where a set-based statement would do | |
| LINQ-37 | A bulk statement MUST check its affected-row count, MUST run in a transaction when combined with other writes, and MUST account for bypassing change tracking and concurrency tokens | W | Count checked; transaction scope stated | |
| LINQ-38 | `SaveChanges` MUST NOT be called per entity inside a loop; accumulate changes and save once per unit of work | W | No `SaveChanges` call in a loop body | |

### M. Null handling and robustness
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-39 | The single-element operator MUST match the contract: `Single`/`SingleOrDefault` when more than one match is an integrity error; `First`/`FirstOrDefault` ONLY with a deterministic order; an `OrDefault` result MUST be null-checked | W | Operator matches the contract; order present; null check present | |
| LINQ-40 | Aggregates over possibly empty sets MUST handle the empty case (nullable cast, `DefaultIfEmpty`, or an existence guard) | W | Empty case handled for `Min`/`Max`/`Average` | |
| LINQ-41 | Predicates over nullable columns MUST state the intended null behaviour and have a test covering null | W | Null behaviour stated; null case tested | |
| LINQ-42 | A null or empty input collection MUST be handled explicitly before the query runs | W | Guard present before `Contains` or filter-by-list queries | |

### N. DbContext lifetime and concurrency
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-43 | One `DbContext` instance MUST NOT be used by overlapping operations (`Task.WhenAll`, parallel loops, un-awaited calls). Parallel work MUST use a separate context per operation | N | No concurrent use of a shared context; repositories sharing a scoped context are awaited sequentially | |
| LINQ-44 | A `DbContext` MUST live for one unit of work, be disposed, and MUST NOT be held in static or singleton state | W | Lifetime is scoped or factory-created and disposed | |

### O. Verification
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-45 | The generated SQL of every new or changed query MUST be inspected (`ToQueryString()` or logging) and the evidence recorded | W | Evidence in the Build and Test record | |
| LINQ-46 | Query behaviour MUST be tested against a real relational provider; the InMemory provider MUST NOT be used to verify translation, null semantics, constraints or performance | W | Test provider is relational | |
| LINQ-47 | Read paths prone to N+1 MUST have a test asserting the number of database commands | W | Command-count assertion present | |
| LINQ-48 | When a performance target exists, the query MUST be run at realistic data volume and its query plan recorded | W | Volume and plan recorded | |
| LINQ-49 | Queries with non-trivial predicates MUST have a property-based oracle test (generated data in a real provider compared with the same predicate over LINQ to Objects), using FsCheck for .NET with the seed logged on failure, and example-based tests for the critical cases | W | Oracle test, seed logging and example tests present | PBT-05, PBT-08, PBT-09, PBT-10 |

### P. LINQ to Objects performance
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-50 | Repeated membership tests or joins against a collection MUST use a `HashSet`, `Dictionary` or `ToLookup`, not repeated list scans | W | No `List.Contains`/`Where` scan inside a loop over a large collection | |
| LINQ-51 | A single-pass operator MUST be used where it gives the same result as a buffering chain (`MinBy`/`MaxBy` instead of `OrderBy(...).First()`, `Any(predicate)` instead of `Where(...).Any()`) | W | No avoidable buffering chain | |
| LINQ-52 | Emptiness MUST use `Any()` and length MUST use the `Count`/`Length` property when available, not `Count() > 0` | W | No `Count() > 0` or `Count()` where a property exists | |

### Q. Error handling and resilience (extension-driven content)
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-53 | Every database call MUST have explicit error handling at a defined boundary: failures are logged internally with detail, mapped to a generic user-facing result, fail closed, and transactions and resources are released | N | Handling exists at the boundary; no internal detail leaks; fail-closed behaviour | SECURITY-15 |
| LINQ-54 | Every caller MUST define behaviour on timeout or database unavailability (fail fast or degraded response). Transient failures MUST be retried only through the provider's execution strategy or a documented policy, never around a non-idempotent operation outside a transaction | W | Behaviour defined; retry policy documented | RESILIENCY-10 |

### R. Raw SQL and Dapper
| ID | Rule | W/N | Verification | Ext |
|---|---|---|---|---|
| LINQ-55 | LINQ MUST be the default. Raw SQL or Dapper MUST be used only with a recorded reason (translation gap, measured need, or a set-based statement LINQ cannot express). Every non-waivable rule (LINQ-20, -21, -31, -32, -43, -53) applies unchanged to raw SQL and Dapper | W | Reason recorded; non-waivable rules satisfied | SECURITY-05 |

Totals: 55 rules; 6 non-waivable (LINQ-20, -21, -31, -32, -43, -53); 49 waivable.

## 2. Waiver Rules
1. Syntax (one line, in the code, directly above or on the line of the query): `// LINQ-EXCEPTION: LINQ-NN <reason>`.
2. A waiver is valid only if: the rule is waivable, the reason is not empty and is not a placeholder (`todo`, `n/a`, `none`, `tbd`), and the waiver names an existing rule ID.
3. A valid waiver turns a non-compliant rule into "Waived": it is listed in the compliance summary and does not block.
4. A waiver for a non-waivable rule, with an empty reason, or naming a missing ID is itself a blocking finding.
5. A waiver applies to the query it sits on, not to the file.

## 3. Verification Of Claims (feeds Build and Test)
Technical claims in the catalogue are checked in the scratch project before the document is final. Each is recorded as passed, failed, changed or unverified.

| # | Claim to verify | Rules |
|---|---|---|
| V1 | EF Core warns when a query includes more than one collection navigation with no splitting behaviour configured | LINQ-09 |
| V2 | `Include` has no effect when the query projects to a non-entity shape | LINQ-10 |
| V3 | `First`/`FirstOrDefault` without ordering behaves non-deterministically and can log a warning | LINQ-39 |
| V4 | `Max`/`Min`/`Average` over an empty non-nullable set throws; the nullable cast returns null | LINQ-40 |
| V5 | `Any` translates to an existence check; `Count() > 0` to a count | LINQ-23 |
| V6 | `GroupBy` with aggregates translates; element-group enumeration differs | LINQ-25 |
| V7 | Client evaluation is allowed in the final projection and rejected in `Where` | LINQ-12, -13 |
| V8 | `Contains` over a local list translates and is parameterized | LINQ-30, -42 |
| V9 | `ExecuteUpdate` / `ExecuteDelete` are available and bypass the change tracker; the EF Core 8 vs 9 differences | LINQ-36, -37 |
| V10 | `EF.CompileAsyncQuery` exists and its use | LINQ-33 |
| V11 | Case conversion in `Where` produces a function on the column | LINQ-14, -27 |
| V12 | Lazy loading needs the proxies package and explicit enabling | LINQ-08 |
| V13 | `AsNoTrackingWithIdentityResolution` exists | LINQ-11 |
| V14 | The command timeout API for relational providers | LINQ-21 |
| V15 | `FromSql` interpolation is parameterized; `FromSqlRaw` with concatenation is not | LINQ-31 |
| V16 | Concurrent use of one `DbContext` instance throws | LINQ-43 |
| V17 | InMemory differs from a relational provider for at least one rule-relevant behaviour (null or constraint semantics) | LINQ-46 |
| V18 | Each EF Core 8 note is verified on the .NET 8 SDK | all notes |

## 4. Wiring Edits (exact wording)
Each insertion is short and refers to the rule file; it never copies rule content.

| File | Insertion |
|---|---|
| `CLAUDE.md` and `AGENTS.md` (identical) | Under Common Rules: "Load `common/linq-query-rules.md` ONLY when C# / .NET / EF Core code is present in the workspace or is being created or changed (see `inception/workspace-detection.md`). Its rules are blocking constraints for queries added or modified by the change." |
| `inception/workspace-detection.md` | In the workspace scan: record `C# / .NET / EF Core present: Yes/No` with the evidence (project files, `Microsoft.EntityFrameworkCore` references) in `aidlc-state.md` under Workspace State |
| `construction/code-generation.md` | Plan step for any query code: "Apply `common/linq-query-rules.md`: list each new or changed query with its LINQ rule compliance; record bounds, serving indexes and waivers" |
| `construction/build-and-test.md` | Step for query verification: inspect generated SQL, run the query tests against a real relational provider, assert command counts, record each result as passed / failed / not run (LINQ-45 to LINQ-49) |
| `construction/nfr-requirements.md` / `nfr-design.md` | Requirements: query performance targets and data volume. Design: approved query patterns and indexes, referencing the rule file |
| `operations/operations.md` | Automated Code Review: "Supplementary LINQ checks": the rules whose verification is visible in a diff; `rules.json` is not edited |
| `README.md` | One short paragraph on the rule and its conditional load |
| Stage completion messages touching query code | A "LINQ Compliance" section: each rule compliant / non-compliant / waived / N/A, plus a "LINQ Findings" section when blocking |

## 5. Extension Compliance Summary (this design)
| Rule | Status | Rationale |
|---|---|---|
| SECURITY-05 | Compliant | LINQ-31, -32, -55 require parameters, allow-listed dynamic members and unchanged application to raw SQL |
| SECURITY-15 | Compliant | LINQ-53 (non-waivable) |
| SECURITY-01 to 04, 06 to 14 | N/A | No deployed component, endpoint, identity, network or data store |
| RESILIENCY-10 | Compliant | LINQ-20, -21 (non-waivable), LINQ-54 |
| RESILIENCY-01 to 09, 11 to 15 | N/A | No production workload |
| PBT-05, PBT-08, PBT-09, PBT-10 | Compliant | LINQ-49 |
| PBT-01 | Compliant | Testable Properties section in `domain-entities.md` |
| PBT-02 to 04, 06, 07 | N/A | No code with round-trip, invariant, idempotent or stateful behaviour is generated here |

No blocking findings.
