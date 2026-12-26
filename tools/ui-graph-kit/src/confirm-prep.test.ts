/**
 * `ui:confirm prep | select` (decision 66) — built on a throwaway app: a graph
 * with IMPORTS / RENDERS edges, the three backlog JSONs, packets, specs, staged
 * tests carrying real `qalc-provenance` headers, a known-issues index, and a
 * results.json in each runner's shape (Playwright with traces, vitest, Karma
 * with `unresolvedFile` and a partial-attribution warning).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  assertionLocation,
  COLLECTION_TITLE,
  errorSignature,
  grantFiles,
  NO_TRACES,
  orderAndSelect,
  prep,
  resolveKarmaFile,
  select,
  testKey,
  type CaseManifest,
  type ConfirmIndex,
  type DispatchFile,
  type GrantFile,
} from "./confirm-prep.js";
import { main } from "./confirm.js";

const NOW = new Date("2026-10-14T10:00:00.000Z");

const prov = (packet: string, suite: string) =>
  `/** qalc-provenance\n *  packet: ${packet}\n *  suite: ${suite}\n *  packet-hash: p1\n *  graph-hash: g1\n *  spec-version: 1\n */\n`;

function put(root: string, rel: string, text: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, "utf8");
}

const json = (v: unknown) => JSON.stringify(v, null, 2);

/** A fake app with everything prep reads. */
function app(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-confirm-"));
  const graph = {
    version: "1",
    nodes: [
      { id: "component:app:Home", type: "component", file: "src/pages/Home.tsx" },
      { id: "element:app:Home:save", type: "element", file: "src/pages/Home.tsx" },
      { id: "component:app:Child", type: "component", file: "src/components/Child.tsx" },
      { id: "component:app:Foo", type: "component", file: "src/app/foo/foo.component.ts" },
      { id: "module:app:src/lib/api.ts", type: "module", file: "src/lib/api.ts" },
      { id: "module:app:src/lib/http.ts", type: "module", file: "src/lib/http.ts" },
      { id: "module:app:src/lib/types.ts", type: "module", file: "src/lib/types.ts" },
      { id: "module:app:src/lib/util.ts", type: "module", file: "src/lib/util.ts" },
      { id: "module:app:node_modules/x/index.js", type: "module", file: "node_modules/x/index.js" },
      { id: "module:app:src/foo.service.ts", type: "module", file: "src/app/foo/foo.service.ts" },
    ],
    edges: [
      { id: "e1", type: "RENDERS", from: "component:app:Home", to: "component:app:Child" },
      { id: "e2", type: "IMPORTS", from: "component:app:Home", to: "module:app:src/lib/api.ts", meta: { names: ["get"] } },
      { id: "e3", type: "IMPORTS", from: "module:app:src/lib/api.ts", to: "module:app:src/lib/http.ts", meta: { names: ["http"] } },
      { id: "e4", type: "IMPORTS", from: "component:app:Home", to: "module:app:src/lib/types.ts", meta: { names: ["T"], typeOnly: true } },
      { id: "e5", type: "IMPORTS", from: "component:app:Home", to: "module:app:node_modules/x/index.js", meta: { names: ["x"] } },
      { id: "e6", type: "IMPORTS", from: "module:app:src/lib/util.ts", to: "module:app:src/lib/http.ts", meta: { names: ["http"] } },
      { id: "e7", type: "IMPORTS", from: "component:app:Foo", to: "module:app:src/foo.service.ts", meta: { names: ["FooService"] } },
    ],
    diagnostics: [],
    stats: {},
  };
  put(root, "ui-graph-out/ui-graph.json", json(graph));
  put(
    root,
    "ui-graph-out/qa/qa-backlog.json",
    json({
      targets: [
        { id: "app.home", tier: "critical", cluster: { componentIds: ["component:app:Home"] }, elements: [{ id: "element:app:Home:save" }] },
        { id: "app.other", tier: "primary", cluster: { componentIds: [] }, elements: [] },
      ],
    }),
  );
  put(
    root,
    "ui-graph-out/qa/module-backlog.json",
    json({ targets: [{ id: "app.util", moduleId: "module:app:src/lib/util.ts", file: "src/lib/util.ts", mockSurface: ["module:app:src/lib/http.ts"] }] }),
  );
  put(root, "ui-graph-out/qa/component-backlog.json", json({ targets: [{ id: "app.foo", component: "component:app:Foo" }, { id: "app.bar", component: "component:app:Missing" }] }));

  const packet = (id: string) =>
    `---\npacket: ${id}\ntier: critical\napi-contracts: [{id: "GET /api/x", file: "api-contracts/GET__api_x.md", contract-hash: "abc"}]\n---\n\nbody\n`;
  for (const id of ["app.home", "app.other"]) put(root, `ui-graph-out/qa/packets/${id}.md`, packet(id));
  put(root, "ui-graph-out/qa/module-packets/app.util.md", `---\npacket: app.util\napi-contracts: []\n---\n\n# app.util\nbody\n`);
  put(root, "ui-graph-out/qa/component-packets/app.foo.md", packet("app.foo"));
  put(root, "ui-graph-out/qa/component-packets/app.bar.md", packet("app.bar"));
  put(root, "ui-graph-out/qa/test-specs/app.home.md", `---\nspec-for: app.home\n---\n`);
  put(root, "ui-graph-out/qa/test-specs/app.util.md", `---\nspec-for: app.util\n---\n`);
  put(root, "ui-graph-out/qa/component-specs/app.foo.md", `---\nspec-for: app.foo\n---\n`);
  put(root, "ui-graph-out/qa/test-setup.json", json({ items: [] }));
  put(
    root,
    "ui-graph-out/qa/known-issues.json",
    json({
      issues: [
        { id: "ISSUE-3", target: "app.other", title: "List never loads", error_signature: errorSignature("Timed out 5000ms waiting for 'list'"), status: "open", runs: [] },
        { id: "ISSUE-1", target: "app.home", title: "old", error_signature: errorSignature("Expected 3 to be 4"), status: "fixed-verified", runs: [] },
        // Decision 68: an obsolete issue is no longer open — the same failure is judged, not linked to it.
        { id: "ISSUE-2", target: "app.home", title: "scrapped", error_signature: errorSignature("Expected 3 to be 4"), status: "obsolete", obsolete_reason: "product changed", runs: [] },
      ],
    }),
  );

  for (const f of ["src/pages/Home.tsx", "src/components/Child.tsx", "src/lib/api.ts", "src/lib/http.ts", "src/lib/types.ts", "src/lib/util.ts", "src/lib/format.ts", "src/app/foo/foo.component.ts", "src/app/foo/foo.component.html", "src/app/foo/foo.service.ts"])
    put(root, f, "// app source\n");
  put(root, "e2e/qalc/app.home.spec.ts", prov("app.home", "automation") + `test("x", () => {});\n`);
  put(root, "e2e/qalc/app.other.spec.ts", prov("app.other", "automation"));
  put(root, "src/lib/app.util.staged.ts", prov("app.util", "unit"));
  put(root, "src/lib/util.test.ts", prov("app.util", "unit"));
  put(root, "src/lib/app.broken.staged.ts", prov("app.broken", "unit"));
  put(root, "src/app/foo/app.foo.staged.ts", prov("app.foo", "component"));
  put(root, "src/app/bar/app.bar.staged.ts", prov("app.bar", "component"));
  put(root, "src/app/baz/app.baz.staged.ts", prov("app.baz", "component"));
  return root;
}

const fail = (file: string, title: string, message: string, stack: string | null = null, extra: Record<string, unknown> = {}) => ({
  file,
  title,
  status: "failed",
  durationMs: 1,
  errors: [{ message, stack }],
  retries: 0,
  projectName: null,
  ...extra,
});
const pass = (file: string, title: string) => ({ file, title, status: "passed", durationMs: 1, errors: [], retries: 0, projectName: null });

function playwrightResults(root: string) {
  const at12 = `    at ${path.join(root, "e2e", "qalc", "app.home.spec.ts")}:12:5\n    at ${path.join(root, "src", "lib", "format.ts")}:7:3\n    at ${path.join(root, "node_modules", "x", "index.js")}:1:1`;
  return {
    tool: "ui:run",
    version: "0.1",
    run: {
      reporterParsed: true,
      requestedSpecs: ["e2e/qalc/app.home.spec.ts", "e2e/qalc/app.other.spec.ts"],
      missingSpecs: [],
      specsExecuted: ["e2e/qalc/app.home.spec.ts", "e2e/qalc/app.other.spec.ts"],
      errors: [{ message: "1 executed test(s) wrote NO trace rows", stack: null, kind: "non-fatal" }],
    },
    totals: { tests: 6, passed: 1, failed: 5, skipped: 0 },
    tests: [
      fail("e2e/qalc/app.home.spec.ts", "Home > saves a template", "Expected 3 to be 4", at12, { quarantined: false, tags: [] }),
      fail("e2e/qalc/app.home.spec.ts", "Home > saves again", "Expected 17 to be 18", at12, { quarantined: false, tags: [] }),
      fail("e2e/qalc/app.home.spec.ts", "Home > shows a toast", "Locator 'toast' not visible", `    at ${path.join(root, "e2e", "qalc", "app.home.spec.ts")}:30:5`, { quarantined: false, tags: [] }),
      fail("e2e/qalc/app.other.spec.ts", "Other > loads the list", "Timed out 9000ms waiting for 'rows'", null, { quarantined: false, tags: [] }),
      fail("e2e/qalc/app.other.spec.ts", "Other > flaky", "socket hang up", null, { quarantined: true, tags: ["@qalc-quarantine"] }),
      { ...pass("e2e/qalc/app.home.spec.ts", "Home > renders"), quarantined: false, tags: [] },
    ],
    traces: { dir: path.join(root, "ui-trace").replace(/\\/g, "/"), files: 1, rows: 10, tests: 5 },
  };
}

function vitestResults() {
  return {
    tool: "ui:unit-run",
    suite: "unit",
    evidence: "executed-green",
    run: {
      reporterParsed: true,
      requestedSpecs: ["src/lib/app.util.staged.ts", "src/lib/app.broken.staged.ts"],
      missingSpecs: [],
      specsExecuted: ["src/lib/app.util.staged.ts"],
      errors: [{ message: "src/lib/app.broken.staged.ts failed during collection — NO tests ran: ReferenceError: x is not defined", stack: null, kind: "fatal" }],
    },
    tests: [
      fail("src/lib/app.util.staged.ts", "util > parses", "expected 'a' to be 'b'", "    at src/lib/app.util.staged.ts:23:5\n    at src/lib/format.ts:4:1"),
      pass("src/lib/app.util.staged.ts", "util > formats"),
    ],
  };
}

function karmaResults(evidence = "executed-green-live") {
  return {
    tool: "ui:component-run",
    suite: "component",
    evidence,
    run: {
      reporterParsed: true,
      requestedSpecs: ["src/app/foo/app.foo.staged.ts", "src/app/bar/app.bar.staged.ts", "src/app/baz/app.baz.staged.ts"],
      missingSpecs: [],
      specsExecuted: ["src/app/bar/app.bar.staged.ts"],
      errors: [
        { message: "Chrome Headless 120 failed to load: Error: Module build failed (from ./node_modules/x): src/app/baz/app.baz.staged.ts(3,1): error TS2304", stack: null, kind: "fatal" },
        { message: "No per-file coverage claim is made for this run: 2 of 3 test(s) could not be attributed to a requested file.", stack: null, kind: "non-fatal" },
      ],
    },
    tests: [
      fail("unresolvedFile", "app.foo > FooComponent > shows the name", "Expected 'a' to equal 'b'.", "    at UserContext.<anonymous> (webpack:///./src/app/foo/app.foo.staged.ts:40:7)"),
      fail("unresolvedFile", "FooComponent > nobody knows", "Expected 1 to be 2."),
      pass("src/app/bar/app.bar.staged.ts", "Bar > renders"),
    ],
  };
}

const readJson = <T>(root: string, rel: string): T => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8")) as T;

function runPrep(root: string, run: string, results: unknown, extra: Partial<Parameters<typeof prep>[0]> = {}) {
  put(root, `runs/${run}/results.json`, json(results));
  return prep({ root, run, now: NOW, ...extra });
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("errorSignature: first line, ANSI-free, literals and digits normalised, ≤200 chars", () => {
  assert.equal(errorSignature("\u001B[31mExpected 3 to be 4\u001B[39m\n  at foo"), "Expected # to be #");
  assert.equal(errorSignature(`Timed out 5000ms waiting for 'list'`), `Timed out #ms waiting for "…"`);
  assert.equal(errorSignature(`expected "abc 12" to   equal \`x\``), `expected "…" to equal "…"`);
  assert.equal(errorSignature("the element's text"), "the element's text", "an apostrophe is not a quote");
  assert.equal(errorSignature("\n\n  second\nthird"), "second");
  assert.equal(errorSignature("x".repeat(500)).length, 200);
});

test("assertionLocation: the first frame inside the test file, whatever path form the runner printed", () => {
  const stack = "    at src/lib/format.ts:4:1\n    at Object.<anonymous> (D:/app/src/lib/app.util.staged.ts:23:5)";
  assert.equal(assertionLocation(stack, "src/lib/app.util.staged.ts"), "src/lib/app.util.staged.ts:23");
  assert.equal(assertionLocation("    at UserContext.<anonymous> (webpack:///./src/a/x.staged.ts:9:1)", "src/a/x.staged.ts"), "src/a/x.staged.ts:9");
  assert.equal(assertionLocation(null, "x.ts"), null);
});

test("resolveKarmaFile: one requested file, else the staged basename in the describe chain, else null", () => {
  assert.equal(resolveKarmaFile("anything", ["src/a/app.a.staged.ts"]), "src/a/app.a.staged.ts");
  const two = ["src/a/app.a.staged.ts", "src/b/app.b.staged.ts"];
  assert.equal(resolveKarmaFile("app.b > B > works", two), "src/b/app.b.staged.ts");
  assert.equal(resolveKarmaFile("B > works", two), null);
});

test("testKey: packet id + title only — no file path", () => {
  assert.match(testKey("app.util", "util > parses"), /^app\.util--[0-9a-f]{8}$/);
  assert.notEqual(testKey("app.util", "a"), testKey("app.util", "b"));
});

// ---------------------------------------------------------------------------
// prep — fatal runs
// ---------------------------------------------------------------------------

test("prep: an unparsed report is a fatal run — INFRA, fatal listed, no cases", () => {
  const root = app();
  const r = runPrep(root, "r-fatal", { tool: "ui:run", run: { reporterParsed: false, requestedSpecs: [], missingSpecs: [], errors: [] }, tests: [] });
  assert.match(r.line, /^QALC-CONFIRM-PREP: INFRA 2 fatal run error\(s\)$/);
  const idx = readJson<ConfirmIndex>(root, "runs/r-fatal/confirm/index.json");
  assert.equal(idx.fatal.length, 2);
  assert.deepEqual(idx.failures, []);
  const casesDir = path.join(root, "runs/r-fatal/confirm/cases");
  assert.ok(!fs.existsSync(casesDir) || fs.readdirSync(casesDir).length === 0);
});

test("prep: a run error with no kind counts as fatal", () => {
  const root = app();
  const res = vitestResults();
  res.run.errors = [{ message: "vitest emitted no JSON report", stack: null } as never];
  const r = runPrep(root, "r-nokind", res);
  assert.match(r.line, /INFRA 1 fatal/);
  assert.deepEqual(r.index.fatal, ["vitest emitted no JSON report"]);
});

test("prep: run.missingSpecs alone makes the run fatal (vitest/karma record a partial miss only there)", () => {
  const root = app();
  const res = vitestResults();
  res.run.errors = [];
  res.run.missingSpecs = ["src/lib/gone.staged.ts"];
  const r = runPrep(root, "r-missing", res);
  assert.match(r.line, /INFRA 1 fatal/);
  assert.match(r.index.fatal[0], /gone\.staged\.ts/);
});

test("prep: a collection failure with zero tests collected stays whole-run fatal", () => {
  const root = app();
  const res = vitestResults();
  res.tests = [];
  const r = runPrep(root, "r-zero", res);
  assert.ok(r.index.fatal.some((f) => /failed during collection/.test(f)));
  assert.ok(r.index.fatal.includes("zero tests were collected"));
});

// ---------------------------------------------------------------------------
// prep — Playwright
// ---------------------------------------------------------------------------

test("prep (automation): clusters, inherited, known-issue, quarantined; case shape; env lens; traces", () => {
  const root = app();
  const r = runPrep(root, "r-pw", playwrightResults(root));
  assert.equal(r.line, "QALC-CONFIRM-PREP: PASS 5 failure(s): 2 case(s), 1 inherited, 1 known-issue, 0 unmapped, 1 quarantined, 0 deterministic");

  const idx = readJson<ConfirmIndex>(root, "runs/r-pw/confirm/index.json");
  assert.equal(idx.suite, "automation");
  assert.equal(idx.results, "runs/r-pw/results.json");
  assert.deepEqual(idx.failures.map((f) => f.key), [...idx.failures.map((f) => f.key)].sort(), "sorted by key");
  const by = (title: string) => idx.failures.find((f) => f.title === title)!;

  const rep = by("Home > saves a template"); // first by (file, title)
  const member = by("Home > saves again");
  assert.equal(rep.status, "case");
  assert.equal(member.status, "inherited");
  assert.equal(member.inherited_from, rep.key);
  assert.equal(member.cluster, rep.cluster);
  assert.equal(rep.case, `runs/r-pw/confirm/cases/${rep.key}.json`);
  assert.equal(rep.packet, "ui-graph-out/qa/packets/app.home.md");

  assert.equal(by("Home > shows a toast").status, "case", "a different signature is its own cluster");
  assert.notEqual(by("Home > shows a toast").cluster, rep.cluster);

  const ki = by("Other > loads the list");
  assert.equal(ki.status, "known-issue");
  assert.equal(ki.known_issue, "ISSUE-3");
  assert.equal(ki.case, null);
  assert.equal(by("Other > flaky").status, "quarantined");
  assert.equal(idx.failures.some((f) => f.title === "Home > renders"), false, "passing tests are not failures");

  const c = readJson<CaseManifest>(root, `runs/r-pw/confirm/cases/${rep.key}.json`);
  assert.deepEqual(Object.keys(c), ["key", "run", "suite", "target", "packet", "spec", "test_file", "title", "error", "traces", "contracts", "setup", "grant", "cluster", "lenses"]);
  assert.equal(c.target, "app.home");
  assert.equal(c.spec, "ui-graph-out/qa/test-specs/app.home.md");
  assert.equal(c.test_file, "e2e/qalc/app.home.spec.ts");
  assert.equal(c.error.message, "Expected 3 to be 4", "ISSUE-1 (fixed-verified) and ISSUE-2 (obsolete) have this signature but neither is open");
  assert.match(c.traces, /^ui-trace \(rows whose "test" is: Home > saves a template\)$/);
  assert.deepEqual(c.contracts, ["ui-graph-out/qa/api-contracts/GET__api_x.md"]);
  assert.deepEqual(c.setup, ["ui-graph-out/qa/test-setup.json"]);
  assert.deepEqual(c.cluster.members, [member.key, rep.key].sort());
  assert.deepEqual(c.lenses, ["oracle", "code", "env"]);
  assert.equal(c.grant, true);
  assert.equal(fs.existsSync(path.join(root, `runs/r-pw/confirm/cases/${member.key}.json`)), false, "no case for an inherited member");
});

test("prep (automation): grant priority — own files, stack frames, RENDERS, IMPORTS d1, d2; exclusions; expires", () => {
  const root = app();
  const r = runPrep(root, "r-grant", playwrightResults(root));
  const rep = r.index.failures.find((f) => f.title === "Home > saves a template")!;
  const g = readJson<GrantFile>(root, `runs/r-grant/confirm/grants/${rep.key}.json`);
  assert.deepEqual(g, {
    run: "r-grant",
    key: rep.key,
    files: ["src/pages/Home.tsx", "src/lib/format.ts", "src/components/Child.tsx", "src/lib/api.ts", "src/lib/http.ts"],
    expires: "2026-10-14T22:00:00.000Z",
  });
  // never: the type-only import, node_modules, the spec itself
  for (const f of g.files) assert.doesNotMatch(f, /types\.ts|node_modules|\.spec\./);

  const capped = runPrep(root, "r-cap", playwrightResults(root), { grantMaxFiles: 3, grantTtlHours: 1 });
  const g3 = capped.grants.find((x) => x.key === rep.key)!;
  assert.deepEqual(g3.files, ["src/pages/Home.tsx", "src/lib/format.ts", "src/components/Child.tsx"]);
  assert.equal(g3.expires, "2026-10-14T11:00:00.000Z");
});

test("prep (automation, decision 66): a held target absent from targets[] is granted from the backlog's held[] ids; no held leaves output unchanged", () => {
  const base = app();
  const rep = (root: string, run: string) => {
    const r = runPrep(root, run, playwrightResults(root));
    const f = r.index.failures.find((x) => x.title === "Home > saves a template")!;
    return fs.existsSync(path.join(root, `runs/${run}/confirm/grants/${f.key}.json`))
      ? readJson<GrantFile>(root, `runs/${run}/confirm/grants/${f.key}.json`).files
      : [];
  };
  const withTarget = rep(base, "r-t");
  assert.ok(withTarget.includes("src/pages/Home.tsx"));

  const backlogRel = "ui-graph-out/qa/qa-backlog.json";
  const full = readJson<{ targets: { id: string }[] }>(base, backlogRel);
  const heldOnly = (held: unknown[]) => {
    const root = app();
    put(root, backlogRel, json({ held, targets: full.targets.filter((t) => t.id !== "app.home") }));
    return root;
  };
  const entry = { target: "app.home", issue: "ISSUE-9", since: "r1", stagedFile: "e2e/qalc/app.home.spec.ts" };

  // Fallback: same grant as when the target was emitted.
  const viaHeld = rep(heldOnly([{ ...entry, componentIds: ["component:app:Home"], elementIds: ["element:app:Home:save"] }]), "r-h");
  assert.deepEqual(viaHeld, withTarget);
  // Unknown ids (empty arrays): no own files, only the stack frame remains.
  const empty = rep(heldOnly([{ ...entry, componentIds: [], elementIds: [] }]), "r-e");
  assert.ok(!empty.includes("src/pages/Home.tsx"));
  // Target still emitted: held[] never overrides it. No held: unchanged.
  const keep = app();
  put(keep, backlogRel, json({ ...full, held: [{ ...entry, componentIds: ["component:app:Child"], elementIds: [] }] }));
  assert.deepEqual(rep(keep, "r-k"), withTarget);
  const none = app();
  put(none, backlogRel, json({ ...full, held: [] }));
  assert.deepEqual(rep(none, "r-n"), withTarget);
});

test("prep: a case with no source to grant says grant: false and gets no grant file", () => {
  const root = app();
  const res = karmaResults("executed-green");
  res.run.requestedSpecs = ["src/app/bar/app.bar.staged.ts"];
  res.run.errors = [];
  res.tests = [fail("src/app/bar/app.bar.staged.ts", "Bar > renders", "Expected 1 to be 2."), pass("src/app/bar/app.bar.staged.ts", "Bar > ok")];
  const r = runPrep(root, "r-nogrant", res);
  assert.equal(r.cases.length, 1);
  assert.equal(r.cases[0].grant, false, "app.bar's component node is not in the graph");
  assert.deepEqual(r.grants, []);
  assert.equal(fs.existsSync(path.join(root, `runs/r-nogrant/confirm/grants/${r.cases[0].key}.json`)), false);
});

test("grantFiles: outside the root, tests and node_modules are never granted", () => {
  assert.deepEqual(
    grantFiles({ suite: "automation", graph: null, backlogTarget: null, stackFiles: [], max: 25, exists: () => false }),
    [],
  );
  assert.deepEqual(
    grantFiles({
      suite: "automation",
      graph: null,
      backlogTarget: null,
      stackFiles: ["../outside.ts", "src/a.test.ts", "src/c.staged.tsx", "node_modules/y/z.js", "D:/abs/x.ts", "src/b.ts"],
      max: 25,
      exists: () => true,
    }),
    ["src/b.ts"],
  );
});

// ---------------------------------------------------------------------------
// prep — vitest
// ---------------------------------------------------------------------------

test("prep (unit/vitest): one file's collection failure is deterministic TEST_DEFECT; the rest proceeds", () => {
  const root = app();
  const r = runPrep(root, "r-vt", vitestResults());
  assert.equal(r.line, "QALC-CONFIRM-PREP: PASS 2 failure(s): 1 case(s), 0 inherited, 0 known-issue, 0 unmapped, 0 quarantined, 1 deterministic");
  const det = r.index.failures.find((f) => f.status === "deterministic")!;
  assert.equal(det.target, "app.broken");
  assert.equal(det.file, "src/lib/app.broken.staged.ts");
  assert.equal(det.title, COLLECTION_TITLE);
  assert.equal(det.deterministic_verdict, "TEST_DEFECT");
  assert.equal(det.case, null);
  assert.match(det.reason!, /failed during collection/);

  const c = r.cases[0];
  assert.equal(c.target, "app.util");
  assert.equal(c.packet, "ui-graph-out/qa/module-packets/app.util.md");
  assert.equal(c.spec, "ui-graph-out/qa/test-specs/app.util.md");
  assert.equal(c.traces, NO_TRACES);
  assert.deepEqual(c.contracts, []);
  assert.deepEqual(c.lenses, ["oracle", "code", "env-harness"]);
  // unit: target file + mockSurface, then the stack frame; util's import of http is already granted
  assert.deepEqual(r.grants[0].files, ["src/lib/http.ts", "src/lib/util.ts", "src/lib/format.ts"]);
});

test("prep: the key is the same for the staged test and its promoted twin", () => {
  const root = app();
  const staged = vitestResults();
  staged.run.errors = [];
  const a = runPrep(root, "r-staged", staged);
  const promoted = vitestResults();
  promoted.run.errors = [];
  promoted.run.requestedSpecs = ["src/lib/util.test.ts"];
  promoted.tests = [fail("src/lib/util.test.ts", "util > parses", "expected 'a' to be 'b'", "    at src/lib/util.test.ts:23:5")];
  const b = runPrep(root, "r-promoted", promoted);
  assert.equal(a.cases[0].key, b.cases[0].key);
  assert.equal(a.cases[0].key, testKey("app.util", "util > parses"));
  assert.notEqual(a.cases[0].test_file, b.cases[0].test_file);
});

// ---------------------------------------------------------------------------
// prep — Karma
// ---------------------------------------------------------------------------

test("prep (component/karma): unresolvedFile mapped by describe chain or unmapped; load failure deterministic; non-fatal warning tolerated", () => {
  const root = app();
  const r = runPrep(root, "r-karma", karmaResults());
  assert.deepEqual(r.index.fatal, [], "the attribution warning is non-fatal");
  assert.equal(r.line, "QALC-CONFIRM-PREP: PASS 3 failure(s): 1 case(s), 0 inherited, 0 known-issue, 1 unmapped, 0 quarantined, 1 deterministic");

  const mapped = r.index.failures.find((f) => f.status === "case")!;
  assert.equal(mapped.target, "app.foo");
  assert.equal(mapped.file, "src/app/foo/app.foo.staged.ts");
  const un = r.index.failures.find((f) => f.status === "unmapped")!;
  assert.match(un.key, /^unmapped--[0-9a-f]{8}$/);
  assert.equal(un.target, null);
  assert.equal(un.file, "unresolvedFile");
  assert.match(un.reason!, /could not attribute/);
  const det = r.index.failures.find((f) => f.status === "deterministic")!;
  assert.equal(det.target, "app.baz");

  const c = r.cases[0];
  assert.deepEqual(c.lenses, ["oracle", "code", "env"], "a live component run gets the env lens");
  assert.equal(c.traces, NO_TRACES);
  assert.equal(c.packet, "ui-graph-out/qa/component-packets/app.foo.md");
  assert.equal(c.spec, "ui-graph-out/qa/component-specs/app.foo.md");
  // component node file + its Angular template, then its imports; the staged test is never granted
  assert.deepEqual(r.grants[0].files, ["src/app/foo/foo.component.html", "src/app/foo/foo.component.ts", "src/app/foo/foo.service.ts"]);

  const mocked = runPrep(root, "r-karma-mocked", karmaResults("executed-green"));
  assert.deepEqual(mocked.cases[0].lenses, ["oracle", "code", "env-harness"]);
  const forced = runPrep(root, "r-karma-live", karmaResults("executed-green"), { live: true });
  assert.deepEqual(forced.cases[0].lenses, ["oracle", "code", "env"], "--live forces the env lens");
});

test("prep (karma): a single requested file takes every unresolved test", () => {
  const root = app();
  const res = karmaResults();
  res.run.requestedSpecs = ["src/app/foo/app.foo.staged.ts"];
  res.run.errors = [res.run.errors[1]];
  const r = runPrep(root, "r-karma-one", res);
  assert.equal(r.index.failures.filter((f) => f.status === "unmapped").length, 0);
  assert.ok(r.index.failures.every((f) => f.target === "app.foo"));
});

// ---------------------------------------------------------------------------
// prep — firewall and determinism
// ---------------------------------------------------------------------------

function keysDeep(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      keysDeep(x, out);
    }
  return out;
}

test("prep: no case or index field is derived from the triager", () => {
  const root = app();
  // A triage file present on disk must change nothing prep writes.
  put(root, "runs/r-fw/triage/whatever.json", json({ verdict: "product-bug", confidence: "high" }));
  const r = runPrep(root, "r-fw", playwrightResults(root));
  const triageish = /triage|verdict(?!_)/;
  for (const c of r.cases) for (const k of keysDeep(c)) assert.doesNotMatch(k, triageish, `case field ${k}`);
  for (const k of keysDeep(readJson(root, "runs/r-fw/confirm/index.json")))
    if (k !== "deterministic_verdict") assert.doesNotMatch(k, triageish, `index field ${k}`);
});

test("prep: index and cases are byte-identical on a re-run; only grants' expires moves", () => {
  const root = app();
  put(root, "runs/r-det/results.json", json(playwrightResults(root)));
  const snap = () => {
    const dir = path.join(root, "runs/r-det/confirm");
    const files = ["index.json", ...fs.readdirSync(path.join(dir, "cases")).map((f) => `cases/${f}`)];
    return Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));
  };
  prep({ root, run: "r-det", now: NOW });
  const first = snap();
  const g1 = fs.readdirSync(path.join(root, "runs/r-det/confirm/grants")).map((f) => readJson<GrantFile>(root, `runs/r-det/confirm/grants/${f}`));
  prep({ root, run: "r-det", now: new Date("2026-10-15T00:00:00.000Z") });
  assert.deepEqual(snap(), first);
  const g2 = fs.readdirSync(path.join(root, "runs/r-det/confirm/grants")).map((f) => readJson<GrantFile>(root, `runs/r-det/confirm/grants/${f}`));
  assert.deepEqual(g2.map((g) => ({ ...g, expires: "" })), g1.map((g) => ({ ...g, expires: "" })));
  assert.notEqual(g2[0].expires, g1[0].expires);
  assert.doesNotMatch(JSON.stringify(first), /2026-10-1/, "no timestamp in index or cases");
});

// ---------------------------------------------------------------------------
// select
// ---------------------------------------------------------------------------

function selectFixture() {
  const root = app();
  const run = "r-sel";
  const mk = (key: string, target: string) => ({
    key,
    target,
    packet: null,
    file: `e2e/${target}.spec.ts`,
    title: key,
    status: "case" as const,
    cluster: key.slice(-4),
    case: `runs/${run}/confirm/cases/${key}.json`,
    inherited_from: null,
    known_issue: null,
    deterministic_verdict: null,
    reason: null,
  });
  const failures = [
    mk("p--td-high", "app.other"),
    mk("p--td-low", "app.other"),
    mk("p--flake", "app.other"),
    mk("p--bug-primary", "app.other"),
    mk("q--bug-critical", "app.home"),
    mk("q--untriaged", "app.home"),
    mk("q--bug-2", "app.home"),
    mk("q--bug-3", "app.home"),
    { ...mk("z--inherited", "app.home"), status: "inherited" as const, case: null },
  ];
  put(root, `runs/${run}/confirm/index.json`, json({ run, suite: "automation", results: "x", fatal: [], failures }));
  for (const f of failures) if (f.case) put(root, f.case, json({ key: f.key, lenses: ["oracle", "code", "env"] }));
  const tri = (key: string, verdict: string, confidence: string) => put(root, `runs/${run}/triage/${key}.json`, json({ test_key: key, verdict, confidence }));
  tri("p--td-high", "test-defect", "high");
  tri("p--td-low", "test-defect", "low");
  tri("p--flake", "env-flake", "medium");
  tri("p--bug-primary", "product-bug", "high");
  tri("q--bug-critical", "product-bug", "medium");
  tri("q--bug-2", "product-bug", "low");
  tri("q--bug-3", "product-bug", "low");
  return { root, run };
}

test("select: untriaged first, then product-bug (critical tier first), env-flake, test-defect low/medium, high", () => {
  const { root, run } = selectFixture();
  const r = select({ root, run, maxCases: 10, maxCasesPerTarget: 10 });
  assert.equal(r.line, "QALC-CONFIRM-SELECT: PASS 8 to judge, 0 unconfirmed");
  assert.deepEqual(r.dispatch.judge.map((j) => j.key), [
    "q--untriaged",
    "q--bug-2",
    "q--bug-3",
    "q--bug-critical",
    "p--bug-primary",
    "p--flake",
    "p--td-low",
    "p--td-high",
  ]);
  assert.deepEqual(r.dispatch.untriaged, ["q--untriaged"]);
  assert.deepEqual(r.dispatch.judge[0], { key: "q--untriaged", target: "app.home", case: `runs/${run}/confirm/cases/q--untriaged.json`, lenses: ["oracle", "code", "env"] });
  assert.deepEqual(readJson<DispatchFile>(root, `runs/${run}/confirm/dispatch.json`), r.dispatch);
});

test("select: the per-target cap and the overall budget; the overflow is listed with the triage verdict", () => {
  const { root, run } = selectFixture();
  const r = select({ root, run, maxCases: 4, maxCasesPerTarget: 2 });
  assert.equal(r.line, "QALC-CONFIRM-SELECT: PASS 4 to judge, 4 unconfirmed");
  assert.deepEqual(r.dispatch.judge.map((j) => j.key), ["q--untriaged", "q--bug-2", "p--bug-primary", "p--flake"]);
  assert.deepEqual(r.dispatch.unconfirmed, [
    { key: "q--bug-3", target: "app.home", triage_verdict: "product-bug", reason: "budget" },
    { key: "q--bug-critical", target: "app.home", triage_verdict: "product-bug", reason: "budget" },
    { key: "p--td-low", target: "app.other", triage_verdict: "test-defect", reason: "budget" },
    { key: "p--td-high", target: "app.other", triage_verdict: "test-defect", reason: "budget" },
  ]);
});

test("orderAndSelect: critical tier first within a group, then key", () => {
  const triage = new Map([
    ["a", { verdict: "product-bug", confidence: "high" }],
    ["b", { verdict: "product-bug", confidence: "high" }],
  ]);
  const { judge } = orderAndSelect(
    [{ key: "a", target: "t.primary" }, { key: "b", target: "t.critical" }],
    { triage, critical: new Set(["t.critical"]), maxCases: 10, maxCasesPerTarget: 3 },
  );
  assert.deepEqual(judge.map((j) => j.key), ["b", "a"]);
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

test("CLI: unknown subcommand, missing --run and missing results exit 2; prep and select exit 0", () => {
  const root = app();
  const quiet = <T>(fn: () => T): T => {
    const [log, err] = [console.log, console.error];
    console.log = console.error = () => {};
    try {
      return fn();
    } finally {
      [console.log, console.error] = [log, err];
    }
  };
  assert.equal(quiet(() => main(["bogus"])), 2);
  assert.equal(quiet(() => main([])), 2);
  assert.equal(quiet(() => main(["prep", "--root", root])), 2);
  assert.equal(quiet(() => main(["prep", "--root", root, "--run", "nope"])), 2);
  assert.equal(quiet(() => main(["prep", "--root", root, "--run", "nope", "--grant-max-files", "0"])), 2);
  put(root, "runs/r-cli/results.json", json(vitestResults()));
  assert.equal(quiet(() => main(["prep", "--root", root, "--run", "r-cli"])), 0);
  assert.equal(quiet(() => main(["select", "--root", root, "--run", "r-cli"])), 0);
  const d = readJson<DispatchFile>(root, "runs/r-cli/confirm/dispatch.json");
  assert.equal(d.judge.length, 1);
  assert.deepEqual(d.untriaged, [d.judge[0].key]);
});
