# UI Interaction Graph

Scans a React frontend and emits a graph of every **interactable** UI element,
carrying the facts a Playwright test needs. Built on the TypeScript compiler API
— no extra dependencies, no build required.

```bash
npx tsx scripts/ui-graph/index.ts                      # scans the current app
npx tsx scripts/ui-graph/index.ts --root ../idv-user-frontend --out ../idv-user-frontend/ui-graph-out
```

## Output (`ui-graph-out/`)

| file | purpose |
|---|---|
| `ui-graph.json` | the full graph — machine input for test generation |
| `ui-graph.md` | locator-health summary, screen inventory, testid backlog |
| `briefs/*.md` | one per component: what a test author reads instead of the source |

## Graph model

**Nodes** — `app`, `route`, `component`, `element`, `api`, `guard`.
The `element` node is the unit of testing; everything else exists to give it
context.

**Edges**

| edge | meaning for a test |
|---|---|
| `ROUTE_RENDERS` | which URL to `page.goto()` |
| `RENDERS` | child component, visible without interaction |
| `CONTAINS` | element belongs to component |
| `OPENS` | clicking this element is a **precondition** for everything inside the target |
| `TRIGGERS` | element fires this request — mock it, or `waitForResponse` on it |
| `FETCHES_ON_MOUNT` | request to stub before the screen settles |
| `NAVIGATES_TO` | expected `waitForURL` target |
| `GUARDED_BY` | which auth/permission fixture the test must run as |

`OPENS` is what makes the graph worth building: reachability is computed by BFS
from each route, so every element knows the exact click-path that brings it into
existence.

## What each element node carries

- **locators** — ranked candidates in Playwright's recommended order
  (`getByTestId` → `getByRole` → `getByLabel` → `getByPlaceholder` → `getByText`
  → CSS), already scoped to the strongest ancestor boundary, each with a
  stability flag and a note explaining any caveat.
- **ambiguity** — strict-mode collisions: other elements sharing role+name on
  the same screen. These are the ones that force `.first()` / `.last()`.
- **fragility** — 0–100 with reasons, plus `needsTestId` and a suggested id.
- **visibility** — the `cond &&` / ternary gates guarding the render, whether it
  is inside a `.map()`, and whether it only exists behind an opened overlay.
- **scope** — ancestor container roles and whether the element is portalled to
  `<body>` (Radix Dialog/Sheet/Select), which changes how it must be scoped.
- **states** — `disabledWhen`, `readOnlyWhen`, `checkedWhen` source expressions.
- **validation** — native constraints plus any matching zod rule.
- **effects** — APIs called, overlays opened/closed, navigation, toast messages,
  storage keys. These are the assertion targets.
- **hints** — debounce in ms, loading copy to wait out, route list, and the
  ordered precondition path.

## Extending

Teach it a new design-system component by adding an entry to `INTERACTIVE` in
[registry.ts](registry.ts) — tag name, ARIA role, legal actions, and whether it
portals or acts as a scope. Everything downstream follows automatically.

Recognised route guards live in `GUARD_COMPONENTS`; container scoping strength
lives in `SCOPE_EXPR`.

## Known limits

- Syntactic analysis only: a locator assembled at runtime from a prop cannot be
  resolved to a literal, and is reported as `dynamic` instead of guessed.
- Handler effects follow one level of `onClick={namedFn}` indirection; effects
  reached through a custom hook are not traced.
- `OPENS` detects the controlled-overlay pattern (`setX(true)` + `<Child open={X}>`).
  Overlays opened by other means are missed and show up as unreachable.
