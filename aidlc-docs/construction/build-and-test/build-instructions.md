# Build Instructions: linq-query-rules

The deliverable is a Markdown rule file plus small edits to other Markdown files, so there is nothing to compile in the repository. "Build" here means preparing the verification environment (scratch projects outside the repository) used to check the rule file's C# examples and claims.

## Prerequisites
- .NET SDK 10 and .NET SDK 8 (`dotnet --list-sdks` shows both; verified: 8.0.426 and 10.0.403)
- Python 3.11 or later
- Access to nuget.org (the NuGet source is enabled on this machine)

## Scratch environment (outside the repository)
Location used: the session scratchpad, `...\scratchpad\linq-verify\`. It is not stored in the repository by design. To recreate it:

1. Two console projects: `v10` (`net10.0`) and `v8` (`net8.0`).
2. Packages: `Microsoft.EntityFrameworkCore.Sqlite`, `Microsoft.EntityFrameworkCore.InMemory`, `Microsoft.EntityFrameworkCore.Proxies` (9.0.x for `v10`, 8.0.x for `v8`), `FsCheck` 3.x, `Dapper`.
3. Both projects compile `shared/*.cs` (the generic Customer / Order / OrderLine / OrderNote / Product model, `ShopContext`, the claim harness `Claims.cs`, and `FsCheckOracle.cs`) and a generated folder (`gen10`, `gen8`) holding `Examples.g.cs`.
4. `check_examples.py`: extracts every `csharp` fenced block of the rule file, wraps each in its own static class and writes it to `Examples.g.cs`, then runs `dotnet build` on both projects.
5. `check_invariants.py`: checks the rule file and the wiring (see the unit test instructions).

## Build steps
1. Restore and build each project once: `dotnet build -nologo -v q` in `v10` and in `v8`. Expected: `Build succeeded`.
2. Regenerate and compile the examples: `python check_examples.py <path to linq-query-rules.md>`. Expected: `compiled blocks: 111; build exit 0; errors: 0` for both `[v10]` and `[v8]`.

## Troubleshooting
- **A block fails to compile**: the script prints the rule ID and the rule-file line of the block. Fix the example in the rule file (each block must stand alone) and rerun.
- **`Examples.g.cs` is stale**: it is regenerated on every run of `check_examples.py`.
- **Restore fails**: check the NuGet source (`dotnet nuget list source`).
