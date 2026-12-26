/**
 * Preflight names the command that produces the artefact it is missing.
 *
 * The artifact-freshness check guards two files written by two different
 * scripts. Naming the scan command for a missing `coverage.json` sent a reader
 * to re-run the scan, which rewrites the graph they already had and leaves
 * coverage.json exactly as absent as before — so the same FAIL came back and
 * the instruction read as broken.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { coverageCommand, rescanCommand } from "./preflight.js";

/** An app whose package.json carries the scripts `install.mjs` writes. */
function appRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-pf-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      scripts: {
        "ui:graph": "tsx scripts/ui-graph/index.ts",
        "ui:coverage": "tsx scripts/ui-graph/coverage.ts",
        "ui:unit-coverage": "tsx scripts/ui-graph/unit-coverage.ts",
        "ui:component-coverage": "tsx scripts/ui-graph/component-coverage.ts",
      },
    }),
    "utf8",
  );
  return root;
}

test("preflight command hints", async (t) => {
  const root = appRoot();

  await t.test("the graph is rescanned with ui:graph", () => {
    assert.equal(rescanCommand(root), "npm run ui:graph");
  });

  await t.test("coverage.json comes from ui:coverage, NOT from ui:graph", () => {
    assert.equal(coverageCommand(root, null), "npm run ui:coverage");
    assert.equal(coverageCommand(root, "e2e"), "npm run ui:coverage");
    assert.notEqual(
      coverageCommand(root, null),
      rescanCommand(root),
      "the two artefacts are written by two different scripts",
    );
  });

  await t.test("each jsdom suite names its own coverage script", () => {
    assert.equal(coverageCommand(root, "unit"), "npm run ui:unit-coverage");
    assert.equal(coverageCommand(root, "component"), "npm run ui:component-coverage");
  });

  await t.test("an app with no matching script gets a runnable fallback", () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-pf-bare-"));
    fs.writeFileSync(path.join(bare, "package.json"), JSON.stringify({ scripts: {} }), "utf8");
    assert.match(coverageCommand(bare, null), /tsx scripts\/ui-graph\/coverage\.ts/);
    assert.match(coverageCommand(bare, "unit"), /tsx scripts\/ui-graph\/unit-coverage\.ts/);
    fs.rmSync(bare, { recursive: true, force: true });
  });

  fs.rmSync(root, { recursive: true, force: true });
});
