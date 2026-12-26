/**
 * Dev-facing QA coverage REPORT.
 *
 * `ui-graph.html` is a *map* — a force-directed picture of the app. This is a
 * *report*: the same coverage data arranged as the decision a developer has to
 * make, in priority order. It answers one question — "what do I do next?" —
 * and it answers it above the fold.
 *
 * Information architecture (fixed; the order IS the argument):
 *   1. Scorecard      four tiers as stat tiles, each split runtime vs static
 *   2. Action required  five panels, most urgent first, each with a fix command
 *   3. Routes         per-route coverage bar + uncovered-critical count
 *   4. Element explorer  filter row + the full 1300-row table
 *
 * Output is ONE self-contained `coverage-report.html`: all CSS and JS inline,
 * the view model inlined as JSON, zero network requests, works from `file://`.
 * Same discipline as `viewer.ts`.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { writeCoverageReport } from "./coverage-report.js";
 *   writeCoverageReport(outDir, graph, report, backlog);
 *
 * CLI use:
 *
 *   npx tsx scripts/ui-graph/coverage-report.ts [--root .] [--out ui-graph-out]
 *                                               [--outdir <dir>] [--backlog <file>]
 *
 * Tier membership comes from `tiers.ts` and nothing else, so this page can
 * never disagree with `coverage.md` about what "critical" means.
 *
 * Colour method: the validated default palette (dataviz `references/palette.md`).
 * Coverage magnitude is ONE hue (blue) as a two-step ordinal ramp — runtime
 * evidence is the darker step, static-only the lighter one, so "second-class"
 * is legible before you read the legend. The four status colours are the fixed
 * status scale and are ALWAYS shipped with an icon and a text label; hue never
 * carries meaning alone. Text always wears text tokens, never a data colour.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { buildTiers, isAddressable, isBlocked, isCritical, isPrimary, isReachable } from "./tiers.js";
import type { ApiNode, ElementNode, GraphNode, RouteNode, UiGraph } from "./types.js";
import type { CoverageReport } from "./coverage.js";
import { graphContentHash } from "./provenance.js";

// -- optional input: the qa backlog ---------------------------------------

/**
 * One ranked target from `ui:backlog`. Field names follow the target-packet
 * frontmatter (QALC `contracts/target-packet.md` §4); the reader accepts both
 * the kebab-case frontmatter spelling and a camelCase JSON spelling, because
 * the producer does not exist yet and the page must not care which it picks.
 */
export interface QaBacklogTarget {
  id: string;
  lane: string;
  tier: string;
  rank: number;
  rankReasons: string[];
  route: string | null;
  elementCount: number;
  elementIds: string[];
  blockedBy: string[];
  specFile: string | null;
}

export interface QaBacklog {
  generatedAt: string | null;
  graphHash: string | null;
  /** Target counts per lane, when the producer reports them. */
  lanes: Record<string, number>;
  /** Counts of targets held back, keyed by reason. */
  blocked: Record<string, number>;
  warnings: string[];
  targets: QaBacklogTarget[];
  /** True when the file existed but the graph hash disagrees with the report. */
  stale: boolean;
}

const asArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x)) : typeof v === "string" && v ? [v] : [];

/** Element references may be bare ids or `{ id, … }` records — accept both. */
const idsOf = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map((x) => (x && typeof x === "object" ? String((x as { id?: unknown }).id ?? "") : String(x)))
        .filter(Boolean)
    : [];

const counts = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [k, n] of Object.entries(v as Record<string, unknown>))
      if (typeof n === "number") out[k] = n;
  return out;
};

const pick = <T>(o: Record<string, unknown>, ...names: string[]): T | undefined => {
  for (const n of names) if (o[n] !== undefined && o[n] !== null) return o[n] as T;
  return undefined;
};

/**
 * Tolerant reader for `qa/qa-backlog.json`. Returns null when the file is
 * missing or unparseable — a missing backlog is the normal state before
 * `ui:backlog` has ever run, not an error.
 */
export function readBacklog(file: string, expectedGraphHash?: string): QaBacklog | null {
  if (!fs.existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const root = (Array.isArray(raw) ? { targets: raw } : raw) as Record<string, unknown>;
  const list = (pick<unknown[]>(root, "targets", "backlog", "items") ?? []) as Record<
    string,
    unknown
  >[];
  const graphHash = pick<string>(root, "graphHash", "graph-hash") ?? null;
  const targets: QaBacklogTarget[] = list
    .filter((t) => t && typeof t === "object")
    .map((t, i) => ({
      id: String(pick<string>(t, "id", "packet", "target", "targetId", "target-id") ?? `target-${i + 1}`),
      lane: String(pick<string>(t, "lane") ?? "coverage"),
      tier: String(pick<string>(t, "tier") ?? "—"),
      rank: Number(pick<number>(t, "rank") ?? i + 1),
      rankReasons: asArray(pick(t, "rankReasons", "rank-reasons", "reasons")),
      route: pick<string>(t, "route", "urlPath", "url-path") ?? null,
      elementCount: Number(
        pick<number>(t, "elementCount", "element-count") ?? idsOf(pick(t, "elementIds", "element-ids", "elements")).length,
      ),
      elementIds: idsOf(pick(t, "elementIds", "element-ids", "elements")),
      blockedBy: asArray(pick(t, "blockedBy", "blocked-by")),
      specFile: pick<string>(t, "specFile", "spec-file") ?? null,
    }))
    .sort((a, b) => a.rank - b.rank);

  return {
    generatedAt: pick<string>(root, "generatedAt", "generated") ?? null,
    graphHash,
    lanes: counts(pick(root, "lanes")),
    blocked: counts(pick(root, "blocked")),
    warnings: asArray(pick(root, "warnings")),
    targets,
    stale: Boolean(expectedGraphHash && graphHash && graphHash !== expectedGraphHash),
  };
}

// -- view model ------------------------------------------------------------

/** 0 blocked · 1 uncovered · 2 static-only · 3 runtime-proven. */
type Status = 0 | 1 | 2 | 3;

/** Tier bitmask — 1 reachable · 2 addressable · 4 primary · 8 critical. */
const T_REACHABLE = 1, T_ADDRESSABLE = 2, T_PRIMARY = 4, T_CRITICAL = 8;

interface VmElement {
  id: string;
  l: string;
  f: string;
  n: number;
  k: string;
  r?: string;
  rt?: number[];
  lo?: string;
  ls?: string;
  lp?: number;
  fb?: string;
  fg: number;
  fr?: string[];
  s: Status;
  t: number;
  og?: string[];
  sr?: string[];
  /** 1 when every corpus that credits this element is the lossy Java suite. */
  jo?: 1;
  ti?: string;
  /** oracles: a = api count, nv = navigation targets, ts = toast count,
   *  er = error copy, em = empty-state copy */
  a?: number;
  nv?: string[];
  ts?: number;
  er?: string[];
  em?: string[];
  ap?: string[];
  op?: string[];
  se?: string[];
  pc?: string[];
  ur?: string[];
  sm?: 1;
  bo?: 1;
}

interface VmTile {
  key: string;
  label: string;
  pct: number;
  covered: number;
  total: number;
  runtime: number;
  statik: number;
  runtimeLabel: string;
  statikLabel: string;
  caption?: string;
  note: string;
}

interface VmRoute {
  p: string;
  rp: string;
  g: string[];
  c: string | null;
  f?: string;
  n?: number;
  tot: number;
  cov: number;
  rt: number;
  so: number;
  unc: number;
  /** 0 not visited · 1 visited, static evidence only · 2 runtime-confirmed */
  vis: 0 | 1 | 2;
  els: number[];
  uncEls: number[];
}

interface VmGroup {
  route: string | null;
  guards: string[];
  items: number[];
}

interface VmAmbiguous {
  key: string;
  route: string | null;
  corpus: string;
  count: number;
  candidates: number[];
  unresolved: string[];
}

interface Vm {
  meta: {
    app: string;
    generatedAt: string;
    coverageGeneratedAt: string;
    graphGeneratedAt: string;
    graphHash: string;
    graphHashShort: string;
    corpus: CoverageReport["corpus"];
    counts: { elements: number; routes: number; apis: number; guards: number; components: number };
    mapHref: string;
    mdHref: string;
  };
  tiles: VmTile[];
  panels: {
    uncoveredCritical: VmGroup[];
    blocked: number[];
    staticOnly: number[];
    ambiguous: VmAmbiguous[];
    backlog: QaBacklog | null;
    backlogHint: string;
  };
  routes: VmRoute[];
  routesNote: string;
  els: VmElement[];
  /** Element indexes with no route at all — surfaced as its own group. */
  routelessCount: number;
}

const pctOf = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

/** Compare a graph route path against an observed URL — same rule as coverage.ts. */
function sameScreen(routePath: string, url: string) {
  const clean = url.split("?")[0].replace(/\/$/, "");
  const pattern = routePath
    .replace(/\/$/, "")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/:\w+/g, "[^/]+");
  return new RegExp(`^${pattern}$`).test(clean);
}

/** How urgent an uncovered critical element is — richer oracles rank higher. */
function urgency(e: ElementNode): number {
  return (
    e.effects.api.length * 3 +
    e.effects.navigatesTo.length * 2 +
    e.effects.opens.length * 2 +
    (e.effects.toasts.length ? 1 : 0) +
    (e.hints.assertOn.error.length ? 1 : 0) -
    e.fragility.score / 50
  );
}

export interface CoverageReportOptions {
  /** Link target for the graph map view. */
  mapHref?: string;
  /** Link target for the markdown report. */
  mdHref?: string;
  /** Overrides the app name shown in the header. */
  appName?: string;
  /** Path shown in the "no backlog yet" empty state. */
  backlogHint?: string;
}

function buildViewModel(
  graph: UiGraph,
  report: CoverageReport,
  backlog: QaBacklog | null,
  options: CoverageReportOptions,
): Vm {
  const byId = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));
  const elements = graph.nodes.filter((n): n is ElementNode => n.type === "element");
  const routes = graph.nodes.filter((n): n is RouteNode => n.type === "route");
  const apis = graph.nodes.filter((n): n is ApiNode => n.type === "api");
  const guards = graph.nodes.filter((n) => n.type === "guard");
  const components = graph.nodes.filter((n) => n.type === "component");
  const appNode = graph.nodes.find((n) => n.type === "app");

  const covered = new Set(report.coveredIds);
  const runtimeCovered = new Set(
    Object.entries(report.byElement)
      .filter(([, v]) => v.origins.includes("runtime"))
      .map(([id]) => id),
  );
  const visitedRoutes = new Set(report.visitedRouteIds);

  // URLs a runtime trace actually landed on, recovered from credited elements.
  const runtimeUrls = new Set<string>();
  for (const v of Object.values(report.byElement)) for (const u of v.urls) runtimeUrls.add(u);

  const statusOf = (e: ElementNode): Status =>
    isBlocked(e) ? 0 : runtimeCovered.has(e.id) ? 3 : covered.has(e.id) ? 2 : 1;

  // -- elements ------------------------------------------------------------

  const routeIndexByPath = new Map<string, number>();
  routes.forEach((r, i) => routeIndexByPath.set(r.urlPath, i));

  const indexOfElement = new Map<string, number>();
  const els: VmElement[] = elements.map((e, i) => {
    indexOfElement.set(e.id, i);
    const cov = report.byElement[e.id];
    const origins = cov ? [...cov.origins].sort() : [];
    const provenanceKeys = cov ? Object.keys(cov.provenance) : [];
    const best = e.locators[0];
    const v: VmElement = {
      id: e.id,
      l: e.label,
      f: e.file ?? "",
      n: e.line ?? 0,
      k: e.kind,
      fg: e.fragility.score,
      s: statusOf(e),
      t:
        (isReachable(e) ? T_REACHABLE : 0) |
        (isAddressable(e) ? T_ADDRESSABLE : 0) |
        (isPrimary(e) ? T_PRIMARY : 0) |
        (isCritical(e) ? T_CRITICAL : 0),
    };
    if (e.role) v.r = e.role;
    const rIdx = e.hints.routes
      .map((p) => routeIndexByPath.get(p))
      .filter((x): x is number => x !== undefined);
    if (rIdx.length) v.rt = rIdx;
    if (best) {
      v.lo = best.expression;
      v.ls = best.strategy;
      v.lp = best.priority;
    }
    if (e.locators[1]) v.fb = e.locators[1].expression;
    if (e.fragility.reasons.length) v.fr = e.fragility.reasons;
    if (origins.length) v.og = origins;
    if (cov?.sources.length) v.sr = cov.sources;
    if (provenanceKeys.length === 1 && provenanceKeys[0] === "java") v.jo = 1;
    if (e.hints.needsTestId && e.hints.suggestedTestId) v.ti = e.hints.suggestedTestId;
    if (e.effects.api.length) {
      v.a = e.effects.api.length;
      v.ap = e.effects.api.map((a) => byId.get(a)?.label ?? a);
    }
    if (e.effects.navigatesTo.length) v.nv = e.effects.navigatesTo;
    if (e.effects.toasts.length) v.ts = e.effects.toasts.length;
    if (e.effects.opens.length) v.op = e.effects.opens.map((o) => byId.get(o)?.label ?? o);
    if (e.hints.assertOn.error.length) v.er = e.hints.assertOn.error;
    if (e.hints.assertOn.empty.length) v.em = e.hints.assertOn.empty;
    if (e.hints.settleOn.length) v.se = e.hints.settleOn;
    if (e.hints.preconditionSteps.length) v.pc = e.hints.preconditionSteps;
    if (cov?.urls.length) v.ur = cov.urls;
    if (e.ambiguity.strictModeRisk) v.sm = 1;
    if (e.visibility.behindOverlay) v.bo = 1;
    return v;
  });

  // -- scorecard -----------------------------------------------------------

  const tiers = buildTiers(elements);
  const split = (list: ElementNode[]) => {
    const cov = list.filter((e) => covered.has(e.id));
    const rt = cov.filter((e) => runtimeCovered.has(e.id)).length;
    return { total: list.length, covered: cov.length, runtime: rt, statik: cov.length - rt };
  };

  const crit = split(tiers.critical);
  const prim = split(tiers.primary);

  // Routes: "runtime-confirmed" = a trace URL resolved to this route. That is a
  // lower bound (a trace that visited a screen without crediting an element is
  // invisible here), so the tile says "confirmed", never "all".
  const runtimeRouteIds = new Set(
    routes
      .filter((r) => [...runtimeUrls].some((u) => sameScreen(r.urlPath, u) || sameScreen(r.path, u)))
      .map((r) => r.id),
  );
  const routeRuntime = [...visitedRoutes].filter((id) => runtimeRouteIds.has(id)).length;

  // APIs: recomputed with the same rule coverage.ts uses, then split by the
  // evidence class of whatever credited it.
  const apiByRuntime = new Set<string>();
  const apiByStatic = new Set<string>();
  const apiByMount = new Set<string>();
  for (const e of graph.edges) {
    if (e.type === "TRIGGERS" && covered.has(e.from))
      (runtimeCovered.has(e.from) ? apiByRuntime : apiByStatic).add(e.to);
    if (e.type === "FETCHES_ON_MOUNT") {
      const routeHit = graph.edges.some(
        (r) => r.type === "ROUTE_RENDERS" && r.to === e.from && visitedRoutes.has(r.from),
      );
      if (routeHit) apiByMount.add(e.to);
    }
  }
  const apiRuntime = apiByRuntime.size;
  const apiStatic = report.apis.covered - apiRuntime;

  const tiles: VmTile[] = [
    {
      key: "critical",
      label: "Critical elements",
      pct: report.elements.critical.pct,
      covered: crit.covered,
      total: crit.total,
      runtime: crit.runtime,
      statik: crit.statik,
      runtimeLabel: "runtime-proven",
      statikLabel: "static-only",
      caption: "Addressable, not a design-system primitive, and calls an API / navigates / opens an overlay.",
      note: "Runtime-proven means a recorded run actually touched the element. Static-only means a spec mentions its locator — a skipped test counts.",
    },
    {
      key: "primary",
      label: "Primary elements",
      pct: report.elements.primary.pct,
      covered: prim.covered,
      total: prim.total,
      runtime: prim.runtime,
      statik: prim.statik,
      runtimeLabel: "runtime-proven",
      statikLabel: "static-only",
      caption: "Every addressable element outside components/ui/. The headline denominator.",
      note: "Blocked elements (no reliable locator) are excluded from this denominator — fixing them raises the ceiling, not the score.",
    },
    {
      key: "routes",
      label: "Routes visited",
      pct: report.routes.pct,
      covered: report.routes.covered,
      total: report.routes.total,
      runtime: routeRuntime,
      statik: report.routes.covered - routeRuntime,
      runtimeLabel: "runtime-confirmed",
      statikLabel: "spec source only",
      caption: "A route counts as visited when any corpus navigates to it.",
      note: "Runtime-confirmed is derived from trace URLs recovered off credited elements, so it is a lower bound: a run that opened a screen but touched nothing there is not counted.",
    },
    {
      key: "apis",
      label: "API endpoints",
      pct: report.apis.pct,
      covered: report.apis.covered,
      total: report.apis.total,
      runtime: apiRuntime,
      statik: apiStatic,
      runtimeLabel: "via runtime-proven element",
      statikLabel: "via static / on-mount",
      caption: "Inferred from source, not observed — no network traffic is measured.",
      note: `An endpoint counts when a covered element TRIGGERS it, or a visited route FETCHES_ON_MOUNT it (${apiByMount.size} endpoints reach this page by the on-mount route only).`,
    },
  ];

  // -- panels --------------------------------------------------------------

  const uncoveredCritical = tiers.critical
    .filter((e) => !covered.has(e.id))
    .sort((a, b) => urgency(b) - urgency(a));

  const NO_ROUTE = "\u0000no-route"; // sentinel: cannot collide with a urlPath
  const groupMap = new Map<string, VmGroup>();
  for (const e of uncoveredCritical) {
    const keys = e.hints.routes.length ? e.hints.routes : [NO_ROUTE];
    for (const k of keys) {
      let g = groupMap.get(k);
      if (!g) {
        const route = k === NO_ROUTE ? null : k;
        const rn = route ? routes.find((r) => r.urlPath === route) : undefined;
        groupMap.set(k, (g = { route, guards: rn?.guards ?? [], items: [] }));
      }
      g.items.push(indexOfElement.get(e.id)!);
    }
  }
  const groups = [...groupMap.values()].sort((a, b) => {
    if (!a.route) return 1;
    if (!b.route) return -1;
    return b.items.length - a.items.length || a.route.localeCompare(b.route);
  });

  const blockedIdx = elements
    .filter(isBlocked)
    .sort((a, b) => (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0))
    .map((e) => indexOfElement.get(e.id)!);

  const staticOnlyIdx = elements
    .filter((e) => covered.has(e.id) && !runtimeCovered.has(e.id))
    .sort((a, b) => urgency(b) - urgency(a))
    .map((e) => indexOfElement.get(e.id)!);

  const ambiguous: VmAmbiguous[] = report.ambiguousHits.map((h) => {
    const known: number[] = [];
    const unresolved: string[] = [];
    for (const id of h.candidateElementIds) {
      const i = indexOfElement.get(id);
      if (i === undefined) unresolved.push(id);
      else known.push(i);
    }
    return {
      key: h.key,
      route: h.route,
      corpus: h.corpus,
      count: h.count,
      candidates: known,
      unresolved,
    };
  });

  // -- routes table --------------------------------------------------------

  const vmRoutes: VmRoute[] = routes.map((r) => {
    const mine = elements.filter((e) => e.hints.routes.includes(r.urlPath));
    const cov = mine.filter((e) => covered.has(e.id));
    const rt = cov.filter((e) => runtimeCovered.has(e.id)).length;
    const unc = mine.filter((e) => isCritical(e) && !covered.has(e.id));
    return {
      p: r.urlPath,
      rp: r.path,
      g: r.guards,
      c: r.componentName,
      f: r.file,
      n: r.line,
      tot: mine.length,
      cov: cov.length,
      rt,
      so: cov.length - rt,
      unc: unc.length,
      vis: visitedRoutes.has(r.id) ? (runtimeRouteIds.has(r.id) ? 2 : 1) : 0,
      els: mine.map((e) => indexOfElement.get(e.id)!),
      uncEls: unc.map((e) => indexOfElement.get(e.id)!),
    };
  });
  vmRoutes.sort((a, b) => b.unc - a.unc || b.tot - a.tot || a.p.localeCompare(b.p));

  const appName =
    options.appName ??
    (appNode && appNode.type === "app" ? appNode.label : undefined) ??
    elements[0]?.app ??
    "app";

  return {
    meta: {
      app: appName,
      generatedAt: new Date().toISOString(),
      coverageGeneratedAt: report.generatedAt,
      graphGeneratedAt: graph.generatedAt,
      graphHash: report.graphHash,
      graphHashShort: report.graphHash.slice(0, 12),
      corpus: report.corpus,
      counts: {
        elements: elements.length,
        routes: routes.length,
        apis: apis.length,
        guards: guards.length,
        components: components.length,
      },
      mapHref: options.mapHref ?? "./ui-graph.html",
      mdHref: options.mdHref ?? "./coverage.md",
    },
    tiles,
    panels: {
      uncoveredCritical: groups,
      blocked: blockedIdx,
      staticOnly: staticOnlyIdx,
      ambiguous,
      backlog,
      backlogHint: options.backlogHint ?? "ui-graph-out/qa/qa-backlog.json",
    },
    routes: vmRoutes,
    routesNote:
      "An element reachable from several routes is counted on each of them, so these totals sum to more than the element count.",
    els,
    routelessCount: elements.filter((e) => !e.hints.routes.length).length,
  };
}

// -- styles ----------------------------------------------------------------

/**
 * Every value below is a documented token from the dataviz reference palette.
 * Light is declared on bare `:root`; dark is redeclared twice — once under
 * `prefers-color-scheme` (guarded so an explicit light stamp still wins) and
 * once under `[data-theme="dark"]` so the toggle wins in both directions.
 */
const CSS = `
:root{
  color-scheme:light;
  --plane:#f9f9f7;
  --surface:#fcfcfb;
  --text-1:#0b0b0b;
  --text-2:#52514e;
  --text-3:#898781;
  --grid:#e1e0d9;
  --axis:#c3c2b7;
  --ring:rgba(11,11,11,0.10);
  --ring-strong:rgba(11,11,11,0.22);
  --ev-runtime:#2a78d6;
  --ev-static:#86b6ef;
  --track:#e1e0d9;
  --good:#0ca30c;
  --warning:#fab219;
  --serious:#ec835a;
  --critical:#d03b3b;
  --good-text:#006300;
  --tint:0.10;
  --shadow:0 1px 2px rgba(11,11,11,0.04);
}
@media (prefers-color-scheme:dark){
  :root:where(:not([data-theme="light"])){
    color-scheme:dark;
    --plane:#0d0d0d;
    --surface:#1a1a19;
    --text-1:#ffffff;
    --text-2:#c3c2b7;
    --text-3:#898781;
    --grid:#2c2c2a;
    --axis:#383835;
    --ring:rgba(255,255,255,0.10);
    --ring-strong:rgba(255,255,255,0.22);
    --ev-runtime:#3987e5;
    --ev-static:#1c5cab;
    --track:#2c2c2a;
    --good-text:#0ca30c;
    --tint:0.18;
    --shadow:none;
  }
}
:root[data-theme="dark"]{
  color-scheme:dark;
  --plane:#0d0d0d;
  --surface:#1a1a19;
  --text-1:#ffffff;
  --text-2:#c3c2b7;
  --text-3:#898781;
  --grid:#2c2c2a;
  --axis:#383835;
  --ring:rgba(255,255,255,0.10);
  --ring-strong:rgba(255,255,255,0.22);
  --ev-runtime:#3987e5;
  --ev-static:#1c5cab;
  --track:#2c2c2a;
  --good-text:#0ca30c;
  --tint:0.18;
  --shadow:none;
}

*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;
  background:var(--plane);
  color:var(--text-1);
  font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;
  overflow-x:hidden;
}
code,kbd,.mono{font-family:ui-monospace,SFMono-Regular,"Cascadia Mono",Consolas,"Liberation Mono",monospace}
h1,h2,h3{margin:0;font-weight:600;letter-spacing:-0.01em}
h1{font-size:20px}
h2{font-size:16px}
h3{font-size:14px}
p{margin:0}
a{color:inherit}
button{font:inherit;color:inherit}
.wrap{max-width:1360px;margin:0 auto;padding:20px 24px 64px}
.muted{color:var(--text-2)}
.sec{color:var(--text-2)}
.num{font-variant-numeric:tabular-nums}

/* ---- header ---- */
.head{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;justify-content:space-between;padding-bottom:14px;border-bottom:1px solid var(--grid)}
.head-id{display:flex;flex-direction:column;gap:3px;min-width:0}
.eyebrow{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--text-2)}
.head-meta{display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center;font-size:12px;color:var(--text-2)}
.head-meta b{font-weight:600;color:var(--text-1)}
.theme{display:inline-flex;border:1px solid var(--ring);border-radius:7px;overflow:hidden;background:var(--surface)}
.theme button{background:none;border:0;padding:5px 9px;font-size:11px;cursor:pointer;color:var(--text-2)}
.theme button+button{border-left:1px solid var(--ring)}
.theme button[aria-pressed="true"]{background:var(--grid);color:var(--text-1);font-weight:600}

/* ---- cards ---- */
.card{background:var(--surface);border:1px solid var(--ring);border-radius:10px;box-shadow:var(--shadow)}
section{margin-top:26px}
.sec-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;margin-bottom:10px}
.sec-head p{flex:1 1 320px;min-width:0;font-size:12.5px;color:var(--text-2);max-width:96ch}

/* ---- stat tiles ---- */
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;margin-top:16px}
.tile{padding:14px 16px 15px;display:flex;flex-direction:column;gap:9px}
.tile-label{font-size:12.5px;font-weight:600;color:var(--text-2)}
.tile-val{display:flex;align-items:baseline;gap:9px;flex-wrap:wrap}
.tile-pct{font-size:34px;font-weight:600;line-height:1.05;letter-spacing:-0.02em}
.tile-of{font-size:12.5px;color:var(--text-2)}
.tile-of b{font-weight:600;color:var(--text-1)}
.tile-legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:11.5px;color:var(--text-2)}
.tile-legend span{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.tile-cap{font-size:11.5px;color:var(--text-2);line-height:1.45;border-top:1px solid var(--grid);padding-top:8px}
.tile-cap.def{border-top:0;padding-top:0}
.key{display:inline-block;vertical-align:middle;width:10px;height:10px;border-radius:2px;flex:0 0 auto;box-shadow:inset 0 0 0 1px var(--ring)}
.key-rt{background:var(--ev-runtime)}
.key-so{background:var(--ev-static)}
.key-tk{background:var(--track)}

/* ---- bars ---- */
.bar-hit{padding:8px 0;cursor:default}
.bar{display:flex;gap:2px;height:8px;width:100%;border-radius:0 4px 4px 0;overflow:hidden}
.seg{height:8px;min-width:3px}
.seg-rt{background:var(--ev-runtime)}
.seg-so{background:var(--ev-static)}
.seg-tk{background:var(--track);min-width:0}
.bar-hit:focus-visible{outline:2px solid var(--ev-runtime);outline-offset:3px;border-radius:6px}

/* ---- corpus strip ---- */
.corpus{margin-top:12px;padding:10px 16px;display:flex;flex-wrap:wrap;gap:6px 26px;font-size:12px;color:var(--text-2)}
.corpus b{font-weight:600;color:var(--text-1)}
.corpus .warnline{color:var(--text-2)}

/* ---- chips ---- */
.chip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px 2px 6px;border-radius:999px;font-size:11.5px;line-height:1.6;white-space:nowrap;border:1px solid var(--ring);color:var(--text-1);background:transparent;max-width:100%;min-width:0}
.chip svg{width:12px;height:12px;flex:0 0 auto}
.chip-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.chip-good{background:color-mix(in srgb,var(--good) calc(var(--tint)*100%),var(--surface));border-color:color-mix(in srgb,var(--good) 38%,var(--surface))}
.chip-good svg{color:var(--good)}
.chip-warning{background:color-mix(in srgb,var(--warning) calc(var(--tint)*100%),var(--surface));border-color:color-mix(in srgb,var(--warning) 38%,var(--surface))}
.chip-warning svg{color:var(--warning)}
.chip-serious{background:color-mix(in srgb,var(--serious) calc(var(--tint)*100%),var(--surface));border-color:color-mix(in srgb,var(--serious) 38%,var(--surface))}
.chip-serious svg{color:var(--serious)}
.chip-critical{background:color-mix(in srgb,var(--critical) calc(var(--tint)*100%),var(--surface));border-color:color-mix(in srgb,var(--critical) 38%,var(--surface))}
.chip-critical svg{color:var(--critical)}
.chip-plain{color:var(--text-2);padding-left:8px}
.chip-guard{color:var(--text-2);padding-left:8px;font-family:ui-monospace,SFMono-Regular,"Cascadia Mono",Consolas,monospace;font-size:11px}
.chips{display:flex;flex-wrap:wrap;gap:4px;min-width:0;max-width:100%}
.badge{display:inline-flex;align-items:center;justify-content:center;min-width:26px;padding:1px 7px;border-radius:999px;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;background:var(--grid);color:var(--text-1)}
.badge-0{background:color-mix(in srgb,var(--good) calc(var(--tint)*100%),var(--surface));color:var(--text-1)}

/* ---- panels ---- */
.panels{display:flex;flex-direction:column;gap:10px}
.panel{overflow:hidden}
.panel>summary{list-style:none;cursor:pointer;padding:13px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.panel>summary::-webkit-details-marker{display:none}
.panel>summary:focus-visible{outline:2px solid var(--ev-runtime);outline-offset:-2px}
.panel[open]>summary{border-bottom:1px solid var(--grid)}
.caret{width:12px;height:12px;flex:0 0 auto;color:var(--text-3);transition:transform .12s ease}
details[open]>summary .caret{transform:rotate(90deg)}
.prio{font-size:11px;font-weight:600;color:var(--text-2);font-variant-numeric:tabular-nums;width:14px;flex:0 0 auto}
.panel-title{font-size:14px;font-weight:600}
.panel-why{flex:1 1 320px;min-width:0;font-size:12px;color:var(--text-2)}
.panel-body{padding:14px 16px 16px}
.fixline{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px;font-size:12px;color:var(--text-2)}
.cmd{display:inline-flex;align-items:center;gap:8px;background:var(--plane);border:1px solid var(--ring);border-radius:6px;padding:4px 6px 4px 9px;max-width:100%}
.cmd code{font-size:12px;white-space:pre;overflow-x:auto;min-width:0;color:var(--text-1)}
.empty{display:flex;align-items:center;gap:9px;padding:14px 16px;font-size:13px;color:var(--text-2)}
.empty svg{width:15px;height:15px;color:var(--good);flex:0 0 auto}
.empty.info svg{color:var(--text-2)}

/* ---- tables ----
   table-layout:fixed is load-bearing: with auto layout a single long element
   label steals the row and squeezes the locator column down to a few useless
   characters. Fixed layout honours the declared column widths, and the table
   keeps a min-width so narrow viewports scroll it sideways inside its own
   container instead of crushing the columns. */
.tbl-scroll{overflow-x:auto;max-width:100%}
table{border-collapse:collapse;width:100%;font-size:12.5px;table-layout:fixed;min-width:960px}
table.wide{min-width:1120px}
th{text-align:left;font-weight:600;color:var(--text-2);font-size:11px;letter-spacing:.04em;text-transform:uppercase;padding:0 10px 7px;border-bottom:1px solid var(--axis);vertical-align:bottom;overflow-wrap:break-word}
td{padding:7px 10px;border-bottom:1px solid var(--grid);vertical-align:top;overflow-wrap:break-word}
tr:last-child td{border-bottom:0}
th:first-child,td:first-child{padding-left:0}
th:last-child,td:last-child{padding-right:0}
.t-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
th.t-num{white-space:normal}
.grouprow td{background:transparent;padding-top:16px;border-bottom:1px solid var(--axis)}
.grouprow:first-child td{padding-top:2px}
.g-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.g-path{font-family:ui-monospace,SFMono-Regular,"Cascadia Mono",Consolas,monospace;font-size:12.5px;font-weight:600;overflow-wrap:anywhere;min-width:0}
.ellip{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
td.clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.loc{display:flex;align-items:flex-start;gap:6px;min-width:0}
.loc code{flex:1 1 auto;min-width:0;font-size:11.5px;color:var(--text-1);overflow-wrap:anywhere;word-break:normal;line-height:1.45;display:block}
.loc .copy{margin-left:auto}
.loc-clamp code{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.copy{flex:0 0 auto;border:1px solid var(--ring);background:var(--surface);border-radius:5px;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;color:var(--text-2)}
.copy:hover{border-color:var(--ring-strong);color:var(--text-1)}
.copy:focus-visible{outline:2px solid var(--ev-runtime);outline-offset:1px}
.copy svg{width:12px;height:12px}
.copy.ok{color:var(--good);border-color:color-mix(in srgb,var(--good) 38%,var(--surface))}
.fr{display:inline-flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
.fr i{width:6px;height:6px;border-radius:50%;background:var(--axis);display:inline-block}
.fr.hi i{background:var(--serious)}
.fr.vhi i{background:var(--critical)}
.srcs{font-size:11.5px;color:var(--text-2);line-height:1.5;white-space:pre-line;overflow-wrap:anywhere;min-width:0}
.wraploc{white-space:normal}

/* ---- routes ---- */
.rt-bar{min-width:120px;width:clamp(120px,14vw,190px)}
.exp{border:0;background:none;cursor:pointer;padding:0;display:flex;width:100%;max-width:100%;min-width:0;align-items:center;gap:6px;text-align:left;color:inherit}
.exp:focus-visible{outline:2px solid var(--ev-runtime);outline-offset:2px;border-radius:4px}
.exp>span{min-width:0}
.exp[aria-expanded="true"]>.caret{transform:rotate(90deg)}
.detail td{background:transparent;padding-top:0}
.detail-in{border-left:2px solid var(--grid);padding:2px 0 10px 12px;margin-top:2px}
.dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:3px 14px;font-size:12px;align-items:start}
.dl dt{color:var(--text-2);white-space:nowrap}
.dl dd{margin:0;min-width:0;word-break:break-word;white-space:pre-line}

/* ---- filters ---- */
.filters{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;padding:12px 16px;border-bottom:1px solid var(--grid)}
.field{display:flex;flex-direction:column;gap:4px}
.field label{font-size:11px;color:var(--text-2);letter-spacing:.03em}
.field input,.field select{background:var(--plane);color:var(--text-1);border:1px solid var(--ring);border-radius:6px;padding:6px 8px;font:inherit;font-size:12.5px;min-height:32px}
.field input{min-width:min(280px,60vw)}
.field input:focus-visible,.field select:focus-visible{outline:2px solid var(--ev-runtime);outline-offset:-1px}
.togglefield{flex-direction:row;align-items:center;gap:7px;min-height:32px;padding-bottom:2px}
.togglefield label{font-size:12.5px;color:var(--text-1)}
.togglefield input{min-width:0;width:15px;height:15px;accent-color:var(--ev-runtime)}
.btn{border:1px solid var(--ring);background:var(--surface);border-radius:6px;padding:6px 11px;font-size:12.5px;cursor:pointer;min-height:32px}
.btn:hover{border-color:var(--ring-strong)}
.btn:focus-visible{outline:2px solid var(--ev-runtime);outline-offset:1px}
.tally{display:flex;flex-wrap:wrap;gap:6px 16px;align-items:center;padding:9px 16px;font-size:12px;color:var(--text-2);border-bottom:1px solid var(--grid)}
.tally b{color:var(--text-1);font-weight:600;font-variant-numeric:tabular-nums}
.explorer-body{padding:2px 16px 16px}
.more{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:center;padding:14px 0 2px;font-size:12px;color:var(--text-2)}

/* ---- tooltip ---- */
.tip{position:fixed;z-index:50;pointer-events:none;opacity:0;transition:opacity .08s ease;background:var(--surface);border:1px solid var(--ring-strong);border-radius:8px;box-shadow:0 6px 24px rgba(11,11,11,.16);padding:8px 10px;font-size:12px;max-width:300px}
.tip[data-on="1"]{opacity:1}
.tip-t{font-weight:600;margin-bottom:5px;word-break:break-all}
.tip-r{display:flex;align-items:center;gap:7px;line-height:1.7}
.tip-r i{width:12px;height:3px;border-radius:2px;flex:0 0 auto}
.tip-v{font-weight:600;font-variant-numeric:tabular-nums}
.tip-l{color:var(--text-2)}

/* ---- footer ---- */
.foot{margin-top:34px;padding-top:14px;border-top:1px solid var(--grid);display:flex;flex-wrap:wrap;gap:8px 22px;font-size:12px;color:var(--text-2)}
.foot a{color:var(--text-1);text-decoration:underline;text-underline-offset:2px}

@media (max-width:1000px){
  /* Narrow viewports: rather than make a 7-column table scroll sideways for a
     hundred rows (a scrollbar nobody can reach), drop the two columns whose
     values are still one click away in the row detail. */
  table{min-width:700px}
  table.wide{min-width:860px}
  #ex-table{min-width:720px}
  #ex-table th:nth-child(3),#ex-table td:nth-child(3),
  #ex-table th:nth-child(6),#ex-table td:nth-child(6){display:none}
}
@media (max-width:900px){
  .wrap{padding:16px 16px 48px}
  .tile-pct{font-size:30px}
  .field input{min-width:min(220px,70vw)}
}
@media (prefers-reduced-motion:reduce){
  *{transition:none !important;animation:none !important;scroll-behavior:auto !important}
}
@media print{
  .theme,.copy,.more,.btn,.filters{display:none}
  .card{break-inside:avoid;box-shadow:none}
  .tip{display:none}
}
`;

// -- client script ---------------------------------------------------------

/**
 * Hand-rolled, no framework. Everything renders from the inlined view model,
 * so the JSON is the single source of truth for the page.
 *
 * Note for maintainers: this string is embedded in a TS template literal, so it
 * deliberately uses string concatenation instead of JS template literals.
 */
const SCRIPT = String.raw`
(function(){
"use strict";
var D = window.__QA__;
var SVGNS = "http://www.w3.org/2000/svg";

/* ---------- tiny DOM helpers (textContent only — labels are untrusted) --- */
function ce(tag, cls, text){
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
function icon(id, cls){
  var s = document.createElementNS(SVGNS, "svg");
  if (cls) s.setAttribute("class", cls);
  s.setAttribute("aria-hidden", "true");
  var u = document.createElementNS(SVGNS, "use");
  u.setAttribute("href", "#" + id);
  s.appendChild(u);
  return s;
}
function frag(){ return document.createDocumentFragment(); }
function q(sel){ return document.querySelector(sel); }
function plural(n, one, many){ return n + " " + (n === 1 ? one : many); }
function nf(n){ return Number(n).toLocaleString("en-US"); }

/* ---------- status vocabulary ------------------------------------------- */
var STATUS = [
  { key:"blocked",  cls:"critical", icon:"i-blocked",  label:"Blocked" },
  { key:"uncovered",cls:"serious",  icon:"i-uncov",    label:"Uncovered" },
  { key:"static",   cls:"warning",  icon:"i-static",   label:"Static-only" },
  { key:"runtime",  cls:"good",     icon:"i-runtime",  label:"Runtime-proven" }
];
function statusChip(s){
  var d = STATUS[s];
  var c = ce("span", "chip chip-" + d.cls);
  c.appendChild(icon(d.icon));
  c.appendChild(ce("span", "chip-t", d.label));
  return c;
}
function plainChip(text, title){
  var c = ce("span", "chip chip-plain");
  c.appendChild(ce("span", "chip-t", text));
  c.title = title || text;
  return c;
}
function clamp(s, n){ return s.length > n ? s.slice(0, n - 1) + "…" : s; }

/* ---------- copy ---------------------------------------------------------- */
function copyText(text, btn){
  var done = function(){
    btn.classList.add("ok");
    setTimeout(function(){ btn.classList.remove("ok"); }, 1200);
  };
  if (navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done, function(){ legacy(); });
  } else { legacy(); }
  function legacy(){
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch(e){ /* nothing else to try */ }
    document.body.removeChild(ta);
  }
}
function copyBtn(text, what){
  var b = ce("button", "copy");
  b.type = "button";
  b.title = "Copy " + what;
  b.setAttribute("aria-label", "Copy " + what);
  b.setAttribute("data-copy", "1");
  b.appendChild(icon("i-copy"));
  b.addEventListener("click", function(ev){ ev.stopPropagation(); copyText(text, b); });
  return b;
}
function codeCell(text, what, clamp){
  var w = ce("div", "loc" + (clamp ? " loc-clamp" : ""));
  var c = ce("code", null, text);
  w.appendChild(c);
  w.appendChild(copyBtn(text, what));
  return w;
}

/* ---------- tooltip ------------------------------------------------------- */
var tip = ce("div", "tip");
tip.setAttribute("role", "tooltip");
document.body.appendChild(tip);
function showTip(target, title, rows){
  tip.textContent = "";
  tip.appendChild(ce("div", "tip-t", title));
  for (var i = 0; i < rows.length; i++){
    var r = ce("div", "tip-r");
    var k = ce("i");
    if (rows[i][2]) k.style.background = "var(--" + rows[i][2] + ")";
    else k.style.background = "transparent";
    r.appendChild(k);
    r.appendChild(ce("span", "tip-v", rows[i][1]));
    r.appendChild(ce("span", "tip-l", rows[i][0]));
    tip.appendChild(r);
  }
  tip.setAttribute("data-on", "1");
  place(target);
}
function place(target){
  var r = target.getBoundingClientRect();
  var t = tip.getBoundingClientRect();
  var x = Math.min(Math.max(8, r.left), window.innerWidth - t.width - 8);
  var y = r.top - t.height - 8;
  if (y < 8) y = r.bottom + 8;
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}
function hideTip(){ tip.setAttribute("data-on", "0"); }

/* ---------- bar ----------------------------------------------------------- */
function barEl(runtime, statik, total, title, rtLabel, soLabel){
  var hit = ce("div", "bar-hit");
  hit.tabIndex = 0;
  var covered = runtime + statik;
  hit.setAttribute("role", "img");
  hit.setAttribute("aria-label",
    title + ": " + nf(covered) + " of " + nf(total) + " covered — " +
    nf(runtime) + " " + rtLabel + ", " + nf(statik) + " " + soLabel + ", " +
    nf(Math.max(0, total - covered)) + " uncovered");
  var bar = ce("div", "bar");
  var pr = total ? (runtime / total) * 100 : 0;
  var ps = total ? (statik / total) * 100 : 0;
  if (runtime > 0){
    var a = ce("div", "seg seg-rt");
    a.style.flex = "0 1 " + pr.toFixed(3) + "%";
    bar.appendChild(a);
  }
  if (statik > 0){
    var b = ce("div", "seg seg-so");
    b.style.flex = "0 1 " + ps.toFixed(3) + "%";
    bar.appendChild(b);
  }
  if (total - covered > 0 || covered === 0){
    var c = ce("div", "seg seg-tk");
    c.style.flex = "1 1 auto";
    bar.appendChild(c);
  }
  hit.appendChild(bar);
  var rows = [
    [rtLabel, nf(runtime), "ev-runtime"],
    [soLabel, nf(statik), "ev-static"],
    ["not covered", nf(Math.max(0, total - covered)), "track"]
  ];
  hit.addEventListener("pointerenter", function(){ showTip(hit, title, rows); });
  hit.addEventListener("pointerleave", hideTip);
  hit.addEventListener("focus", function(){ showTip(hit, title, rows); });
  hit.addEventListener("blur", hideTip);
  return hit;
}

/* ---------- header -------------------------------------------------------- */
function shortDate(iso){
  if (!iso) return "—";
  var d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
function renderHead(){
  q("#app-name").textContent = D.meta.app;
  var m = q("#head-meta");
  function item(label, value, mono){
    var s = ce("span");
    s.appendChild(document.createTextNode(label + " "));
    var b = ce("b", mono ? "mono" : null, value);
    s.appendChild(b);
    return s;
  }
  m.appendChild(item("Report", shortDate(D.meta.generatedAt)));
  m.appendChild(item("Coverage run", shortDate(D.meta.coverageGeneratedAt)));
  m.appendChild(item("Graph", D.meta.graphHashShort, true));
  document.title = "QA coverage — " + D.meta.app;
}

/* ---------- theme --------------------------------------------------------- */
function renderTheme(){
  var box = q("#theme");
  var modes = [["auto","Auto"],["light","Light"],["dark","Dark"]];
  var current = "auto";
  try { current = localStorage.getItem("qa-theme") || "auto"; } catch(e){}
  function apply(mode){
    current = mode;
    if (mode === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", mode);
    try { localStorage.setItem("qa-theme", mode); } catch(e){}
    var bs = box.querySelectorAll("button");
    for (var i = 0; i < bs.length; i++)
      bs[i].setAttribute("aria-pressed", bs[i].getAttribute("data-mode") === mode ? "true" : "false");
  }
  for (var i = 0; i < modes.length; i++){
    (function(mode, label){
      var b = ce("button", null, label);
      b.type = "button";
      b.setAttribute("data-mode", mode);
      b.addEventListener("click", function(){ apply(mode); });
      box.appendChild(b);
    })(modes[i][0], modes[i][1]);
  }
  apply(current);
}

/* ---------- scorecard ----------------------------------------------------- */
function renderTiles(){
  var host = q("#tiles");
  for (var i = 0; i < D.tiles.length; i++){
    var t = D.tiles[i];
    var card = ce("div", "card tile");
    card.appendChild(ce("div", "tile-label", t.label));

    var val = ce("div", "tile-val");
    val.appendChild(ce("div", "tile-pct", t.pct + "%"));
    var of = ce("div", "tile-of");
    var strong = ce("b", null, nf(t.covered) + " of " + nf(t.total));
    of.appendChild(strong);
    of.appendChild(document.createTextNode(" covered"));
    val.appendChild(of);
    card.appendChild(val);

    card.appendChild(barEl(t.runtime, t.statik, t.total, t.label, t.runtimeLabel, t.statikLabel));

    var lg = ce("div", "tile-legend");
    lg.appendChild(legendItem("key-rt", nf(t.runtime) + " " + t.runtimeLabel));
    lg.appendChild(legendItem("key-so", nf(t.statik) + " " + t.statikLabel));
    lg.appendChild(legendItem("key-tk", nf(Math.max(0, t.total - t.covered)) + " not covered"));
    card.appendChild(lg);

    if (t.caption) card.appendChild(ce("p", "tile-cap def", t.caption));
    card.appendChild(ce("p", "tile-cap", t.note));
    host.appendChild(card);
  }
}
function legendItem(cls, text){
  var s = ce("span");
  s.appendChild(ce("i", "key " + cls));
  s.appendChild(document.createTextNode(text));
  return s;
}

/* ---------- corpus strip -------------------------------------------------- */
function renderCorpus(){
  var c = D.meta.corpus, host = q("#corpus");
  function item(label, value){
    var s = ce("span");
    s.appendChild(document.createTextNode(label + " "));
    s.appendChild(ce("b", null, value));
    return s;
  }
  host.appendChild(item("Evidence corpus —  TypeScript specs:",
    c.tsSpecFiles ? plural(c.tsSpecFiles, "file", "files") + ", " + nf(c.tsLocators) + " locators" : "none found"));
  host.appendChild(item("Java suite:",
    c.javaFiles ? plural(c.javaFiles, "file", "files") + ", " + nf(c.javaResolved) + "/" + nf(c.javaLocatorSites) +
      " locators resolved (" + c.javaUnresolvedPct + "% unresolved)" : "none found"));
  host.appendChild(item("Runtime traces:",
    c.traceFiles ? plural(c.traceFiles, "file", "files") + ", " + nf(c.traceRows) + " interactions across " +
      plural(c.tracedTests, "test", "tests") : "none — every number below is static-only"));
  host.appendChild(item("Graph:",
    nf(D.meta.counts.elements) + " elements · " + nf(D.meta.counts.routes) + " routes · " +
    nf(D.meta.counts.apis) + " endpoints · " + nf(D.meta.counts.guards) + " guards"));
}

/* ---------- element row bits ---------------------------------------------- */
function routeNames(e){
  if (!e.rt || !e.rt.length) return [];
  var out = [];
  for (var i = 0; i < e.rt.length; i++) out.push(D.routes[e.rt[i]] ? D.routes[e.rt[i]].p : "?");
  return out;
}
function oracleChips(e){
  var box = ce("div", "chips");
  var any = false;
  if (e.a){ box.appendChild(plainChip("api ×" + e.a, (e.ap || []).join("\n"))); any = true; }
  if (e.nv && e.nv.length){ box.appendChild(plainChip("nav → " + clamp(e.nv[0], 24), e.nv.join("\n"))); any = true; }
  if (e.ts){ box.appendChild(plainChip("toast ×" + e.ts)); any = true; }
  if (e.er && e.er.length){ box.appendChild(plainChip("error copy", e.er.join("\n"))); any = true; }
  if (e.op && e.op.length){ box.appendChild(plainChip("opens overlay", e.op.join("\n"))); any = true; }
  if (!any){
    var c = plainChip("no oracle", "The graph models no observable outcome for this element — assert a proxy (disabled state, URL) and raise it.");
    box.appendChild(c);
  }
  return box;
}
function fragCell(score){
  var cls = score >= 45 ? "fr vhi" : score >= 25 ? "fr hi" : "fr";
  var s = ce("span", cls);
  s.appendChild(ce("i"));
  s.appendChild(document.createTextNode(String(score)));
  return s;
}
function fileRef(e){
  var s = ce("span", "mono", e.f + ":" + e.n);
  s.style.fontSize = "11.5px";
  return s;
}

/* Detail block shared by the explorer and the route table. */
function elementDetail(e){
  var box = ce("div", "detail-in");
  var dl = ce("dl", "dl");
  function row(term, node){
    dl.appendChild(ce("dt", null, term));
    var dd = ce("dd");
    if (typeof node === "string") dd.textContent = node;
    else dd.appendChild(node);
    dl.appendChild(dd);
  }
  row("kind / role", e.k + (e.r ? " / " + e.r : ""));
  row("evidence", (e.og && e.og.length) ? e.og.join(" + ") : "no corpus references this element");
  row("source", fileRef(e));
  var idw = ce("div", "loc");
  var idc = ce("code", null, e.id);
  idw.appendChild(idc);
  idw.appendChild(copyBtn(e.id, "graph node id"));
  row("node id", idw);
  if (e.lo) row("locator", codeCell(e.lo, "locator", false));
  if (e.fb) row("fallback", codeCell(e.fb, "fallback locator", false));
  var rn = routeNames(e);
  row("routes", rn.length ? rn.join(", ") : "not reachable from any route");
  if (e.pc && e.pc.length) row("preconditions", e.pc.join("  →  "));
  if (e.se && e.se.length) row("settle on", e.se.join(" · "));
  if (e.ap && e.ap.length) row("calls", e.ap.join(", "));
  if (e.op && e.op.length) row("opens", e.op.join(", "));
  if (e.nv && e.nv.length) row("navigates to", e.nv.join(", "));
  if (e.er && e.er.length) row("error copy", e.er.join(" · "));
  if (e.em && e.em.length) row("empty copy", e.em.join(" · "));
  if (e.fr && e.fr.length) row("fragility " + e.fg, e.fr.join("; "));
  if (e.ti) row("suggested testid", codeCell(e.ti, "suggested test id", false));
  if (e.sr && e.sr.length) row("covered by", e.sr.join("\n"));
  if (e.ur && e.ur.length) row("seen on", e.ur.join(", "));
  var flags = [];
  if (e.sm) flags.push("strict-mode collision risk");
  if (e.bo) flags.push("only exists after an overlay opens");
  if (e.jo) flags.push("evidence is Java-suite only (regex-parsed, 28% of sites unresolved)");
  if (flags.length) row("watch out", flags.join(" · "));
  box.appendChild(dl);
  return box;
}

/* An expandable <tr> pair: summary row + detail row. */
function expandableRow(tbody, cells, e, colspan){
  var tr = ce("tr");
  for (var i = 0; i < cells.length; i++){
    var td = ce("td", cells[i].cls || null);
    if (cells[i].node) td.appendChild(cells[i].node);
    else td.textContent = cells[i].text === undefined ? "" : cells[i].text;
    if (cells[i].title) td.title = cells[i].title;
    tr.appendChild(td);
  }
  tbody.appendChild(tr);
  var detail = null;
  var btn = tr.querySelector("[data-exp]");
  if (btn){
    btn.addEventListener("click", function(){
      var open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", open ? "false" : "true");
      if (open){ if (detail) detail.style.display = "none"; return; }
      if (!detail){
        detail = ce("tr", "detail");
        var td = ce("td");
        td.colSpan = colspan;
        td.appendChild(elementDetail(e));
        detail.appendChild(td);
        tr.parentNode.insertBefore(detail, tr.nextSibling);
      } else detail.style.display = "";
    });
  }
  return tr;
}
function expandBtn(label){
  var b = ce("button", "exp");
  b.type = "button";
  b.setAttribute("data-exp", "1");
  b.setAttribute("aria-expanded", "false");
  b.appendChild(icon("i-caret", "caret"));
  b.appendChild(ce("span", "ellip", label));
  return b;
}

/* ---------- panels -------------------------------------------------------- */
function panelShell(host, opts){
  var d = ce("details", "card panel");
  if (opts.open) d.setAttribute("open", "");
  var s = ce("summary");
  s.appendChild(icon("i-caret", "caret"));
  s.appendChild(ce("span", "prio", opts.prio));
  s.appendChild(ce("span", "panel-title", opts.title));
  var badge = ce("span", "badge" + (opts.count === 0 ? " badge-0" : ""),
    opts.count === null ? "—" : nf(opts.count));
  s.appendChild(badge);
  s.appendChild(ce("span", "panel-why", opts.why));
  d.appendChild(s);
  var body = ce("div", "panel-body");
  d.appendChild(body);
  host.appendChild(d);
  return body;
}
function fixLine(body, lead, cmd){
  var f = ce("div", "fixline");
  f.appendChild(ce("span", null, lead));
  if (cmd){
    var box = ce("span", "cmd");
    box.appendChild(ce("code", null, cmd));
    box.appendChild(copyBtn(cmd, "command"));
    f.appendChild(box);
  }
  body.appendChild(f);
}
function nothingNeeded(body, text){
  var e = ce("div", "empty");
  e.appendChild(icon("i-runtime"));
  e.appendChild(ce("span", null, text));
  body.appendChild(e);
}
function tableShell(body, headers, wide){
  var scroll = ce("div", "tbl-scroll");
  var t = ce("table", wide ? "wide" : null);
  var thead = ce("thead");
  var htr = ce("tr");
  for (var i = 0; i < headers.length; i++){
    var th = ce("th", headers[i].cls || null, headers[i].t);
    if (headers[i].w) th.style.width = headers[i].w;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  t.appendChild(thead);
  var tb = ce("tbody");
  t.appendChild(tb);
  scroll.appendChild(t);
  body.appendChild(scroll);
  return tb;
}
function showMore(body, total, shown, render){
  if (shown >= total) return;
  var wrap = ce("div", "more");
  wrap.appendChild(ce("span", null, "Showing " + nf(shown) + " of " + nf(total)));
  var b = ce("button", "btn", "Show all " + nf(total));
  b.type = "button";
  b.addEventListener("click", function(){ wrap.remove(); render(total); });
  wrap.appendChild(b);
  body.appendChild(wrap);
}

function renderPanels(){
  var host = q("#panels");
  var P = D.panels;

  /* a. uncovered critical, grouped by route ------------------------------- */
  // Count DISTINCT elements: one element reachable from several routes appears
  // in several groups, so summing group sizes would overstate the work.
  var seenUC = {}, totalUC = 0, groupedUC = 0;
  for (var i = 0; i < P.uncoveredCritical.length; i++){
    var it = P.uncoveredCritical[i].items;
    groupedUC += it.length;
    for (var j = 0; j < it.length; j++)
      if (!seenUC[it[j]]){ seenUC[it[j]] = 1; totalUC++; }
  }
  var bodyA = panelShell(host, {
    prio: "1", open: true, count: totalUC,
    title: "Uncovered critical elements",
    why: "These call an API, navigate, or open an overlay — a regression here is user-visible and nothing is watching."
  });
  if (!totalUC) nothingNeeded(bodyA, "Every critical element has coverage. Next lever: promote static-only evidence to runtime-proven.");
  else {
    fixLine(bodyA, "Fix: copy the locator, write the spec, then re-measure with", "npm run ui:coverage");
    if (groupedUC > totalUC)
      bodyA.appendChild(ce("p", "tile-cap", nf(totalUC) + " distinct elements, listed " + nf(groupedUC) +
        " times below — an element reachable from several routes appears under each of them."));
    for (var gi = 0; gi < P.uncoveredCritical.length; gi++) renderUCGroup(bodyA, P.uncoveredCritical[gi], gi < 3);
  }

  /* b. blocked ------------------------------------------------------------- */
  var bodyB = panelShell(host, {
    prio: "2", count: P.blocked.length,
    title: "Blocked — needs a data-testid",
    why: "No stable locator exists, so no test can address them. They are excluded from every tier, which quietly caps the ceiling."
  });
  if (!P.blocked.length) nothingNeeded(bodyB, "Every element has a usable locator.");
  else {
    fixLine(bodyB, "Fix: generate the ids, rescan, re-measure —", "npm run ui:testids -- --write && npm run ui:graph && npm run ui:coverage");
    renderBlocked(bodyB, P.blocked);
  }

  /* c. static-only --------------------------------------------------------- */
  var bodyC = panelShell(host, {
    prio: "3", count: P.staticOnly.length,
    title: "Static-only coverage — never actually run",
    why: "A spec mentions the locator, but no recorded run ever touched it. A skipped test or a dead page-object method counts as coverage here."
  });
  if (!P.staticOnly.length) nothingNeeded(bodyC, "Every covered element is runtime-proven.");
  else {
    fixLine(bodyC, "Fix: run the suite against the QA host (tracing is on by default; UI_TRACE=0 disables it), then", "npx playwright test && npm run ui:coverage");
    renderStaticOnly(bodyC, P.staticOnly);
  }

  /* d. ambiguous ----------------------------------------------------------- */
  var bodyD = panelShell(host, {
    prio: "4", count: P.ambiguous.length,
    title: "Ambiguous locator keys — credited to nobody",
    why: "One key matches several elements in the same route bucket, so the join credits none of them. Your test may still pass while measuring nothing."
  });
  if (!P.ambiguous.length) nothingNeeded(bodyD, "Every locator key resolves to exactly one element.");
  else {
    fixLine(bodyD, "Fix: scope the locator to its container, or give the colliding elements ids with", "npm run ui:testids -- --write");
    renderAmbiguous(bodyD, P.ambiguous);
  }

  /* e. backlog ------------------------------------------------------------- */
  var bl = P.backlog;
  var bodyE = panelShell(host, {
    prio: "5", count: bl ? bl.targets.length : null,
    title: "Backlog targets",
    why: "Ranked work orders from the backlog generator — each one is a self-contained packet for a test designer."
  });
  if (!bl){
    var e = ce("div", "empty info");
    e.appendChild(icon("i-info"));
    var span = ce("span");
    span.appendChild(document.createTextNode("No backlog found at "));
    span.appendChild(ce("code", "mono", D.panels.backlogHint));
    span.appendChild(document.createTextNode(". Generate one to get ranked, self-contained packets:"));
    e.appendChild(span);
    bodyE.appendChild(e);
    fixLine(bodyE, "", "npm run ui:backlog");
  } else if (!bl.targets.length){
    nothingNeeded(bodyE, "The backlog is empty — nothing is queued for a test designer.");
  } else {
    if (bl.stale){
      var warn = ce("div", "fixline");
      warn.appendChild(iconChip("warning", "i-static", "Stale"));
      warn.appendChild(ce("span", null, "The backlog was built against a different graph hash — regenerate before handing packets out."));
      bodyE.appendChild(warn);
    }
    var sum = [];
    var laneKeys = Object.keys(bl.lanes);
    for (var li = 0; li < laneKeys.length; li++) sum.push(nf(bl.lanes[laneKeys[li]]) + " " + laneKeys[li]);
    var blKeys = Object.keys(bl.blocked);
    for (var bi = 0; bi < blKeys.length; bi++)
      if (bl.blocked[blKeys[bi]]) sum.push(nf(bl.blocked[blKeys[bi]]) + " held back: " + blKeys[bi]);
    if (sum.length) bodyE.appendChild(ce("p", "tile-cap", sum.join("  ·  ")));
    for (var wi = 0; wi < bl.warnings.length; wi++){
      var wl = ce("div", "fixline");
      wl.appendChild(iconChip("warning", "i-static", "note"));
      wl.appendChild(ce("span", null, bl.warnings[wi]));
      bodyE.appendChild(wl);
    }
    renderBacklog(bodyE, bl.targets);
  }
}

function renderUCGroup(body, g, open){
  var d = ce("details");
  d.style.borderTop = "1px solid var(--grid)";
  if (open) d.setAttribute("open", "");
  var s = ce("summary");
  s.style.cssText = "list-style:none;cursor:pointer;padding:9px 0;display:flex;flex-wrap:wrap;align-items:center;gap:9px";
  s.appendChild(icon("i-caret", "caret"));
  var path = ce("span", "g-path", g.route || "Not reachable from any route");
  s.appendChild(path);
  s.appendChild(ce("span", "badge", nf(g.items.length)));
  for (var i = 0; i < g.guards.length; i++) s.appendChild(plainChip(g.guards[i], "route guard"));
  if (!g.route) s.appendChild(plainChip("no entry URL", "The scanner found no route rendering this element — a test needs a precondition path, not a URL."));
  d.appendChild(s);
  var box = ce("div");
  box.style.padding = "2px 0 12px";
  d.appendChild(box);
  var tb = tableShell(box, [
    { t: "Element", w: "24%" },
    { t: "Best locator", w: "36%" },
    { t: "Oracles", w: "31%" },
    { t: "Fragility", w: "9%", cls: "t-num" }
  ]);
  for (var j = 0; j < g.items.length; j++){
    var e = D.els[g.items[j]];
    expandableRow(tb, [
      { node: expandBtn(e.l), title: e.l },
      { node: e.lo ? codeCell(e.lo, "locator", true) : ce("span", "muted", "— none —") },
      { node: oracleChips(e) },
      { node: fragCell(e.fg), cls: "t-num" }
    ], e, 4);
  }
  body.appendChild(d);
}

function renderBlocked(body, list){
  var tb = tableShell(body, [
    { t: "Element", w: "17%" },
    { t: "Source", w: "29%" },
    { t: "Suggested testid", w: "24%" },
    { t: "Why blocked", w: "30%" }
  ]);
  var shown = 0;
  function render(limit){
    for (; shown < Math.min(limit, list.length); shown++){
      var e = D.els[list[shown]];
      expandableRow(tb, [
        { node: expandBtn(e.l), title: e.l },
        { node: fileRef(e), cls: "clip", title: e.f + ":" + e.n },
        { node: e.ti ? codeCell(e.ti, "suggested test id", true) : ce("span", "muted", "—") },
        { text: (e.fr && e.fr.length) ? e.fr.join("; ") : "no reliable locator" }
      ], e, 4);
    }
  }
  render(40);
  showMore(body, list.length, Math.min(40, list.length), function(n){ render(n); });
}

function renderStaticOnly(body, list){
  var tb = tableShell(body, [
    { t: "Element", w: "22%" },
    { t: "Route(s)", w: "20%" },
    { t: "Claimed by these spec sources", w: "42%" },
    { t: "Status", w: "16%" }
  ]);
  var shown = 0;
  function render(limit){
    for (; shown < Math.min(limit, list.length); shown++){
      var e = D.els[list[shown]];
      var rn = routeNames(e);
      var srcs = ce("div", "srcs", (e.sr || []).join("\n"));
      expandableRow(tb, [
        { node: expandBtn(e.l), title: e.l },
        { text: rn.length ? rn.join(", ") : "—", cls: "clip", title: rn.join("\n") },
        { node: srcs },
        { node: statusChip(e.s) }
      ], e, 4);
    }
  }
  render(40);
  showMore(body, list.length, Math.min(40, list.length), function(n){ render(n); });
}

function renderAmbiguous(body, list){
  var tb = tableShell(body, [
    { t: "Locator key", w: "30%" },
    { t: "Route", w: "24%" },
    { t: "Corpus", w: "10%" },
    { t: "Hits", w: "8%", cls: "t-num" },
    { t: "Credits nobody among", w: "16%", cls: "t-num" },
    { t: "", w: "12%" }
  ]);
  for (var i = 0; i < list.length; i++) (function(a){
    var tr = ce("tr");
    var td0 = ce("td");
    td0.appendChild(codeCell(a.key, "locator key", true));
    tr.appendChild(td0);
    tr.appendChild(ce("td", null, a.route || "any route (globally ambiguous)"));
    tr.appendChild(ce("td", null, a.corpus));
    tr.appendChild(ce("td", "t-num", nf(a.count)));
    var n = a.candidates.length + a.unresolved.length;
    tr.appendChild(ce("td", "t-num", nf(n) + " elements"));
    var td5 = ce("td");
    var btn = expandBtn("candidates");
    td5.appendChild(btn);
    tr.appendChild(td5);
    tb.appendChild(tr);
    var detail = null;
    btn.addEventListener("click", function(){
      var open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", open ? "false" : "true");
      if (open){ if (detail) detail.style.display = "none"; return; }
      if (!detail){
        detail = ce("tr", "detail");
        var td = ce("td");
        td.colSpan = 6;
        var box = ce("div", "detail-in");
        for (var k = 0; k < a.candidates.length; k++){
          var e = D.els[a.candidates[k]];
          var line = ce("div");
          line.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:2px 0";
          line.appendChild(statusChip(e.s));
          line.appendChild(ce("span", null, e.l));
          line.appendChild(fileRef(e));
          box.appendChild(line);
        }
        for (var u = 0; u < a.unresolved.length; u++)
          box.appendChild(ce("div", "muted mono", a.unresolved[u] + " (not in this graph — stale report?)"));
        td.appendChild(box);
        detail.appendChild(td);
        tr.parentNode.insertBefore(detail, tr.nextSibling);
      } else detail.style.display = "";
    });
  })(list[i]);
}

function renderBacklog(body, targets){
  var tb = tableShell(body, [
    { t: "Rank", w: "6%", cls: "t-num" },
    { t: "Target", w: "24%" },
    { t: "Lane", w: "10%" },
    { t: "Tier", w: "8%" },
    { t: "Route", w: "16%" },
    { t: "Elements", w: "8%", cls: "t-num" },
    { t: "Why it ranked", w: "28%" }
  ], true);
  var shown = 0;
  function render(limit){
    for (; shown < Math.min(limit, targets.length); shown++) row(targets[shown]);
  }
  render(25);
  showMore(body, targets.length, Math.min(25, targets.length), function(n){ render(n); });

  function row(t){
    var tr = ce("tr");
    tr.appendChild(ce("td", "t-num", nf(t.rank)));
    var td1 = ce("td");
    td1.appendChild(ce("code", "mono", t.id));
    if (t.specFile) td1.appendChild(ce("div", "srcs", "→ " + t.specFile));
    tr.appendChild(td1);
    var td2 = ce("td");
    td2.appendChild(plainChip(t.lane));
    tr.appendChild(td2);
    tr.appendChild(ce("td", null, t.tier));
    tr.appendChild(ce("td", null, t.route || "—"));
    tr.appendChild(ce("td", "t-num", nf(t.elementCount)));
    var td6 = ce("td");
    var chips = ce("div", "chips");
    for (var r = 0; r < t.rankReasons.length; r++) chips.appendChild(plainChip(t.rankReasons[r]));
    for (var b = 0; b < t.blockedBy.length; b++)
      chips.appendChild(iconChip("critical", "i-blocked", clamp("blocked: " + t.blockedBy[b], 34), t.blockedBy[b]));
    td6.appendChild(chips);
    tr.appendChild(td6);
    tb.appendChild(tr);
  }
}

/* ---------- routes table --------------------------------------------------- */
function renderRoutes(){
  var body = q("#routes-body");
  var tb = tableShell(body, [
    { t: "Route", w: "25%" },
    { t: "Guards", w: "15%" },
    { t: "Element coverage", w: "16%" },
    { t: "Covered", w: "10%", cls: "t-num" },
    { t: "Uncovered critical", w: "13%", cls: "t-num" },
    { t: "Visited", w: "21%" }
  ], true);
  for (var i = 0; i < D.routes.length; i++) (function(r){
    var tr = ce("tr");

    var td0 = ce("td");
    var btn = expandBtn(r.p);
    // Route identity is the row's key — wrap it rather than truncate it.
    btn.querySelector("span").className = "g-path";
    td0.appendChild(btn);
    tr.appendChild(td0);

    var td1 = ce("td");
    var gc = ce("div", "chips");
    if (r.g.length) for (var k = 0; k < r.g.length; k++) gc.appendChild(plainChip(r.g[k], "route guard"));
    else gc.appendChild(ce("span", "muted", "none"));
    td1.appendChild(gc);
    tr.appendChild(td1);

    var td2 = ce("td", "rt-bar");
    td2.appendChild(barEl(r.rt, r.so, r.tot, r.p, "runtime-proven", "static-only"));
    tr.appendChild(td2);

    var td3 = ce("td", "t-num");
    td3.appendChild(ce("span", null, nf(r.cov) + " / " + nf(r.tot)));
    tr.appendChild(td3);

    var td4 = ce("td", "t-num");
    td4.appendChild(iconChip(r.unc > 0 ? "serious" : "good", r.unc > 0 ? "i-uncov" : "i-runtime",
      nf(r.unc), nf(r.unc) + " uncovered critical elements on " + r.p));
    tr.appendChild(td4);

    var td5 = ce("td");
    td5.appendChild(visitChip(r.vis));
    tr.appendChild(td5);

    tb.appendChild(tr);

    var detail = null;
    btn.addEventListener("click", function(){
      var open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", open ? "false" : "true");
      if (open){ if (detail) detail.style.display = "none"; return; }
      if (!detail){
        detail = ce("tr", "detail");
        var td = ce("td");
        td.colSpan = 6;
        td.appendChild(routeDetail(r));
        detail.appendChild(td);
        tr.parentNode.insertBefore(detail, tr.nextSibling);
      } else detail.style.display = "";
    });
  })(D.routes[i]);
}
function iconChip(cls, ico, label, title){
  var c = ce("span", "chip chip-" + cls);
  c.appendChild(icon(ico));
  c.appendChild(ce("span", "chip-t", label));
  if (title){ c.title = title; c.setAttribute("aria-label", title); }
  return c;
}
function visitChip(v){
  if (v === 2) return iconChip("good", "i-runtime", "Runtime-confirmed",
    "A recorded trace URL resolved to this route.");
  if (v === 1) return iconChip("warning", "i-static", "Spec source only",
    "A spec navigates here, but no recorded run confirms it.");
  return iconChip("serious", "i-uncov", "Never visited",
    "No corpus navigates to this route.");
}
function routeDetail(r){
  var box = ce("div", "detail-in");
  var meta = ce("div", "srcs");
  meta.textContent =
    "router path " + r.rp + "  ·  component " + (r.c || "—") +
    (r.f ? "  ·  " + r.f + ":" + r.n : "");
  box.appendChild(meta);
  if (r.uncEls.length){
    var h = ce("h3");
    h.style.cssText = "margin:10px 0 4px;font-size:12px;color:var(--text-2)";
    h.textContent = "Uncovered critical on this route (" + r.uncEls.length + ")";
    box.appendChild(h);
    var tb = tableShell(box, [
      { t: "Element", w: "27%" },
      { t: "Best locator", w: "41%" },
      { t: "Oracles", w: "32%" }
    ]);
    for (var i = 0; i < r.uncEls.length; i++){
      var e = D.els[r.uncEls[i]];
      expandableRow(tb, [
        { node: expandBtn(e.l), title: e.l },
        { node: e.lo ? codeCell(e.lo, "locator", true) : ce("span", "muted", "— none —") },
        { node: oracleChips(e) }
      ], e, 3);
    }
  } else {
    var ok = ce("div", "empty");
    ok.style.padding = "10px 0";
    ok.appendChild(icon("i-runtime"));
    ok.appendChild(ce("span", null, "No uncovered critical elements on this route."));
    box.appendChild(ok);
  }
  var more = ce("div", "more");
  more.style.justifyContent = "flex-start";
  more.appendChild(ce("span", null, nf(r.tot) + " elements on this route in total."));
  var b = ce("button", "btn", "Open in the element explorer");
  b.type = "button";
  b.addEventListener("click", function(){
    var input = q("#f-search");
    input.value = r.p;
    q("#f-status").value = "any";
    q("#f-tier").value = "any";
    applyFilters();
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    q("#explorer").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    input.focus();
  });
  more.appendChild(b);
  box.appendChild(more);
  return box;
}

/* ---------- element explorer ----------------------------------------------- */
var PAGE = 100;
var state = { rows: [], shown: 0 };

function effStatus(e, excludeJava){
  if (excludeJava && e.jo && e.s > 1) return 1;
  return e.s;
}
function applyFilters(){
  var qs = q("#f-search").value.trim().toLowerCase();
  var tier = q("#f-tier").value;
  var st = q("#f-status").value;
  var excl = q("#f-java").checked;
  var tierMask = tier === "critical" ? 8 : tier === "primary" ? 4 : tier === "addressable" ? 2 : tier === "reachable" ? 1 : 0;
  var rows = [];
  var tally = [0, 0, 0, 0];
  for (var i = 0; i < D.els.length; i++){
    var e = D.els[i];
    if (tierMask && !(e.t & tierMask)) continue;
    var s = effStatus(e, excl);
    if (st !== "any" && String(s) !== st) continue;
    if (qs){
      var hay = e.l + " " + e.f + " " + e.k + " " + (e.r || "") + " " + (e.lo || "") + " " + routeNames(e).join(" ") + " " + e.id;
      if (hay.toLowerCase().indexOf(qs) === -1) continue;
    }
    rows.push({ i: i, s: s });
    tally[s]++;
  }
  state.rows = rows;
  state.shown = 0;
  q("#ex-tbody").textContent = "";
  renderTally(tally, rows.length, excl);
  renderMore(PAGE);
}
function renderTally(tally, total, excl){
  var host = q("#tally");
  host.textContent = "";
  function part(label, n){
    var s = ce("span");
    s.appendChild(ce("b", null, nf(n)));
    s.appendChild(document.createTextNode(" " + label));
    return s;
  }
  var head = ce("span");
  head.appendChild(ce("b", null, nf(total)));
  head.appendChild(document.createTextNode(" of " + nf(D.els.length) + " elements match"));
  host.appendChild(head);
  host.appendChild(part("runtime-proven", tally[3]));
  host.appendChild(part("static-only", tally[2]));
  host.appendChild(part("uncovered", tally[1]));
  host.appendChild(part("blocked", tally[0]));
  if (excl)
    host.appendChild(iconChip("warning", "i-static", "Java-only evidence demoted to uncovered",
      "The Java corpus is regex-parsed and 28% of its locator call sites do not resolve — this view treats it as no evidence at all."));
}
function renderMore(count){
  var tb = q("#ex-tbody");
  var f = frag();
  var end = Math.min(state.shown + count, state.rows.length);
  for (var i = state.shown; i < end; i++){
    var row = state.rows[i];
    var e = D.els[row.i];
    var rn = routeNames(e);
    var tmp = ce("tbody");
    expandableRow(tmp, [
      { node: expandBtn(e.l), title: e.l },
      { text: rn.length ? (rn.length > 1 ? rn[0] + "  +" + (rn.length - 1) : rn[0]) : "—", cls: "clip", title: rn.join("\n") },
      { text: e.k + (e.r ? " / " + e.r : "") },
      { node: e.lo ? codeCell(e.lo, "locator", true) : ce("span", "muted", "— none —") },
      { node: statusChip(row.s) },
      { text: (e.og && e.og.length) ? e.og.join(" + ") : "—" },
      { node: fragCell(e.fg), cls: "t-num" }
    ], e, 7);
    while (tmp.firstChild) f.appendChild(tmp.firstChild);
  }
  state.shown = end;
  tb.appendChild(f);
  var foot = q("#ex-more");
  foot.textContent = "";
  if (state.shown < state.rows.length){
    foot.appendChild(ce("span", null, "Showing " + nf(state.shown) + " of " + nf(state.rows.length)));
    var b = ce("button", "btn", "Show " + nf(Math.min(PAGE * 2, state.rows.length - state.shown)) + " more");
    b.type = "button";
    b.addEventListener("click", function(){ renderMore(PAGE * 2); });
    foot.appendChild(b);
    var all = ce("button", "btn", "Show all " + nf(state.rows.length));
    all.type = "button";
    all.addEventListener("click", function(){ renderMore(state.rows.length); });
    foot.appendChild(all);
  } else if (state.rows.length === 0){
    foot.appendChild(ce("span", "muted", "No element matches these filters."));
  } else {
    foot.appendChild(ce("span", "muted", "All " + nf(state.rows.length) + " matching elements shown."));
  }
}
function renderExplorer(){
  tableShellInto(q("#ex-table"), [
    { t: "Element", w: "17%" },
    { t: "Route", w: "20%" },
    { t: "Kind / role", w: "9%" },
    { t: "Best locator", w: "29%" },
    { t: "Status", w: "11%" },
    { t: "Evidence", w: "8%" },
    { t: "Fragility", w: "6%", cls: "t-num" }
  ]);
  var debounce = null;
  q("#f-search").addEventListener("input", function(){
    clearTimeout(debounce);
    debounce = setTimeout(applyFilters, 120);
  });
  q("#f-tier").addEventListener("change", applyFilters);
  q("#f-status").addEventListener("change", applyFilters);
  q("#f-java").addEventListener("change", applyFilters);
  q("#f-reset").addEventListener("click", function(){
    q("#f-search").value = "";
    q("#f-tier").value = "any";
    q("#f-status").value = "any";
    q("#f-java").checked = false;
    applyFilters();
  });
  applyFilters();
}
function tableShellInto(table, headers){
  var thead = ce("thead");
  var htr = ce("tr");
  for (var i = 0; i < headers.length; i++){
    var th = ce("th", headers[i].cls || null, headers[i].t);
    if (headers[i].w) th.style.width = headers[i].w;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);
  var tb = ce("tbody");
  tb.id = "ex-tbody";
  table.appendChild(tb);
}

/* ---------- footer --------------------------------------------------------- */
function renderFoot(){
  var f = q("#foot");
  var a = ce("a", null, "ui-graph.html — the map view");
  a.href = D.meta.mapHref;
  var b = ce("a", null, "coverage.md — the plain-text report");
  b.href = D.meta.mdHref;
  var lead = ce("span", null, "Secondary views:");
  f.appendChild(lead);
  f.appendChild(a);
  f.appendChild(b);
  f.appendChild(ce("span", "muted", "Graph " + D.meta.graphHash.slice(0, 16) + " · scanned " + shortDate(D.meta.graphGeneratedAt)));
}

/* ---------- boot ----------------------------------------------------------- */
renderHead();
renderTheme();
renderTiles();
renderCorpus();
renderPanels();
renderRoutes();
renderExplorer();
renderFoot();
window.addEventListener("scroll", hideTip, { passive: true });

/* Printing a collapsed <details> prints nothing useful — open everything for
   the print run, then put it back exactly as the reader had it. */
var printMemo = null;
window.addEventListener("beforeprint", function(){
  var all = document.querySelectorAll("details");
  printMemo = [];
  for (var i = 0; i < all.length; i++){
    printMemo.push(all[i].hasAttribute("open"));
    all[i].setAttribute("open", "");
  }
});
window.addEventListener("afterprint", function(){
  if (!printMemo) return;
  var all = document.querySelectorAll("details");
  for (var i = 0; i < all.length; i++)
    if (!printMemo[i]) all[i].removeAttribute("open");
  printMemo = null;
});
})();
`;

// -- html shell ------------------------------------------------------------

const ICONS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
<symbol id="i-runtime" viewBox="0 0 16 16"><path d="M2.6 8.4l3.4 3.4 7.4-7.9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-static" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 2.4a5.6 5.6 0 000 11.2z" fill="currentColor"/></symbol>
<symbol id="i-uncov" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="2"/></symbol>
<symbol id="i-blocked" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4.2 11.8L11.8 4.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>
<symbol id="i-info" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 7.2v4M8 4.6v.9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
<symbol id="i-caret" viewBox="0 0 16 16"><path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-copy" viewBox="0 0 16 16"><rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10.8 5.2V4a1.6 1.6 0 00-1.6-1.6H4a1.6 1.6 0 00-1.6 1.6v5.2A1.6 1.6 0 004 10.8h1.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></symbol>
</defs></svg>`;

const TEMPLATE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>QA coverage — __APP__</title>
<style>__CSS__</style>
</head>
<body>
${ICONS}
<div class="wrap">

  <header class="head">
    <div class="head-id">
      <span class="eyebrow">QA coverage report</span>
      <h1 id="app-name">__APP__</h1>
      <div class="head-meta" id="head-meta"></div>
    </div>
    <div class="theme" id="theme" role="group" aria-label="Colour theme"></div>
  </header>

  <noscript><p style="margin-top:16px">This report renders its tables from an inlined JSON payload and needs JavaScript. The plain-text equivalent is <code>coverage.md</code>.</p></noscript>

  <section aria-labelledby="h-score">
    <div class="sec-head">
      <h2 id="h-score">Scorecard</h2>
      <p>Runtime-proven is the real number: a recorded run touched the element. Static-only means a spec file mentions its locator and nothing more.</p>
    </div>
    <div class="tiles" id="tiles"></div>
    <div class="card corpus" id="corpus"></div>
  </section>

  <section aria-labelledby="h-action">
    <div class="sec-head">
      <h2 id="h-action">Action required</h2>
      <p>Ordered by what buys the most coverage per hour. Every panel carries the command that fixes it.</p>
    </div>
    <div class="panels" id="panels"></div>
  </section>

  <section aria-labelledby="h-routes">
    <div class="sec-head">
      <h2 id="h-routes">Routes</h2>
      <p>__ROUTES_NOTE__</p>
    </div>
    <div class="card" style="padding:14px 16px 16px" id="routes-body"></div>
  </section>

  <section aria-labelledby="h-explorer" id="explorer">
    <div class="sec-head">
      <h2 id="h-explorer">Element explorer</h2>
      <p>Every interactive element the scanner found. The filters below scope this table only — the scorecard above always shows the whole app.</p>
    </div>
    <div class="card">
      <div class="filters" role="group" aria-label="Element filters">
        <div class="field">
          <label for="f-search">Search label, file, locator, route</label>
          <input id="f-search" type="search" placeholder="e.g. /admin/users, Save, getByTestId" autocomplete="off">
        </div>
        <div class="field">
          <label for="f-tier">Tier</label>
          <select id="f-tier">
            <option value="any">All tiers</option>
            <option value="critical">Critical</option>
            <option value="primary">Primary</option>
            <option value="addressable">Addressable</option>
            <option value="reachable">Reachable</option>
          </select>
        </div>
        <div class="field">
          <label for="f-status">Status</label>
          <select id="f-status">
            <option value="any">Any status</option>
            <option value="3">Runtime-proven</option>
            <option value="2">Static-only</option>
            <option value="1">Uncovered</option>
            <option value="0">Blocked</option>
          </select>
        </div>
        <div class="field togglefield">
          <input id="f-java" type="checkbox">
          <label for="f-java">Exclude Java-only evidence</label>
        </div>
        <button class="btn" id="f-reset" type="button">Reset</button>
      </div>
      <div class="tally" id="tally"></div>
      <div class="explorer-body">
        <div class="tbl-scroll"><table id="ex-table" class="wide"></table></div>
        <div class="more" id="ex-more"></div>
      </div>
    </div>
  </section>

  <footer class="foot" id="foot"></footer>
</div>
<script>window.__QA__=__DATA__;</script>
<script>__JS__</script>
</body>
</html>`;

// -- writer ----------------------------------------------------------------

/**
 * Write `coverage-report.html` into `outDir`. Returns the file path.
 *
 * The page is entirely self-contained: no CDN, no fetch, no external asset.
 * `backlog` is optional — when it is null the backlog panel renders a hint to
 * run `ui:backlog` instead of pretending the section does not exist.
 */
export function writeCoverageReport(
  outDir: string,
  graph: UiGraph,
  coverageReport: CoverageReport,
  backlog?: QaBacklog | null,
  options: CoverageReportOptions = {},
): string {
  const vm = buildViewModel(graph, coverageReport, backlog ?? null, options);

  // Escape `<` so an element label containing "</script>" cannot break out, and
  // the two line separators that are legal in JSON but not in a JS string literal.
  const payload = JSON.stringify(vm)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  const html = TEMPLATE.replace(/__APP__/g, () => escapeHtml(vm.meta.app))
    .replace("__ROUTES_NOTE__", () => escapeHtml(vm.routesNote))
    .replace("__CSS__", () => CSS)
    .replace("__DATA__", () => payload)
    .replace("__JS__", () => SCRIPT);

  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "coverage-report.html");
  fs.writeFileSync(file, html, "utf8");
  return file;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// -- CLI -------------------------------------------------------------------

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function runCli() {
  const root = path.resolve(arg("root", process.cwd()));
  const graphDir = path.resolve(root, arg("out", "ui-graph-out"));
  const outDir = path.resolve(arg("outdir", graphDir));
  const graphPath = path.join(graphDir, "ui-graph.json");
  const coveragePath = path.join(graphDir, "coverage.json");

  if (!fs.existsSync(graphPath)) {
    console.error(`[coverage-report] no graph at ${graphPath} — run scripts/ui-graph/index.ts first`);
    process.exit(1);
  }
  if (!fs.existsSync(coveragePath)) {
    console.error(`[coverage-report] no coverage at ${coveragePath} — run scripts/ui-graph/coverage.ts first`);
    process.exit(1);
  }

  const graphRaw = fs.readFileSync(graphPath);
  const graph: UiGraph = JSON.parse(graphRaw.toString("utf8"));
  const report: CoverageReport = JSON.parse(fs.readFileSync(coveragePath, "utf8"));

  const fileHash = graphContentHash(graphRaw);
  if (report.graphHash && report.graphHash !== fileHash)
    console.warn(
      `[coverage-report] WARNING coverage.json was computed against a different ui-graph.json ` +
        `(${report.graphHash.slice(0, 12)} vs ${fileHash.slice(0, 12)}) — re-run ui:coverage`,
    );

  // Contract location first (ui-graph-out/qa/ per contracts/target-packet.md
  // §3), then the app-root fallback the brief mentions.
  const backlogArg = arg("backlog", "");
  const candidates = backlogArg
    ? [path.resolve(root, backlogArg)]
    : [path.join(graphDir, "qa", "qa-backlog.json"), path.join(root, "qa", "qa-backlog.json")];
  let backlog: QaBacklog | null = null;
  let backlogFrom = "";
  for (const c of candidates) {
    backlog = readBacklog(c, report.graphHash);
    if (backlog) {
      backlogFrom = c;
      break;
    }
  }

  const file = writeCoverageReport(outDir, graph, report, backlog, {
    mapHref: path.relative(outDir, path.join(graphDir, "ui-graph.html")).replace(/\\/g, "/") || "./ui-graph.html",
    mdHref: path.relative(outDir, path.join(graphDir, "coverage.md")).replace(/\\/g, "/") || "./coverage.md",
    backlogHint: path.relative(root, candidates[0]).replace(/\\/g, "/"),
  });

  const kb = Math.round(fs.statSync(file).size / 1024);
  console.log(
    `[coverage-report] critical ${report.elements.critical.covered}/${report.elements.critical.total} (${report.elements.critical.pct}%) · ` +
      `primary ${report.elements.primary.pct}% · routes ${report.routes.pct}% · apis ${report.apis.pct}% · ` +
      `runtime ${report.evidence.runtime} / static-only ${report.evidence.staticOnly}`,
  );
  console.log(
    `[coverage-report] backlog: ${backlog ? `${backlog.targets.length} targets from ${path.relative(root, backlogFrom).replace(/\\/g, "/")}` : "none (run ui:backlog)"}`,
  );
  console.log(`[coverage-report] wrote ${file} (${kb} KB)`);
}

/**
 * Main-module check that holds under tsx and node alike: run the CLI only
 * when this file is the entry script, never on import.
 */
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
