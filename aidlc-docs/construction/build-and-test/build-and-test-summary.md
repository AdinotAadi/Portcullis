# Build and Test Summary: linq-query-rules

Date: 2026-10-29. Evidence level: **local-only** (no CI pipeline exists for this repository change; see the release test matrix).

## Build Status
- **Build Tool**: none for the repository (Markdown deliverable). Verification projects built with `dotnet build` (.NET 10 SDK and .NET 8 SDK) in a scratch folder outside the repository.
- **Build Status**: Success (both scratch projects, 0 errors).
- **Build Artifacts**: none shipped.
- **Build Time**: not recorded.

## Test Execution Summary

### Unit Tests (deterministic checks)
| Check | Result |
|---|---|
| All 111 C# example blocks compile on .NET 10 / EF Core 9 | Passed (0 errors) |
| All 111 C# example blocks compile on .NET 8 / EF Core 8 | Passed (0 errors) |
| Document invariants and wiring (55 rules, ordering, required subsections, exact non-waivable set, cross-references, V1 to V34, agreement with the approved design, `CLAUDE.md` equals `AGENTS.md`, wired files, `rules.json` not edited) | Passed: 28 of 28 |
| Existing script self-tests (`aidlc-governance-guard.py`, `aidlc-session-reminder.py`) | Passed: both OK |
- **Status**: Pass

### Integration Tests
| Scenario | Result |
|---|---|
| Claims against EF Core (33 claim blocks, V1 to V34; V18 is the EF Core 8 versus 9 comparison), run on both stacks | Passed. Identical results on both stacks apart from random seeds and message formatting. One expected exception (V12). The FsCheck oracle held for 30 generated cases (V25) |
| Blind application of the rules by a model to a seeded C# file (run 1, before clarifications) | Passed: 12 of 12 planted problems found with correct rule IDs; both clean methods compliant; valid waiver treated as Waived; invalid waiver on a non-waivable rule reported as a blocking finding; configuration-dependent rules reported as not judged |
| Blind application, run 2 (after the first set of clarifications) | Passed: 12 of 12 planted problems found again; clean methods compliant. One outcome differed (see below) |
| Conditional loading in a live Claude Code session | **Not run** (needs a real session in a C# project and in a non-C# project after the global folder is re-synced) |
- **Status**: Pass for the scenarios run; one scenario not run

### Performance Tests
- **Status**: N/A (no runtime, no performance target; see `performance-test-instructions.md`)

### Additional Tests
- **Contract Tests**: N/A
- **Security Tests**: N/A for the repository. The rule file's security content (LINQ-31, -32, -53, -55) was verified by observation (V15, V28, V32) and by the blind reviews, which reported the planted injection cases as Critical
- **E2E Tests**: Not run (see the live-session scenario above)
- **Query Verification (C# / EF Core, LINQ-45 to LINQ-49)**: Pass for the rule file's own examples and claims (see `query-verification-instructions.md`)

## What The Blind Reviews Found And What Changed
The seeded file (`review-sample/OrderService.cs`, 14 methods) has 10 methods with planted violations, 2 with waivers (one valid in design, one invalid on a non-waivable rule) and 2 clean methods. The reviewers had only the rule file and the file. Defects found in the **rule file** (not in the code under review) and fixed before this summary:
1. The Good examples under LINQ-03, -08, -09 and -11 returned entities, which LINQ-01 would flag. Fixed: the LINQ-03 and LINQ-09 examples now project, and a note states that an example illustrates one rule and is not a template for all rules.
2. Rules that depend on configuration or evidence outside the diff (tracking default, command timeout, context lifetime, error-handling boundary, callers' behaviour) had no defined outcome. Fixed: a non-blocking "Not judged" status with a procedure; a non-waivable rule that is Not judged must be verified before the stage that touches that configuration completes.
3. Ambiguities: whether a bounded read followed by an in-memory filter is allowed (LINQ-03: no); whether `Take` alone is paging (LINQ-05: no, and the rule text now says `Skip`); whether a projection with two collections needs a splitting declaration (LINQ-09: yes, verified as V34); where a waiver comment may sit; and how an invalid waiver is reported (its own High finding in addition to the violated rule).
4. Waiver plausibility was too subjective. Run 1 judged the `CountSync` waiver valid and run 2 judged it invalid, because its reason cites a framework interface the method does not implement (the reason was copied from the rule file's example). Run 2 was right, and the seeded file's waiver was weak. Fixed: a reason is now defined as specific only if it names a constraint that is actually present in the code or design; a copied or non-existent constraint is invalid.
5. LINQ-29 with no record in the diff: Non-compliant unless the record is found in the plan, design or NFR artifacts.

The clarifications in items 3 (LINQ-05 wording), 4 and 5 were made after run 2 and were **not** re-reviewed by a third blind run. They were checked by the compile and invariant checks only.

## Release Test Matrix (Gate G3)
| Scenario | Status |
|---|---|
| Fresh install | N/A (no software artifact) |
| Upgrade (oldest supported and previous release) | N/A |
| Migration forward and rollback | N/A |
| Patching via the packaged delivery path | N/A |
| Packaging by the standard pipeline | N/A (nothing is packaged or delivered) |
| Environment variants | EF Core 9 / .NET 10 and EF Core 8 / .NET 8 on SQLite verified; MySQL and SQL Server not run (labelled unverified in the rule file) |
| Configuration paths introduced | Conditional loading not run in a live session |
| Pipeline run reference | `pipeline-run: NONE - awaiting push/MR` (no CI exists for this change; nothing is pushed) |

G3 stays **Open** (local-only evidence). The Merge Request Package step (Step 8.5) is skipped by the approved plan: no ticket and no push.

## LINQ Compliance
N/A: no query code is added or modified in the repository (the rule file's examples are documentation and were compiled, not shipped).

## Extension Compliance (Build and Test)
- **Security**: SECURITY-05 and -15 content verified (V15, V28, V32; blind review). Others N/A.
- **Resiliency**: RESILIENCY-10 content verified by the blind reviews (LINQ-20 and LINQ-43 reported); retry behaviour unverified and labelled. Others N/A.
- **Property-based testing**: PBT-08 satisfied for the oracle test content (shrinking and replay verified, V26); PBT-09 FsCheck; the unit's own checks are example-based by design. Others N/A.
- No blocking findings.

## Overall Status
- **Build**: Success
- **All Tests**: Pass for everything that was run; the live-session scenario and provider-specific checks were not run
- **Ready for Operations**: Yes. The Merge Request Package, Automated Code Review and Release Readiness stages are skipped by the approved plan.
- **Releasable / pushable**: No. There is no ticket key (recorded deviation), nothing is committed, and the branch is local only.

## Open Items For The User
1. Commit the changes yourself (the branch is `feature/linq-query-rules`; per your answer nothing was committed). The commit hook requires a ticket key outside `wip/NO-TICKET-*` branches.
2. Re-sync `~/.claude` after merging, then run the live conditional-loading test.
3. The verification tooling (scratch projects and two Python checkers) is not stored in the repository. Say so if you want it added under a folder such as `tools/linq-verify/` so the checks can be re-run later.
4. Your editor reformatted the rule file (CRLF endings, padded tables, extra blank lines) during this stage. The content is unchanged and the checks were made tolerant of it.

## Post-approval change: code examples removed (branch refactor/linq-query-rules-trim-examples)
On 2026-10-29 the user asked whether the rule file could be shortened by removing its code examples. The 111 Bad and Good C# blocks were removed from `common/linq-query-rules.md` (2,289 lines and about 31,100 tokens became 1,010 lines and about 20,200 tokens). API names, observed SQL and procedures that only the examples carried were moved into the rule text (LINQ-06, -07, -12, -14, -19, -29, -31, -32, -36, -37, -40, -43, -47, -48, -49, -54, -55). Checks after the change: 28 of 28 document-invariant and wiring checks pass (the checker was made aware of a version without examples); both script self-tests pass; a blind review of the seeded file with the trimmed rules found all 12 planted problems again, with the same verdict and waiver decisions. The statement above that 111 examples compile applies to the previous version, which is in the git history (merge commit on `main`); the compile check does not apply to the trimmed file.
