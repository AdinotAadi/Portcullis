# Integration Test Instructions: linq-query-rules

Integration here means: the rule file's technical claims against a real EF Core stack, and the rule file applied by a model to code (the way the workflow will actually use it).

## Scenario 1: Claims against EF Core (claim harness)
Purpose: every behaviour the rules assert was observed, not assumed.

1. Build `v10` and `v8` (see the build instructions).
2. Run `dotnet run --no-build` in each project; capture the output.
3. Expected: 33 claim blocks per project (V1 to V34; V18 is the EF Core 8 versus 9 comparison across all of them); exactly one expected exception (V12, lazy loading with a non-virtual navigation); `Ok, passed 30 tests.` from the FsCheck oracle (V25).
4. Compare the two outputs. Expected: identical apart from random seeds and exception message formatting.
5. Every claim in Appendix A of the rule file must match the observed output. A mismatch is corrected in the rule file and the example is re-verified.

Setup and cleanup: none (each claim opens its own in-memory SQLite database or InMemory context and disposes it).

## Scenario 2: Blind application of the rules to code
Purpose: a model that has only the rule file and a code file produces the findings a reviewer would.

1. Prepare a C# file with known planted violations, two clean methods, one valid waiver and one invalid waiver (for a non-waivable rule). The file used is `linq-verify/review-sample/OrderService.cs` (14 methods: 12 with planted violations or waivers, 2 clean; it compiles).
2. Give a model the rule file, `operations.md` Step 3a and Step 4 for the output format, and the file. Do not give it the answer key.
3. Expected: every planted violation is reported with the right rule ID; the two clean methods are compliant; the valid waiver is Waived; the invalid waiver is a blocking finding and the rule stays non-compliant; rules that depend on configuration are reported as not judged, not guessed.
4. Score recall against the planted list, check there are no false findings on clean code, and list any ambiguity the model reports. Fix the rule file for each real ambiguity and repeat.

## Scenario 3: Conditional loading in a live session (not run)
Purpose: the entrypoint loads the rule file only when C# / .NET / EF Core code is present. This needs a real Claude Code session in a C# project and in a non-C# project, started after the global folder is re-synced. It is recorded as Not run in the summary and is the user's acceptance test.
