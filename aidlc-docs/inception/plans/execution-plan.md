# Execution Plan: LINQ Query Ruleset

## Detailed Analysis Summary

### Transformation Scope
- **Transformation Type**: Single component (the AI-DLC rules repository). No application code.
- **Primary Changes**: one new rule file, `.aidlc-rule-details/common/linq-query-rules.md`, plus short wiring edits in existing rule and entrypoint files.
- **Related Components**: `CLAUDE.md` and `AGENTS.md` (kept identical), `inception/workspace-detection.md`, `construction/code-generation.md`, `construction/build-and-test.md`, `construction/nfr-requirements.md`, `construction/nfr-design.md`, `operations/operations.md`, `README.md`. Untouched on purpose: `operations/rules.json` (mirrors the live pipeline), the hook scripts.

### Change Impact Assessment
- **User-facing changes**: No. Personal workflow, no end users.
- **Structural changes**: No. No new stages; existing stages gain a conditional reference.
- **Data model changes**: No.
- **API changes**: No.
- **NFR impact**: Yes, indirect: the rules steer future query code toward better performance, robustness and safety. Accuracy of the rules is the main quality driver.

### Component Relationships
- **Primary component**: `common/linq-query-rules.md` (new).
- **Referencing components**: the stage files and entrypoints listed above, which point to the primary component and never copy its content.
- **Dependent behaviour**: any future C# / .NET / EF Core workflow. Rules load only when such code is present (D1).
- **Change type / priority**: primary Major (new file), referencing files Minor, all Important.

### Risk Assessment
- **Risk Level**: Low for the repository (documentation, local branch, nothing pushed). The real risk is that an inaccurate rule misleads later code generation; it is mitigated by NFR-1 and NFR-2 (examples compiled and generated SQL checked).
- **Rollback Complexity**: Easy (delete the branch or revert the uncommitted files).
- **Testing Complexity**: Moderate (a scratch project outside the repo to compile examples and inspect SQL).

## Governance Check (Gates G0 to G2)
- G0 Deviation: no ticket; user-stated personal workflow; branch `feature/linq-query-rules` is a user-directed exception; local only; the model leaves changes uncommitted (F3=C).
- G1 Pass (N/A, non-fix change).
- The generic "plan must include" items of `inception/workflow-planning.md` Step 2.5 are handled as follows: ticket-keyed branch = deviation (above); backport, migration, upgrade and fresh-install steps = not applicable (documentation only); pre-deployment health check = not applicable (not On-Prem); Release Readiness stage = skipped, because the change cannot reach a customer. This departs from the literal Step 2.5 text and rests on the user's recorded statement. If a ticket key is supplied later, Merge Request Package, Automated Code Review and Release Readiness are added back.

## Workflow Visualization

```mermaid
flowchart TD
    Start(["User Request"])

    subgraph INCEPTION["INCEPTION PHASE"]
        WD["Workspace Detection<br/><b>COMPLETED</b>"]
        RE["Reverse Engineering<br/><b>SKIP</b>"]
        RA["Requirements Analysis<br/><b>COMPLETED</b>"]
        US["User Stories<br/><b>SKIP</b>"]
        WP["Workflow Planning<br/><b>IN PROGRESS</b>"]
        AD["Application Design<br/><b>SKIP</b>"]
        UG["Units Generation<br/><b>SKIP</b>"]
    end

    subgraph CONSTRUCTION["CONSTRUCTION PHASE"]
        FD["Functional Design<br/><b>EXECUTE</b>"]
        NFRA["NFR Requirements<br/><b>SKIP</b>"]
        NFRD["NFR Design<br/><b>SKIP</b>"]
        ID["Infrastructure Design<br/><b>SKIP</b>"]
        CG["Code Generation<br/>(Planning + Generation)<br/><b>EXECUTE</b>"]
        BT["Build and Test<br/><b>EXECUTE</b>"]
    end

    subgraph OPERATIONS["OPERATIONS PHASE"]
        MR["Merge Request Package<br/><b>SKIP</b>"]
        CR["Automated Code Review<br/><b>SKIP</b>"]
        RR["Release Readiness<br/><b>SKIP</b>"]
        OPS["Operations<br/><b>PLACEHOLDER</b>"]
    end

    Start --> WD
    WD --> RA
    RA --> WP
    WP --> FD
    FD --> CG
    CG --> BT
    BT --> End(["Complete"])

    style WD fill:#4CAF50,stroke:#1B5E20,stroke-width:3px,color:#fff
    style RA fill:#4CAF50,stroke:#1B5E20,stroke-width:3px,color:#fff
    style WP fill:#4CAF50,stroke:#1B5E20,stroke-width:3px,color:#fff
    style CG fill:#4CAF50,stroke:#1B5E20,stroke-width:3px,color:#fff
    style BT fill:#4CAF50,stroke:#1B5E20,stroke-width:3px,color:#fff
    style FD fill:#FFA726,stroke:#E65100,stroke-width:3px,stroke-dasharray: 5 5,color:#000
    style RE fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style US fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style AD fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style UG fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style NFRA fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style NFRD fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style ID fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style MR fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style CR fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style RR fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style OPS fill:#BDBDBD,stroke:#424242,stroke-width:2px,stroke-dasharray: 5 5,color:#000
    style Start fill:#CE93D8,stroke:#6A1B9A,stroke-width:3px,color:#000
    style End fill:#CE93D8,stroke:#6A1B9A,stroke-width:3px,color:#000
    style INCEPTION fill:#BBDEFB,stroke:#1565C0,stroke-width:3px,color:#000
    style CONSTRUCTION fill:#C8E6C9,stroke:#2E7D32,stroke-width:3px,color:#000
    style OPERATIONS fill:#FFF59D,stroke:#F57F17,stroke-width:3px,color:#000

    linkStyle default stroke:#333,stroke-width:2px
```

**Text alternative**: Workspace Detection (done) then Requirements Analysis (done), Workflow Planning (in progress), Functional Design, Code Generation and Build and Test, then complete. Every other stage is skipped; Operations stays a placeholder.

## Phases to Execute

### 🔵 INCEPTION PHASE
- [x] Workspace Detection (COMPLETED)
- [x] Reverse Engineering (SKIPPED: no application code)
- [x] Requirements Analysis (COMPLETED, approved 2026-10-29)
- [x] User Stories (SKIPPED: single-user ruleset, no user-facing behaviour)
- [ ] Execution Plan (IN PROGRESS)
- [ ] Application Design - SKIP
  - **Rationale**: no new components, services or methods; the structure of the rule file is a content design handled in Functional Design.
- [ ] Units Generation - SKIP
  - **Rationale**: one unit of work, `linq-query-rules`; no decomposition needed.

### 🟢 CONSTRUCTION PHASE
- [ ] Functional Design - EXECUTE (unit `linq-query-rules`)
  - **Rationale**: the rule catalogue needs design before writing: topic taxonomy, rule IDs and titles, which rules are waivable, severity, the shared rule template, the exact wording of each wiring edit, and the PBT-01 note (no testable properties in a Markdown deliverable). Doing this first keeps the 16 topics and extension content consistent and traceable to FR-1 to FR-16.
- [ ] NFR Requirements - SKIP
  - **Rationale**: NFR-1 to NFR-6 are already in the requirements; the technology (Markdown, .NET 10 and 8 SDKs for verification) is decided. PBT-09 is N/A for this deliverable.
- [ ] NFR Design - SKIP
  - **Rationale**: NFR Requirements is skipped; there are no patterns to incorporate.
- [ ] Infrastructure Design - SKIP
  - **Rationale**: no infrastructure.
- [ ] Code Generation - EXECUTE (ALWAYS)
  - **Rationale**: Part 1 plan then Part 2: write `common/linq-query-rules.md`, apply the wiring edits (FR-9 to FR-16), and build the scratch verification project outside the repository (NFR-2).
- [ ] Build and Test - EXECUTE (ALWAYS)
  - **Rationale**: compile every C# example on .NET 10 (and the EF Core 8 notes on .NET 8, both SDKs are installed), check generated SQL with `ToQueryString()` against a real relational provider, check the document for consistency (IDs, cross-references, wiring), re-run the existing script self-tests to confirm nothing regressed, and record each check as passed, failed or not run.

### 🟡 OPERATIONS PHASE
- [ ] Merge Request Package - SKIP
  - **Rationale**: nothing is pushed and there is no ticket key (D10). Added back if a key is supplied.
- [ ] Automated Code Review - SKIP
  - **Rationale**: no MR or PR exists; the change is Markdown. Added back with the MR package.
- [ ] Release Readiness - SKIP
  - **Rationale**: not customer-reachable; recorded deviation. Added back if a key is supplied.
- [ ] Operations - PLACEHOLDER
  - **Rationale**: future deployment and monitoring workflows.

## Package Change Sequence
1. `common/linq-query-rules.md` (new; everything else points to it).
2. Stage files: `workspace-detection.md`, `code-generation.md`, `build-and-test.md`, `nfr-requirements.md`, `nfr-design.md`, `operations.md`.
3. Entrypoints `CLAUDE.md` and `AGENTS.md` edited together so they stay identical.
4. `README.md`.
5. Scratch verification project (outside the repo), run before the stage files are finalised so any corrected rule text flows into the wiring.

## Estimated Timeline
- **Total Phases**: 3 executing stages (Functional Design, Code Generation, Build and Test) plus their approvals.
- **Estimated Duration**: roughly one working session.

## Success Criteria
- **Primary Goal**: a verified, comprehensive LINQ ruleset that the workflow loads for C# / .NET work and applies at code generation, review, build and test and NFR stages.
- **Key Deliverables**: `common/linq-query-rules.md`; wiring edits (FR-9 to FR-16); a Build and Test summary recording what was verified and what was not.
- **Quality Gates**: all 16 topics covered; every example compiles; every generated-SQL note verified or marked `unverified`; extension content present (FR-6 to FR-8); no blocking extension finding; `CLAUDE.md` and `AGENTS.md` identical; changes left uncommitted; nothing pushed.
- **Integration Testing**: wiring references resolve and no existing check regresses.
