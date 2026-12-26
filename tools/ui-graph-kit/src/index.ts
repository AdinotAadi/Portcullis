/**
 * UI Interaction Graph builder.
 *
 *   pnpm tsx scripts/ui-graph/index.ts [--root .] [--out ui-graph-out] [--app name]
 *
 * Scans a React frontend and emits a graph of every interactable element with
 * the facts a Playwright test needs: ranked locators, reachability, gating
 * conditions, network effects and assertion targets.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Scanner, type ScanOptions } from "./scan.js";
import { detectAliases } from "./tsconfig-paths.js";
import { postprocess } from "./postprocess.js";
import { ngEffects } from "./ng-effects.js";
import { writeBriefs, writeJson, writeReport } from "./emit.js";
import { writeViewer } from "./viewer.js";
import { writeComponentViewer, writeUnitViewer } from "./lane-viewer.js";
import type { UiGraph } from "./types.js";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const root = path.resolve(arg("root", process.cwd()));
const outDir = path.resolve(root, arg("out", "ui-graph-out"));
const appName = arg("app", path.basename(root));

/**
 * `--stack react|angular`. Auto-detected when omitted, so an existing React
 * invocation keeps working untouched and an Angular project needs no flag.
 */
function detectStack(root: string): "react" | "angular" {
  const explicit = arg("stack", "");
  if (explicit === "react" || explicit === "angular") return explicit;
  if (fs.existsSync(path.join(root, "angular.json"))) return "angular";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    if ((pkg.dependencies ?? {})["@angular/core"] || (pkg.devDependencies ?? {})["@angular/core"])
      return "angular";
  } catch {
    /* no package.json is not a reason to guess angular */
  }
  return "react";
}
const stack = detectStack(root);

/** Read `basename="/admin"` off the router, and baseURL off playwright config. */
function detectApp(root: string) {
  let basename: string | null = null;
  let baseUrl: string | null = null;
  for (const f of ["client/App.tsx", "src/App.tsx", "app/App.tsx"]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    const m = /basename=["'{`]+([^"'`}]+)/.exec(fs.readFileSync(p, "utf8"));
    if (m) basename = m[1].replace(/\/$/, "");
    break;
  }
  for (const f of ["playwright.config.ts", "playwright.config.js"]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    const m = /baseURL:\s*["'`]([^"'`]+)/.exec(fs.readFileSync(p, "utf8"));
    if (m) baseUrl = m[1];
    break;
  }
  return { basename, baseUrl };
}

function detectSrcDirs(root: string): string[] {
  return ["client", "src", "app", "components", "features", "pages"].filter((d) =>
    fs.existsSync(path.join(root, d)),
  );
}

const { basename, baseUrl } = detectApp(root);
const opts: ScanOptions = {
  root,
  appName,
  srcDirs: detectSrcDirs(root),
  aliases: detectAliases(root),
  basename,
  baseUrl,
  stack,
  // G16 — which translation bundle the target build runs. Asked at intake;
  // never guessed. `--i18n-bundle i18nci` or QALC_I18N_BUNDLE.
  i18nBundle: arg("i18n-bundle", process.env.QALC_I18N_BUNDLE ?? "") || null,
  exclude: [
    /node_modules/,
    /\/dist\//,
    /\/build\//,
    /\/coverage\//,
    /__tests__/,
    /\.test\.tsx?$/,
    /\.spec\.tsx?$/,
    /\/e2e[-/]/,
    /\/test-results\//,
  ],
};

console.log(`[ui-graph] scanning ${root}`);
console.log(
  `[ui-graph] stack=${stack} src=${opts.srcDirs.join(",")} basename=${basename ?? "-"} baseURL=${baseUrl ?? "-"}`,
);

const scanner = new Scanner(opts);
const raw = scanner.run();
postprocess(raw.nodes, raw.edges, scanner.uiTexts, raw.diagnostics);
// Angular handlers live in the component class, not the template: read them
// for click outcomes (flags set, gates revealed) and in-template reach paths.
if (stack === "angular") {
  const r = ngEffects(root, raw.nodes, raw.edges);
  console.log(
    `[ui-graph] angular effects: ${r.elements} handler(s) read · ${r.revealing} reveal a gated block · ${r.reached} gated element(s) got a reach path`,
  );
}

const count = (t: string) => raw.nodes.filter((n) => n.type === t).length;
const graph: UiGraph = {
  version: "1.1.0",
  generatedAt: new Date().toISOString(),
  nodes: raw.nodes,
  edges: raw.edges,
  diagnostics: raw.diagnostics,
  stats: {
    routes: count("route"),
    components: count("component"),
    elements: count("element"),
    apis: count("api"),
    guards: count("guard"),
    edges: raw.edges.length,
    diagnostics: raw.diagnostics.length,
  },
};

const jsonPath = writeJson(outDir, graph);
const reportPath = writeReport(outDir, graph);
const htmlPath = writeViewer(outDir, graph, appName);
const briefs = writeBriefs(outDir, graph);
// The jsdom lanes' pages, without a coverage overlay — `ui:unit-coverage` and
// `ui:component-coverage` rewrite them with one, as `ui:coverage` does here.
const unitHtml = count("module") ? writeUnitViewer(outDir, graph) : null;
const componentHtml = writeComponentViewer(outDir, graph);

console.log(`[ui-graph] ${JSON.stringify(graph.stats)}`);
console.log(`[ui-graph] wrote ${path.relative(root, jsonPath)}`);
console.log(`[ui-graph] wrote ${path.relative(root, reportPath)}`);
console.log(`[ui-graph] wrote ${path.relative(root, htmlPath)}  <- open this`);
if (unitHtml) console.log(`[ui-graph] wrote ${path.relative(root, unitHtml)}  <- unit lane`);
console.log(`[ui-graph] wrote ${path.relative(root, componentHtml)}  <- component lane`);
console.log(`[ui-graph] wrote ${briefs.count} briefs to ${path.relative(root, briefs.dir)}`);
