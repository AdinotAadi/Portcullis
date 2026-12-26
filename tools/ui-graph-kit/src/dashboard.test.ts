/**
 * The dashboard's promises: lanes never blend, absence is never zero, and a
 * verdict lands on the component it was about.
 *
 *   npx tsx --test src/dashboard.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildDashboard, readDashboardInputs, type DashboardInputs } from "./dashboard.js";
import type { UiGraph } from "./types.js";

// The graph says `idv-app`; the coverage files say `app` — the real-world mismatch.
const G = "idv-app";

const el = (id: string, component: string, opts: { critical?: boolean } = {}) => ({
  id: `element:${G}:${id}`,
  type: "element",
  label: id,
  component,
  tag: "button",
  kind: "button",
  role: "button",
  name: { value: id, source: "text", dynamic: false },
  locators: [{ expression: `getByRole('button', { name: '${id}' })`, priority: 2 }],
  fragility: { score: 0, reasons: [] },
  effects: { api: opts.critical ? ["api:x"] : [], navigatesTo: [], opens: [], toasts: [] },
  hints: { routes: ["/login"] },
  file: "src/pages/LoginPage.tsx",
});

const graph = {
  version: "1.1.0",
  generatedAt: "2026-09-30T00:00:00.000Z",
  stats: {},
  diagnostics: [],
  nodes: [
    { id: `app:${G}`, type: "app", label: G },
    {
      id: `component:${G}:src/pages/LoginPage.tsx#LoginPage`,
      type: "component",
      label: "LoginPage",
      name: "LoginPage",
      file: "src/pages/LoginPage.tsx",
      kind: "page",
      exportKind: "named",
      exportName: "LoginPage",
      moduleSpecifier: "@/pages/LoginPage",
      props: [],
      hooks: [],
      hookOrigins: [],
    },
    el("Sign in", `component:${G}:src/pages/LoginPage.tsx#LoginPage`, { critical: true }),
    el("Forgot", `component:${G}:src/pages/LoginPage.tsx#LoginPage`),
    {
      id: `module:${G}:src/lib/api.ts`,
      type: "module",
      label: "api.ts",
      file: "src/lib/api.ts",
      kind: "api-client",
      oracle: "derivable",
      oracleReason: "api-client",
      oracles: [{ kind: "api-client", reason: "" }],
      exports: [],
      packages: [],
      moduleSpecifier: "@/lib/api",
      risk: { score: 70, tier: "high", signals: [] },
    },
  ],
  edges: [
    { id: "e1", type: "IMPORTS", from: `component:${G}:src/pages/LoginPage.tsx#LoginPage`, to: `module:${G}:src/lib/api.ts` },
  ],
} as unknown as UiGraph;

const empty = (over: Partial<DashboardInputs> = {}): DashboardInputs => ({
  graphHash: "h",
  automation: null,
  component: null,
  unit: null,
  unitTargets: {},
  automationTargets: {},
  runs: [],
  inputs: [],
  ...over,
});

const row = (inp: DashboardInputs) => buildDashboard(graph, inp).components[0];

describe("buildDashboard", () => {
  test("missing inputs are 'not measured', never zero coverage", () => {
    const r = row(empty());
    assert.equal(r.automation.measured, false);
    assert.equal(r.component.measured, false);
    assert.equal(r.unitOwn.state, "no-module");
    assert.equal(r.flags.includes("no-lane"), false, "nothing measured → no claim that nothing covers it");
    const m = buildDashboard(graph, empty());
    assert.equal(m.scorecard.automation, null);
    assert.equal(m.scorecard.unit, null);
  });

  test("coverage rows join by file across different app slugs", () => {
    const r = row(
      empty({
        component: {
          app: "app",
          stack: "react",
          generated: "",
          graphHash: "h",
          totals: { components: 1, covered: 1, uncovered: 0, untargetable: 0 },
          rows: [
            {
              component: "LoginPage",
              id: "component:app:src/pages/LoginPage.tsx#LoginPage",
              kind: "page",
              coveredBy: ["src/pages/LoginPage.test.tsx"],
              by: "human",
              targetable: true,
            },
          ],
          testFiles: [],
          limits: [],
        },
      }),
    );
    assert.equal(r.component.by, "human");
    assert.deepEqual(r.component.files, ["src/pages/LoginPage.test.tsx"]);
  });

  test("automation splits runtime from static and flags open critical elements", () => {
    const r = row(
      empty({
        automation: {
          byElement: { [`element:${G}:Forgot`]: { origins: ["ts"], sources: [], keys: [], urls: [], matchedRoutes: [], provenance: {} } },
          elements: {} as never,
          evidence: { runtime: 0, staticOnly: 1 },
        } as never,
      }),
    );
    assert.equal(r.automation.staticOnly, 1);
    assert.equal(r.automation.runtime, 0);
    assert.equal(r.automation.critical.total - r.automation.critical.covered, 1);
    assert.ok(r.flags.includes("critical-uncovered"));
    assert.equal(r.automation.uncovered[0].label, "Sign in");
  });

  test("dependency rungs are listed but never make the component covered", () => {
    const r = row(
      empty({
        unit: {
          modules: [{ file: "src/lib/api.ts", rung: "executed-green" }],
          totals: {},
          pct: {},
        } as never,
        component: { rows: [], totals: {}, limits: [] } as never,
      }),
    );
    assert.equal(r.unitDeps.length, 1);
    assert.equal(r.unitDeps[0].rung, "executed-green");
    assert.equal(r.unitOwn.rung, null);
    assert.ok(r.flags.includes("no-lane"), "a tested dependency must not hide an untested component");
  });

  test("a component run target maps to its component by slug", () => {
    const r = row(
      empty({
        runs: [
          {
            runId: "20260929-1500-app-component",
            suite: "component",
            started: "2026-09-29T05:56:27.527Z",
            status: "running",
            targets: [
              { id: "app.pages.LoginPage", status: "failed", verified: null, result: "4/5 passed", verdict: "packet-gap x1", note: null },
            ],
          },
        ],
      }),
    );
    assert.equal(r.verdicts.length, 1);
    assert.equal(r.verdicts[0].target.verdict, "packet-gap x1");
    assert.ok(r.flags.includes("qa-failing"));
  });
});

describe("readDashboardInputs", () => {
  test("flags a coverage file computed against another graph as stale", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-dash-"));
    const out = path.join(root, "ui-graph-out");
    fs.mkdirSync(path.join(out, "qa"), { recursive: true });
    const raw = JSON.stringify(graph);
    fs.writeFileSync(path.join(out, "coverage.json"), JSON.stringify({ graphHash: "not-this-graph", byElement: {} }));
    fs.writeFileSync(path.join(out, "qa", "unit-coverage.json"), JSON.stringify({ modules: [] }));
    const inp = readDashboardInputs(root, out, raw);
    const state = Object.fromEntries(inp.inputs.map((i) => [i.key, i.state]));
    assert.equal(state.automation, "stale");
    assert.equal(state.unit, "unknown", "no graph hash is 'unknown', never 'fresh'");
    assert.equal(state.component, "missing");
    assert.equal(state.runs, "missing");
  });
});
