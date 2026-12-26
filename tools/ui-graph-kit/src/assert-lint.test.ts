/**
 * `lintAssertions` — N21 / S4.
 *
 * Each rule gets one case that must fire and one near-miss that must not: the
 * lint is only worth running if a finding is never a judgement call.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { lintAssertions } from "./assert-lint.js";

const rules = (src: string, suite: "unit" | "component" | "automation" = "unit") =>
  lintAssertions(src, "x.staged.ts", suite).map((f) => f.rule);

test("lintAssertions", async (t) => {
  await t.test("no-assertion: a test with no expect fires; an expect* helper counts", () => {
    assert.deepEqual(rules(`it("a", () => { doThing(); });`), ["no-assertion"]);
    assert.deepEqual(rules(`test("a", async ({ page }) => { await expectApi(page, {}); });`), []);
  });

  await t.test("weak-terminal: toBeDefined / toBeTruthy / not.toBeNull as the LAST assertion", () => {
    assert.deepEqual(rules(`it("a", () => { expect(f()).toBeDefined(); });`), ["weak-terminal"]);
    assert.deepEqual(rules(`it("a", () => { expect(x).not.toBeNull(); });`), ["weak-terminal"]);
    // A weak check followed by a real one is fine — only the terminal matters.
    assert.deepEqual(rules(`it("a", () => { expect(x).toBeDefined(); expect(x.id).toBe(3); });`), []);
    // not.toBeDefined is a real assertion (it asserts absence).
    assert.deepEqual(rules(`it("a", () => { expect(x).not.toBeDefined(); });`), []);
  });

  await t.test("any-only: every expected arg is an any-matcher — the run-…-1745 shape", () => {
    assert.deepEqual(rules(`it("a", () => { expect(v).toEqual(expect.any(String)); });`), ["any-only"]);
    assert.deepEqual(
      rules(`it("a", () => { expect(spy).toHaveBeenCalledWith(expect.anything(), expect.any(Object)); });`),
      ["any-only"],
    );
    assert.deepEqual(rules(`it("a", () => { expect(spy).toHaveBeenCalledWith("/api/x", expect.any(Object)); });`), []);
    // jasmine (Angular) spelling of the same thing.
    assert.deepEqual(rules(`it("a", () => { expect(v).toEqual(jasmine.any(String)); });`), ["any-only"]);
  });

  await t.test("pins-nothing: toMatchObject / objectContaining with no concrete value", () => {
    assert.deepEqual(rules(`it("a", () => { expect(r).toMatchObject({}); });`), ["pins-nothing"]);
    assert.deepEqual(
      rules(`it("a", () => { expect(r).toMatchObject({ id: expect.any(Number), name: expect.any(String) }); });`),
      ["pins-nothing"],
    );
    assert.deepEqual(
      rules(`it("a", () => { expect(r).toEqual(expect.objectContaining({ id: expect.any(Number) })); });`),
      ["any-only"],
    );
    assert.deepEqual(rules(`it("a", () => { expect(r).toMatchObject({ id: 3, name: expect.any(String) }); });`), []);
    // A spread is unknown content — never guessed at.
    assert.deepEqual(rules(`it("a", () => { expect(r).toMatchObject({ ...base }); });`), []);
  });

  await t.test("unfixtured-test: automation only, and only for `test`", () => {
    const src = `import { test, expect } from "@playwright/test";\ntest("a", async ({ page }) => { await expect(page).toHaveURL("/x"); });`;
    assert.deepEqual(rules(src, "automation"), ["unfixtured-test"]);
    assert.deepEqual(rules(src, "unit"), []);
    const ok = `import { expect } from "@playwright/test";\nimport { test } from "../support/trace.fixture";\ntest("a", async ({ page }) => { await expect(page).toHaveURL("/x"); });`;
    assert.deepEqual(rules(ok, "automation"), []);
  });

  await t.test("describe / hooks are not tests", () => {
    assert.deepEqual(
      rules(`describe("s", () => { beforeEach(() => { setup(); }); it("a", () => { expect(1 + 1).toBe(2); }); });`),
      [],
    );
    assert.deepEqual(rules(`test.describe("s", () => { test.beforeEach(async () => {}); });`, "automation"), []);
  });
});
