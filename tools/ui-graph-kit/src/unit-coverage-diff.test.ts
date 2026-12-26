/**
 * `ui:unit-coverage-diff` — S9a (T3.6b, U19's QALC half).
 *
 * One throwaway app dir with a tsconfig alias, module packets written the way
 * module-backlog.ts writes them, QALC staged files (React vitest and Angular
 * Jasmine) and a hand-made results.json.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  analyzeTestFile,
  citedRows,
  computeUnitCoverageDiff,
  main,
  parseModulePacket,
  parseOracleRows,
} from "./unit-coverage-diff.js";

function packet(id: string, spec: string, file: string, exports: string[], table: string): string {
  return (
    `---\npacket: ${id}\nsuite: unit\nimport: "${spec}"\npacket-hash: x\napi-contracts: []\n---\n\n# ${id}\n` +
    `## 5.1 Mission\n\nm\n\n## 5.3 Exports to cover\n\n` +
    exports.map((n) => "```\n- id: module:app:" + file + "\n  name: " + n + "\n  kind: function\n  arity: 0\n  covered: false\n```\n").join("") +
    `\n## 5.4 Oracle inventory\n\n${table}\n\n## 5.5 Mock surface\n\n| not | a row |\n|---|---|\n| x | y |\n`
  );
}

const API_TABLE =
  `| issued by | method | path template |\n|---|---|---|\n` +
  "| `getA` | `GET` | `/api/a` |\n| `postB` | `POST` | `/api/b` |\n\n" +
  `**Policy rules**\n\n| in | mode | when |\n|---|---|---|\n| \`postB\` | \`throw\` | \`!ok\` |`;

const prov = (id: string) => `/** qalc-provenance\n *  packet: ${id}\n *  suite: unit\n *  packet-hash: x\n *  graph-hash: y\n *  spec-version: 1\n */\n`;

function app() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ucdiff-"));
  const qaOut = path.join(root, "ui-graph-out");
  const pk = path.join(qaOut, "qa", "module-packets");
  fs.mkdirSync(pk, { recursive: true });
  fs.writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
  const staged = path.join(root, "src", "__tests__", "qalc", "unit", "staged");
  fs.mkdirSync(staged, { recursive: true });
  const w = (name: string, body: string) => fs.writeFileSync(path.join(staged, name), body);

  // 1. A proper green file — cites rows three ways, one passing test cites none.
  fs.writeFileSync(path.join(pk, "app.svc.md"), packet("app.svc", "@/services/svc", "src/services/svc.ts", ["getA", "postB"], API_TABLE));
  w(
    "app.svc.staged.ts",
    prov("app.svc") +
      `import { getA, postB } from "@/services/svc";\nimport { apiRequest } from "@/lib/api";\n` +
      `vi.mock("@/lib/api");\n` +
      `const call = async (fn: () => unknown) => { try { await fn(); } catch (e) { return e; } };\n` +
      `describe("svc", () => {\n` +
      `  it("issues GET /api/a (R1)", async () => { await getA(); expect(apiRequest).toHaveBeenCalledWith("/api/a"); });\n` +
      `  // §5.4 row 2 — postB issues POST\n` +
      `  it("issues POST /api/b", async () => { await call(() => postB()); expect(apiRequest).toHaveBeenCalledTimes(1); });\n` +
      `  it("refuses when not ok", async () => { /* oracle: R3 (policy) */ const e = await call(() => postB()); expect(e).toBeInstanceOf(Error); });\n` +
      `  it("smoke", () => { expect(typeof getA).toBe("function"); });\n` +
      `});\n`,
  );

  // 2. React vitest self-mock of its own specifier.
  fs.writeFileSync(path.join(pk, "app.react.md"), packet("app.react", "@/lib/react", "src/lib/react.ts", ["useThing"], API_TABLE));
  w(
    "app.react.staged.ts",
    prov("app.react") +
      `import { useThing } from "@/lib/react";\n` +
      `vi.mock("@/lib/react", () => ({ useThing: vi.fn(() => 1) }));\n` +
      `it("R1 returns", () => { expect(useThing()).toBe(1); });\n`,
  );

  // 3. Angular Jasmine spyOn on the service under test (relative import, TestBed instance).
  fs.writeFileSync(
    path.join(pk, "ng.country.md"),
    packet("ng.country", "src/app/services/country.service", "src/app/services/country.service.ts", ["CountryService"], API_TABLE),
  );
  w(
    "ng.country.staged.ts",
    prov("ng.country") +
      `import { TestBed } from "@angular/core/testing";\nimport { of } from "rxjs";\n` +
      `import { CountryService } from "../../../../app/services/country.service";\n` +
      `describe("CountryService", () => {\n  let service: CountryService;\n` +
      `  beforeEach(() => { TestBed.configureTestingModule({}); service = TestBed.inject(CountryService); });\n` +
      `  it("R1 getA", () => {\n    spyOn(service, "getA").and.returnValue(of([]));\n    service.getA().subscribe((v) => expect(v).toEqual([]));\n  });\n});\n`,
  );

  // 4. Imports its module but never asserts on it.
  fs.writeFileSync(path.join(pk, "app.idle.md"), packet("app.idle", "@/lib/idle", "src/lib/idle.ts", ["idle"], API_TABLE));
  w("app.idle.staged.ts", prov("app.idle") + `import { idle } from "@/lib/idle";\nvoid idle;\nit("nothing", () => { expect(1).toBe(1); });\n`);

  // 5. Requested, zero tests collected.
  fs.writeFileSync(path.join(pk, "app.zero.md"), packet("app.zero", "@/lib/zero", "src/lib/zero.ts", ["z"], API_TABLE));
  w("app.zero.staged.ts", prov("app.zero") + `import { z } from "@/lib/zero";\nit("z", () => { expect(z()).toBe(1); });\n`);

  // 6. A red file.
  fs.writeFileSync(path.join(pk, "app.red.md"), packet("app.red", "@/lib/red", "src/lib/red.ts", ["r"], API_TABLE));
  w("app.red.staged.ts", prov("app.red") + `import { r } from "@/lib/red";\nit("r", () => { expect(r()).toBe(1); });\n`);

  // 7. A human test — never judged.
  fs.mkdirSync(path.join(root, "src", "lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "lib", "human.test.ts"), `it("h", () => { expect(1).toBe(1); });\n`);

  const S = "src/__tests__/qalc/unit/staged/";
  const results = {
    tool: "ui:unit-run",
    suite: "unit",
    evidence: "executed-green",
    run: {
      started: "2026-09-30T10:00:00Z",
      requestedSpecs: ["app.svc", "app.react", "ng.country", "app.idle", "app.zero", "app.red"].map((x) => `${S}${x}.staged.ts`),
      errors: [],
      guards: [],
    },
    tests: [
      { file: `${S}app.svc.staged.ts`, title: "svc > issues GET /api/a (R1)", status: "passed" },
      { file: `${S}app.svc.staged.ts`, title: "svc > issues POST /api/b", status: "passed" },
      { file: `${S}app.svc.staged.ts`, title: "svc > refuses when not ok", status: "passed" },
      { file: `${S}app.svc.staged.ts`, title: "svc > smoke", status: "passed" },
      { file: `${S}app.react.staged.ts`, title: "R1 returns", status: "passed" },
      { file: `${S}ng.country.staged.ts`, title: "CountryService > R1 getA", status: "passed" },
      { file: `${S}app.idle.staged.ts`, title: "nothing", status: "passed" },
      { file: `${S}app.red.staged.ts`, title: "r", status: "failed" },
      { file: "src/lib/human.test.ts", title: "h", status: "passed" },
    ],
  };
  return { root, qaOut, results, S };
}

test("parseOracleRows: every data row of every §5.4 table, nothing from §5.5", () => {
  const rows = parseOracleRows(packet("p", "@/x", "src/x.ts", ["a"], API_TABLE));
  assert.deepEqual(
    rows.map((r) => `${r.id}:${r.key}:${r.table}`),
    ["R1:getA:1", "R2:postB:1", "R3:postB:2"],
  );
  const explicit = parseOracleRows(`## 5.4 Oracle inventory\n\n| id | rule |\n|---|---|\n| OR-P1 | a |\n| **R7** | b |\n\n## 5.5 x\n`);
  assert.deepEqual(explicit.map((r) => [r.id, r.explicit]), [["OR-P1", true], ["R7", true]]);
});

test("parseModulePacket reads import, module ids and exports", () => {
  const p = parseModulePacket(packet("p", "@/x", "src/x.ts", ["a", "b"], API_TABLE), "p");
  assert.equal(p.importSpecifier, "@/x");
  assert.deepEqual(p.moduleIds, ["module:app:src/x.ts"]);
  assert.equal(p.moduleFile, "src/x.ts");
  assert.deepEqual(p.exports.map((e) => e.name), ["a", "b"]);
});

test("citedRows: row id, §5.4 row <n>, row `<key>`; R1 never matches R10", () => {
  const rows = parseOracleRows(packet("p", "@/x", "src/x.ts", ["a"], API_TABLE));
  assert.deepEqual(citedRows("covers R1 and §5.4 row 3", rows), ["R1", "R3"]);
  assert.deepEqual(citedRows("oracle: row `getA`", rows), ["R1"]);
  assert.deepEqual(citedRows("issues GET (§5.4 getA)", rows), ["R1"]);
  assert.deepEqual(citedRows("row `postB`", rows), ["R2"], "an ambiguous key resolves to the earliest table");
  assert.deepEqual(citedRows("R10 and XR1 and R1a", rows), []);
});

test("Jasmine spyOn on a TestBed instance is a self-mock; .and.callThrough() is not", () => {
  const { root } = app();
  const pk = parseModulePacket(packet("ng", "src/app/svc", "src/app/svc.ts", ["Svc"], API_TABLE), "ng");
  const file = path.join(root, "src", "x.staged.ts");
  const base =
    `import { Svc } from "./app/svc";\nlet s: Svc;\nbeforeEach(() => { s = TestBed.inject(Svc); });\n`;
  const mocked = analyzeTestFile(base + `it("a", () => { spyOn(s, "m").and.returnValue(1); expect(s.m()).toBe(1); });\n`, file, { root, aliases: {}, packet: pk });
  assert.equal(mocked.selfMocks.length, 1);
  assert.equal(mocked.selfMocks[0].kind, "spy");
  assert.deepEqual(mocked.assertedExports, ["Svc"], "the export is reached through the beforeEach hook");
  const through = analyzeTestFile(base + `it("a", () => { spyOn(s, "m").and.callThrough(); s.m(); expect(s.m).toHaveBeenCalled(); });\n`, file, { root, aliases: {}, packet: pk });
  assert.deepEqual(through.selfMocks, []);
  const provider = analyzeTestFile(
    base + `TestBed.configureTestingModule({ providers: [{ provide: Svc, useValue: {} }] });\nit("a", () => { expect(s).toBeTruthy(); });\n`,
    file,
    { root, aliases: {}, packet: pk },
  );
  assert.equal(provider.selfMocks[0]?.kind, "provider-override");
});

test("vi.mock / jest.mock of another module is not a self-mock; of its own specifier it is", () => {
  const { root } = app();
  const pk = parseModulePacket(packet("r", "@/lib/r", "src/lib/r.ts", ["r"], API_TABLE), "r");
  const file = path.join(root, "src", "y.staged.ts");
  const aliases = { "@": "src" };
  const ok = analyzeTestFile(`import { r } from "@/lib/r";\nvi.mock("@/lib/api");\nit("a", () => { expect(r()).toBe(1); });\n`, file, { root, aliases, packet: pk });
  assert.deepEqual(ok.selfMocks, []);
  const viaRelative = analyzeTestFile(`import { r } from "@/lib/r";\njest.mock("./lib/r");\nit("a", () => { expect(r()).toBe(1); });\n`, file, { root, aliases, packet: pk });
  assert.equal(viaRelative.selfMocks.length, 1, "a relative specifier resolving to the same module is still self");
  const ns = analyzeTestFile(`import * as m from "@/lib/r";\nit("a", () => { vi.spyOn(m, "r"); expect(m.r()).toBe(1); });\n`, file, { root, aliases, packet: pk });
  assert.equal(ns.selfMocks.length, 1);
  assert.deepEqual(ns.assertedExports, ["r"]);
});

test("per-target verdicts, reasons and §5.4 row attribution", () => {
  const { root, qaOut, results } = app();
  const d = computeUnitCoverageDiff({ root, qaOut, results, resultsLabel: "results.json", now: "t" });
  const by = Object.fromEntries(d.targets.map((t) => [t.packet, t]));
  const codes = (id: string) => [...new Set(by[id].reasons.map((r) => r.code))].sort();

  assert.equal(by["app.svc"].verdict, "executed-green");
  assert.equal(by["app.svc"].evidence, "executed-green");
  assert.deepEqual(by["app.svc"].assertedExports, ["getA", "postB"]);
  assert.deepEqual(by["app.svc"].rows.asserted, ["R1", "R2", "R3"]);
  assert.deepEqual(by["app.svc"].rows.uncovered, []);
  assert.deepEqual(by["app.svc"].uncitedPassingTests, ["src/__tests__/qalc/unit/staged/app.svc.staged.ts :: svc > smoke"]);

  assert.equal(by["app.react"].verdict, "not-proven");
  assert.deepEqual(codes("app.react"), ["self-mock"]);
  assert.deepEqual(by["app.react"].rows.asserted, [], "a self-mocked pass credits no row");
  assert.equal(by["app.react"].rows.detail[0].passingTests.length, 1, "…but the citation is still reported");

  assert.equal(by["ng.country"].verdict, "not-proven");
  assert.deepEqual(codes("ng.country"), ["self-mock"]);
  assert.match(by["ng.country"].reasons[0].detail, /spyOn\(service, "getA"\)/);

  assert.deepEqual(codes("app.idle"), ["no-export-asserted"]);
  assert.deepEqual(codes("app.zero"), ["zero-tests"]);
  assert.deepEqual(codes("app.red"), ["failed-tests"]);

  assert.deepEqual(d.ignored.map((i) => i.file), ["src/lib/human.test.ts"]);
  assert.deepEqual(d.totals, { targets: 6, executedGreen: 1, notProven: 5, rows: 18, rowsAsserted: 3 });
  assert.ok(!JSON.stringify(d).includes("runtime-proven"), "never writes runtime-proven");
});

test("run-level and guard errors make a green file not-proven", () => {
  const { root, qaOut, results, S } = app();
  results.run.errors = [{ message: "vitest config failed to load" }] as never;
  results.run.guards = [{ file: `${S}app.svc.staged.ts`, severity: "fail", check: "packet-hash", message: "stale" }] as never;
  const d = computeUnitCoverageDiff({ root, qaOut, results, resultsLabel: "r" });
  const svc = d.targets.find((t) => t.packet === "app.svc")!;
  assert.equal(svc.verdict, "not-proven");
  assert.deepEqual([...new Set(svc.reasons.map((r) => r.code))].sort(), ["guard-fail", "run-errors"]);
});

test("--baseline: before → after derivable-module ladder counts", () => {
  const { root, qaOut, results } = app();
  const mod = (id: string, rung: string, exports: string[], asserted: string[], oracle = "derivable") => ({
    moduleId: id, file: "", specifier: null, kind: "api-client", oracle, rung, exports,
    assertedExports: asserted, unassertedExports: [], exportCoverage: 0, coveredBy: [], greenFiles: [],
  });
  const baseline = {
    modules: [
      mod("module:app:src/services/svc.ts", "partial", ["getA", "postB"], ["getA"]),
      mod("module:app:src/lib/react.ts", "none", ["useThing"], []),
      mod("module:app:src/lib/other.ts", "asserted", ["o"], ["o"]),
      mod("module:app:src/lib/nope.ts", "none", ["n"], [], "none"),
    ],
  };
  const d = computeUnitCoverageDiff({ root, qaOut, results, resultsLabel: "r", baseline: baseline as never, baselineLabel: "b.json" });
  assert.ok(d.ladder);
  assert.deepEqual(d.ladder!.before, { none: 1, imported: 0, partial: 1, asserted: 1, "executed-green": 0 });
  assert.deepEqual(d.ladder!.after, { none: 1, imported: 0, partial: 0, asserted: 1, "executed-green": 1 });
  assert.deepEqual(d.ladder!.moved, [{ moduleId: "module:app:src/services/svc.ts", from: "partial", to: "executed-green" }]);
});

test("CLI writes qa/unit-coverage-delta.json + .md; refuses a non-unit results file", () => {
  const { root, qaOut, results } = app();
  const runDir = path.join(root, "runs", "r1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "results.json"), JSON.stringify(results));
  const log = console.log;
  const err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    assert.equal(main(["--root", root, "--results", "runs/r1"]), 0);
    fs.writeFileSync(path.join(runDir, "c.json"), JSON.stringify({ ...results, suite: "component" }));
    assert.equal(main(["--root", root, "--results", "runs/r1/c.json"]), 2);
    assert.equal(main(["--root", root]), 2);
  } finally {
    console.log = log;
    console.error = err;
  }
  const json = JSON.parse(fs.readFileSync(path.join(qaOut, "qa", "unit-coverage-delta.json"), "utf8"));
  assert.equal(json.tool, "ui:unit-coverage-diff");
  const md = fs.readFileSync(path.join(qaOut, "qa", "unit-coverage-delta.md"), "utf8");
  assert.match(md, /### app\.react — not-proven/);
  assert.match(md, /\*\*self-mock\*\*/);
});
