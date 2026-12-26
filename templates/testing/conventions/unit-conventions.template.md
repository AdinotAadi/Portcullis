<!-- ───────────────────────────────────────────────────────────────────────
     QALC unit-conventions — TEMPLATE, not a drop-in.

     Copy to the path your app declares as `unit.conventions` in
     qa-pipeline.config.yaml. Both unit agents HALT without it.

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

# Unit-suite conventions — idv-saas-onboarding

How a QALC `unit` test is written in this app. The designer and transcriber read this and
nothing else about the app.

## Runner

vitest 3.2.4, jsdom environment, `globals: true` — `describe` / `it` / `expect` / `vi` /
`beforeEach` are all available **without import**. The app's own `vitest.config.ts` supplies
`setupFiles` (`src/test/setup.ts`, which installs jest-dom matchers) and the `@` → `src` alias.

> ### ⚠️ Do NOT import from `vitest`
>
> `globals: true` already provides every binding, and importing them **breaks `vi.mock`**.
>
> `vi.mock` is hoisted above all imports. If its factory calls `vi.fn()` while `vi` is an
> *imported* binding, the factory runs before that import initialises and the file dies at
> collection with:
>
> ```
> ReferenceError: Cannot access '__vi_import_1__' before initialization
> ```
>
> This is a runtime hoisting error, so `tsc --noEmit` passes and the file still cannot run.
> Observed on a real generated test this session.
>
> Use the globals. If a factory genuinely must close over a value, declare it with
> `vi.hoisted()`, which is hoisted alongside the mock:
>
> ```ts
> const { sentinel } = vi.hoisted(() => ({ sentinel: Symbol("x") }));
> ```

## Imports

Always the alias form the packet's `import:` field gives, verbatim:

```ts
import { authService } from "@/services/authService";
```

Never a relative path. Never an import the packet's §5.2 does not list.

## Mocking

`vi.mock` with the same alias specifier the packet names in §5.5, hoisted:

```ts
// No `import { vi } from "vitest"` — see the warning above.
vi.mock("@/lib/api", () => ({
  apiRequest: vi.fn(),
  ApiError: class ApiError extends Error {},
}));
```

> ### ⚠️ A factory-local class must not share a name with an imported binding
>
> If the test imports a binding in order to assert on it **and** the factory declares a
> replacement with the same name, vitest's hoisting transform rewrites the factory's reference
> back to the *import* — which has not initialised — and the file dies at collection with the
> same `__vi_import_1__` error. Observed on a real generated test this session.
>
> ```ts
> import { apiRequest, ApiError } from "@/lib/api";   // to assert on
>
> vi.mock("@/lib/api", () => {
>   class MockApiError extends Error { … }            // NOT `class ApiError`
>   return { ApiError: MockApiError, apiRequest: vi.fn() };
> });
> ```
>
> Widening a stub to preserve evidence (recording the constructor argument, say) is correct and
> encouraged — it is the **name** that must differ, not the shape.

Reset between tests so one test's calls never leak into the next:

```ts
beforeEach(() => {
  vi.clearAllMocks();
});
```

**Only mock what §5.5 marks MOCK.** Anything marked "do not mock" runs for real.

> **Note on `@/lib/storage`.** The packet may mark it "do not mock". It reads and writes
> `localStorage`, which exists in jsdom, so it does run for real — but it is **stateful across
> tests**. Clear it in `beforeEach` rather than mocking it:
> ```ts
> beforeEach(() => localStorage.clear());
> ```

## Asserting an api-client

The oracle is method + path template (packet §5.4). Assert on the call the mocked client
received — that is the observable boundary.

**Take the call shape from packet §5.2, never from this file.** §5.2 states each export's
declared signature, e.g. `apiRequest(path: string, init?: ApiRequestOptions)`. Build the
assertion to match that signature:

```ts
// shape follows §5.2 — this is an ILLUSTRATION of the form, not a statement about any app
expect(<mockedFn>).toHaveBeenCalledWith(
  <first argument, shaped per §5.2>,
  expect.objectContaining({ /* only fields §5.4 states */ }),
);
```

> **Why this file no longer prescribes a concrete call shape.** It used to, and the shape was
> wrong. It showed a one-argument object call, `toHaveBeenCalledWith(expect.objectContaining({
> method, path }))`, against a client whose real signature is `apiRequest(path, init?)`. Three
> specs cited that example as authority — it was the only evidence available, because §5.2 then
> carried arity and no types — and all 16 of their api-client assertions were unmatchable. The
> application had issued the correct method and path on every one of the twelve observed calls.
>
> A conventions file is **not an observation of the application**. It describes form. The packet
> describes the app. Where the two appear to disagree, the packet wins, and if the packet does
> not state what you need, that is a question — not a licence to infer it from here.

If §5.2 shows a parameter as `a1` with no type, its shape is **not stated**. Raise it; do not
guess it, and do not reshape an assertion until it passes.

## Asserting a schema

The oracle is the field -> rule table in packet §5.4. Define the helper once, immediately after
the import block, and use only these three forms. Do not invent a fourth.

```ts
type Issue = { path: string; message: string };
const issues = (r: { success: boolean; error?: { issues: { path: (string | number)[]; message: string }[] } }): Issue[] =>
  r.success ? [] : (r.error?.issues ?? []).map((i) => ({ path: i.path.join("."), message: i.message }));
```

**PARSE-OK** — a fixture that satisfies every rule. **Assert the issue list FIRST:**

```ts
const r = accountSchemaBase.safeParse(VALID_ACCOUNT_BASE);
expect(issues(r).map((i) => i.path)).toEqual([]);   //  <- names the offending fields on failure
expect(r.success).toBe(true);
expect(r.success && r.data).toEqual(VALID_ACCOUNT_BASE);
```

The ordering is not style. With `expect(r.success).toBe(true)` first, a failure reports only
`expected false to be true` and the offending field names never reach `results.json` — a triager
then has to re-derive from scratch what the run already knew. Issue-list-first reports
`expected [ 'email', 'confirmEmail' ] to deeply equal []`, which names the cause outright. Use
the **paths-only** form: vitest's diff limiter elides object entries (`…(1)`) but prints bare
strings whole, so the object form loses names the paths form keeps. It costs nothing — `issues`
returns `[]` on success, so the added line is a no-op on green.

**FAIL-FIELD** — a fixture violating exactly one NAMED rule, asserting the field it fails on:

```ts
expect(issues(r).map((i) => i.path)).toContain("otp");
```

**FAIL-MSG** — the same, where §5.4 states the message verbatim. Prefer this whenever a message
exists:

```ts
expect(issues(r)).toContainEqual({ path: "otp", message: "Enter the 6-digit OTP." });
```

FAIL-MSG is strictly stronger than FAIL-FIELD. A path can carry several rules — `password` may
have a length rule and four regex rules, all reporting at `"password"` — so a path assertion
cannot tell you which one fired, and will pass against a fixture that violates a different rule
on the same field. The exact message is the rule's fingerprint.

**Every negative fixture must be otherwise VALID.** Start from the PARSE-OK fixture and break one
field. A fixture missing required fields is rejected wholesale, `expect(r.success).toBe(false)`
becomes trivially true, and the row proves only that *something* was wrong — not that the rule it
names did the work.

**Include every field §5.4 lists, including those under the "cannot state as a rule" table.**
Those are real and usually required. Omitting them is what makes a whole schema's positive rows
fail on `…=Required` for a reason no table explains. If §5.4 gives no rule for such a field, use a
plainly-valid value and do not assert anything about it.

## Naming

```
describe("<exported name>", () => {
  it("<states the rule being asserted>", () => { … });
});
```

One `it` per oracle row. Never loop several oracle rows into one assertion — a failure must
name which rule broke.

## Invoking when the response shape is unstated

A packet that withdraws response shapes leaves the module free to throw while mapping a stub's
value. The request has already been issued at that point, so the oracle is still observable — but
**capture the error, never discard it**:

```ts
let thrown: unknown;
try {
  await svc.member(arg);
} catch (e) {
  thrown = e;           // kept, so a failure can name its cause
}
expect(mockedFn).toHaveBeenCalledTimes(1);
expect(mockedFn).toHaveBeenCalledWith(/* per §5.2 + §5.4 */);
```

> **Why `.catch(() => undefined)` is not good enough.** A spec claimed it "discards post-request
> failures only — it cannot hide a missing request". Half true. It does still fail the row, via
> `toHaveBeenCalledTimes(1)`. But it also swallows **pre-request** errors, and when two rows were
> called with a wrongly-shaped argument the thrown `TypeError` was discarded and `got 0 times` was
> the entire record. Triage could then only reach a medium-confidence verdict on what would
> otherwise have been obvious. Keep the error; include it in the failure message if the row fails.

## Never

- Mock the module under test.
- Mock a pure library (`zod`, `date-fns`) to make an assertion pass.
- Assert only that a call did not throw.
- Assert an error message the packet did not state.
- Touch a human-authored test elsewhere in `src/` — those are measured, never amended.
