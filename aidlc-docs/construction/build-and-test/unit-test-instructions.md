# Unit Test Instructions: linq-query-rules

The deliverable has no executable code of its own, so its "unit tests" are the deterministic checks of the document and of the existing scripts. All of them are example-based. They are not property-based: there are no generated-input properties for a Markdown deliverable (PBT-01 note in the functional design).

## 1. Example compilation (111 blocks)
`python check_examples.py <repo>/.aidlc-rule-details/common/linq-query-rules.md`
- Every `csharp` block must compile on .NET 10 / EF Core 9 and on .NET 8 / EF Core 8.
- Expected: `[v10] ... errors: 0` and `[v8] ... errors: 0`.

## 2. Document invariants and wiring (28 checks)
`python check_invariants.py <repo> <repo>/aidlc-docs/construction/linq-query-rules/functional-design/business-rules.md --wiring`
Checks, among others:
- 55 rule headings, LINQ-01 to LINQ-55, in order, no duplicates; topics A to R present
- every rule has all required subsections (Rule, Waivable, Why, Bad, Good, Generated SQL, Edge cases, EF Core 8, Verify)
- the non-waivable set is exactly LINQ-20, -21, -31, -32, -43, -53 in the rule sections, the index and the waiver section
- every `LINQ-NN` and every `V` reference resolves; Appendix A defines V1 to V34
- the waivable flags equal the approved functional design
- `CLAUDE.md` equals `AGENTS.md`; each wired file refers to `common/linq-query-rules.md`; `operations.md` states that `rules.json` is not edited
- Expected: `28 passed, 0 failed`. The checker tolerates CRLF line endings and space-padded tables (an editor may reformat the file).

## 3. Existing script self-tests (regression)
`python scripts/aidlc-governance-guard.py --self-test` and `python scripts/aidlc-session-reminder.py --self-test`. Expected: `OK` from each. These scripts are not changed by this unit; they confirm nothing regressed.

## Fix procedure
Fix the document (never the check to hide a finding), rerun, and record the result as passed, failed or not run.

## Note: version without examples
If the rule file has no `csharp` blocks, section 1 (example compilation) does not apply and the required-subsection check no longer expects Bad and Good. Run section 2 and section 3 as before.
