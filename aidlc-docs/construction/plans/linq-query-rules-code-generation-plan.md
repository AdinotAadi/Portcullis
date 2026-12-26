# Code Generation Plan: linq-query-rules

**This plan is the single source of truth for Code Generation.** Part 2 executes it step by step, in order, and ticks each box immediately after the step is done. Nothing outside this plan is generated.

## Unit Context
- **Unit**: `linq-query-rules` (single unit; Units Generation skipped).
- **Deliverable**: Markdown rule file `common/linq-query-rules.md` plus short wiring edits in existing rule files. No application code is created in the repository.
- **Stories**: none (User Stories skipped). Traceability is to requirements (FR / NFR / D decisions) and to the functional design (55 rules, 6 non-waivable).
- **Dependencies**: none on other units. Verification depends on the .NET 10 and .NET 8 SDKs (both installed) and nuget.org (enabled).
- **Interfaces**: the rule file is read by the model at workflow stages; the wiring text points to it and never copies it.
- **Database entities owned**: none. The scratch project defines a generic Order / Customer / Product model for examples only.
- **Workspace root**: `D:\Code\Tests Scripts\Modded AIDLC\modded-aws-aidlc`. Project type: brownfield (rules repository).

## Governance Check (Gate G2)
- Ticket key: MISSING. Recorded no-ticket deviation (personal workflow, not customer-facing, not an escalation). G0 = Deviation; G1 = Pass (N/A, non-fix change).
- Branch: `feature/linq-query-rules` (user-directed exception), local only. Per the user's answer the model leaves all changes uncommitted; the user commits. Nothing is pushed or merged.
- No configuration, migration, backport or health-check steps apply (documentation only).

## Files
**Created in the repository**
- `.aidlc-rule-details/common/linq-query-rules.md`

**Modified in the repository (in place, no copies)**
- `.aidlc-rule-details/inception/workspace-detection.md`
- `.aidlc-rule-details/construction/code-generation.md`
- `.aidlc-rule-details/construction/build-and-test.md`
- `.aidlc-rule-details/construction/nfr-requirements.md`
- `.aidlc-rule-details/construction/nfr-design.md`
- `.aidlc-rule-details/operations/operations.md`
- `CLAUDE.md` and `AGENTS.md` (kept identical)
- `README.md`

**Not modified (by decision)**: `.aidlc-rule-details/operations/rules.json`, the hook scripts, `~/.claude` (the user re-syncs).

**Created outside the repository (scratch, for verification only)**: `C:\Users\ADITYA~1.PAT\AppData\Local\Temp\claude\d--Code-Tests-Scripts-Modded-AIDLC-modded-aws-aidlc\327a7c2d-30b3-4e79-8e32-85b75bf01337\scratchpad\linq-verify\` (two console projects, one on .NET 10 / EF Core 9, one on .NET 8 / EF Core 8, plus helper scripts).

**Documentation (markdown only, in aidlc-docs)**: `aidlc-docs/construction/linq-query-rules/code/verification-results.md` and `.../code/code-generation-summary.md`.

## Method For Accuracy (NFR-1, NFR-2)
1. Claims V1 to V18 (see `functional-design/business-rules.md`, section 3) are run first, on both SDKs, so the rule text is written from observed behaviour, not memory. This is claim discovery for authoring; the formal verification run is in Build and Test.
2. Every fenced `csharp` block in the rule file is a self-contained member set that compiles inside a shared `Examples` partial class in the scratch project (shared generic model: Customer, Order, Product, `ShopContext`). Blocks that are deliberately not compilable carry the tag `csharp no-compile` and a reason.
3. EF Core 8 notes are checked on the .NET 8 / EF Core 8 project.
4. Where a result depends on the provider (the scratch project uses SQLite as a real relational provider), the rule text says "provider-dependent" instead of asserting it. Anything that cannot be run is marked `unverified` in the document.

## Steps

### Part A: Verification groundwork
- [x] Step 1: Create the scratch solution outside the repo: `net10.0` console project with Microsoft.EntityFrameworkCore.Sqlite and InMemory (EF Core 9.0.x) and FsCheck; `net8.0` project with EF Core 8.0.x equivalents. Add the shared generic model and `ShopContext`. (Done; also added the Proxies package for lazy loading checks.)
- [x] Step 2: Write the claim-discovery harness for V1 to V18 (logging warnings with `LogTo`, capturing `ToQueryString()` output, asserting exceptions) and run it on both projects. (Done; extended to V26: V19 to V26 were added for claims the rules also need; all run on both stacks.)
- [x] Step 3: Record every result (passed / failed / changed / unverified, with the observed SQL or message) in `aidlc-docs/construction/linq-query-rules/code/verification-results.md`. Any claim that failed is corrected in the design notes before rule text is written. (Done; five design corrections recorded in the results file and applied while writing the rules.)

### Part B: The rule file (`common/linq-query-rules.md`)
- [x] Step 4: Create the file with: title and purpose; applicability and conditional loading; baseline (EF Core 9 / .NET 10, EF Core 8 notes, provider-agnostic, relational API note); rule template; MUST / blocking semantics; waiver syntax and validity; blocking-finding behaviour and the "LINQ Compliance" / "LINQ Findings" sections; scope (queries added or modified by the change, pre-existing = informational); table of contents with all 55 rule IDs and the non-waivable list. Leave a `<!-- NEXT-PART -->` marker at the end of the body.
- [x] Step 5: Add topics A to E (LINQ-01 to LINQ-14): each rule with statement, waivable flag, rationale, Bad and Good C# (generic domain), generated-SQL note where relevant, edge cases, EF Core 8 note where behaviour differs, verification criteria, verified-claim reference.
- [x] Step 6: Add topics F to H (LINQ-15 to LINQ-26), same format.
- [x] Step 7: Add topics I to K (LINQ-27 to LINQ-35), same format.
- [x] Step 8: Add topics L to N (LINQ-36 to LINQ-44), same format.
- [x] Step 9: Add topics O to R (LINQ-45 to LINQ-55), same format, including the FsCheck oracle example for LINQ-49 and the raw SQL / Dapper decision criteria for LINQ-55. Append the appendices: verified-claims table (V1 to V18 with results), limits of the document (NFR-6), and a change log. Remove the `<!-- NEXT-PART -->` marker.

### Part C: Check tooling (scratch, outside the repo)
- [x] Step 10: Write the example extractor and compile harness: it pulls every `csharp` block from the rule file, wraps it in the shared `Examples` class and builds it on .NET 10 / EF Core 9; blocks tagged for EF Core 8 are built on .NET 8. Run it once now and fix any compile error in the rule file.
- [x] Step 11: Write the document-invariants check (Python): 55 rules, unique contiguous IDs, every referenced ID exists, the non-waivable set is exactly LINQ-20, -21, -31, -32, -43, -53, every rule has all required subsections, every `csharp` block is tagged or compiles, `CLAUDE.md` equals `AGENTS.md`, and every wiring text mentions `common/linq-query-rules.md`. Run it once now and fix any finding.

### Part D: Wiring edits (in place)
- [x] Step 12: `inception/workspace-detection.md`: record `C# / .NET / EF Core present: Yes/No` with evidence in the state template (Workspace State) and in the scan step.
- [x] Step 13: `construction/code-generation.md`: add the conditional plan step for query code (rule compliance per new or changed query, bounds, serving indexes, waivers) and the "LINQ Compliance" line for the completion message.
- [x] Step 14: `construction/build-and-test.md`: add the query verification step (LINQ-45 to LINQ-49: inspect SQL, real relational provider, command counts, oracle tests; each result passed / failed / not run) and include the "LINQ Compliance" section.
- [x] Step 15: `construction/nfr-requirements.md` and `construction/nfr-design.md`: add the query performance targets and data volume question and the approved query patterns and indexes output, referencing the rule file.
- [x] Step 16: `operations/operations.md`: add "Supplementary LINQ checks" to Automated Code Review (the rules whose verification is visible in a diff, in the pipeline's issue format). `rules.json` is not edited.
- [x] Step 17: `CLAUDE.md` and `AGENTS.md`: add the conditional Common Rules load line, identically in both files.
- [x] Step 18: `README.md`: one short paragraph on the rule and its conditional loading.

### Part E: Close-out
- [x] Step 19: Write `aidlc-docs/construction/linq-query-rules/code/code-generation-summary.md` (files created and modified, steps done, deviations from the plan, open items).
- [x] Step 20: Brownfield checks: no duplicate or copy files; `CLAUDE.md` identical to `AGENTS.md`; `git status` shows only the expected paths; nothing staged or committed; nothing pushed.

## Traceability
| Plan steps | Covers |
|---|---|
| 1 to 3, 10 | NFR-1, NFR-2, D3 (EF Core 9 baseline with EF Core 8 notes) |
| 4 | FR-1 to FR-4, D5 (waivers), D1 (conditional load), NFR-4, NFR-6 |
| 5 to 9 | FR-1, FR-2, FR-5 to FR-8, D2, D6, D7, D9, NFR-5; functional design rules LINQ-01 to LINQ-55 |
| 11 | NFR-4, NFR-5 |
| 12 to 18 | FR-9 to FR-16, D8 |
| 19, 20 | D10 (nothing committed or pushed), brownfield rules |

## Extension Compliance (Code Generation planning)
- **Security**: SECURITY-05 and -15 content is planned in Steps 8 and 9 (LINQ-31, -32, -53, -55). Other SECURITY rules N/A (no deployed component).
- **Resiliency**: RESILIENCY-10 content planned in Steps 6 and 9 (LINQ-20, -21, -54). Others N/A.
- **Property-based testing**: PBT-05, -08, -09, -10 content planned in Step 9 (LINQ-49). The scratch compile and invariants checks are example-based by design (no generated-input properties exist for a Markdown deliverable, PBT-01 note). PBT-09: FsCheck is the .NET framework and is used in the scratch project.
- No blocking findings.

## Completion Criteria
- All 20 steps ticked.
- The rule file exists with all 55 rules, all 16 requested topics plus Q and R, and all claims verified or marked `unverified`.
- Wiring edits applied in place; `CLAUDE.md` and `AGENTS.md` identical.
- Nothing committed, staged or pushed.
