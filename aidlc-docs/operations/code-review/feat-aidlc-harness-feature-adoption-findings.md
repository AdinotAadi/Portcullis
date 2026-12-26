# Code Review Findings: feat-aidlc-harness-feature-adoption

## Reviewed state
- Diff command: `git diff -U0 main...HEAD` (9 commits, bf57fb4..6c4f75e); diff read: yes
- Tree hash: `3a132459f245c610d0bf8c12ba585cbecfee728e`; working tree clean at review time
- Ruleset: `operations/rules.json` R001-R025 plus its general instructions; excluded per pipeline SKIP_EXTENSIONS (package-lock.json, images, svg, maps, min files). `common/linq-query-rules.md` N/A: no C# or EF Core in the diff
- Method: every rule pattern applied to every added line of every reviewable file, then each hit judged in context. Reviewer is the same session that wrote the change, so this check is not independent (see `operations/reviewer-discipline.md`)
- Hits judged and dismissed as false positives: R003 (about 70 hits: words such as DELETE, select, update in strings, enums and test names, a regex concatenation in `scripts/aidlc_trace_check.py`, a DELETE call to a local MailHog test API), R007 (`Math.random()` for graph layout jitter in viewers, not security use), R011 and R017 (example env text and comments containing the word password), R019 (theme preference in `localStorage`, not a token), R023 (`http://localhost` defaults in test templates, an SVG namespace URI, a placeholder base URL), R014 (comments), R020 none in non-test files
- Scripts checked for network use, `eval`/`exec`, `os.system`: none; `subprocess` runs `git` only

## Findings
```
ISSUE_START
File: tools/ui-graph-kit/src/preflight.ts
Line: 893
Severity: Low
Category: Security
Issue: R008 pattern (rejectUnauthorized: false). Context: probeInsecure is a diagnostic-only GET that runs after a normal TLS failure, sends no credentials, and is documented ("--insecure promotes that to pass for a known-internal CA"). Not exploitable as written; downgraded from the rule's Critical.
Suggestion: Keep it diagnostic-only; never reuse probeInsecure for requests that carry credentials. Noted in the kit README as an advisory.
ISSUE_END
ISSUE_START
File: tools/ui-graph-kit/src/viewer.ts
Line: 382
Severity: Low
Category: Security
Issue: R004 pattern (innerHTML) in the generated HTML viewers (viewer.ts, lane-viewer.ts, dashboard.ts). Dynamic text goes through esc() which escapes & < > ". Values sit in text nodes, so this holds; n.line is numeric. If any value is ever placed in an attribute with single quotes, esc() would not be enough.
Suggestion: Add the single quote to esc() if the viewers are ever extended with attribute interpolation.
ISSUE_END
SUMMARY_START
Verdict: Approve
Summary: No Critical or High findings. Two Low advisories in the optional UI graph kit (a documented diagnostic insecure-TLS probe and escaped innerHTML in generated viewers); the remaining rule hits are false positives on context. The Python scripts and Markdown rule files have no findings.
SUMMARY_END
```

| ID | Clause | Class | File:Line | Status |
|---|---|---|---|---|
| RV-1 | R008 | ADVISORY | tools/ui-graph-kit/src/preflight.ts:893 | Fixed in re-review 2: the unverified retry runs only with --insecure |
| RV-2 | R004 | ADVISORY | tools/ui-graph-kit/src/viewer.ts:382 | Fixed in re-review 2: esc() and escapeHtml now escape the single quote |

## Advisories carried
RV-1 and RV-2 (first review; the user chose to fix, not accept). Both Fixed in re-review 2, below. No new advisory.

## Accepted by human
None yet. If you accept RV-1 or RV-2 as-is, they are recorded here with your wording and a known-debt entry.

## Verdict
Approve for tree `3a132459f245c610d0bf8c12ba585cbecfee728e`. The MR/PR gate opens only on your approval; it goes stale if the tree changes. Confirm checks: N/A (no Critical or High finding). Approved by human: pending.

## Re-review 2 (after the fixes the user chose on 2026-11-25)
- Reviewed state: end tree `a249128bebb5005669747800119e390170ba0f8b` (the 9 commits plus the fixes, applied as fixups into commits 4 and 8, plus two new commits for the EOL policy and the changelog). Diff read: yes, `git diff -U0 HEAD^{tree} a249128...` (9 files, 80 insertions, 13 deletions), then the whole-branch results above still apply to everything else.
- Rule scan of every added line in the delta for R001-R025 patterns: no hit on an added line. The R008 and R004 patterns still exist on unchanged lines (the now opt-in probe and the escaped viewers); they are not findings.
- Delta judged: preflight.ts (insecure probe gated by --insecure, failure message now names the TLS code and the flag), esc()/escapeHtml (adds single quote), aidlc_trace_check.py (also finds requirements-spec.md; one new self-test case, passes), .gitattributes (LF policy; the index already holds LF blobs, so no renormalization), CHANGELOG.md and the .gitignore allow line.
- Checks run: node --check on the five edited TS files (syntax only; not type-checked or built, the kit is not installed), `python scripts/aidlc_trace_check.py --selftest` (4 cases OK), `python scripts/aidlc_hook_selftest.py` (ALL OK).
- Behaviour change to note (not a defect): without --insecure, a host with an unverifiable TLS chain is now reported as a `fail` with the TLS code instead of a `warn`; with --insecure the old pass behaviour stays.

```
SUMMARY_START
Verdict: Approve
Summary: RV-1 and RV-2 are fixed and no new finding appears in the delta. The Python and Markdown changes are clean; the kit edits are syntax-checked only. Approval binds to tree a249128bebb5005669747800119e390170ba0f8b and is stale if the tree differs.
SUMMARY_END
```

Verdict (re-review 2): Approve for tree `a249128bebb5005669747800119e390170ba0f8b`. The earlier Approve for tree 3a132459... is stale. Approved by human: pending.
