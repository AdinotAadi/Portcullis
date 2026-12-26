/**
 * Run-error `kind` (decision 66, Prep) for the Playwright runner.
 *
 * A top-level error in Playwright's report — a config error, "No tests found",
 * a spec that does not compile — happened outside every test, so no per-test
 * result accounts for it: it must be `fatal`. The same normaliser builds
 * per-test errors, which must stay kind-free.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeError, reportRunError } from "./run.js";
import { fatalRunErrors } from "./vitest-run.js";

test("reportRunError", async (t) => {
  await t.test("a report-level compile error is fatal and keeps its location", () => {
    const e = reportRunError({
      message: "SyntaxError: Unexpected token '}'",
      location: { file: "e2e/qalc/websm.login.spec.ts", line: 12 },
    });
    assert.equal(e.kind, "fatal");
    assert.match(e.message, /websm\.login\.spec\.ts:12/);
    assert.deepEqual(fatalRunErrors([e]), [e.message]);
  });

  await t.test("\"No tests found\" is fatal", () => {
    assert.equal(reportRunError({ message: "Error: No tests found" }).kind, "fatal");
  });

  await t.test("a per-test error from normalizeError carries no kind", () => {
    assert.equal("kind" in normalizeError({ message: "expect(received).toBe(expected)" }), false);
  });
});
