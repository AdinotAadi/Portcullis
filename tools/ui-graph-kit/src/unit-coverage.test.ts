/**
 * `executed-green` needs execution evidence to reach it. A Karma run records
 * the STAGED path; promotion renames it; the lookup is by the promoted path.
 * Without the mapping below, 129 passing tests across four runs on
 * ArconPasswordApp left every promoted module at `asserted`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { discoverResultsFiles, greenFilesFrom } from "./unit-coverage.js";
import { testFileHashes } from "./provenance.js";

const results = (dir: string, name: string, tests: { file: string; status: string }[], mtime: number) => {
  const f = path.join(dir, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ tool: "ui:unit-run", tests }), "utf8");
  fs.utimesSync(f, mtime, mtime);
  return f;
};

test("unit-coverage execution evidence", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-uc-"));
  const staged = "src/__tests__/qalc/unit/staged/app.x.service.staged.ts";

  await t.test("a passing staged file also counts for its promoted name", () => {
    const f = results(root, "a.json", [{ file: staged, status: "passed" }], 1_000);
    const g = greenFilesFrom(f);
    assert.ok(g.has(staged));
    assert.ok(g.has("src/__tests__/qalc/unit/app.x.service.spec.ts"), "Karma promotes to .spec.ts");
    assert.ok(g.has("src/__tests__/qalc/unit/app.x.service.test.ts"), "vitest promotes to .test.ts");
  });

  await t.test("the newest run's verdict on a file wins", () => {
    const green = results(root, "old.json", [{ file: staged, status: "passed" }], 1_000);
    const red = results(root, "new.json", [{ file: staged, status: "failed" }], 2_000);
    assert.equal(greenFilesFrom([green, red]).has(staged), false, "went red later — not green");
    assert.equal(greenFilesFrom([red, green]).has(staged), true);
  });

  await t.test("a green result belongs to the file content that ran: an amended file loses it", () => {
    const promoted = "src/__tests__/qalc/unit/app.y.service.spec.ts";
    const stagedY = "src/__tests__/qalc/unit/staged/app.y.service.staged.ts";
    const write = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    write(stagedY, "// version 1\n");
    const f = path.join(root, "hashed.json");
    fs.writeFileSync(
      f,
      JSON.stringify({
        tool: "ui:karma-run",
        tests: [{ file: stagedY, status: "passed" }],
        run: { fileHashes: testFileHashes(root, [stagedY]) },
      }),
    );
    // Promotion renames the file that ran: the promoted name keeps the credit.
    fs.renameSync(path.join(root, stagedY), path.join(root, promoted));
    assert.ok(greenFilesFrom(f, root).has(promoted));
    // A maintenance amendment rewrites the promoted file: the old green no longer covers it.
    write(promoted, "// version 2\n");
    assert.equal(greenFilesFrom(f, root).has(promoted), false);
    // Without a root (or with results that predate hashes) the old behaviour stands.
    assert.ok(greenFilesFrom(f).has(promoted));
  });

  await t.test("with no --results, every run's results are found, oldest first", () => {
    const a = results(root, "runs/r1/results/results.json", [], 3_000);
    const b = results(root, "runs/r2/results/results.json", [], 1_000);
    const own = results(root, "ui-graph-out/results.json", [], 2_000);
    assert.deepEqual(discoverResultsFiles(root, path.join(root, "ui-graph-out")), [b, own, a]);
  });

  fs.rmSync(root, { recursive: true, force: true });
});
