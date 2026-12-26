# Requirements Spec: STE check in a project with no commit

## Intent
**What:** Make `python scripts/aidlc_ste_check.py --changed` useful in a project that has no commit yet.

**Why:** In a new project, git lists every file as untracked. The check then selects the harness files that were copied into the project. The first pilot checked 113 files and reported 1,161 hard findings. None of them were project documents. The user then cannot trust the check.

**Source:** The first pilot (audit.md, 2026-12-05) and the answers of the user to the four questions (all A).

## Scope
**In scope**
- The `--changed` selection in `scripts/aidlc_ste_check.py`
- The rule text that describes this case (`common/simplified-technical-english.md`, "How to apply", step 3)
- The order of the rules RD-9 and RD-10 in `operations/reviewer-discipline.md` (separate commit)
- The CHANGELOG entry

**Out of scope**
- A new flag such as `--harness` (not chosen)
- Automatic detection of the harness repository (not chosen)
- Any change to the vendored linter
- Rewriting existing documents

## Requirements
**Functional**
- **FR-1** When the repository has no commit (`git rev-parse HEAD` fails), `--changed` must skip every file under these exact paths: `.aidlc-rule-details/`, `templates/artifacts/`, `templates/testing/`, `shared-skills/` and `scripts/`.
- **FR-2** When `--changed` skips files, it must print one line before the results: `skipped <n> harness file(s): no commit yet (<folders>)`. The line names the folders that had skipped files. It is printed only when n is more than 0.
- **FR-3** When the repository has a commit, `--changed` must select files exactly as before. The harness repository itself has commits, so its checks do not change.
- **FR-4** A file that the user passes as an argument must always be checked, also when it is under a skipped path.
- **FR-5** The skipped files must not count in the totals (`checked N files`, the hard count and the diagram count).
- **FR-6** The rule text must describe the new behavior and tell the user how to check a skipped file (pass it as an argument).
- **FR-7** `operations/reviewer-discipline.md` must list the rules in the order RD-1 to RD-10.

**Non-functional**
- **NFR-1** The script uses the standard library only, and no network.
- **NFR-2** The change adds no function with a cognitive complexity above 15 (the SonarQube limit) and no repeated string literal.
- **NFR-3** All text that this change writes follows the STE rule (`aidlc_ste_check.py --changed` shows 0 hard findings for it).
- **NFR-4** The self-test of the script keeps passing, and the hook self-test ends ALL OK.

**Extensions** (state file): Security Baseline, Resiliency Baseline and Property-Based Testing are enabled. For this change: Security applies to the script (no network, no execution of untrusted input, git is called with fixed arguments). Resiliency applies in a small way (the check must not fail when git is missing: it exits 3 as before). Property-Based Testing applies to the path rule: the skip rule must give the same result for any order of the file list.

## Open questions
None. The four questions have answers (all A).

## Debt
No known-debt entry is pending for this change.

## Acceptance criteria
- **AC-1** (FR-1, FR-5) In a repository with no commit, with untracked harness files and one project document, `--changed` checks only the project document.
- **AC-2** (FR-2) The skip line appears with the count and the folder names. It does not appear when nothing was skipped.
- **AC-3** (FR-3) In a repository with a commit, a changed file under `.aidlc-rule-details/` is checked.
- **AC-4** (FR-4) An explicit file under `scripts/` in a repository with no commit is checked.
- **AC-5** (FR-7) A grep of the rule numbers in `reviewer-discipline.md` gives 1, 2, 3, ... 10 in order.
- **AC-6** (NFR-2, NFR-4) The self-test passes with the new cases, and a complexity estimate of each new function is 15 or less.
- **AC-7** (NFR-3) `python scripts/aidlc_ste_check.py --changed` ends with `QA-STE: PASS` for the files of this change.

## Risks and notes
- A project may have its own `scripts/` folder with Markdown documents. Until its first commit, `--changed` skips those documents. The user can still check them as arguments. The answer to question 2 (exact paths) accepts this risk. After the first commit the behavior is the old one.
- Depth is Standard. The next stage is Workflow Planning. The change has one unit of work.

## Governance
- Ticket: none. The standing no-ticket exception applies (G0 Deviation, G1 not applicable).
- Depth matrix (Standard): test-first, blast radius (planned set), traceability, the minimal-code ladder (`full`), napkin and memory evidence, STE evidence.
