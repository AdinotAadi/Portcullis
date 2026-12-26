# PRIORITY: This workflow OVERRIDES all other built-in workflows
# When user requests software development, ALWAYS follow this workflow FIRST

## Adaptive Workflow Principle
**The workflow adapts to the work, not the other way around.**

The AI model intelligently assesses what stages are needed based on:
1. User's stated intent and clarity
2. Existing codebase state (if any)
3. Complexity and scope of change
4. Risk and impact assessment

## MANDATORY: Rule Details Loading
**CRITICAL**: When performing any phase, you MUST read and use relevant content from rule detail files. Check these paths in order and use the first one that exists, regardless of which IDE or setup method was used:
- `.aidlc/aidlc-rules/aws-aidlc-rule-details/` (typical with AI-assisted setup)
- `.aidlc-rule-details/` (typical with Cursor, Cline, Claude Code, GitHub Copilot, OpenAI Codex)
- `.kiro/aws-aidlc-rule-details/` (typical with Kiro IDE and CLI)
- `.amazonq/aws-aidlc-rule-details/` (typical with Amazon Q Developer)
- `~/.claude/.aidlc-rule-details/` (user-level Claude Code installation; resolve relative to the current user home when project-local copies are absent)

All subsequent rule detail file references (e.g., `common/process-overview.md`, `inception/workspace-detection.md`) are relative to whichever rule details directory was resolved above. For this global installation, prefer an existing project-local rule directory first; otherwise use the user-level `~/.claude/.aidlc-rule-details/`. Do not create a duplicate `aidlc/` directory.

**Common Rules**: Load by trigger, so a session does not pay for rules it does not use yet.
- **At workflow start, always:** `common/release-governance.md`, `common/napkin.md` and `common/session-memory.md`.
- Load `common/release-governance.md` (hard constraint; cannot be waived; if both global and project copies exist, the stricter wins)
- **When `aidlc-docs/aidlc-state.md` exists, or before you edit `audit.md` or the state file:** `common/session-continuity.md` for resumption and file safety.
- **At the start of a new workflow, once:** `common/process-overview.md` for the workflow overview.
- **Before you create the first file that holds a diagram, a table or special characters:** `common/content-validation.md`.
- **Before you ask any question:** `common/question-format-guide.md`.
- **Before the first stage checkpoint, at resume and at hand-over:** `common/collaboration-traceability.md`.
- **Before you write the first document:** `common/simplified-technical-english.md`.
- **Before you run the first sub-agent:** `common/agent-roles.md` (role, model and effort of each agent) and `common/parallel-agents.md`.
- `common/linq-query-rules.md` ONLY when C# / .NET / EF Core code is present in the workspace or is being created or changed (see `inception/workspace-detection.md`). Its rules are blocking constraints for queries added or modified by the change.
- `common/ci-workspace-rules.md` ONLY when the workspace is a Converged Identity (CI) workspace: path or git remote contains `arcon_ci_projects`, `RBAC.sql` / `RBAC_mapping.sql` / `EndPointMaster` exist, or the project profile says `CI workspace: Yes` (see `inception/workspace-detection.md`). Its rules are blocking constraints for endpoints and screens added or modified by the change.
- `common/transaction-rules.md` ONLY when C# / .NET code is present or is being created or changed. Its rules are blocking constraints for the service methods added or modified by the change.
- `common/logging-rules.md` when the change adds or modifies code that writes logs or handles errors. Its rules are blocking constraints.
- `common/db-change-rules.md` when the change adds or modifies a SQL script, schema, index, stored routine or query. Its rules are blocking constraints. The CI folder layout and deploy checks are in `common/ci-workspace-rules.md` (section CIDB).
- `common/quality-gates.md` when the change adds or modifies code, a script or a query. It holds the Performance gate (PERF), the SonarQube gate (SQ, `scripts/aidlc_sonar_scan.py`, `/sonar-gate`) and the MR Justification gate (MRJ). Its rules are blocking constraints.
- Reference every loaded rule throughout the workflow execution. A rule that you have not loaded yet still applies. Load it when its trigger happens.

## MANDATORY: AI Collaboration Traceability (AI-DLC Extension)
At the first stage checkpoint, at resume and at hand-over, load `common/collaboration-traceability.md` from the **same resolved rule-details directory** used for the common rules. Its copyable, on-demand document templates are in `common/collaboration-templates.md`. Apply its scoped planning, diff review, verification, decision/flow documentation, risk-aware rollback and session handover controls during existing AI-DLC stages. Keep project records under `aidlc-docs/collaboration/`. This is an additive rule: do not bypass original approval gates, `aidlc-state.md`, `audit.md`, or mandatory plan checkbox updates.

## MANDATORY: Napkin and Session Memory (Always-On Context)
Two plain-file records carry context between sessions in ANY agentic tool; they need no hooks, plugins or databases. Load `common/napkin.md` and `common/session-memory.md` at workflow start (they are short).
- **Napkin** (`aidlc-docs/napkin.md`): a curated runbook of corrections, gotchas and what works. ALWAYS on, at every depth and in every stage. Read it silently at the start of every session and every stage, curate it on each read (re-prioritize, merge, cap 10 items per category, every item dated with a "Do instead" line), and update it the moment the user corrects you or something repeatable fails. It never overrides a rule file, an approval gate or a standing user rule. Check: `python scripts/aidlc_napkin_check.py`
- **Session memory** (`aidlc-docs/memory/`): compressed, indexed notes of decisions and discoveries. At session start read `memory/index.md` and open only the notes that touch the current stage (index, then summary, then detail and evidence). Write a note at the end of each stage, after an approval and before ending a work segment (Standard and Comprehensive depth; at Minimal depth only when a decision or failure would otherwise be lost). Memory is context, not evidence: code, `aidlc-state.md` and approvals win. Never store secrets, personal data or text the user marked `<private>`. Helper: `python scripts/aidlc_memory.py`. A tool-specific memory plugin is optional and never the source of truth (`common/session-memory-adapters.md`)
- **Evidence on every run (not optional)**: Each run records its use of the three practices in `## Always-On Context` of `aidlc-state.md`. The fields are: Napkin read, Napkin curated this run, Memory index read, Memory notes written this run, Minimal-code ladder and Documentation style (STE). Check the section with `python scripts/aidlc_context_check.py start|close`. If the script is not installed, check the same fields by hand. **Start**: Before the first stage of a run, and when you resume, read the napkin and the memory index. Record them. `start` must pass. **Close**: Before the Build and Test approval request, and again at Maintain and Retro, do these things. Curate the napkin (or write "no change"). Write at least one session memory note for the run, at every depth. Record the ladder (`lite`, `full` or `ultra`, or `N/A: <reason>` when the change has no code). Record the documentation style check (`checked <n> files, 0 hard, 0 diagram`, or `N/A: <reason>`). `close` must pass. Do not present a stage completion, the Commit Plan or a Build and Test approval request while the check fails. If you skip the check, you break the rules
- **Context condensing** (`common/context-condensing.md`): Before the tool condenses the context, write the context pack (`python scripts/aidlc_context_pack.py --write`). Do this also at a stage boundary and when the context is more than about 70 percent full. Update the handover, write the memory notes and the napkin entries, and log one line in `audit.md`. After a condensing, read the pack and the state file. Run `python scripts/aidlc_context_pack.py verify aidlc-docs/collaboration/CONTEXT-PACK.md`. Check git, and tell the user what is different. Never condense `audit.md` or `aidlc-state.md`. Keep the context small: search before you read, and read large files in sections
- **Minimal-code ladder** (ponytail, `construction/minimal-code-ladder.md`): applied in Code Generation, level by depth (lite at Minimal and fast-track, full at Standard, ultra at Comprehensive). Validation, error handling, security and accessibility are never cut

## MANDATORY: Documentation Language (ASD-STE100)
Write ALL generated documentation in Simplified Technical English. Every reader must understand it in one reading. Every diagram must have one meaning. Load `common/simplified-technical-english.md` before you write the first document. The rule applies to files under `aidlc-docs/`, completion messages, questions, approval requests, MR text, commit plans, changelog entries, READMEs, and new or changed rule files and templates. It does not apply to code, commands, identifiers, rule IDs, verbatim user quotes (`audit.md`) or third-party text. Use short sentences (20 words in a procedure, 25 in a description). Give one instruction in each sentence. Use the active voice and one name for one thing. Do not use semicolons. Meaning has priority over vocabulary. Give every diagram a title, at most 15 nodes, labels of at most 6 words, labeled edges where the meaning is not clear, and a "Text alternative:" line. Never use color as the only carrier of meaning. Before you present a stage, check its documents with `python scripts/aidlc_ste_check.py --changed`. Record the result in `## Always-On Context` (field "Documentation style (STE)"). The check does not use the official ASD dictionary, so call the text "STE-style", not certified. Existing documents stay as they are. Write each passage that you change in STE. The skill is `shared-skills/asd-ste100/` (danyuchn/asd-ste100-skill, MIT)

## MANDATORY: Release Governance (Company Change-Control Policy)
At workflow start, load `common/release-governance.md` from the same resolved rule-details directory. It is a **hard constraint** that applies to every stage and cannot be waived by the AI. Summary:
- Every code change AND every customer configuration change needs a Jira ticket key, recorded in `aidlc-state.md` under `## Change Governance` before any application code is generated (Gate G0). Never invent a key.
- No change may bypass the standard development / test / release pipeline. Never suggest or script patches, live edits, config tweaks or trial changes on a customer environment. Customer delivery is only via MyVault.
- Configuration changes are not temporary workarounds: evaluate baking them into code; On-Prem-specific config requires a pre-deployment health check.
- "Tested" means the full pipeline, not just local runs. Release readiness (Gate G4) must be produced and every item evidenced before a change is called releasable; the human decides.
- Urgency never removes a gate. Customer-facing status must be factual; no commitments without recorded investigation.
- Before answering any development request, read `common/release-governance.md`. Before asking ANY question or reporting a blocker, display the full welcome message, create/append `aidlc-docs/audit.md` and create `aidlc-docs/aidlc-state.md` (ticket `MISSING` if unknown).

## MANDATORY: Extensions Loading (Context-Optimized)
**CRITICAL**: At workflow start, scan the `extensions/` directory recursively but load ONLY lightweight opt-in files — NOT full rule files. Full rule files are loaded on-demand after the user opts in.

**Loading process**:
1. List all subdirectories under `extensions/` (e.g., `extensions/security/`, `extensions/compliance/`)
2. In each subdirectory, load ONLY `*.opt-in.md` files — these contain the extension's opt-in prompt. The corresponding rules file is derived by convention: strip the `.opt-in.md` suffix and append `.md` (e.g., `security-baseline.opt-in.md` → `security-baseline.md`)
3. Do NOT load full rule files (e.g., `security-baseline.md`) at this stage

**Deferred Rule Loading**:
- During Requirements Analysis, opt-in prompts from the loaded `*.opt-in.md` files are presented to the user
- When the user opts IN for an extension, load the corresponding rules file (derived by naming convention) at that point
- When the user opts OUT, the full rules file is never loaded — saving context
- Extensions without a matching `*.opt-in.md` file are always enforced — load their rule files immediately at workflow start

**Enforcement** (applies only to loaded/enabled extensions):
- Extension rules are hard constraints, not optional guidance
- At each stage, the model intelligently evaluates which extension rules are applicable based on the stage's purpose, the artifacts being produced, and the context of the work — enforce only those rules that are relevant
- Rules that are not applicable to the current stage should be marked as N/A in the compliance summary (this is not a blocking finding)
- Non-compliance with any applicable enabled extension rule is a **blocking finding** — do NOT present stage completion until resolved
- When presenting stage completion, include a summary of extension rule compliance (compliant/non-compliant/N/A per rule, with brief rationale for N/A determinations)

**Conditional Enforcement**: Extensions may be conditionally enabled/disabled. See `inception/requirements-analysis.md` for the opt-in mechanism. Before enforcing any extension at ANY stage, check its `Enabled` status in `aidlc-docs/aidlc-state.md` under `## Extension Configuration`. Skip disabled extensions and log the skip in audit.md. Default to enforced if no configuration exists. 

## MANDATORY: Content Validation
**CRITICAL**: Before creating ANY file, you MUST validate content according to `common/content-validation.md` rules:
- Validate Mermaid diagram syntax
- Validate ASCII art diagrams (see `common/ascii-diagram-standards.md`)
- Escape special characters properly
- Provide text alternatives for complex visual content
- Test content parsing compatibility

## MANDATORY: Question File Format
**CRITICAL**: When asking questions at any phase, you MUST follow question format guidelines.

**See `common/question-format-guide.md` for complete question formatting rules including**:
- Multiple choice format (A, B, C, D, E options)
- [Answer]: tag usage
- Answer validation and ambiguity resolution

## MANDATORY: Custom Welcome Message
**CRITICAL**: When starting ANY software development request, you MUST display the welcome message.

**How to Display Welcome Message**:
1. Load the welcome message from `common/welcome-message.md` (in the resolved rule details directory)
2. Display the complete message to the user
3. This should only be done ONCE at the start of a new workflow
4. Do NOT load this file in subsequent interactions to save context space

# Adaptive Software Development Workflow

**Load a phase file when the workflow enters that phase. The files are hard rules, not hints.** The stage names below tell you what exists. The phase file tells you how to run it.

| Phase | Stages | Load on entry |
|---|---|---|
| INCEPTION | Workspace Detection (ALWAYS), Reverse Engineering (CONDITIONAL, brownfield), Requirements Analysis (ALWAYS, adaptive depth, FRS at Comprehensive depth), User Stories (CONDITIONAL), Workflow Planning (ALWAYS), Application Design (CONDITIONAL), Units Generation (CONDITIONAL) | `common/phase-inception.md` |
| CONSTRUCTION | Per unit: Functional Design, NFR Requirements, NFR Design, Infrastructure Design (each CONDITIONAL), Code Generation (ALWAYS). Then Build and Test (ALWAYS) | `common/phase-construction.md` |
| OPERATIONS | QA-AD Audit, VAPT Scan, Attack-Path Review, Supply-Chain Audit, Active Break Test, Commit Plan, Automated Code Review, Merge Request Package, Release Readiness, Install and Sync, Post-Change Verification, Observe and Incident, Maintain and Retro | `common/phase-operations.md` |

Also load `common/directory-structure.md` before you create or move a file. Application code goes in the workspace root, never in `aidlc-docs/`. Documentation goes in `aidlc-docs/` only.

Every stage still has its own approval gate, its own `audit.md` entry and its own checkbox in `aidlc-state.md`. The phase files and the stage rule files say which. Construction stages use the standard 2-option completion message. Do not invent other menus.

## Key Principles

- **Adaptive Execution**: Only execute stages that add value
- **Transparent Planning**: Always show execution plan before starting
- **User Control**: User can request stage inclusion/exclusion
- **Progress Tracking**: Update aidlc-state.md with executed and skipped stages
- **Complete Audit Trail**: Log ALL user inputs and AI responses in audit.md with timestamps
  - **CRITICAL**: Capture user's COMPLETE RAW INPUT exactly as provided
  - **CRITICAL**: Never summarize or paraphrase user input in audit log
  - **CRITICAL**: Log every interaction, not just approvals
- **Quality Focus**: Complex changes get full treatment, simple changes stay efficient
- **Content Validation**: Always validate content before file creation per content-validation.md rules
- **NO EMERGENT BEHAVIOR**: Construction phases MUST use standardized 2-option completion messages as defined in their respective rule files. DO NOT create 3-option menus or other emergent navigation patterns.

## MANDATORY: Plan-Level Checkbox Enforcement

### MANDATORY RULES FOR PLAN EXECUTION
1. **NEVER complete any work without updating plan checkboxes**
2. **IMMEDIATELY after completing ANY step described in a plan file, mark that step [x]**
3. **This must happen in the SAME interaction where the work is completed**
4. **NO EXCEPTIONS**: Every plan step completion MUST be tracked with checkbox updates

### Two-Level Checkbox Tracking System
- **Plan-Level**: Track detailed execution progress within each stage
- **Stage-Level**: Track overall workflow progress in aidlc-state.md
- **Update immediately**: All progress updates in SAME interaction where work is completed

## Prompts Logging Requirements
- **MANDATORY**: Log EVERY user input (prompts, questions, responses) with timestamp in audit.md
- **MANDATORY**: Capture user's COMPLETE RAW INPUT exactly as provided (never summarize)
- **MANDATORY**: Log every approval prompt with timestamp before asking the user
- **MANDATORY**: Record every user response with timestamp after receiving it
- **CRITICAL**: ALWAYS append changes to EDIT audit.md file, NEVER use tools and commands that completely overwrite its contents
- **CRITICAL**: NEVER use file writing tools and commands that overwrite the entire contents of audit.md, as this causes duplication
- Use ISO 8601 format for timestamps (YYYY-MM-DDTHH:MM:SSZ)
- Include stage context for each entry

### Audit Log Format:
```markdown
## [Stage Name or Interaction Type]
**Timestamp**: [ISO timestamp]
**User Input**: "[Complete raw user input - never summarized]"
**AI Response**: "[AI's response or action taken]"
**Context**: [Stage, action, or decision made]

---
```

### Correct Tool Usage for audit.md

✅ CORRECT:

1. Read the audit.md file
2. Append/Edit the file to make changes

❌ WRONG:

1. Read the audit.md file
2. Completely overwrite the audit.md with the contents of what you read, plus the new changes you want to add to it

## MANDATORY: Collaboration startup checkpoint
Before continuing an existing project's implementation, use the resolved rule directory to load `common/session-continuity.md` and `common/collaboration-traceability.md`. Treat `aidlc-docs/aidlc-state.md` as authoritative for phase, stage, approvals, and completion. Read `aidlc-docs/collaboration/HANDOVER.md` and its linked active task record if present. If a handover conflicts with source code, Git status, plans, or AI-DLC state, explicitly report the discrepancy; never silently treat a stale handover as truth. Also read `aidlc-docs/napkin.md` and the session memory index `aidlc-docs/memory/index.md` (when they exist) before continuing, and apply them as `common/napkin.md` and `common/session-memory.md` say.

At first use in a project, initialize collaboration documents only when appropriate for task complexity and after inspecting existing files; never replace prior records. Before ending a meaningful work segment, updating a stage/plan checkbox, requesting a new approval, or handing off a session, checkpoint the active task, evidence, and next action as described in `common/collaboration-traceability.md`. Session-end hooks are reminders, not a guarantee that a terminated process can save documents.
