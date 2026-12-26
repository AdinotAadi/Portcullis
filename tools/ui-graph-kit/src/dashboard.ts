/**
 * `ui:dashboard` — the QA dashboard: one row per component, every lane side by side.
 *
 * Each lane already has its own page (`coverage-report.html`, `ui-graph.html`,
 * `unit-graph.html`, `component-graph.html`). None of them answers the question
 * a developer actually brings: **what has QA said about my component?** The
 * answer was spread across five JSON files and every run directory. This page
 * joins them on the graph and is meant to be read as the source of truth.
 *
 * WHAT IT REFUSES TO DO
 * ---------------------
 * - **Blend lanes.** Decision 50: each suite's evidence words are its own. The
 *   automation cell says runtime-proven / static-only, the component cell says
 *   human / qalc, the unit cell says rungs. There is no combined score; the only
 *   cross-lane statements are factual flags ("no measured lane covers this").
 * - **Hide absence.** A lane whose input is missing is "not measured", never 0%.
 *   A stale input is labelled stale. A module with no derivable oracle is
 *   "excluded — no oracle", with the reason. Nothing is rounded into silence.
 * - **Borrow coverage.** A component's dependencies being tested says nothing
 *   about the component, so they are listed next to its own unit status, never
 *   folded into it.
 *
 * Joins use the id AFTER `<kind>:<app>:` (see `idKey`), because the coverage
 * emitters take the app slug from the CLI while the graph takes it from
 * package.json, and the two disagree on the same app.
 *
 * Library use — importing this module has NO side effects:
 *
 *   const inputs = readDashboardInputs(root, outDir);
 *   writeDashboard(outDir, buildDashboard(graph, inputs));
 *   refreshDashboard(root, outDir);   // never throws — for the coverage CLIs
 *
 * CLI use:
 *
 *   npx tsx scripts/ui-graph/dashboard.ts [--root .] [--out ui-graph-out]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { componentIdSlug, oracleFor, targetable } from "./component-backlog.js";
import type { ComponentCoverage } from "./component-coverage.js";
import type { CoverageReport } from "./coverage.js";
import { readBacklog } from "./coverage-report.js";
import { folderGroups, idKey } from "./lane-viewer.js";
import { graphContentHash } from "./provenance.js";
import { isBlocked, isCritical, isPrimary } from "./tiers.js";
import type {
  ComponentNode,
  ElementNode,
  GraphNode,
  ModuleNode,
  RouteNode,
  UiGraph,
} from "./types.js";
import type { UnitCoverage, UnitRung } from "./unit-coverage.js";

// ==========================================================================
// Inputs
// ==========================================================================

export type Freshness = "fresh" | "stale" | "unknown" | "missing";

export interface InputStatus {
  key: "automation" | "component" | "unit" | "runs";
  label: string;
  file: string;
  command: string;
  state: Freshness;
  generated: string | null;
  note: string;
}

/** One target of one run, normalised from the (loosely shaped) run-state file. */
export interface RunTarget {
  id: string;
  status: string;
  verified: string | null;
  /** `4/5 passed`, `failed`, … — the raw `result` field made printable. */
  result: string | null;
  verdict: string | null;
  note: string | null;
}

export interface RunView {
  runId: string;
  suite: "unit" | "component" | "automation";
  started: string | null;
  status: string;
  targets: RunTarget[];
}

export interface DashboardInputs {
  /** `graphContentHash` of the ui-graph.json the model is built from. */
  graphHash: string;
  automation: CoverageReport | null;
  component: ComponentCoverage | null;
  unit: (UnitCoverage & { graphHash?: string }) | null;
  /** unit target id → module file, from qa/module-backlog.json. */
  unitTargets: Record<string, string>;
  /** automation target id → component ids / element ids, from qa/qa-backlog.json. */
  automationTargets: Record<string, { componentIds: string[]; elementIds: string[] }>;
  /** Oldest first. */
  runs: RunView[];
  inputs: InputStatus[];
}

// ==========================================================================
// Model
// ==========================================================================

export interface Verdict {
  suite: RunView["suite"];
  runId: string;
  started: string | null;
  runStatus: string;
  target: RunTarget;
}

export interface AutomationCell {
  measured: boolean;
  total: number;
  runtime: number;
  staticOnly: number;
  /** No reliable locator — reported, not counted as uncovered. */
  blocked: number;
  primary: { total: number; covered: number };
  critical: { total: number; covered: number };
  /** Uncovered addressable elements, critical first (capped). */
  uncovered: { label: string; locator: string; critical: boolean }[];
}

export interface ComponentCell {
  measured: boolean;
  by: "human" | "qalc" | "both" | "none" | null;
  importable: boolean;
  inLane: boolean;
  /** Why it is not in the lane, when it is not. */
  laneNote: string | null;
  files: string[];
  oracleRows: number;
  oracleGaps: number;
}

export interface UnitOwnCell {
  /** `no-module` = the scanner recorded no module node for this file. */
  state: "no-module" | "not-measured" | "measured";
  moduleId: string | null;
  oracle: "derivable" | "none" | null;
  oracleReason: string | null;
  rung: UnitRung | null;
  exportCoverage: number | null;
  testedBy: { file: string; origin: string }[];
}

export interface UnitDep {
  id: string;
  label: string;
  file: string;
  kind: string;
  oracle: "derivable" | "none";
  risk: "high" | "medium" | "low";
  rung: UnitRung | null;
}

export interface ComponentRow {
  id: string;
  name: string;
  file: string;
  folder: string;
  kind: string;
  specifier: string | null;
  routes: string[];
  automation: AutomationCell;
  component: ComponentCell;
  unitOwn: UnitOwnCell;
  unitDeps: UnitDep[];
  /** Latest verdict per suite that named this component or its own module. */
  verdicts: Verdict[];
  flags: string[];
}

export interface ModuleRow {
  id: string;
  label: string;
  file: string;
  folder: string;
  kind: string;
  oracle: "derivable" | "none";
  oracleReason: string;
  risk: { score: number; tier: string };
  rung: UnitRung | null;
  exportCoverage: number | null;
  asserted: string[];
  unasserted: string[];
  testedBy: { file: string; origin: string }[];
  importers: number;
  verdicts: Verdict[];
}

export interface FolderRow {
  folder: string;
  components: number;
  automation: { total: number; runtime: number; staticOnly: number } | null;
  component: { inLane: number; covered: number } | null;
  unit: { derivable: number; assertedOrBetter: number; modules: number } | null;
}

export interface DashboardModel {
  tool: "ui:dashboard";
  app: string;
  generated: string;
  graphGenerated: string;
  graphHash: string;
  inputs: InputStatus[];
  scorecard: {
    automation: null | {
      primary: { covered: number; total: number; pct: number };
      critical: { covered: number; total: number; pct: number };
      runtime: number;
      staticOnly: number;
      blocked: number;
    };
    component: null | {
      components: number;
      inLane: number;
      covered: number;
      coveredInLane: number;
      human: number;
      qalc: number;
    };
    unit: null | {
      denominator: number;
      assertedOrBetter: number;
      executedGreen: number;
      pctAsserted: number;
      pctGreen: number;
      modules: number;
      evidence: boolean;
    };
  };
  /** Components per lane combination, lanes that were measured only. Key: `A C U` flags e.g. `A-U`. */
  overlap: { key: string; count: number }[];
  components: ComponentRow[];
  folders: FolderRow[];
  /** Unit targets that are not a component file. */
  modules: ModuleRow[];
  limits: string[];
}

// ==========================================================================
// Helpers
// ==========================================================================

const RUNG_ORDER: UnitRung[] = ["none", "imported", "partial", "asserted", "executed-green"];
const atLeastAsserted = (r: UnitRung | null | undefined) =>
  r === "asserted" || r === "executed-green";
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

/** The component's slug without the app prefix — run target ids end with it. */
const slugTail = (c: ComponentNode) => componentIdSlug("", c);

// ==========================================================================
// The build — pure: graph + inputs in, model out
// ==========================================================================

export function buildDashboard(graph: UiGraph, inp: DashboardInputs): DashboardModel {
  const nodes = graph.nodes as GraphNode[];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const components = nodes.filter((n): n is ComponentNode => n.type === "component");
  const elements = nodes.filter((n): n is ElementNode => n.type === "element");
  const modules = nodes.filter((n): n is ModuleNode => n.type === "module");
  const routes = nodes.filter((n): n is RouteNode => n.type === "route");

  const fileOf = (n: { id: string; file?: string }) => n.file ?? idKey(n.id).split("#")[0];
  const { of, groups } = folderGroups([...components.map(fileOf), ...modules.map((m) => m.file)]);
  const folderOf = (f: string) => groups[of(f)] ?? "(root)";

  // ---- lane lookups, all keyed by stable key / file ---------------------
  const autoBy = inp.automation?.byElement ?? null;
  const compByKey = new Map((inp.component?.rows ?? []).map((r) => [idKey(r.id), r]));
  const unitByFile = new Map((inp.unit?.modules ?? []).map((m) => [m.file, m]));
  const moduleByFile = new Map<string, ModuleNode>();
  for (const m of modules) moduleByFile.set(m.file, m);
  const componentFiles = new Set(components.map(fileOf));

  const elsBy = new Map<string, ElementNode[]>();
  for (const e of elements) (elsBy.get(e.component) ?? elsBy.set(e.component, []).get(e.component)!).push(e);

  const routedAt = new Map<string, string[]>();
  for (const e of graph.edges)
    if (e.type === "ROUTE_RENDERS") {
      const r = byId.get(e.from) as RouteNode | undefined;
      (routedAt.get(e.to) ?? routedAt.set(e.to, []).get(e.to)!).push(r?.urlPath ?? e.from);
    }
  void routes;

  // IMPORTS originate from the component (React) or from the module node of
  // its file (Angular, where every component file is also a module).
  const importsFrom = new Map<string, Set<string>>();
  const importers = new Map<string, number>();
  for (const e of graph.edges) {
    if (e.type !== "IMPORTS") continue;
    const to = byId.get(e.to);
    if (to?.type !== "module") continue;
    (importsFrom.get(e.from) ?? importsFrom.set(e.from, new Set()).get(e.from)!).add(e.to);
    importers.set(e.to, (importers.get(e.to) ?? 0) + 1);
  }

  // ---- verdicts: latest run that named the target wins ------------------
  const compVerdict = new Map<string, Verdict>(); // slug tail → verdict
  const unitVerdict = new Map<string, Verdict>(); // module file → verdict
  const autoVerdict = new Map<string, Verdict[]>(); // component stable key → verdicts
  const elKeyToComp = new Map(elements.map((e) => [e.id, idKey(e.component)]));
  for (const run of inp.runs) {
    for (const t of run.targets) {
      const v: Verdict = { suite: run.suite, runId: run.runId, started: run.started, runStatus: run.status, target: t };
      if (run.suite === "unit") {
        const f = inp.unitTargets[t.id];
        if (f) unitVerdict.set(f, v);
      } else if (run.suite === "component") {
        compVerdict.set(t.id, v);
      } else {
        const at = inp.automationTargets[t.id];
        if (!at) continue;
        const keys = new Set([
          ...at.componentIds.map(idKey),
          ...at.elementIds.map((x) => elKeyToComp.get(x)).filter((x): x is string => !!x),
        ]);
        for (const k of keys) {
          const list = (autoVerdict.get(k) ?? []).filter((x) => x.target.id !== t.id);
          list.push(v);
          autoVerdict.set(k, list);
        }
      }
    }
  }
  const findCompVerdict = (c: ComponentNode): Verdict | undefined => {
    const tail = slugTail(c);
    for (const [id, v] of compVerdict) if (id === tail || id.endsWith(`.${tail}`)) return v;
    return undefined;
  };

  const unitRungOf = (file: string): UnitRung | null => unitByFile.get(file)?.rung ?? null;

  // ---- one row per component -------------------------------------------
  const rows: ComponentRow[] = components.map((c) => {
    const file = fileOf(c);
    const els = elsBy.get(c.id) ?? [];
    const key = idKey(c.id);

    // automation
    let runtime = 0, staticOnly = 0, blocked = 0;
    const primary = { total: 0, covered: 0 };
    const critical = { total: 0, covered: 0 };
    const uncovered: AutomationCell["uncovered"] = [];
    for (const e of els) {
      const hit = autoBy?.[e.id];
      if (hit) hit.origins.includes("runtime") ? runtime++ : staticOnly++;
      else if (isBlocked(e)) blocked++;
      else
        uncovered.push({
          label: e.label,
          locator: e.locators[0]?.expression ?? "",
          critical: isCritical(e),
        });
      if (isPrimary(e)) {
        primary.total++;
        if (hit) primary.covered++;
      }
      if (isCritical(e)) {
        critical.total++;
        if (hit) critical.covered++;
      }
    }
    uncovered.sort((a, b) => Number(b.critical) - Number(a.critical) || a.label.localeCompare(b.label));
    const automation: AutomationCell = {
      measured: !!autoBy,
      total: els.length,
      runtime,
      staticOnly,
      blocked,
      primary,
      critical,
      uncovered: uncovered.slice(0, 40),
    };

    // component lane
    const covRow = compByKey.get(key);
    const importable = targetable(c);
    const kinds = ["form", "overlay", "fragment", "page"];
    const inLane = importable && kinds.includes(c.kind);
    const { rows: oRows, gaps } = oracleFor(c, els);
    const component: ComponentCell = {
      measured: !!inp.component,
      by: covRow?.by ?? null,
      importable,
      inLane,
      laneNote: inLane
        ? null
        : !importable
          ? c.exportKind === "none"
            ? "not exported — a test cannot import it"
            : "outside every alias root — no import specifier"
          : `kind \`${c.kind}\` is outside the backlog's default kinds (${kinds.join("/")})`,
      files: covRow?.coveredBy ?? [],
      oracleRows: oRows.length,
      oracleGaps: gaps.length,
    };

    // unit — own file
    const own = moduleByFile.get(file) ?? null;
    const ownCov = unitByFile.get(file);
    const unitOwn: UnitOwnCell = {
      state: !own ? "no-module" : !inp.unit || !ownCov ? "not-measured" : "measured",
      moduleId: own?.id ?? null,
      oracle: own?.oracle ?? null,
      oracleReason: own?.oracleReason ?? null,
      rung: ownCov?.rung ?? null,
      exportCoverage: ownCov ? ownCov.exportCoverage : null,
      testedBy: (ownCov?.coveredBy ?? []).map((f) => ({ file: f.file, origin: f.origin })),
    };

    // unit — dependencies (never folded into own)
    const depIds = new Set<string>([
      ...(importsFrom.get(c.id) ?? []),
      ...(own ? importsFrom.get(own.id) ?? [] : []),
    ]);
    if (own) depIds.delete(own.id);
    const unitDeps: UnitDep[] = [...depIds]
      .map((id) => byId.get(id) as ModuleNode)
      .filter((m) => !!m && !componentFiles.has(m.file))
      .map((m) => ({
        id: m.id,
        label: m.label,
        file: m.file,
        kind: m.kind,
        oracle: m.oracle,
        risk: m.risk?.tier ?? "low",
        rung: inp.unit ? unitRungOf(m.file) : null,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    // verdicts — latest per suite
    const verdicts: Verdict[] = [];
    const cv = findCompVerdict(c);
    if (cv) verdicts.push(cv);
    const uv = unitVerdict.get(file);
    if (uv) verdicts.push(uv);
    for (const v of autoVerdict.get(key) ?? []) verdicts.push(v);

    // flags — facts only, never a score
    const flags: string[] = [];
    const aCovered = runtime + staticOnly > 0;
    const cCovered = !!covRow && covRow.by !== "none";
    const uCovered = atLeastAsserted(unitOwn.rung);
    const anyMeasured = automation.measured || component.measured || unitOwn.state === "measured";
    if (anyMeasured && !aCovered && !cCovered && !uCovered) flags.push("no-lane");
    if (aCovered && !cCovered && !uCovered) flags.push("automation-only");
    if (automation.measured && critical.total > critical.covered) flags.push("critical-uncovered");
    if (inLane && oRows.length === 0) flags.push("no-oracle");
    if (verdicts.some((v) => /product-bug/i.test(`${v.target.verdict ?? ""} ${v.target.note ?? ""}`)))
      flags.push("product-bug");
    if (
      verdicts.some(
        (v) => v.target.status === "failed" || v.target.verified === "not-proven" || v.target.status === "parked",
      )
    )
      flags.push("qa-failing");

    return {
      id: c.id,
      name: c.name,
      file,
      folder: folderOf(file),
      kind: c.kind,
      specifier: c.moduleSpecifier,
      routes: routedAt.get(c.id) ?? [],
      automation,
      component,
      unitOwn,
      unitDeps,
      verdicts,
      flags,
    };
  });

  // ---- unit targets outside components ----------------------------------
  const moduleRows: ModuleRow[] = modules
    .filter((m) => !componentFiles.has(m.file))
    .map((m) => {
      const cov = unitByFile.get(m.file);
      const v = unitVerdict.get(m.file);
      return {
        id: m.id,
        label: m.label,
        file: m.file,
        folder: folderOf(m.file),
        kind: m.kind,
        oracle: m.oracle,
        oracleReason: m.oracleReason,
        risk: { score: m.risk?.score ?? 0, tier: m.risk?.tier ?? "low" },
        rung: cov?.rung ?? null,
        exportCoverage: cov ? cov.exportCoverage : null,
        asserted: cov?.assertedExports ?? [],
        unasserted: cov?.unassertedExports ?? [],
        testedBy: (cov?.coveredBy ?? []).map((f) => ({ file: f.file, origin: f.origin })),
        importers: importers.get(m.id) ?? 0,
        verdicts: v ? [v] : [],
      };
    })
    .sort((a, b) => b.risk.score - a.risk.score || a.file.localeCompare(b.file));

  // ---- folder rollup, lanes aggregated separately ------------------------
  const folderMap = new Map<string, FolderRow>();
  const folderRow = (f: string) =>
    folderMap.get(f) ??
    folderMap
      .set(f, {
        folder: f,
        components: 0,
        automation: inp.automation ? { total: 0, runtime: 0, staticOnly: 0 } : null,
        component: inp.component ? { inLane: 0, covered: 0 } : null,
        unit: inp.unit ? { derivable: 0, assertedOrBetter: 0, modules: 0 } : null,
      })
      .get(f)!;
  for (const r of rows) {
    const f = folderRow(r.folder);
    f.components++;
    if (f.automation) {
      f.automation.total += r.automation.total;
      f.automation.runtime += r.automation.runtime;
      f.automation.staticOnly += r.automation.staticOnly;
    }
    if (f.component && r.component.inLane) {
      f.component.inLane++;
      if (r.component.by && r.component.by !== "none") f.component.covered++;
    }
  }
  for (const m of modules) {
    const f = folderRow(folderOf(m.file));
    if (!f.unit) continue;
    f.unit.modules++;
    if (m.oracle === "derivable") {
      f.unit.derivable++;
      if (atLeastAsserted(unitRungOf(m.file))) f.unit.assertedOrBetter++;
    }
  }

  // ---- overlap: which measured lanes cover each component ----------------
  const overlapCount = new Map<string, number>();
  for (const r of rows) {
    const k = [
      r.automation.measured ? (r.automation.runtime + r.automation.staticOnly > 0 ? "A" : "-") : "?",
      r.component.measured ? (r.component.by && r.component.by !== "none" ? "C" : "-") : "?",
      r.unitOwn.state === "measured" ? (atLeastAsserted(r.unitOwn.rung) ? "U" : "-") : "?",
    ].join("");
    overlapCount.set(k, (overlapCount.get(k) ?? 0) + 1);
  }

  // ---- scorecard, each lane in its own words -----------------------------
  const a = inp.automation;
  const cc = inp.component;
  const u = inp.unit;
  const scorecard: DashboardModel["scorecard"] = {
    automation: a
      ? {
          primary: { ...a.elements.primary },
          critical: { ...a.elements.critical },
          runtime: a.evidence.runtime,
          staticOnly: a.evidence.staticOnly,
          blocked: a.blocked,
        }
      : null,
    component: cc
      ? {
          components: cc.totals.components,
          inLane: rows.filter((r) => r.component.inLane).length,
          covered: cc.totals.covered,
          coveredInLane: rows.filter((r) => r.component.inLane && r.component.by && r.component.by !== "none").length,
          human: cc.rows.filter((r) => r.by === "human" || r.by === "both").length,
          qalc: cc.rows.filter((r) => r.by === "qalc" || r.by === "both").length,
        }
      : null,
    unit: u
      ? {
          denominator: u.totals.denominator,
          assertedOrBetter: u.totals.assertedOrBetter,
          executedGreen: u.totals.executedGreen,
          pctAsserted: u.pct.asserted,
          pctGreen: u.pct.executedGreen,
          modules: u.totals.modules,
          evidence: u.executionEvidence,
        }
      : null,
  };

  const limits: string[] = [
    "Lanes are never combined into one number (decision 50). Each column uses its own suite's evidence words.",
    "A component's dependencies being unit-tested says nothing about the component itself; they are listed, never counted toward it.",
  ];
  if (a)
    limits.push(
      "Automation: static-only means a spec's locator matches the element — it is not proof the element was exercised. Only runtime-proven is.",
    );
  if (cc) limits.push(...cc.limits.map((l) => `Component: ${l}`));
  if (u && !u.executionEvidence)
    limits.push("Unit: no recorded run supplied execution evidence, so every rung here is read from test source only.");
  if (u)
    limits.push("Unit: modules with no derivable oracle are excluded from the denominator (decision 54) — they are listed, not failed.");

  return {
    tool: "ui:dashboard",
    app: nodes.find((n) => n.type === "app")?.label ?? "app",
    generated: new Date().toISOString(),
    graphGenerated: graph.generatedAt,
    graphHash: inp.graphHash,
    inputs: inp.inputs,
    scorecard,
    overlap: [...overlapCount].map(([key, count]) => ({ key, count })).sort((x, y) => y.count - x.count),
    components: rows,
    folders: [...folderMap.values()].sort((x, y) => x.folder.localeCompare(y.folder)),
    modules: moduleRows,
    limits,
  };
}

// ==========================================================================
// Reading inputs — tolerant: a missing or unparseable file is "missing"
// ==========================================================================

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

const str = (v: unknown): string | null =>
  v == null ? null : typeof v === "string" ? v : JSON.stringify(v);

/** `result` is a string in some run states and `{passed, failed, total}` in others. */
function resultText(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o.passed === "number" && typeof o.total === "number") return `${o.passed}/${o.total} passed`;
  }
  return str(v);
}

export function readRuns(dirs: string[]): RunView[] {
  const seen = new Map<string, RunView>();
  for (const dir of dirs) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const s = readJson<Record<string, unknown>>(path.join(dir, name, "qa-run-state.json"));
      if (!s || !Array.isArray(s.targets)) continue;
      const runId = String(s["run-id"] ?? name);
      const suite = (["unit", "component", "automation"].includes(String(s.suite)) ? s.suite : "automation") as RunView["suite"];
      seen.set(runId, {
        runId,
        suite,
        started: str(s.started),
        status: String(s.status ?? "unknown"),
        targets: (s.targets as Record<string, unknown>[])
          .filter((t) => t && typeof t === "object" && t.id)
          .map((t) => ({
            id: String(t.id),
            status: String(t.status ?? "unknown"),
            verified: str(t.verified),
            result: resultText(t.result),
            verdict: str(t["triage-verdict"]),
            note: str(t["triage-note"] ?? t.note ?? t.blocked),
          })),
      });
    }
  }
  return [...seen.values()].sort(
    (x, y) => String(x.started ?? x.runId).localeCompare(String(y.started ?? y.runId)),
  );
}

export function readDashboardInputs(root: string, outDir: string, graphRaw: string | Buffer): DashboardInputs {
  const graphHash = graphContentHash(graphRaw);
  const qa = path.join(outDir, "qa");
  const rel = (f: string) => path.relative(root, f).replace(/\\/g, "/");

  const status = (
    key: InputStatus["key"],
    label: string,
    file: string,
    command: string,
    data: { graphHash?: string; generated?: string; generatedAt?: string } | null,
  ): InputStatus => ({
    key,
    label,
    file: rel(file),
    command,
    state: !data ? "missing" : !data.graphHash ? "unknown" : data.graphHash === graphHash ? "fresh" : "stale",
    generated: data?.generatedAt ?? data?.generated ?? null,
    note: !data
      ? `not produced yet — run \`${command}\``
      : !data.graphHash
        ? `carries no graph hash — re-run \`${command}\` to make freshness checkable`
        : data.graphHash === graphHash
          ? "computed against the current graph"
          : `computed against an older graph — re-run \`${command}\``,
  });

  const autoFile = path.join(outDir, "coverage.json");
  const compFile = path.join(qa, "component-coverage.json");
  const unitFile = path.join(qa, "unit-coverage.json");
  const automation = readJson<CoverageReport>(autoFile);
  const component = readJson<ComponentCoverage>(compFile);
  const unit = readJson<UnitCoverage & { graphHash?: string }>(unitFile);

  const unitTargets: Record<string, string> = {};
  const mb = readJson<{ targets?: { id?: string; file?: string; moduleId?: string }[] }>(
    path.join(qa, "module-backlog.json"),
  );
  for (const t of mb?.targets ?? []) if (t.id && t.file) unitTargets[t.id] = t.file;

  const automationTargets: DashboardInputs["automationTargets"] = {};
  const qbFile = path.join(qa, "qa-backlog.json");
  const qb = readBacklog(qbFile);
  const qbRaw = readJson<{ targets?: { id?: string; cluster?: { componentIds?: string[] } }[] }>(qbFile);
  const clusters = new Map((qbRaw?.targets ?? []).map((t) => [String(t.id), t.cluster?.componentIds ?? []]));
  for (const t of qb?.targets ?? [])
    automationTargets[t.id] = { componentIds: clusters.get(t.id) ?? [], elementIds: t.elementIds };

  const runDirs = [path.join(root, "runs"), path.join(outDir, "runs")];
  const runs = readRuns(runDirs);
  const lastRun = runs[runs.length - 1];

  return {
    graphHash,
    automation,
    component,
    unit,
    unitTargets,
    automationTargets,
    runs,
    inputs: [
      status("automation", "Automation coverage", autoFile, "npm run ui:coverage", automation),
      status("component", "Component coverage", compFile, "npm run ui:component-coverage", component),
      status("unit", "Unit coverage", unitFile, "npm run ui:unit-coverage", unit),
      {
        key: "runs",
        label: "QALC runs",
        file: "runs/",
        command: "/qalc",
        state: runs.length ? "fresh" : "missing",
        generated: lastRun?.started ?? null,
        note: runs.length
          ? `${runs.length} run(s) read; the latest run that named a target supplies its verdict`
          : "no qa-run-state.json found under runs/ — no QA verdicts to show",
      },
    ],
  };
}

// ==========================================================================
// Writing
// ==========================================================================

export function writeDashboard(outDir: string, model: DashboardModel): { html: string; json: string } {
  fs.mkdirSync(outDir, { recursive: true });
  const json = path.join(outDir, "qa-dashboard.json");
  fs.writeFileSync(json, JSON.stringify(model, null, 2), "utf8");
  // Escape `<` so that a label containing "</script>" cannot break out of the tag.
  const payload = JSON.stringify(model).replace(/</g, "\\u003c");
  const html = path.join(outDir, "qa-dashboard.html");
  fs.writeFileSync(
    html,
    TEMPLATE.replace(/__APP__/g, model.app.replace(/[<&]/g, "")).replace("__DATA__", () => payload),
    "utf8",
  );
  return { html, json };
}

/**
 * Rebuild the dashboard from whatever inputs exist. Called at the end of every
 * coverage command so the page never lags the lane that just ran. Never
 * throws: a dashboard failure must not fail a coverage run.
 */
export function refreshDashboard(root: string, outDir: string): string | null {
  try {
    const graphFile = path.join(outDir, "ui-graph.json");
    if (!fs.existsSync(graphFile)) return null;
    const raw = fs.readFileSync(graphFile);
    const graph = JSON.parse(raw.toString("utf8")) as UiGraph;
    const { html } = writeDashboard(outDir, buildDashboard(graph, readDashboardInputs(root, outDir, raw)));
    return html;
  } catch (e) {
    console.warn(`[dashboard] not refreshed: ${(e as Error).message}`);
    return null;
  }
}

// ==========================================================================
// Template — red & white, translucent status pills
// ==========================================================================

const TEMPLATE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>QA Dashboard — __APP__</title>
<style>
:root{
  --bg:#ffffff;--card:#fafafa;--line:#ececec;--line2:#e2e2e2;--zebra:#fcfcfc;
  --fg:#1f1f1f;--dim:#6b6b6b;--brand:#a3001e;--brand-soft:#fbeaec;
  --ok:#116329;--warn:#9a4f00;--bad:#c4262e;--muted:#5f6368;--human:#0550ae;--qalc:#7a3fd1;
}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--brand);text-decoration:none}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--brand);outline-offset:2px;border-radius:4px}
.bar{background:var(--brand);color:#fff;height:4px}
header{border-bottom:1px solid var(--line);background:#fff}
.wrap{max-width:1400px;margin:0 auto;padding:0 20px}
.head{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px 28px;padding:18px 0 14px}
.head h1{margin:0;font-size:22px;font-weight:650;letter-spacing:-.01em}
.head h1 span{color:var(--brand)}
.meta{color:var(--dim);font-size:12.5px}
.links{margin-left:auto;display:flex;gap:14px;flex-wrap:wrap;font-size:13px}
nav.jump{display:flex;gap:4px;padding:0 0 10px;flex-wrap:wrap}
nav.jump a{padding:4px 10px;border-radius:6px;color:var(--dim);font-size:13px}
nav.jump a:hover{background:var(--brand-soft);color:var(--brand);text-decoration:none}
section{margin:30px 0}
h2{font-size:18px;font-weight:620;margin:0 0 4px;display:inline-block;padding-bottom:4px;border-bottom:2px solid var(--brand)}
.sub{color:var(--dim);margin:6px 0 14px;font-size:13px;max-width:900px}
.inputs{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-top:14px}
.input{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:12.5px}
.input b{font-size:13px;font-weight:600;display:block;margin-bottom:4px}
.input .n{color:var(--dim);margin-top:4px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;box-shadow:0 1px 2px rgba(0,0,0,.03)}
.tile h3{margin:0 0 2px;font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);font-weight:600}
.tile .big{font-size:30px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.tile .big small{font-size:14px;color:var(--dim);font-weight:500;margin-left:6px}
.tile .what{color:var(--dim);font-size:12.5px;margin-bottom:10px}
.tile dl{display:grid;grid-template-columns:1fr auto;gap:4px 12px;margin:10px 0 0;font-size:13px}
.tile dt{color:var(--dim)}.tile dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.pill{--c:var(--muted);display:inline-flex;align-items:center;gap:5px;padding:1px 9px;border-radius:999px;font-size:12px;font-weight:550;line-height:20px;white-space:nowrap;
  background:color-mix(in srgb,var(--c) 11%,transparent);border:1px solid color-mix(in srgb,var(--c) 32%,transparent);color:var(--c)}
.pill.ok{--c:var(--ok)}.pill.warn{--c:var(--warn)}.pill.bad{--c:var(--bad)}.pill.muted{--c:var(--muted)}
.pill.human{--c:var(--human)}.pill.qalc{--c:var(--qalc)}
.pill i{font-style:normal;font-size:11px}
.pills{display:flex;flex-wrap:wrap;gap:4px}
.cov{display:flex;flex-direction:column;gap:3px;min-width:150px}
.track{height:7px;border-radius:99px;background:rgba(0,0,0,.07);overflow:hidden;display:flex}
.track .rt{background:var(--ok)}.track .so{background:color-mix(in srgb,var(--ok) 40%,transparent)}
.num{font-variant-numeric:tabular-nums}
.small{font-size:12px;color:var(--dim)}
.overlap{display:flex;flex-wrap:wrap;gap:8px}
.ov{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 12px;min-width:150px}
.ov .k{display:flex;gap:4px;margin-bottom:4px}
.ov .c{font-size:20px;font-weight:650;font-variant-numeric:tabular-nums}
.lane{display:inline-block;width:22px;text-align:center;border-radius:5px;font-size:11px;font-weight:700;padding:1px 0}
.lane.on{background:color-mix(in srgb,var(--ok) 14%,transparent);color:var(--ok);border:1px solid color-mix(in srgb,var(--ok) 32%,transparent)}
.lane.off{background:color-mix(in srgb,var(--bad) 9%,transparent);color:var(--bad);border:1px solid color-mix(in srgb,var(--bad) 26%,transparent)}
.lane.unk{background:rgba(0,0,0,.04);color:var(--muted);border:1px solid var(--line2)}
.filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 10px}
.filters input,.filters select{font:inherit;font-size:13px;padding:6px 10px;border:1px solid var(--line2);border-radius:8px;background:#fff;color:var(--fg)}
.filters input[type=search]{min-width:240px}
.filters label{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--dim)}
.count{margin-left:auto;color:var(--dim);font-size:12.5px}
.tablebox{border:1px solid var(--line);border-radius:12px;overflow:auto;max-height:78vh;background:#fff}
table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px}
thead th{position:sticky;top:0;background:#fff;z-index:1;text-align:left;font-weight:600;font-size:12px;color:var(--dim);text-transform:uppercase;letter-spacing:.04em;padding:10px 12px;border-bottom:1px solid var(--line2);white-space:nowrap;cursor:pointer;user-select:none}
thead th.sorted{color:var(--brand)}
thead th .arrow{color:var(--brand);margin-left:4px}
tbody td{padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
tbody tr.r:nth-of-type(4n+1) td{background:var(--zebra)}
tbody tr.r{cursor:pointer}
tbody tr.r:hover td{background:#f6f6f6}
tbody tr.r.nolane td{background:color-mix(in srgb,var(--bad) 4%,#fff)}
tbody tr.r.open td{background:var(--brand-soft)}
td.nm b{font-weight:600}
.path{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;color:var(--dim)}
.right{text-align:right}
tr.x td{background:#fff;padding:0 12px 16px}
.detail{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;padding-top:6px}
.box{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.box h4{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--dim)}
.box ul{margin:0;padding:0;list-style:none}
.box li{padding:4px 0;border-bottom:1px dashed var(--line);display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.box li:last-child{border-bottom:0}
code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;background:#fff;border:1px solid var(--line);border-radius:5px;padding:1px 5px;word-break:break-all}
.note{white-space:pre-wrap;color:var(--dim);font-size:12.5px}
button.copy{font:inherit;font-size:11px;border:1px solid var(--line2);background:#fff;border-radius:5px;padding:0 6px;cursor:pointer;color:var(--dim)}
button.copy:hover{border-color:var(--brand);color:var(--brand)}
.empty{padding:18px;color:var(--dim)}
footer{border-top:1px solid var(--line);margin-top:40px;padding:18px 0 40px;color:var(--dim);font-size:12.5px}
footer li{margin:4px 0}
@media (max-width:700px){.wrap{padding:0 16px}.links{margin-left:0}.filters input[type=search]{min-width:0;flex:1}}
</style></head><body>
<div class="bar"></div>
<header><div class="wrap">
  <div class="head">
    <div><h1><span>QA</span> Dashboard</h1><div class="meta" id="meta"></div></div>
    <div class="links" id="links"></div>
  </div>
  <nav class="jump"><a href="#s-inputs">Inputs</a><a href="#s-score">Scorecard</a><a href="#s-overlap">Lane overlap</a><a href="#s-comp">Components</a><a href="#s-folders">Folders</a><a href="#s-mods">Unit targets</a><a href="#s-limits">Limits</a></nav>
</div></header>
<main class="wrap">
  <section id="s-inputs"><h2>Inputs</h2><p class="sub">Every lane below is only as current as its input. Stale or missing inputs are labelled everywhere they are used — never shown as zero.</p><div class="inputs" id="inputs"></div></section>
  <section id="s-score"><h2>Scorecard</h2><p class="sub">One tile per lane, each in its own suite's words and over its own denominator. They are deliberately not added together.</p><div class="tiles" id="tiles"></div></section>
  <section id="s-overlap"><h2>Lane overlap</h2><p class="sub">How many components each combination of lanes covers. <span class="lane on">A</span> automation touched at least one element · <span class="lane on">C</span> rendered by a component test · <span class="lane on">U</span> own file asserted or better · <span class="lane unk">?</span> lane not measured. Counts of facts, not a score.</p><div class="overlap" id="overlap"></div></section>
  <section id="s-comp"><h2>Components</h2><p class="sub">One row per component. Click a row for the elements automation has not reached, the modules it depends on, its test files and what QA runs concluded.</p>
    <div class="filters">
      <input type="search" id="q" placeholder="Search component, file, route…" aria-label="Search components">
      <select id="fFolder" aria-label="Folder"></select>
      <select id="fKind" aria-label="Kind"></select>
      <select id="fFlag" aria-label="Flag"></select>
      <label><input type="checkbox" id="fLane"> in component lane only</label>
      <span class="count" id="count"></span>
    </div>
    <div class="tablebox"><table id="tbl"><thead></thead><tbody></tbody></table></div>
  </section>
  <section id="s-folders"><h2>Folders</h2><p class="sub">The same three lanes rolled up per folder — still side by side, still separate.</p><div class="tablebox" style="max-height:none"><table id="ftbl"><thead></thead><tbody></tbody></table></div></section>
  <section id="s-mods"><h2>Unit targets outside components</h2><p class="sub">Services, schemas, stores and utilities — the unit lane's main targets. These are not any component's file, so they would otherwise be invisible here.</p>
    <div class="filters"><input type="search" id="mq" placeholder="Search module…" aria-label="Search modules"><label><input type="checkbox" id="mDer" checked> derivable oracle only</label><span class="count" id="mcount"></span></div>
    <div class="tablebox"><table id="mtbl"><thead></thead><tbody></tbody></table></div></section>
</main>
<footer><div class="wrap" id="s-limits"><b>What this page does not claim</b><ul id="limits"></ul></div></footer>
<script>
const D = __DATA__;
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf=n=>Number(n).toLocaleString('en-US');
const pc=(n,d)=>d?(Math.round(n/d*1000)/10).toFixed(1)+'%':'—';
const frac=(n,d)=>'<span class="num">'+nf(n)+'/'+nf(d)+' · '+pc(n,d)+'</span>';
function fmtDate(iso){if(!iso)return '—';const d=new Date(iso);if(isNaN(d))return esc(iso);
  return '<span title="'+esc(iso)+'">'+d.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})+'</span>';}
function mid(p,n){p=String(p||'');n=n||46;if(p.length<=n)return esc(p);const parts=p.split('/');
  let tail=parts.pop(),head=parts.shift()||'';let out=head+'/…/'+tail;
  while(parts.length&&(head+'/…/'+parts[parts.length-1]+'/'+tail).length<=n)tail=parts.pop()+'/'+tail,out=head+'/…/'+tail;
  return esc(out.length>n?'…'+p.slice(-n+1):out);}
const ICON={ok:'✓',warn:'◐',bad:'✕',muted:'–',human:'●',qalc:'◆'};
const pill=(cls,text,title)=>'<span class="pill '+cls+'"'+(title?' title="'+esc(title)+'"':'')+'><i aria-hidden="true">'+ICON[cls]+'</i>'+esc(text)+'</span>';
function copyBtn(t){return '<button class="copy" data-copy="'+esc(t)+'" title="Copy">copy</button>';}
document.addEventListener('click',e=>{const b=e.target.closest('button.copy');if(!b)return;e.stopPropagation();
  try{navigator.clipboard.writeText(b.dataset.copy);b.textContent='copied';setTimeout(()=>b.textContent='copy',1200);}catch(_){}});
const IN={};for(const i of D.inputs)IN[i.key]=i;
const staleTag=k=>IN[k]&&IN[k].state==='stale'?' '+pill('warn','stale input',IN[k].note):'';

// ---- header
$('#meta').innerHTML='<b>'+esc(D.app)+'</b> · generated '+fmtDate(D.generated)+' · graph '+fmtDate(D.graphGenerated)
  +' · <span class="path" title="'+esc(D.graphHash)+'">'+esc(D.graphHash.slice(0,12))+'</span>';
$('#links').innerHTML=[['coverage-report.html','Automation report'],['ui-graph.html','Automation graph'],['component-graph.html','Component graph'],['unit-graph.html','Unit graph']]
  .map(([h,t])=>'<a href="'+h+'">'+t+' ↗</a>').join('');

// ---- inputs
const STATE={fresh:['ok','current'],stale:['warn','stale'],unknown:['muted','freshness unknown'],missing:['muted','not measured']};
$('#inputs').innerHTML=D.inputs.map(i=>{const s=STATE[i.state];return '<div class="input"><b>'+esc(i.label)+'</b>'
  +pill(s[0],s[1])+' <span class="path">'+esc(i.file)+'</span><div class="n">'+esc(i.note)+(i.generated?' · '+fmtDate(i.generated):'')+'</div></div>';}).join('');

// ---- scorecard
function missingTile(title,k){return '<div class="tile"><h3>'+title+'</h3><div class="what">'+pill('muted','not measured')+'</div><div class="small">Run <code>'+esc(IN[k].command)+'</code> to measure this lane.</div></div>';}
const S=D.scorecard;
$('#tiles').innerHTML=
  (S.automation?'<div class="tile"><h3>Automation · E2E</h3><div class="big">'+pc(S.automation.primary.covered,S.automation.primary.total)
    +'<small>'+nf(S.automation.primary.covered)+'/'+nf(S.automation.primary.total)+' primary elements</small></div>'
    +'<div class="what">Elements a Playwright spec reaches.'+staleTag('automation')+'</div>'
    +'<dl><dt>Critical elements</dt><dd>'+frac(S.automation.critical.covered,S.automation.critical.total)+'</dd>'
    +'<dt>Runtime-proven</dt><dd>'+pill('ok',nf(S.automation.runtime))+'</dd><dt>Static-only (unproven)</dt><dd>'+pill('warn',nf(S.automation.staticOnly))+'</dd>'
    +'<dt>Blocked — no locator</dt><dd>'+pill('muted',nf(S.automation.blocked))+'</dd></dl></div>':missingTile('Automation · E2E','automation'))
  +(S.component?'<div class="tile"><h3>Component · isolated render</h3><div class="big">'+pc(S.component.coveredInLane,S.component.inLane)
    +'<small>'+nf(S.component.coveredInLane)+'/'+nf(S.component.inLane)+' in-lane components</small></div>'
    +'<div class="what">Rendered by at least one component test file.'+staleTag('component')+'</div>'
    +'<dl><dt>All components rendered</dt><dd>'+frac(S.component.covered,S.component.components)+'</dd>'
    +'<dt>By a human test</dt><dd>'+pill('human',nf(S.component.human))+'</dd><dt>By a QALC test</dt><dd>'+pill('qalc',nf(S.component.qalc))+'</dd></dl></div>':missingTile('Component · isolated render','component'))
  +(S.unit?'<div class="tile"><h3>Unit · modules</h3><div class="big">'+S.unit.pctAsserted.toFixed(1)+'%<small>'+nf(S.unit.assertedOrBetter)+'/'+nf(S.unit.denominator)+' derivable modules asserted</small></div>'
    +'<div class="what">Exports named in an assertion; denominator excludes modules with no derivable oracle.'+staleTag('unit')+'</div>'
    +'<dl><dt>Executed-green</dt><dd>'+frac(S.unit.executedGreen,S.unit.denominator)+'</dd><dt>Modules scanned</dt><dd class="num">'+nf(S.unit.modules)+'</dd>'
    +'<dt>Evidence</dt><dd>'+(S.unit.evidence?pill('ok','recorded run'):pill('warn','static only'))+'</dd></dl></div>':missingTile('Unit · modules','unit'));

// ---- overlap
$('#overlap').innerHTML=D.overlap.map(o=>{const L=['A','C','U'];
  return '<div class="ov"><div class="k">'+o.key.split('').map((c,i)=>'<span class="lane '+(c==='?'?'unk':c==='-'?'off':'on')+'">'+(c==='?'?'?':L[i])+'</span>').join('')
    +'</div><div class="c">'+nf(o.count)+'</div><div class="small">'+(o.key.replace(/\?/g,'')===''?'no lane measured':o.key.replace(/[?]/g,'').replace(/-/g,'')===''?'no measured lane covers':'components')+'</div></div>';}).join('');

// ---- cells
function autoCell(a){
  if(!a.measured)return pill('muted','not measured');
  if(!a.total)return '<span class="small">no interactive elements</span>';
  const cov=a.runtime+a.staticOnly,w=x=>(x/a.total*100).toFixed(2)+'%';
  return '<div class="cov"><div class="track" title="'+a.runtime+' runtime-proven · '+a.staticOnly+' static-only · '+a.blocked+' blocked · '+(a.total-cov-a.blocked)+' uncovered"><span class="rt" style="width:'+w(a.runtime)+'"></span><span class="so" style="width:'+w(a.staticOnly)+'"></span></div>'
    +'<div>'+frac(cov,a.total)+'</div><div class="pills">'
    +(a.runtime?pill('ok',a.runtime+' runtime'):'')+(a.staticOnly?pill('warn',a.staticOnly+' static'):'')
    +(a.critical.total>a.critical.covered?pill('bad',(a.critical.total-a.critical.covered)+' critical open'):'')
    +(a.blocked?pill('muted',a.blocked+' blocked'):'')+'</div></div>';
}
function compCell(c){
  if(!c.inLane)return pill('muted','not in lane',c.laneNote)+'<div class="small">'+esc(c.laneNote)+'</div>';
  let h=!c.measured?pill('muted','not measured'):c.by==='both'?pill('human','human')+' '+pill('qalc','qalc'):c.by==='human'?pill('human','human test'):c.by==='qalc'?pill('qalc','QALC test'):pill('bad','no test');
  h+='<div class="small">'+(c.oracleRows?c.oracleRows+' oracle row'+(c.oracleRows>1?'s':''):'<span style="color:var(--bad)">no oracle rows — packet would halt</span>')+(c.oracleGaps?' · '+c.oracleGaps+' gap'+(c.oracleGaps>1?'s':''):'')+'</div>';
  return h;
}
const RUNG={none:['bad','no test'],imported:['warn','imported only'],partial:['warn','partial'],asserted:['ok','asserted'],'executed-green':['ok','executed-green']};
function rungPill(r){return r&&RUNG[r]?pill(RUNG[r][0],RUNG[r][1]):pill('muted','not measured');}
function unitOwnCell(u){
  if(u.state==='no-module')return pill('muted','no module node')+'<div class="small">the scanner recorded no module for this file</div>';
  if(u.oracle==='none')return pill('muted','excluded — no oracle',u.oracleReason)+'<div class="small">'+esc(u.oracleReason||'')+'</div>'+(u.rung&&u.rung!=='none'?'<div class="small">tests exist: '+esc(u.rung)+'</div>':'');
  if(u.state==='not-measured')return pill('muted','not measured');
  return rungPill(u.rung)+(u.exportCoverage!=null?'<div class="small num">'+Math.round(u.exportCoverage*100)+'% of exports asserted</div>':'');
}
function depsCell(ds){
  if(!ds.length)return '<span class="small">none</span>';
  const n={ok:0,warn:0,bad:0,muted:0};
  for(const d of ds){const c=d.oracle==='none'?'muted':d.rung?RUNG[d.rung][0]:'muted';n[c]++;}
  return '<div class="small num">'+ds.length+' module'+(ds.length>1?'s':'')+'</div><div class="pills">'
    +(n.ok?pill('ok',n.ok+' asserted'):'')+(n.warn?pill('warn',n.warn+' partial'):'')+(n.bad?pill('bad',n.bad+' untested'):'')+(n.muted?pill('muted',n.muted+' excl./n.m.'):'')+'</div>';
}
function verdictPill(v){const t=v.target;
  const cls=t.verified==='runtime-proven'||t.verified==='executed-green'?'ok':t.status==='failed'||t.verified==='not-proven'?'bad':t.status==='parked'?'warn':'muted';
  const label=(t.verified&&t.verified!=='null'?t.verified:t.status);
  return pill(cls,v.suite+': '+label,(t.verdict||'')+(t.result?' · '+t.result:''));}
function verdictCell(vs){if(!vs.length)return '<span class="small">'+(IN.runs.state==='missing'?'no runs recorded':'not targeted yet')+'</span>';
  return '<div class="pills">'+vs.map(verdictPill).join('')+'</div><div class="small">'+fmtDate(vs[vs.length-1].started)+'</div>';}
const FLAG={'no-lane':['bad','no measured lane covers'],'automation-only':['warn','automation only'],'critical-uncovered':['bad','critical elements open'],'no-oracle':['warn','no oracle'],'product-bug':['bad','product bug'],'qa-failing':['bad','QA run failing']};
function flagsCell(f){return f.length?'<div class="pills">'+f.map(k=>pill(FLAG[k][0],FLAG[k][1])).join('')+'</div>':'<span class="small">—</span>';}

// ---- components table
const C=D.components;
const autoPct=r=>r.automation.measured&&r.automation.total?(r.automation.runtime+r.automation.staticOnly)/r.automation.total:-1;
const compRank=r=>!r.component.inLane?-2:!r.component.measured?-1:r.component.by==='none'||!r.component.by?0:1;
const rungRank=r=>r.unitOwn.oracle==='none'||r.unitOwn.state!=='measured'?-1:['none','imported','partial','asserted','executed-green'].indexOf(r.unitOwn.rung);
const COLS=[
  {h:'Component',k:r=>r.name.toLowerCase()},
  {h:'Automation',k:autoPct},
  {h:'Component lane',k:compRank},
  {h:'Unit · own file',k:rungRank},
  {h:'Unit · dependencies',k:r=>r.unitDeps.length},
  {h:'QA verdicts',k:r=>r.verdicts.length},
  {h:'Flags',k:r=>r.flags.length},
];
let sortCol=6,sortDir=-1,openId=null;
const fill=(sel,label,vals)=>{$(sel).innerHTML='<option value="">'+label+'</option>'+vals.map(v=>'<option value="'+esc(v[0])+'">'+esc(v[1])+'</option>').join('');};
fill('#fFolder','All folders',[...new Set(C.map(r=>r.folder))].sort().map(f=>[f,f]));
fill('#fKind','All kinds',[...new Set(C.map(r=>r.kind))].sort().map(k=>[k,k]));
fill('#fFlag','Any flag',Object.entries(FLAG).map(([k,v])=>[k,v[1]]));
function rowsFiltered(){const q=$('#q').value.trim().toLowerCase(),fo=$('#fFolder').value,ki=$('#fKind').value,fl=$('#fFlag').value,ln=$('#fLane').checked;
  return C.filter(r=>(!fo||r.folder===fo)&&(!ki||r.kind===ki)&&(!fl||r.flags.includes(fl))&&(!ln||r.component.inLane)
    &&(!q||(r.name+' '+r.file+' '+r.routes.join(' ')).toLowerCase().includes(q)));}
function detailHtml(r){
  const a=r.automation,u=r.unitOwn;
  const box=(t,b)=>'<div class="box"><h4>'+t+'</h4>'+b+'</div>';
  let h='<div class="detail">';
  h+=box('Identity','<ul><li><span class="small">file</span><code>'+esc(r.file)+'</code>'+copyBtn(r.file)+'</li>'
    +(r.specifier?'<li><span class="small">import</span><code>'+esc(r.specifier)+'</code>'+copyBtn(r.specifier)+'</li>':'')
    +'<li><span class="small">kind</span>'+esc(r.kind)+'</li><li><span class="small">routes</span>'+(r.routes.length?r.routes.map(x=>'<code>'+esc(x)+'</code>').join(' '):'—')+'</li>'
    +'<li><a href="component-graph.html#id='+encodeURIComponent(r.id)+'">Open in component graph ↗</a>'+(u.moduleId?' · <a href="unit-graph.html#id='+encodeURIComponent(u.moduleId)+'">unit graph ↗</a>':'')+'</li></ul>');
  h+=box('Automation — not yet reached',!a.measured?'<div class="small">not measured — run <code>'+esc(IN.automation.command)+'</code></div>'
    :!a.total?'<div class="small">the graph records no interactive elements in this component — there is nothing for automation to reach</div>'
    :a.uncovered.length?'<ul>'+a.uncovered.map(e=>'<li>'+(e.critical?pill('bad','critical'):'')+'<span>'+esc(e.label)+'</span>'+(e.locator?'<code>'+esc(e.locator)+'</code>':'')+'</li>').join('')+'</ul>'
      +(a.total-a.runtime-a.staticOnly-a.blocked>a.uncovered.length?'<div class="small">… first '+a.uncovered.length+' shown</div>':'')
    :'<div class="small">every addressable element is covered'+(a.blocked?' ('+a.blocked+' blocked without a locator)':'')+'</div>');
  h+=box('Component lane',r.component.files.length?'<ul>'+r.component.files.map(f=>'<li><code>'+esc(f)+'</code></li>').join('')+'</ul>':'<div class="small">'+(r.component.inLane?'no test file renders this component':esc(r.component.laneNote))+'</div>');
  h+=box('Unit — own file',u.state==='no-module'?'<div class="small">no module node</div>':'<div>'+unitOwnCell(u)+'</div>'
    +(u.testedBy.length?'<ul style="margin-top:8px">'+u.testedBy.map(t=>'<li><code>'+esc(t.file)+'</code>'+pill(t.origin==='qalc'?'qalc':'human',t.origin)+'</li>').join('')+'</ul>':''));
  h+=box('Unit — dependencies (not counted toward this component)',r.unitDeps.length?'<ul>'+r.unitDeps.map(d=>'<li>'+(d.oracle==='none'?pill('muted','excluded'):rungPill(d.rung))+'<span title="'+esc(d.file)+'">'+esc(d.label)+'</span><span class="small">'+esc(d.kind)+' · '+esc(d.risk)+' risk</span></li>').join('')+'</ul>':'<div class="small">imports no local module</div>');
  h+=box('QA verdicts',r.verdicts.length?'<ul>'+r.verdicts.map(v=>'<li>'+verdictPill(v)+'<span class="small">'+esc(v.runId)+' · '+fmtDate(v.started)+'</span>'
    +(v.target.result?'<span class="small">'+esc(v.target.result)+'</span>':'')+(v.target.verdict?'<div class="note" style="width:100%">'+esc(v.target.verdict)+'</div>':'')+(v.target.note?'<div class="note" style="width:100%">'+esc(v.target.note)+'</div>':'')+'</li>').join('')+'</ul>'
    :'<div class="small">no QALC run has targeted this component yet</div>');
  return h+'</div>';
}
function renderTable(){
  const rows=rowsFiltered().sort((x,y)=>{const a=COLS[sortCol].k(x),b=COLS[sortCol].k(y);return (a<b?-1:a>b?1:0)*sortDir||x.name.localeCompare(y.name);});
  $('#tbl thead').innerHTML='<tr>'+COLS.map((c,i)=>'<th data-i="'+i+'" class="'+(i===sortCol?'sorted':'')+'" aria-sort="'+(i===sortCol?(sortDir>0?'ascending':'descending'):'none')+'">'+c.h+(i===sortCol?'<span class="arrow">'+(sortDir>0?'▲':'▼')+'</span>':'')+'</th>').join('')+'</tr>';
  $('#tbl tbody').innerHTML=rows.map(r=>'<tr class="r'+(r.flags.includes('no-lane')?' nolane':'')+(openId===r.id?' open':'')+'" data-id="'+esc(r.id)+'" tabindex="0">'
    +'<td class="nm"><b>'+esc(r.name)+'</b><div class="path" title="'+esc(r.file)+'">'+mid(r.file)+'</div><div class="small">'+esc(r.folder)+' · '+esc(r.kind)+(r.routes.length?' · '+r.routes.length+' route'+(r.routes.length>1?'s':''):'')+'</div></td>'
    +'<td>'+autoCell(r.automation)+'</td><td>'+compCell(r.component)+'</td><td>'+unitOwnCell(r.unitOwn)+'</td><td>'+depsCell(r.unitDeps)+'</td><td>'+verdictCell(r.verdicts)+'</td><td>'+flagsCell(r.flags)+'</td></tr>'
    +(openId===r.id?'<tr class="x"><td colspan="7">'+detailHtml(r)+'</td></tr>':'')).join('')
    ||'<tr><td colspan="7" class="empty">No component matches these filters.</td></tr>';
  $('#count').textContent=rows.length+' of '+C.length+' components';
}
$('#tbl thead').addEventListener('click',e=>{const th=e.target.closest('th');if(!th)return;const i=+th.dataset.i;sortDir=i===sortCol?-sortDir:(i===0?1:-1);sortCol=i;renderTable();});
$('#tbl tbody').addEventListener('click',e=>{if(e.target.closest('a,button'))return;const tr=e.target.closest('tr.r');if(!tr)return;openId=openId===tr.dataset.id?null:tr.dataset.id;renderTable();});
$('#tbl tbody').addEventListener('keydown',e=>{if(e.key!=='Enter')return;const tr=e.target.closest('tr.r');if(tr){openId=openId===tr.dataset.id?null:tr.dataset.id;renderTable();}});
['#q','#fFolder','#fKind','#fFlag','#fLane'].forEach(s=>$(s).addEventListener('input',renderTable));
renderTable();

// ---- folders
$('#ftbl thead').innerHTML='<tr><th>Folder</th><th class="right">Components</th><th>Automation · elements</th><th>Component · in lane rendered</th><th>Unit · derivable asserted</th></tr>';
$('#ftbl tbody').innerHTML=D.folders.map(f=>'<tr class="r"><td><b>'+esc(f.folder)+'</b></td><td class="right num">'+nf(f.components)+'</td>'
  +'<td>'+(f.automation?(f.automation.total?autoCell({measured:true,total:f.automation.total,runtime:f.automation.runtime,staticOnly:f.automation.staticOnly,blocked:0,critical:{total:0,covered:0}}):'<span class="small">no elements</span>'):pill('muted','not measured'))+'</td>'
  +'<td>'+(f.component?(f.component.inLane?frac(f.component.covered,f.component.inLane):'<span class="small">none in lane</span>'):pill('muted','not measured'))+'</td>'
  +'<td>'+(f.unit?(f.unit.derivable?frac(f.unit.assertedOrBetter,f.unit.derivable)+'<div class="small">'+nf(f.unit.modules)+' modules scanned</div>':'<span class="small">no derivable modules ('+nf(f.unit.modules)+' scanned)</span>'):pill('muted','not measured'))+'</td></tr>').join('');

// ---- modules
function renderMods(){const q=$('#mq').value.trim().toLowerCase(),der=$('#mDer').checked;
  const ms=D.modules.filter(m=>(!der||m.oracle==='derivable')&&(!q||(m.label+' '+m.file).toLowerCase().includes(q)));
  $('#mtbl thead').innerHTML='<tr><th>Module</th><th>Kind</th><th class="right">Risk</th><th>Unit coverage</th><th>Tested by</th><th>QA verdict</th></tr>';
  $('#mtbl tbody').innerHTML=ms.map(m=>'<tr class="r"><td><b>'+esc(m.label)+'</b><div class="path" title="'+esc(m.file)+'">'+mid(m.file)+'</div><div class="small">'+esc(m.folder)+' · imported by '+m.importers+'</div></td>'
    +'<td>'+esc(m.kind)+'</td><td class="right">'+pill(m.risk.tier==='high'?'bad':m.risk.tier==='medium'?'warn':'muted',m.risk.score+' '+m.risk.tier)+'</td>'
    +'<td>'+(m.oracle==='none'?pill('muted','excluded — no oracle',m.oracleReason)+'<div class="small">'+esc(m.oracleReason)+'</div>'
      :IN.unit.state==='missing'?pill('muted','not measured'):rungPill(m.rung)+(m.exportCoverage!=null?'<div class="small num">'+Math.round(m.exportCoverage*100)+'% of exports asserted</div>':'')
      +(m.unasserted.length?'<div class="small">not asserted: '+esc(m.unasserted.slice(0,6).join(', '))+(m.unasserted.length>6?' …':'')+'</div>':''))+'</td>'
    +'<td>'+(m.testedBy.length?m.testedBy.slice(0,4).map(t=>'<div><span class="path" title="'+esc(t.file)+'">'+mid(t.file,40)+'</span> '+pill(t.origin==='qalc'?'qalc':'human',t.origin)+'</div>').join(''):'<span class="small">—</span>')+'</td>'
    +'<td>'+(m.verdicts.length?verdictCell(m.verdicts)+(m.verdicts[0].target.verdict?'<div class="note">'+esc(m.verdicts[0].target.verdict)+'</div>':''):'<span class="small">not targeted yet</span>')+'</td></tr>').join('')
    ||'<tr><td colspan="6" class="empty">No module matches.</td></tr>';
  $('#mcount').textContent=ms.length+' of '+D.modules.length+' modules';}
['#mq','#mDer'].forEach(s=>$(s).addEventListener('input',renderMods));renderMods();

$('#limits').innerHTML=D.limits.map(l=>'<li>'+esc(l)+'</li>').join('');
</script></body></html>`;

// ==========================================================================
// CLI
// ==========================================================================

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

function main(): number {
  const root = path.resolve(arg("root", process.cwd()));
  const outDir = path.resolve(root, arg("out", "ui-graph-out"));
  const graphFile = path.join(outDir, "ui-graph.json");
  if (!fs.existsSync(graphFile)) {
    console.error(`[dashboard] no graph at ${graphFile}. Run \`ui:graph\` first.`);
    return 2;
  }
  const raw = fs.readFileSync(graphFile);
  const graph = JSON.parse(raw.toString("utf8")) as UiGraph;
  const inputs = readDashboardInputs(root, outDir, raw);
  const model = buildDashboard(graph, inputs);
  const { html } = writeDashboard(outDir, model);
  for (const i of inputs.inputs) console.log(`[dashboard] ${i.label.padEnd(20)} ${i.state.padEnd(8)} ${i.note}`);
  console.log(
    `[dashboard] ${model.components.length} components · ${model.modules.length} unit targets outside components · ${inputs.runs.length} run(s)`,
  );
  console.log(`[dashboard] wrote ${path.relative(root, html).replace(/\\/g, "/")}  <- open this`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
