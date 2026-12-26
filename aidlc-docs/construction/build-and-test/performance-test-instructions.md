# Performance Test Instructions: linq-query-rules

**Not applicable.** The deliverable is a Markdown rule file with no runtime. There is no load, stress or latency requirement for it, and no performance target was set in the requirements.

Two things that look like performance claims are deliberately NOT asserted and are not tested here:
- the speed-up of compiled queries (LINQ-33) and the cost of keyset versus offset paging (LINQ-06): the rules require the author to record a measurement instead of asserting a number;
- batching speed-up of `SaveChanges` (LINQ-38): on SQLite the command count was the same either way (V30), so no claim is made.

The rules that govern performance verification in other projects are LINQ-45 to LINQ-49; see `query-verification-instructions.md`.
