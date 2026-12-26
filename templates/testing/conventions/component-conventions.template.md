<!-- ───────────────────────────────────────────────────────────────────────
     QALC component-conventions — TEMPLATE, not a drop-in.

     Copy to the path your app declares as `component.conventions` in
     qa-pipeline.config.yaml. Both component agents HALT without it.

     This is a WORKING file lifted from a real app (saas-onboarding), not a
     skeleton — every recipe in it has been executed. That makes it a good
     starting point and a bad thing to ship unread: it encodes THAT app's
     harness, and a rule describing a harness you do not have is worse than
     no rule, because an agent will follow it.

     Before first use, check these against your app and edit what differs:
       · the import/alias form and the test-file paths
       · whether `globals: true` (if not, test files DO import from vitest)
       · the setup file and what it registers
       · which testing libraries are actually installed
       · the assertion recipes — they must match your matchers

     Keep, in any version you write: the forbidden-assertion section (an
     assertion that cannot fail manufactures a green result out of nothing),
     and the rule that the packet outranks this file about the application.
──────────────────────────────────────────────────────────────────────── -->

# Component-suite conventions — idv-saas-onboarding

How a QALC `component` test is written in this app. The designer and the transcriber read this,
the packet, and nothing else about the app.

This is the counterpart of `unit/unit-conventions.md`. Where that file's oracle is a *declaration*
you can read off (a zod chain, a call table), this file's oracle is **what the graph could actually
see in the JSX**. That is a much smaller set, and most of this document exists to stop you writing
assertions the packet never licensed.

## Runner

vitest 3.2.4, jsdom 27, `globals: true` — `describe` / `it` / `expect` / `vi` / `beforeEach` are
all available **without import**. `setupFiles` is `src/test/setup.ts`, which imports
`@testing-library/jest-dom`, so `toBeInTheDocument`, `toHaveTextContent`, `toBeDisabled` and the
rest of the jest-dom matchers are already registered. The `@` → `src` alias is configured.

Staged component tests run under a **separate config**, because a staged file is red by design
until the verified run and the developer's `npm test` must never collect it:

```
npx vitest run --config vitest.qalc-staged.config.ts <files…>
```

which is what `ui:component-run` does. That config's include glob is
`src/__tests__/qalc/**/staged/**/*.staged.{ts,tsx}` — it covers `.tsx`, and nothing else collects
`.staged.tsx`.

| | |
|---|---|
| staged file | `src/__tests__/qalc/staged/<target-id>.staged.tsx` |
| promoted file | `src/__tests__/qalc/<target-id>.test.tsx` |

**`.tsx`, never `.ts`** — a component test renders JSX. This is the one file-level difference from
the unit suite, and getting it wrong produces a file that type-checks and is never collected.

> ### ⚠️ Do NOT import from `vitest`
>
> Same rule as the unit suite, same reason. `globals: true` already provides every binding, and
> importing them **breaks `vi.mock`**: `vi.mock` is hoisted above all imports, so a factory calling
> `vi.fn()` on an *imported* `vi` runs before that import initialises and the file dies at
> collection with
>
> ```
> ReferenceError: Cannot access '__vi_import_1__' before initialization
> ```
>
> `tsc --noEmit` passes and the file still cannot run. Use the globals. If a factory must close
> over a value, declare it with `vi.hoisted()`.

Testing-library imports **are** normal imports and are always written:

```tsx
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
```

`@testing-library/react` 16.3, `@testing-library/user-event` 14.6 and `@testing-library/jest-dom`
6.8 are installed today. **`msw` is NOT installed.** See "Mock surface" below.

## Imports and render

Always the alias form the packet's `import:` field gives, verbatim, with the `export-kind:` the
frontmatter states:

```tsx
import { FormField } from "@/components/FormField";   // export-kind: named
import OnboardingPage from "@/pages/OnboardingPage";  // export-kind: default
```

Never a relative path. Never an import packet §5.2 does not list. A packet with `import: null` is
blocked and no file is written.

> ### ⚠️ Props are NAME-ONLY. A prop's type is a question, not an inference.
>
> `prop-types-available` is `false` for every packet today (contract §5.2). The scanner reads the
> first parameter's **destructuring pattern** and discards the type annotation, so
> `function FormField({ label }: FormFieldProps)` yields `["label"]` and `FormFieldProps` is gone.
> Optionality, defaults and rest elements are invisible.
>
> `error` may be a string, a boolean, or a node. `onChange` may take an event or a value. **Do not
> pick one.** If a row's reachability depends on the shape, it is an open question on the spec, not
> a guess in the test file.
>
> This also means the props you pass in `render()` are, for unstated props, *arbitrary values you
> chose* — and contract §5.9.6 is explicit that a stub value you believe is inert is an
> **assumption**. State it.

## The three query forms, in strict preference order

### 1. `getByRole(role, { name })` — always first

```tsx
screen.getByRole("button", { name: "Continue" });
screen.getByRole("textbox", { name: "Work email" });
screen.getByRole("heading", { name: "Create your account", level: 1 });
```

**Why this form and not another.** Two independent reasons, and both matter:

- It is the only query that asserts something **a user can perceive**. A role and an accessible
  name are what a screen reader announces and what a sighted user reads off the control. If the
  role+name assertion passes, a real person can find that control. Nothing else on this list has
  that property.
- It is **the form the packet's oracle table is written in**. Contract §5.4's first and richest
  oracle source is `aria`/role — literal `role=`, `aria-label`, `aria-labelledby` in the JSX — and
  on this app that source plus literal text is the only one carrying real rows today. A
  `getByRole(role, { name })` assertion is a near-verbatim transcription of an oracle row. Any
  other query form requires you to translate, and translation is where invention creeps in.

### 2. `getByLabelText` / `getByPlaceholderText` — second

```tsx
screen.getByLabelText("Work email");
screen.getByPlaceholderText("you@company.com");
```

Use these when the oracle row names a **label or placeholder** specifically, or when the control's
role is genuinely ambiguous. `getByLabelText` is still a user-perceivable query — it follows the
same `<label for>` / `aria-labelledby` wiring the accessible name comes from — it is just narrower
than role+name, because it drops the role half of the assertion. A passing `getByLabelText` does
not prove the element is a textbox.

`getByPlaceholderText` is weaker still: a placeholder is not an accessible name and is not a
substitute for a label. Use it only when §5.4 states the placeholder as the oracle.

### 3. `data-testid` — last, and only with a stated reason

```tsx
// testid fallback: §5.4 row 4 names this element by `data-testid`; it exposes
// no role and carries no accessible name.
screen.getByTestId("otp-timer");
```

A `data-testid` is a fallback, not a preference (contract §5.9.4). It proves the element exists in
the tree and proves **nothing about whether a user can find it**. Every `getByTestId` in a staged
file carries a one-line comment naming the §5.4 row it serves and why role+name could not express
it. A `getByTestId` with no such comment is a spec-review finding.

### Forbidden: CSS classes and DOM structure

```tsx
// ✗ NEVER — none of these is an oracle
container.querySelector(".form-field__error");
container.querySelector("div > span:nth-child(2)");
expect(el).toHaveClass("text-red-500");
```

A class name and a DOM position are **not stated behaviour**. They are the implementation the
component happens to have today. Contract §5.4 lists them under "everything else … observable but
not *stated*", and asserting them is a characterization test: `not-proven`, routed to
`test-defect`. Tailwind makes this worse, not better — a class assertion here is asserting a
styling decision, and it will break on a refactor that changed nothing a user sees.

## `getBy` vs `queryBy` vs `findBy`

| form | returns | throws when absent | use it for |
|---|---|---|---|
| `getBy*` | element | **yes** | the element must be there **now** |
| `queryBy*` | element or `null` | no | **asserting absence — and nothing else** |
| `findBy*` | `Promise<element>` | yes, after the timeout | the element appears **after** an effect, a resolved promise, or a state update |

**`getBy*` is the default.** Its throw is a feature: the failure message names the role and name it
looked for and prints the accessible roles it did find, which is the single most useful thing a
triager can receive.

**`queryBy*` is for absence only.** Never use it for a presence assertion:

```tsx
// ✗ WRONG — loses the diagnostic, and pairs badly with the assertions below
expect(screen.queryByRole("alert")).toBeTruthy();

// ✓ RIGHT — presence
expect(screen.getByRole("alert")).toBeInTheDocument();

// ✓ RIGHT — absence
expect(screen.queryByRole("alert")).not.toBeInTheDocument();
```

**`findBy*` whenever the element is not synchronous.** Do not reach for `waitFor` wrapping a
`getBy` — `findBy` *is* that, with a better message.

The `*AllBy` variants follow the same split. Use `getAllBy*` when §5.4 states a count; assert the
count explicitly (`expect(rows).toHaveLength(3)`), never just that the array is non-empty.

## A worked positive test, in full

Copy-pasteable against this app's real harness. The component and rows here are the contract's own
illustration (§5.2), **not** an observation of this app — the packet states the app, this file
states the form. Where the two appear to disagree, the packet wins.

```tsx
/** qalc-provenance
 *  spec: saas.components.FormField
 *  packet-hash: <sha256 of packet body>
 *  graph-hash: <sha256 of ui-graph.json>
 *  run: <run-id>
 *  goal: executed-green
 */
// No `import { describe, it, expect } from "vitest"` — globals are on. See the warning above.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FormField } from "@/components/FormField";

describe("FormField", () => {
  it("renders with the required props (§5.3 row 1)", () => {
    render(<FormField label="Work email" name="email" />);

    // §5.4 row 1 — source: aria/role. `<input>` with a wired <label>.
    expect(screen.getByRole("textbox", { name: "Work email" })).toBeInTheDocument();
  });

  it("renders the literal helper text (§5.4 row 2 — source: literal text)", () => {
    render(<FormField label="Work email" name="email" />);

    expect(screen.getByText("We will never share this.")).toBeInTheDocument();
  });

  it("forwards `required` to the input's required attribute (§5.4 row 3 — source: prop→attribute)", () => {
    render(<FormField label="Work email" name="email" required />);

    expect(screen.getByRole("textbox", { name: "Work email" })).toBeRequired();
  });

  it("calls `onChange` when the user types (§5.4 row 4 — source: callback wiring)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FormField label="Work email" name="email" onChange={onChange} />);

    await user.type(screen.getByRole("textbox", { name: "Work email" }), "a");

    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
```

Note what the last row does **not** do. It asserts the callback fired once. It does **not** assert
what the callback was called *with*, because `onChange`'s argument shape is not stated — callback
wiring (§5.4) licenses "this prop is invoked from this event", not "with this payload". Asserting
an argument shape you inferred from the prop's name is exactly the invention §5.9.2 forbids.

> ### ⚠️ Today, on this app, rows 3 and 4 above have no oracle behind them
>
> The graph captures **role + static accessible name** with real data. It does **not** capture
> event handlers and it does **not** capture `aria-*` attributes. So the `prop→attribute` and
> `callback wiring` sources in contract §5.4 are real contract rows that are **empty in practice
> here**, and a packet that prints them populated is asserting data it does not hold (§1.4).
>
> A designer who writes a prop→attribute or callback-wiring row on this app without the packet
> stating it is manufacturing an oracle. Those surfaces are **non-coverage entries** (§9) naming
> what a future test must assert once the extractor captures them — not assertions.
>
> The forms above stay in this file because they are the correct shape *when the packet states the
> row*. Cite the row or do not write the assertion.

## A worked negative test, in full

Asserting something is **not** rendered. This is the form most often written wrong.

```tsx
/** qalc-provenance
 *  spec: saas.components.FormField
 *  packet-hash: <sha256 of packet body>
 *  graph-hash: <sha256 of ui-graph.json>
 *  run: <run-id>
 *  goal: executed-green
 */
import { render, screen } from "@testing-library/react";
import { FormField } from "@/components/FormField";

describe("FormField — absence", () => {
  it("renders no alert when no error is passed (§5.4 row 5)", () => {
    render(<FormField label="Work email" name="email" />);

    // Positive control FIRST: prove the component actually mounted.
    expect(screen.getByRole("textbox", { name: "Work email" })).toBeInTheDocument();

    // Then the absence.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
```

**The positive control is not optional, and it is not style.** An absence assertion passes against
an empty document. If the component threw during render, if the import resolved to `undefined`, if
you passed props that short-circuited the whole tree to `null` — `queryByRole("alert")` returns
`null` and the row goes green having proved nothing. The mount assertion is what makes the absence
assertion *capable of failing*, which is the whole subject of the next section.

Two more rules for negatives:

- Assert the absence of **the thing §5.4 names**, at the specificity it names it. `queryByRole("alert")`
  is a statement about an ARIA role. `queryByText("Something went wrong")` is a statement about a
  string, and is only legal if the packet states that string (see below).
- Never assert absence with `not.toThrow()`. "It did not crash" is not an observation of anything.

## `userEvent`, not `fireEvent`

```tsx
const user = userEvent.setup();      // once, at the top of each `it` that interacts
await user.click(screen.getByRole("button", { name: "Continue" }));
await user.type(screen.getByRole("textbox", { name: "Work email" }), "a@b.com");
await user.clear(screen.getByRole("textbox", { name: "Work email" }));
await user.tab();
```

Three rules, all load-bearing:

1. **`userEvent.setup()` per test**, before `render`. v14 requires it — the module-level default
   export's direct methods are legacy — and it installs a fresh pointer/keyboard state so one
   test's held modifier or focus never leaks into the next.
2. **Every `user.*` call is `await`ed.** v14 methods are async and internally advance the event
   loop so React can flush state. A missing `await` produces a test that asserts against the
   pre-update DOM and fails for a reason that looks nothing like the cause.
3. **`fireEvent` is not a substitute.** `fireEvent.click` dispatches one synthetic `click`. A real
   click is `pointerdown`, `mousedown`, `focus`, `pointerup`, `mouseup`, `click` — and a component
   that wires `onPointerDown`, or that depends on focus moving, will not respond to `fireEvent` at
   all. `userEvent` dispatches the full sequence, so a green row means a user could have done it.
   `fireEvent` is permitted only for an event a user cannot produce and §5.4 names anyway (a
   `change` on a hidden file input, say) — with a comment saying so.

## Providers

The packet's frontmatter `providers:` list is the **complete** list. `max-providers` is 3.

> **Do NOT wrap a component whose packet lists no providers.** A gratuitous `MemoryRouter` or
> `FormProvider` changes what is in the tree and can supply context the component would otherwise
> have gone without — turning a row that should fail into one that passes. `providers: []` means
> `render(<C {...props} />)`, bare.

Define the helper once, immediately after the import block, containing **only** the providers the
frontmatter names. Both branches of the helper below are real and installed
(`react-router-dom` 6.30, `react-hook-form` 7.65):

```tsx
import type { ReactElement, ReactNode } from "react";
import { render, type RenderOptions, type RenderResult } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { FormProvider, useForm } from "react-hook-form";

/** Wraps a component in exactly the providers the packet's `providers:` frontmatter names. */
type Providers = {
  /** frontmatter `providers: ["Router"]` */
  router?: { initialEntries?: string[] };
  /** frontmatter `providers: ["Form"]` */
  form?: { defaultValues?: Record<string, unknown> };
};

function FormHarness({
  defaultValues,
  children,
}: {
  defaultValues?: Record<string, unknown>;
  children: ReactNode;
}) {
  const methods = useForm({ defaultValues });
  return <FormProvider {...methods}>{children}</FormProvider>;
}

function renderWithProviders(
  ui: ReactElement,
  providers: Providers = {},
  options?: Omit<RenderOptions, "wrapper">,
): RenderResult {
  const Wrapper = ({ children }: { children: ReactNode }) => {
    let tree: ReactNode = children;
    if (providers.form) {
      tree = <FormHarness defaultValues={providers.form.defaultValues}>{tree}</FormHarness>;
    }
    if (providers.router) {
      tree = (
        <MemoryRouter initialEntries={providers.router.initialEntries ?? ["/"]}>
          {tree}
        </MemoryRouter>
      );
    }
    return <>{tree}</>;
  };
  return render(ui, { wrapper: Wrapper, ...options });
}
```

Used as:

```tsx
// packet frontmatter: providers: ["Router"]
renderWithProviders(<StepNav />, { router: { initialEntries: ["/onboarding/step-2"] } });

// packet frontmatter: providers: ["Router", "Form"]
renderWithProviders(<AccountStep />, { router: {}, form: { defaultValues: { email: "" } } });

// packet frontmatter: providers: []
render(<Badge label="Verified" />);            // NOT renderWithProviders
```

Trim the helper to what the packet actually needs — if `providers: ["Router"]`, delete the `form`
branch and the `react-hook-form` import rather than shipping dead code that a reader will mistake
for a statement about the component.

**A provider is not a mock.** `MemoryRouter` is here because §5.5 lists `useNavigate` under
`hookOrigins` and a router hook throws outside a router — it makes the component *mountable*, it
does not stand in for it. If you need to observe a navigation, that is a §5.4 oracle row or it is
not asserted at all.

## ⚠️⚠️ Forbidden assertions — the assertion that cannot fail

**This is the most important section in this file.** Read it twice.

> **No assertion may be one that cannot fail.** (Contract §5.9.5.)

The following are **banned outright** as a row's terminal assertion — the assertion the row exists
to make:

```tsx
// ✗ BANNED — every one of these passes against almost anything
expect(onChange).toHaveBeenCalledWith(expect.any(Object));
expect(screen.getByRole("textbox")).toBeDefined();
expect(screen.queryByRole("alert")).toBeTruthy();
expect(result).toMatchObject({});
expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({}));
expect(() => render(<C />)).not.toThrow();
```

Specifically:

- **`expect.any(...)` as a value's sole constraint.** `expect.any(Object)` is satisfied by `{}`, by
  an array, by a `Date`, by the wrong object entirely. It constrains the *type* of a thing the
  oracle never stated a type for, which is a constraint on nothing.
- **`toBeDefined()` / `toBeTruthy()` as a row's terminal assertion.** `getByRole` already threw if
  the element was absent — so `expect(el).toBeDefined()` is asserting that a function which throws
  on failure did not throw. It is unconditionally true by the time it runs. Use
  `toBeInTheDocument()`, which is a real statement about the document, or better, assert the
  property the row is about.
- **`toMatchObject` / `objectContaining` constraining nothing the oracle names.** An empty or
  near-empty shape matcher is decoration. If §5.4 names two fields, constrain those two fields
  exactly; if it names none, do not assert on the argument at all.
- **`not.toThrow()`** as the whole row. "Rendering did not crash" is the weakest possible claim and
  it is already implied by every other assertion in the file.

**The concrete harm.** An assertion that cannot fail **manufactures a green result out of nothing**.
It produces `executed-green` — the top evidence grade this suite can award (§1.7) — for a component
whose behaviour was never observed. Downstream, coverage counts the row, the report counts the row,
a human reads "green" and stops looking, and the component is now *worse* than untested: untested is
honestly untested, but this is a false negative wearing the badge of a pass. Every other rule in
this document is about accuracy. This one is about the suite not lying.

> ### This has already happened here
>
> BLOCKERS **N21**: this exact class of assertion **reached execution through an approved gate in
> the unit suite**, on a target that had already been disqualified twice for it. It was not caught
> by the designer, and it was not caught by the gate. Twice disqualified, and it still shipped.
>
> Which is the reason for the rule that follows: **the reviewer cannot be the only defence.** A
> spec row whose terminal assertion is on the banned list is `not-proven` and is rejected at spec
> review, before a transcriber ever sees it. A transcriber who is handed such a row does not
> transcribe it and does not "strengthen" it into something that would pass — it reports back.

**The test for whether an assertion can fail.** Before writing any assertion, answer in one
sentence: *what concrete change to the component would make this line go red?* If the answer is
"deleting the component", the row is too weak. If the answer is "nothing", delete the line.

## Never assert a rendered string the packet does not state

```tsx
// ✗ WRONG — unless §5.4 states this string, under `literal text` or `aria/role`
expect(screen.getByText("Step 2 of 4")).toBeInTheDocument();
expect(screen.getByRole("button", { name: "Continue →" })).toBeInTheDocument();
```

Every string in a query — a role's `name`, a `getByText` argument, a label, a placeholder — must
appear in the packet's §5.4 table, verbatim, including punctuation, casing and any trailing glyph.

**Why this is the easiest mistake in the suite.** You cannot read application source, so the only
way to obtain a string you were not given is to *run the component and read the DOM back*, then
write down what you saw. That is a **characterization test**: it asserts the DOM the component
happens to produce today, it passes on the first run by construction, and it will fail the next
time someone changes copy — reporting a defect that does not exist. Contract §0 and §5.4 route it
to `not-proven` / `test-defect` (decision 35), and §5.9.3 is blunt about the alternative: a gap in
the packet is **a finding to report, not a reason to go looking**.

The same applies to derived text, conditional rendering, computed class names and layout. All are
observable. None is *stated*. Observable-but-unstated is a non-coverage entry (§9), not an
assertion.

## Mock surface

Mock only what packet §5.5 marks. The rules carry over from the unit suite unchanged, because the
same failures happened:

- **Never mock the component under test**, directly or transitively. A component whose render is
  mocked has been replaced by the test's own opinion of it, and the row proves the test agrees with
  itself. `not-proven`.
- **Never mock a pure library** — `zod`, `date-fns`, `clsx`. If validation or formatting is what
  makes the assertion true, mocking it away means the assertion is about the mock.
- **Do not mock a child component** unless it reaches a boundary itself (§5.5). A child rendered for
  real is what makes the accessible tree the role+name queries run against.
- A binding §5.5 shows **without** a signature has no stated shape. Raise it; do not take a shape
  from this file or any other document.

Reset between tests:

```tsx
beforeEach(() => {
  vi.clearAllMocks();
});
```

`@testing-library/react` auto-cleans between tests under `globals: true`, so no manual `cleanup()`
is needed. Anything stateful the component touches that jsdom carries across tests — `localStorage`
is the one this app hits — is cleared, not mocked:

```tsx
beforeEach(() => localStorage.clear());
```

### HTTP boundaries and `msw`

> ### ⚠️ `msw` is NOT installed in this app today
>
> It is not in `package.json` and `npm i -D msw` has not been run. A staged file importing `msw`
> fails at collection with an unresolved specifier.
>
> Use `msw` **only** where a packet's §5.5 mock surface names an actual HTTP boundary — a `fetch`
> or an api-client the component reaches — and where §5.4 has a row whose observation depends on
> the response. For every other boundary, `vi.mock` on the named module specifier is correct and
> lighter.
>
> Where `msw` *is* the right answer, it **must be installed before the test is written**, and the
> packet's `packages: ["msw"]` frontmatter is what records that. The install is a setup item and a
> blocker on the packet, not something a transcriber does inline. A spec that assumes `msw` against
> a packet that did not declare it is a spec-review finding.

## Live API rows — real calls, backend-contract oracles (decision 64)

A packet §5.10 row marked **live** calls the real QA API. It is the component suite's strongest
evidence short of a browser run (`executed-green-live`), and it is only as honest as its oracle:
**the request fields and response the BACKEND contract states**, never what the component happens
to send or read today.

**React (vitest + jsdom).** jsdom runs under Node, so `fetch` is real and there is no CORS.
Do not mock the boundary for a live row. Build the URL from `process.env.QALC_API_BASE_URL`
(the runner sets it under `ui:component-run --live`) and send the bearer token from the env var
the config names (`api-token-env`) — never a literal. Register whatever the row creates and
delete it in `afterEach` through the contract-stated cleanup call.

**Angular (Karma + real ChromeHeadless).** A real browser enforces CORS, and the environment is not
visible inside it. Live rows reach the API through a **Karma proxy** in the app's `karma.conf.js`
(`proxies: { "/api/": "<QA API base URL>/api/" }`) — an app-repo change, made once by the app team
(handover), never by a transcriber. Import the real `HttpClientModule` and register only the auth
interceptor — never `cache.interceptor`, which memoises GETs and would answer from cache.

**Mocked rows (both stacks)** exist only for states the live API cannot be driven into (a 500, a
timeout). Their bodies go through `contractFixture(slug, status, body)` from `support/contract.ts`
before `msw` (React) or `req.flush` (Angular) sees them — a fixture the backend could never send
throws at arrange time.

**Never exercised live:** a mutating endpoint whose contract states `cleanup: none`. The packet
marks it "mutation not permitted"; it is a declared gap, not a row.

## Async

```tsx
// the element appears after an effect or a resolved promise
expect(await screen.findByRole("alert", { name: "Email already registered" })).toBeInTheDocument();

// a non-element consequence settles asynchronously
await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
```

- **`findBy*` for an element that arrives late.** It retries and then throws with the same rich
  message `getBy*` gives.
- **`waitFor` only for a non-element assertion** — a spy call count, a disabled state flipping.
  Never `waitFor(() => screen.getByRole(...))`; that is `findByRole` written the long way.
- **Never a bare `setTimeout`, and never a bare `await Promise.resolve()`** to "let React settle".
  A fixed delay is a race you have decided to usually win; it is slow when it passes and flaky when
  it does not. `findBy`/`waitFor` poll and then fail with a cause.
- **Never assert merely that something did not throw** — `await expect(act).resolves.not.toThrow()`
  is not an observation. If the packet withdraws the response shape so the component may throw while
  mapping it, follow the unit suite's pattern: **capture the error, never discard it**, and still
  assert the observable that the row exists to prove.

```tsx
let thrown: unknown;
try {
  await user.click(screen.getByRole("button", { name: "Continue" }));
} catch (e) {
  thrown = e;          // kept, so a failure can name its cause
}
expect(onSubmit).toHaveBeenCalledTimes(1);
expect(thrown).toBeUndefined();   // reported WITH the error, not instead of it
```

If the component mounts an async effect (§5.6 will say so), every first assertion in that file is a
`findBy*`. A synchronous `getBy` against a component that renders a loading state first fails on
the loading state and reads like a missing element.

## Portals and overlays

A portalled component renders **outside** the container `render` returns. Packet §5.6 flags this as
`portal: true` / `overlay{}`.

```tsx
// ✗ WRONG — the dialog is in document.body, not in `container`
const { container } = render(<ConfirmDialog open />);
expect(container.querySelector("[role=dialog]")).toBeTruthy();   // also a structure query — doubly wrong

// ✓ RIGHT — `screen` queries document.body
render(<ConfirmDialog open />);
const dialog = screen.getByRole("dialog", { name: "Confirm your email" });
expect(within(dialog).getByRole("button", { name: "Resend" })).toBeInTheDocument();
```

- **Always query `screen`** (which is bound to `document.body`), never the destructured
  `container`. This is why `container` does not appear anywhere else in this document.
- **Scope with `within(dialog)`** once you have the overlay, so a button in the dialog is not
  confused with a same-named button on the page behind it.
- **An overlay must be opened before its contents are queryable.** A closed overlay renders
  nothing; a `getByRole("dialog")` against it fails with "unable to find role=dialog", which reads
  like a bug and is not one. Open it the way a user would, and `await`:

```tsx
const user = userEvent.setup();
render(<AccountStep />);

await user.click(screen.getByRole("button", { name: "Change email" }));

const dialog = await screen.findByRole("dialog", { name: "Change your email" });
expect(within(dialog).getByRole("textbox", { name: "New email" })).toBeInTheDocument();
```

Note `findByRole` after the click: Radix-based overlays mount asynchronously. Note also that the
open-interaction itself is only legal if §5.4 states the trigger's role and name — if it does not,
the overlay's contents are unreachable and the row is a non-coverage entry, not a guess at which
button opens it.

## Naming

```
describe("<ComponentName>", () => {
  it("<states the observable the row asserts> (§5.4 row N)", () => { … });
});
```

One `it` per §5.4 oracle row. Never loop several rows into one assertion — a failure must name
which row broke, and a `forEach` over a table of expectations reports the first break and hides the
rest.

The `(§5.4 row N)` citation is required, not decorative. It is how spec review checks in one pass
that every assertion has an oracle behind it, and how a triager decides in seconds whether a red is
a product bug or a test defect. An `it` with no citation is an assertion with no oracle.

## Never

- Query by CSS class, `querySelector`, or DOM position.
- Use `getByTestId` without a comment naming the §5.4 row and why role+name could not serve.
- Use `queryBy*` for a presence assertion.
- Write a terminal assertion that cannot fail — `expect.any(...)` alone, `toBeDefined()`,
  `toBeTruthy()`, an empty `toMatchObject`, `not.toThrow()`.
- Assert a rendered string, label, count, class or attribute the packet does not state.
- Assert a callback's argument shape where §5.4 licenses only that it fired.
- Mock the component under test, or a pure library.
- Wrap in providers a component whose packet lists none.
- Import `msw` until it is installed and the packet declares it.
- Use `fireEvent` where `userEvent` applies, or call `user.*` without `await`.
- Use a bare `setTimeout` to wait for anything.
- Query the `container` returned by `render` for a portalled element.
- Write the file as `.ts` — it must be `.tsx`.
- Touch a human-authored test elsewhere in `src/` — those are measured, never amended
  (decision 38, ACCEPTANCE B1/B2).

## Before handing off

The transcriber writes **exactly one file**, at the path the packet's `test-file` frontmatter
names, carrying the §6 provenance header verbatim, and type-checks it with:

```
npx tsc --noEmit -p tsconfig.app.json --types vitest/globals,vite/client
```

Never the file form of that command — it ignores `tsconfig` and falsely reports `@/*` as
unresolvable. The transcriber does not run the test; the runner does, and the runner validates the
header's `packet-hash` and `graph-hash` against the run state before executing, failing the stage on
a mismatch.
