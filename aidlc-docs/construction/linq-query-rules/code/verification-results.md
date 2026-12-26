# Verification Results (claim discovery): linq-query-rules

Date: 2026-10-29. Purpose: author the rules from observed behaviour (NFR-1, NFR-2). The formal verification run against the final document is in Build and Test.

## Environment
| Item | EF Core 9 run | EF Core 8 run |
|---|---|---|
| Runtime | .NET 10.0.14 | .NET 8.0.32 |
| EF Core | 9.0.22 | 8.0.33 |
| Relational provider | Microsoft.EntityFrameworkCore.Sqlite (SQLite, in-memory database) | same |
| Other providers used | EF Core InMemory (comparison only), Proxies (lazy loading) | same |
| Property-based testing | FsCheck 3.x | same |
| Model | generic Customer / Order / OrderLine / OrderNote / Product; money as integer cents | same |

Scratch project (outside the repository, session scratchpad): `linq-verify/` with `v10/` and `v8/` console projects sharing `shared/Model.cs`, `shared/Claims.cs`, `shared/FsCheckOracle.cs`. Raw outputs: `results-v10.txt`, `results-v8.txt` in the same folder.

## Overall
- 33 claims executed on both stacks (V1 to V33; V18 is the EF Core 8 versus 9 comparison across all of them). 31 passed as designed, V6 changed (the design expected a translation error; see below), V16 passed with a limit. V12 deliberately shows an expected exception (non-virtual navigation).
- V27 to V33 were added while writing the rules, for claims the rule text needed: sargability, caller-supplied member names, `Single`/`First` SQL, `SaveChanges` command counts, query plans, Dapper mapping and InMemory acceptance of untranslatable queries.
- EF Core 8 and EF Core 9 gave identical results on every claim except the wording of one InMemory error message (`ExecuteUpdate`). The EF Core 8 notes in the rule file therefore say "no behavioural difference observed in the checked cases" and refer to this record.
- Provider limits: all results are for SQLite. SQL text, `Contains` translation and string-function translation are provider-dependent and are labelled so in the rule file. MySQL and SQL Server were not run.

## Results
| # | Claim | Result | Observed (EF Core 9, SQLite) | Rules |
|---|---|---|---|---|
| V1 | Multiple collection includes warn unless a splitting behaviour is declared | Passed | Default: 1 command, warning `MultipleCollectionIncludeWarning`. `AsSplitQuery`: 3 commands, no warning. `AsSingleQuery`: 1 command, no warning | LINQ-09 |
| V2 | `Include` has no effect when projecting to a non-entity shape | Passed | SQL has no join to the included table; no warning is logged | LINQ-10 |
| V3 | `First`/`FirstOrDefault` without order | Passed | Warning `FirstWithoutOrderByAndFilterWarning` only when there is neither filter nor order. With a filter and no order there is no warning, but the row returned is still undefined | LINQ-39 |
| V4 | Aggregates over an empty set | Passed | `Max`/`Min`/`Average` over `int` throw `InvalidOperationException` ("Sequence contains no elements"). With a nullable cast they return null. `Sum` returns 0. `DefaultIfEmpty().Max()` returns 0, a value that looks real | LINQ-40 |
| V5 | `Any` vs `Count() > 0` vs materializing | Passed | `Any` becomes `SELECT EXISTS(...)`; `Count()>0` becomes `COUNT(*)`; `ToList().Count>0` fetches every column of every matching row | LINQ-23 |
| V6 | `GroupBy` shapes | Changed | Aggregate projection translates to `GROUP BY` in SQL. Element groups do NOT fail: EF fetches the rows ordered by the key and groups them in memory, so every row is loaded | LINQ-25 |
| V7 | Client evaluation | Passed | A local method in the final `Select` works (client side). The same method in `Where` or `OrderBy` throws `InvalidOperationException` ("could not be translated") | LINQ-12, -13 |
| V8 | `Contains` over a local list | Passed | Translates to `IN` over a parameterized collection (SQLite: `json_each`, provider-dependent). An empty list still runs 1 command and returns 0 rows | LINQ-30, -42 |
| V9 | `ExecuteUpdate` / `ExecuteDelete` | Passed | Return the affected-row count; one set-based statement. A tracked entity is NOT refreshed: tracker still shows `new` while the database holds `bulk` | LINQ-36, -37 |
| V10 | `EF.CompileAsyncQuery` | Passed | Works for `IAsyncEnumerable` and single-result shapes | LINQ-33 |
| V11 | String function translation | Passed | `ToLower()` becomes `lower(column)` (a function on the column). `Equals(..., OrdinalIgnoreCase)` is not translated (throws). `==` is case-sensitive on SQLite (collation-dependent). `StartsWith` becomes `LIKE 'Al%'`; `Contains` becomes `instr(...) > 0` on SQLite (provider-dependent) | LINQ-14, -27, -28 |
| V12 | Lazy-loading proxies | Passed | Enabling them with a non-virtual navigation throws `InvalidOperationException` ("Property ... is not virtual"); needs the Proxies package | LINQ-08 |
| V13 | Tracking and identity resolution | Passed | Tracked query: 25 entries. `AsNoTracking`: 0 entries and the same customer appears as separate instances per order. `AsNoTrackingWithIdentityResolution`: shared instance. A projection to a non-entity shape is not tracked | LINQ-11 |
| V14 | Command timeout API | Passed | `Database.SetCommandTimeout(7)` then `GetCommandTimeout()` returns 7 and the logged command shows `CommandTimeout='7'`. The provider option `CommandTimeout(11)` shows `'11'` | LINQ-21 |
| V15 | `FromSql` vs `FromSqlRaw` concatenation | Passed | Interpolated `FromSql` produces a parameter (`@p0`). `FromSqlRaw` with concatenation embeds the text; the illustrative input `3 OR 1=1` returned all 20 rows | LINQ-31, -55 |
| V16 | Concurrent use of one `DbContext` | Passed, with a limit | `Task.WhenAll` of two async queries did NOT throw on SQLite, because async calls complete synchronously there, so nothing overlapped. `Parallel.For` on one context threw `InvalidOperationException` ("A second operation was started on this context instance before a previous operation completed"). Detection depends on real overlap: a test that does not throw is not proof of safety | LINQ-43 |
| V17 | InMemory vs relational | Passed | InMemory does not enforce a unique index (relational throws `DbUpdateException`), does not support `ToQueryString`, and does not support `ExecuteUpdate` | LINQ-46 |
| V18 | EF Core 8 vs 9 | Passed | Identical results across V1 to V26 except one InMemory error message wording | all EF Core 8 notes |
| V19 | `Skip`/`Take` without order | Passed | Warning `RowLimitingOperationWithoutOrderByWarning` (logged once per operator). Ordering by a non-unique column raises no warning, so the tie-breaker requirement is not tool-enforced | LINQ-05 |
| V20 | `Func<>` vs `Expression<Func<>>` | Passed | With a `Func<>` the SQL has no `WHERE` and the filter runs in memory; with an `Expression<>` it has `WHERE` | LINQ-03, -15 |
| V21 | `Union` vs `Concat` | Passed | `UNION` vs `UNION ALL` | LINQ-26 |
| V22 | Null semantics | Passed, with nuance | `column != @p` with default semantics adds `OR column IS NULL` (20 rows); with `UseRelationalNulls` it does not (7 rows). `column == null` (literal or a null-valued parameter) becomes `IS NULL` in both modes (13 rows) | LINQ-41 |
| V23 | N+1 command counts | Passed | Loop over 5 customers: 6 commands. One projected query: 1 command. `Include`: 1 command | LINQ-07, -47 |
| V24 | Lazy loading causes N+1 | Passed | Reading the navigation on 3 orders issued 3 extra commands | LINQ-07, -08 |
| V25 | FsCheck oracle: LINQ to Entities vs LINQ to Objects | Passed | 30 generated cases held, with a shrinking arbitrary from `ArbMap.Default` and domain mapping in the test body | LINQ-49 |
| V26 | FsCheck failure output | Passed | On failure FsCheck prints the replay seed pair, the original and (if a shrinker exists) the shrunk value. `Gen.ToArbitrary()` has no shrinker (0 shrinks, original 67); `ArbMap.Default.ArbFor<int>()` shrank 61 to 50. Replaying with the logged seed (`Config.WithReplay(seed, gamma)`) reproduced the same failure | LINQ-49 |
| V27 | Functions and arithmetic on a filtered column | Passed | `PlacedAt.Date == d` became a `strftime`/`rtrim` expression on the column; `TotalCents * 2 > 100` kept the arithmetic on the column; a range on the raw column became `>= @p AND < @p` | LINQ-27 |
| V28 | Caller-supplied member names | Passed | `EF.Property<object>(c, "Email")` sorted by a column the caller should not control; an unknown name threw `InvalidOperationException` (the message names the entity type); an allow-listed key became a plain `ORDER BY` | LINQ-32 |
| V29 | `Single` vs `First` SQL | Passed | `Single` adds `LIMIT 2`; `First` with an order adds `LIMIT 1` | LINQ-39 |
| V30 | `SaveChanges` per entity vs once | Passed, claim corrected | On SQLite 5 inserts took 5 commands in a loop AND with `AddRange` + one `SaveChanges`; 5 updates took 5 commands either way; `ExecuteUpdate` over the same rows took 1. No batching speed-up on SQLite, so none is claimed | LINQ-36, -38 |
| V31 | Index visible in the query plan | Passed | A foreign key column is indexed by EF convention (`SEARCH ... USING INDEX IX_Orders_CustomerId`); an unindexed `Status` was a `SCAN`; after `CREATE INDEX` it became a `SEARCH ... USING INDEX` | LINQ-29, -48 |
| V32 | Dapper mapping | Passed, with a limit | `CommandDefinition` with parameters, timeout and token works. A positional `record` with `int` fields failed (SQLite integers arrive as `long`); a class with settable `int` properties and a record with `long` fields worked | LINQ-55 |
| V33 | InMemory vs relational for an untranslatable query | Passed | A local method in `Where` threw on SQLite and returned 6 rows on InMemory | LINQ-46 |

## Corrections To The Design
1. **LINQ-25** (GroupBy): the rule's reason changes from "may fail to translate" to "element groups load every row and group in memory". The rule stands.
2. **LINQ-43** (concurrency): the verification text must say that overlapping use is detected only when operations actually overlap; absence of an exception in a test is not evidence.
3. **LINQ-41** (null semantics): add the `!=` finding (default semantics add `OR IS NULL`).
4. **LINQ-49** (oracle tests): build the arbitrary with `ArbMap.Default` (or an arbitrary with a shrinker). An arbitrary made only from `Gen` cannot shrink, which would conflict with the requirement that shrinking not be disabled.
5. **LINQ-05**: the tie-breaker is a rule requirement; tooling only warns when no order exists.
6. **LINQ-38**: the "batching" justification was removed. On SQLite one `SaveChanges` and a loop issue the same number of commands (V30); the rule rests on atomicity and, on providers that batch, fewer round trips (not measured).
7. **LINQ-55**: added the Dapper record-mapping limit found in V32.
8. **LINQ-46 / LINQ-45**: wording corrected after V17 and V33: `ToQueryString` returns a message on InMemory (it exists), and InMemory accepts queries the relational provider rejects.
9. **LINQ-21**: no claim is made about default timeouts (provider-dependent, not verified).

## Not Verified (carried into the rule file as `unverified`)
| Claim | Reason |
|---|---|
| Provider-specific SQL for MySQL and SQL Server | Providers not run; the rules are provider-agnostic and label provider-dependent output |
| `Task.WhenAll` over one context throwing on providers with real async I/O | SQLite completes synchronously; behaviour is documented by EF Core but not reproduced here |
| `EnableRetryOnFailure` / provider execution strategy (LINQ-54) | The SQLite provider has none; the claim is stated as "provider-dependent" |
| Query-cache growth from per-request constants (LINQ-34) | Documented EF Core behaviour; not measured here |
| Differences in `ExecuteUpdate` setters between EF Core 9 and later versions | Out of the baseline; no claim is made beyond EF Core 8 and 9 |
| Performance claims (compiled queries, keyset vs offset) | Not measured; the rules require the author to record a measurement or a stated bound instead of asserting a speed-up |
