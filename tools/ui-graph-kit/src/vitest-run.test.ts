/**
 * Run-error `kind` (decision 66, Prep) for the vitest runner, and the
 * `fatalRunErrors` helper every runner's results are read through.
 *
 * `ui:confirm prep` tells an uninterpretable run from one that only carries
 * warnings by this field alone. The failure that matters is the quiet one: a
 * fatal error that reads as non-fatal sends judges after per-test results the
 * run never produced. So the missing-kind case — every results file written
 * before the field existed — is tested to fail CLOSED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { collectionGapErrors, fatalRunErrors } from "./vitest-run.js";

const ROOT = "D:/apps/websm_ui";
const STAGED = "src/__tests__/qalc/unit/staged/websm.orders.staged.ts";
const OTHER = "src/__tests__/qalc/unit/staged/websm.cart.staged.ts";

test("fatalRunErrors", async (t) => {
  await t.test("a MISSING kind is fatal — old results files fail closed", () => {
    assert.deepEqual(fatalRunErrors([{ message: "vitest emitted no JSON report" }]), [
      "vitest emitted no JSON report",
    ]);
  });

  await t.test("only `non-fatal` is let through; `fatal` and unknown kinds are kept", () => {
    const errors = [
      { message: "a", kind: "fatal" },
      { message: "b", kind: "non-fatal" },
      { message: "c" },
      // A kind this reader does not know cannot vouch for the run either.
      { message: "d", kind: "warning" },
    ];
    assert.deepEqual(fatalRunErrors(errors), ["a", "c", "d"]);
  });

  await t.test("an all-non-fatal run has no fatal errors", () => {
    assert.deepEqual(fatalRunErrors([{ message: "counts are exact", kind: "non-fatal" }]), []);
    assert.deepEqual(fatalRunErrors([]), []);
  });
});

test("collectionGapErrors", async (t) => {
  const base = {
    root: ROOT,
    // Absolute: vitest-run's `relFile` resolves against the process cwd, not
    // `root`, so a relative path here would depend on where the test runs.
    present: [`${ROOT}/${STAGED}`, `${ROOT}/${OTHER}`],
    suiteFailures: [] as { file: string; message: string }[],
    reporterParsed: true,
    command: "vitest run --config vitest.qalc.config.ts",
  };

  await t.test("a file that crashed at collection is a fatal run error naming the cause", () => {
    const errors = collectionGapErrors({
      ...base,
      specsExecuted: [OTHER],
      suiteFailures: [{ file: STAGED, message: "ReferenceError: Cannot access 'mock' before initialization" }],
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /failed during collection — NO tests ran/);
    assert.equal(errors[0].kind, "fatal");
  });

  await t.test("a file that collected nothing with no recorded cause is fatal too", () => {
    const errors = collectionGapErrors({ ...base, specsExecuted: [OTHER] });
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /produced NO tests/);
    assert.equal(errors[0].kind, "fatal");
    assert.deepEqual(fatalRunErrors(errors), [errors[0].message]);
  });

  await t.test("every requested file collected: no run error", () => {
    assert.deepEqual(collectionGapErrors({ ...base, specsExecuted: [STAGED, OTHER] }), []);
  });

  await t.test("no parsed report: nothing claimed here (the no-report error covers it)", () => {
    assert.deepEqual(collectionGapErrors({ ...base, specsExecuted: [], reporterParsed: false }), []);
  });
});
