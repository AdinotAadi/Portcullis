/**
 * ui:scan — the project scan (G37 / S9c, pipeline-spine §5).
 *
 *   npx tsx scripts/ui-graph/scan-project.ts [--root .] [--out ui-graph-out] [--json]
 *
 * WHY THIS EXISTS
 * ---------------
 * The UI graph answers "what is testable and how do I target it". It does not
 * answer the questions the setup catalogue asks: which packages ship, which
 * test runners are configured, which env vars the app declares, which path
 * aliases a test import must use. Without this file the only way to answer
 * them is to go looking through the app, which is the open-ended discovery the
 * catalogue exists to remove. This scan answers them once, mechanically, and
 * the catalogue's `dep:` / `file:` / `config:` / `env:` predicates resolve
 * against its output (`predicates.ts`).
 *
 * WHAT IT READS — and what it never does
 *  - `package.json`, `tsconfig*.json` (following relative `extends`),
 *    `angular.json`: parsed for the facts below.
 *  - `.env*.example` / `.env.template` / `.env.sample`: variable NAMES only.
 *    A value is never read into the output — not even a placeholder — and a
 *    real `.env` / `.env.local` is never opened at all.
 *  - The file TREE (names only, never contents) for test-file counts and the
 *    well-known config/setup files. `node_modules`, build output and VCS dirs
 *    are skipped.
 *
 * Output: `<root>/<out>/project-scan.json` (default `ui-graph-out/`).
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

// ===========================================================================
// Shape
// ===========================================================================

export type RunnerName = "vitest" | "karma" | "jest" | "playwright" | "cypress" | "jasmine";

export interface RunnerInfo {
  /** The runner's package version from the manifest, or null when not a dependency. */
  version: string | null;
  /** Root-relative config files found for it. */
  configs: string[];
}

export interface TestPatternCount {
  pattern: string;
  count: number;
}

export interface AngularProject {
  name: string;
  root: string;
  sourceRoot: string | null;
  projectType: string | null;
  prefix: string | null;
  /** The builder of the `test` target, when one is declared (karma / jest / vitest). */
  testBuilder: string | null;
  /** `options.karmaConfig` / `options.main` of the test target, root-relative. */
  testConfig: string | null;
  e2eBuilder: string | null;
}

export interface ProjectScan {
  schema: "qalc.project-scan/1";
  /** `package.json` name, or the root folder's name. */
  app: string;
  scanned: string;
  /** Whether a package.json was found and parsed. */
  manifest: boolean;
  deps: Record<string, string>;
  devDeps: Record<string, string>;
  peerDeps: Record<string, string>;
  optionalDeps: Record<string, string>;
  /** npm scripts whose name or command names a test runner — the rest are omitted. */
  testScripts: Record<string, string>;
  runners: Record<RunnerName, RunnerInfo>;
  configs: {
    /** Every tsconfig*.json at the root, root-relative. */
    tsconfig: string[];
    /** `compilerOptions.baseUrl` of the effective root tsconfig, or null. */
    baseUrl: string | null;
    /** `compilerOptions.paths`, merged across the `extends` chain (child wins). */
    tsconfigPaths: Record<string, string[]>;
    /** `angular.json` / `.angular.json` / `workspace.json`, or null. */
    angular: string | null;
  };
  tests: {
    patterns: TestPatternCount[];
    /** Distinct test files (a file matching two patterns counts once). */
    total: number;
    /** Top-level directories that hold test files, with counts — where tests live today. */
    dirs: Record<string, number>;
    /** True when the walk stopped at its file cap; counts are then a lower bound. */
    truncated: boolean;
  };
  env: {
    /** Example/template env files read (names only). */
    files: string[];
    /** Variable NAMES declared by those files. Never values. */
    declared: string[];
  };
  angular: { file: string; projects: AngularProject[] } | null;
  /**
   * Root-relative well-known files that exist: configs, test setup files,
   * env templates. The `file:` predicate answers from this list first.
   */
  files: string[];
}

// ===========================================================================
// Helpers
// ===========================================================================

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  "coverage",
  ".angular",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  ".vercel",
  ".output",
  "ui-graph-out",
  "playwright-report",
  "test-results",
  "storybook-static",
  "tmp",
  ".idea",
  ".vscode",
]);

const MAX_FILES = 60_000;
const MAX_DEPTH = 14;

const RUNNER_CONFIGS: Record<RunnerName, RegExp> = {
  vitest: /^vitest\.(config|workspace)\.[cm]?[jt]s$|^vitest\.workspace\.json$/,
  karma: /^karma\.conf(ig)?\.[cm]?[jt]s$/,
  jest: /^jest\.config\.[cm]?[jt]s$|^jest\.config\.json$/,
  playwright: /^playwright(\.[\w-]+)?\.config\.[cm]?[jt]s$/,
  cypress: /^cypress\.config\.[cm]?[jt]s$|^cypress\.json$/,
  jasmine: /^jasmine\.json$/,
};

const RUNNER_PACKAGES: Record<RunnerName, string[]> = {
  vitest: ["vitest"],
  karma: ["karma"],
  jest: ["jest"],
  playwright: ["@playwright/test", "playwright"],
  cypress: ["cypress"],
  jasmine: ["jasmine-core", "jasmine"],
};

/** Test-setup files a harness is wired through — names only, wherever they sit. */
const SETUP_FILE_RE =
  /^(setupTests|setup-tests|test-setup|vitest\.setup|jest\.setup|setupFiles?)\.[cm]?[jt]sx?$|^test\.ts$|^trace\.fixture\.ts$|^auth\.setup\.ts$/;

const TEST_PATTERNS: { pattern: string; re: RegExp }[] = [
  { pattern: "*.spec.ts", re: /\.spec\.ts$/ },
  { pattern: "*.spec.tsx", re: /\.spec\.tsx$/ },
  { pattern: "*.test.ts", re: /\.test\.ts$/ },
  { pattern: "*.test.tsx", re: /\.test\.tsx$/ },
  { pattern: "*.spec.js|jsx", re: /\.spec\.[cm]?jsx?$/ },
  { pattern: "*.test.js|jsx", re: /\.test\.[cm]?jsx?$/ },
  { pattern: "*.e2e-spec.ts", re: /\.e2e-spec\.ts$/ },
  { pattern: "*.cy.ts|js", re: /\.cy\.[jt]sx?$/ },
  { pattern: "*.staged.ts|tsx", re: /\.staged\.[jt]sx?$/ },
  { pattern: "__tests__/**", re: /(^|\/)__tests__\/.+\.[cm]?[jt]sx?$/ },
];

const ENV_TEMPLATE_RE = /^\.env(\.[\w-]+)*\.(example|template|sample)$|^\.env\.(example|template|sample)(\.[\w-]+)*$/i;

const toPosix = (p: string) => p.replace(/\\/g, "/");

/** JSON with comments and trailing commas — tsconfig and angular.json allow both. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === "\\" && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1").replace(/^﻿/, ""));
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = parseJsonc(fs.readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function strMap(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (typeof val === "string") out[k] = val;
  return out;
}

/** Variable names from a dotenv-style file. Values are discarded unread. */
export function envNames(text: string): string[] {
  const names = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=/.exec(raw);
    if (m) names.add(m[1]!);
  }
  return [...names].sort();
}

/** `compilerOptions.paths` + `baseUrl` merged along relative `extends` (child wins). */
function tsconfigFacts(file: string): { baseUrl: string | null; paths: Record<string, string[]> } {
  const chain: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let cur: string | null = file;
  for (let hop = 0; cur && hop < 6 && !seen.has(cur); hop++) {
    seen.add(cur);
    const json = readJson(cur);
    if (!json) break;
    chain.unshift(json);
    const ext = json["extends"];
    // Package-based extends (`@tsconfig/node20`) live in node_modules; only a
    // relative extends is followed — the scan never walks dependencies.
    cur =
      typeof ext === "string" && ext.startsWith(".")
        ? path.resolve(path.dirname(cur), ext.endsWith(".json") ? ext : `${ext}.json`)
        : null;
  }
  let baseUrl: string | null = null;
  const paths: Record<string, string[]> = {};
  for (const json of chain) {
    const co = json["compilerOptions"] as Record<string, unknown> | undefined;
    if (!co) continue;
    if (typeof co["baseUrl"] === "string") baseUrl = co["baseUrl"] as string;
    const p = co["paths"];
    if (p && typeof p === "object")
      for (const [k, v] of Object.entries(p as Record<string, unknown>))
        if (Array.isArray(v)) paths[k] = v.filter((x): x is string => typeof x === "string");
  }
  return { baseUrl, paths };
}

function angularFacts(root: string, rel: string): { file: string; projects: AngularProject[] } | null {
  const json = readJson(path.join(root, rel));
  if (!json) return null;
  const projects: AngularProject[] = [];
  const projs = json["projects"];
  if (projs && typeof projs === "object")
    for (const [name, raw] of Object.entries(projs as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const p = raw as Record<string, unknown>;
      const targets = (p["architect"] ?? p["targets"]) as Record<string, unknown> | undefined;
      const tgt = (k: string) => (targets?.[k] ?? null) as Record<string, unknown> | null;
      const test = tgt("test");
      const e2e = tgt("e2e");
      const testOpts = (test?.["options"] ?? {}) as Record<string, unknown>;
      const testConfig =
        typeof testOpts["karmaConfig"] === "string"
          ? (testOpts["karmaConfig"] as string)
          : typeof testOpts["jestConfig"] === "string"
            ? (testOpts["jestConfig"] as string)
            : typeof testOpts["main"] === "string"
              ? (testOpts["main"] as string)
              : null;
      projects.push({
        name,
        root: typeof p["root"] === "string" ? (p["root"] as string) : "",
        sourceRoot: typeof p["sourceRoot"] === "string" ? (p["sourceRoot"] as string) : null,
        projectType: typeof p["projectType"] === "string" ? (p["projectType"] as string) : null,
        prefix: typeof p["prefix"] === "string" ? (p["prefix"] as string) : null,
        testBuilder: typeof test?.["builder"] === "string" ? (test["builder"] as string) : (typeof test?.["executor"] === "string" ? (test["executor"] as string) : null),
        testConfig: testConfig ? toPosix(testConfig) : null,
        e2eBuilder: typeof e2e?.["builder"] === "string" ? (e2e["builder"] as string) : null,
      });
    }
  return { file: rel, projects };
}

// ===========================================================================
// The scan
// ===========================================================================

export function scanProject(rootIn: string): ProjectScan {
  const root = path.resolve(rootIn);
  const pkg = readJson(path.join(root, "package.json"));
  const deps = strMap(pkg?.["dependencies"]);
  const devDeps = strMap(pkg?.["devDependencies"]);
  const peerDeps = strMap(pkg?.["peerDependencies"]);
  const optionalDeps = strMap(pkg?.["optionalDependencies"]);
  const allDeps = { ...optionalDeps, ...peerDeps, ...deps, ...devDeps };

  const testScripts: Record<string, string> = {};
  for (const [k, v] of Object.entries(strMap(pkg?.["scripts"])))
    if (/test|e2e|spec|playwright|vitest|karma|jest|cypress/i.test(`${k} ${v}`)) testScripts[k] = v;

  // --- the tree walk: names only -------------------------------------------
  const files = new Set<string>();
  const runnerConfigs: Record<RunnerName, string[]> = {
    vitest: [], karma: [], jest: [], playwright: [], cypress: [], jasmine: [],
  };
  const counts = new Map<string, number>(TEST_PATTERNS.map((p) => [p.pattern, 0]));
  const dirs: Record<string, number> = {};
  const envFiles: string[] = [];
  let total = 0;
  let visited = 0;
  let truncated = false;

  const walk = (absDir: string, rel: string, depth: number): void => {
    if (truncated || depth > MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(path.join(absDir, e.name), r, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      if (++visited > MAX_FILES) {
        truncated = true;
        return;
      }
      const name = e.name;
      for (const [runner, re] of Object.entries(RUNNER_CONFIGS) as [RunnerName, RegExp][])
        if (re.test(name)) {
          runnerConfigs[runner].push(r);
          files.add(r);
        }
      if (SETUP_FILE_RE.test(name) || /^tsconfig[\w.-]*\.json$/.test(name)) files.add(r);
      if (depth === 0 && ENV_TEMPLATE_RE.test(name)) envFiles.push(r);
      let hit = false;
      for (const p of TEST_PATTERNS)
        if (p.re.test(r)) {
          counts.set(p.pattern, (counts.get(p.pattern) ?? 0) + 1);
          hit = true;
        }
      if (hit) {
        total++;
        const top = r.includes("/") ? r.slice(0, r.indexOf("/")) : ".";
        dirs[top] = (dirs[top] ?? 0) + 1;
      }
    }
  };
  walk(root, "", 0);

  // --- env templates: names only ------------------------------------------
  const declared = new Set<string>();
  for (const f of envFiles.sort()) {
    files.add(f);
    try {
      for (const n of envNames(fs.readFileSync(path.join(root, f), "utf8"))) declared.add(n);
    } catch {
      /* unreadable — listed, contributes no names */
    }
  }

  // --- tsconfig -------------------------------------------------------------
  const tsconfig = fs
    .readdirSync(root)
    .filter((f) => /^tsconfig[\w.-]*\.json$/.test(f))
    .sort();
  const rootTs = tsconfig.includes("tsconfig.json") ? "tsconfig.json" : tsconfig.includes("tsconfig.base.json") ? "tsconfig.base.json" : tsconfig[0];
  const ts = rootTs ? tsconfigFacts(path.join(root, rootTs)) : { baseUrl: null, paths: {} };
  // An Angular app keeps its aliases in tsconfig.base.json or tsconfig.app.json
  // as often as in tsconfig.json; union them, the root file winning.
  for (const extra of tsconfig.filter((f) => f !== rootTs && /^tsconfig\.(base|app)\.json$/.test(f))) {
    const more = tsconfigFacts(path.join(root, extra));
    for (const [k, v] of Object.entries(more.paths)) if (!(k in ts.paths)) ts.paths[k] = v;
    if (ts.baseUrl === null) ts.baseUrl = more.baseUrl;
  }

  // --- angular.json ---------------------------------------------------------
  const ngFile = ["angular.json", ".angular.json", "workspace.json"].find((f) => fs.existsSync(path.join(root, f))) ?? null;
  const angular = ngFile ? angularFacts(root, ngFile) : null;
  if (ngFile) files.add(ngFile);
  if (pkg) files.add("package.json");

  const runners = {} as Record<RunnerName, RunnerInfo>;
  for (const r of Object.keys(RUNNER_CONFIGS) as RunnerName[]) {
    const pkgName = RUNNER_PACKAGES[r].find((n) => n in allDeps);
    runners[r] = { version: pkgName ? allDeps[pkgName]! : null, configs: runnerConfigs[r].sort() };
  }

  return {
    schema: "qalc.project-scan/1",
    app: typeof pkg?.["name"] === "string" ? (pkg["name"] as string) : path.basename(root),
    scanned: new Date().toISOString(),
    manifest: !!pkg,
    deps,
    devDeps,
    peerDeps,
    optionalDeps,
    testScripts,
    runners,
    configs: {
      tsconfig,
      baseUrl: ts.baseUrl,
      tsconfigPaths: ts.paths,
      angular: ngFile,
    },
    tests: {
      patterns: TEST_PATTERNS.map((p) => ({ pattern: p.pattern, count: counts.get(p.pattern) ?? 0 })),
      total,
      dirs,
      truncated,
    },
    env: { files: envFiles.sort(), declared: [...declared].sort() },
    angular,
    files: [...files].sort(),
  };
}

/** Where the scan is written / read: `<outDir>/project-scan.json`. */
export function projectScanPath(outDir: string): string {
  return path.join(outDir, "project-scan.json");
}

export function writeProjectScan(outDir: string, scan: ProjectScan): string {
  fs.mkdirSync(outDir, { recursive: true });
  const file = projectScanPath(outDir);
  fs.writeFileSync(file, JSON.stringify(scan, null, 2) + "\n", "utf8");
  return file;
}

/** Read a previously written scan. Missing, unparseable or foreign-schema => null. */
export function readProjectScan(outDir: string): ProjectScan | null {
  const file = projectScanPath(outDir);
  if (!fs.existsSync(file)) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as ProjectScan;
    return v && v.schema === "qalc.project-scan/1" ? v : null;
  } catch {
    return null;
  }
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url.toLowerCase() === pathToFileURL(path.resolve(entry)).href.toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const root = path.resolve(arg("root", null) ?? process.cwd());
  const outDir = path.resolve(root, arg("out", null) ?? "ui-graph-out");
  if (!fs.existsSync(root)) {
    console.error(`[scan] root does not exist: ${root}`);
    process.exit(2);
  }
  const scan = scanProject(root);
  const file = writeProjectScan(outDir, scan);
  if (process.argv.includes("--json")) console.log(JSON.stringify(scan));
  else {
    const runners = (Object.entries(scan.runners) as [RunnerName, RunnerInfo][])
      .filter(([, r]) => r.version || r.configs.length)
      .map(([n, r]) => `${n}${r.version ? `@${r.version}` : ""}${r.configs.length ? ` (${r.configs.length} config)` : ""}`);
    console.log(`[scan] ${scan.app}: ${Object.keys(scan.deps).length} deps, ${Object.keys(scan.devDeps).length} devDeps`);
    console.log(`[scan] runners: ${runners.join(", ") || "none"}`);
    console.log(`[scan] tests: ${scan.tests.total} file(s)${scan.tests.truncated ? " (walk capped — lower bound)" : ""}`);
    console.log(`[scan] env names declared: ${scan.env.declared.length} (from ${scan.env.files.join(", ") || "no template"})`);
    if (scan.angular) console.log(`[scan] angular projects: ${scan.angular.projects.map((p) => p.name).join(", ")}`);
    console.log(`[scan] wrote ${path.relative(root, file)}`);
  }
}
