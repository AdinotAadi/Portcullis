/**
 * Catalogue predicates — `dep:` and `file:` (TASKS.md T2.3), plus `config:` and
 * `env:` (G37). When `ui:scan` has written `project-scan.json`, every one of
 * them answers from it first (`buildPredicateContext` loads it); without one,
 * each behaves exactly as it did before the scan existed.
 *
 * WHY THESE TWO FIRST
 * -------------------
 * Every predicate the detector had until now reads the graph: element text,
 * roles, API paths, routes. That works while the thing being detected has an
 * accessible name — and fails completely when it does not. A camera capture
 * step renders as a `<video>` with a canvas overlay; a PDF viewer renders as a
 * canvas or an iframe. Neither carries a label, so no amount of text matching
 * finds them, and a detector that guesses from the word "camera" in a button
 * will both miss real cases and invent false ones.
 *
 * The dependency manifest does not guess. `face-api.js` in `package.json`
 * proves a face/liveness pipeline exists in this app; `pdfjs-dist` proves a PDF
 * is rendered rather than downloaded. That is why the catalogue (§3) calls
 * `dep:` and `file:` "the two extensions worth building first: they are
 * decisive where text-matching is a guess".
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readProjectScan, type ProjectScan } from "./scan-project.js";

/** Everything a predicate may read. Built once per app, then reused. */
export interface PredicateContext {
  /** App root — `file:` is resolved against it. */
  root: string;
  /** Union of dependencies, devDependencies, peer and optional. */
  deps: Record<string, string>;
  /** Hook names the scanner found, lowercased, deduped across components. */
  hooks: Set<string>;
  /**
   * `ui:scan`'s `project-scan.json` (G37), when one exists under the output
   * dir. Present: `dep:` / `file:` / `config:` / `env:` answer from it first.
   * Absent (null): every predicate behaves exactly as before the scan existed
   * — `dep:` reads package.json, `file:` checks the disk, and `config:` /
   * `env:` fall back to the disk and the process environment.
   */
  scan: ProjectScan | null;
}

/** Read the dependency manifest once. Missing or unparseable => no deps. */
export function readDeps(root: string): Record<string, string> {
  const p = path.join(root, "package.json");
  if (!fs.existsSync(p)) return {};
  try {
    const pkg = JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
    return {
      ...((pkg.dependencies as Record<string, string>) ?? {}),
      ...((pkg.devDependencies as Record<string, string>) ?? {}),
      ...((pkg.peerDependencies as Record<string, string>) ?? {}),
      ...((pkg.optionalDependencies as Record<string, string>) ?? {}),
    };
  } catch {
    return {};
  }
}

/** The union a `dep:` predicate matches against, from a project scan. */
export function depsFromScan(scan: ProjectScan): Record<string, string> {
  return { ...scan.optionalDeps, ...scan.peerDeps, ...scan.deps, ...scan.devDeps };
}

/**
 * Build the context once. `outDir` is where `ui:scan` wrote
 * `project-scan.json` (default `<root>/ui-graph-out`); pass `scan: null` to
 * ignore any scan on disk (the pre-G37 behaviour, used by tests).
 */
export function buildPredicateContext(
  root: string,
  hooks: Iterable<string> = [],
  opts: { outDir?: string; scan?: ProjectScan | null } = {},
): PredicateContext {
  const scan =
    opts.scan !== undefined ? opts.scan : readProjectScan(opts.outDir ?? path.join(root, "ui-graph-out"));
  return {
    root,
    deps: scan && scan.manifest ? depsFromScan(scan) : readDeps(root),
    hooks: new Set([...hooks].map((h) => h.toLowerCase())),
    scan,
  };
}

/**
 * Turn one catalogue pattern into a matcher.
 *
 * Patterns are the ones the catalogue already writes, so the document and the
 * evaluator stay one vocabulary:
 *   `face-api.js`      exact package name
 *   `@tensorflow*`     trailing wildcard (scoped families)
 *   `*recorder*`       contains
 *
 * `.` is literal — package names are full of dots (`face-api.js`), and a regex
 * dot here would match `face-apiXjs` and, worse, read as "any package".
 */
function patternToRe(pattern: string): RegExp {
  const escaped = pattern.trim().replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\*/g, ".*")}$`, "i");
}

/**
 * `dep:a|b|c` — true when ANY alternative is present in the manifest.
 * Alternatives are `|`-separated exactly as the catalogue writes them.
 */
export function depMatches(ctx: PredicateContext, spec: string): string[] {
  const names = Object.keys(ctx.deps);
  const hits: string[] = [];
  for (const alt of spec.split("|")) {
    const re = patternToRe(alt);
    for (const n of names) if (re.test(n) && !hits.includes(n)) hits.push(n);
  }
  return hits;
}

/**
 * `file:<path>` — existence, app-root-relative. A trailing `*` is allowed so
 * the catalogue can write `file:e2e/qalc/support/*`; anything richer is
 * deliberately not supported, because a real glob engine here would invite
 * predicates that walk the source tree, which is the discovery this phase
 * exists to remove.
 */
export function fileExists(ctx: PredicateContext, spec: string): boolean {
  const rel = spec.trim();
  if (!rel) return false;
  // The scan's inventory answers first; the disk is the fallback, because a
  // scan lists only well-known files and a setup may have created one since.
  if (ctx.scan) {
    const norm = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    const re = rel.includes("*") ? patternToRe(norm) : null;
    if (ctx.scan.files.some((f) => (re ? re.test(f) : f === norm))) return true;
  }
  if (!rel.includes("*")) return fs.existsSync(path.resolve(ctx.root, rel));
  const dir = path.resolve(ctx.root, path.dirname(rel.replace(/\*/g, "")));
  if (!fs.existsSync(dir)) return false;
  const re = patternToRe(path.basename(rel));
  try {
    return fs.readdirSync(dir).some((f) => re.test(f));
  } catch {
    return false;
  }
}

/**
 * `config:<name>` — which config files the project has for a named tool.
 *
 *   config:vitest | karma | jest | playwright | cypress | jasmine   runner config files
 *   config:angular                                                  angular.json
 *   config:tsconfig                                                 tsconfig*.json
 *   config:tsconfigPaths                                            one entry per path alias
 *
 * `|` separates alternatives, as for `dep:`. Returns root-relative files (or
 * alias keys). From the scan when there is one; without a scan, only the
 * app ROOT is checked for a conventional file name — never a tree walk.
 */
export function configMatches(ctx: PredicateContext, spec: string): string[] {
  const hits: string[] = [];
  const add = (xs: string[]) => {
    for (const x of xs) if (!hits.includes(x)) hits.push(x);
  };
  for (const raw of spec.split("|")) {
    const name = raw.trim();
    if (!name) continue;
    if (ctx.scan) {
      const s = ctx.scan;
      if (name === "angular") add(s.configs.angular ? [s.configs.angular] : []);
      else if (name === "tsconfig") add(s.configs.tsconfig);
      else if (name === "tsconfigPaths") add(Object.keys(s.configs.tsconfigPaths));
      else if (name in s.runners) add(s.runners[name as keyof typeof s.runners].configs);
      continue;
    }
    const rootFiles = (() => {
      try {
        return fs.readdirSync(ctx.root);
      } catch {
        return [] as string[];
      }
    })();
    const byName: Record<string, RegExp> = {
      vitest: /^vitest\.(config|workspace)\.[cm]?[jt]s$/,
      karma: /^karma\.conf(ig)?\.[cm]?[jt]s$/,
      jest: /^jest\.config\.[cm]?[jt]s$|^jest\.config\.json$/,
      playwright: /^playwright(\.[\w-]+)?\.config\.[cm]?[jt]s$/,
      cypress: /^cypress\.config\.[cm]?[jt]s$/,
      jasmine: /^jasmine\.json$/,
      angular: /^angular\.json$/,
      tsconfig: /^tsconfig[\w.-]*\.json$/,
    };
    const re = byName[name];
    if (re) add(rootFiles.filter((f) => re.test(f)).sort());
  }
  return hits;
}

/**
 * `env:<VAR>` — variable NAMES, never values. A name matches when the app
 * declares it (`.env*.example` via the scan) or it is set in the process
 * environment. Patterns as for `dep:` (`E2E_*`, `A|B`).
 */
export function envMatches(
  ctx: PredicateContext,
  spec: string,
  env: NodeJS.ProcessEnv = process.env,
): { declared: string[]; set: string[] } {
  const declared: string[] = [];
  const set: string[] = [];
  const names = Object.keys(env).filter((k) => (env[k] ?? "").trim() !== "");
  for (const alt of spec.split("|")) {
    const re = patternToRe(alt);
    for (const n of ctx.scan?.env.declared ?? []) if (re.test(n) && !declared.includes(n)) declared.push(n);
    for (const n of names) if (re.test(n) && !set.includes(n)) set.push(n);
  }
  return { declared: declared.sort(), set: set.sort() };
}

/** `hook~/re/` — the scanner already records hook names; nothing read them. */
export function hookMatches(ctx: PredicateContext, re: RegExp): string[] {
  return [...ctx.hooks].filter((h) => re.test(h)).sort();
}

/** Collect every hook name on every component node, for the context. */
export function hooksFromGraph(nodes: { type: string; hooks?: unknown }[]): string[] {
  const out = new Set<string>();
  for (const n of nodes) {
    if (n.type !== "component" || !Array.isArray(n.hooks)) continue;
    for (const h of n.hooks) if (typeof h === "string") out.add(h);
  }
  return [...out].sort();
}
