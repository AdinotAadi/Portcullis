# Execution Plan: Linter lookup (ADV-1) and trace check

## Detailed Analysis Summary
- **Scope:** Brownfield. Two scripts, two rule or template files and the CHANGELOG. One unit of work.
- **Risk level:** Low. A revert undoes the change.
- **Impact:** The STE check loses an unused override. The trace check gets two rules, so its fatal count can only go down for documents that use them.
- **Callers:** `aidlc_ste_check.py` is called by the rules, the hook self-test and Build and Test. `aidlc_trace_check.py` is called by Build and Test and the hook self-test. Nothing parses their output.
- **Governance:** G0 Deviation (no ticket), G1 not applicable, G2 Deviation, G3 and G4 not applicable.

## Depth Matrix
Depth is **Standard**, as in the first change. The same rows run. They are test-first, blast radius (planned set), traceability, the minimal-code ladder `full`, QA-AD (full first pass, 2 shards), VAPT (code pass), STE, napkin and memory evidence. As-built docs and packet-only discipline are skipped (no as-built map, tests written by the same session). Install and Sync and Post-Change Verification run. Observe and Incident is N/A (nothing deployed). Release Readiness and the Merge Request Package are N/A (not customer-reachable, direct merge).

## Workflow Visualization

### Inception phase

```mermaid
flowchart LR
    WD["Workspace Detection DONE"] --> RA["Requirements IN PROGRESS"]
    RA --> WP["Workflow Planning IN PROGRESS"]
    WP --> US["User Stories SKIP"]
    WP --> AD["Application Design SKIP"]
    WP --> UG["Units Generation SKIP"]
```

Text alternative: Workspace Detection is done. Requirements and Workflow Planning are in progress. User Stories, Application Design and Units Generation are skipped.

### Construction phase

```mermaid
flowchart LR
    DS["Design stages SKIP"] --> CG["Code Generation EXECUTE"]
    CG --> BT["Build and Test EXECUTE"]
```

Text alternative: The four design stages are skipped. Code Generation runs, then Build and Test.

### Operations phase

```mermaid
flowchart LR
    QA["QA-AD Audit EXECUTE"] --> VP["VAPT Scan EXECUTE"]
    VP --> CP["Commit Plan EXECUTE"]
    CP --> CR["Code Review EXECUTE"]
    CR --> IS["Install and Sync EXECUTE"]
    IS --> PV["Post-Change Verification EXECUTE"]
    PV --> MT["Maintain and Retro EXECUTE"]
```

Text alternative: QA-AD, VAPT, Commit Plan and Code Review run in this order. Then Install and Sync, Post-Change Verification and Maintain and Retro run. The Merge Request Package, Release Readiness and Observe and Incident are N/A.

## Phases to Execute

### Inception phase
- [x] Workspace Detection (evidence: repository known, branch fix/aidlc-adv1-trace-check)
- [x] Reverse Engineering (skipped: no application code)
- [x] Requirements Analysis (approved 2026-12-05)
- [x] User Stories (skipped: developer tooling change)
- [x] Workflow Planning (approved 2026-12-05)
- [x] Application Design (skipped: no new component)
- [x] Units Generation (skipped: one unit)

### Construction phase
- [x] Functional Design, NFR Requirements, NFR Design, Infrastructure Design (skipped: no new design, limits are in NFR-1 to NFR-4)
- [ ] Code Generation (EXECUTE)
- [ ] Build and Test (EXECUTE)

### Operations phase
- [ ] QA-AD Audit, VAPT Scan, Commit Plan, Automated Code Review (EXECUTE)
- [x] Merge Request Package (N/A: the user merges directly)
- [x] Release Readiness (N/A: not customer-reachable)
- [ ] Install and Sync, Post-Change Verification, Maintain and Retro (EXECUTE)
- [x] Observe and Incident (N/A: nothing is deployed)

## Planned commits
1. `fix(aidlc): stop the STE check from reading the linter path from the environment` (script, self-test).
2. `fix(aidlc): count only requirements and accept inspection in the trace check` (script, self-test, rule text, template). One logical change for the trace check.
3. `docs(aidlc): record harness version 1.5.3 in the changelog`.

## Success Criteria
AC-1 to AC-8 pass with evidence. All self-tests and the hook self-test pass. The trace check on the documents of this change reports no fatal row for the AC ids or for the inspected requirements.

## Current Status
- **Current Stage**: Code Generation Part 1 (plan)
- **Next Stage**: Code Generation, Part 1 (plan and test spec)
