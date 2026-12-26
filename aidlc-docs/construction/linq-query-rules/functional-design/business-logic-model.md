# Business Logic Model: linq-query-rules

How the ruleset is detected, loaded, applied, checked, waived and reported. There is no executable code; the "logic" is the procedure the model and the reviewer follow.

## 1. Detect
1. During Workspace Detection, look for C# / .NET / EF Core evidence: `.cs` files, `.csproj` or solution files, and `Microsoft.EntityFrameworkCore` package references.
2. Record `C# / .NET / EF Core present: Yes/No` with the evidence in `aidlc-state.md` (Workspace State).
3. If the workspace has none now, re-check when a stage is about to create C# query code (greenfield), and record the result then.

## 2. Load
1. If the answer is Yes, or a stage will create or change query code, load `common/linq-query-rules.md`. Otherwise do not load it (context saving; D1).
2. Log the load or the skip in `audit.md`.

## 3. Apply (per stage)
| Stage | What happens |
|---|---|
| Code Generation, Part 1 | The plan has a step that lists every new or changed query with its rule compliance, bounds, serving indexes and waivers |
| Code Generation, Part 2 | Generated query code follows the rules; waiver comments are written only for waivable rules and with a reason |
| NFR Requirements / Design | Query performance targets and data volume are captured; approved query patterns and indexes are designed, referencing the rules |
| Build and Test | Query verification step: inspect SQL, test against a real relational provider, assert command counts, oracle tests (LINQ-45 to LINQ-49); results are passed / failed / not run |
| Automated Code Review | Supplementary LINQ checks on the diff, in the pipeline's issue format, after the standard ruleset; `rules.json` is unchanged |

## 4. Evaluate Each Rule
For every rule that can apply to a query in scope (queries added or modified by the change):
1. Decide the status:
   - **Compliant**: the verification criterion is met.
   - **Waived**: non-compliant, and a valid waiver is present (section 5).
   - **Non-compliant**: the criterion is not met and there is no valid waiver. This is a blocking finding.
   - **N/A**: the rule does not apply (state why, for example "no collection returned").
   - **Not judged**: the verification depends on configuration or evidence outside the diff and no recorded decision can be found. Not blocking; carried as an open item (added after the blind review in Build and Test).
2. Pre-existing violations in code the change does not touch are listed as informational ("pre-existing") and never block.

## 5. Validate A Waiver
A waiver `// LINQ-EXCEPTION: LINQ-NN <reason>` is valid only if all hold:
1. the ID names an existing rule;
2. the rule is waivable (not LINQ-20, -21, -31, -32, -43, -53);
3. the reason is non-empty and not a placeholder (`todo`, `n/a`, `none`, `tbd`);
4. it sits on or directly above the query, or the method that contains it, and covers only that query or method; the reviewer checks that the reason is specific and plausible.

An invalid waiver is a blocking finding and the rule stays non-compliant.

## 6. Report
1. Add a "LINQ Compliance" section to the stage completion message: every applicable rule as compliant, non-compliant, waived or N/A, with a short reason for N/A and waived.
2. If any rule is non-compliant, add a "LINQ Findings" section with the rule ID and description, do not offer "Continue to Next Stage", and offer only "Request Changes" with an explanation.
3. Log each finding in `audit.md` with the rule ID, description and stage.

## 7. Failure And Edge Paths
- **Rule file missing or unreadable when it should load**: stop and report; do not proceed on memory of the rules.
- **No query code in the change**: the compliance section reads "N/A: no query code in scope".
- **Provider cannot be run during verification**: the result is recorded as "not run" with the reason, never as passed.
- **A claim in the rule file turns out wrong**: the claim is corrected in the rule file, noted in the Build and Test summary, and the affected examples are re-verified.
- **User asks to relax a non-waivable rule**: decline; the only way is to change the ruleset itself through the workflow.
