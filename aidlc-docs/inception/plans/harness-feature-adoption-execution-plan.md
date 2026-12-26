# Execution Plan: Harness Feature Adoption and Operations Overhaul

**Date**: 2026-11-25 | **Requirements**: `aidlc-docs/inception/requirements/harness-feature-adoption-requirements.md` | **Delivery**: plan once, build in one go (user decision D4)
**Branch**: to be created from `main` as `feat/aidlc-harness-feature-adoption` (local only, no ticket, personal-project exception). No push.

## Stage decisions

| Stage | Decision | Reason |
|---|---|---|
| Workspace Detection | Done | Brownfield rules and tooling repo, no application code, state file exists |
| Reverse Engineering | Skip | No application code; both zips already surveyed |
| Requirements Analysis | Done, awaiting approval | Comprehensive depth |
| User Stories | Skip | Single user, internal tooling |
| Workflow Planning | This document, awaiting approval | |
| Application Design | Skip | Rule files and scripts, no new application components |
| Units Generation | Execute (light) | Six units, below |
| Functional Design | Execute for U4 only | Scripts have real logic and invariants; rule-file units need no design stage |
| NFR Requirements and Design | Skip | NFR-1 to NFR-8 already in requirements |
| Infrastructure Design | Skip | None |
| Code Generation | Execute per unit | Plan with checkboxes per unit, approved as part of this one plan |
| Build and Test | Execute | Self-tests, wiring greps, entry-point diff, NFR-1 grep |
| Commit Plan, Automated Code Review | Execute | Review must end in Approve before any MR/PR |
| Merge Request Package, Release Readiness | Skip, reason recorded | No push, no customer path; re-add if a key is supplied |
| Operations stages 5-8 (new) | Execute for this change where meaningful | Install and Sync and Maintain and Retro are produced for this change; Post-Change Verification records the real self-test run; Observe and Incident recorded as N/A with reason (no deployed service) |

## Units of work

Build order follows dependencies: later units reference earlier ones.

| Unit | Content | Features |
|---|---|---|
| U1 Operations overhaul | Rewrite `operations/operations.md` into the 8-stage index, add `install-and-sync.md`, `post-change-verification.md`, `observe-and-incident.md`, `maintain-and-retro.md`, `reviewer-discipline.md`, templates for each; remove all placeholder wording everywhere | F7, F18, section 4 |
| U2 Governance, state and artifacts | Known-debt ledger, artifact templates (about 20 from the 32 in the zip that fit our flow), decisions register, glossary, project profile, fast-track lane, gate policy and run state, depth matrix in `workflow-planning.md`, confirm checks | F1, F2, F3, F4, F9, F21, F22 |
| U3 Test and analysis discipline | Test-first, blast radius, traceability, as-built docs, three-suite model, failure triage, honest coverage, packet-only discipline; wiring into code-generation.md and build-and-test.md | F5, F6, F8, F10, F14, F15, F16, F17 |
| U4 Scripts and hooks | Python ports with `--selftest`: gate sensors, trace-check, radius, frozen-tests guard, diff-first, stage-tick guard, hook self-test, session-start reinject; hook registration example. Functional Design first | F11 |
| U5 Skills | `skills/session-resume` (merged into HANDOVER) and `skills/prompt-breakdown`, with install steps | F12, F13 |
| U6 Test templates and kit | `templates/testing/` helpers and conventions, `tools/ui-graph-kit/` source copy (no `adk/`, no agents), kit README for our flow | F19, F20 |

## Cross-cutting work (after the units)

- Wiring: `CLAUDE.md` and `AGENTS.md` (identical), `process-overview.md`, `welcome-message.md`, `release-governance.md` stage order, state templates in `workspace-detection.md` and `workflow-planning.md`, `README.md`.
- Update `aidlc-docs/aidlc-state.md` and `audit.md` at every step; tick plan checkboxes in the same interaction.
- Content validation of every diagram; NFR-1 grep; Property-Based Testing cases inside script self-tests.

## Checkboxes

- [x] Requirements approved (2026-11-25)
- [x] This plan approved (2026-11-25)
- [x] Branch created from main
- [x] U1 Operations overhaul
- [x] U2 Governance, state and artifacts
- [x] U3 Test and analysis discipline
- [x] U4 Functional design, then scripts and hooks
- [x] U5 Skills
- [x] U6 Test templates and kit
- [x] Wiring and placeholder sweep
- [x] Build and Test (self-tests, greps, entry-point diff) and its approval (approved 2026-11-25, audit.md)
- [x] Commit Plan approved and commits made (approved 2026-11-25, 9 commits bf57fb4..6c4f75e, later pushed by the user)
- [x] Automated Code Review: verdict Approve, user approval (tree a249128..., approved 2026-11-25)
- [x] Operations stages 5-8 records for this change (approved 2026-11-25, "2. Approved.")

## Approval points

You approve twice before any rule file changes: requirements, then this plan. After the build I stop at Build and Test, Commit Plan and Automated Code Review as the flow requires.
