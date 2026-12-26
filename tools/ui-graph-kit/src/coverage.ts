/**
 * E2E coverage checker.
 *
 * Joins three sources against the UI graph:
 *   1. TypeScript specs in client/e2e   (parsed with the TS compiler API)
 *   2. The Java + TestNG suite          (regex — lossy, and says so)
 *   3. Runtime traces in ui-trace/      (what was actually interacted with)
 *
 * Reports element coverage (axis 2), API coverage (axis 3), plus route and
 * guard coverage, and emits the ranked backlog of untested surface.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { computeCoverage, parseTsSpecs, parseJavaSuite, parseTraces }
 *     from "./coverage.js";
 *   const report = computeCoverage(graph, { ts, java, runtime }, { graphHash });
 *
 * The locator-key algebra lives in keys.ts and the tier predicates in
 * tiers.ts — import those directly; do not re-implement the join.
 *
 * CLI use (unchanged):
 *
 *   npx tsx scripts/ui-graph/coverage.ts [--root .] [--out ui-graph-out]
 *
 * Join rules (in order):
 *   - role-only keys never establish coverage (`strong`);
 *   - a runtime hit only counts for an element on the route its URL matches;
 *   - exact keys (testid:/id:) establish coverage on their own;
 *   - any other (weak-family) key establishes coverage only when it resolves
 *     to exactly ONE element within the route bucket it applies to — a key
 *     matching several elements on the same route credits NONE of them and
 *     is recorded in `ambiguousHits`;
 *   - route-less elements are credited only by exact keys, or by a weak key
 *     that is globally unique across the whole graph.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { parseYamlFile, resolveApp } from "./preflight.js";
import { writeViewer } from "./viewer.js";
import { refreshDashboard } from "./dashboard.js";
import { readBacklog, writeCoverageReport } from "./coverage-report.js";
import {
  elementKeys,
  isExactKind,
  keyBare,
  norm,
  prefixOverlaps,
  selectorKeys,
  strong,
  type Key,
} from "./keys.js";
import { buildTiers, isBlocked } from "./tiers.js";
import type { ApiNode, ElementNode, RouteNode, UiGraph } from "./types.js";
import { graphContentHash } from "./provenance.js";

// -- corpus types ----------------------------------------------------------

export interface Usage {
  keys: Key[];
  source: string;
  origin: "ts" | "java" | "runtime";
  raw: string;
  /** Runtime only: the URL the element was touched on, which disambiguates
   *  identical keys living in different screens (two `#email` inputs). */
  url?: string;
}

export interface TsCorpus {
  usages: Usage[];
  visited: string[];
  files: number;
  /**
   * Files matched by the walk but skipped as unit/component tests (decision 44).
   * Reported, never silently dropped — a non-zero count here usually means
   * `--specs` is pointed too high up the tree.
   */
  skipped: number;
}

export interface JavaCorpus {
  usages: Usage[];
  visited: string[];
  /** Total locator call sites seen, resolved or not. */
  sites: number;
  resolved: number;
  files: number;
}

export interface TraceCorpus {
  usages: Usage[];
  visited: string[];
  rows: number;
  tests: Set<string>;
  files: number;
  /** Rows dropped because their URL is outside the app's base path. */
  foreign?: number;
}

export interface Corpora {
  ts: TsCorpus;
  java: JavaCorpus;
  runtime: TraceCorpus;
}

// -- corpus: TypeScript specs ---------------------------------------------

const GETBY = new Set([
  "getByRole",
  "getByTestId",
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByTitle",
  "getByAltText",
  "locator",
]);

/**
 * Modules whose presence proves a file is a unit/component test, not an E2E
 * spec. Testing Library exposes the same `getByRole`/`getByText` names as
 * Playwright, so without this check a `--specs` root sitting above a
 * `__tests__/` dir silently inflates E2E static coverage with jsdom queries
 * that never drove a browser (decision 44). `idv-user-frontend` already has 23
 * vitest files named `*.spec.ts`/`*.spec.tsx`, so the collision is live.
 */
const UNIT_TEST_MODULES = [/^vitest$/, /^@testing-library\//, /^@jest\/globals$/];

/** True when any import/export/require specifier names a unit-test module. */
function isUnitTestFile(sf: ts.SourceFile): boolean {
  let found = false;
  const check = (spec: string) => {
    if (UNIT_TEST_MODULES.some((re) => re.test(spec))) found = true;
  };
  const visit = (node: ts.Node) => {
    if (found) return;
    // `import … from "x"` and `export … from "x"`
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      check(node.moduleSpecifier.text);
    // `import x = require("x")`
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const e = node.moduleReference.expression;
      if (ts.isStringLiteral(e)) check(e.text);
    }
    // `require("x")` and dynamic `import("x")`
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    )
      check((node.arguments[0] as ts.StringLiteral).text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

export function parseTsSpecs(dir: string): TsCorpus {
  const usages: Usage[] = [];
  const visited: string[] = [];
  let files = 0;
  let skipped = 0;
  if (!fs.existsSync(dir)) return { usages, visited, files, skipped };

  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(spec|test)\.ts$/.test(e.name)) parseOne(full);
    }
  };

  const parseOne = (file: string) => {
    const sf = ts.createSourceFile(
      file,
      fs.readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    // Decision 44 — before anything is collected, and counted so the skip is
    // visible rather than a silent difference in the corpus line.
    if (isUnitTestFile(sf)) {
      skipped++;
      return;
    }
    files++;
    const rel = path.relative(process.cwd(), file).replace(/\\/g, "/");
    const lit = (n: ts.Node): string | null => {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
      if (ts.isTemplateExpression(n)) return n.head.text + "${}";
      return null;
    };

    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const fn = node.expression.name.text;

        if ((fn === "goto" || fn === "navigate") && node.arguments[0]) {
          const v = lit(node.arguments[0]) ?? node.arguments[0].getText(sf);
          const m = /(\/[A-Za-z0-9/_:-]*)/.exec(v);
          if (m) visited.push(m[1]);
        }

        if (GETBY.has(fn) && node.arguments.length) {
          const first = lit(node.arguments[0]);
          const raw = node.getText(sf).slice(0, 120);
          if (first !== null) {
            let keys: Key[] = [];
            if (fn === "locator") keys = selectorKeys(first);
            else if (fn === "getByTestId") keys = [`testid:${norm(first)}`];
            else if (fn === "getByPlaceholder") keys = [`placeholder:${norm(first)}`];
            else if (fn === "getByLabel") keys = [`label:${norm(first)}`, `text:${norm(first)}`];
            else if (fn === "getByText") keys = [`text:${norm(first)}`];
            else if (fn === "getByTitle" || fn === "getByAltText") keys = [`text:${norm(first)}`];
            else if (fn === "getByRole") {
              const opts = node.arguments[1];
              let name: string | null = null;
              if (opts && ts.isObjectLiteralExpression(opts))
                for (const p of opts.properties)
                  if (ts.isPropertyAssignment(p) && p.name.getText(sf) === "name")
                    name = lit(p.initializer);
              keys = name ? [`role:${first}|name:${norm(name)}`] : [`role:${first}`];
            }
            if (keys.length) usages.push({ keys, source: rel, origin: "ts", raw });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  };

  walk(dir);
  return { usages, visited, files, skipped };
}

// -- corpus: Java suite ----------------------------------------------------

/**
 * Regex extraction — the Java bindings spread one locator across several lines
 * and interpolate strings, so a share of call sites cannot be resolved. Those
 * are counted and reported rather than silently dropped.
 */
export function parseJavaSuite(dir: string): JavaCorpus {
  const usages: Usage[] = [];
  const visited: string[] = [];
  let sites = 0;
  let files = 0;
  if (!fs.existsSync(dir)) return { usages, visited, sites, resolved: 0, files };

  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".java")) parseOne(full);
    }
  };

  const parseOne = (file: string) => {
    files++;
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(process.cwd(), file).replace(/\\/g, "/");
    const flat = text.replace(/\s*\n\s*/g, " ");

    sites += (text.match(/\.(locator|getBy[A-Z]\w*)\(/g) ?? []).length;

    for (const m of flat.matchAll(/navigate\(\s*\w*\s*\+?\s*"([^"]+)"/g)) visited.push(m[1]);
    for (const m of flat.matchAll(/waitForURL\(\s*Pattern\.compile\("([^"]+)"/g))
      visited.push(m[1].replace(/[.*]/g, "").replace(/\\/g, ""));

    // getByRole(AriaRole.BUTTON, new ...GetByRoleOptions().setName("Add User"))
    for (const m of flat.matchAll(
      /getByRole\(\s*AriaRole\.(\w+)\s*(?:,\s*new\s+[\w.]*GetByRoleOptions\(\)([^)]*?setName\(\s*"([^"]*)")?)?/g,
    )) {
      const role = m[1].toLowerCase().replace(/_/g, "");
      const name = m[3];
      usages.push({
        keys: name ? [`role:${role}|name:${norm(name)}`] : [`role:${role}`],
        source: rel,
        origin: "java",
        raw: m[0].slice(0, 120),
      });
    }
    for (const m of flat.matchAll(/getByPlaceholder\(\s*"([^"]*)"/g))
      usages.push({ keys: [`placeholder:${norm(m[1])}`], source: rel, origin: "java", raw: m[0] });
    for (const m of flat.matchAll(/getByTestId\(\s*"([^"]*)"/g))
      usages.push({ keys: [`testid:${norm(m[1])}`], source: rel, origin: "java", raw: m[0] });
    for (const m of flat.matchAll(/getByText\(\s*"([^"]*)"/g))
      usages.push({ keys: [`text:${norm(m[1])}`], source: rel, origin: "java", raw: m[0] });
    for (const m of flat.matchAll(/getByLabel\(\s*"([^"]*)"/g))
      usages.push({
        keys: [`label:${norm(m[1])}`, `text:${norm(m[1])}`],
        source: rel,
        origin: "java",
        raw: m[0],
      });
    // locator("...") including concatenated forms
    for (const m of flat.matchAll(/\.locator\(\s*"([^"]*)"(\s*\+\s*\w+\s*\+\s*"([^"]*)")?/g)) {
      const sel = m[1] + (m[2] ? "+" + (m[3] ?? "") : "");
      const keys = selectorKeys(sel);
      if (keys.length) usages.push({ keys, source: rel, origin: "java", raw: m[0].slice(0, 120) });
    }
  };

  walk(dir);
  const resolved = usages.length;
  return { usages, visited, sites, resolved, files };
}

// -- corpus: runtime traces ------------------------------------------------

export interface TraceRow {
  kind: string;
  role?: string | null;
  name?: string | null;
  testId?: string | null;
  id?: string | null;
  placeholder?: string | null;
  text?: string | null;
  url?: string;
  test?: string;
}

export function parseTraces(
  dir: string,
  opts: { appBasePath?: string | null } = {},
): TraceCorpus {
  const usages: Usage[] = [];
  const visited: string[] = [];
  const tests = new Set<string>();
  let rows = 0;
  let foreign = 0;
  if (!fs.existsSync(dir)) return { usages, visited, rows, tests, files: 0, foreign };

  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  for (const f of files) {
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      let r: TraceRow;
      try {
        r = JSON.parse(line);
      } catch {
        continue;
      }
      rows++;
      if (r.test) tests.add(r.test);
      // Rows from pages outside the app (a portal login it is launched from)
      // are evidence about another application: never credit them.
      if (r.url && isForeignUrl(r.url, opts.appBasePath)) {
        foreign++;
        continue;
      }
      if (r.kind === "route") {
        if (r.url) visited.push(r.url);
        continue;
      }
      const keys: Key[] = [];
      if (r.testId) keys.push(`testid:${norm(r.testId)}`);
      if (r.id) keys.push(`id:${norm(r.id)}`);
      if (r.placeholder) keys.push(`placeholder:${norm(r.placeholder)}`);
      if (r.name) {
        if (r.role) keys.push(`role:${r.role}|name:${norm(r.name)}`);
        keys.push(`text:${norm(r.name)}`, `label:${norm(r.name)}`);
      }
      if (keys.length)
        usages.push({
          keys,
          source: r.test ?? f,
          origin: "runtime",
          raw: `${r.kind} ${r.name ?? ""}`,
          url: r.url,
        });
      if (r.url) visited.push(r.url);
    }
  }
  return { usages, visited, rows, tests, files: files.length, foreign };
}

// -- URL / route matching --------------------------------------------------

/**
 * True when an observed URL is outside the app under test, e.g. a portal login
 * page on the same origin (`/#/login`) that the app is launched from. Its
 * controls must never be credited to the app's own elements.
 */
export function isForeignUrl(url: string, appBasePath?: string | null): boolean {
  if (!appBasePath) return false;
  const base = appBasePath.replace(/\/+$/, "");
  if (!base) return false;
  const pathname = url.split("#")[0].split("?")[0];
  return !(pathname === base || pathname.startsWith(base + "/"));
}

/**
 * A traced URL reduced to the route path the graph would recognise — or
 * `null` when the URL is not part of this application at all.
 *
 * TWO FAILURES FROM ONE REAL RUN, BOTH SILENT
 * -------------------------------------------
 * **Hash routing credited nothing.** An Angular app on
 * `HashLocationStrategy` serves from `/xwdui/` and keeps its route after the
 * `#`. Every trace row read `/xwdui/#/settings/vault-settings`, every graph
 * route read `/settings/vault-settings`, and `sameScreen` compares whole
 * strings — so nine passing tests moved coverage by zero and nothing said
 * why. When a hash route is present it IS the route, and the path before it
 * is only where the app is mounted.
 *
 * **A different application was credited.** The app was reached through a
 * portal login at `https://host/#/login`, and its Username, Password and
 * Login fields were credited to the app's own `LoginComponent` — the only
 * three 'covered' elements in the run, all of them false. A row whose path
 * is outside the app's base path is evidence about something else.
 *
 * Filtering needs a known base path. When none is configured this returns the
 * path unfiltered rather than guessing: crediting too much is bad, and
 * silently crediting nothing because a basename was absent would be worse.
 */
export function screenPath(url: string, basename: string | null = null): string | null {
  const base = (basename ?? "").replace(/\/+$/, "");
  const hashAt = url.indexOf("#/");

  if (hashAt > -1) {
    const mount = url.slice(0, hashAt).replace(/\/+$/, "");
    // The mount must be the app's, or this row belongs to another app served
    // from the same origin — the portal-login case.
    if (base && mount !== base) return null;
    return url.slice(hashAt + 1).split("?")[0].replace(/\/$/, "") || "/";
  }

  const path = url.split("?")[0];
  if (base) {
    if (path !== base && !path.startsWith(base + "/")) return null;
    return path.slice(base.length).replace(/\/$/, "") || "/";
  }
  return path.replace(/\/$/, "") || "/";
}

/**
 * Does a traced URL name the screen this route describes?
 *
 * `basename` is optional so every existing caller keeps working, but passing
 * it is what makes hash routing and multi-app origins resolve correctly — see
 * `screenPath`.
 */
export function sameScreen(routePath: string, url: string, basename: string | null = null) {
  const sp = screenPath(url, basename);
  if (sp === null) return false; // not this application
  // An in-page anchor (`/reports#top`) is a position on the screen, not a
  // different screen: match the path in front of it.
  const clean = sp.split("#")[0].replace(/\/$/, "") || "/";
  const pattern = routePath
    .replace(/\/$/, "")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/:\w+/g, "[^/]+");
  return new RegExp(`^${pattern}$`).test(clean);
}

/** Route path -> matcher, with `:params` widened and everything else literal. */
export const routeMatcher = (p: string) =>
  new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:\w+/g, "[^/]+")}/?$`);

// -- report types ----------------------------------------------------------

export interface TierRow {
  total: number;
  covered: number;
  pct: number;
}

export interface CoveredElement {
  origins: string[];
  /** Contributing spec files / trace tests (capped at 8). */
  sources: string[];
  /** Canonical corpus keys that established or corroborated coverage. */
  keys: Key[];
  /** URLs the element was touched on, from runtime hits. */
  urls: string[];
  /** Element routes confirmed by a runtime hit URL (empty for static-only). */
  matchedRoutes: string[];
  /** Which corpus contributed which key(s). */
  provenance: Record<string, Key[]>;
}

/** A weak key that matched several elements in one route bucket: credited NONE. */
export interface AmbiguousHit {
  key: Key;
  /** null = the route-less global-uniqueness check failed. */
  route: string | null;
  candidateElementIds: string[];
  corpus: string;
  /** Distinct corpus usages that landed in this ambiguous bucket. */
  count: number;
}

export interface CoverageReport {
  generatedAt: string;
  /** sha256 of the ui-graph.json this report was computed against. */
  graphHash: string;
  corpus: {
    tsSpecFiles: number;
    tsLocators: number;
    javaFiles: number;
    javaLocatorSites: number;
    javaResolved: number;
    javaUnresolvedPct: number;
    traceFiles: number;
    traceRows: number;
    tracedTests: number;
  };
  elements: Record<"all" | "reachable" | "addressable" | "primary" | "critical", TierRow>;
  routes: TierRow;
  apis: TierRow;
  guards: TierRow;
  blocked: number;
  evidence: { runtime: number; staticOnly: number };
  /** Covered-element counts per origin combination, e.g. `java+runtime`. */
  summary: { byOriginCombo: Record<string, number> };
  coveredIds: string[];
  byElement: Record<string, CoveredElement>;
  ambiguousHits: AmbiguousHit[];
  blockedIds: string[];
  /** For the markdown/diff consumers — ids, not just counts. */
  visitedRouteIds: string[];
  coveredApiIds: string[];
}

export interface CoverageOptions {
  /** sha256 hex of the exact ui-graph.json bytes. When absent, a hash of
   *  `JSON.stringify(graph)` is used (stable, but not byte-identical to the
   *  file on disk — prefer passing the file hash). */
  graphHash?: string;
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

// -- the join --------------------------------------------------------------

interface CoveredEntry {
  el: ElementNode;
  origins: Set<string>;
  sources: Set<string>;
  keys: Set<Key>;
  urls: Set<string>;
  matchedRoutes: Set<string>;
  provenance: Map<string, Set<Key>>;
}

/**
 * Pure computation: graph + parsed corpora in, JSON-ready report out.
 * No argv, no filesystem, no process control.
 */
export function computeCoverage(
  graph: UiGraph,
  corpora: Corpora,
  options: CoverageOptions = {},
): CoverageReport {
  // Output-bridge copies (`hints.bridgedFrom`) are the shared child's element
  // seen from one host: they carry reach and effects, not a DOM element of
  // their own, so they never count toward coverage.
  //
  // The app's mount path, from the graph's own app node.
  //
  // Tells this application's trace rows from another application served at
  // the same origin: a portal login at `/#/login` had three of ITS fields
  // credited to this app's LoginComponent on a real run, and they were the
  // only three 'covered' elements in it.
  const appBasename =
    (graph.nodes.find((n) => n.type === "app") as { basename?: string | null } | undefined)
      ?.basename ?? null;
  const elements = graph.nodes.filter(
    (n): n is ElementNode => n.type === "element" && !(n as ElementNode).hints?.bridgedFrom,
  );
  const routes = graph.nodes.filter((n): n is RouteNode => n.type === "route");
  const apis = graph.nodes.filter((n): n is ApiNode => n.type === "api");

  const allUsages = [...corpora.ts.usages, ...corpora.java.usages, ...corpora.runtime.usages];

  // index usages by key
  const byKey = new Map<Key, Usage[]>();
  for (const u of allUsages)
    for (const k of u.keys) byKey.set(k, [...(byKey.get(k) ?? []), u]);
  const prefixKeys = [...byKey.keys()].filter((k) => k.startsWith("prefix:"));

  // index elements by strong key, for the ambiguity buckets
  const strongKeysByEl = new Map<string, Key[]>();
  const elementsByKey = new Map<Key, ElementNode[]>();
  for (const el of elements) {
    const ks = elementKeys(el).filter(strong);
    strongKeysByEl.set(el.id, ks);
    for (const k of ks) elementsByKey.set(k, [...(elementsByKey.get(k) ?? []), el]);
  }

  /** Every element a corpus key could resolve to (fuzzy for prefix keys). */
  const prefixCandidateCache = new Map<Key, ElementNode[]>();
  const candidatesFor = (usageKey: Key): ElementNode[] => {
    if (!usageKey.startsWith("prefix:")) return elementsByKey.get(usageKey) ?? [];
    let c = prefixCandidateCache.get(usageKey);
    if (!c) {
      const pv = keyBare(usageKey);
      c = elements.filter((el) =>
        (strongKeysByEl.get(el.id) ?? []).some((k) => prefixOverlaps(keyBare(k), pv)),
      );
      prefixCandidateCache.set(usageKey, c);
    }
    return c;
  };

  const covered = new Map<string, CoveredEntry>();
  const credit = (el: ElementNode, usageKey: Key, hits: Usage[]) => {
    let entry = covered.get(el.id);
    if (!entry) {
      entry = {
        el,
        origins: new Set(),
        sources: new Set(),
        keys: new Set(),
        urls: new Set(),
        matchedRoutes: new Set(),
        provenance: new Map(),
      };
      covered.set(el.id, entry);
    }
    entry.keys.add(usageKey);
    for (const h of hits) {
      entry.origins.add(h.origin);
      entry.sources.add(h.source);
      let p = entry.provenance.get(h.origin);
      if (!p) entry.provenance.set(h.origin, (p = new Set()));
      p.add(usageKey);
      if (h.url) {
        entry.urls.add(h.url);
        for (const r of el.hints.routes) if (sameScreen(r, h.url, appBasename)) entry.matchedRoutes.add(r);
      }
    }
  };

  const ambiguous = new Map<
    string,
    { key: Key; route: string | null; candidateElementIds: Set<string>; corpus: string; usages: Set<Usage> }
  >();
  const recordAmbiguous = (
    key: Key,
    route: string | null,
    bucket: ElementNode[],
    hits: Usage[],
  ) => {
    for (const h of hits) {
      const aggKey = `${key}\u0000${route ?? ""}\u0000${h.origin}`;
      let a = ambiguous.get(aggKey);
      if (!a)
        ambiguous.set(
          aggKey,
          (a = { key, route, candidateElementIds: new Set(), corpus: h.origin, usages: new Set() }),
        );
      for (const b of bucket) a.candidateElementIds.add(b.id);
      a.usages.add(h);
    }
  };

  for (const el of elements) {
    for (const k of strongKeysByEl.get(el.id) ?? []) {
      let hits = byKey.get(k);
      let usageKey: Key = k;
      if (!hits) {
        // dynamic testids: `template-name-${x}` in the app vs the spec's prefix
        const bare = keyBare(k);
        for (const pk of prefixKeys) {
          if (prefixOverlaps(bare, keyBare(pk))) {
            hits = byKey.get(pk);
            usageKey = pk;
            break;
          }
        }
      }
      if (!hits?.length) continue;

      // A runtime hit knows which screen it happened on, so it only counts for
      // an element that actually lives on that route. Static hits carry no URL
      // and are accepted as-is — that imprecision is what runtime evidence
      // replaces.
      if (el.hints.routes.length) {
        const usable = hits.filter(
          (h) => !h.url || el.hints.routes.some((r) => sameScreen(r, h.url!, appBasename)),
        );
        if (!usable.length) continue;
        hits = usable;
      }

      // Exact keys (testid:/id:) are identity attributes: credit outright.
      if (isExactKind(usageKey)) {
        credit(el, usageKey, hits);
        continue;
      }

      // Weak-family key: must resolve to exactly ONE element in its bucket.
      const candidates = candidatesFor(usageKey);

      if (!el.hints.routes.length) {
        // Route-less element: a weak key credits only when globally unique
        // across the whole graph.
        if (candidates.length > 1) {
          recordAmbiguous(usageKey, null, candidates, hits);
          continue;
        }
        credit(el, usageKey, hits);
        continue;
      }

      // Routed element: check uniqueness within the route bucket(s) each hit
      // applies to. A runtime hit applies to the route(s) its URL matches; a
      // static hit could have run on any of the element's routes, so it must
      // be unambiguous across all of them.
      const usable: Usage[] = [];
      for (const h of hits) {
        const applicable = h.url
          ? el.hints.routes.filter((r) => sameScreen(r, h.url!, appBasename))
          : el.hints.routes;
        const union = new Set<string>();
        for (const r of applicable)
          for (const c of candidates) if (c.hints.routes.includes(r)) union.add(c.id);
        if (union.size <= 1) usable.push(h);
        else
          for (const r of applicable) {
            const bucket = candidates.filter((c) => c.hints.routes.includes(r));
            if (bucket.length > 1) recordAmbiguous(usageKey, r, bucket, [h]);
          }
      }
      if (usable.length) credit(el, usageKey, usable);
    }
  }

  // -- tiers ---------------------------------------------------------------

  const tiers = buildTiers(elements);
  const tierRow = (list: ElementNode[]): TierRow => {
    const hit = list.filter((e) => covered.has(e.id)).length;
    return { total: list.length, covered: hit, pct: pct(hit, list.length) };
  };

  // -- routes, apis, guards ------------------------------------------------

  const visitedRaw = [...corpora.ts.visited, ...corpora.java.visited, ...corpora.runtime.visited];
  const visitedRoutes = new Set<string>();

  for (const r of routes) {
    if (r.path.includes("*")) continue; // catch-all: matches everything, proves nothing
    const re = routeMatcher(r.urlPath);
    const reBare = routeMatcher(r.path);
    if (
      visitedRaw.some((v) => {
        if (re.test(v) || reBare.test(v)) return true;
        const sp = screenPath(v, appBasename);
        return sp !== null && (re.test(sp) || reBare.test(sp));
      })
    )
      visitedRoutes.add(r.id);
  }

  const coveredApis = new Set<string>();
  for (const e of graph.edges) {
    if (e.type === "TRIGGERS" && covered.has(e.from)) coveredApis.add(e.to);
    if (e.type === "FETCHES_ON_MOUNT") {
      const routeHit = graph.edges.some(
        (r) => r.type === "ROUTE_RENDERS" && r.to === e.from && visitedRoutes.has(r.from),
      );
      if (routeHit) coveredApis.add(e.to);
    }
  }

  const guards = graph.nodes.filter((n) => n.type === "guard");
  const coveredGuards = new Set(
    graph.edges
      .filter((e) => e.type === "GUARDED_BY" && visitedRoutes.has(e.from))
      .map((e) => e.to),
  );

  // -- assemble ------------------------------------------------------------

  const blocked = elements.filter(isBlocked);

  const byOriginCombo: Record<string, number> = {};
  for (const h of covered.values()) {
    const combo = [...h.origins].sort().join("+");
    byOriginCombo[combo] = (byOriginCombo[combo] ?? 0) + 1;
  }

  const ambiguousHits: AmbiguousHit[] = [...ambiguous.values()]
    .map((a) => ({
      key: a.key,
      route: a.route,
      candidateElementIds: [...a.candidateElementIds].sort(),
      corpus: a.corpus,
      count: a.usages.size,
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

  const graphHash =
    options.graphHash ?? graphContentHash(graph);

  return {
    generatedAt: new Date().toISOString(),
    graphHash,
    corpus: {
      tsSpecFiles: corpora.ts.files,
      tsLocators: corpora.ts.usages.length,
      javaFiles: corpora.java.files,
      javaLocatorSites: corpora.java.sites,
      javaResolved: corpora.java.resolved,
      javaUnresolvedPct: pct(corpora.java.sites - corpora.java.resolved, corpora.java.sites),
      traceFiles: corpora.runtime.files,
      traceRows: corpora.runtime.rows,
      tracedTests: corpora.runtime.tests.size,
    },
    elements: {
      all: tierRow(tiers.all),
      reachable: tierRow(tiers.reachable),
      addressable: tierRow(tiers.addressable),
      primary: tierRow(tiers.primary),
      critical: tierRow(tiers.critical),
    },
    routes: {
      total: routes.length,
      covered: visitedRoutes.size,
      pct: pct(visitedRoutes.size, routes.length),
    },
    apis: { total: apis.length, covered: coveredApis.size, pct: pct(coveredApis.size, apis.length) },
    guards: {
      total: guards.length,
      covered: coveredGuards.size,
      pct: pct(coveredGuards.size, guards.length),
    },
    blocked: blocked.length,
    evidence: {
      runtime: [...covered.values()].filter((h) => h.origins.has("runtime")).length,
      staticOnly: [...covered.values()].filter((h) => !h.origins.has("runtime")).length,
    },
    summary: { byOriginCombo },
    coveredIds: [...covered.keys()],
    byElement: Object.fromEntries(
      [...covered.entries()].map(([id, h]) => [
        id,
        {
          origins: [...h.origins],
          sources: [...h.sources].slice(0, 8),
          keys: [...h.keys],
          urls: [...h.urls],
          matchedRoutes: [...h.matchedRoutes],
          provenance: Object.fromEntries(
            [...h.provenance.entries()].map(([origin, ks]) => [origin, [...ks]]),
          ),
        },
      ]),
    ),
    ambiguousHits,
    blockedIds: blocked.map((e) => e.id),
    visitedRouteIds: [...visitedRoutes],
    coveredApiIds: [...coveredApis],
  };
}

// -- CLI -------------------------------------------------------------------

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function runCli() {
  const root = path.resolve(arg("root", process.cwd()));
  const outDir = path.resolve(root, arg("out", "ui-graph-out"));
  const graphPath = path.join(outDir, "ui-graph.json");

  if (!fs.existsSync(graphPath)) {
    console.error(`[coverage] no graph at ${graphPath} — run scripts/ui-graph/index.ts first`);
    process.exit(1);
  }

  const graphRaw = fs.readFileSync(graphPath);
  const graph: UiGraph = JSON.parse(graphRaw.toString("utf8"));
  const graphHash = graphContentHash(graphRaw);

  // --config/--app: the app's spec dir and base path come from its config
  // entry. The base path (from the resolved base URL, env first) is what lets
  // runtime rows from pages outside the app (a portal login) be discarded.
  let specDefault = "client/e2e";
  let appBasePath: string | null = arg("app-base", "") || null;
  const configPath = arg("config", "");
  if (configPath) {
    const app = resolveApp(parseYamlFile(configPath), arg("app", "") || undefined);
    if ("error" in app) {
      console.error(`[coverage] ${app.error}`);
      process.exit(1);
    }
    if (app.specDir) specDefault = app.specDir;
    const baseUrl = (app.baseUrlEnv ? process.env[app.baseUrlEnv] : undefined) || app.defaultBaseUrl;
    if (!appBasePath && baseUrl) {
      try {
        const p = new URL(baseUrl).pathname;
        appBasePath = p && p !== "/" ? p : null;
      } catch {
        /* not a URL: leave the base path unset */
      }
    }
  }
  // No configured base path: fall back to the mount path the scan recorded on
  // the graph's app node — the same one computeCoverage matches screens with.
  if (!appBasePath) {
    const appNode = graph.nodes.find((n) => n.type === "app") as
      | { basename?: string | null }
      | undefined;
    appBasePath = appNode?.basename || null;
  }

  const tsCorpus = parseTsSpecs(path.join(root, arg("specs", specDefault)));
  const javaCorpus = parseJavaSuite(
    path.join(root, arg("java", "client/e2e-playwright-testng/src")),
  );
  const traceCorpus = parseTraces(path.join(root, arg("traces", "ui-trace")), { appBasePath });
  if (traceCorpus.foreign)
    console.log(
      `[coverage] ignored ${traceCorpus.foreign} trace row(s) from pages outside the app base path ${appBasePath}`,
    );

  const report = computeCoverage(
    graph,
    { ts: tsCorpus, java: javaCorpus, runtime: traceCorpus },
    { graphHash },
  );

  fs.writeFileSync(path.join(outDir, "coverage.json"), JSON.stringify(report, null, 2), "utf8");

  // The dev-facing dashboard — the primary read of a coverage run. The force
  // graph below stays as the secondary map view.
  {
    const backlogPath = path.join(outDir, "qa", "qa-backlog.json");
    const backlog = fs.existsSync(backlogPath)
      ? readBacklog(backlogPath, graphHash)
      : null;
    writeCoverageReport(outDir, graph, report, backlog);
  }

  // Re-emit the graph viewer with the coverage overlay switched on.
  writeViewer(outDir, graph, path.basename(root), {
    byElement: report.byElement,
    blocked: report.blockedIds,
    summary: {
      "primary elements": `${report.elements.primary.covered}/${report.elements.primary.total} (${report.elements.primary.pct}%)`,
      critical: `${report.elements.critical.covered}/${report.elements.critical.total} (${report.elements.critical.pct}%)`,
      routes: `${report.routes.covered}/${report.routes.total}`,
      endpoints: `${report.apis.covered}/${report.apis.total}`,
      "runtime-proven": `${report.evidence.runtime}`,
    },
  });

  // Markdown report — derived lists recomputed with the same shared predicates.
  // Output-bridge copies (`hints.bridgedFrom`) are the shared child's element
  // seen from one host: they carry reach and effects, not a DOM element of
  // their own, so they never count toward coverage.
  const elements = graph.nodes.filter(
    (n): n is ElementNode => n.type === "element" && !(n as ElementNode).hints?.bridgedFrom,
  );
  const apis = graph.nodes.filter((n): n is ApiNode => n.type === "api");
  const coveredSet = new Set(report.coveredIds);
  const coveredApiSet = new Set(report.coveredApiIds);
  const blocked = elements.filter(isBlocked);
  const uncoveredCritical = buildTiers(elements)
    .critical.filter((e) => !coveredSet.has(e.id))
    .sort(
      (a, b) =>
        b.effects.api.length +
        b.effects.opens.length -
        (a.effects.api.length + a.effects.opens.length),
    );

  const L: string[] = [];
  L.push("# E2E Coverage\n");
  L.push(`Generated ${report.generatedAt}\n`);
  L.push("## Corpus\n");
  L.push("| source | files | locators |");
  L.push("|---|---|---|");
  L.push(`| TypeScript specs (client/e2e) | ${tsCorpus.files} | ${tsCorpus.usages.length} |`);
  L.push(
    `| Java suite | ${javaCorpus.files} | ${javaCorpus.resolved} resolved of ${javaCorpus.sites} sites (${report.corpus.javaUnresolvedPct}% unresolved) |`,
  );
  L.push(`| Runtime traces | ${traceCorpus.files} | ${traceCorpus.rows} interactions, ${traceCorpus.tests.size} tests |`);

  L.push("\n## Element coverage\n");
  L.push("| tier | definition | covered | total | % |");
  L.push("|---|---|---|---|---|");
  const defs: Record<string, string> = {
    all: "every interactive element found",
    reachable: "reachable from at least one route",
    addressable: "has a usable locator",
    primary: "addressable, excluding design-system primitives",
    critical: "primary, and calls an API / navigates / opens an overlay",
  };
  for (const [k, v] of Object.entries(report.elements))
    L.push(`| **${k}** | ${defs[k]} | ${v.covered} | ${v.total} | ${v.pct}% |`);

  L.push("\n## Other axes\n");
  L.push("| axis | covered | total | % |");
  L.push("|---|---|---|---|");
  L.push(`| Routes visited | ${report.routes.covered} | ${report.routes.total} | ${report.routes.pct}% |`);
  L.push(`| API endpoints exercised | ${report.apis.covered} | ${report.apis.total} | ${report.apis.pct}% |`);
  L.push(`| Permission guards | ${report.guards.covered} | ${report.guards.total} | ${report.guards.pct}% |`);

  L.push("\n## Evidence quality\n");
  L.push(`- **${report.evidence.runtime}** elements confirmed by runtime trace (actually interacted with)`);
  L.push(`- **${report.evidence.staticOnly}** elements matched only by reading spec source — a skipped test or dead helper counts here`);
  if (!traceCorpus.rows)
    L.push(`\n> No runtime traces found. Run the suite with the tracer to upgrade this evidence — see scripts/ui-graph/README-coverage.md`);

  L.push("\n## Blocked: untestable without a data-testid\n");
  L.push(`${blocked.length} elements have no reliable locator and are excluded from the tiers above.\n`);
  L.push("| file:line | element | suggested testid |");
  L.push("|---|---|---|");
  for (const e of blocked.slice(0, 60))
    L.push(`| ${e.file}:${e.line} | ${e.label.replace(/\|/g, "\\|").slice(0, 60)} | \`${e.hints.suggestedTestId ?? "—"}\` |`);

  L.push("\n## Top uncovered critical elements\n");
  L.push("| file:line | element | route | effects |");
  L.push("|---|---|---|---|");
  for (const e of uncoveredCritical.slice(0, 60)) {
    const fx = [
      e.effects.api.length ? `${e.effects.api.length} api` : "",
      e.effects.opens.length ? "opens overlay" : "",
      e.effects.navigatesTo.length ? `-> ${e.effects.navigatesTo[0]}` : "",
    ]
      .filter(Boolean)
      .join(", ");
    L.push(
      `| ${e.file}:${e.line} | ${e.label.replace(/\|/g, "\\|").slice(0, 55)} | ${e.hints.routes[0] ?? "—"} | ${fx} |`,
    );
  }

  L.push("\n## Uncovered endpoints\n");
  for (const a of apis.filter((x) => !coveredApiSet.has(x.id)).slice(0, 60))
    L.push(`- \`${a.label}\``);

  fs.writeFileSync(path.join(outDir, "coverage.md"), L.join("\n"), "utf8");

  const tsSkip = tsCorpus.skipped ? ` (skipped ${tsCorpus.skipped} unit/component test files)` : "";
  console.log(`[coverage] corpus: ts=${tsCorpus.usages.length}${tsSkip} java=${javaCorpus.resolved}/${javaCorpus.sites} runtime=${traceCorpus.rows}`);
  console.log(
    `[coverage] primary ${report.elements.primary.covered}/${report.elements.primary.total} (${report.elements.primary.pct}%) · critical ${report.elements.critical.pct}% · routes ${report.routes.pct}% · apis ${report.apis.pct}%`,
  );
  console.log(`[coverage] blocked (needs testid): ${blocked.length}`);
  console.log(`[coverage] wrote ${path.relative(root, path.join(outDir, "coverage.md"))}`);
  const dash = refreshDashboard(root, outDir);
  if (dash) console.log(`[coverage] refreshed ${path.relative(root, dash)}`);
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
