/**
 * Acceptance tests for the promotion rule.
 *
 * Promotion is the only step that puts generated code where `npm test` will
 * run it, so the rule it enforces is the last thing standing between a red
 * pipeline and a developer's suite. It was previously configured and read by
 * nothing; these tests exist so it is enforced rather than remembered.
 *
 *   npx tsx --test src/promote.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { earnedPromotion, promote, promotedExtFor } from "./promote.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

const R = (tests: { file: string; status: string }[], errors: { message: string; kind?: string }[] = []) => ({
  run: { errors, exitCode: errors.length ? 1 : 0 },
  tests,
});

describe("earnedPromotion", () => {
  test("all passing is green", () => {
    const v = earnedPromotion(
      R([
        { file: "src/__tests__/qalc/unit/staged/a.staged.ts", status: "passed" },
        { file: "src/__tests__/qalc/unit/staged/a.staged.ts", status: "passed" },
      ]),
      "a.staged.ts",
    );
    assert.equal(v.ok, true);
    assert.deepEqual(v.tests, { total: 2, passed: 2, failed: 0 });
  });

  test("ANY failure refuses", () => {
    const v = earnedPromotion(
      R([
        { file: "x/a.staged.ts", status: "passed" },
        { file: "x/a.staged.ts", status: "failed" },
      ]),
      "a.staged.ts",
    );
    assert.equal(v.ok, false);
    assert.match(v.reason, /1 of 2 test\(s\) failed/);
  });

  test("ZERO tests refuses — a file that collects nothing is not green", () => {
    const v = earnedPromotion(R([]), "a.staged.ts");
    assert.equal(v.ok, false);
    assert.match(v.reason, /no tests ran/);
  });

  test("a run-level error refuses even when every test passed", () => {
    const v = earnedPromotion(
      R([{ file: "x/a.staged.ts", status: "passed" }], [{ message: "failed during collection" }]),
      "a.staged.ts",
    );
    assert.equal(v.ok, false);
    assert.match(v.reason, /run-level error/);
  });

  test("skipped tests are not passes", () => {
    const v = earnedPromotion(
      R([
        { file: "x/a.staged.ts", status: "passed" },
        { file: "x/a.staged.ts", status: "skipped" },
      ]),
      "a.staged.ts",
    );
    assert.equal(v.ok, false);
    assert.match(v.reason, /neither passed nor failed/);
  });

  test("another target's failures do not block this one", () => {
    const v = earnedPromotion(
      R([
        { file: "x/a.staged.ts", status: "passed" },
        { file: "x/b.staged.ts", status: "failed" },
      ]),
      "a.staged.ts",
    );
    assert.equal(v.ok, true, "results are filtered to this target's file");
  });

  const GREEN = [{ file: "src/staged/a.staged.ts", status: "passed" }];

  test("D10: all green + only a non-fatal run error promotes, with a note", () => {
    const v = earnedPromotion(
      R(GREEN, [{ message: "partial attribution", kind: "non-fatal" }]),
      "a.staged.ts",
    );
    assert.equal(v.ok, true);
    assert.match(v.reason, /promoted with 1 non-fatal run note\(s\): partial attribution/);
  });

  test("D10: a fatal run error alongside a non-fatal one still refuses", () => {
    const v = earnedPromotion(
      R(GREEN, [
        { message: "partial attribution", kind: "non-fatal" },
        { message: "boom", kind: "fatal" },
      ]),
      "a.staged.ts",
    );
    assert.equal(v.ok, false);
    assert.match(v.reason, /boom/);
  });

  test("D10: a run error with no kind is fatal (fail closed)", () => {
    const v = earnedPromotion(R(GREEN, [{ message: "legacy" }]), "a.staged.ts");
    assert.equal(v.ok, false);
  });

  test("D10: non-fatal errors do not rescue a failing run", () => {
    const v = earnedPromotion(
      R([{ file: "src/staged/a.staged.ts", status: "failed" }], [{ message: "w", kind: "non-fatal" }]),
      "a.staged.ts",
    );
    assert.equal(v.ok, false);
  });

  test("path separators and case do not change the verdict", () => {
    const v = earnedPromotion(
      R([{ file: ["src","__tests__","qalc","unit","staged","A.Staged.ts"].join(String.fromCharCode(92)), status: "passed" }]),
      "a.staged.ts",
    );
    assert.equal(v.ok, true);
  });
});


describe("promoted extension — U8", () => {
  test("Angular promotes to .spec.ts, because that is what ng test collects", () => {
    // `src/test.ts` globs require.context(/.spec.ts$/) and collects nothing
    // else. A `.test.ts` there would look promoted, never run, and still be
    // scored `executed-green` by the ladder, whose TEST_FILE regex accepts
    // both spellings. That is N35 manufactured by QALC itself.
    assert.equal(promotedExtFor("angular"), ".spec.ts");
  });

  test("React, and an unset stack, promote to .test.ts", () => {
    assert.equal(promotedExtFor("react"), ".test.ts");
    assert.equal(promotedExtFor(null), ".test.ts", "absent stack must keep every existing app's behaviour");
  });
});

describe("promote() on disk", () => {
  const scratch = () =>
    fs.mkdtempSync(nodePath.join(os.tmpdir(), "qalc-promote-"));

  const setup = (stagedFile: string) => {
    const root = scratch();
    fs.mkdirSync(nodePath.join(root, "staged"), { recursive: true });
    fs.mkdirSync(nodePath.join(root, "tests"), { recursive: true });
    fs.writeFileSync(nodePath.join(root, "staged", stagedFile), "// staged");
    return root;
  };

  test("an Angular target lands as .spec.ts with its header intact", () => {
    const root = setup("svc.staged.ts");
    const out = promote({
      root,
      suite: "unit",
      dir: "tests",
      staged: "staged",
      promoteOn: "executed-green",
      promotedExt: promotedExtFor("angular"),
      results: R([{ file: "staged/svc.staged.ts", status: "passed" }]),
      targets: ["svc"],
      dryRun: false,
      force: false,
    });
    assert.equal(out[0].verdict, "promoted", out[0].reason);
    assert.ok(fs.existsSync(nodePath.join(root, "tests", "svc.spec.ts")));
    assert.ok(!fs.existsSync(nodePath.join(root, "tests", "svc.test.ts")));
    assert.equal(
      fs.readFileSync(nodePath.join(root, "tests", "svc.spec.ts"), "utf8"),
      "// staged",
      "the rename must not touch content — provenance survives promotion",
    );
  });

  test("a LIVE-green component test promotes into live/, never the default tree", () => {
    const root = setup("Form.staged.ts");
    const out = promote({
      root,
      suite: "component",
      dir: "tests",
      staged: "staged",
      promoteOn: "executed-green",
      promotedExt: ".test.ts",
      results: { ...R([{ file: "staged/Form.staged.ts", status: "passed" }]), evidence: "executed-green-live" },
      targets: ["Form"],
      dryRun: false,
      force: false,
    });
    assert.equal(out[0].verdict, "promoted", out[0].reason);
    assert.ok(fs.existsSync(nodePath.join(root, "tests", "live", "Form.test.ts")));
    assert.ok(!fs.existsSync(nodePath.join(root, "tests", "Form.test.ts")));
  });

  test("a discovered .staged.tsx target is not reported missing", () => {
    // It was accepted by discovery and then rebuilt as `.staged.ts`, so the
    // path did not exist and the run said `no staged file` about a file it
    // had just listed.
    const root = setup("widget.staged.tsx");
    const out = promote({
      root,
      suite: "component",
      dir: "tests",
      staged: "staged",
      promoteOn: "executed-green",
      promotedExt: ".test.tsx",
      stagedExt: { widget: ".staged.tsx" },
      results: R([{ file: "staged/widget.staged.tsx", status: "passed" }]),
      targets: ["widget"],
      dryRun: false,
      force: false,
    });
    assert.equal(out[0].verdict, "promoted", out[0].reason);
    assert.ok(fs.existsSync(nodePath.join(root, "tests", "widget.test.tsx")));
  });

  test("a failing target is refused whatever the extension", () => {
    const root = setup("svc.staged.ts");
    const out = promote({
      root,
      suite: "unit",
      dir: "tests",
      staged: "staged",
      promoteOn: "executed-green",
      promotedExt: ".spec.ts",
      results: R([{ file: "staged/svc.staged.ts", status: "failed" }]),
      targets: ["svc"],
      dryRun: false,
      force: false,
    });
    assert.equal(out[0].verdict, "refused");
    assert.ok(!fs.existsSync(nodePath.join(root, "tests", "svc.spec.ts")));
    assert.ok(
      fs.existsSync(nodePath.join(root, "staged", "svc.staged.ts")),
      "a refused target stays staged; nothing is half-moved",
    );
  });
});
