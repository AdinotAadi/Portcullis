# Code Generation Summary: linq-query-rules

Date: 2026-10-29. Plan: `aidlc-docs/construction/plans/linq-query-rules-code-generation-plan.md` (20 steps, all ticked).

## Created (repository)
| File | Size | Notes |
|---|---|---|
| `.aidlc-rule-details/common/linq-query-rules.md` | 2,094 lines | 55 rules (LINQ-01 to LINQ-55) in 18 topics (A to R), 6 non-waivable, 111 C# example blocks, Appendix A (33 verified claims), limits, change log |

## Modified in place (repository)
| File | Change |
|---|---|
| `CLAUDE.md`, `AGENTS.md` (identical) | One Common Rules line: load the rule file ONLY when C# / .NET / EF Core code is present or being changed |
| `.aidlc-rule-details/inception/workspace-detection.md` | Detection bullet; `C# / .NET / EF Core present` in both Workspace State templates |
| `.aidlc-rule-details/construction/code-generation.md` | Conditional plan step for query code; LINQ Compliance in the completion message |
| `.aidlc-rule-details/construction/build-and-test.md` | Step 6.5 query verification (LINQ-45 to LINQ-49); summary template gains Query Verification and LINQ Compliance; LINQ Compliance in the results message |
| `.aidlc-rule-details/construction/nfr-requirements.md` | Query performance question category and artifact line |
| `.aidlc-rule-details/construction/nfr-design.md` | Query patterns question category and artifact line |
| `.aidlc-rule-details/operations/operations.md` | Step 3a Supplementary LINQ Checks in Automated Code Review (rule IDs in the issue text; severity mapping); `rules.json` untouched |
| `README.md` | One paragraph describing the rule and its conditional load |

## Not modified (by decision)
`.aidlc-rule-details/operations/rules.json`, the hook scripts, `~/.claude`.

## Created outside the repository (scratch)
`linq-verify/` in the session scratchpad: `v10` (.NET 10 / EF Core 9.0.22) and `v8` (.NET 8 / EF Core 8.0.33) console projects sharing `shared/Model.cs`, `shared/Claims.cs`, `shared/FsCheckOracle.cs`; `check_examples.py` (extract and compile every `csharp` block on both stacks); `check_invariants.py` (document invariants and wiring); raw outputs `results-v10.txt` and `results-v8.txt`.

## Checks run during generation
| Check | Result |
|---|---|
| Claim discovery V1 to V33 on EF Core 9 / .NET 10 and EF Core 8 / .NET 8 | Run; results in `verification-results.md` |
| All 111 example blocks compiled on both stacks | 0 errors on both |
| Document invariants and wiring (28 checks, including agreement with the approved functional design) | 28 passed, 0 failed |
| Existing script self-tests (guard, reminder) | Both OK |
| Brownfield checks: no copy files, nothing staged, no commits ahead of `main`, branch not on the remote | Passed |

These are authoring-time checks. The formal verification run against the final document is Build and Test.

## Deviations From The Plan
1. The plan listed claims V1 to V18; V19 to V33 were added while writing, for claims the rule text needed (shown in `verification-results.md`).
2. The plan said EF Core 8 blocks would be built on .NET 8; in fact every block was compiled on BOTH stacks, which is stricter.
3. Because EF Core 8 and 9 behaved identically in every check, the "EF Core 8" notes are short ("same behaviour") and point to the evidence.
4. Several claims were corrected as they were verified (recorded in `verification-results.md`): LINQ-25 (element groups work but load every row), LINQ-38 (no batching speed-up on SQLite), LINQ-43 (an async `Task.WhenAll` did not overlap on SQLite), LINQ-45/46 wording (InMemory behaviour), LINQ-49 (shrinking requires an arbitrary with a shrinker).
5. LINQ-20 was scoped so that a synchronous framework interface member may pass `CancellationToken.None` only together with the mandatory command timeout (decided in Functional Design).

## Extension Compliance (Code Generation)
- **Security**: SECURITY-05 compliant (LINQ-31, -32, -55; the Dapper and `FromSql` examples are parameterized); SECURITY-15 compliant (LINQ-53). Others N/A (no deployed component).
- **Resiliency**: RESILIENCY-10 compliant (LINQ-20, -21, -54). Others N/A.
- **Property-based testing**: PBT-05, PBT-08, PBT-09, PBT-10 compliant through LINQ-49 (oracle test, shrinking arbitrary, logged and replayable seed verified in V25 and V26, FsCheck as the .NET framework, example-based tests required). PBT-01 recorded in the functional design. Others N/A (no business logic generated).
- No blocking findings.

## LINQ Compliance
N/A: no query code in scope. The deliverable is the ruleset itself; its examples are documentation and were compiled, not shipped.

## Governance
G0 Deviation (personal workflow, no ticket); G1 Pass (N/A); branch `feature/linq-query-rules` local only. Nothing is staged, committed or pushed (per the user's answer the changes are left for the user to commit). Not releasable and not pushable until a ticket key is supplied.

## Open Items
1. Build and Test: formal verification run of the final document (compile all blocks, run the claim harness, invariants, wiring, script self-tests) and the Build and Test record.
2. The global `~/.claude` copy needs a re-sync after the user commits and merges; until then the live workflow does not load the new rule.
3. Provider-specific behaviour (MySQL, SQL Server) is unverified by design and labelled as such in the rule file.

## Post-approval change: code examples removed (branch refactor/linq-query-rules-trim-examples)
On 2026-10-29 the user asked whether the rule file could be shortened by removing its code examples. The 111 Bad and Good C# blocks were removed from `common/linq-query-rules.md` (2,289 lines and about 31,100 tokens became 1,010 lines and about 20,200 tokens). API names, observed SQL and procedures that only the examples carried were moved into the rule text (LINQ-06, -07, -12, -14, -19, -29, -31, -32, -36, -37, -40, -43, -47, -48, -49, -54, -55). Checks after the change: 28 of 28 document-invariant and wiring checks pass (the checker was made aware of a version without examples); both script self-tests pass; a blind review of the seeded file with the trimmed rules found all 12 planted problems again, with the same verdict and waiver decisions. The statement above that 111 examples compile applies to the previous version, which is in the git history (merge commit on `main`); the compile check does not apply to the trimmed file.
