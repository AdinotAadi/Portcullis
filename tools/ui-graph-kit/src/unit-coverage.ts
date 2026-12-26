/**
 * ui:unit-coverage — the unit suite's coverage axis.
 *
 * Its own file, its own ladder, its own vocabulary. Never folded into the E2E
 * tier ladder (decision 49/50): `runtime-proven` and `executed-green` are
 * different kinds of evidence about different things, and no function, field
 * or column is shared between them (gate-policy invariant §8). There is no
 * combined number anywhere in this file, by design.
 *
 * THE LADDER
 * ----------
 *   none          nothing references this module
 *   imported      a test file imports it but never uses the binding
 *   partial       SOME exports are asserted, others are not
 *   asserted      EVERY testable export is asserted
 *   executed-green every export asserted AND a recorded run shows it passing
 *
 * `partial` exists because the ladder was previously scored per MODULE: a file
 * exporting 13 schemas of which 3 were tested read as fully covered, which is
 * the kind of number that stops people looking. Coverage is now the fraction of
 * a module's own exports that are asserted, and the rung says so.
 *
 * `executed-green` is the TOP of this ladder and is never written as
 * `runtime-proven` (decision 35): a jsdom pass is real evidence on this axis
 * and no evidence at all on the automation axis.
 *
 * THE HUMAN CORPUS IS MEASURED, NEVER AMENDED
 * -------------------------------------------
 * These apps already contain human-authored vitest files. QALC counts them —
 * a module a human already tested is a module QALC should not re-target — but
 * never edits them (decision 38). A QALC test can be amended against a stated
 * intent (its packet, its spec, a reviewed Gate B decision); a human test has
 * neither, so amending it would be QALC rewriting someone's test from
 * inference. Where a human test's imports no longer match the module's
 * exports, that is reported as `humanDrift[]` and actioned by nobody.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { computeUnitCoverage, type UnitCoverage } from "./unit-coverage.js";
 *
 * CLI use:
 *
 *   npx tsx unit-coverage.ts [--root .] [--out ui-graph-out] [--results <dir>]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import type { GraphNode, ModuleNode, UiGraph } from "./types.js";
import { detectAliases } from "./tsconfig-paths.js";
import { writeUnitViewer } from "./lane-viewer.js";
import { graphContentHash, testFileHashes } from "./provenance.js";
import { refreshDashboard } from "./dashboard.js";
import { inspectAngularHarness, ZONE_DIAGNOSIS } from "./harness.js";

const VERSION = "0.1";

// ===========================================================================
// Shapes
// ===========================================================================

export type UnitRung = "none" | "imported" | "partial" | "asserted" | "executed-green";

export interface TestFileRef {
  /** App-root-relative, forward slashes. */
  file: string;
  /** `qalc` when it carries a qalc-provenance header, else `human`. */
  origin: "qalc" | "human";
  /** Export names this file names somewhere in an assertion. */
  asserts: string[];
  /**
   * False when the file can never run: an Angular app whose own test entry
   * cannot load (N35/N42 — `ng test` exits 0 over ZERO tests). Such a file's
   * `asserts` are recorded but credit nothing (U20).
   */
  executable: boolean;
}

export interface ModuleCoverage {
  moduleId: string;
  file: string;
  specifier: string | null;
  kind: ModuleNode["kind"];
  /** Decision 54 — modules with no derivable oracle are excluded from the
   *  denominator and listed separately, never counted as failures. */
  oracle: "derivable" | "none";
  rung: UnitRung;
  exports: string[];
  assertedExports: string[];
  /** Exports with no assertion anywhere — the actionable half of "partial". */
  unassertedExports: string[];
  /** assertedExports / exports, 0-1. The number the rung is derived from. */
  exportCoverage: number;
  coveredBy: TestFileRef[];
  /** Test files that both assert this module and were seen passing. */
  greenFiles: string[];
}

export interface HumanDrift {
  file: string;
  moduleId: string;
  /** Names the test imports that the module no longer exports. */
  missingExports: string[];
  note: string;
}

export interface UnitCoverage {
  tool: "ui:unit-coverage";
  version: string;
  app: string;
  suite: "unit";
  generated: string;
  /** Ladder counts over DERIVABLE modules only — the honest denominator. */
  ladder: Record<UnitRung, number>;
  totals: {
    modules: number;
    derivable: number;
    /** Denominator for every percentage in this file. */
    denominator: number;
    assertedOrBetter: number;
    executedGreen: number;
    /** Derivable modules a human already tested — QALC should not re-target. */
    humanCovered: number;
  };
  /** Percentages, stated only over `derivable`. Never combined with any other axis. */
  pct: { asserted: number; executedGreen: number };
  modules: ModuleCoverage[];
  /** Modules excluded from the denominator, with the reason (decision 54). */
  nonCoverage: { moduleId: string; file: string; reason: string }[];
  humanDrift: HumanDrift[];
  /** True when a recorded run supplied execution evidence. */
  executionEvidence: boolean;
  /**
   * Set when the app's own test harness cannot load, so its human-authored
   * specs run zero tests and are credited nothing. Null when the harness is
   * fine or the app is not Angular.
   */
  harnessBroken: string | null;
  /** sha256 of the ui-graph.json this was computed against — lets consumers flag it stale. */
  graphHash?: string;
}

// ===========================================================================
// Reading the test corpus
// ===========================================================================

const TEST_FILE = /\.(test|spec)\.(tsx?|jsx?)$/;

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".git", "ui-graph-out"]);

export function findTestFiles(root: string, dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (TEST_FILE.test(e.name)) out.push(full);
    }
  };
  for (const d of dirs) {
    const abs = path.join(root, d);
    if (fs.existsSync(abs)) walk(abs);
  }
  return out;
}

/** What a test file imports and which of those names it asserts on. */
export function readTestFile(
  file: string,
  root: string,
  aliases: Record<string, string>,
): { origin: "qalc" | "human"; imports: Map<string, string[]>; asserted: Set<string> } {
  const text = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const origin: "qalc" | "human" = /qalc-provenance/.test(text) ? "qalc" : "human";
  /** resolved app-root-relative module file -> bound names */
  const imports = new Map<string, string[]>();
  const asserted = new Set<string>();
  const used = new Set<string>();
  let hasExpect = false;

  /** True when this identifier is part of an import/export declaration. */
  const isInsideImport = (n: ts.Node): boolean => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent)
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return true;
    return false;
  };

  const resolveSpec = (spec: string): string | null => {
    let base: string | null = null;
    if (spec.startsWith(".")) base = path.resolve(path.dirname(file), spec);
    else {
      const byLongest = Object.keys(aliases).sort((a, b) => b.length - a.length);
      for (const alias of byLongest) {
        if (spec !== alias && !spec.startsWith(alias + "/")) continue;
        base = path.join(root, aliases[alias], spec.slice(alias.length).replace(/^\//, ""));
        break;
      }
    }
    if (!base) return null; // a package
    for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
      const cand = base + ext;
      if (fs.existsSync(cand) && fs.statSync(cand).isFile())
        return path.relative(root, cand).replace(/\\/g, "/");
    }
    return null;
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      node.importClause &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const target = resolveSpec(node.moduleSpecifier.text);
      if (target) {
        const names: string[] = [];
        const c = node.importClause;
        if (c.name) names.push("default");
        if (c.namedBindings && ts.isNamedImports(c.namedBindings))
          for (const el of c.namedBindings.elements) names.push((el.propertyName ?? el.name).text);
        if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) names.push("*");
        imports.set(target, [...new Set([...(imports.get(target) ?? []), ...names])].sort());
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "expect"
    )
      hasExpect = true;

    // Every identifier used OUTSIDE an import statement.
    //
    // Deliberately wider than "appears inside `expect(...)`". The dominant
    // testing pattern computes first and asserts on the result —
    // `const r = schema.safeParse(x); expect(r.success).toBe(true)` — so the
    // module's own name never appears inside the assertion. Scoring that as
    // `imported` systematically under-counted exactly the modules most
    // thoroughly tested, which makes the ladder misleading in the one
    // direction that matters.
    if (ts.isIdentifier(node) && !isInsideImport(node)) used.add(node.text);

    ts.forEachChild(node, visit);
  };
  visit(sf);

  // An identifier only counts as asserted when the file actually asserts
  // something; a file with no `expect` is a fixture or a setup module.
  if (hasExpect) for (const n of used) asserted.add(n);
  return { origin, imports, asserted };
}

// ===========================================================================
// Execution evidence
// ===========================================================================

/**
 * Files a recorded run shows passing, app-root-relative — from `ui:unit-run`
 * (vitest) and `ui:karma-run` alike, which write the same shape.
 *
 * Takes several results files, oldest first: a later run's verdict on a file
 * replaces an earlier one's, so a file that went red after being green is not
 * counted.
 *
 * A run executes the STAGED file (`…/staged/<id>.staged.ts`) and promotion
 * then renames it to `…/<id>.spec.ts` (or `.test.ts`). The promoted name is
 * therefore added too — without it, a promoted test never matched its own
 * passing run and could not reach `executed-green`.
 *
 * A green result belongs to the exact file that ran. When the results record
 * its content hash (`run.fileHashes`) and `root` is given, a file — staged or
 * promoted — counts only while it still hashes the same: an amended test
 * never inherits the green of the version before it. Results written before
 * hashes were recorded are credited as they always were.
 */
export function greenFilesFrom(resultsFiles: string | string[] | null, root?: string): Set<string> {
  const verdict = new Map<string, { green: boolean; hash: string | null }>();
  const files = resultsFiles === null ? [] : Array.isArray(resultsFiles) ? resultsFiles : [resultsFiles];
  for (const resultsFile of files) {
    if (!fs.existsSync(resultsFile)) continue;
    try {
      const r = JSON.parse(fs.readFileSync(resultsFile, "utf8")) as {
        tests?: { file?: string; status?: string }[];
        run?: { fileHashes?: Record<string, string> };
      };
      const hashes = r.run?.fileHashes ?? {};
      const byFile = new Map<string, { pass: number; fail: number }>();
      for (const t of r.tests ?? []) {
        if (!t.file) continue;
        const f = t.file.replace(/\\/g, "/");
        const c = byFile.get(f) ?? { pass: 0, fail: 0 };
        if (t.status === "passed") c.pass++;
        else if (t.status === "failed") c.fail++;
        byFile.set(f, c);
      }
      // Green means: it ran, and nothing in it failed. A file with zero tests
      // is not green — that is the silent zero-collection case vitest-run.ts
      // reports, and it must never read as evidence.
      for (const [f, c] of byFile) {
        const v = { green: c.pass > 0 && c.fail === 0, hash: hashes[f] ?? null };
        verdict.set(f, v);
        const promoted = /^(.*)\/staged\/(.+)\.staged\.(tsx?)$/.exec(f);
        if (promoted)
          for (const kind of ["spec", "test"])
            verdict.set(`${promoted[1]}/${promoted[2]}.${kind}.${promoted[3]}`, v);
      }
    } catch {
      /* an unparseable results file is no evidence, not an error */
    }
  }
  const sameFile = (f: string, hash: string | null): boolean =>
    hash === null || root === undefined || testFileHashes(root, [f])[f] === hash;
  return new Set([...verdict].filter(([f, v]) => v.green && sameFile(f, v.hash)).map(([f]) => f));
}

/**
 * Every recorded results file for an app, oldest first: each pipeline run's
 * `runs/<run>/results/results.json`, then the kit's own default output. Used
 * when no `--results` is given, so a run's evidence is not silently ignored.
 */
export function discoverResultsFiles(root: string, outDir: string): string[] {
  const found: string[] = [];
  const runs = path.join(root, "runs");
  try {
    for (const d of fs.readdirSync(runs, { withFileTypes: true }))
      if (d.isDirectory()) {
        const f = path.join(runs, d.name, "results", "results.json");
        if (fs.existsSync(f)) found.push(f);
      }
  } catch {
    /* no runs directory — nothing recorded yet */
  }
  const own = path.join(outDir, "results.json");
  if (fs.existsSync(own)) found.push(own);
  return found
    .map((f) => ({ f, t: fs.statSync(f).mtimeMs }))
    .sort((a, b) => a.t - b.t)
    .map((x) => x.f);
}

// ===========================================================================
// The computation
// ===========================================================================

export function computeUnitCoverage(
  graph: UiGraph,
  opts: { root: string; srcDirs: string[]; resultsFile?: string | string[] | null },
): UnitCoverage {
  const modules = (graph.nodes as GraphNode[]).filter(
    (n): n is ModuleNode => n.type === "module",
  );
  const app = graph.nodes.find((n) => n.type === "app")?.label ?? "app";
  const aliases = detectAliases(opts.root);
  const testFiles = findTestFiles(opts.root, opts.srcDirs);
  const green = greenFilesFrom(opts.resultsFile ?? null, opts.root);
  // U20 / N35 / N42: when the APP's own test entry cannot load, every
  // human-authored spec runs zero tests while `ng test` exits 0. Counting
  // their assertions as coverage credits tests that have never executed.
  const harness = inspectAngularHarness(opts.root);
  const harnessBroken =
    harness.applicable && harness.brokenApp.length ? `${harness.brokenApp.join("; ")}. ${ZONE_DIAGNOSIS}` : null;

  const byFile = new Map(modules.map((m) => [m.file, m]));
  const cov = new Map<string, ModuleCoverage>();
  for (const m of modules)
    cov.set(m.id, {
      moduleId: m.id,
      file: m.file,
      specifier: m.moduleSpecifier,
      kind: m.kind,
      oracle: m.oracle,
      rung: "none",
      // Component exports are the COMPONENT lane's surface (U4): counting them here
      // double-counted a mixed module against both lanes.
      exports: m.exports.filter((e) => e.kind !== "type" && e.kind !== "component").map((e) => e.name),
      assertedExports: [],
      unassertedExports: [],
      exportCoverage: 0,
      coveredBy: [],
      greenFiles: [],
    });

  const humanDrift: HumanDrift[] = [];

  for (const abs of testFiles) {
    const rel = path.relative(opts.root, abs).replace(/\\/g, "/");
    const { origin, imports, asserted } = readTestFile(abs, opts.root, aliases);

    for (const [targetRel, names] of imports) {
      const mod = byFile.get(targetRel);
      if (!mod) continue;
      const c = cov.get(mod.id)!;

      const executable = !(harnessBroken && origin === "human");
      const assertedHere = executable ? names.filter((n) => n !== "*" && asserted.has(n)) : [];
      c.coveredBy.push({
        file: rel,
        origin,
        asserts: executable ? assertedHere : names.filter((n) => n !== "*" && asserted.has(n)),
        executable,
      });
      c.assertedExports = [...new Set([...c.assertedExports, ...assertedHere])].sort();

      // Provisional only — the final rung is computed per EXPORT below, once
      // every test file has been read. A single file can rarely assert a whole
      // module, so deciding the rung here is what produced the false "covered".
      c.rung = maxRung(c.rung, assertedHere.length ? "partial" : "imported");
      if (assertedHere.length && green.has(rel)) c.greenFiles.push(rel);

      // Decision 38: a human test naming an export the module no longer has
      // is reported, never fixed.
      if (origin === "human") {
        const exportNames = new Set(mod.exports.map((e) => e.name));
        const missing = names.filter((n) => n !== "*" && n !== "default" && !exportNames.has(n));
        if (missing.length)
          humanDrift.push({
            file: rel,
            moduleId: mod.id,
            missingExports: missing.sort(),
            note: "human-authored test imports names this module no longer exports — reported, never amended (decision 38)",
          });
      }
    }
  }

  // --- final rung, computed per EXPORT ------------------------------------
  // A module is only `asserted` when every one of its testable exports is.
  // Anything less is `partial`, and names what is missing.
  for (const c of cov.values()) {
    c.unassertedExports = c.exports.filter((e) => !c.assertedExports.includes(e)).sort();
    c.exportCoverage = c.exports.length
      ? Math.round((c.assertedExports.length / c.exports.length) * 100) / 100
      : 0;
    if (!c.coveredBy.length) {
      c.rung = "none";
    } else if (!c.assertedExports.length) {
      c.rung = "imported";
    } else if (c.unassertedExports.length) {
      c.rung = "partial";
    } else {
      c.rung = c.greenFiles.length ? "executed-green" : "asserted";
    }
  }

  const all = [...cov.values()].sort((a, b) => a.file.localeCompare(b.file));
  const derivable = all.filter((m) => m.oracle === "derivable");

  const ladder: Record<UnitRung, number> = {
    none: 0,
    imported: 0,
    partial: 0,
    asserted: 0,
    "executed-green": 0,
  };
  for (const m of derivable) ladder[m.rung]++;

  const denominator = derivable.length;
  // `partial` is deliberately NOT counted as covered — that conflation is the
  // defect this rung exists to expose.
  const assertedOrBetter = ladder.asserted + ladder["executed-green"];
  const pct = (n: number) => (denominator ? Math.round((n / denominator) * 1000) / 10 : 0);

  return {
    tool: "ui:unit-coverage",
    version: VERSION,
    app,
    suite: "unit",
    generated: new Date().toISOString(),
    ladder,
    totals: {
      modules: all.length,
      derivable: denominator,
      denominator,
      assertedOrBetter,
      executedGreen: ladder["executed-green"],
      humanCovered: derivable.filter((m) =>
        m.coveredBy.some((c) => c.origin === "human" && c.executable && c.asserts.length),
      ).length,
    },
    pct: { asserted: pct(assertedOrBetter), executedGreen: pct(ladder["executed-green"]) },
    modules: all,
    nonCoverage: all
      .filter((m) => m.oracle !== "derivable")
      .map((m) => ({
        moduleId: m.moduleId,
        file: m.file,
        reason: modules.find((x) => x.id === m.moduleId)?.oracleReason ?? "no-derivable-oracle",
      })),
    humanDrift,
    executionEvidence: green.size > 0,
    harnessBroken,
  };
}

const RUNG_ORDER: UnitRung[] = ["none", "imported", "partial", "asserted", "executed-green"];
const maxRung = (a: UnitRung, b: UnitRung): UnitRung =>
  RUNG_ORDER.indexOf(a) >= RUNG_ORDER.indexOf(b) ? a : b;

// ===========================================================================
// Report
// ===========================================================================

export function renderReport(c: UnitCoverage): string {
  const L: string[] = [];
  L.push(`# Unit suite — coverage`, ``);
  L.push(`app: ${c.app}  ·  generated: ${c.generated}`, ``);
  L.push(
    `Every number here is stated over **derivable modules only** (${c.totals.derivable} of ` +
      `${c.totals.modules}). Modules with no derivable oracle are excluded from the ` +
      `denominator and listed at the bottom with their reason — so this percentage cannot ` +
      `quietly mean "of the ones we felt like testing" (decision 54).`,
    ``,
  );
  L.push(
    `**No number on this page may be combined with automation coverage.** ` +
      `\`executed-green\` and \`runtime-proven\` are different evidence about different ` +
      `things (decisions 35/50, gate-policy invariant §8).`,
    ``,
  );
  if (c.harnessBroken)
    L.push(
      `> ⛔ **The app's own test harness cannot load**, so its human-authored specs run ZERO ` +
        `tests. Their assertions are listed but credited nothing (\`executable: false\`). ` +
        `Cause: ${c.harnessBroken}`,
      ``,
    );
  if (!c.executionEvidence)
    L.push(
      `> ⚠️ **static (baseline not run)** — no recorded \`ui:unit-run\` supplied execution ` +
        `evidence, so no module can sit above \`asserted\`. Nothing here should be read as ` +
        `proof that a test passes.`,
      ``,
    );

  L.push(`## Ladder`, ``);
  L.push(`| rung | modules | meaning |`, `|---|---|---|`);
  L.push(`| \`none\` | ${c.ladder.none} | nothing references it |`);
  L.push(`| \`imported\` | ${c.ladder.imported} | a test imports it but never uses the binding |`);
  L.push(`| \`partial\` | ${c.ladder.partial} | **some** exports asserted, others not — NOT counted as covered |`);
  L.push(`| \`asserted\` | ${c.ladder.asserted} | **every** testable export is asserted |`);
  L.push(
    `| \`executed-green\` | ${c.ladder["executed-green"]} | a recorded run shows that test passing |`,
  );
  L.push(``);
  L.push(
    `**asserted or better: ${c.totals.assertedOrBetter}/${c.totals.denominator} (${c.pct.asserted}%)**  ·  ` +
      `**executed-green: ${c.totals.executedGreen}/${c.totals.denominator} (${c.pct.executedGreen}%)**`,
    ``,
  );
  L.push(
    `${c.totals.humanCovered} derivable module(s) are already asserted by the app's own ` +
      `human-authored tests. Those are measured, never amended (decision 38), and QALC should ` +
      `not re-target them.`,
    ``,
  );

  L.push(`## Derivable modules`, ``);
  L.push(
    `| module | kind | rung | asserted | unasserted exports | covered by |`,
    `|---|---|---|---|---|---|`,
  );
  for (const m of c.modules.filter((x) => x.oracle === "derivable"))
    L.push(
      `| \`${m.specifier ?? m.file}\` | ${m.kind} | \`${m.rung}\` | ` +
        `${m.assertedExports.length}/${m.exports.length} | ` +
        `${m.unassertedExports.length ? m.unassertedExports.map((e) => `\`${e}\``).join(", ") : "—"} | ` +
        `${m.coveredBy.length ? m.coveredBy.map((f) => `${f.file} (${f.origin})`).join("<br>") : "—"} |`,
    );
  L.push(``);

  if (c.humanDrift.length) {
    L.push(`## Human-test drift — reported, never actioned`, ``);
    L.push(`| test file | module | names no longer exported |`, `|---|---|---|`);
    for (const d of c.humanDrift)
      L.push(`| ${d.file} | \`${d.moduleId}\` | ${d.missingExports.map((n) => `\`${n}\``).join(", ")} |`);
    L.push(``);
  }

  L.push(`## Excluded from the denominator (decision 54)`, ``);
  L.push(`${c.nonCoverage.length} module(s) have no derivable oracle. See \`qa/non-coverage.md\`.`, ``);
  return L.join("\n");
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : fallback;
}

function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const graphFile = path.join(outDir, "ui-graph.json");
  if (!fs.existsSync(graphFile)) {
    console.error(`[unit-coverage] no graph at ${graphFile}. Run \`ui:graph\` first.`);
    return 2;
  }
  const graphRaw = fs.readFileSync(graphFile);
  const graph = JSON.parse(graphRaw.toString("utf8")) as UiGraph;
  const modules = (graph.nodes as GraphNode[]).filter((n) => n.type === "module");
  if (!modules.length) {
    console.error(`[unit-coverage] the graph has no \`module\` nodes — re-run \`ui:graph\` (T1.2).`);
    return 2;
  }

  const srcDirs = ["client", "src", "app"].filter((d) => fs.existsSync(path.join(root, d)));
  const resultsArg = arg("results", null);
  // An explicit --results is honoured as given; otherwise every recorded
  // run is read, so passing runs are never silently ignored.
  const resultsFile = resultsArg
    ? path.resolve(root, resultsArg.endsWith(".json") ? resultsArg : path.join(resultsArg, "results.json"))
    : discoverResultsFiles(root, outDir);

  const c = computeUnitCoverage(graph, { root, srcDirs, resultsFile });
  c.graphHash = graphContentHash(graphRaw);

  const qaDir = path.join(outDir, "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  fs.writeFileSync(path.join(qaDir, "unit-coverage.json"), JSON.stringify(c, null, 2), "utf8");
  fs.writeFileSync(path.join(qaDir, "unit-coverage.md"), renderReport(c), "utf8");
  const html = writeUnitViewer(outDir, graph, c);
  const dash = refreshDashboard(root, outDir);

  console.log(
    `[unit-coverage] ${c.totals.derivable}/${c.totals.modules} derivable · ` +
      `asserted ${c.totals.assertedOrBetter} (${c.pct.asserted}%) · ` +
      `executed-green ${c.totals.executedGreen} (${c.pct.executedGreen}%)` +
      (c.executionEvidence ? "" : "  [static — baseline not run]"),
  );
  console.log(
    `[unit-coverage] ladder: none ${c.ladder.none} · imported ${c.ladder.imported} · partial ${c.ladder.partial} · asserted ${c.ladder.asserted} · executed-green ${c.ladder["executed-green"]}`,
  );
  if (c.totals.humanCovered)
    console.log(`[unit-coverage] ${c.totals.humanCovered} already covered by human-authored tests (measured, never amended)`);
  if (c.humanDrift.length)
    console.log(`[unit-coverage] ${c.humanDrift.length} human-test drift row(s) — reported, never actioned`);
  console.log(`[unit-coverage] wrote ${path.relative(root, path.join(qaDir, "unit-coverage.md")).replace(/\\/g, "/")}`);
  console.log(`[unit-coverage] wrote ${path.relative(root, html).replace(/\\/g, "/")}  <- open this`);
  if (dash) console.log(`[unit-coverage] refreshed ${path.relative(root, dash).replace(/\\/g, "/")}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
