# Gap register (Stage 5)

An exhaustive, categorised list of gaps, each traceable to the prompt and paired with a fix. Aim for most points covered: 60–100 gaps for a long agentic prompt is normal.

## Contents
- Columns and severity
- Categories and probing questions
- Rendering with gap_register.py
- Summary, top-N and acceptance checklist

## Columns and severity

`ID | Gap | Evidence in the prompt | What goes wrong | Severity | Fix` (+ `Status` if a fixed version exists).

- **ID:** category prefix + number (`SC-03`), stable so it can be cited in tickets.
- **Evidence:** a short quote or "Not mentioned". Never a gap without evidence.
- **What goes wrong:** a concrete failure on realistic use, not a restatement of the gap.
- **Severity:** High = wrong results, unbounded cost or unsafe actions on realistic use; Medium = degrades quality or efficiency, or needs a workaround; Low = polish or situational.
- **Fix:** a concrete change, or a pointer to a target-architecture layer.

## Categories and probing questions

Use the categories that fit; these 13 covered an agentic QA prompt.

| Prefix | Category | Ask |
| --- | --- | --- |
| SC | Scale and architecture | What fills the coordinator's context? How are units sized? Who owns cross-unit work? Platform limits on parallel or nested agents? What is lost at compaction? Multi-language or monorepo? How is size measured? Is work risk-ranked? |
| ST | State and orchestration | Is state pinned to a version? Structured or prose? One store or several? Who writes it? Is "done" checked by code? Run identity? Growth over time? Recovery from bad state? |
| DL | Delegation and inter-agent | Brief template? Return schema? Do workers get the checklists? ID collisions? Dedupe key? Cross-unit findings? Partial completion reported how? Telephone effect? Effort per role? |
| VF | Verification and judging | Who judges whose work? Calibration examples? Counterweight to the sceptic? Exit for "unverified"? What makes something confirmed? Run-to-run variance? Business context for severity? Feedback loop? Second-pass inputs? |
| OR | Oracle and requirements | What defines correct? Are docs trusted? How is intent decided? Can the agent ask? Are rules written down for reuse? |
| DY | Dynamic verification and environment | Can the system be started? Is it ever exercised live? Flaky results? Measured coverage? Mutation or stress testing? Where do temporary artifacts live? External services? Time boxes? |
| QS | Domain scope breadth | Which adjacent kinds of work are excluded or never mentioned? Are exclusions declared? |
| CT | Cost, effort and termination | Budget? Defined thresholds? Self-assessed diminishing returns? Scaling rules? Cost reported? |
| SG | Safety, security and governance | Untrusted input fenced? Least privilege? Can it touch real systems? Writes into working trees? Secrets in outputs? Data handling? Command deny list? Audit trail? |
| OP | Output and integration | Machine-readable output? Ticket export? Audiences? Permalinks? Size control? Regression artifacts? Links to proof? Human triage? |
| CM | Continuous use | Change-scoped mode? Baseline and suppression? Trends? Re-test on model upgrades? Versioning and ownership? Triggers? |
| SK | Packaging and evaluation | Frontmatter and triggers? One huge file? Scripts for fragile steps? Evals? Worked examples? Laundry lists? Model guidance? |
| PC | Prompt craft | Repetition? Emphasis? Inconsistent scales? Naming loose ends? |

## Rendering with gap_register.py

Write the gaps as JSON (schema in the script's docstring), then:

```bash
python ${CLAUDE_SKILL_DIR}/scripts/gap_register.py <out>/gaps.json --out <out>/05-gap-register.md
```

The script numbers IDs, computes per-category and total counts by severity (and by status if present), and renders every table, so the summary can never disagree with the rows. It writes the file itself — never redirect its output — and refuses a top-N row that cites an ID the register does not contain.

Severity is a field the user can change: edit `gaps.json` and re-render, and every count follows. Say in the summary that the counts reflect the first calls.

## Summary, top-N and acceptance checklist

- **Summary:** lead with total, number of categories and number of High gaps; show a per-category count by severity as a stacked bar chart or a table.
- **Top 15:** rank safety first (damage outside the system), then contracts and decisions-in-code (everything depends on them), then scale, evidence and evals. Each row says why it comes first. Note which remaining High gaps fall out of the top 15.
- **Acceptance checklist:** 15–25 checkboxes grouped by theme that a revised version must be able to *show*, not just assert.
