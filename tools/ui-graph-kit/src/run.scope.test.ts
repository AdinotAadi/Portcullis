/**
 * `isRequested` — the scope guard's comparison.
 *
 * The guard exists to catch a run that executed something nobody asked for.
 * Before this it compared a root-relative request against a `testDir`-relative
 * result by set membership, so it fired on every correctly-scoped run under a
 * config that sets `testDir` — which QALC's own config does.
 *
 * Both halves matter and both are tested: a correct run must be silent, and a
 * genuinely out-of-scope file must still be caught. A fix that only achieved
 * the first would be a mute button on a real failure mode.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { isRequested } from "./run.js";

test("isRequested", async (t) => {
  const requested = ["e2e/qalc/websm.login.spec.ts"];

  await t.test("THE defect: a testDir-relative result matches a root-relative request", () => {
    assert.equal(isRequested("websm.login.spec.ts", requested), true);
  });

  await t.test("an identical path still matches", () => {
    assert.equal(isRequested("e2e/qalc/websm.login.spec.ts", requested), true);
  });

  await t.test("a genuinely different spec is STILL caught", () => {
    // The half that must not regress. Without this the fix is a mute button.
    assert.equal(isRequested("e2e/qalc/other.spec.ts", requested), false);
    assert.equal(isRequested("smoke.spec.ts", requested), false);
  });

  await t.test("a suffix that starts mid-segment does NOT match", () => {
    // `login.spec.ts` must not swallow `admin-login.spec.ts`. This is the whole
    // reason the check is a segment-boundary test and not `.endsWith()`.
    assert.equal(isRequested("admin-websm.login.spec.ts", requested), false);
    assert.equal(isRequested("e2e/qalc/x-websm.login.spec.ts", requested), false);
  });

  await t.test("windows separators and ./ prefixes normalise", () => {
    assert.equal(isRequested("e2e\\qalc\\websm.login.spec.ts", requested), true);
    assert.equal(isRequested("./websm.login.spec.ts", requested), true);
    assert.equal(isRequested("websm.login.spec.ts", ["./e2e/qalc/websm.login.spec.ts"]), true);
  });

  await t.test("the direction of the containment does not matter", () => {
    // Either side may be the longer one, depending on whose root is deeper.
    assert.equal(isRequested("e2e/qalc/a.spec.ts", ["a.spec.ts"]), true);
    assert.equal(isRequested("a.spec.ts", ["e2e/qalc/a.spec.ts"]), true);
  });

  await t.test("an empty request list matches nothing", () => {
    // A run with no declared scope has not been scoped; every file is
    // unexpected, which is the honest reading.
    assert.equal(isRequested("anything.spec.ts", []), false);
  });
});
