# Automated Code Review: feature/linq-query-rules

Date: 2026-10-29T10:25:12Z. Stage added by the user's request (the approved plan had skipped it). No MR exists yet and nothing is committed, so the diff scope is the branch range against `main`: the working-tree changes to 9 tracked files (42 added lines) plus the new file `.aidlc-rule-details/common/linq-query-rules.md` (2,288 lines).

## Scope
- Ruleset: `operations/rules.json` (R001 to R025 and the general instructions), applied as written. Rule patterns were matched as literal, case-insensitive strings (many are not valid regular expressions), then every match and every rule's description were judged in context.
- Reviewable files: all 10 are Markdown (none are in the excluded extension list). No removed lines of security relevance (the diff only adds).
- Supplementary LINQ checks (Step 3a): N/A. The C# in the diff is documentation inside a Markdown file; each "Bad" example is deliberate and labelled. All 111 examples were compiled in Build and Test. No query code is added to the repository.
- Not judged: none.

## Rule Coverage
| Rule | Result |
|---|---|
| R003 SQL string concatenation | 7 literal matches, all in the rule file's code blocks: 3 are labelled "Bad" and annotated "injectable" (lines 1241, 1244, 2206); 4 are the parameterized forms (`FromSql` interpolation, `{0}`, `@customerId`) and are not violations. Reported as one Low informational finding |
| R009 Empty catch block | No literal match. Semantically, the LINQ-54 "Bad" example has a comment-only catch (line 2152) and the LINQ-53 "Bad" example swallows everything (line 2087). Both labelled Bad. Reported as one Low informational finding |
| R025 Exposed stack trace | No literal match. Semantically, the LINQ-53 "Bad" example passes `ex.ToString()` to the caller (line 2093), labelled "internal detail travels to the caller". Reported as one Low informational finding |
| R017 Sensitive data in comments | One literal match, a false positive: `// KEY: per customer` (line 1396) describes a cache key, not a secret |
| R001, R002, R004 to R008, R010 to R016, R018 to R024 | No matches. Most apply to application code (C#, Angular, JWT, CORS, redirects); the diff is Markdown |
| Privacy of internal names | Checked with a text search of the new file and the diff for backend class, ticket and file names, personal paths, connection strings, passwords, keys and `http://`: none found (the only hit is the word "secrets" in an instruction not to log them) |

## Findings
```
ISSUE_START
File: .aidlc-rule-details/common/linq-query-rules.md
Line: 1241
Severity: Low
Category: Security
Issue: R003: documented anti-pattern. "Bad" examples at lines 1241, 1244 and 2206 concatenate a variable into SQL text. They are labelled Bad, annotated "injectable", sit in a Markdown rule file, and are paired with parameterized "Good" examples. They are not executable code in a product.
Suggestion: No change needed. Expect the live CI review to match these strings; mention in the MR Reviewer notes that they are intentional teaching examples.
ISSUE_END
ISSUE_START
File: .aidlc-rule-details/common/linq-query-rules.md
Line: 2152
Severity: Low
Category: Code Quality
Issue: R009-type: the LINQ-54 "Bad" example has a catch block containing only a comment (and line 2087 swallows all exceptions). Both are labelled Bad and explained in the surrounding text.
Suggestion: No change needed (intentional documentation of the anti-pattern).
ISSUE_END
ISSUE_START
File: .aidlc-rule-details/common/linq-query-rules.md
Line: 2093
Severity: Low
Category: Security
Issue: R025-type: the LINQ-53 "Bad" example passes `ex.ToString()` into a thrown exception, the exposure of internal detail that the rule forbids. It is labelled Bad ("internal detail travels to the caller").
Suggestion: No change needed (intentional documentation of the anti-pattern).
ISSUE_END
SUMMARY_START
Verdict: Approve
Summary: The diff is documentation and rule text; no secrets, internal names, personal paths, connection strings or insecure endpoints were found. The only matches are deliberate, labelled "Bad" examples in the new rule file (injection, swallowed exception, exposed exception text), reported as Low and informational. The nine edited files add 42 lines of conditional-loading and verification wiring with no security impact.
SUMMARY_END
```

## Fixes
None required (no Critical or High finding). No re-run needed.

## Notes For The User
1. The live CI review applies the same ruleset and may comment on the three intentional "Bad" examples. If you want to avoid that, the examples could be moved to a form the patterns do not match (for example, building the string with a different shape), at the cost of making the examples less direct. I recommend leaving them and noting the intent in the MR.
2. Commit hooks: your global pre-commit hook and the ticket-key rule apply to the commands in the previous message.
