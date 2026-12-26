<!-- ───────────────────────────────────────────────────────────────────────
     QALC automation conventions — TEMPLATE, not a drop-in.

     Copy to the path your app declares as `conventions` in
     qa-pipeline.config.yaml (usually `<spec-dir>/qa-conventions.md`). Both
     automation agents HALT without it.

     Generalised from websm_ui's hand-written file, where every rule came from
     a measurement on that repository. Keep that discipline: replace every
     «MEASURE» with a number or a quoted line from YOUR app, and delete a rule
     your app does not need. A rule describing a hazard you do not have is
     worse than no rule, because an agent will follow it.

     Keep, in any version you write:
       · §1.1 — navigate to the packet's route, never the origin
       · §3   — the forbidden-assertion list (an assertion that cannot fail
                manufactures a green result out of nothing)
       · §4   — API assertions come from the backend contract, never the app
       · §5   — test data: run-unique values and contract-stated cleanup
       · the rule that the packet outranks this file about the application
──────────────────────────────────────────────────────────────────────── -->

# QALC automation conventions — «APP NAME» («STACK»)

How a QALC automation spec is written for this app. The designer and the transcriber read this,
the packet, and nothing else about the app. **Where this file and a packet disagree about the
application, the packet wins** — it was generated from the current graph; this file was written
by hand.

---

## 1. Hazards that will break a spec here

### 1.1 Navigate to the route the packet names, never to the origin

What the app root redirects to can depend on the build («MEASURE: the root route's redirect»). A
spec that navigates to the origin asserts against whichever build it happens to meet — and it
reads as flakiness, because the number of failures moves while the cause does not.

```ts
await page.goto(new URL("<route from the packet>", process.env.E2E_BASE_URL!).href);
```

If the dev server does not serve deep links (a 404 on a route the graph records), that is an
environment problem, not a missing route: run against a deployed instance.

### 1.2 Overlays render outside the component

«MEASURE: which UI library portals popups, and how many tags use it.» A dropdown's options, a
datepicker's calendar and a dialog's body are attached to `<body>`. **The trigger and its popup
need different locators**: the trigger is scoped where the template put it; the options are
page-scoped, because they do not exist inside the component.

### 1.3 «Add or delete: grids, virtualised lists, translation bundles, auth guards»

Each hazard states what the spec must *do* about it, not merely that it exists.

---

## 2. Locators

Priority, highest first — edit to match what your app actually carries («MEASURE» each count):

1. `data-testid`
2. A static `id`
3. Role + accessible name, scoped to the nearest id-bearing ancestor
4. Label / placeholder

**`.first()` is banned.** A locator that matches more than one element is a packet finding for
Gate B, and the answer is a `data-testid` — `.first()` picks an arbitrary control and the test then
asserts against whichever one rendered first.

For a row the test itself created, scope by the run-unique value (§5), never by position:

```ts
const row = page.getByRole("row").filter({ hasText: uid("tenant") });
```

---

## 3. Assertions

- **Import `test` from the QALC trace fixture, never from `@playwright/test`.** A spec without the
  fixture records zero trace rows and can never be credited; the runner's guard refuses it.
- **Never write an assertion that cannot fail.** `toBeTruthy()` / `toBeDefined()` as a test's last
  assertion, `expect.any(...)` as a value's only constraint, a `toMatchObject` that pins nothing —
  the pre-execution guard rejects all of them.
- **Assert the effect, not the click.** A click that navigates asserts the URL or a landmark on the
  destination; a click that saves asserts the row, the toast, or the API call (§4).
- **Oracle from the packet only.** If §5.3/§5.4 does not state what an element does, that is a
  question for Gate B, not a licence to guess.
- Never assert on an untranslated key or on text the packet marks dynamic.

---

## 4. API assertions — real calls, backend-contract oracles

The QA API is real (`api-base-url-env`), and a packet row marked **`contract-stated`** carries a
pointer to `ui-graph-out/qa/api-contracts/<slug>.md` — the request and response schemas as the
BACKEND states them. Use the support helper:

```ts
import { expectApi } from "../support/api";

const call = expectApi(page, {
  apiId: "api:POST:/api/templates",
  status: 201,
  schema: "POST__api_templates",          // the contract slug from the packet row
  request: { name: uid("template") },       // only fields the contract names
});
await page.getByRole("button", { name: "Save" }).click();
await call;
```

- Assert **only** request fields the contract's request schema names, and the status the row states.
- The response is validated against the contract schema, not against what the app happens to
  return today. A schema failure is `contract-drift` evidence for triage, not a test to "fix".
- A row **without** a contract stays a wait condition (`page.waitForResponse`) — never assert its
  payload.
- 4xx rows: trigger the error the contract states from the UI (a duplicate name, a bad id, a wrong
  role). If client validation stops the request, assert the request was **not** sent.
- Real 5xx paths are declared non-coverage: a shared QA backend cannot be made to fail on purpose.

---

## 5. Test data — unique, and always cleaned up

- Every value a spec creates comes from `uid(label)` (`support/unique.ts`): `qalc-<runId>-<label>`.
  A fixed name collides on the second run.
- **A mutating call is allowed only when its contract states the cleanup call** (the packet row
  says which). Register the created id with the `cleanup` fixture; teardown deletes it through
  that contract endpoint. A row marked "mutation not permitted — no teardown stated" is never
  written as a test.
- Never depend on data another spec created, or on ordering between files.
- Anything left behind carries the `qalc-` prefix, so `ui:sweep` (dry-run by default) can find it.

---

## 6. Waiting

- `await expect(locator).toBeVisible()`, never `waitForTimeout`.
- After an action that fires a request, wait on the **observable effect** — the API call (§4), a
  row appearing, a spinner leaving.
- The packet's `settleOn` text is the settle condition where it exists. Where it records none,
  none was found; that is not permission to invent one.

---

## 7. Authentication

«MEASURE: the login route, how the username/password inputs are distinguished, and how many routes
are guarded.» Credentials come from the role env vars in `qa-pipeline.config.yaml` and are **never**
written into a spec, a fixture or a report.

---

## 8. Running

```bash
npm run ui:intake -- --suite automation --config <yaml> --app <app>     # what to supply
npm run ui:preflight -- --suite automation --config <yaml> --app <app>  # must be green
npm run ui:run -- --root . --specs <spec files> --config <spec-dir>/playwright.config.ts
```

The QALC Playwright config starts no server, pins `locale` / `timezoneId`, and forces
`retries: 0`. If `E2E_BASE_URL` or the API base URL points at nothing, preflight fails saying so —
which is the correct outcome.
