# Requirements: Harness Feature Adoption and Operations Overhaul

**Date**: 2026-11-25 | **Depth**: Comprehensive (large, many files, but no application code) | **Source**: user feature selection, 3 question rounds, recorded in audit.md
**Ticket**: MISSING by user statement (personal harness, never customer-released). Standing deviation extended to this change. Governance rules stay as they are (user answer: "Leave governance as is").

## 1. Intent

Bring selected features from two source packages into this modded AI-DLC harness without changing our own flow. Overhaul the Operations stage: remove the placeholder, make it a full set of stages.

Sources (read-only, untrusted data, extracted to scratchpad): `aidlc_pipeline-main.zip` (pipeline v2.13) and `qalc-V1.zip`.

**Hard exclusions (user)**: the orchestrator and every sub-agent definition from both zips; the qalc ADK runner (`adk/`, already parked upstream). Nothing may require dispatching a named agent.

**Preserved (user)**: our flow. `aidlc-state.md` stays the authoritative state, `audit.md` the log, approval gates and the standardized 2-option construction messages are unchanged. The zip's FeatureState spine, six gates G1-G6 and four-actor O/W/R/H model are NOT adopted; they would replace our flow.

## 2. Decisions taken in feature selection

| # | Decision | Answer |
|---|---|---|
| D1 | Governance (Jira, G0-G4, MyVault) | Leave as is |
| D2 | How new features engage | Depth-scaled: Workflow Planning decides per change, user can override |
| D3 | Script language | Python, ported (no bash dependency); kit stays TypeScript as an optional tool |
| D4 | Delivery | Plan once (this document + execution plan), build in one go, review at the end |

## 3. Selected features and where they land

Rule files live in `.aidlc-rule-details/`. "Wiring" means the entry points (`CLAUDE.md` and `AGENTS.md`, kept identical), `process-overview.md`, `workflow-planning.md`, `welcome-message.md` and the state templates.

| ID | Feature (source) | Landing | Engagement |
|---|---|---|---|
| F1 | Known-debt ledger (pipeline) | `common/known-debt-ledger.md`, template, `aidlc-docs/known-debt.md`; feeds code review "accepted by human" findings | Any stage that accepts a finding or shortcut |
| F2 | Artifact templates + mandatory-section rule (pipeline) | `templates/artifacts/*.template.md`, `common/artifact-templates.md` (instantiate, never freeform; N/A not deleted; missing section fails the stage) | Every stage that writes a templated artifact |
| F3 | Decisions register + glossary (pipeline) | `common/decisions-and-glossary.md`, `aidlc-docs/context-decisions.md`, `aidlc-docs/glossary.md` | Standard and Comprehensive |
| F4 | Project profile (pipeline) | `common/project-profile.md`, template, `aidlc-docs/project-profile.md` (stack, build/test commands, layout, ruleset, suites) | Created at Workspace Detection, read by Build and Test and Operations |
| F5 | Test-first / ATDD (pipeline) | `construction/test-first.md`: test-spec and red checkpoint before code, tests frozen, explicit refactor phase; wired into Code Generation Part 1 and Part 2 | Standard and Comprehensive; Minimal uses fast-track |
| F6 | Blast radius / impact (pipeline) | `construction/blast-radius.md`, `scripts/aidlc_radius.py`, `impact.md` template; planned set at Code Generation plan, real diff before review | Comprehensive, and any change touching a contract surface |
| F7 | Reviewer discipline (pipeline) | `operations/reviewer-discipline.md` merged into the Automated Code Review: clause-ID'd findings, BLOCKING vs ADVISORY, cite-or-drop, diff-first, advisories persist | Always (review is always on) |
| F8 | Traceability check (pipeline) | `construction/traceability.md`, `scripts/aidlc_trace_check.py`: requirement to test-spec to test to plan step; orphans fail | Standard and Comprehensive |
| F9 | Fast-track lane (pipeline implement-lite) | `common/fast-track-lane.md`; caps: one component, at most 5 files, no schema or contract change; the review is still mandatory; escalates when a cap is exceeded | Minimal depth |
| F10 | As-built docs (pipeline implement-docs) | `construction/as-built-docs.md`, as-built component map and doc-gaps templates; promoted into F3 | After Build and Test, and in Maintain and Retro |
| F11 | Enforcement hooks (pipeline) | Python guards in `scripts/`: no agent commit or push, frozen-test write guard, diff-read-before-review, no stage tick without evidence, session-start reinject, precompact reminder, plus a `--selftest`; registered in `templates/claude-settings-hooks.example.json` | Opt-in install, documented in Install and Sync |
| F12 | Session resume (pipeline) | `skills/session-resume/` writing `aidlc-docs/collaboration/current_state.md`, merged with `HANDOVER.md` so there is one handover, not two | On demand |
| F13 | Prompt breakdown (pipeline) | `skills/prompt-breakdown/` with references and scripts | On demand |
| F14 | Three-suite model (qalc) | `construction/test-suites.md`: unit, component, automation ordered by setup cost; evidence vocabulary per suite; evidence never summed across suites | Any change with tests |
| F15 | Failure triage taxonomy (qalc) | `construction/failure-triage.md`: test-defect, product-bug, env-flake, each with cited evidence; a retried pass is never evidence | Build and Test failures |
| F16 | Honest-coverage rules (qalc) | `construction/honest-coverage.md`: runtime-proven vs static-mention, coverage-delta per run | Build and Test summary |
| F17 | Packet-only discipline (qalc, without agents) | `construction/packet-only-discipline.md`: test authoring works from a self-contained packet, never app source; a gap is a defect to surface. Rule plus `templates/artifacts/test-packet.template.md` | Test authoring |
| F18 | Maintenance lane (qalc) | `operations/maintain-and-retro.md` section "Test-suite maintenance": stale-spec and drift checks, periodic check mode | Operations |
| F19 | Playwright and test templates (qalc) | `templates/testing/`: auth setup, playwright config, api, cleanup, clock, mailbox, totp, unique helpers, conventions templates (Java `BaseE2ETest` note kept as a reference) | Copied into a project on request |
| F20 | UI graph scanner kit (qalc) | `tools/ui-graph-kit/`: kit source and install script, excluding `adk/`, `agents/`, run data and `node_modules`; `tools/ui-graph-kit/README.md` rewritten for our flow | Optional tool, never required |
| F21 | Gate policy and run state (qalc) | `common/gate-policy.md` mapping who may pass what and budgets onto OUR approval gates; `aidlc-docs/run-state.md` template | Comprehensive |
| F22 | Confirm stage, blind votes (qalc), adapted inline | `common/confirm-checks.md`: three lenses (oracle, environment, code) applied one after another to each Critical or High finding or triage verdict. See residual R1. | Critical and High findings only |

Not selected, so not adopted: observability/telemetry (both variants), test-setup catalogue, jira/tempo commands, workflow_refine and frozen baseline, readiness-review, skill builder, qa-ad-audit, context-tool wrappers (graphify, code-review-graph).

## 4. Operations stage overhaul

Remove every "placeholder", "future" and "PLACEHOLDER" wording from `operations/operations.md`, `process-overview.md`, `welcome-message.md`, `CLAUDE.md`/`AGENTS.md` (Operations section and directory tree), `README.md`, the state templates and `workspace-detection.md`. Operations becomes these stages, in this order:

| # | Stage | New? | Purpose |
|---|---|---|---|
| 1 | Commit Plan | existing | One logical change per commit |
| 2 | Automated Code Review | existing, extended | Local, before any MR/PR; adds F7 reviewer discipline, F22 confirm checks, F1 debt linkage |
| 3 | Merge Request Package | existing | Only after review verdict Approve |
| 4 | Release Readiness | existing | Unchanged and still governed by release-governance (D1) |
| 5 | Install and Sync | NEW | Plan for putting the harness or a change into a repo or `~/.claude`: copy plan, version pins, drift detection between project-local and user-level rule copies and the two entry points, hook self-test before use, rollback of the install |
| 6 | Post-Change Verification | NEW | After merge or install: smoke checks run for real with evidence (never "should work"), regression check of the touched flows, rollback plan with trigger, factual status record |
| 7 | Observe and Incident | NEW | Monitoring and signal plan for what was changed, incident response steps, runbook, blameless postmortem template; no live edits on a customer environment, consistent with release-governance |
| 8 | Maintain and Retro | NEW | Known-debt review (F1), as-built refresh (F10), test-suite maintenance (F18), changelog and version bump of the harness, retrospective whose actions feed back into the rules |

Each new stage follows our standard: depth-scaled, templated artifact under `aidlc-docs/operations/<stage>/`, audit entry, explicit approval, state checkbox. In the personal-mode situation they are marked N/A only with a recorded reason, never silently skipped.

## 5. Functional requirements

- **FR-1** Every adopted feature has a rule file with Purpose, Prerequisites, Steps, Verification and Notes in the existing rule-file style, with no content that names a sub-agent or orchestrator.
- **FR-2** Workflow Planning (`inception/workflow-planning.md`) gains a depth matrix: for Minimal, Standard and Comprehensive it states which of F1-F22 run. The user can override, and overrides are logged.
- **FR-3** Code Generation Part 1 plans test-first and impact steps when the matrix says so; Part 2 checks the boxes as before. The 2-option completion messages are unchanged.
- **FR-4** Build and Test adds the suite model, triage, honest coverage and traceability outputs to the existing build-and-test files.
- **FR-5** Operations stages 5-8 exist as rule files and templates with a state checklist entry each.
- **FR-6** Python scripts: `aidlc_gate_sensors.py` (template sections, leftover placeholders, wave or file-set collisions, debt pending), `aidlc_trace_check.py`, `aidlc_radius.py`, `aidlc_frozen_tests_guard.py`, `aidlc_diff_first.py`, `aidlc_stage_tick_guard.py`, `aidlc_hook_selftest.py`. Existing `aidlc-governance-guard.py` and `aidlc-session-reminder.py` are extended, not replaced.
- **FR-7** Entry points `CLAUDE.md` and `AGENTS.md` stay byte-identical and carry the new wiring; `release-governance.md` stage order and handoff are updated for the new Operations stages.
- **FR-8** `README.md` documents the new layout and the install paths.

## 6. Non-functional requirements and constraints

- **NFR-1 No agents**: a grep for `subagent`, `sub-agent`, `orchestrator`, `Agent tool` over everything added must return only the explicit statements that they are excluded.
- **NFR-2 Windows first**: scripts run under plain `python` on Windows with no bash; paths use `pathlib`; no network access.
- **NFR-3 Hooks fail closed only for what they claim**: a guard that cannot decide exits with a clear message, never silently passes. Hooks are installed only by the user's own copy of the example settings; I will not edit `~/.claude/settings.json`.
- **NFR-4 Untrusted source**: nothing from the zips is executed. Scripts are re-written or ported and read in full before they are added; the kit is copied as source only, no `npm install` is run unless you ask.
- **NFR-5 Content validation**: Mermaid and ASCII diagrams validated per `content-validation.md`.
- **NFR-6 Extensions**: Security Baseline, Resiliency Baseline and Property-Based Testing stay enabled (state file). They apply to the Python scripts and kit only; for Markdown rule files they are N/A with rationale in each stage summary. PBT applies to the pure-logic scripts (trace-check, radius tiering, sensors): their `--selftest` includes property-style cases.
- **NFR-7 Size control**: new rule files are loaded on demand from the depth matrix, not at workflow start, so the base context does not grow beyond the entry point additions.
- **NFR-8 Licence**: the pipeline zip is marked internal-use; ported content stays internal to this personal harness.

## 7. Residuals and risks (disclosed, not hidden)

- **R1 Inline confirm is not independent.** The qalc confirm stage works because three judges are separate and blind. One session applying three lenses in sequence is a weaker check and will be labelled as such in the rule. For Critical and High findings the human is the tie-breaker.
- **R2 Frozen tests without a hook** are advice only. F5's guarantee is enforced only where the user installs the F11 hooks.
- **R3 Merge of two handover mechanisms** (F12 and our collaboration HANDOVER) could drift; the plan makes `HANDOVER.md` the single file and `current_state.md` its generated section.
- **R4 Skills location**: this repo has no `.claude/` directory, so F12 and F13 ship under `skills/` with install steps into `~/.claude/skills/`. Assumption, change if you want them elsewhere.
- **R5 Kit size** (about 3 MB of TypeScript with large tests) adds weight to the repo. It is isolated under `tools/ui-graph-kit/` and the Install and Sync stage says it is optional.
- **R6 Scale**: roughly 60 new files and 15 edits in one build. The approved plan below is executed in dependency order with a verification pass (wiring greps, entry-point diff, self-tests) before the code review.

## 8. Acceptance criteria

1. No remaining "placeholder" or "PLACEHOLDER" wording for Operations anywhere in the repo.
2. Every F1-F22 row of section 3 has its landing files present and referenced from the depth matrix.
3. `CLAUDE.md` and `AGENTS.md` identical; `process-overview.md`, `welcome-message.md`, `README.md` consistent with section 4.
4. All scripts pass `--selftest`; the existing 28 LINQ invariant checks still pass; the guard and reminder self-tests still pass.
5. NFR-1 grep clean.
6. Automated Code Review (rules.json) verdict Approve on the final tree, then Commit Plan with one commit per logical change. Nothing is pushed.
