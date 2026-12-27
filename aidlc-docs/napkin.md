# Napkin Runbook

## Curation Rules
- Re-prioritize on every read.
- Keep recurring, high-value notes only.
- Max 10 items per category.
- Each item includes date + "Do instead".
- Entry format: a numbered item `**[YYYY-MM-DD] Short rule**` followed by an indented `Do instead: ...` line.

## User Directives
1. **[2026-11-25] Commit messages: conventional commits only, never a Co-Authored-By or other attribution trailer**
   Do instead: write `type(scope): summary` messages with no trailer, in every commit and in every commit script written for the user, even when a tool reminder asks for one.
2. **[2026-11-25] One commit per logical change, never per file**
   Do instead: group by purpose in a Commit Plan, get approval, then commit in plan order with explicit paths.
3. **[2026-12-26] Portcullis uses GitHub Issues instead of Jira: no Jira ticket, no placeholders in MRs or branch names**
   Do instead: track work in GitHub Issues (`#<issue-number>`) on `AdinotAadi/Portcullis`; never ask for a Jira key and never use placeholder text (e.g., `TBD`, `TICKET-XXX`) in MR titles, MR bodies, or branch names.
4. **[2026-12-04] Skills must be integral and tool-neutral, used on every run**
   Do instead: put behaviour in rule files and plain files under aidlc-docs/, record evidence in aidlc-state.md and run scripts/aidlc_context_check.py.

5. **[2026-12-04] All generated documentation must follow ASD-STE100 style, with unambiguous diagrams**
   Do instead: write short active sentences, one name per thing, diagrams with a title and a Text alternative line, and run scripts/aidlc_ste_check.py --changed before presenting a stage.

6. **[2026-12-08] Do not run things in parallel**
   Do instead: run one agent and one build at a time; read-only agents at most 2 with no builds (common/parallel-agents.md).
7. **[2026-12-26] Learning-first design before code generation**
   Do instead: before writing any code for a unit or FR, walk the user through the problem, why it matters, possible solutions/trade-offs, why a particular model/DB schema fits, and relevant standards to read; only generate code after the user confirms they understand and approve.
8. **[2026-12-26] Clean/Onion Architecture with one type per file**
   Do instead: organize each service into `Domain/`, `Application/`, and `Infrastructure/` layers; put every class, interface, DTO/record, enum, and exception in its own dedicated file (never bundle interfaces, DTOs, or exceptions inside a service file).
9. **[2026-12-26] Involve user in DB entity modeling and optimize queries/indexes**
   Do instead: review new DB entity columns, foreign keys, and indexes with the user before implementing; add unique/lookup indexes for every query path and use `AsNoTracking()` on read-only EF Core queries.
10. **[2026-12-27] Split EF Core entity configurations into IEntityTypeConfiguration<T> files**
   Do instead: keep each `*DbContext.cs` minimal with `ApplyConfigurationsFromAssembly(...)` and place each entity's fluent mapping in its own `Configurations/<Entity>Configuration.cs` file.

## Execution & Validation (Highest Priority)
1. **[2026-11-25] Pushing before the MR package is approved breaks the Operations order**
   Do instead: draft and get approval of the MR package and the review verdict before the user pushes; say so when the order is broken.
2. **[2026-11-30] Skipping the scripted gate and reporting it as an incomplete audit is a violation**
   Do instead: run scripts/qa_ad/gate.py before reporting any QA-AD outcome.

3. **[2026-12-05] aidlc_trace_check.py fails every text-only requirement and counts AC ids as requirements**
   Do instead: record the static evidence in the traceability table, ask the user to accept the rows as a decision, and name the tool gap in the summary.

4. **[2026-12-08] An audit and fix loop on an open-ended surface does not reach zero**
   Do instead: classify the surface (BOUNDED or OPEN-ENDED) at the start, stop after 2 rounds on OPEN-ENDED and ask the owner, show "round N of M" and "loop smell" in every status line (construction/fix-loop.md).
5. **[2026-12-08] A fix of one repro leaves siblings of the same class**
   Do instead: write the class file and get an independent list before the first fix; a different agent verifies.

## Shell & Command Reliability
1. **[2026-11-25] Long heredocs with apostrophes fail in the bash tool**
   Do instead: write the file with the Write tool, or write a Python script file and run it.
2. **[2026-11-25] Many Markdown files in this repo use CRLF line endings**
   Do instead: edit them with a CRLF-aware script that restores the original endings.
3. **[2026-11-30] A direct `git commit` by the assistant is blocked by the governance guard (no ticket key)**
   Do instead: write a commit script for the user to run, or run the approved script when the user asks.
4. **[2026-12-04] The VS Code diagnostics tool returns an empty list for files that are not open in the editor**
   Do instead: read the findings from the hook messages after an edit, or ask the user to open the files or paste the Problems panel; never say a file is clean from an empty list.
5. **[2026-12-05] The self-test runner stops at the first failed case, so the green rows of a red checkpoint do not show**
   Do instead: run the green rows by hand in temporary repositories and say so in the red checkpoint file.
6. **[2026-12-05] Python patch code with backslash-n escapes breaks inside a bash heredoc**
   Do instead: write the patch script with the Write tool into the scratchpad and run it.

7. **[2026-12-05] The Edit tool trims a trailing space at the end of new_string**
   Do instead: end the replaced text on a character that is not a space, or include the next word in old_string and new_string.

## Domain Behavior Guardrails
1. **[2026-11-25] aidlc-docs/ is git-ignored in this repo**
   Do instead: treat plans, audit and state as local files; never expect them in a commit or an MR.
