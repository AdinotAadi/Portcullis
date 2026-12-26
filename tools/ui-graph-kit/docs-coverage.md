# E2E coverage checker

Measures how much of the UI graph the test suites actually exercise. Four axes:
elements, routes, API endpoints, permission guards.

```bash
npm run ui:graph        # rebuild the graph first (the denominator)
npm run ui:coverage     # -> ui-graph-out/coverage.md + coverage.json
```

## The three corpora

| corpus | how it is read | precision |
|---|---|---|
| TypeScript specs (`client/e2e/**.e2e.spec.ts`) | TS compiler API | exact |
| Java suite (`client/e2e-playwright-testng/src`) | regex over the source | lossy — reports its own unresolved % |
| Runtime traces (`ui-trace/*.jsonl`) | recorded from a real run | highest — proves interaction, and knows the screen |

Static matching proves a locator *appears in a spec*. It cannot tell a live
assertion from a skipped test or a dead page-object method, and it cannot tell
two identical locators apart when they live on different screens — both `#email`
inputs in this app match `page.locator("#email")`. Runtime traces carry the URL,
so they resolve to the right element. The report splits the two so you always
know which kind of evidence a number rests on.

## Collecting runtime traces

The recorder ([tracer/recorder.js](tracer/recorder.js)) is injected with
`addInitScript`, so it is framework-agnostic — the same script serves the
TypeScript and Java suites. It listens for real DOM events in the capture phase,
and mirrors its buffer to `sessionStorage` **and** `window.name` so a form
submit, a redirect, or the app's own `sessionStorage.clear()` on logout cannot
destroy the run.

### Against the always-on QA environment

Both suites take the target URL from an environment variable, so nothing is
hardcoded:

```bash
# TypeScript specs — a remote URL skips the local dev server automatically
PW_BASE_URL=https://<qa-host> npx playwright test

# Java suite — E2E_BASE_URL is the variable it already used
E2E_BASE_URL=https://<qa-host> mvn test -f client/e2e-playwright-testng/pom.xml
```

PowerShell:

```powershell
$env:PW_BASE_URL = "https://<qa-host>"; npx playwright test
```

Credentials come from `E2E_SUPER_ADMIN_EMAIL`, `E2E_TEMPLATE_ADMIN_EMAIL` and
`E2E_PASSWORD` (see `TestConfig.java`).

Traces land in `ui-trace/` — one JSONL file per test, from either suite. Then
re-run `npm run ui:coverage`; runtime evidence is merged automatically.

Set `UI_TRACE=0` to disable recording, or `UI_TRACE_DIR` to relocate the output.

### Writing new specs

Import `test` from the fixture instead of `@playwright/test` and tracing is
automatic:

```ts
import { test, expect } from '../fixtures/trace';
```

The Java suite needs nothing — `BaseE2ETest` injects the recorder and dumps the
trace in `tearDown`.

## Seeing coverage on the graph

`npm run ui:coverage` re-emits `ui-graph-out/ui-graph.html` with a **Colour elements
by** switch in the sidebar:

| mode | meaning |
|---|---|
| Locator fragility | how reliably each element can be targeted |
| **E2E coverage** | green = runtime-proven, yellow-green = spec source only, red = not covered, grey = excluded |
| Node type only | flat colour |

Coverage mode is selected automatically when a report exists, and is disabled
until then. **Only uncovered elements** filters the graph down to the gap, and
each element's detail panel gains a `coverage` row naming the tests that cover it.

## Coverage tiers

Reported as a ladder so the headline cannot be gamed:

| tier | meaning |
|---|---|
| all | every interactive element |
| reachable | reachable from at least one route |
| addressable | has a usable locator |
| **primary** | addressable, excluding design-system primitives — the headline |
| **critical** | primary, and calls an API / navigates / opens an overlay |

Elements with no reliable locator are **excluded** from every tier and listed
separately under "Blocked: untestable without a data-testid", with the suggested
id already generated. Fixing those is what raises the ceiling.

## Limits

- API coverage is inferred from the graph (`TRIGGERS` / `FETCHES_ON_MOUNT`), not
  from observed network traffic. An endpoint counts as covered when a covered
  element triggers it, or a visited route fetches it on mount.
- The Java regex parser resolves roughly three quarters of call sites; the rest
  are counted and reported rather than silently dropped.
- `window.name` mirroring is per-tab. A trace does not survive a cross-origin
  hop that lands in a different tab.
