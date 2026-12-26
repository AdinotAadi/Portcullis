# Query Verification Instructions: linq-query-rules

Build and Test Step 6.5 applies when `common/linq-query-rules.md` applies. This unit creates no query code in the repository, so each item below is recorded against the rule file's own examples and claims, which are the only queries in scope.

| # | Item (rule) | How it was done for this unit | Result |
|---|---|---|---|
| 1 | Inspect the generated SQL of every new or changed query (LINQ-45) | The SQL of each example that makes a SQL claim was captured with `ToQueryString()` or command logging in the claim harness (V1 to V34) and cited in the rule's "Generated SQL" notes | Passed (SQLite) |
| 2 | Test against a real relational provider, never InMemory (LINQ-46) | All claims ran on SQLite. InMemory was used only to demonstrate its differences (V17, V33) | Passed |
| 3 | Assert command counts on N+1-prone paths (LINQ-47) | Command counts were asserted for the N+1 loop versus the projection (V23), lazy loading (V24), `SaveChanges` (V30) and split queries (V1, V34) | Passed |
| 4 | Realistic volume and query plan when a performance target exists (LINQ-48) | No performance target exists for this unit. The plan facility was demonstrated on a small table (V31); no volume claim is made | N/A (no target) |
| 5 | Oracle (property-based) tests with a logged seed, plus example tests (LINQ-49) | The FsCheck oracle ran for 30 generated cases on both stacks (V25); the failure output, shrinking and seed replay were observed (V26); the example-based tests are the 111 compiled examples and the seeded review file | Passed |

## LINQ Compliance evaluation
No query code is added or modified in the repository (the rule file's examples are documentation and were compiled, not shipped). Status for every rule: N/A, "no query code in scope".

## Not run
- Provider-specific SQL and behaviour for MySQL and SQL Server.
- `Task.WhenAll` over one context on a provider with real asynchronous I/O.
- Execution-strategy retry behaviour (LINQ-54).
- Query-cache growth from per-request constants (LINQ-34).
Each is labelled "unverified" in Appendix A of the rule file.
