/**
 * `ui:component-coverage` — the `component` suite's coverage axis (TASKS T5.4).
 *
 * `pipeline-spine.md:78` asserts this file exists. It did not. The component
 * backlog therefore had no way to know which components humans already test,
 * and §5.7 of every component packet would have been blank or — worse —
 * confidently wrong.
 *
 * WHAT IT MEASURES, AND WHAT IT DELIBERATELY DOES NOT
 * ---------------------------------------------------
 * It answers one question per component: **is this component rendered by any
 * test file, and is that file green?** It does this by reading test SOURCE for
 * import specifiers and render calls — never by instrumenting a run.
 *
 * It does NOT claim to measure behavioural coverage. A test that renders a
 * component and asserts nothing useful about it still counts as "rendered
 * by a test" here, because this axis cannot see assertions. That limit is
 * stated in the report rather than left for a reader to assume, because
 * ACCEPTANCE B1/B3 make this axis INFORMATIONAL: overlap with human tests
 * never narrows QALC's scope, it only has to stay visible.
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { UiGraph, GraphNode, ComponentNode } from "./types.js";
import { graphContentHash } from "./provenance.js";
import { writeComponentViewer } from "./lane-viewer.js";
import { refreshDashboard } from "./dashboard.js";
import { inspectAngularHarness } from "./harness.js";

export interface ComponentTestRef {
  /** Path relative to the app root, forward-slashed. */
  file: string;
  /** Component names this file appears to render. */
  renders: string[];
  /** True when a results.json says every test in this file passed. */
  green: boolean | null;
  /**
   * True when the file is QALC's: it carries the provenance header, or it lives
   * under a `__tests__/qalc/` directory (where every QALC lane writes). Origin
   * is not validity — whether the header still matches its packet is the
   * runner guard's question, not this axis's.
   */
  qalc: boolean;
  /**
   * False when the file can never run: an Angular app whose own test entry
   * cannot load runs ZERO tests (N35/N42). Such a file is listed, never counted.
   */
  executable: boolean;
}

export interface ComponentCoverageRow {
  component: string;
  id: string;
  kind: string;
  /** Files that render it. */
  coveredBy: string[];
  /** `human` | `qalc` | `both` | `none` */
  by: "human" | "qalc" | "both" | "none";
  targetable: boolean;
}

export interface ComponentCoverage {
  app: string;
  /** The graph's stack — coverage is stated for React and Angular alike, never assumed React. */
  stack: "react" | "angular";
  generated: string;
  graphHash: string;
  totals: { components: number; covered: number; uncovered: number; untargetable: number };
  rows: ComponentCoverageRow[];
  testFiles: ComponentTestRef[];
  /** Stated limits of this axis — printed, never omitted. */
  limits: string[];
}

/**
 * React component tests are `.tsx`/`.jsx`; Angular ones are `.spec.ts` (the
 * app's own) and `.staged.ts` (QALC's). A `.ts` file on a React app is almost
 * always a unit test, and `rendersIn` finds nothing JSX-shaped in it, so
 * accepting `.ts` everywhere costs a read, not a false positive.
 */
const SRC_EXT = /\.(tsx|jsx|ts)$/;

/** Every test file under the given dirs. */
export function findComponentTestFiles(root: string, dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "dist") continue;
        walk(p);
      } else if (/\.(test|spec|staged)\./.test(e.name) && SRC_EXT.test(e.name)) {
        out.push(p);
      }
    }
  };
  for (const d of dirs) walk(path.resolve(root, d));
  return [...new Set(out)].sort();
}

/**
 * Which components a test file renders.
 *
 * Deliberately conservative: a name counts only if it is BOTH imported and
 * rendered. Matching on the import alone would count a type-only import as
 * coverage. "Rendered" means, per stack:
 *
 *   React    a JSX position (`<Name`) or `render(<Name`
 *   Angular  `TestBed.createComponent(Name)`, or Testing Library's
 *            `render(Name, …)` — a component merely listed in `declarations`
 *            is compiled, not rendered, so it does not count on its own.
 */
export function rendersIn(source: string, componentNames: string[]): string[] {
  const hit: string[] = [];
  for (const name of componentNames) {
    const ident = name.replace(/[^\w$]/g, "");
    if (!ident) continue;
    const imported = new RegExp(`\\b${ident}\\b[^\\n]*from\\s|from\\s[^\\n]*\\b${ident}\\b`).test(source);
    if (!imported) continue;
    const rendered =
      new RegExp(`<\\s*${ident}[\\s/>]`).test(source) ||
      new RegExp(`render\\s*\\(\\s*<\\s*${ident}[\\s/>]`).test(source) ||
      new RegExp(`createComponent\\s*(?:<[^>]*>)?\\s*\\(\\s*${ident}\\s*[,)]`).test(source) ||
      new RegExp(`render\\s*\\(\\s*${ident}\\s*[,)]`).test(source);
    if (rendered) hit.push(name);
  }
  return hit;
}

/** Files in which every test passed, from a `results.json`. `null` when absent. */
export function greenFilesFrom(resultsFile: string | null): Set<string> | null {
  if (!resultsFile || !fs.existsSync(resultsFile)) return null;
  try {
    const r = JSON.parse(fs.readFileSync(resultsFile, "utf8")) as {
      tests?: { file?: string; status?: string }[];
    };
    const by = new Map<string, { p: number; f: number }>();
    for (const t of r.tests ?? []) {
      if (!t.file) continue;
      const k = t.file.replace(/\\/g, "/");
      const v = by.get(k) ?? { p: 0, f: 0 };
      t.status === "passed" ? v.p++ : v.f++;
      by.set(k, v);
    }
    const green = new Set<string>();
    for (const [k, v] of by) if (v.f === 0 && v.p > 0) green.add(k);
    return green;
  } catch {
    return null;
  }
}

export function computeComponentCoverage(opts: {
  root: string;
  graph: UiGraph;
  graphHash: string;
  testDirs: string[];
  resultsFile: string | null;
}): ComponentCoverage {
  const components = (opts.graph.nodes as GraphNode[]).filter(
    (n): n is ComponentNode => n.type === "component",
  );
  const names = components.map((c) => c.name);
  const green = greenFilesFrom(opts.resultsFile);
  const appNode = (opts.graph.nodes as { type: string; framework?: string }[]).find((n) => n.type === "app");
  const stack: "react" | "angular" = /angular/i.test(appNode?.framework ?? "") ? "angular" : "react";
  // U20's mirror: a broken app harness means the human specs never run.
  const harness = inspectAngularHarness(opts.root);
  const harnessBroken = harness.applicable && harness.brokenApp.length > 0;

  const testFiles: ComponentTestRef[] = [];
  for (const abs of findComponentTestFiles(opts.root, opts.testDirs)) {
    let src = "";
    try {
      src = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const rel = path.relative(opts.root, abs).replace(/\\/g, "/");
    const qalc = /qalc-provenance/.test(src) || /(^|\/)__tests__\/qalc\//.test(rel);
    testFiles.push({
      file: rel,
      renders: rendersIn(src, names),
      green: green ? green.has(rel) : null,
      qalc,
      executable: !(harnessBroken && !qalc),
    });
  }

  const rows: ComponentCoverageRow[] = components.map((c) => {
    const files = testFiles.filter((t) => t.executable && t.renders.includes(c.name));
    const hasHuman = files.some((f) => !f.qalc);
    const hasQalc = files.some((f) => f.qalc);
    return {
      component: c.name,
      id: String(c.id),
      kind: c.kind,
      coveredBy: files.map((f) => f.file),
      by: hasHuman && hasQalc ? "both" : hasHuman ? "human" : hasQalc ? "qalc" : "none",
      targetable: c.exportKind !== "none" && !!c.moduleSpecifier,
    };
  });

  const covered = rows.filter((r) => r.by !== "none").length;
  return {
    app: String((components[0] as unknown as { app?: string })?.app ?? "app"),
    stack,
    generated: new Date().toISOString(),
    graphHash: opts.graphHash,
    totals: {
      components: rows.length,
      covered,
      uncovered: rows.length - covered,
      untargetable: rows.filter((r) => !r.targetable).length,
    },
    rows: rows.sort((a, b) => a.component.localeCompare(b.component)),
    testFiles,
    limits: [
      "Measures RENDERS, not behaviour. A test that renders a component and asserts nothing about it still counts as covered here — this axis cannot see assertions.",
      stack === "angular"
        ? "Detection is static: a component counts only if it is both imported and passed to `TestBed.createComponent(` (or Testing Library's `render(`). A component rendered indirectly through a parent's template is NOT counted against the child."
        : "Detection is static: a component counts only if it is both imported and used in a JSX or `render(` position. A component rendered indirectly through a parent is NOT counted against the child.",
      ...(harnessBroken
        ? [
            `The app's own Angular test entry cannot load (${harness.brokenApp.join("; ")}), so its human-authored specs run ZERO tests — they are listed with executable:false and credited nothing.`,
          ]
        : []),
      "Coverage is INFORMATIONAL (ACCEPTANCE B1/B3). It never narrows what QALC targets; overlap with human tests only has to stay visible.",
      "`green` is null unless a results.json was supplied; a covered-but-not-green file proves nothing.",
    ],
  };
}

export function renderReport(c: ComponentCoverage): string {
  const L: string[] = [];
  L.push(`---`, `axis: component-coverage`, `app: ${c.app}`, `generated: ${c.generated}`, `graph-hash: ${c.graphHash}`, `---`, ``);
  L.push(`# Component coverage — ${c.app}`, ``);
  L.push(
    `${c.totals.covered} of ${c.totals.components} component(s) are rendered by at least one test ` +
      `(${c.totals.uncovered} uncovered, ${c.totals.untargetable} untargetable).`,
    ``,
  );
  L.push(`## What this number does NOT mean`, ``);
  for (const l of c.limits) L.push(`- ${l}`);
  L.push(``, `## Components`, ``, `| component | kind | covered by | targetable |`, `|---|---|---|---|`);
  for (const r of c.rows)
    L.push(
      `| ${r.component} | ${r.kind} | ${r.by === "none" ? "**none**" : `${r.by} — ${r.coveredBy.join(", ")}`} | ${r.targetable ? "yes" : "no"} |`,
    );
  L.push(``, `## Test files seen`, ``, `| file | renders | qalc? | green |`, `|---|---|---|---|`);
  for (const t of c.testFiles)
    L.push(
      `| \`${t.file}\` | ${t.renders.join(", ") || "—"} | ${t.qalc ? "yes" : "no"} | ${t.green === null ? "—" : t.green ? "yes" : "no"} |`,
    );
  L.push(``);
  return L.join("\n");
}

// ===========================================================================
// CLI
// ===========================================================================

const arg = (name: string, dflt: string | null): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : dflt;
};

function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const graphFile = path.join(outDir, "ui-graph.json");
  if (!fs.existsSync(graphFile)) {
    console.error(`[component-coverage] no graph at ${graphFile}. Run \`ui:graph\` first.`);
    return 2;
  }
  const raw = fs.readFileSync(graphFile, "utf8");
  const graph = JSON.parse(raw) as UiGraph;
  const graphHash = graphContentHash(raw);

  // `src` for most apps, `client` for the idv admin/user layout (C18): a default of
  // `src` alone reported 0 test files on apps whose code lives under `client/`.
  const testDirs = (arg("test-dirs", ["src", "client"].filter((d) => fs.existsSync(path.join(root, d))).join(",") || "src")!)
    .split(",")
    .map((s) => s.trim());
  const c = computeComponentCoverage({
    root,
    graph,
    graphHash,
    testDirs,
    resultsFile: arg("results", null),
  });

  const qaDir = path.join(outDir, "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  fs.writeFileSync(path.join(qaDir, "component-coverage.json"), JSON.stringify(c, null, 2), "utf8");
  fs.writeFileSync(path.join(qaDir, "component-coverage.md"), renderReport(c), "utf8");
  const html = writeComponentViewer(outDir, graph, c);
  console.log(
    `[component-coverage] ${c.totals.covered}/${c.totals.components} covered · ${c.testFiles.length} test file(s) · -> ${path.relative(root, qaDir)}`,
  );
  console.log(`[component-coverage] wrote ${path.relative(root, html)}  <- open this`);
  const dash = refreshDashboard(root, outDir);
  if (dash) console.log(`[component-coverage] refreshed ${path.relative(root, dash)}`);
  return 0;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  process.exit(main());
}
