# Execution Plan: STE check in a project with no commit

## Detailed Analysis Summary

### Transformation Scope
Brownfield. The repository holds rules and scripts, and no application code. The change has one unit of work.

### Change Impact Assessment
- **User-facing:** The output of `aidlc_ste_check.py --changed` changes in a project with no commit. The harness repository itself does not change (it has commits).
- **Structural:** None. No new component.
- **Data model:** None.
- **Operations:** The user-level copy in `~/.claude` needs a new install after the merge.
- **No-go:** No change to the vendored linter.

### Component Relationships
- `scripts/aidlc_ste_check.py` is the only code that changes.
- Two rule files change: `common/simplified-technical-english.md` and `operations/reviewer-discipline.md`.
- `scripts/aidlc_hook_selftest.py` runs the self-test of the script, so it is the proven caller.

### Risk Assessment
- **Risk level:** Low.
- **Rollback:** Revert the commit. The change touches only a local check script.
- **Main risk:** A project folder named `scripts/` with Markdown files is skipped until its first commit. The user accepted this (answer A to question 2).
- **Testing complexity:** Low. The self-test of the script builds temporary repositories.

## Release Governance Check
- G0: Deviation (no ticket, standing user exception). G1: not applicable. G2: Deviation. G3 and G4: not applicable (not customer-reachable).
- No backport, migration or On-Prem health check applies.

## Depth Matrix
Depth is **Standard**.

| Capability | Decision |
|---|---|
| Project profile | Run (read, version 1.5.1) |
| Decisions register and glossary | Run (one entry only if a decision is new) |
| Artifact templates | Run (plan, test spec, review findings) |
| Known-debt ledger | Run (no entry expected) |
| Test-first | Run (new self-test cases fail before the code change) |
| Blast radius | Run (planned set only) |
| Traceability | Run (FR-1 to FR-7 to tests) |
| Suites, triage, honest coverage | Run |
| Packet-only discipline | Skip: tests are written by the same session, no separate packet |
| As-built docs | Skip: no as-built map exists for this repository |
| Gate policy | GP-1 to GP-3 (the user passes every gate) |
| QA-AD Audit | Run: full first pass on `aidlc_ste_check.py` |
| VAPT Scan | Run: code pass on the diff. No design pass (no security surface added) |
| Simplified Technical English | Run |
| Context condensing | When the context condenses |
| Napkin | Run (evidenced) |
| Session memory | Run (notes at stage end) |
| Minimal-code ladder | `full` |
| Reviewer discipline | Run |
| Second look (`common/confirm-checks.md`) | Critical and High only |
| Install and Sync | Run: the user-level install needs an update |
| Post-Change Verification | Run: hook self-test and a no-commit scenario |
| Observe and Incident | N/A: nothing is deployed |
| Maintain and Retro | Run |

## Workflow Visualization

### Inception phase

```mermaid
flowchart LR
    WD["Workspace Detection DONE"] --> RA["Requirements DONE"]
    RA --> US["User Stories SKIP"]
    RA --> WP["Workflow Planning IN PROGRESS"]
    WP --> AD["Application Design SKIP"]
    WP --> UG["Units Generation SKIP"]
```

Text alternative: Workspace Detection and Requirements Analysis are done. Workflow Planning is in progress. User Stories, Application Design and Units Generation are skipped.

### Construction phase

```mermaid
flowchart LR
    FD["Functional Design SKIP"] --> NR["NFR Requirements SKIP"]
    NR --> ND["NFR Design SKIP"]
    ND --> ID["Infrastructure Design SKIP"]
    ID --> CG["Code Generation EXECUTE"]
    CG --> BT["Build and Test EXECUTE"]
```

Text alternative: The four design stages are skipped. Code Generation runs, then Build and Test.

### Operations phase

```mermaid
flowchart LR
    QA["QA-AD Audit EXECUTE"] --> VP["VAPT Scan EXECUTE"]
    VP --> CP["Commit Plan EXECUTE"]
    CP --> CR["Code Review EXECUTE"]
    CR --> MR["Merge Request Package N/A"]
    MR --> RR["Release Readiness N/A"]
    RR --> IS["Install and Sync EXECUTE"]
    IS --> PV["Post-Change Verification EXECUTE"]
    PV --> OB["Observe and Incident N/A"]
    OB --> MT["Maintain and Retro EXECUTE"]
```

Text alternative: QA-AD, VAPT, Commit Plan and Code Review run in this order. The Merge Request Package and Release Readiness are N/A. Install and Sync, Post-Change Verification and Maintain and Retro run. Observe and Incident is N/A.

## Phases to Execute

### Inception phase
- [x] Workspace Detection (evidence: approved 2026-12-05, repository already known)
- [x] Reverse Engineering (skipped: no application code)
- [x] Requirements Analysis (approved 2026-12-05)
- [x] User Stories (skipped: developer tooling change, no user workflow)
- [x] Workflow Planning (approved 2026-12-05)
- [x] Application Design (skipped: no new component)
- [x] Units Generation (skipped: one unit)

### Construction phase
- [x] Functional Design (skipped: no new business logic)
- [x] NFR Requirements (skipped: limits are in the requirements, NFR-1 to NFR-4)
- [x] NFR Design (skipped: NFR Requirements skipped)
- [x] Infrastructure Design (skipped: no infrastructure)
- [ ] Code Generation (EXECUTE: test-first, ladder `full`)
- [ ] Build and Test (EXECUTE)

### Operations phase
- [ ] QA-AD Audit (EXECUTE)
- [ ] VAPT Scan (EXECUTE: code pass)
- [ ] Commit Plan (EXECUTE: two commits, see below)
- [ ] Automated Code Review (EXECUTE, locally)
- [x] Merge Request Package (N/A: the user chooses the route, no MR is planned unless the user asks)
- [x] Release Readiness (N/A: not customer-reachable)
- [ ] Install and Sync (EXECUTE: the user runs the install script)
- [ ] Post-Change Verification (EXECUTE)
- [x] Observe and Incident (N/A: nothing is deployed)
- [ ] Maintain and Retro (EXECUTE)

## Planned commits
1. `fix(aidlc): skip harness files in the STE check when no commit exists` (script, self-test, rule text step 3, CHANGELOG 1.5.2).
2. `fix(aidlc): list the reviewer discipline rules in order` (RD-9 and RD-10, own commit per answer 4A).

## Success Criteria
- AC-1 to AC-7 of the requirements pass with evidence.
- The self-test and the hook self-test end ALL OK.
- `aidlc_context_check.py close` and the STE check pass before the Build and Test approval.

## Current Status
- **Lifecycle Phase**: INCEPTION
- **Current Stage**: Code Generation Part 1 (plan)
- **Next Stage**: Code Generation, Part 1 (plan)
