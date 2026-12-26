/**
 * coverage-diff — compare two coverage.json snapshots and answer the only
 * question Stage 6 cares about: *did this run actually prove the elements the
 * backlog targeted?*
 *
 * DRAFT — intended to land at ui-graph-kit/src/coverage-diff.ts (installed as
 * scripts/ui-graph/coverage-diff.ts). All kit-relative imports are written for
 * that home.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { diffCoverage } from "./coverage-diff.js";
 *   const delta = diffCoverage({ baseline, current, backlog });
 *
 * CLI use:
 *
 *   npx tsx scripts/ui-graph/coverage-diff.ts \
 *     --baseline <old coverage.json> --current <new coverage.json> \
 *     [--targets <qa-backlog.json>] [--target-ids a,b] \
 *     [--graph <ui-graph.json>] [--out <dir>] [--force]
 *
 * Outputs: `coverage-delta.json` + `coverage-delta.md` (default: next to
 * --current).
 *
 * Exit codes: 0 = compared; 2 = refused (different graphs, no --force);
 * 1 = usage/IO error.
 *
 * Why the graph-hash guard exists: element ids embed a source path and line, so
 * a re-scan after an edit renames ids wholesale. Diffing across two graphs
 * would report renames as regressions and refactors as wins. The comparison is
 * refused unless a human passes --force and accepts the noise.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { isExactKind } from "./keys.js";
import type { CoverageReport, CoveredElement } from "./coverage.js";
import type { ElementNode, UiGraph } from "./types.js";

// ==========================================================================
// Types
// ==========================================================================

export type TierName = "all" | "reachable" | "addressable" | "primary" | "critical";
export type ElementVerdict =
  | "runtime-proven"
  | "covered-static-only"
  | "uncovered"
  | "not-in-graph";
export type TargetVerdict = "proven" | "partial" | "unproven" | "no-elements";

export interface TierDelta {
  tier: string;
  baselineCovered: number;
  currentCovered: number;
  coveredDelta: number;
  baselineTotal: number;
  currentTotal: number;
  totalDelta: number;
  baselinePct: number;
  currentPct: number;
  pctDelta: number;
}

export interface TargetReport {
  id: string;
  lane?: string;
  tier?: string;
  rank?: number;
  verdict: TargetVerdict;
  elementCount: number;
  proven: string[];
  staticOnly: string[];
  uncovered: string[];
  notInGraph: string[];
  /** Elements that were already runtime-proven in the baseline — this run did
   *  not earn them, and a target made of only these proved nothing new. */
  alreadyProven: string[];
  newlyProven: string[];
  lostProof: string[];
  /**
   * G9 — endpoints this target reaches whose REAL response a passing,
   * non-quarantined test asserted against the backend contract (`expectApi`
   * annotation `qalc-api`). Interaction proves an element was driven; this
   * proves the call it makes returned what the contract says.
   */
  apiVerified?: string[];
  /** Endpoints the target reaches that no passing test verified. */
  apiUnverified?: string[];
}

export interface CoverageDelta {
  generatedAt: string;
  baseline: { path: string | null; generatedAt: string; graphHash: string };
  current: { path: string | null; generatedAt: string; graphHash: string };
  graphMatch: boolean;
  forced: boolean;
  tiers: TierDelta[];
  axes: TierDelta[];
  evidence: {
    baselineRuntime: number;
    currentRuntime: number;
    runtimeDelta: number;
    baselineStaticOnly: number;
    currentStaticOnly: number;
    staticOnlyDelta: number;
  };
  newlyCovered: string[];
  newlyUncovered: string[];
  /** Present only when --graph is supplied: ids gone from the graph entirely,
   *  split out of `newlyUncovered` so a deletion never reads as a regression. */
  removedFromGraph: string[];
  regressed: string[];
  promotedToRuntimeProven: string[];
  demotedFromRuntimeProven: string[];
  targets: TargetReport[];
  /** G9 — the API axis: endpoints verified against the backend contract this run. */
  api?: { verified: { apiId: string; statuses: string[]; tests: string[] }[]; quarantinedTests: string[] };
  summary: {
    targetsChecked: number;
    targetsProven: number;
    targetsPartial: number;
    targetsUnproven: number;
    elementsTargeted: number;
    elementsProven: number;
  };
  warnings: string[];
}

/** The slice of qa-backlog.json this tool reads (see backlog.ts). */
export interface BacklogSlice {
  targets: {
    id: string;
    lane?: string;
    tier?: string;
    rank?: number;
    blocked?: string | null;
    elements?: { id: string }[];
    elementIds?: string[];
    /** Api ids the target reaches (backlog.ts, Wave 5). */
    apiIds?: string[];
  }[];
}

/** The slice of a `ui:run` results.json this tool reads for the API axis (G9). */
export interface ResultsSlice {
  tests?: {
    title?: string;
    status?: string;
    quarantined?: boolean;
    annotations?: { type: string; description: string | null }[];
  }[];
}

// ==========================================================================
// Evidence predicate — kept identical to backlog.ts (hoist when both land)
// ==========================================================================

/**
 * Runtime proof: a runtime origin AND either a route the trace URL actually
 * matched, or an exact (testid:/id:) key contributed by the runtime corpus.
 * Weak keys without a URL anchor can credit a same-named element on another
 * screen (kit review R1), which is exactly the false positive this tool exists
 * to refuse.
 */
export function isRuntimeProven(entry: CoveredElement | undefined): boolean {
  if (!entry || !entry.origins.includes("runtime")) return false;
  if (entry.matchedRoutes.length > 0) return true;
  return (entry.provenance?.runtime ?? []).some(isExactKind);
}

export function elementVerdict(
  entry: CoveredElement | undefined,
  inGraph: boolean | null,
): ElementVerdict {
  if (inGraph === false) return "not-in-graph";
  if (!entry) return "uncovered";
  return isRuntimeProven(entry) ? "runtime-proven" : "covered-static-only";
}

// ==========================================================================
// diffCoverage — the pure core
// ==========================================================================

export interface DiffInputs {
  baseline: CoverageReport;
  current: CoverageReport;
  backlog?: BacklogSlice | null;
  targetIds?: string[];
  /** Optional: lets deletions be told apart from regressions. */
  graph?: UiGraph | null;
  force?: boolean;
  baselinePath?: string | null;
  currentPath?: string | null;
  /** A `ui:run` results.json — the source of `qalc-api` annotations (G9). */
  results?: ResultsSlice | null;
}

/**
 * Endpoints a run VERIFIED: from `qalc-api` annotations (`<apiId>|<status>|schema-ok`)
 * on tests that passed and are not quarantined. A quarantined pass is never
 * proof (gate-policy §1), and a failing test's annotation proves nothing.
 */
export function apiVerifiedFrom(results: ResultsSlice | null | undefined): Map<string, { statuses: Set<string>; tests: Set<string> }> {
  const out = new Map<string, { statuses: Set<string>; tests: Set<string> }>();
  for (const t of results?.tests ?? []) {
    if (t.status !== "passed" || t.quarantined) continue;
    for (const a of t.annotations ?? []) {
      if (a.type !== "qalc-api" || !a.description) continue;
      const [apiId, status, check] = a.description.split("|");
      if (!apiId || check !== "schema-ok") continue;
      const e = out.get(apiId) ?? { statuses: new Set<string>(), tests: new Set<string>() };
      e.statuses.add(status ?? "?");
      e.tests.add(t.title ?? "?");
      out.set(apiId, e);
    }
  }
  return out;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function tierDelta(
  tier: string,
  b: { total: number; covered: number; pct: number } | undefined,
  c: { total: number; covered: number; pct: number } | undefined,
): TierDelta {
  const bb = b ?? { total: 0, covered: 0, pct: 0 };
  const cc = c ?? { total: 0, covered: 0, pct: 0 };
  return {
    tier,
    baselineCovered: bb.covered,
    currentCovered: cc.covered,
    coveredDelta: cc.covered - bb.covered,
    baselineTotal: bb.total,
    currentTotal: cc.total,
    totalDelta: cc.total - bb.total,
    baselinePct: bb.pct,
    currentPct: cc.pct,
    pctDelta: round1(cc.pct - bb.pct),
  };
}

export function diffCoverage(input: DiffInputs): CoverageDelta {
  const { baseline, current } = input;
  const warnings: string[] = [];
  const graphMatch = baseline.graphHash === current.graphHash;
  if (!graphMatch)
    warnings.push(
      `graph hashes differ (baseline ${baseline.graphHash.slice(0, 12)}…, current ${current.graphHash.slice(0, 12)}…) — element ids are path-derived, so renames read as regressions. Comparison forced.`,
    );

  const bIds = new Set(baseline.coveredIds ?? []);
  const cIds = new Set(current.coveredIds ?? []);
  const bByEl = baseline.byElement ?? {};
  const cByEl = current.byElement ?? {};

  const graphIds = input.graph
    ? new Set(
        input.graph.nodes.filter((n): n is ElementNode => n.type === "element").map((n) => n.id),
      )
    : null;

  const newlyCovered = [...cIds].filter((id) => !bIds.has(id)).sort();
  const newlyUncoveredAll = [...bIds].filter((id) => !cIds.has(id)).sort();
  const removedFromGraph = graphIds ? newlyUncoveredAll.filter((id) => !graphIds.has(id)) : [];
  const regressed = graphIds
    ? newlyUncoveredAll.filter((id) => graphIds.has(id))
    : newlyUncoveredAll;

  const promoted: string[] = [];
  const demoted: string[] = [];
  for (const id of new Set([...Object.keys(bByEl), ...Object.keys(cByEl)])) {
    const wasProven = isRuntimeProven(bByEl[id]);
    const isProven = isRuntimeProven(cByEl[id]);
    if (!wasProven && isProven) promoted.push(id);
    if (wasProven && !isProven) demoted.push(id);
  }
  promoted.sort();
  demoted.sort();

  const tierNames: TierName[] = ["all", "reachable", "addressable", "primary", "critical"];
  const tiers = tierNames.map((t) => tierDelta(t, baseline.elements?.[t], current.elements?.[t]));
  const axes = [
    tierDelta("routes", baseline.routes, current.routes),
    tierDelta("apis", baseline.apis, current.apis),
    tierDelta("guards", baseline.guards, current.guards),
  ];

  // -- per-target verdicts -------------------------------------------------

  const targets: TargetReport[] = [];
  const wanted = input.targetIds?.length ? new Set(input.targetIds) : null;
  const verified = apiVerifiedFrom(input.results);
  for (const t of input.backlog?.targets ?? []) {
    if (wanted && !wanted.has(t.id)) continue;
    const ids = (t.elementIds ?? t.elements?.map((e) => e.id) ?? []).slice().sort();
    const report: TargetReport = {
      id: t.id,
      lane: t.lane,
      tier: t.tier,
      rank: t.rank,
      verdict: "no-elements",
      elementCount: ids.length,
      proven: [],
      staticOnly: [],
      uncovered: [],
      notInGraph: [],
      alreadyProven: [],
      newlyProven: [],
      lostProof: [],
    };
    for (const id of ids) {
      const inGraph = graphIds ? graphIds.has(id) : null;
      switch (elementVerdict(cByEl[id], inGraph)) {
        case "runtime-proven":
          report.proven.push(id);
          if (isRuntimeProven(bByEl[id])) report.alreadyProven.push(id);
          else report.newlyProven.push(id);
          break;
        case "covered-static-only":
          report.staticOnly.push(id);
          if (isRuntimeProven(bByEl[id])) report.lostProof.push(id);
          break;
        case "not-in-graph":
          report.notInGraph.push(id);
          break;
        default:
          report.uncovered.push(id);
          if (isRuntimeProven(bByEl[id])) report.lostProof.push(id);
      }
    }
    if (t.apiIds?.length) {
      report.apiVerified = t.apiIds.filter((a) => verified.has(a)).sort();
      report.apiUnverified = t.apiIds.filter((a) => !verified.has(a)).sort();
    }
    report.verdict = !ids.length
      ? "no-elements"
      : report.proven.length === ids.length
        ? "proven"
        : report.proven.length
          ? "partial"
          : "unproven";
    targets.push(report);
  }
  targets.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.id.localeCompare(b.id));

  const elementsTargeted = targets.reduce((n, t) => n + t.elementCount, 0);
  const elementsProven = targets.reduce((n, t) => n + t.proven.length, 0);

  return {
    generatedAt: new Date().toISOString(),
    baseline: {
      path: input.baselinePath ?? null,
      generatedAt: baseline.generatedAt,
      graphHash: baseline.graphHash,
    },
    current: {
      path: input.currentPath ?? null,
      generatedAt: current.generatedAt,
      graphHash: current.graphHash,
    },
    graphMatch,
    forced: !!input.force && !graphMatch,
    tiers,
    axes,
    evidence: {
      baselineRuntime: baseline.evidence?.runtime ?? 0,
      currentRuntime: current.evidence?.runtime ?? 0,
      runtimeDelta: (current.evidence?.runtime ?? 0) - (baseline.evidence?.runtime ?? 0),
      baselineStaticOnly: baseline.evidence?.staticOnly ?? 0,
      currentStaticOnly: current.evidence?.staticOnly ?? 0,
      staticOnlyDelta: (current.evidence?.staticOnly ?? 0) - (baseline.evidence?.staticOnly ?? 0),
    },
    newlyCovered,
    newlyUncovered: newlyUncoveredAll,
    removedFromGraph,
    regressed,
    promotedToRuntimeProven: promoted,
    demotedFromRuntimeProven: demoted,
    targets,
    api: {
      verified: [...verified.entries()]
        .map(([apiId, v]) => ({ apiId, statuses: [...v.statuses].sort(), tests: [...v.tests].sort() }))
        .sort((a, b) => a.apiId.localeCompare(b.apiId)),
      quarantinedTests: (input.results?.tests ?? []).filter((t) => t.quarantined).map((t) => t.title ?? "?"),
    },
    summary: {
      targetsChecked: targets.length,
      targetsProven: targets.filter((t) => t.verdict === "proven").length,
      targetsPartial: targets.filter((t) => t.verdict === "partial").length,
      targetsUnproven: targets.filter((t) => t.verdict === "unproven").length,
      elementsTargeted,
      elementsProven,
    },
    warnings,
  };
}

// ==========================================================================
// Markdown rendering
// ==========================================================================

const sign = (n: number): string => (n > 0 ? `+${n}` : `${n}`);

export function renderDeltaMarkdown(d: CoverageDelta): string {
  const L: string[] = [];
  L.push("# Coverage delta\n");
  L.push(`Generated ${d.generatedAt}\n`);
  L.push("| | baseline | current |");
  L.push("|---|---|---|");
  L.push(`| file | ${d.baseline.path ?? "—"} | ${d.current.path ?? "—"} |`);
  L.push(`| computed | ${d.baseline.generatedAt} | ${d.current.generatedAt} |`);
  L.push(`| graph-hash | \`${d.baseline.graphHash.slice(0, 16)}…\` | \`${d.current.graphHash.slice(0, 16)}…\` |`);
  L.push("");
  if (!d.graphMatch)
    L.push(
      "> **Different graphs.** Element ids are path-derived, so a rename appears as an uncovered element and a moved file appears as a new one. Numbers below are indicative only.\n",
    );

  L.push("## Element tiers\n");
  L.push("| tier | covered before | covered after | Δ | total before | total after | % before | % after | Δ% |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const t of d.tiers)
    L.push(
      `| **${t.tier}** | ${t.baselineCovered} | ${t.currentCovered} | ${sign(t.coveredDelta)} | ${t.baselineTotal} | ${t.currentTotal} | ${t.baselinePct}% | ${t.currentPct}% | ${sign(t.pctDelta)} |`,
    );

  L.push("\n## Other axes\n");
  L.push("| axis | covered before | covered after | Δ | total |");
  L.push("|---|---|---|---|---|");
  for (const a of d.axes)
    L.push(`| ${a.tier} | ${a.baselineCovered} | ${a.currentCovered} | ${sign(a.coveredDelta)} | ${a.currentTotal} |`);

  L.push("\n## Evidence quality\n");
  L.push(
    `- runtime-confirmed elements: ${d.evidence.baselineRuntime} → ${d.evidence.currentRuntime} (${sign(d.evidence.runtimeDelta)})`,
  );
  L.push(
    `- static-only elements: ${d.evidence.baselineStaticOnly} → ${d.evidence.currentStaticOnly} (${sign(d.evidence.staticOnlyDelta)})`,
  );
  L.push(`- promoted to runtime-proven this run: **${d.promotedToRuntimeProven.length}**`);
  L.push(`- lost runtime proof this run: **${d.demotedFromRuntimeProven.length}**`);

  const list = (title: string, ids: string[], cap = 40) => {
    L.push(`\n## ${title} (${ids.length})\n`);
    if (!ids.length) L.push("None.");
    else {
      for (const id of ids.slice(0, cap)) L.push(`- \`${id}\``);
      if (ids.length > cap) L.push(`- …and ${ids.length - cap} more (see coverage-delta.json)`);
    }
  };

  list("Newly covered elements", d.newlyCovered);
  list("Newly uncovered elements", d.newlyUncovered);
  if (d.removedFromGraph.length || !d.graphMatch) {
    list("…of which removed from the graph entirely", d.removedFromGraph);
    list("…of which genuine regressions", d.regressed);
  }
  list("Promoted to runtime-proven", d.promotedToRuntimeProven);
  list("Demoted from runtime-proven", d.demotedFromRuntimeProven);

  L.push("\n## Target verdicts\n");
  if (!d.targets.length) {
    L.push("None — no `--targets` backlog was supplied.");
  } else {
    L.push(
      `${d.summary.targetsProven} proven · ${d.summary.targetsPartial} partial · ${d.summary.targetsUnproven} unproven, ` +
        `over ${d.summary.elementsTargeted} targeted elements (${d.summary.elementsProven} runtime-proven).\n`,
    );
    L.push("| rank | target | lane/tier | verdict | proven | static-only | uncovered | newly proven |");
    L.push("|---|---|---|---|---|---|---|---|");
    for (const t of d.targets)
      L.push(
        `| ${t.rank ?? "—"} | \`${t.id}\` | ${t.lane ?? "—"}/${t.tier ?? "—"} | **${t.verdict}** | ${t.proven.length}/${t.elementCount} | ${t.staticOnly.length} | ${t.uncovered.length} | ${t.newlyProven.length} |`,
      );
    const bad = d.targets.filter((t) => t.verdict !== "proven");
    if (bad.length) {
      L.push("\n### Unfinished targets — element detail\n");
      for (const t of bad.slice(0, 25)) {
        L.push(`**\`${t.id}\`** — ${t.verdict}`);
        if (t.staticOnly.length)
          L.push(
            `- covered but not runtime-proven: ${t.staticOnly.map((i) => `\`${i}\``).join(", ")}`,
          );
        if (t.uncovered.length)
          L.push(`- not covered at all: ${t.uncovered.map((i) => `\`${i}\``).join(", ")}`);
        if (t.notInGraph.length)
          L.push(`- no longer in the graph: ${t.notInGraph.map((i) => `\`${i}\``).join(", ")}`);
        if (t.lostProof.length)
          L.push(`- **lost proof since baseline**: ${t.lostProof.map((i) => `\`${i}\``).join(", ")}`);
        L.push("");
      }
      L.push(
        "> A target whose spec passed but whose elements are not runtime-proven is `not-proven` — a defect state (qa-run-state §3), not a success: the locator matched something else.",
      );
    }
  }

  if (d.api) {
    L.push("\n## API verified against the backend contract (G9)\n");
    L.push(
      "An element is `runtime-proven` when a test DROVE it. An endpoint is **api-verified** only when a passing, " +
        "non-quarantined test asserted its real response against the backend contract (`expectApi`). The two are " +
        "different claims and are never summed.\n",
    );
    if (!d.api.verified.length) L.push("_No endpoint was verified this run._");
    else {
      L.push("| endpoint | statuses | tests |", "|---|---|---|");
      for (const v of d.api.verified) L.push(`| \`${v.apiId}\` | ${v.statuses.join(", ")} | ${v.tests.length} |`);
    }
    const unverified = d.targets.flatMap((t) => (t.apiUnverified ?? []).map((a) => `${t.id}: \`${a}\``));
    if (unverified.length) {
      L.push("", `**Reached by a target but not verified (${unverified.length}):**`, "");
      for (const u of unverified.slice(0, 40)) L.push(`- ${u}`);
      if (unverified.length > 40) L.push(`- … ${unverified.length - 40} more`);
    }
    if (d.api.quarantinedTests.length)
      L.push("", `${d.api.quarantinedTests.length} quarantined test(s) ran and were credited nothing.`);
  }

  if (d.warnings.length) {
    L.push("\n## Warnings\n");
    for (const w of d.warnings) L.push(`- ${w}`);
  }
  L.push("");
  return L.join("\n");
}

// ==========================================================================
// CLI
// ==========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : fallback;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

function readJson<T>(file: string, label: string): T {
  if (!fs.existsSync(file)) {
    console.error(`[coverage-diff] no ${label} at ${file}`);
    process.exit(1);
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (err) {
    console.error(`[coverage-diff] ${label} at ${file} is not valid JSON: ${String(err)}`);
    process.exit(1);
  }
}

function runCli() {
  const baselinePath = arg("baseline", null);
  const currentPath = arg("current", null);
  if (!baselinePath || !currentPath) {
    console.error(
      "[coverage-diff] usage: coverage-diff.ts --baseline <coverage.json> --current <coverage.json> [--targets <qa-backlog.json>] [--target-ids a,b] [--graph <ui-graph.json>] [--out <dir>] [--force]",
    );
    process.exit(1);
  }
  const baseAbs = path.resolve(baselinePath);
  const currAbs = path.resolve(currentPath);
  const baseline = readJson<CoverageReport>(baseAbs, "baseline coverage.json");
  const current = readJson<CoverageReport>(currAbs, "current coverage.json");

  const force = flag("force");
  if (baseline.graphHash !== current.graphHash && !force) {
    console.error(
      `[coverage-diff] refusing to compare: baseline was computed against graph ${baseline.graphHash.slice(0, 12)}… and current against ${current.graphHash.slice(0, 12)}….`,
    );
    console.error(
      "[coverage-diff] element ids are path-derived, so a re-scan renames them and the diff would report renames as regressions. Re-run coverage against one graph, or pass --force to compare anyway.",
    );
    process.exit(2);
  }

  const targetsPath = arg("targets", null);
  const backlog = targetsPath
    ? readJson<BacklogSlice>(path.resolve(targetsPath), "qa-backlog.json")
    : null;
  const targetIds = (arg("target-ids", null) ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const resultsPath = arg("results", null);
  const results = resultsPath ? readJson<ResultsSlice>(path.resolve(resultsPath), "results.json") : null;
  const graphPath = arg("graph", null);
  const graph = graphPath ? readJson<UiGraph>(path.resolve(graphPath), "ui-graph.json") : null;

  const delta = diffCoverage({
    baseline,
    current,
    backlog,
    targetIds,
    graph,
    force,
    baselinePath: baseAbs,
    currentPath: currAbs,
    results,
  });

  const outDir = path.resolve(arg("out", path.dirname(currAbs))!);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "coverage-delta.json"), JSON.stringify(delta, null, 2), "utf8");
  fs.writeFileSync(path.join(outDir, "coverage-delta.md"), renderDeltaMarkdown(delta), "utf8");

  const prim = delta.tiers.find((t) => t.tier === "primary")!;
  const crit = delta.tiers.find((t) => t.tier === "critical")!;
  console.log(
    `[coverage-diff] primary ${prim.baselineCovered} → ${prim.currentCovered} (${sign(prim.coveredDelta)}) · critical ${crit.baselineCovered} → ${crit.currentCovered} (${sign(crit.coveredDelta)})`,
  );
  console.log(
    `[coverage-diff] newly covered ${delta.newlyCovered.length}, newly uncovered ${delta.newlyUncovered.length}, promoted to runtime-proven ${delta.promotedToRuntimeProven.length}, demoted ${delta.demotedFromRuntimeProven.length}`,
  );
  if (delta.targets.length)
    console.log(
      `[coverage-diff] targets: ${delta.summary.targetsProven} proven, ${delta.summary.targetsPartial} partial, ${delta.summary.targetsUnproven} unproven (${delta.summary.elementsProven}/${delta.summary.elementsTargeted} elements runtime-proven)`,
    );
  if (delta.api)
    console.log(
      `[coverage-diff] api-verified ${delta.api.verified.length} endpoint(s) against the backend contract${delta.api.quarantinedTests.length ? ` · ${delta.api.quarantinedTests.length} quarantined test(s) credited nothing` : ""}`,
    );
  console.log(`[coverage-diff] wrote coverage-delta.json + coverage-delta.md to ${outDir}`);
  for (const w of delta.warnings) console.warn(`[coverage-diff] warn: ${w}`);
}

/** Run the CLI only when this file is the entry script, never on import. */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = import.meta.url;
    const invoked = pathToFileURL(path.resolve(entry)).href;
    return process.platform === "win32"
      ? self.toLowerCase() === invoked.toLowerCase()
      : self === invoked;
  } catch {
    return false;
  }
}

if (isMainModule()) runCli();
