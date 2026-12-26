# UI graph kit (optional tool)

A TypeScript toolchain, copied here as **source only**, that scans a React or Angular frontend into a graph of interactable elements, measures which of them tests really exercised, and produces a ranked list of what to test next. It is optional: the harness works without it, and no rule requires it.

Origin: the qalc kit. Only the deterministic toolchain was taken. The qalc agents, its ADK runner and its chat-driven orchestration were not, and nothing in this folder is started or coordinated by the harness. You run the scripts yourself.

## Where it fits in our flow

| Harness rule | What the kit gives it |
|---|---|
| `construction/test-suites.md` | Separate coverage axes for unit, component and automation suites. Evidence is never summed across suites |
| `construction/honest-coverage.md` | Runtime-proven coverage (from traced Playwright runs) kept apart from static spec mentions, plus a coverage delta per run |
| `construction/packet-only-discipline.md` | Per-component briefs (`briefs/*.md`) a test author reads instead of the source |
| `construction/failure-triage.md` | Run ledger and report, so failures carry evidence and a retried pass is not counted |
| `construction/test-first.md` and `construction/traceability.md` | A backlog of untested targets to turn into test-specs before code |
| Operations, Maintain and Retro | Drift and rehash checks that keep an existing suite from rotting |

## Install into an app

Nothing is installed by the harness. When you decide a project should use it:

```
node tools/ui-graph-kit/install.mjs <path-to-app-root>
```

This copies the scripts to `<app>/scripts/ui-graph/`, copies the helpers it needs from `templates/testing/`, and adds `ui:*` npm scripts to the app's `package.json` only where absent. It does **not** run `npm install`; the kit needs `typescript` and `tsx` (see `package.json`), and installing them is your step. Read `install.mjs` before running it; it writes into the target app.

## Commands (after install)

```
npm run ui:graph        # scan the UI into ui-graph-out/ui-graph.json
npm run ui:coverage     # honest coverage and ui-graph-out/coverage-report.html
npm run ui:testids      # propose test ids (changes app source only when you apply them)
```

The coverage report's "Action required" panels are the to-do list. The other `ui:*` scripts (backlog, preflight, run, coverage-diff, ledger, report and the rest) are listed in `install.mjs`; `docs-graph.md` and `docs-coverage.md` explain the graph model and the coverage model.

## Ground rules that carry over

- Runtime-proven is the only real coverage; static mentions are labelled second-class.
- No retries for evidence.
- No silent assumptions: open questions are written down for you, not guessed.
- No unattended application-source writes: the test-id codemod is a proposal until you apply it.
- Credential values exist only in the environment, never in files.

## Known limits

- It is large (about 3 MB of source and its tests) and frontend-specific. Use it only for projects with a React or Angular UI.
- Several modules (`confirm-*`, `source-grant`, `registry`, parts of `preflight` and `backlog`) were written for qalc's judge-and-gate process and still mention it in comments and output text. They run as plain scripts; read those names as "reviewer of one case" and do not look for agents to start.
- The setup-catalogue data file is not shipped, so setup checks fall back to the coded recipes.
- Not run or tested here: nothing in this folder was executed when it was copied. After installing dependencies, run the `*.test.ts` files and `golden-check.mjs` yourself (see its header for usage), and treat the first run on a project as a trial.
