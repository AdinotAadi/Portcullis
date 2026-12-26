/**
 * S2 maintenance lane + C15 split/§5.7/ranking, on temp roots — never an app.
 *
 *   npx tsx --test src/maintenance.test.ts
 *
 * The pure half pins `decideLane` / `diffFacts` / the snapshot store; the CLI
 * half runs BOTH emitters end to end against a throwaway root: a first
 * emission is `lane: coverage`, a test designed against it stays current
 * (and passes the runner guard) through a run that changes the observed
 * facts, and a moved oracle turns it into `lane: maintenance` with a §5.8
 * diff that is the same on every re-emission.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
  commitRevision,
  confirmFeedback,
  decideLane,
  diffFacts,
  factsFrom,
  heldBlockedBy,
  heldForSuite,
  heldKeepFeedback,
  heldListing,
  indexPriorTests,
  readSnapshot,
  reevaluateHeld,
  renderMaintenanceSection,
  withoutHeld,
  KEEP_REVISIONS,
  type PriorTest,
  type SnapshotRevision,
} from "./maintenance.js";
import { main as moduleMain } from "./module-backlog.js";
import { main as componentMain } from "./component-backlog.js";
import { frontmatterField, packetBodyHashes, runPreExecGuards } from "./spec-guard.js";
import { CONFIRM_FEEDBACK_CLOSE, CONFIRM_FEEDBACK_OPEN, stripConfirmFeedback } from "./source-answers.js";
import { maintenanceRequests, type Ledger, type LedgerTarget } from "./ledger.js";
import { oracleRowsOf } from "./oracle-rows.js";
import type { GraphNode, UiGraph } from "./types.js";

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "qalc-maint-"));

function write(root: string, rel: string, text: string): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, "utf8");
}

/** Run a CLI `main()` with argv, silencing its log. */
function runCli(main: () => number, args: string[]): number {
  return runCliLogged(main, args).code;
}

/** Run a CLI `main()` with argv; its stdout lines are returned, not printed. */
function runCliLogged(main: () => number, args: string[]): { code: number; out: string[] } {
  const argv = process.argv;
  const log = console.log;
  const err = console.error;
  const out: string[] = [];
  process.argv = ["node", "cli", ...args];
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = () => {};
  try {
    return { code: main(), out };
  } finally {
    process.argv = argv;
    console.log = log;
    console.error = err;
  }
}

/** A ledger target as `ui:ledger` writes it; `held` set only when given. */
function ledgerTarget(id: string, suite: LedgerTarget["suite"], over: Partial<LedgerTarget> = {}): LedgerTarget {
  return {
    id, suite, status: "active", designAttempts: 1, totalDispatches: 1, lastVerdict: "test-defect",
    dispatches: [], verdicts: [], results: [], parked: null, ...over,
  };
}
function ledgerOf(targets: LedgerTarget[]): Ledger {
  return { tool: "ui:ledger", version: "0.1", updated: null, runsRecorded: [], targets: Object.fromEntries(targets.map((t) => [t.id, t])), quarantine: {} };
}
/** Writes `<out>/qa/run-ledger.json` — where every emitter reads it. */
function writeLedger(out: string, targets: LedgerTarget[]): void {
  fs.mkdirSync(path.join(out, "qa"), { recursive: true });
  fs.writeFileSync(path.join(out, "qa", "run-ledger.json"), JSON.stringify(ledgerOf(targets), null, 2));
}

const header = (o: { key?: string; id: string; hash: string; graph?: string; suite?: string; version?: number }): string =>
  [
    `/** qalc-provenance`,
    ` *  ${o.key ?? "packet"}: ${o.id}`,
    ...(o.suite ? [` *  suite: ${o.suite}`] : []),
    ` *  packet-hash: ${o.hash}`,
    ` *  graph-hash: ${o.graph ?? "g0"}`,
    ` *  spec-version: ${o.version ?? 1}`,
    ` */`,
    `import { expect, it } from "vitest";`,
    `it("x", () => { expect(1 + 1).toBe(2); });`,
    ``,
  ].join("\n");

// ===========================================================================
// Pure
// ===========================================================================

describe("facts and diff", () => {
  test("factsFrom keeps duplicate keys as #2, sorted", () => {
    assert.deepEqual(factsFrom([["b", "1"], ["a", "x"], ["b", "2"]]), { a: "x", b: "1", "b#2": "2" });
  });
  test("diffFacts: added, removed, changed — sorted by key", () => {
    const d = diffFacts({ a: "1", b: "2", c: "3" }, { a: "1", b: "20", d: "4" });
    assert.deepEqual(d.added, [{ key: "d", value: "4" }]);
    assert.deepEqual(d.removed, [{ key: "c", value: "3" }]);
    assert.deepEqual(d.changed, [{ key: "b", from: "2", to: "20" }]);
  });
});

describe("decideLane", () => {
  const prior = (hash: string | null, file = "t/x.staged.ts"): PriorTest => ({
    file, packet: "p", packetHash: hash, graphHash: "g", specVersion: 1, packetHashVersion: null, location: "staged",
  });
  const rev = (body: string, core: string, facts: Record<string, string>): SnapshotRevision => ({
    packetHash: sha(body), coreHash: sha(core), graphHash: "g", lane: "coverage", facts, body,
  });

  test("no prior test → coverage, not current", () => {
    const d = decideLane({ id: "p", priors: [], store: null, facts: {}, coreBody: "c", freshBody: "f" });
    assert.equal(d.lane, "coverage");
    assert.equal(d.coveredCurrent, false);
    assert.equal(renderMaintenanceSection(d, { suite: "unit", id: "p", qaOut: tmp(), graphHash: "g" }).length, 0);
  });

  test("header hash = fresh body → current, emit fresh verbatim", () => {
    const d = decideLane({ id: "p", priors: [prior(sha("f"))], store: null, facts: {}, coreBody: "c", freshBody: "f" });
    assert.equal(d.coveredCurrent, true);
    assert.equal(d.lane, "coverage");
    assert.equal(d.frozenBody, "f");
  });

  test("a ledger request (test-defect, escalation) turns a current test into maintenance", () => {
    const d = decideLane({
      id: "p", priors: [prior(sha("f"))], store: null, facts: {}, coreBody: "c", freshBody: "f",
      forceMaintenance: "ledger: last verdict test-defect",
    });
    assert.equal(d.lane, "maintenance");
    assert.equal(d.coveredCurrent, false);
    assert.equal(d.frozenBody, null, "a re-design reads today's packet, not a frozen one");
    // Without a prior test there is nothing to amend: the request changes nothing.
    const none = decideLane({ id: "p", priors: [], store: null, facts: {}, coreBody: "c", freshBody: "f", forceMaintenance: "x" });
    assert.equal(none.lane, "coverage");
  });

  test("context moved but core did not → current, the recorded body is re-emitted (frozen)", () => {
    const store = { tool: "qalc:oracle-snapshot" as const, id: "p", suite: "unit" as const, revisions: [rev("f-then", "c", { a: "1" })], pins: {} };
    const d = decideLane({ id: "p", priors: [prior(sha("f-then"))], store, facts: { a: "1" }, coreBody: "c", freshBody: "f-now" });
    assert.equal(d.coveredCurrent, true);
    assert.equal(d.frozenBody, "f-then");
  });

  test("core moved → maintenance, diffed against the prior's own revision", () => {
    const store = { tool: "qalc:oracle-snapshot" as const, id: "p", suite: "unit" as const, revisions: [rev("f-then", "c-then", { a: "1", b: "2" })], pins: {} };
    const d = decideLane({ id: "p", priors: [prior(sha("f-then"))], store, facts: { a: "1", c: "3" }, coreBody: "c-now", freshBody: "f-now" });
    assert.equal(d.lane, "maintenance");
    assert.equal(d.baseline?.kind, "revision");
    assert.deepEqual(d.diff?.added.map((x) => x.key), ["c"]);
    assert.deepEqual(d.diff?.removed.map((x) => x.key), ["b"]);
    const L = renderMaintenanceSection(d, { suite: "unit", id: "p", qaOut: tmp(), graphHash: "g2" }).join("\n");
    assert.match(L, /^## 5\.8 Maintenance context$/m);
    assert.match(L, /\| test file \| `t\/x\.staged\.ts` \(staged\) \|/);
    assert.match(L, /the graph has moved since/);
    assert.match(L, /\*\*Added — .*\(1\)\*\*/);
    assert.match(L, /\*\*Removed — .*\(1\)\*\*/);
  });

  test("a prior revision never snapshotted: pinned to the newest on file, so re-emission is identical", () => {
    const store = { tool: "qalc:oracle-snapshot" as const, id: "p", suite: "unit" as const, revisions: [rev("r0", "c0", { a: "1" })], pins: {} };
    const d1 = decideLane({ id: "p", priors: [prior("deadbeef")], store, facts: { a: "2" }, coreBody: "c1", freshBody: "f1" });
    assert.equal(d1.lane, "maintenance");
    assert.equal(d1.baseline?.kind, "pinned");
    assert.deepEqual(d1.pins, { deadbeef: sha("r0") });
    // a later emission recorded another revision — the pin still wins
    const later = { ...store, revisions: [...store.revisions, rev("r1", "c1", { a: "2" })], pins: d1.pins };
    const d2 = decideLane({ id: "p", priors: [prior("deadbeef")], store: later, facts: { a: "2" }, coreBody: "c1", freshBody: "f1" });
    assert.deepEqual(d2.diff, d1.diff);
    // nothing on file at first sight: pinned to null, "not computable" — also stable
    const d3 = decideLane({ id: "p", priors: [prior("deadbeef")], store: null, facts: { a: "2" }, coreBody: "c1", freshBody: "f1" });
    assert.equal(d3.diff, null);
    assert.deepEqual(d3.pins, { deadbeef: null });
    assert.match(renderMaintenanceSection(d3, { suite: "unit", id: "p", qaOut: tmp(), graphHash: "g" }).join("\n"), /\*\*Not computable\.\*\*/);
  });

  test("a split packet whose parent has a test → maintenance via the parent", () => {
    const pstore = { tool: "qalc:oracle-snapshot" as const, id: "par", suite: "component" as const, revisions: [rev("pb", "pc", { r1: "x", r2: "y", gone: "z" })], pins: {} };
    const d = decideLane({
      id: "par.b1", priors: [], store: null, facts: { r1: "x", r3: "new" }, coreBody: "c", freshBody: "f",
      parent: { id: "par", priors: [prior(sha("pb"), "t/par.staged.tsx")], store: pstore, siblingKeys: new Set(["r1", "r2", "r3"]) },
    });
    assert.equal(d.lane, "maintenance");
    assert.equal(d.viaParent, "par");
    // r2 lives in a sibling — not "removed" here; `gone` is stated by no split
    assert.deepEqual(d.diff?.removed.map((x) => x.key), ["gone"]);
    assert.deepEqual(d.diff?.added.map((x) => x.key), ["r3"]);
  });
});

describe("snapshot store and prior-test index", () => {
  test("commitRevision keeps referenced revisions and the newest few", () => {
    const qaOut = tmp();
    let store = null as ReturnType<typeof readSnapshot>;
    for (let i = 0; i < KEEP_REVISIONS + 4; i++)
      store = commitRevision(qaOut, "unit", "p", store, { packetHash: `h${i}`, coreHash: "c", graphHash: "g", lane: "coverage", facts: {}, body: "" }, { keep: ["h0"] });
    const back = readSnapshot(qaOut, "p")!;
    assert.ok(back.revisions.some((r) => r.packetHash === "h0"), "a revision a prior test cites survives pruning");
    assert.equal(back.revisions.length, KEEP_REVISIONS + 1);
  });

  test("indexPriorTests: one level deep, suite-filtered, promoted before staged", () => {
    const root = tmp();
    write(root, "t/unit/staged/a.staged.ts", header({ id: "a", hash: "h1", suite: "unit" }));
    write(root, "t/unit/a.test.ts", header({ id: "a", hash: "h0", suite: "unit" }));
    write(root, "t/unit/deeper/b.test.ts", header({ id: "b", hash: "h", suite: "unit" }));
    write(root, "t/unit/c.test.ts", header({ id: "c", hash: "h", suite: "automation" }));
    write(root, "t/unit/plain.test.ts", "it('x', () => {});\n");
    const idx = indexPriorTests(root, [{ dir: "t/unit", location: "promoted" }, { dir: "t/unit/staged", location: "staged" }], "unit");
    assert.deepEqual([...idx.keys()].sort(), ["a"]);
    assert.deepEqual(idx.get("a")!.map((p) => [p.file, p.location, p.packetHash]), [
      ["t/unit/a.test.ts", "promoted", "h0"],
      ["t/unit/staged/a.staged.ts", "staged", "h1"],
    ]);
  });
});

// ===========================================================================
// CLI — unit lane end to end
// ===========================================================================

function unitGraph(rules: Record<string, string>): UiGraph {
  return {
    version: "t", generatedAt: "t", diagnostics: [], stats: {},
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework: "react+vite" } as unknown as GraphNode,
      {
        id: "module:app:src/validation/schemas.ts", type: "module", label: "schemas", app: "app", file: "src/validation/schemas.ts",
        kind: "schema", moduleSpecifier: "@/validation/schemas", packages: ["zod"], oracle: "derivable", oracleReason: "zod-schema",
        oracles: [{ kind: "zod-schema" }], risk: { score: 10, tier: "low", signals: [] },
        exports: [{ name: "accountSchema", kind: "schema", arity: null }],
        schemaRules: { accountSchema: rules },
      } as unknown as GraphNode,
    ],
    edges: [],
  };
}

describe("module-backlog CLI (S2 + S6)", () => {
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const id = "app.validation.schemas";
  const packetFile = path.join(out, "qa", "module-packets", `${id}.md`);
  const staged = `src/__tests__/qalc/unit/staged/${id}.staged.ts`;
  const emit = () => {
    assert.equal(runCli(moduleMain, ["--root", root, "--out", "ui-graph-out"]), 0);
    return fs.readFileSync(packetFile, "utf8");
  };
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(unitGraph({ email: "z.string().email()" })));

  let h1 = "";
  test("first emission: lane coverage, snapshot recorded", () => {
    const text = emit();
    assert.match(text, /^lane: coverage$/m);
    assert.match(text, /^covered-current: false$/m);
    h1 = frontmatterField(text, "packet-hash")!;
    const snap = readSnapshot(out, id)!;
    assert.equal(snap.revisions.length, 1);
    assert.equal(snap.revisions[0].packetHash, h1);
    assert.equal(snap.revisions[0].facts["schema:accountSchema.email"], "z.string().email()");
    assert.doesNotMatch(text, /## 5\.8/);
  });

  test("a test designed against it stays current through a run — frozen body, the runner guard passes", () => {
    write(root, staged, header({ id, hash: h1, suite: "unit" }));
    write(root, "runs/20260930-1200-app-unit/results.json", JSON.stringify({
      tool: "ui:unit-run", suite: "unit", run: { started: "2026-09-30T12:00:00.000Z" },
      tests: [{ file: staged, title: "x", status: "passed" }, { file: staged, title: "y", status: "failed" }],
    }));
    const text = emit();
    assert.match(text, /^covered-current: true$/m);
    assert.match(text, /^lane: coverage$/m);
    assert.match(text, /^body-frozen: true/m);
    assert.ok(packetBodyHashes(text).includes(h1), "body byte-identical to what the test cites");
    const obs = JSON.parse(fs.readFileSync(path.join(out, "qa", "observed", `${id}.json`), "utf8"));
    assert.equal(obs.last.passed, 1);
    assert.equal(obs.last.failed, 1);
    const g = runPreExecGuards({ root, suite: "unit", files: [staged] });
    assert.deepEqual(g.findings.filter((f) => f.check === "packet-hash" || f.check === "packet-missing"), []);
    const backlog = JSON.parse(fs.readFileSync(path.join(out, "qa", "module-backlog.json"), "utf8"));
    assert.equal(backlog.targets[0].coveredCurrent, true);
    assert.ok(backlog.targets[0].rankReasons.includes("covered-current(ranked-last)"));
  });

  test("the oracle moves → lane maintenance with a §5.8 diff, observed block in §5.7, deterministic", () => {
    write(root, "ui-graph-out/ui-graph.json", JSON.stringify(unitGraph({ email: "z.string().email().max(80)", name: "z.string().min(1)" })));
    const text = emit();
    assert.match(text, /^lane: maintenance$/m);
    assert.match(text, new RegExp(`^prior-test: ${staged.replace(/\./g, "\\.")}$`, "m"));
    assert.match(text, /## 5\.8 Maintenance context/);
    assert.match(text, new RegExp(`\\| packet-hash \\| \`${h1}\` \\|`));
    assert.match(text, /\| spec-version \| 1 \|/);
    assert.match(text, /\*\*Added — [^*]*\(1\)\*\*[\s\S]*`schema:accountSchema\.name`/);
    assert.match(text, /\*\*Changed \(1\)\*\*[\s\S]*`schema:accountSchema\.email` \| z\.string\(\)\.email\(\) \| z\.string\(\)\.email\(\)\.max\(80\) \|/);
    assert.match(text, /### Observed in runs — context, NOT an oracle/);
    assert.match(text, /\*\*Never assertable\.\*\*/);
    assert.ok(text.indexOf("## 5.7") < text.indexOf("## 5.8") && text.indexOf("## 5.8") < text.indexOf("## 5.9"), "fixed body order");
    const body1 = text.slice(text.indexOf("\n---\n") + 5);
    const again = emit();
    assert.equal(again.slice(again.indexOf("\n---\n") + 5), body1, "same inputs, same body");
    // the guard now fails the stale test, as it must
    const g = runPreExecGuards({ root, suite: "unit", files: [staged] });
    assert.ok(g.findings.some((f) => f.check === "packet-hash"));
  });

  test("the amended test is current again, and stays so", () => {
    const text = fs.readFileSync(packetFile, "utf8");
    const hm = frontmatterField(text, "packet-hash")!;
    write(root, staged, header({ id, hash: hm, suite: "unit", version: 2 }));
    const next = emit();
    assert.match(next, /^covered-current: true$/m);
    assert.ok(packetBodyHashes(next).includes(hm));
  });
});

// ===========================================================================
// CLI — component lane end to end (C15 + S2)
// ===========================================================================

function comp(id: string, name: string, file: string, over: Record<string, unknown> = {}): GraphNode {
  return {
    id, type: "component", label: name, app: "app", file, line: 1, name, exportName: name, exportKind: "named",
    moduleSpecifier: `@/${file.replace(/^src\//, "").replace(/\.tsx$/, "")}`, isDefaultExport: false, kind: "fragment",
    props: [], propSpecs: [], content: [], hookOrigins: [], overlay: null, portal: false, hooks: [], ...over,
  } as unknown as GraphNode;
}
function btn(component: string, name: string, gates: string[] = [], line = 10): GraphNode {
  return {
    id: `element:app:${component}:${name}`, type: "element", label: name, app: "app", component, tag: "button", kind: "button",
    role: "button", actions: ["click"], name: { value: name, source: "text", dynamic: false }, attrs: {}, handlers: {}, states: {},
    visibility: { gates, repeated: false, behindOverlay: false }, scope: { chain: [], portal: false, container: null },
    validation: [], locators: [], ambiguity: { duplicates: [], strictModeRisk: false }, fragility: { score: 0, reasons: [] },
    effects: { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: false },
    hints: { needsTestId: false, suggestedTestId: null, debounceMs: null, routes: [], preconditionPath: [], preconditionSteps: [], preconditionRefs: [], settleOn: [], assertOn: { empty: [], error: [] } },
    line,
  } as unknown as GraphNode;
}

describe("component-backlog CLI (C15 split/§5.7/rank + S2)", () => {
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const P = "component:app:src/components/Panel.tsx#Panel";
  const C = "component:app:src/components/Card.tsx#Card";
  const graph: UiGraph = {
    version: "t", generatedAt: "t", diagnostics: [], stats: {},
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework: "react+vite" } as unknown as GraphNode,
      comp(P, "Panel", "src/components/Panel.tsx", { hooks: ["useState", "useEffect"] }),
      comp(C, "Card", "src/components/Card.tsx"),
      // 13 rows: 1 unconditional, 6 under `open`, 6 under `!open` → packed as base+b1 (7), b2 (6).
      btn(P, "Open", [], 10),
      ...[1, 2, 3, 4, 5, 6].map((i) => btn(P, `Save${i}`, ["open"], 10 + i)),
      ...[1, 2, 3, 4, 5, 6].map((i) => btn(P, `Cancel${i}`, ["!open"], 20 + i)),
      btn(C, "Like", [], 5),
      { id: "route:app:/p", type: "route", label: "/p", app: "app", path: "/p", urlPath: "/p", params: [], guards: [], componentName: "Panel" } as unknown as GraphNode,
    ],
    edges: [{ id: "e1", type: "ROUTE_RENDERS", from: "route:app:/p", to: P }] as UiGraph["edges"],
  };
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graph));
  write(root, "ui-graph-out/qa/component-coverage.json", JSON.stringify({
    rows: [
      { id: P, by: "none", coveredBy: [] },
      { id: C, by: "human", coveredBy: ["src/components/Card.test.tsx"] },
    ],
    testFiles: [{ file: "src/components/Card.test.tsx", qalc: false, executable: true, green: null }],
  }));
  write(root, "ui-graph-out/coverage.json", JSON.stringify({ visitedRouteIds: ["route:app:/p"], byElement: {} }));
  // A QALC test for the UNSPLIT Panel packet, from before the split existed.
  write(root, "src/__tests__/qalc/staged/app.components.Panel.staged.tsx", header({ key: "spec", id: "app.components.Panel", hash: "0".repeat(64) }));
  write(root, "ui-graph-out/qa/component-packets/app.components.Panel.md", "---\npacket: app.components.Panel\n---\n\nold\n");

  const emit = () => assert.equal(runCli(componentMain, ["--root", root, "--out", "ui-graph-out"]), 0);
  const read = (id: string) => fs.readFileSync(path.join(out, "qa", "component-packets", `${id}.md`), "utf8");

  test("§7: over 10 rows → whole branches packed into ≤10-row packets, test files follow, the unsplit packet is gone", () => {
    emit();
    const json = JSON.parse(fs.readFileSync(path.join(out, "qa", "component-backlog.json"), "utf8"));
    const ids = json.targets.map((t: { id: string }) => t.id).sort();
    assert.deepEqual(ids, ["app.components.Card", "app.components.Panel.b2", "app.components.Panel.base-b1"]);
    assert.ok(!fs.existsSync(path.join(out, "qa", "component-packets", "app.components.Panel.md")));
    const b1 = read("app.components.Panel.base-b1");
    assert.match(b1, /^test-file: src\/__tests__\/qalc\/staged\/app\.components\.Panel\.base-b1\.staged\.tsx$/m);
    assert.match(b1, /^split-of: app\.components\.Panel$/m);
    assert.match(b1, /§7 split `base-b1` of `app\.components\.Panel`/);
    assert.match(b1, /^oracle-rows: 7$/m);
    assert.match(read("app.components.Panel.b2"), /^oracle-rows: 6$/m);
    assert.match(b1, /<Route path="\/p" element=\{<Panel \/>\} \/>/, "render snippet shared");
  });

  test("S2: the unsplit packet's test puts every split in the maintenance lane", () => {
    for (const id of ["app.components.Panel.base-b1", "app.components.Panel.b2"]) {
      const t = read(id);
      assert.match(t, /^lane: maintenance$/m, id);
      assert.match(t, /^split-from-tested: app\.components\.Panel$/m);
      assert.match(t, /This packet is a §7 split of `app\.components\.Panel`/);
    }
    assert.match(read("app.components.Card"), /^lane: coverage$/m);
  });

  test("C15 §5.7: who covers the component, informational only", () => {
    const card = read("app.components.Card");
    assert.match(card, /## 5\.7 Existing coverage/);
    assert.match(card, /\*\*Covered by: human\*\*/);
    assert.match(card, /\| `src\/components\/Card\.test\.tsx` \| human \| yes \| not measured \|/);
    assert.match(card, /never narrows scope/);
    assert.match(read("app.components.Panel.base-b1"), /\*\*Covered by: nobody\*\*/);
  });

  test("C15 ranking: uncovered-by-humans, hooks, reachable-from-covered-route", () => {
    const json = JSON.parse(fs.readFileSync(path.join(out, "qa", "component-backlog.json"), "utf8"));
    const md = fs.readFileSync(path.join(out, "qa", "component-backlog.md"), "utf8");
    assert.match(md, /`app\.components\.Panel\.base-b1` \| maintenance \|.*2 hook\(s\).*uncovered-by-humans.*reachable-from-covered-route/);
    assert.match(md, /`app\.components\.Card` \| coverage \|.*human-covered/);
    assert.doesNotMatch(md.split("\n").find((l) => l.includes("`app.components.Card`"))!, /reachable-from-covered-route/);
    const card = json.targets.find((t: { id: string }) => t.id === "app.components.Card");
    const base = json.targets.find((t: { id: string }) => t.id === "app.components.Panel.base-b1");
    assert.ok(base.rank > card.rank);
    assert.equal(json.targets[json.targets.length - 1].id, "app.components.Card", "maintenance packets are listed first");
  });

  test("oracle snapshots are written per packet, and re-emission is byte-identical", () => {
    assert.ok(readSnapshot(out, "app.components.Panel.b2")!.revisions[0].facts);
    const before = read("app.components.Panel.b2");
    emit();
    const after = read("app.components.Panel.b2");
    assert.equal(after.slice(after.indexOf("\n---\n")), before.slice(before.indexOf("\n---\n")));
  });

  test("without coverage.json the reach input is skipped and says so", () => {
    fs.rmSync(path.join(out, "coverage.json"));
    emit();
    const md = fs.readFileSync(path.join(out, "qa", "component-backlog.md"), "utf8");
    assert.match(md, /covered-route:n\/a\(no coverage\.json\)/);
  });
});

// ===========================================================================
// Held on bug (decision 66) — shared helpers and both CLIs
// ===========================================================================

describe("held on bug: shared helpers", () => {
  const held = { issue: "ISSUE-3", since: "r1" };
  const l = ledgerOf([
    ledgerTarget("u.held", "unit", { held }),
    ledgerTarget("u.redesign", "unit"),
    ledgerTarget("c.held", "component", { held: { issue: "ISSUE-4", since: "r2" } }),
    ledgerTarget("x.held", null, { held: { issue: "ISSUE-5", since: "r3" } }),
  ]);

  test("heldForSuite: the suite's holds plus suite-less ones; heldBlockedBy prints the issue", () => {
    assert.deepEqual([...heldForSuite(l, "unit").keys()], ["u.held", "x.held"]);
    assert.deepEqual([...heldForSuite(l, "component").keys()], ["c.held", "x.held"]);
    assert.deepEqual(heldForSuite(ledgerOf([]), "unit"), new Map());
    assert.equal(heldBlockedBy("ISSUE-3"), "held-on-bug: ISSUE-3");
  });

  test("withoutHeld: held wins over a ledger test-defect request; the rest stand", () => {
    const req = maintenanceRequests(l, "unit");
    assert.ok(req.targets.has("u.held"), "the ledger alone still asks for the held target");
    const kept = withoutHeld(req, heldForSuite(l, "unit"));
    assert.deepEqual([...kept.targets.keys()], ["u.redesign"]);
    assert.equal(kept.files, req.files);
  });

  test("heldListing: staged file from the packet, the fallback, else null; a suite-less hold only with a packet", () => {
    const dir = tmp();
    write(dir, "u.held.md", "---\npacket: u.held\ntest-file: t/u.held.staged.ts\n---\n\nbody\n");
    const pf = (id: string) => path.join(dir, `${id}.md`);
    assert.deepEqual(heldListing(l, "unit", pf, "test-file"), [{ target: "u.held", issue: "ISSUE-3", since: "r1", stagedFile: "t/u.held.staged.ts" }]);
    write(dir, "x.held.md", "---\npacket: x.held\n---\n");
    assert.deepEqual(heldListing(l, "unit", pf, "test-file").map((h) => [h.target, h.stagedFile]), [["u.held", "t/u.held.staged.ts"], ["x.held", null]]);
    assert.deepEqual(heldListing(l, "component", pf, "test-file", (id) => `t/${id}.staged.tsx`).map((h) => [h.target, h.stagedFile]), [
      ["c.held", "t/c.held.staged.tsx"],
      ["x.held", null],
    ]);
  });
});

function unitGraph2(): UiGraph {
  const g = unitGraph({ email: "z.string().email()" });
  g.nodes.push({
    id: "module:app:src/validation/other.ts", type: "module", label: "other", app: "app", file: "src/validation/other.ts",
    kind: "schema", moduleSpecifier: "@/validation/other", packages: ["zod"], oracle: "derivable", oracleReason: "zod-schema",
    oracles: [{ kind: "zod-schema" }], risk: { score: 10, tier: "low", signals: [] },
    exports: [{ name: "otherSchema", kind: "schema", arity: null }],
    schemaRules: { otherSchema: { name: "z.string().min(1)" } },
  } as unknown as GraphNode);
  return g;
}

describe("module-backlog CLI: held on bug (decision 66)", () => {
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const H = "app.validation.schemas";
  const staged = `src/__tests__/qalc/unit/staged/${H}.staged.ts`;
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(unitGraph2()));
  // The `@/` alias must resolve, or both targets are already blocked on `unresolvable-import`.
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }));
  write(root, "src/validation/schemas.ts", "export const accountSchema = {};\n");
  write(root, "src/validation/other.ts", "export const otherSchema = {};\n");
  type T = { id: string; rank: number; lane: string; blockedBy: string[]; coveredCurrent: boolean; rankReasons: string[] };
  const emit = () => {
    const r = runCliLogged(moduleMain, ["--root", root, "--out", "ui-graph-out"]);
    assert.equal(r.code, 0);
    const json = JSON.parse(fs.readFileSync(path.join(out, "qa", "module-backlog.json"), "utf8"));
    return { json, out: r.out, packet: fs.readFileSync(path.join(out, "qa", "module-packets", `${H}.md`), "utf8") };
  };
  const ids = (json: { targets: T[] }) => json.targets.map((t) => t.id);

  let noLedger: { targets: T[] } = { targets: [] };
  let h1 = "";
  test("no ledger: nothing held, `held: []`, no HELD section", () => {
    h1 = frontmatterField(emit().packet, "packet-hash")!;
    write(root, staged, header({ id: H, hash: h1, suite: "unit" }));
    const e = emit();
    noLedger = e.json;
    assert.deepEqual(e.json.held, []);
    assert.ok(e.json.targets.every((t: T) => !t.blockedBy.length));
    assert.ok(!e.out.some((l) => /HELD|held-on-bug/.test(l)));
  });

  test("control: the ledger's test-defect alone sends the target to maintenance, first", () => {
    writeLedger(out, [ledgerTarget(H, "unit")]);
    const { json } = emit();
    assert.equal(ids(json)[0], H);
    assert.equal(json.targets[0].lane, "maintenance");
  });

  test("held: blocked with its issue, ranked last, not redesigned, packet frozen", () => {
    writeLedger(out, [ledgerTarget(H, "unit", { held: { issue: "ISSUE-3", since: "r1" } })]);
    const e = emit();
    const t = e.json.targets.find((x: T) => x.id === H) as T;
    assert.equal(ids(e.json).at(-1), H, "ranked last");
    assert.equal(t.rank, e.json.targets.length);
    assert.deepEqual(t.blockedBy, ["held-on-bug: ISSUE-3"]);
    assert.equal(t.lane, "coverage", "held wins over the ledger's maintenance request");
    assert.ok(!t.rankReasons.some((r) => r.startsWith("maintenance requested")));
    assert.equal(e.json.totals.blocked, 1);
    assert.match(e.packet, /^blocked-by: \["held-on-bug: ISSUE-3"\]$/m);
    assert.equal(frontmatterField(e.packet, "packet-hash"), h1, "the body the held test was designed against");
    const g = runPreExecGuards({ root, suite: "unit", files: [staged] });
    assert.deepEqual(g.findings.filter((f) => f.check === "packet-hash" || f.check === "packet-missing"), []);
    assert.deepEqual(e.json.held, [{ target: H, issue: "ISSUE-3", since: "r1", stagedFile: staged }]);
    assert.ok(e.out.some((l) => l.includes("HELD 1 target(s)")));
    assert.ok(e.out.some((l) => l.includes(`[BLOCKED] held-on-bug: ISSUE-3  ${H}`) && l.includes(staged)));
  });

  test("ledger removed: the output is what it was with no ledger", () => {
    fs.rmSync(path.join(out, "qa", "run-ledger.json"));
    const { json } = emit();
    assert.deepEqual(json.targets, noLedger.targets);
    assert.deepEqual(json.held, []);
  });
});

describe("component-backlog CLI: held on bug (decision 66)", () => {
  const P = "component:app:src/components/Panel.tsx#Panel";
  const C = "component:app:src/components/Card.tsx#Card";
  const graphOf = (panelRows: GraphNode[]): UiGraph => ({
    version: "t", generatedAt: "t", diagnostics: [], stats: {},
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework: "react+vite" } as unknown as GraphNode,
      comp(P, "Panel", "src/components/Panel.tsx", { hooks: ["useState", "useEffect"] }),
      comp(C, "Card", "src/components/Card.tsx"),
      ...panelRows,
      btn(C, "Like", [], 5),
    ],
    edges: [],
  });
  const json = (out: string) => JSON.parse(fs.readFileSync(path.join(out, "qa", "component-backlog.json"), "utf8"));
  type T = { id: string; lane: string; blockedBy: string[]; coveredCurrent: boolean; rankReasons: string[] };

  test("held: blocked with its issue, ranked last, not redesigned; no ledger → unchanged", () => {
    const root = tmp();
    const out = path.join(root, "ui-graph-out");
    const id = "app.components.Panel";
    const staged = `src/__tests__/qalc/staged/${id}.staged.tsx`;
    write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graphOf([btn(P, "Open", [], 10), btn(P, "Save", ["open"], 11)])));
    const emit = () => runCliLogged(componentMain, ["--root", root, "--out", "ui-graph-out"]);
    assert.equal(emit().code, 0);
    const h = frontmatterField(fs.readFileSync(path.join(out, "qa", "component-packets", `${id}.md`), "utf8"), "packet-hash")!;
    // Component packet hashes are versioned: a header without the version reads as v1.
    write(root, staged, header({ key: "spec", id, hash: h }).replace(" *  graph-hash:", " *  packet-hash-version: 2\n *  graph-hash:"));
    const e0 = emit();
    const noLedger = json(out);
    assert.deepEqual(noLedger.held, []);
    assert.ok(noLedger.targets.every((t: T) => !t.blockedBy.length));
    assert.ok(!e0.out.some((l) => /HELD|BLOCKED/.test(l)));

    writeLedger(out, [ledgerTarget(id, "component")]);
    emit();
    assert.equal(json(out).targets[0].id, id, "control: the ledger's test-defect alone puts it first, in maintenance");
    assert.equal(json(out).targets[0].lane, "maintenance");

    writeLedger(out, [ledgerTarget(id, "component", { held: { issue: "ISSUE-4", since: "r2" } })]);
    const e = emit();
    const j = json(out);
    const t = j.targets.at(-1) as T;
    assert.equal(t.id, id, "ranked last");
    assert.deepEqual(t.blockedBy, ["held-on-bug: ISSUE-4"]);
    assert.equal(t.lane, "coverage", "held wins over the ledger's maintenance request");
    assert.equal(t.coveredCurrent, true);
    const packet = fs.readFileSync(path.join(out, "qa", "component-packets", `${id}.md`), "utf8");
    assert.equal(frontmatterField(packet, "packet-hash"), h, "packet body unchanged");
    assert.match(packet, /^blocked-by: \["held-on-bug: ISSUE-4"\]$/m);
    assert.deepEqual(j.held, [{ target: id, issue: "ISSUE-4", since: "r2", stagedFile: staged }]);
    assert.ok(e.out.some((l) => l.includes(`[BLOCKED] held-on-bug: ISSUE-4  ${id}`) && l.includes(staged)));
    const row = fs.readFileSync(path.join(out, "qa", "component-backlog.md"), "utf8").split(/\r?\n/).find((l) => l.includes("`app.components.Panel`"))!;
    assert.match(row, /`app\.components\.Panel` \| coverage \(current\) \[BLOCKED\] held-on-bug: ISSUE-4 \|/);
    assert.doesNotMatch(row, /maintenance requested/);
    assert.doesNotMatch(packet, /^rank-reasons:.*maintenance requested/m);

    fs.rmSync(path.join(out, "qa", "run-ledger.json"));
    emit();
    assert.deepEqual(json(out).targets, noLedger.targets, "no ledger → unchanged output");
  });

  test("a held parent holds its §7 splits — not re-offered as maintenance; staged file from the test's header", () => {
    const root = tmp();
    const out = path.join(root, "ui-graph-out");
    const rows = [
      btn(P, "Open", [], 10),
      ...[1, 2, 3, 4, 5, 6].map((i) => btn(P, `Save${i}`, ["open"], 10 + i)),
      ...[1, 2, 3, 4, 5, 6].map((i) => btn(P, `Cancel${i}`, ["!open"], 20 + i)),
    ];
    write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graphOf(rows)));
    const parentTest = "src/__tests__/qalc/staged/app.components.Panel.staged.tsx";
    write(root, parentTest, header({ key: "spec", id: "app.components.Panel", hash: "0".repeat(64) }));
    writeLedger(out, [ledgerTarget("app.components.Panel", "component", { lastVerdict: "product-bug", held: { issue: "ISSUE-9", since: "r5" } })]);
    assert.equal(runCli(componentMain, ["--root", root, "--out", "ui-graph-out"]), 0);
    const j = json(out);
    assert.deepEqual(j.targets.map((t: T) => t.id).sort(), ["app.components.Card", "app.components.Panel.b2", "app.components.Panel.base-b1"]);
    assert.equal(j.targets[0].id, "app.components.Card", "the only unblocked packet comes first");
    for (const t of j.targets.slice(1) as T[]) assert.deepEqual(t.blockedBy, ["held-on-bug: ISSUE-9"], t.id);
    assert.deepEqual(j.held, [{ target: "app.components.Panel", issue: "ISSUE-9", since: "r5", stagedFile: parentTest }]);
  });
});

// ===========================================================================
// Confirmed test defect → §5.8 feedback (decision 66, invariant 10)
// ===========================================================================

const CANARY = "CANARY-SRC-7f3a";
const RUN = "20261014-0900-app-unit";
const ORACLE_SUMMARY = 'The test expects the toast "Saved!" but §5.4 row 3 states "Saved".';

/**
 * A confirm run for `target` the way `ui:confirm` lays it out: a tally whose
 * roll-up sends the target back as a test-defect and keeps one sibling that
 * caught ISSUE-3, the oracle judge's vote, the index, and the known-issues
 * index. Every sealed or triager file — `confirm/code/`, `confirm/grants/`,
 * `issues/`, `jira-drafts/`, `triage/` — carries the canary, and so does a
 * vote reachable only through a tally key that climbs into `confirm/code/`.
 */
function writeConfirmRun(root: string, out: string, target: string, over: { next?: string } = {}): void {
  const td = `${target}--aaaa1111`;
  const inh = `${target}--bbbb2222`;
  const bug = `${target}--cccc3333`;
  const climb = `../code/${td}`;
  const c = `runs/${RUN}/confirm`;
  const row = (key: string, status: string, outcome: string, inherited_from: string | null = null) => ({
    key, target, cluster: null, status, votes: {}, outcome, confidence: "UNANIMOUS", cause_located: false, triage: "none",
    triage_verdict: null, veto: null, needs_gate: false, gate: null, settled: null, inherited_from, known_issue: null,
    missing_lenses: [], invalid: [],
  });
  write(root, `${c}/tally.json`, JSON.stringify({
    run: RUN, gate_on: "split",
    rows: [row(td, "case", "TEST_DEFECT"), row(inh, "inherited", "TEST_DEFECT", td), row(bug, "case", "PRODUCT_BUG"), row(climb, "case", "TEST_DEFECT")],
    targets: [{ target, next: over.next ?? "test-defect", ledger_verdict: over.next ?? "test-defect", issue_keys: [bug], keep: [bug], unconfirmed: false }],
  }));
  write(root, `${c}/index.json`, JSON.stringify({ run: RUN, failures: [
    { key: td, target, title: "saves the template", status: "case" },
    { key: inh, target, title: "saves twice", status: "inherited", inherited_from: td },
    { key: bug, target, title: "shows an error when the name is taken", status: "case" },
  ] }));
  const vote = (key: string, lens: string, summary: string) =>
    JSON.stringify({ key, lens, verdict: "TEST_DEFECT", citations: ["spec:12"], plain_summary: summary, assertion_backed: "no" });
  write(root, `${c}/judgements/${td}-oracle.json`, vote(td, "oracle", ORACLE_SUMMARY));
  write(root, `${c}/judgements/${inh}-oracle.json`, vote(inh, "oracle", "INHERITED — never quoted"));
  write(root, `${c}/judgements/${td}-env.json`, vote(td, "env", "ENV — never quoted"));
  // Sealed and triager files: the canary must never surface.
  write(root, `${c}/code/${td}.json`, JSON.stringify({
    key: td, lens: "code", verdict: "TEST_DEFECT", citations: [`src/${CANARY}.ts:4`],
    plain_summary: `code judge: ${CANARY}`, divergence: `src/${CANARY}.ts:4`,
  }));
  write(root, `${c}/code/${td}-oracle.json`, vote(climb, "oracle", `climbed into confirm/code: ${CANARY}`));
  write(root, `${c}/grants/${td}.json`, JSON.stringify({ key: td, files: [`src/${CANARY}.ts`] }));
  write(root, `runs/${RUN}/issues/ISSUE-3.md`, `# ISSUE-3\nLikely cause: src/${CANARY}.ts:4\n`);
  write(root, `runs/${RUN}/jira-drafts/ISSUE-3.md`, `Likely cause: ${CANARY}\n`);
  write(root, `runs/${RUN}/triage/${td}.json`, JSON.stringify({ test_key: td, target, verdict: "test-defect", file: "x", bundle: { title: CANARY, actual: CANARY } }));
  write(out, "qa/known-issues.json", JSON.stringify({ issues: [
    { id: "ISSUE-3", target, title: "Name-taken error not shown", error_signature: "e", status: "open", runs: [RUN] },
    { id: "ISSUE-8", target: "some.other.target", title: "other", error_signature: "e", status: "open", runs: [RUN] },
    { id: "ISSUE-9", target, title: "an older run's issue", error_signature: "f", status: "open", runs: ["20260101-0000-app-unit"] },
  ] }));
}

/** Every file under `dir`, recursively — for the canary sweep. */
function allFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allFiles(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}

/** No emitted file (packet, JSON, snapshot, observed) and no CLI output line carries the canary. */
function assertNoCanary(out: string, lines: string[]): void {
  for (const f of allFiles(out)) assert.ok(!fs.readFileSync(f, "utf8").includes(CANARY), `canary leaked into ${f}`);
  for (const l of lines) assert.ok(!l.includes(CANARY), `canary leaked into CLI output: ${l}`);
}

/** Run a CLI `main()`; stdout AND stderr lines are returned, not printed. */
function runCliAll(main: () => number, args: string[]): { code: number; out: string[] } {
  const argv = process.argv;
  const [log, warn, err] = [console.log, console.warn, console.error];
  const out: string[] = [];
  process.argv = ["node", "cli", ...args];
  console.log = console.warn = console.error = (...a: unknown[]) => void out.push(a.join(" "));
  try {
    return { code: main(), out };
  } finally {
    process.argv = argv;
    [console.log, console.warn, console.error] = [log, warn, err];
  }
}

const verdictAt = (run: string): Partial<LedgerTarget> => ({ verdicts: [{ run, at: "2026-10-14T09:30:00.000Z", verdict: "test-defect" }] });
const bodyOf = (text: string): string => text.slice(text.indexOf("\n---\n") + 5);

describe("confirmFeedback (decision 66)", () => {
  const T = "app.validation.schemas";

  test("the oracle judge's finding and the kept sibling with its issue id — nothing else", () => {
    const root = tmp();
    const out = path.join(root, "ui-graph-out");
    writeLedger(out, [ledgerTarget(T, "unit", verdictAt(RUN))]);
    writeConfirmRun(root, out, T);
    assert.deepEqual(confirmFeedback(root, out, T), [
      CONFIRM_FEEDBACK_OPEN,
      `**Confirmed test defect (decision 66, run ${RUN})** — ${ORACLE_SUMMARY}`,
      ``,
      `Keep these assertions — they caught ISSUE-3: "shows an error when the name is taken"`,
      CONFIRM_FEEDBACK_CLOSE,
      ``,
    ]);
  });

  test("several findings are listed one per line, clipped to 300 chars; no issue id → 'a confirmed bug'", () => {
    const root = tmp();
    const out = path.join(root, "ui-graph-out");
    writeLedger(out, [ledgerTarget(T, "unit", verdictAt(RUN))]);
    writeConfirmRun(root, out, T);
    fs.rmSync(path.join(out, "qa", "known-issues.json"));
    const c = path.join(root, "runs", RUN, "confirm");
    const tally = JSON.parse(fs.readFileSync(path.join(c, "tally.json"), "utf8"));
    const second = `${T}--dddd4444`;
    tally.rows.push({ ...tally.rows[0], key: second });
    fs.writeFileSync(path.join(c, "tally.json"), JSON.stringify(tally));
    const long = "word ".repeat(100);
    fs.writeFileSync(
      path.join(c, "judgements", `${second}-oracle.json`),
      JSON.stringify({ key: second, lens: "oracle", verdict: "NEEDS_VERIFICATION", citations: [], plain_summary: long }),
    );
    const lines = confirmFeedback(root, out, T)!;
    assert.match(lines[1], /— the source-blind oracle judge's finding, one line per failing test:$/);
    assert.equal(lines[2], `- ${ORACLE_SUMMARY}`);
    assert.ok(lines[3].startsWith("- (oracle judge voted NEEDS_VERIFICATION) word word"));
    assert.equal(lines[3].length, 2 + 300);
    assert.ok(lines[3].endsWith("…"));
    assert.equal(lines[5], `Keep these assertions — they caught a confirmed bug: "shows an error when the name is taken"`);
  });

  test("any source missing, or a verdict that moved on → null, never a throw", () => {
    const root = tmp();
    const out = path.join(root, "ui-graph-out");
    assert.equal(confirmFeedback(root, out, T), null, "no ledger");
    writeLedger(out, [ledgerTarget(T, "unit")]);
    assert.equal(confirmFeedback(root, out, T), null, "no verdict record names a run");
    writeLedger(out, [ledgerTarget(T, "unit", verdictAt(RUN))]);
    assert.equal(confirmFeedback(root, out, T), null, "no tally for that run");
    writeConfirmRun(root, out, T, { next: "product-bug" });
    assert.equal(confirmFeedback(root, out, T), null, "the roll-up did not send it back as a test-defect");
    writeConfirmRun(root, out, T);
    writeLedger(out, [ledgerTarget(T, "unit", { ...verdictAt(RUN), lastVerdict: "executed-green" })]);
    assert.equal(confirmFeedback(root, out, T), null, "the last verdict is no longer test-defect");
    writeLedger(out, [ledgerTarget(T, "unit", { verdicts: [{ run: "../x", at: "t", verdict: "test-defect" }] })]);
    assert.equal(confirmFeedback(root, out, T), null, "a run id that is not one path segment");
    fs.writeFileSync(path.join(out, "qa", "run-ledger.json"), "{ not json");
    assert.equal(confirmFeedback(root, out, T), null, "an unreadable ledger");
  });

  test("the delimited block is exactly what stripConfirmFeedback removes", () => {
    const root = tmp();
    const out = path.join(root, "ui-graph-out");
    writeLedger(out, [ledgerTarget(T, "unit", verdictAt(RUN))]);
    writeConfirmRun(root, out, T);
    const before = ["## 5.8 Maintenance context", "", "prior", ""];
    const after = ["## 5.9 Designer rules", "", "x", ""];
    const without = [...before, ...after].join("\n");
    const withBlock = [...before, ...confirmFeedback(root, out, T)!, ...after].join("\n");
    assert.notEqual(withBlock, without);
    assert.equal(stripConfirmFeedback(withBlock), without);
    assert.equal(stripConfirmFeedback(without), without);
  });
});

// The control in each CLI test keeps the confirm run on disk and drops only
// the ledger's verdict record: S6 folds the tally's LABELS into §5.7's
// "observed in runs" block, so removing the tally would move §5.7 too.

describe("module-backlog CLI: confirmed test-defect feedback in §5.8 (decision 66)", () => {
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const H = "app.validation.schemas";
  const staged = `src/__tests__/qalc/unit/staged/${H}.staged.ts`;
  const packetFile = path.join(out, "qa", "module-packets", `${H}.md`);
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(unitGraph2()));
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }));
  write(root, "src/validation/schemas.ts", "export const accountSchema = {};\n");
  write(root, "src/validation/other.ts", "export const otherSchema = {};\n");
  const emit = () => {
    const r = runCliAll(moduleMain, ["--root", root, "--out", "ui-graph-out"]);
    assert.equal(r.code, 0);
    return { out: r.out, packet: fs.readFileSync(packetFile, "utf8") };
  };

  let control = "";
  test("control: test-defect with no verdict record naming the run → maintenance, no block", () => {
    write(root, staged, header({ id: H, hash: frontmatterField(emit().packet, "packet-hash")!, suite: "unit" }));
    writeConfirmRun(root, out, H);
    writeLedger(out, [ledgerTarget(H, "unit")]);
    const e = emit();
    assert.match(e.packet, /^lane: maintenance$/m);
    assert.doesNotMatch(e.packet, /confirm-feedback|Confirmed test defect/);
    control = e.packet;
  });

  test("with the record: the block is in §5.8, packet-hash identical, the guard's reading agrees, no canary", () => {
    writeLedger(out, [ledgerTarget(H, "unit", verdictAt(RUN))]);
    const e = emit();
    const at = e.packet.indexOf(CONFIRM_FEEDBACK_OPEN);
    assert.ok(at > e.packet.indexOf("## 5.8") && at < e.packet.indexOf("## 5.9"), "inside §5.8");
    assert.ok(e.packet.includes(`**Confirmed test defect (decision 66, run ${RUN})** — ${ORACLE_SUMMARY}`));
    assert.ok(e.packet.includes(`Keep these assertions — they caught ISSUE-3: "shows an error when the name is taken"`));
    assert.doesNotMatch(e.packet, /INHERITED|ENV — never/);
    const h = frontmatterField(control, "packet-hash")!;
    assert.equal(frontmatterField(e.packet, "packet-hash"), h, "feedback never moves packet-hash");
    assert.ok(packetBodyHashes(e.packet, "unit").includes(h), "the runner guard reads the same hash");
    assert.equal(stripConfirmFeedback(bodyOf(e.packet)), bodyOf(control), "the block is the only difference");
    assertNoCanary(out, e.out);
  });

  test("no tally → no block: the output is what it is without the record", () => {
    fs.rmSync(path.join(root, "runs", RUN, "confirm", "tally.json"));
    const withRecord = emit().packet;
    assert.doesNotMatch(withRecord, /confirm-feedback/);
    writeLedger(out, [ledgerTarget(H, "unit")]);
    assert.equal(bodyOf(withRecord), bodyOf(emit().packet));
  });
});

describe("component-backlog CLI: confirmed test-defect feedback in §5.8 (decision 66)", () => {
  const P = "component:app:src/components/Panel.tsx#Panel";
  const C = "component:app:src/components/Card.tsx#Card";
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const id = "app.components.Panel";
  const staged = `src/__tests__/qalc/staged/${id}.staged.tsx`;
  const packetFile = path.join(out, "qa", "component-packets", `${id}.md`);
  const g: UiGraph = {
    version: "t", generatedAt: "t", diagnostics: [], stats: {},
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework: "react+vite" } as unknown as GraphNode,
      comp(P, "Panel", "src/components/Panel.tsx", { hooks: ["useState"] }),
      comp(C, "Card", "src/components/Card.tsx"),
      btn(P, "Open", [], 10),
      btn(P, "Save", ["open"], 11),
      btn(C, "Like", [], 5),
    ],
    edges: [],
  };
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(g));
  const emit = () => {
    const r = runCliAll(componentMain, ["--root", root, "--out", "ui-graph-out"]);
    assert.equal(r.code, 0);
    return { out: r.out, packet: fs.readFileSync(packetFile, "utf8") };
  };

  test("block in §5.8 from the oracle judge only; packet-hash identical; no canary; no tally → unchanged", () => {
    const h = frontmatterField(emit().packet, "packet-hash")!;
    write(root, staged, header({ key: "spec", id, hash: h }).replace(" *  graph-hash:", " *  packet-hash-version: 2\n *  graph-hash:"));
    writeConfirmRun(root, out, id);
    writeLedger(out, [ledgerTarget(id, "component")]);
    const control = emit().packet;
    assert.match(control, /^lane: maintenance$/m);
    assert.doesNotMatch(control, /confirm-feedback|Confirmed test defect/);

    writeLedger(out, [ledgerTarget(id, "component", verdictAt(RUN))]);
    const e = emit();
    const at = e.packet.indexOf(CONFIRM_FEEDBACK_OPEN);
    assert.ok(at > e.packet.indexOf("## 5.8") && at < e.packet.indexOf("## 5.10"), "inside §5.8");
    assert.ok(e.packet.includes(`**Confirmed test defect (decision 66, run ${RUN})** — ${ORACLE_SUMMARY}`));
    assert.ok(e.packet.includes(`Keep these assertions — they caught ISSUE-3: "shows an error when the name is taken"`));
    const hc = frontmatterField(control, "packet-hash")!;
    assert.equal(frontmatterField(e.packet, "packet-hash"), hc, "feedback never moves packet-hash");
    assert.ok(packetBodyHashes(e.packet, "component", 2).includes(hc), "the runner guard reads the same hash");
    assert.equal(stripConfirmFeedback(bodyOf(e.packet)), bodyOf(control), "the block is the only difference");
    assertNoCanary(out, e.out);

    fs.rmSync(path.join(root, "runs", RUN, "confirm", "tally.json"));
    const withRecord = emit().packet;
    assert.doesNotMatch(withRecord, /confirm-feedback/, "no tally → no block");
    writeLedger(out, [ledgerTarget(id, "component")]);
    assert.equal(bodyOf(withRecord), bodyOf(emit().packet), "…and the output is what it is without the record");
  });
});

// ===========================================================================
// Decision 68 — a held test whose packet changed is re-evaluated against the bug index
// ===========================================================================

const knownIssues = (out: string, issues: unknown[]): void =>
  write(out, "qa/known-issues.json", JSON.stringify({ issues }));
const issueOf = (target: string, oracle_rows: unknown, id = "ISSUE-3") => ({
  id, target, title: "t", error_signature: "s", status: "open", runs: ["r1"], oracle_rows,
});
const decisionFile = (out: string, id: string, target: string, decision: string, by = "human"): void =>
  write(out, `qa/held-reevaluate/${id}.decision.json`, JSON.stringify({ gate: "held-reevaluate", target, decision, by, at: "t", notes: "" }));

describe("reevaluateHeld (decision 68)", () => {
  const root = tmp();
  const qaOut = path.join(root, "ui-graph-out");
  const rowA = { id: "Toasts: Saved", text: "- `Saved`" };
  const packet = "## 5.4 Oracle inventory\n\n**Toasts**\n- `Saved`\n- `Deleted`\n\n## 5.5 Data\n";
  write(root, "t/x.staged.ts", header({ id: "x", hash: "old-hash" }));
  const base = { root, qaOut, target: "x", issue: "ISSUE-3", stagedFile: "t/x.staged.ts", packetText: packet, newHashes: () => ["new-hash"] };

  test("no trigger: the hash still matches, no staged file, no provenance, or a path outside the root", () => {
    knownIssues(qaOut, [issueOf("x", [rowA])]);
    assert.equal(reevaluateHeld({ ...base, newHashes: () => ["old-hash"] }), null);
    assert.equal(reevaluateHeld({ ...base, stagedFile: null }), null);
    assert.equal(reevaluateHeld({ ...base, stagedFile: "t/missing.ts" }), null);
    write(root, "t/plain.ts", "export {};\n");
    assert.equal(reevaluateHeld({ ...base, stagedFile: "t/plain.ts" }), null);
    assert.equal(reevaluateHeld({ ...base, stagedFile: "../outside.ts" }), null);
  });

  test("keep / proposed-obsolete / unclear from the recorded rows", () => {
    knownIssues(qaOut, [issueOf("x", [rowA])]);
    assert.deepEqual(reevaluateHeld(base), { verdict: "keep", rows: [{ id: rowA.id, was: rowA.text, now: rowA.text }] });
    knownIssues(qaOut, [issueOf("x", [{ id: rowA.id, text: "- `Saved!`" }, { id: "Toasts: Gone", text: "- `Gone`" }])]);
    const ob = reevaluateHeld(base)!;
    assert.equal(ob.verdict, "proposed-obsolete");
    assert.deepEqual(ob.rows.map((r) => r.now), [rowA.text, null], "changed keeps its new text; gone is null");
    knownIssues(qaOut, [issueOf("x", [rowA, { id: "Toasts: Gone", text: "- `Gone`" }])]);
    assert.equal(reevaluateHeld(base)!.verdict, "unclear");
    knownIssues(qaOut, [issueOf("x", null)]);
    assert.equal(reevaluateHeld(base)!.verdict, "unclear");
    fs.rmSync(path.join(qaOut, "qa", "known-issues.json"));
    assert.equal(reevaluateHeld(base)!.verdict, "unclear", "no index → unclear");
  });

  test("a human keep overrides; scrap, a policy decision and another target's do not", () => {
    knownIssues(qaOut, [issueOf("x", [{ id: rowA.id, text: "- `Saved!`" }])]);
    decisionFile(qaOut, "ISSUE-3", "x", "keep");
    assert.equal(reevaluateHeld(base)!.verdict, "keep");
    decisionFile(qaOut, "ISSUE-3", "x", "scrap");
    assert.equal(reevaluateHeld(base)!.verdict, "proposed-obsolete", "scrap is acted on by ui:confirm scrap only");
    decisionFile(qaOut, "ISSUE-3", "x", "keep", "policy");
    assert.equal(reevaluateHeld(base)!.verdict, "proposed-obsolete");
    decisionFile(qaOut, "ISSUE-3", "other", "keep");
    assert.equal(reevaluateHeld(base)!.verdict, "proposed-obsolete");
  });

  test("a header with no packet-hash-version is compared under version null (read as 1)", () => {
    write(root, "t/c.staged.ts", header({ id: "c", hash: "plain" }));
    const seen: (number | null)[] = [];
    reevaluateHeld({ ...base, stagedFile: "t/c.staged.ts", newHashes: (v) => (seen.push(v), ["plain"]) });
    assert.deepEqual(seen, [null]);
  });

  test("heldKeepFeedback is a delimited block naming the issue and the row ids", () => {
    const L = heldKeepFeedback("ISSUE-3", { verdict: "keep", rows: [{ id: rowA.id, was: rowA.text, now: rowA.text }] });
    assert.equal(L[0], CONFIRM_FEEDBACK_OPEN);
    assert.equal(L.at(-2), CONFIRM_FEEDBACK_CLOSE);
    assert.match(L[1]!, /ISSUE-3/);
    assert.ok(L[1]!.includes(rowA.id));
    assert.equal(stripConfirmFeedback(L.join("\n")).trim(), "");
  });
});

describe("module-backlog CLI: held test re-evaluation (decision 68)", () => {
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const H = "app.validation.schemas";
  const staged = `src/__tests__/qalc/unit/staged/${H}.staged.ts`;
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(unitGraph2()));
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }));
  write(root, "src/validation/schemas.ts", "export const accountSchema = {};\n");
  write(root, "src/validation/other.ts", "export const otherSchema = {};\n");
  type T = { id: string; lane: string; blockedBy: string[] };
  const emit = () => {
    const r = runCliLogged(moduleMain, ["--root", root, "--out", "ui-graph-out"]);
    assert.equal(r.code, 0);
    const json = JSON.parse(fs.readFileSync(path.join(out, "qa", "module-backlog.json"), "utf8"));
    return { json, out: r.out, packet: fs.readFileSync(path.join(out, "qa", "module-packets", `${H}.md`), "utf8"), t: json.targets.find((x: T) => x.id === H) as T };
  };
  let rows: { id: string; text: string }[] = [];

  test("setup: the held test was designed against another packet", () => {
    rows = oracleRowsOf(emit().packet);
    assert.ok(rows.length >= 2, "the module packet states §5.4 rows");
    write(root, staged, header({ id: H, hash: "0".repeat(64), suite: "unit" }));
    writeLedger(out, [ledgerTarget(H, "unit", { lastVerdict: "product-bug", held: { issue: "ISSUE-3", since: "r1" } })]);
  });

  test("unclear and proposed-obsolete: stays held and blocked; the entry carries the re-evaluation", () => {
    knownIssues(out, [issueOf(H, null)]);
    let e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "unclear");
    assert.deepEqual(e.t.blockedBy, ["held-on-bug: ISSUE-3"]);
    assert.ok(e.out.some((l) => l.includes("re-evaluation: unclear")));
    knownIssues(out, [issueOf(H, rows.slice(0, 2).map((r) => ({ id: r.id, text: `${r.text} OLD` })))]);
    e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "proposed-obsolete");
    assert.deepEqual(e.json.held[0].reevaluation.rows.map((r: { id: string }) => r.id), rows.slice(0, 2).map((r) => r.id));
    assert.deepEqual(e.t.blockedBy, ["held-on-bug: ISSUE-3"]);
    assert.doesNotMatch(e.packet, /Held test kept/);
  });

  test("keep: leaves the blocked band, maintenance lane with the keep line, hold untouched", () => {
    knownIssues(out, [issueOf(H, rows.slice(0, 2))]);
    const e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "keep");
    assert.deepEqual(e.t.blockedBy, []);
    assert.equal(e.t.lane, "maintenance");
    assert.match(e.packet, /Held test kept \(decision 68\)/);
    assert.ok(e.packet.includes(rows[0]!.id));
    assert.match(e.packet, /^blocked-by: \[\]$/m);
    assert.ok(JSON.parse(fs.readFileSync(path.join(out, "qa", "run-ledger.json"), "utf8")).targets[H].held, "the ledger hold stays");
    assert.equal(e.json.targets[0].id, H, "maintenance ranks first, not in the blocked band");
  });

  test("a human `keep` decision file overrides a proposed-obsolete", () => {
    knownIssues(out, [issueOf(H, rows.slice(0, 2).map((r) => ({ id: r.id, text: `${r.text} OLD` })))]);
    decisionFile(out, "ISSUE-3", H, "keep");
    const e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "keep");
    assert.equal(e.t.lane, "maintenance");
    assert.deepEqual(e.t.blockedBy, []);
  });
});

describe("component-backlog CLI: held test re-evaluation (decision 68)", () => {
  const P = "component:app:src/components/Panel.tsx#Panel";
  const id = "app.components.Panel";
  const root = tmp();
  const out = path.join(root, "ui-graph-out");
  const staged = `src/__tests__/qalc/staged/${id}.staged.tsx`;
  const graph: UiGraph = {
    version: "t", generatedAt: "t", diagnostics: [], stats: {},
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework: "react+vite" } as unknown as GraphNode,
      comp(P, "Panel", "src/components/Panel.tsx", { hooks: ["useState", "useEffect"] }),
      btn(P, "Open", [], 10),
      btn(P, "Save", ["open"], 11),
    ],
    edges: [],
  };
  write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graph));
  type T = { id: string; lane: string; blockedBy: string[] };
  const emit = () => {
    const r = runCliLogged(componentMain, ["--root", root, "--out", "ui-graph-out"]);
    assert.equal(r.code, 0);
    const json = JSON.parse(fs.readFileSync(path.join(out, "qa", "component-backlog.json"), "utf8"));
    return { json, out: r.out, packet: fs.readFileSync(path.join(out, "qa", "component-packets", `${id}.md`), "utf8"), t: json.targets.find((x: T) => x.id === id) as T };
  };

  test("unclear / proposed-obsolete stay held; keep moves to maintenance with the keep line; a human keep overrides", () => {
    const rows = oracleRowsOf(emit().packet);
    assert.ok(rows.length >= 2, "the component packet states §5.4 rows");
    write(root, staged, header({ key: "spec", id, hash: "0".repeat(64) }));
    writeLedger(out, [ledgerTarget(id, "component", { lastVerdict: "product-bug", held: { issue: "ISSUE-3", since: "r1" } })]);

    knownIssues(out, [issueOf(id, [rows[0], { id: "gone", text: "| gone |" }])]);
    let e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "unclear");
    assert.deepEqual(e.t.blockedBy, ["held-on-bug: ISSUE-3"]);

    knownIssues(out, [issueOf(id, rows.slice(0, 2).map((r) => ({ id: r.id, text: `${r.text} OLD` })))]);
    e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "proposed-obsolete");
    assert.deepEqual(e.t.blockedBy, ["held-on-bug: ISSUE-3"]);
    assert.ok(e.out.some((l) => l.includes("re-evaluation: proposed-obsolete")));

    decisionFile(out, "ISSUE-3", id, "keep");
    e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "keep");
    fs.rmSync(path.join(out, "qa", "held-reevaluate"), { recursive: true });

    knownIssues(out, [issueOf(id, rows.slice(0, 2))]);
    e = emit();
    assert.equal(e.json.held[0].reevaluation.verdict, "keep");
    assert.deepEqual(e.t.blockedBy, []);
    assert.equal(e.t.lane, "maintenance");
    assert.match(e.packet, /Held test kept \(decision 68\)/);
    assert.ok(JSON.parse(fs.readFileSync(path.join(out, "qa", "run-ledger.json"), "utf8")).targets[id].held, "the hold stays");
  });
});
