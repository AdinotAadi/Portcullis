# Known-Debt Ledger: modded-aws-aidlc

## Index
| id | status | title | opened | reaccepts | link |
|---|---|---|---|---|---|
| DEBT-001 | resolved | Diagnostic insecure TLS probe in UI graph kit (R008, RV-1) | 2026-11-25 | 0 | operations/code-review/feat-aidlc-harness-feature-adoption-findings.md |
| DEBT-002 | resolved | innerHTML in generated kit viewers relies on esc() (R004, RV-2) | 2026-11-25 | 0 | operations/code-review/feat-aidlc-harness-feature-adoption-findings.md |

## Entries
### DEBT-001
- What: `tools/ui-graph-kit/src/preflight.ts:893` uses rejectUnauthorized false in a documented diagnostic probe
- Why accepted: pending the user's decision
- Impact: optional tool only; no credentials sent
- Exit condition: the probe stays diagnostic-only, or is removed
- History: opened 2026-11-25; not accepted (user chose to fix); resolved 2026-11-25 by the kit fixups (commit 8 after the history fold); 0 re-accepts

### DEBT-002
- What: generated HTML viewers assign innerHTML with esc()-escaped text; esc() does not escape single quotes
- Why accepted: pending the user's decision
- Impact: safe for text nodes today
- Exit condition: add the single quote to esc() before any attribute interpolation
- History: opened 2026-11-25; not accepted (user chose to fix); resolved 2026-11-25 by the kit fixups (commit 8 after the history fold); 0 re-accepts
