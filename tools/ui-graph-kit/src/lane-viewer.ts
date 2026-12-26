/**
 * Self-contained HTML explorers for the `unit` and `component` suites.
 *
 * `viewer.ts` draws the automation lane: routes, components and the elements
 * a Playwright test clicks. The jsdom lanes test different things — the unit
 * suite targets `module` nodes, the component suite targets `component` nodes
 * rendered in isolation — and neither was visible anywhere except as markdown
 * tables. These pages put each lane's targets on a graph a human can read:
 * clustered by folder, coloured by that lane's own coverage vocabulary, with a
 * worklist of what to test next.
 *
 * Same constraints as `viewer.ts`: no CDN, no build step, the view model is
 * inlined. Each lane's vocabulary stays its own (decision 50) — the unit page
 * speaks in rungs, the component page in human/qalc coverage, and neither
 * borrows the other's words.
 *
 * Coverage files are joined by FILE, not by node id: the coverage emitters take
 * the app slug from the CLI while the graph takes it from package.json, so the
 * ids disagree on the same app (`module:saas-onboarding:` vs
 * `module:idv-saas-onboarding:`).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { oracleFor } from "./component-backlog.js";
import type { ComponentCoverage } from "./component-coverage.js";
import type { UnitCoverage } from "./unit-coverage.js";
import type {
  ComponentNode,
  ElementNode,
  GraphNode,
  ModuleNode,
  RouteNode,
  UiGraph,
} from "./types.js";

// ==========================================================================
// View model — shared by both lanes, rendered by one template
// ==========================================================================

interface LaneNode {
  i: number;
  id: string;
  t: string;
  label: string;
  file?: string;
  line?: number;
  /** Folder cluster index; -1 for context nodes (routes) that float free. */
  g: number;
  /** Radius in px at zoom 1. */
  r: number;
  /** Category index per colour mode key. */
  c: Record<string, number>;
  /** Filter tags. */
  tags: string[];
  /** Context node — drawn, but never subject to "only …" filters. */
  ctx?: boolean;
  detail: [string, string][];
}

interface ColourMode {
  key: string;
  label: string;
  legend: { label: string; color: string }[];
}

interface LaneFilter {
  key: string;
  label: string;
  on: boolean;
  /** `hide` hides tagged nodes when on; `only` hides untagged non-context nodes when on. */
  kind: "hide" | "only";
  tag: string;
}

interface LaneVm {
  lane: "unit" | "component";
  title: string;
  app: string;
  generated: string;
  hint: string;
  stats: [string, string][];
  summary: [string, string][] | null;
  groups: string[];
  modes: ColourMode[];
  mode: string;
  filters: LaneFilter[];
  worklists: { title: string; note: string; items: number[] }[];
  edgeColors: Record<string, string>;
  nodes: LaneNode[];
  edges: { s: number; t: number; y: string }[];
}

// ==========================================================================
// Helpers
// ==========================================================================

/** The part of a node id that is stable across app slugs: `<file>[#Name]`. */
export const idKey = (id: string): string => id.split(":").slice(2).join(":");

/**
 * Folder cluster for each file: strip the directory prefix every file shares,
 * then go one folder deeper while a single cluster still holds most of the
 * files — an Angular app nests nearly everything under `src/<App>/modules/…`,
 * and one 300-module cluster separates nothing. Stops before clusters become
 * so many that each is a single file.
 */
export function folderGroups(files: string[]): { groups: string[]; of: (f: string) => number } {
  const dirs = files.map((f) => f.replace(/\\/g, "/").split("/").slice(0, -1));
  let common = dirs[0] ?? [];
  for (const d of dirs) {
    let k = 0;
    while (k < common.length && k < d.length && common[k] === d[k]) k++;
    common = common.slice(0, k);
  }
  const at = (depth: number) => (f: string) => {
    const d = f.replace(/\\/g, "/").split("/").slice(0, -1).slice(common.length, common.length + depth);
    return d.join("/") || "(root)";
  };
  let pick = at(1);
  for (let depth = 2; depth <= 6; depth++) {
    const sizes = new Map<string, number>();
    for (const f of files) sizes.set(pick(f), (sizes.get(pick(f)) ?? 0) + 1);
    if (Math.max(...sizes.values()) <= files.length * 0.45) break;
    const deeper = at(depth);
    if (new Set(files.map(deeper)).size > 40) break;
    pick = deeper;
  }
  const names = [...new Set(files.map(pick))].sort();
  const index = new Map(names.map((n, i) => [n, i]));
  return { groups: names, of: (f) => index.get(pick(f)) ?? 0 };
}

const list = (xs: readonly string[] | undefined, max = 12): string =>
  !xs || !xs.length ? "—" : xs.length > max ? `${xs.slice(0, max).join(", ")} … +${xs.length - max}` : xs.join(", ");

function write(outDir: string, file: string, vm: LaneVm): string {
  // Escape `<` so that a label containing "</script>" cannot break out of the tag.
  const payload = JSON.stringify(vm).replace(/</g, "\\u003c");
  const html = TEMPLATE.replace(/__TITLE__/g, `${vm.title} — ${vm.app}`.replace(/[<&]/g, "")).replace(
    "__DATA__",
    () => payload,
  );
  fs.mkdirSync(outDir, { recursive: true });
  const f = path.join(outDir, file);
  fs.writeFileSync(f, html, "utf8");
  return f;
}

const appOf = (graph: UiGraph, fallback: string): string =>
  graph.nodes.find((n) => n.type === "app")?.label ?? fallback;

// ==========================================================================
// Unit lane — modules and what imports them
// ==========================================================================

const RUNGS = ["none", "imported", "partial", "asserted", "executed-green"] as const;

export function writeUnitViewer(outDir: string, graph: UiGraph, coverage?: UnitCoverage): string {
  const nodes = graph.nodes as GraphNode[];
  const modules = nodes.filter((n): n is ModuleNode => n.type === "module");
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const covByFile = new Map((coverage?.modules ?? []).map((m) => [m.file, m]));
  const { groups, of } = folderGroups(modules.map((m) => m.file));

  const idx = new Map(modules.map((m, i) => [m.id, i]));
  const importsOf = new Map<string, string[]>();
  const importedBy = new Map<string, string[]>();
  const edges: LaneVm["edges"] = [];
  for (const e of graph.edges) {
    if (e.type !== "IMPORTS") continue;
    const to = byId.get(e.to);
    const from = byId.get(e.from);
    if (!to || to.type !== "module") continue;
    (importedBy.get(e.to) ?? importedBy.set(e.to, []).get(e.to)!).push(
      from ? `${from.label}${from.type === "component" ? " (component)" : ""}` : e.from,
    );
    if (from?.type !== "module") continue;
    (importsOf.get(e.from) ?? importsOf.set(e.from, []).get(e.from)!).push(to.label);
    const s = idx.get(e.from);
    const t = idx.get(e.to);
    if (s !== undefined && t !== undefined && s !== t) edges.push({ s, t, y: "IMPORTS" });
  }

  const KINDS = ["api-client", "schema", "store", "hooks", "util", "mixed", "barrel"];
  const laneNodes: LaneNode[] = modules.map((m, i) => {
    const cov = covByFile.get(m.file);
    const rung = cov?.rung ?? null;
    const risk = m.risk ?? { score: 0, tier: "low" as const, signals: [] };
    const gap = m.oracle === "none" && risk.tier === "high";

    // Coverage categories: 0 excluded (no oracle) · 1..5 the rungs · 6 not measured.
    const covCat = m.oracle === "none" ? 0 : rung ? 1 + RUNGS.indexOf(rung) : 6;
    const tags: string[] = [];
    if (m.oracle === "none") tags.push("no-oracle");
    if (m.kind === "barrel") tags.push("barrel");
    if (m.oracle === "derivable" && (!rung || rung === "none" || rung === "imported" || rung === "partial"))
      tags.push("untested");
    if (risk.tier === "high") tags.push("high-risk");
    if (gap) tags.push("oracle-gap");

    const exp = m.exports
      .filter((x) => x.kind !== "type")
      .map((x) => `${x.name} (${x.kind}${x.arity != null ? `/${x.arity}` : ""})`);
    const detail: [string, string][] = [
      ["kind", m.kind],
      ["import as", m.moduleSpecifier ?? "— outside every alias root —"],
      ["oracle", m.oracle === "derivable" ? `derivable — ${m.oracles.map((o) => o.kind).join(" + ")}` : "none"],
      ["oracle reason", m.oracleReason],
      ["risk", `${risk.score} (${risk.tier})${gap ? " — ORACLE GAP: risky but nothing to assert against" : ""}`],
      ["risk signals", list(risk.signals, 8)],
      ["exports", list(exp, 16)],
    ];
    if (m.schemaRules) detail.push(["schemas", list(Object.keys(m.schemaRules))]);
    if (m.schemaGaps && Object.keys(m.schemaGaps).length)
      detail.push(["schema gaps", list(Object.keys(m.schemaGaps))]);
    if (m.policyRules?.length)
      detail.push([
        "policy rules",
        m.policyRules
          .slice(0, 6)
          .map((p) => `${p.fn ?? "?"}: if (${p.condition}) → ${p.effect}`)
          .join("\n") + (m.policyRules.length > 6 ? `\n… +${m.policyRules.length - 6}` : ""),
      ]);
    if (m.globalIO?.length) detail.push(["global I/O", m.globalIO.map((g) => `${g.name} (${g.kind})`).join(", ")]);
    detail.push(["packages", list(m.packages)]);
    detail.push(["imports", list(importsOf.get(m.id))]);
    detail.push(["imported by", list(importedBy.get(m.id))]);
    if (coverage) {
      if (!cov) detail.push(["coverage", "not in unit-coverage.json — re-run ui:unit-coverage"]);
      else {
        detail.push(["coverage", m.oracle === "none" ? `excluded from the denominator (rung ${cov.rung})` : cov.rung]);
        detail.push(["exports asserted", `${Math.round(cov.exportCoverage * 100)}% — ${list(cov.assertedExports)}`]);
        if (cov.unassertedExports.length) detail.push(["not asserted", list(cov.unassertedExports)]);
        detail.push([
          "tested by",
          list(cov.coveredBy.map((f) => `${f.file} [${f.origin}]`), 8),
        ]);
        if (cov.greenFiles.length) detail.push(["seen green in", list(cov.greenFiles, 8)]);
      }
    }

    return {
      i,
      id: m.id,
      t: "module",
      label: m.label,
      file: m.file,
      line: m.line,
      g: of(m.file),
      r: 3.5 + Math.sqrt(risk.score) * 0.75,
      c: {
        coverage: covCat,
        risk: risk.tier === "high" ? 0 : risk.tier === "medium" ? 1 : 2,
        oracle: m.oracle === "derivable" ? 0 : gap ? 1 : 2,
        kind: Math.max(0, KINDS.indexOf(m.kind)),
      },
      tags,
      detail,
    };
  });

  const riskOf = (n: LaneNode) => modules[n.i].risk?.score ?? 0;
  const byRisk = (a: LaneNode, b: LaneNode) => riskOf(b) - riskOf(a) || a.label.localeCompare(b.label);
  const next = laneNodes.filter((n) => n.tags.includes("untested")).sort(byRisk);
  const gaps = laneNodes.filter((n) => n.tags.includes("oracle-gap")).sort(byRisk);

  const count = (tag: string) => laneNodes.filter((n) => n.tags.includes(tag)).length;
  const derivable = modules.filter((m) => m.oracle === "derivable").length;
  const vm: LaneVm = {
    lane: "unit",
    title: "Unit Test Graph",
    app: appOf(graph, "app"),
    generated: graph.generatedAt,
    hint: "Each dot is a source module the unit suite can target. Size = risk. Arrows are imports. Click a module for everything a unit-test designer gets.",
    stats: [
      ["modules", String(modules.length)],
      ["derivable oracle", String(derivable)],
      ["high risk", String(count("high-risk"))],
      ["oracle gaps", String(gaps.length)],
      ["import edges", String(edges.length)],
    ],
    summary: coverage
      ? [
          ["asserted or better", `${coverage.totals.assertedOrBetter}/${coverage.totals.denominator} (${coverage.pct.asserted}%)`],
          ["executed-green", `${coverage.totals.executedGreen}/${coverage.totals.denominator} (${coverage.pct.executedGreen}%)`],
          ["already human-tested", String(coverage.totals.humanCovered)],
          ["evidence", coverage.executionEvidence ? "recorded run" : "static only — no run recorded"],
        ]
      : null,
    groups,
    modes: [
      {
        key: "coverage",
        label: "Unit coverage rung",
        legend: [
          { label: "Excluded · no derivable oracle", color: "#55617e" },
          { label: "None", color: "#ff5d73" },
          { label: "Imported only", color: "#f0a020" },
          { label: "Partial", color: "#c9d14a" },
          { label: "Asserted", color: "#4a9eff" },
          { label: "Executed-green", color: "#38c172" },
          { label: "Not measured", color: "#8a97b4" },
        ],
      },
      {
        key: "risk",
        label: "Risk tier",
        legend: [
          { label: "High", color: "#ff5d73" },
          { label: "Medium", color: "#f0a020" },
          { label: "Low", color: "#55617e" },
        ],
      },
      {
        key: "oracle",
        label: "Oracle",
        legend: [
          { label: "Derivable — can be tested", color: "#38c172" },
          { label: "Oracle gap — high risk, nothing to assert", color: "#ff5d73" },
          { label: "None — declared non-coverage", color: "#55617e" },
        ],
      },
      {
        key: "kind",
        label: "Module kind",
        legend: KINDS.map((k, i) => ({
          label: k,
          color: ["#c77dff", "#4a9eff", "#f0a020", "#38c172", "#8a97b4", "#c9d14a", "#55617e"][i],
        })),
      },
    ],
    mode: coverage ? "coverage" : "risk",
    filters: [
      { key: "hideNone", label: "Hide modules with no oracle", on: false, kind: "hide", tag: "no-oracle" },
      { key: "hideBarrel", label: "Hide barrel files", on: true, kind: "hide", tag: "barrel" },
      { key: "onlyUntested", label: "Only testable & not yet asserted", on: false, kind: "only", tag: "untested" },
      { key: "onlyRisk", label: "Only high risk", on: false, kind: "only", tag: "high-risk" },
    ],
    worklists: [
      {
        title: "Test next",
        note: "Derivable oracle, not yet asserted — highest risk first.",
        items: next.slice(0, 60).map((n) => n.i),
      },
      {
        title: "Oracle gaps",
        note: "High risk but source states no oracle — a human must say what correct looks like.",
        items: gaps.slice(0, 40).map((n) => n.i),
      },
    ],
    edgeColors: { IMPORTS: "#33415e" },
    nodes: laneNodes,
    edges,
  };
  return write(outDir, "unit-graph.html", vm);
}

// ==========================================================================
// Component lane — components, what renders them, and what a test can assert
// ==========================================================================

/** The backlog's default lane kinds (component-backlog.ts `--kinds`). */
const LANE_KINDS = ["form", "overlay", "fragment", "page"];

export function writeComponentViewer(
  outDir: string,
  graph: UiGraph,
  coverage?: ComponentCoverage,
): string {
  const nodes = graph.nodes as GraphNode[];
  const components = nodes.filter((n): n is ComponentNode => n.type === "component");
  const routes = nodes.filter((n): n is RouteNode => n.type === "route");
  const elements = nodes.filter((n): n is ElementNode => n.type === "element");
  const covByKey = new Map((coverage?.rows ?? []).map((r) => [idKey(r.id), r]));
  const fileOf = (c: ComponentNode) => c.file ?? idKey(c.id).split("#")[0];
  const { groups, of } = folderGroups(components.map(fileOf));

  const elsBy = new Map<string, ElementNode[]>();
  for (const e of elements) (elsBy.get(e.component) ?? elsBy.set(e.component, []).get(e.component)!).push(e);

  const idx = new Map<string, number>();
  components.forEach((c, i) => idx.set(c.id, i));
  routes.forEach((r, i) => idx.set(r.id, components.length + i));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const elById = new Map(elements.map((e) => [e.id, e]));
  const label = (id: string) => byId.get(id)?.label ?? id;

  const edges: LaneVm["edges"] = [];
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const routedAt = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (e.type !== "RENDERS" && e.type !== "ROUTE_RENDERS" && e.type !== "OPENS") continue;
    const s = idx.get(e.from);
    const t = idx.get(e.to);
    if (e.type === "RENDERS") {
      (children.get(e.from) ?? children.set(e.from, []).get(e.from)!).push(label(e.to));
      (parents.get(e.to) ?? parents.set(e.to, []).get(e.to)!).push(label(e.from));
    }
    if (e.type === "ROUTE_RENDERS") {
      const r = byId.get(e.from) as RouteNode | undefined;
      (routedAt.get(e.to) ?? routedAt.set(e.to, []).get(e.to)!).push(r?.urlPath ?? label(e.from));
    }
    // OPENS runs element → component; lift it to the element's component.
    if (e.type === "OPENS") {
      const el = elById.get(e.from);
      const ps = el ? idx.get(el.component) : undefined;
      if (ps !== undefined && t !== undefined && ps !== t) edges.push({ s: ps, t, y: "OPENS" });
      continue;
    }
    if (s !== undefined && t !== undefined && s !== t) edges.push({ s, t, y: e.type });
  }

  const KINDS = ["page", "overlay", "form", "fragment", "primitive"];
  const laneNodes: LaneNode[] = components.map((c, i) => {
    const els = elsBy.get(c.id) ?? [];
    const { rows, gaps } = oracleFor(c, els);
    const cov = covByKey.get(idKey(c.id));
    const importable = c.exportKind !== "none" && !!c.moduleSpecifier;
    const inLane = importable && LANE_KINDS.includes(c.kind);
    const by = cov?.by ?? null;

    const tags: string[] = [];
    if (c.kind === "primitive") tags.push("primitive");
    if (!importable) tags.push("not-importable");
    if (inLane && (!by || by === "none")) tags.push("uncovered");
    if (inLane) tags.push("in-lane");

    const providers = [...new Set((c.hookOrigins ?? []).map((h) => h.wrapper).filter((w): w is string => !!w))];
    const detail: [string, string][] = [
      ["kind", c.kind],
      [
        "import as",
        importable
          ? `${c.exportKind === "default" ? "default" : `{ ${c.exportName ?? c.name} }`} from "${c.moduleSpecifier}"`
          : c.exportKind === "none"
            ? "— not exported: a test cannot import it —"
            : "— outside every alias root —",
      ],
      ["in lane", inLane ? "yes" : `no — ${!importable ? "not importable" : `kind \`${c.kind}\` is outside ${LANE_KINDS.join("/")}`}`],
      ["props", list(c.props)],
      ["hooks", list(c.hooks)],
      ["wrap render in", list(providers)],
      ["overlay", c.overlay ? `open=${c.overlay.openProp} · change=${c.overlay.changeProp}` : "no"],
      ["portal", c.portal ? "yes — query screen, not the container" : "no"],
      ["elements", String(els.length)],
      [
        "oracle rows",
        rows.length
          ? rows.slice(0, 14).map((r) => `${r.role} "${r.name}"`).join("\n") + (rows.length > 14 ? `\n… +${rows.length - 14}` : "")
          : "none — a packet for this component would halt",
      ],
    ];
    if (gaps.length)
      detail.push([
        "oracle gaps",
        gaps.slice(0, 8).map((g) => `<${g.tag}> line ${g.line}: ${g.reason}`).join("\n") +
          (gaps.length > 8 ? `\n… +${gaps.length - 8}` : ""),
      ]);
    detail.push(["routed at", list(routedAt.get(c.id))]);
    detail.push(["rendered by", list(parents.get(c.id))]);
    detail.push(["renders", list(children.get(c.id))]);
    if (coverage)
      detail.push(
        cov
          ? ["coverage", by === "none" ? "NOT rendered by any test" : `${by} — ${list(cov.coveredBy, 6)}`]
          : ["coverage", "not in component-coverage.json — re-run ui:component-coverage"],
      );

    // Coverage categories: 0 not importable · 1 none · 2 human · 3 qalc · 4 both · 5 not measured
    const covCat = !importable ? 0 : !by ? 5 : 1 + ["none", "human", "qalc", "both"].indexOf(by);
    return {
      i,
      id: c.id,
      t: "component",
      label: c.name,
      file: fileOf(c),
      line: c.line,
      g: of(fileOf(c)),
      r: 3.5 + Math.sqrt(els.length) * 1.3,
      c: {
        coverage: covCat,
        oracle: !importable ? 3 : rows.length >= 3 ? 0 : rows.length ? 1 : 2,
        kind: KINDS.includes(c.kind) ? KINDS.indexOf(c.kind) : 5,
      },
      tags,
      detail,
    };
  });

  for (const r of routes)
    laneNodes.push({
      i: laneNodes.length,
      id: r.id,
      t: "route",
      label: r.urlPath,
      file: r.file,
      line: r.line,
      g: -1,
      r: 7,
      c: {},
      tags: ["route"],
      ctx: true,
      detail: [
        ["URL", r.urlPath],
        ["component", r.componentName ?? "—"],
        ["guards", list(r.guards)],
        ["params", list(r.params)],
      ],
    });

  const oracleCount = (n: LaneNode) => (n.c.oracle === 0 ? 2 : n.c.oracle === 1 ? 1 : 0);
  const next = laneNodes
    .filter((n) => n.tags.includes("uncovered") && n.c.oracle !== 2)
    .sort((a, b) => oracleCount(b) - oracleCount(a) || b.r - a.r || a.label.localeCompare(b.label));
  const halts = laneNodes.filter((n) => n.tags.includes("in-lane") && n.c.oracle === 2);

  const vm: LaneVm = {
    lane: "component",
    title: "Component Test Graph",
    app: appOf(graph, "app"),
    generated: graph.generatedAt,
    hint: "Each dot is a component the component suite can render in isolation. Size = interactive elements. Orange dots are routes; lines show what renders what. Click a component for its import, providers and oracle rows.",
    stats: [
      ["components", String(components.length)],
      ["in lane", String(laneNodes.filter((n) => n.tags.includes("in-lane")).length)],
      ["with oracle rows", String(laneNodes.filter((n) => n.t === "component" && (n.c.oracle === 0 || n.c.oracle === 1)).length)],
      ["routes", String(routes.length)],
    ],
    summary: coverage
      ? [
          ["rendered by a test", `${coverage.totals.covered}/${coverage.totals.components}`],
          ["uncovered", String(coverage.totals.uncovered)],
          ["not targetable", String(coverage.totals.untargetable)],
          ["test files seen", String(coverage.testFiles.length)],
        ]
      : null,
    groups,
    modes: [
      {
        key: "coverage",
        label: "Component coverage",
        legend: [
          { label: "Not importable", color: "#55617e" },
          { label: "Not rendered by any test", color: "#ff5d73" },
          { label: "Human test", color: "#4a9eff" },
          { label: "QALC test", color: "#38c172" },
          { label: "Human + QALC", color: "#2dd4bf" },
          { label: "Not measured", color: "#8a97b4" },
        ],
      },
      {
        key: "oracle",
        label: "Oracle rows",
        legend: [
          { label: "3+ rows — strong packet", color: "#38c172" },
          { label: "1–2 rows", color: "#c9d14a" },
          { label: "No rows — packet halts", color: "#ff5d73" },
          { label: "Not importable", color: "#55617e" },
        ],
      },
      {
        key: "kind",
        label: "Component kind",
        legend: KINDS.map((k, i) => ({
          label: k,
          color: ["#f0a020", "#c77dff", "#4a9eff", "#38c172", "#8a97b4"][i],
        })).concat([{ label: "other", color: "#55617e" }]),
      },
    ],
    mode: coverage ? "coverage" : "oracle",
    filters: [
      { key: "routes", label: "Hide routes", on: false, kind: "hide", tag: "route" },
      { key: "prims", label: "Hide primitives", on: true, kind: "hide", tag: "primitive" },
      { key: "noimp", label: "Hide non-importable", on: false, kind: "hide", tag: "not-importable" },
      { key: "onlyUncov", label: "Only in-lane & uncovered", on: false, kind: "only", tag: "uncovered" },
    ],
    worklists: [
      {
        title: "Test next",
        note: `In lane (${LANE_KINDS.join("/")}), not rendered by any test, has oracle rows.`,
        items: next.slice(0, 60).map((n) => n.i),
      },
      {
        title: "Will halt — no oracle",
        note: "In lane but the graph states nothing assertable about the rendered output.",
        items: halts.slice(0, 40).map((n) => n.i),
      },
    ],
    edgeColors: { RENDERS: "#33415e", ROUTE_RENDERS: "#f0a020", OPENS: "#ff5d73" },
    nodes: laneNodes,
    edges,
  };
  return write(outDir, "component-graph.html", vm);
}

// ==========================================================================
// Template
// ==========================================================================

const TEMPLATE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<style>
:root{--bg:#0f1420;--panel:#161d2e;--line:#26304a;--fg:#e6ebf5;--dim:#8a97b4;--acc:#4a9eff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;overflow:hidden}
#wrap{display:flex;height:100vh}
#side{width:300px;flex:0 0 300px;background:var(--panel);border-right:1px solid var(--line);display:flex;flex-direction:column;overflow:hidden}
#detail{width:420px;flex:0 0 420px;background:var(--panel);border-left:1px solid var(--line);overflow:auto;padding:14px}
#main{flex:1;position:relative;min-width:0}
canvas{display:block;cursor:grab}
canvas.drag{cursor:grabbing}
h1{font-size:14px;margin:0 0 2px;letter-spacing:.02em}
h2{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--dim);margin:16px 0 7px}
.pad{padding:14px;overflow:auto;flex:0 1 auto;max-height:62vh}
input[type=search]{width:100%;padding:7px 9px;background:#0d1220;border:1px solid var(--line);border-radius:6px;color:var(--fg);font:inherit}
input[type=search]:focus{outline:none;border-color:var(--acc)}
label.chk{display:flex;align-items:center;gap:7px;padding:3px 0;cursor:pointer;color:var(--dim)}
label.chk:hover{color:var(--fg)}
.legend{display:flex;align-items:center;gap:7px;padding:2px 0;color:var(--dim)}
.legend .ct{margin-left:auto;font-size:11px;color:var(--dim)}
.dot{width:9px;height:9px;border-radius:50%;flex:0 0 9px}
#stats{font-size:11px;color:var(--dim);line-height:1.7}
#stats b{color:var(--fg);font-weight:600}
#results{overflow:auto;flex:1;border-top:1px solid var(--line)}
.wl{padding:10px 14px 4px;font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--dim)}
.wl small{display:block;text-transform:none;letter-spacing:0;font-size:11px;opacity:.8}
.row{padding:6px 14px;border-bottom:1px solid #1d2436;cursor:pointer;display:flex;gap:8px;align-items:flex-start}
.row:hover{background:#1c2439}
.row .dot{margin-top:5px}
.row .n{color:var(--fg)}
.row .f{color:var(--dim);font-size:11px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;word-break:break-all}
#detail h3{margin:0 0 3px;font-size:15px}
#detail .src{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:var(--dim);margin-bottom:12px;word-break:break-all}
dl{margin:0;display:grid;grid-template-columns:120px 1fr;gap:6px 10px;align-items:start}
dt{color:var(--dim);font-size:11px;text-transform:uppercase;letter-spacing:.04em;padding-top:2px}
dd{margin:0;word-break:break-word;white-space:pre-wrap}
dd code{background:#0d1220;border:1px solid var(--line);border-radius:4px;padding:1px 5px;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;display:inline-block;white-space:pre-wrap}
.hint{color:var(--dim);font-size:12px}
#hud{position:absolute;left:12px;bottom:12px;color:var(--dim);font-size:11px;background:rgba(15,20,32,.86);padding:7px 10px;border-radius:7px;border:1px solid var(--line)}
#tip{position:absolute;pointer-events:none;background:#0d1220;border:1px solid var(--line);border-radius:6px;padding:4px 8px;font-size:12px;display:none;white-space:nowrap}
button.act{background:#1d2740;border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:5px 10px;cursor:pointer;font:inherit;margin:2px 4px 2px 0}
button.act:hover{border-color:var(--acc)}
</style></head><body>
<div id="wrap">
  <div id="side">
    <div class="pad">
      <h1 id="title"></h1>
      <div id="stats"></div>
      <h2>Search</h2>
      <input type="search" id="q" placeholder="name, file, export, role…" autocomplete="off">
      <h2>Colour by</h2>
      <div id="modes"></div>
      <div id="legend" style="margin:6px 0 0 22px"></div>
      <h2>Show</h2>
      <div id="filters"></div>
    </div>
    <div id="results"></div>
  </div>
  <div id="main"><canvas id="cv"></canvas><div id="tip"></div>
    <div id="hud">drag to pan · wheel to zoom · click to inspect · folders are labelled clusters</div>
  </div>
  <div id="detail"></div>
</div>
<script>
const DATA = __DATA__;
const N=DATA.nodes, E=DATA.edges, G=DATA.groups;
const adjacency=new Map();
for(const e of E){(adjacency.get(e.s)??adjacency.set(e.s,[]).get(e.s)).push(e);(adjacency.get(e.t)??adjacency.set(e.t,[]).get(e.t)).push(e);}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// ---- state
let mode=DATA.mode, selected=null, query='';
const filt={}; for(const f of DATA.filters)filt[f.key]=f.on;
const ROUTE='#f0a020';
function colour(n){ if(n.t==='route')return ROUTE;
  const m=DATA.modes.find(x=>x.key===mode); const c=n.c[mode];
  return m&&c!=null&&m.legend[c]?m.legend[c].color:'#8a97b4'; }

// ---- layout: seed each folder cluster on a ring so clusters start apart
const RING=Math.max(260,G.length*38);
const centre=G.map((_,k)=>{const a=k/Math.max(1,G.length)*6.2832;return {x:Math.cos(a)*RING,y:Math.sin(a)*RING};});
for(const n of N){const c=n.g>=0?centre[n.g]:{x:0,y:0};
  n.x=c.x+(Math.random()-.5)*160;n.y=c.y+(Math.random()-.5)*160;n.vx=0;n.vy=0;}
let visible=[], visibleEdges=[], alpha=1, groupPos=[];
let cam={x:0,y:0,k:.6};

function isVisible(n){
  for(const f of DATA.filters){ if(!filt[f.key])continue;
    if(f.kind==='hide'&&n.tags.includes(f.tag))return false;
    if(f.kind==='only'&&!n.ctx&&!n.tags.includes(f.tag))return false; }
  return true;
}
function recompute(){
  visible=N.filter(isVisible);
  const set=new Set(visible.map(n=>n.i));
  visibleEdges=E.filter(e=>set.has(e.s)&&set.has(e.t));
  alpha=.9; legend(); renderResults();
}

// ---- force layout: repulsion + springs + pull toward each folder's centroid
function tick(){
  const n=visible.length; if(!n)return;
  const k=Math.sqrt((1200*1000)/n);
  for(const a of visible){a.fx=0;a.fy=0;}
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
    const a=visible[i],b=visible[j];
    let dx=a.x-b.x,dy=a.y-b.y,d2=dx*dx+dy*dy;
    if(d2<1e-4){dx=Math.random()-.5;dy=Math.random()-.5;d2=1e-4;}
    if(d2>640000)continue;
    const f=(k*k)/d2*.55;
    a.fx+=dx*f;a.fy+=dy*f;b.fx-=dx*f;b.fy-=dy*f;
  }
  for(const e of visibleEdges){
    const a=N[e.s],b=N[e.t];
    const dx=a.x-b.x,dy=a.y-b.y,d=Math.hypot(dx,dy)||.01;
    const f=(d*d)/k/(a.g===b.g?30:90);
    const ux=dx/d*f,uy=dy/d*f;
    a.fx-=ux;a.fy-=uy;b.fx+=ux;b.fy+=uy;
  }
  const gp=G.map(()=>({x:0,y:0,n:0}));
  for(const a of visible)if(a.g>=0){gp[a.g].x+=a.x;gp[a.g].y+=a.y;gp[a.g].n++;}
  for(const p of gp)if(p.n){p.x/=p.n;p.y/=p.n;}
  groupPos=gp;
  for(const a of visible){
    if(a.g>=0&&gp[a.g].n>1){a.fx+=(gp[a.g].x-a.x)*.09;a.fy+=(gp[a.g].y-a.y)*.09;}
    a.fx-=a.x*.01; a.fy-=a.y*.01;
    a.vx=(a.vx+a.fx*alpha)*.7; a.vy=(a.vy+a.fy*alpha)*.7;
    const sp=Math.hypot(a.vx,a.vy), max=26;
    if(sp>max){a.vx=a.vx/sp*max;a.vy=a.vy/sp*max;}
    a.x+=a.vx; a.y+=a.vy;
  }
  alpha*=.993; if(alpha<.015)alpha=.015;
}

// ---- rendering
const cv=document.getElementById('cv'),ctx=cv.getContext('2d');
function resize(){const r=cv.parentElement.getBoundingClientRect();
  const dpr=window.devicePixelRatio||1;cv.width=r.width*dpr;cv.height=r.height*dpr;
  cv.style.width=r.width+'px';cv.style.height=r.height+'px';ctx.setTransform(dpr,0,0,dpr,0,0);}
new ResizeObserver(resize).observe(document.getElementById('main'));resize();

function matches(n){ if(!query)return false; const q=query.toLowerCase();
  return n.label.toLowerCase().includes(q)||(n.file||'').toLowerCase().includes(q)
    ||n.detail.some(d=>d[1].toLowerCase().includes(q)); }

/** Never smaller than 3px on screen, so an overview is still a picture of dots. */
function rad(n){return Math.max(n.r,3/cam.k);}
function arrow(a,b,r){const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;
  const ex=b.x-dx/d*(r+2),ey=b.y-dy/d*(r+2),s=5/cam.k;
  ctx.beginPath();ctx.moveTo(ex,ey);ctx.lineTo(ex-dx/d*s-dy/d*s*.55,ey-dy/d*s+dx/d*s*.55);
  ctx.lineTo(ex-dx/d*s+dy/d*s*.55,ey-dy/d*s-dx/d*s*.55);ctx.closePath();ctx.fill();}

function draw(){
  const w=cv.clientWidth,h=cv.clientHeight;
  ctx.clearRect(0,0,w,h);ctx.save();
  ctx.translate(w/2+cam.x,h/2+cam.y);ctx.scale(cam.k,cam.k);

  // folder labels behind everything
  ctx.textAlign='center';
  for(let g=0;g<groupPos.length;g++){const p=groupPos[g];if(!p||!p.n)continue;
    let sum=0,mx=0;for(const a of visible)if(a.g===g){const d=Math.hypot(a.x-p.x,a.y-p.y);sum+=d;mx=Math.max(mx,d);}
    const rad=Math.min(mx,sum/p.n*1.7);
    ctx.globalAlpha=.07;ctx.fillStyle='#8a97b4';ctx.beginPath();ctx.arc(p.x,p.y,rad+18,0,6.2832);ctx.fill();
    ctx.globalAlpha=.8;ctx.fillStyle='#8a97b4';ctx.font='600 '+(12/cam.k)+'px ui-sans-serif,system-ui';
    ctx.fillText(G[g]+'  ('+p.n+')',p.x,p.y-rad-18-8/cam.k);}
  ctx.textAlign='left';

  const near=selected!=null?new Set((adjacency.get(selected)||[]).flatMap(e=>[e.s,e.t])):null;
  for(const e of visibleEdges){
    const a=N[e.s],b=N[e.t];
    const hot=near&&(e.s===selected||e.t===selected);
    ctx.strokeStyle=hot?'#ffffff':(DATA.edgeColors[e.y]||'#2a3348');
    ctx.fillStyle=ctx.strokeStyle;
    ctx.globalAlpha=hot?.95:(selected!=null?.08:.35);
    ctx.lineWidth=hot?1.8/cam.k:1/cam.k;
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
    if(hot||cam.k>1.2)arrow(a,b,rad(b));
  }
  ctx.globalAlpha=1;
  const few=visible.length<=80;
  for(const n of visible){
    const r=rad(n);
    const hit=matches(n), dim=near&&n.i!==selected&&!near.has(n.i);
    ctx.globalAlpha=dim?.2:1;
    ctx.fillStyle=colour(n);
    if(n.t==='route'){ctx.beginPath();ctx.rect(n.x-r*.8,n.y-r*.8,r*1.6,r*1.6);ctx.fill();}
    else{ctx.beginPath();ctx.arc(n.x,n.y,r,0,6.2832);ctx.fill();}
    if(hit||n.i===selected){ctx.strokeStyle='#fff';ctx.lineWidth=2.2/cam.k;ctx.beginPath();ctx.arc(n.x,n.y,r+(n.i===selected?5:3.5)/cam.k,0,6.2832);ctx.stroke();}
    const show=hit||n.i===selected||(near&&near.has(n.i))||few||cam.k>1.3||(n.r*cam.k>6);
    if(show){ctx.globalAlpha=dim?.3:.92;ctx.fillStyle='#e6ebf5';
      ctx.font=(n.t==='route'?'600 ':'')+(11/cam.k)+'px ui-sans-serif,system-ui';
      ctx.fillText(n.label.slice(0,38),n.x+r+4/cam.k,n.y+3.5/cam.k);}
  }
  ctx.restore();ctx.globalAlpha=1;
}
function loop(){tick();draw();requestAnimationFrame(loop);}

// ---- interaction
let dragging=false,last=null,moved=false;
cv.addEventListener('mousedown',e=>{dragging=true;moved=false;last=[e.clientX,e.clientY];cv.classList.add('drag');});
addEventListener('mouseup',()=>{dragging=false;cv.classList.remove('drag');});
const tip=document.getElementById('tip');
addEventListener('mousemove',e=>{
  if(dragging){cam.x+=e.clientX-last[0];cam.y+=e.clientY-last[1];moved=moved||Math.abs(e.clientX-last[0])+Math.abs(e.clientY-last[1])>2;last=[e.clientX,e.clientY];tip.style.display='none';return;}
  if(e.target!==cv){tip.style.display='none';return;}
  const n=pick(e);if(!n){tip.style.display='none';return;}
  const r=cv.getBoundingClientRect();tip.textContent=n.label+(n.file?'  ·  '+n.file:'');
  tip.style.left=(e.clientX-r.left+14)+'px';tip.style.top=(e.clientY-r.top+10)+'px';tip.style.display='block';});
cv.addEventListener('wheel',e=>{e.preventDefault();
  const f=e.deltaY<0?1.12:1/1.12;cam.k=Math.max(.08,Math.min(5,cam.k*f));},{passive:false});
function pick(ev){
  const r=cv.getBoundingClientRect();
  const x=(ev.clientX-r.left-cv.clientWidth/2-cam.x)/cam.k;
  const y=(ev.clientY-r.top-cv.clientHeight/2-cam.y)/cam.k;
  let best=null,bd=1e9;
  for(const n of visible){const d=Math.hypot(n.x-x,n.y-y);if(d<rad(n)+6/cam.k&&d<bd){bd=d;best=n;}}
  return best;
}
cv.addEventListener('click',e=>{if(moved)return;const n=pick(e);select(n);});
function select(n,fly){selected=n?n.i:null;renderDetail(n);
  if(n&&fly){if(!isVisible(n)){for(const f of DATA.filters)filt[f.key]=false;syncFilters();recompute();}
    cam.x=-n.x*cam.k;cam.y=-n.y*cam.k;}}

// ---- panels
function renderDetail(n){
  const d=document.getElementById('detail');
  if(!n){d.innerHTML='<p class="hint">'+esc(DATA.hint)+'</p>';return;}
  const rows=n.detail.filter(([,v])=>v!==''&&v!=null).map(([k,v])=>{
    const mono=/import as|oracle rows|policy|exports|asserted|URL|tested by|gaps/i.test(k);
    return '<dt>'+esc(k)+'</dt><dd>'+(mono?'<code>'+esc(v)+'</code>':esc(v))+'</dd>';}).join('');
  d.innerHTML='<h3>'+esc(n.label)+'</h3><div class="src">'+esc(n.t)+(n.file?' · '+esc(n.file)+(n.line?':'+n.line:''):'')
    +(n.g>=0?' · folder '+esc(G[n.g]):'')+'</div><dl>'+rows+'</dl>';
}

function rowHtml(n){return '<div class="row" data-i="'+n.i+'"><span class="dot" style="background:'+colour(n)+'"></span><div><div class="n">'
  +esc(n.label.slice(0,56))+'</div><div class="f">'+esc(n.file||n.t)+'</div></div></div>';}
function renderResults(){
  const box=document.getElementById('results');
  if(query){
    const hits=N.filter(matches).slice(0,150);
    box.innerHTML='<div class="wl">'+hits.length+(hits.length===150?'+':'')+' matches</div>'+(hits.map(rowHtml).join('')||'<div class="row"><span class="f">no matches</span></div>');
  } else {
    box.innerHTML=DATA.worklists.map(w=>'<div class="wl">'+esc(w.title)+' ('+w.items.length+')<small>'+esc(w.note)+'</small></div>'
      +(w.items.map(i=>rowHtml(N[i])).join('')||'<div class="row"><span class="f">nothing here</span></div>')).join('');
  }
  box.querySelectorAll('.row[data-i]').forEach(r=>r.onclick=()=>select(N[+r.dataset.i],true));
}
document.getElementById('q').addEventListener('input',e=>{query=e.target.value.trim();renderResults();});

function syncFilters(){document.querySelectorAll('#filters input[data-k]').forEach(i=>{i.checked=filt[i.dataset.k];});}
document.getElementById('filters').innerHTML=DATA.filters.map(f=>
  '<label class="chk"><input type="checkbox" data-k="'+f.key+'"'+(f.on?' checked':'')+'>'+esc(f.label)+'</label>').join('')
  +'<div style="margin-top:6px"><button class="act" id="fit">Fit to view</button><button class="act" id="reheat">Re-layout</button></div>';
document.querySelectorAll('#filters input[data-k]').forEach(i=>i.onchange=()=>{filt[i.dataset.k]=i.checked;recompute();setTimeout(fit,1800);});
document.getElementById('reheat').onclick=()=>{alpha=1;setTimeout(fit,2500);};
document.getElementById('fit').onclick=()=>fit();
function fit(){ if(!visible.length)return;
  let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;
  for(const n of visible){x0=Math.min(x0,n.x);y0=Math.min(y0,n.y);x1=Math.max(x1,n.x);y1=Math.max(y1,n.y);}
  const w=cv.clientWidth,h=cv.clientHeight;
  cam.k=Math.max(.08,Math.min(2.2,Math.min(w/(x1-x0+160),h/(y1-y0+160))));
  cam.x=-(x0+x1)/2*cam.k;cam.y=-(y0+y1)/2*cam.k; }

document.getElementById('modes').innerHTML=DATA.modes.map(m=>
  '<label class="chk"><input type="radio" name="mode" value="'+m.key+'"'+(mode===m.key?' checked':'')+'>'+esc(m.label)+'</label>').join('');
document.querySelectorAll('input[name=mode]').forEach(i=>i.onchange=()=>{mode=i.value;legend();renderResults();});

function legend(){
  const m=DATA.modes.find(x=>x.key===mode);
  const counts=m.legend.map(()=>0);
  for(const n of visible)if(n.c[mode]!=null)counts[n.c[mode]]++;
  let h=m.legend.map((l,k)=>'<div class="legend"><span class="dot" style="background:'+l.color+'"></span>'+esc(l.label)+'<span class="ct">'+counts[k]+'</span></div>').join('');
  if(N.some(n=>n.t==='route'))h+='<div class="legend" style="margin-top:6px"><span class="dot" style="background:'+ROUTE+';border-radius:2px"></span>Route</div>';
  document.getElementById('legend').innerHTML=h;
}

document.getElementById('title').textContent=DATA.title;
document.getElementById('stats').innerHTML='<b>'+esc(DATA.app)+'</b><br>'
  +DATA.stats.map(([k,v])=>'<b>'+esc(v)+'</b> '+esc(k)).join(' · ')
  +(DATA.summary?'<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--line)">'
    +DATA.summary.map(([k,v])=>esc(k)+': <b>'+esc(v)+'</b>').join('<br>')+'</div>'
    :'<div style="margin-top:6px;opacity:.8">no coverage overlay — run the lane\'s coverage command</div>');

renderDetail(null);recompute();loop();setTimeout(fit,2500);
// Deep link from the QA dashboard: #id=<node id> selects and centres that node.
setTimeout(()=>{const m=/[#&]id=([^&]+)/.exec(location.hash);if(!m)return;
  const n=N.find(x=>x.id===decodeURIComponent(m[1]));if(n){select(n,true);cam.k=Math.max(cam.k,1);cam.x=-n.x*cam.k;cam.y=-n.y*cam.k;}},2700);
</script></body></html>`;
