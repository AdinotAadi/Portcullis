# Requirements Clarification Questions: STE check in a project with no commit

Please answer the four questions. Write your letter after each [Answer]: tag.

## What the problem is
`python scripts/aidlc_ste_check.py --changed` selects the Markdown files that `git status` lists as changed or new. A new project has no commit. So every file is "untracked". The check then lists the harness files that were copied into the project (rule files, templates, skills). The first pilot got 113 files and 1,161 hard findings, and none of them were project documents.

## Question 1
How should the check treat the copied harness files in a project?

A) Skip them only when the repository has no commit yet

B) Always skip them, except when the user passes a new flag (for example `--harness`). The harness repository itself would use that flag

C) Detect the harness repository automatically (the skill folder `shared-skills/asd-ste100/` is tracked in git). Treat the harness files as project documents only in that repository

D) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 2
Which paths count as "copied harness files"?

A) Only the exact harness paths: `.aidlc-rule-details/`, `templates/artifacts/`, `templates/testing/`, `shared-skills/` and `scripts/`

B) A) and also the entry points `CLAUDE.md` and `AGENTS.md`

C) Whole top-level folders: `.aidlc-rule-details/`, `templates/`, `shared-skills/`, `scripts/` (a project folder named `templates/` would be skipped too)

D) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 3
The check must stay safe. What should it do when it skips files?

A) Print one line that names the skipped folders and the reason (for example "skipped 113 harness files: no commit yet"), so nothing is hidden

B) Skip silently

C) Other (please describe after [Answer]: tag below)

[Answer]: A

## Question 4
The pilot also found a small ordering defect: in `operations/reviewer-discipline.md`, rule RD-10 is listed before RD-9. Do you want this fixed in this change?

A) Yes, as its own commit in this change

B) No, leave it for a later change

C) Other (please describe after [Answer]: tag below)

[Answer]: A
