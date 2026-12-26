/**
 * `ui:unit-coverage-diff` — did a green QALC unit file actually prove its
 * packet? (S9a, TASKS T3.6b; closes the QALC half of U19.)
 *
 * WHY THIS EXISTS
 * ---------------
 * `ui:unit-run` / `ui:karma-run` say a file PASSED. That is not the same as
 * the packet's module reaching `executed-green`. module-packet §5.5 names the
 * failure mode: a test that mocks the very module it targets executes green
 * and proves nothing — `not-proven`, not `executed-green` (decision 35). So
 * does a file whose tests never touch the packet's exports inside an asserting
 * test, and a file that collected zero tests. This tool reads the run's
 * `results.json`, finds each QALC file's packet through its provenance header,
 * and decides per target:
 *
 *   executed-green  every test in the file(s) passed, none skipped, no run or
 *                   guard error touched it, no self-mock, and at least one of
 *                   the packet's exports is referenced by a test that asserts;
 *   not-proven      anything else — with every reason stated.
 *
 * The evidence vocabulary is the unit suite's: `executed-green` or
 * `not-proven`, never `runtime-proven` (gate-policy invariant §8).
 *
 * SELF-MOCKING — what counts
 * --------------------------
 *  - `vi.mock` / `vi.doMock` / `jest.mock` / `jest.doMock` of the packet's own
 *    `import:` specifier (or any specifier resolving to the same module file);
 *  - `spyOn` / `vi.spyOn` / `jest.spyOn` / `spyOnProperty` whose object is a
 *    binding imported from the module under test, its `.prototype`, or an
 *    instance of it (`TestBed.inject(X)`, `new X(…)`). A Jasmine spy chained
 *    with `.and.callThrough()` observes rather than replaces and is not counted;
 *  - an Angular provider override of the module's own class
 *    (`{ provide: X, useValue | useClass | useFactory | useExisting }`,
 *    `TestBed.overrideProvider(X, …)`).
 *
 * "ASSERTED" — per test, not per file
 * -----------------------------------
 * An export counts as asserted when a test block that makes an assertion
 * (`expect`, `expectAsync`, `assert…`) references it — directly, through a
 * `beforeEach`/`beforeAll` of an enclosing `describe`, or through a local
 * helper function it calls. The export's name need not sit inside the
 * `expect(...)`: `authService.login(); expect(apiRequest).toHaveBeenCalled…`
 * asserts the export's effect, which is exactly what an api-client oracle asks.
 *
 * PER-§5.4-ROW ATTRIBUTION (U19)
 * ------------------------------
 * Every data row of every table under the packet's `5.4 Oracle inventory`
 * heading is a row. Its id is the first cell when that cell is an id
 * (`R3`, `OR-P1`, `P2`), else its 1-based position across the section: `R<n>`.
 * A test cites a row by its title or by comments/text in its block:
 * the row id, `§5.4 row <n>`, ``row `<first-cell>` `` (the designers' form,
 * e.g. ``row `getResumeState` ``) or `§5.4 <first-cell>` (the transcribers'
 * title form, e.g. `(§5.4 getFilterData)`). A first cell heading rows in
 * several tables resolves to the earliest table; cite by id for the rest. A row is
 * `asserted` when a PASSING test in an `executed-green` target cites it; every
 * other row is reported uncovered, with the tests that cited it if any.
 *
 * Library use — importing this module has NO side effects.
 *
 * CLI use:
 *
 *   npx tsx unit-coverage-diff.ts [--root .] [--out ui-graph-out] \
 *       --results <run-dir>/results.json [--baseline ui-graph-out/qa/unit-coverage.json]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { detectAliases } from "./tsconfig-paths.js";
import { frontmatterField, parseProvenance, PACKET_DIR } from "./spec-guard.js";
import type { UnitCoverage, UnitRung } from "./unit-coverage.js";

const VERSION = "0.1";

// ===========================================================================
// Packet reading
// ===========================================================================

export interface OracleRow {
  /** `R3`, `OR-P1`, … — explicit when the first cell is an id, else `R<index>`. */
  id: string;
  /** 1-based position across every §5.4 table. `§5.4 row <index>` cites it. */
  index: number;
  /** First cell, backticks and bold stripped. ``row `<key>` `` cites it. */
  key: string;
  /** 1-based table ordinal inside §5.4. */
  table: number;
  explicit: boolean;
  text: string;
}

export interface ModulePacketInfo {
  id: string;
  importSpecifier: string | null;
  /** `module:<app>:<file>` ids from §5.3 — the join key to unit-coverage.json. */
  moduleIds: string[];
  /** Module file, app-root-relative, from the first §5.3 id. */
  moduleFile: string | null;
  exports: { name: string; members: string[] }[];
  rows: OracleRow[];
}

const ROW_ID = /^(?:[A-Z]{1,4}-)?[A-Z]{1,3}\d+$/;

const stripCell = (c: string): string =>
  c
    .trim()
    .replace(/^\*\*(.*)\*\*$/, "$1")
    .replace(/^`(.*)`$/, "$1")
    .trim();

/** Lines of one `## 5.x` section, heading excluded. */
function sectionLines(text: string, num: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const re = new RegExp(`^(#{1,6})\\s*(?:§\\s*)?${num.replace(".", "\\.")}\\b`);
  const start = lines.findIndex((l) => re.test(l));
  if (start < 0) return [];
  const level = re.exec(lines[start])![1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const h = /^(#{1,6})\s/.exec(lines[i]);
    if (h && h[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end);
}

const splitRow = (l: string): string[] =>
  l
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/** Every data row of every markdown table under §5.4. */
export function parseOracleRows(packetText: string): OracleRow[] {
  const lines = sectionLines(packetText, "5.4");
  const rows: OracleRow[] = [];
  let table = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    // A table starts at a `|` line followed by a `|---|` separator.
    if (!l.startsWith("|") || !/^\|?\s*:?-{2,}/.test((lines[i + 1] ?? "").trim())) continue;
    table++;
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith("|"); j++) {
      const cells = splitRow(lines[j]);
      const key = stripCell(cells[0] ?? "");
      const index = rows.length + 1;
      const explicit = ROW_ID.test(key);
      rows.push({ id: explicit ? key : `R${index}`, index, key, table, explicit, text: lines[j].trim() });
    }
    i = j - 1;
  }
  return rows;
}

export function parseModulePacket(text: string, id: string): ModulePacketInfo {
  const imp = frontmatterField(text, "import");
  const importSpecifier = imp && imp !== "null" ? imp.replace(/^["']|["']$/g, "") : null;
  const s53 = sectionLines(text, "5.3");
  const moduleIds: string[] = [];
  const exports: { name: string; members: string[] }[] = [];
  for (const l of s53) {
    const idm = /^\s*-\s*id:\s*(module:\S+)/.exec(l);
    if (idm && !moduleIds.includes(idm[1])) moduleIds.push(idm[1]);
    const nm = /^\s*name:\s*(\S+)/.exec(l);
    if (nm) exports.push({ name: nm[1], members: [] });
    const mm = /^\s*members:\s*\[([^\]]*)\]/.exec(l);
    if (mm && exports.length)
      exports[exports.length - 1].members = mm[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  }
  const fileM = moduleIds.length ? /^module:[^:]+:(.+)$/.exec(moduleIds[0]) : null;
  return {
    id,
    importSpecifier,
    moduleIds,
    moduleFile: fileM ? fileM[1] : null,
    exports,
    rows: parseOracleRows(text),
  };
}

// ===========================================================================
// Row citations
// ===========================================================================

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Row ids a piece of text (a test title, a test block's source) cites. */
export function citedRows(text: string, rows: OracleRow[]): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/§\s*5\.4\s*(?:,\s*)?row\s*#?\s*(\d+)/gi)) {
    const r = rows.find((x) => x.index === Number(m[1]));
    if (r) out.add(r.id);
  }
  // By first cell: ``row `getA` `` or `§5.4 getA` (the form transcribers write
  // in titles). A key that heads rows in several tables (an api row and a
  // policy row for the same member) resolves to the EARLIEST table only —
  // cite by id to reach the others.
  const byKey = (key: string) => {
    const hits = rows.filter((r) => r.key === key.trim());
    if (!hits.length) return;
    for (const r of hits.filter((h) => h.table === hits[0].table)) out.add(r.id);
  };
  for (const m of text.matchAll(/\brow\s+`([^`]+)`/gi)) byKey(m[1]);
  for (const m of text.matchAll(/§\s*5\.4\s+`?([A-Za-z_$][\w$.-]*)`?/g)) if (m[1].toLowerCase() !== "row") byKey(m[1]);
  for (const r of rows) {
    if (new RegExp(`(?<![A-Za-z0-9-])${escapeRe(r.id)}(?![A-Za-z0-9])`).test(text)) out.add(r.id);
  }
  return [...out].sort((a, b) => rows.findIndex((r) => r.id === a) - rows.findIndex((r) => r.id === b));
}

// ===========================================================================
// Test-file analysis
// ===========================================================================

export interface SelfMock {
  kind: "module-mock" | "spy" | "provider-override";
  line: number;
  detail: string;
}

export interface TestBlock {
  name: string;
  /** Describe chain + name, " > "-joined — the vitest `title`. */
  fullTitle: string;
  /** The block's own source, leading comments included. */
  source: string;
  hasAssertion: boolean;
  /** Packet exports this block references (itself, enclosing hooks, helpers it calls). */
  exportsReferenced: string[];
}

export interface FileAnalysis {
  selfMocks: SelfMock[];
  blocks: TestBlock[];
  /** Exports referenced by at least one asserting test block. */
  assertedExports: string[];
  /** True when the file imports the module under test at all. */
  importsModule: boolean;
}

const TEST_FNS = new Set(["it", "test", "fit", "specify"]);
const SKIP_TEST_FNS = new Set(["xit", "xtest"]);
const DESCRIBE_FNS = new Set(["describe", "fdescribe", "xdescribe", "context", "suite"]);
const HOOK_FNS = new Set(["beforeEach", "beforeAll"]);
const MOCK_FNS = new Set(["vi.mock", "vi.doMock", "jest.mock", "jest.doMock", "vitest.mock"]);
const SPY_FNS = new Set(["spyOn", "spyOnProperty", "spyOnAllFunctions", "vi.spyOn", "jest.spyOn", "jasmine.spyOn"]);
const INJECT_FNS = new Set(["TestBed.inject", "TestBed.get", "inject", "TestBed.createComponent"]);

/** `a.b.c` for a callee chain of identifiers/property accesses; null otherwise. */
function calleeName(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) {
    const left = calleeName(e.expression);
    return left ? `${left}.${e.name.text}` : null;
  }
  if (ts.isCallExpression(e)) return calleeName(e.expression); // it.each([...])("name", fn)
  return null;
}

const baseOf = (name: string | null): string | null => (name ? name.split(".")[0] : null);

function literalText(e: ts.Expression | undefined): string | null {
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.getText().slice(1, -1);
  return null;
}

const stripExt = (p: string): string => p.replace(/\\/g, "/").replace(/\.(tsx?|jsx?|mjs|cjs)$/, "").replace(/\/index$/, "");

/** Resolve a specifier to an app-root-relative module path (extension-less), or null for a package. */
function resolveSpecifier(spec: string, fromFile: string, root: string, aliases: Record<string, string>): string | null {
  let abs: string | null = null;
  if (spec.startsWith(".")) abs = path.resolve(path.dirname(fromFile), spec);
  else {
    for (const alias of Object.keys(aliases).sort((a, b) => b.length - a.length)) {
      if (spec !== alias && !spec.startsWith(alias + "/")) continue;
      abs = path.join(root, aliases[alias], spec.slice(alias.length).replace(/^\//, ""));
      break;
    }
  }
  return abs ? stripExt(path.relative(root, abs)) : null;
}

export function analyzeTestFile(
  source: string,
  fileAbs: string,
  opts: { root: string; aliases: Record<string, string>; packet: ModulePacketInfo },
): FileAnalysis {
  const sf = ts.createSourceFile(fileAbs, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const { packet, root, aliases } = opts;
  const ownFile = packet.moduleFile ? stripExt(packet.moduleFile) : null;
  const ownResolved = packet.importSpecifier ? resolveSpecifier(packet.importSpecifier, fileAbs, root, aliases) : null;
  const isOwn = (spec: string): boolean => {
    if (packet.importSpecifier && spec === packet.importSpecifier) return true;
    const r = resolveSpecifier(spec, fileAbs, root, aliases);
    return r !== null && (r === ownFile || r === ownResolved);
  };
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  // --- own bindings --------------------------------------------------------
  /** local name -> exported name (`default`, `*` for a namespace). */
  const own = new Map<string, string>();
  let importsModule = false;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !isOwn(st.moduleSpecifier.text)) continue;
    importsModule = true;
    const c = st.importClause;
    if (!c) continue;
    if (c.name) own.set(c.name.text, "default");
    if (c.namedBindings && ts.isNamedImports(c.namedBindings))
      for (const el of c.namedBindings.elements) own.set(el.name.text, (el.propertyName ?? el.name).text);
    if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) own.set(c.namedBindings.name.text, "*");
  }
  const exportNames = new Set(packet.exports.map((e) => e.name));

  // --- instances of own classes -------------------------------------------
  const instances = new Set<string>();
  const ownArgOf = (init: ts.Expression | undefined): boolean => {
    if (!init) return false;
    let e = init;
    while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
    if (ts.isNewExpression(e) && ts.isIdentifier(e.expression)) return own.has(e.expression.text);
    if (ts.isCallExpression(e) && INJECT_FNS.has(calleeName(e.expression) ?? "")) {
      const a = e.arguments[0];
      return !!a && ts.isIdentifier(a) && own.has(a.text);
    }
    return false;
  };
  const collectInstances = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && ownArgOf(n.initializer)) instances.add(n.name.text);
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(n.left) &&
      ownArgOf(n.right)
    )
      instances.add(n.left.text);
    ts.forEachChild(n, collectInstances);
  };
  collectInstances(sf);

  // --- self-mocks ----------------------------------------------------------
  const selfMocks: SelfMock[] = [];
  const ownObject = (e: ts.Expression | undefined): string | null => {
    if (!e) return null;
    if (ts.isIdentifier(e) && (own.has(e.text) || instances.has(e.text))) return e.text;
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      if (e.name.text === "prototype" && own.has(e.expression.text)) return `${e.expression.text}.prototype`;
      if (own.get(e.expression.text) === "*") return e.getText(sf);
    }
    return null;
  };
  const callsThrough = (call: ts.CallExpression): boolean => {
    // spyOn(o, 'm').and.callThrough()
    const p1 = call.parent;
    if (!p1 || !ts.isPropertyAccessExpression(p1) || p1.name.text !== "and") return false;
    const p2 = p1.parent;
    return !!p2 && ts.isPropertyAccessExpression(p2) && p2.name.text === "callThrough";
  };
  const findMocks = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      if (name && MOCK_FNS.has(name)) {
        const a = n.arguments[0];
        let spec = literalText(a);
        if (!spec && a && ts.isCallExpression(a) && a.expression.kind === ts.SyntaxKind.ImportKeyword)
          spec = literalText(a.arguments[0]);
        if (spec && isOwn(spec)) selfMocks.push({ kind: "module-mock", line: lineOf(n), detail: `${name}("${spec}") mocks the module under test` });
      }
      if (name && SPY_FNS.has(name) && !callsThrough(n)) {
        const obj = ownObject(n.arguments[0]);
        if (obj)
          selfMocks.push({
            kind: "spy",
            line: lineOf(n),
            detail: `${name}(${obj}${n.arguments[1] ? `, ${n.arguments[1].getText(sf)}` : ""}) replaces the module under test`,
          });
      }
      if (name === "TestBed.overrideProvider" && n.arguments[0] && ts.isIdentifier(n.arguments[0]) && own.has(n.arguments[0].text))
        selfMocks.push({ kind: "provider-override", line: lineOf(n), detail: `TestBed.overrideProvider(${n.arguments[0].text}, …) replaces the module under test` });
    }
    if (ts.isObjectLiteralExpression(n)) {
      let provides: string | null = null;
      let overrides: string | null = null;
      for (const p of n.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) continue;
        if (p.name.text === "provide" && ts.isIdentifier(p.initializer) && own.has(p.initializer.text)) provides = p.initializer.text;
        if (["useValue", "useClass", "useFactory", "useExisting"].includes(p.name.text)) {
          // `{ provide: X, useClass: X }` is the real class — not an override.
          if (!(p.name.text === "useClass" && ts.isIdentifier(p.initializer) && own.has(p.initializer.text))) overrides = p.name.text;
        }
      }
      if (provides && overrides)
        selfMocks.push({ kind: "provider-override", line: lineOf(n), detail: `{ provide: ${provides}, ${overrides} } replaces the module under test` });
    }
    ts.forEachChild(n, findMocks);
  };
  findMocks(sf);

  // --- identifiers, helpers, assertions -----------------------------------
  interface Usage {
    ids: Set<string>;
    asserts: boolean;
  }
  const isTestCall = (n: ts.Node): n is ts.CallExpression => {
    if (!ts.isCallExpression(n)) return false;
    const b = baseOf(calleeName(n.expression));
    return !!b && (TEST_FNS.has(b) || SKIP_TEST_FNS.has(b));
  };
  const isAssertCall = (n: ts.CallExpression): boolean => {
    const name = calleeName(n.expression);
    const b = baseOf(name);
    return b === "expect" || b === "expectAsync" || b === "assert" || name === "expect.assertions";
  };
  const usageOf = (root0: ts.Node): Usage => {
    const ids = new Set<string>();
    let asserts = false;
    const walk = (n: ts.Node) => {
      if (ts.isImportDeclaration(n)) return;
      if (ts.isIdentifier(n)) ids.add(n.text);
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) ids.add(`${n.expression.text}.${n.name.text}`);
      if (ts.isCallExpression(n) && isAssertCall(n)) asserts = true;
      ts.forEachChild(n, walk);
    };
    walk(root0);
    return { ids, asserts };
  };

  // Helpers: named functions outside any test block.
  const helpers = new Map<string, ts.Node>();
  const findHelpers = (n: ts.Node) => {
    if (isTestCall(n)) return;
    if (ts.isFunctionDeclaration(n) && n.name && n.body) helpers.set(n.name.text, n.body);
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
    )
      helpers.set(n.name.text, n.initializer.body);
    ts.forEachChild(n, findHelpers);
  };
  findHelpers(sf);
  const helperUsage = new Map<string, Usage>();
  const closure = (u: Usage, seen: Set<string> = new Set()): Usage => {
    const ids = new Set(u.ids);
    let asserts = u.asserts;
    for (const id of u.ids) {
      if (!helpers.has(id) || seen.has(id)) continue;
      seen.add(id);
      if (!helperUsage.has(id)) helperUsage.set(id, usageOf(helpers.get(id)!));
      const h = closure(helperUsage.get(id)!, seen);
      for (const x of h.ids) ids.add(x);
      asserts ||= h.asserts;
    }
    return { ids, asserts };
  };

  const exportsIn = (ids: Set<string>): string[] => {
    const out = new Set<string>();
    for (const [local, exported] of own) {
      if (exported === "*") {
        for (const e of exportNames) if (ids.has(`${local}.${e}`)) out.add(e);
      } else if (ids.has(local) && (exportNames.has(exported) || exportNames.size === 0)) out.add(exported);
    }
    return [...out].sort();
  };

  // Hooks directly inside a block body (a describe callback or the file).
  const hooksOf = (container: ts.Node): Set<string> => {
    const ids = new Set<string>();
    const stmts = ts.isSourceFile(container) ? container.statements : ts.isBlock(container) ? container.statements : null;
    if (!stmts) return ids;
    for (const st of stmts) {
      if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
      if (!HOOK_FNS.has(calleeName(st.expression.expression) ?? "")) continue;
      for (const x of closure(usageOf(st.expression)).ids) ids.add(x);
    }
    return ids;
  };

  const blocks: TestBlock[] = [];
  const walkBlocks = (n: ts.Node, chain: string[], inherited: Set<string>) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      const b = baseOf(name);
      const fn = [...n.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as
        | ts.ArrowFunction
        | ts.FunctionExpression
        | undefined;
      if (b && DESCRIBE_FNS.has(b) && fn) {
        const title = literalText(n.arguments[0]) ?? n.arguments[0]?.getText(sf) ?? "";
        const inner = new Set([...inherited, ...hooksOf(fn.body)]);
        ts.forEachChild(fn.body, (c) => walkBlocks(c, [...chain, title], inner));
        return;
      }
      if (b && (TEST_FNS.has(b) || SKIP_TEST_FNS.has(b)) && fn && !name!.includes(".skip") && !SKIP_TEST_FNS.has(b)) {
        const title = literalText(n.arguments[0]) ?? n.arguments[0]?.getText(sf) ?? "";
        const u = closure(usageOf(fn));
        const ids = new Set([...u.ids, ...inherited]);
        const stmt = ts.isExpressionStatement(n.parent) ? n.parent : n;
        blocks.push({
          name: title,
          fullTitle: [...chain, title].join(" > "),
          source: stmt.getFullText(sf),
          hasAssertion: u.asserts,
          exportsReferenced: exportsIn(ids),
        });
        return;
      }
    }
    ts.forEachChild(n, (c) => walkBlocks(c, chain, inherited));
  };
  walkBlocks(sf, [], hooksOf(sf));

  const asserted = new Set<string>();
  for (const b of blocks) if (b.hasAssertion) for (const e of b.exportsReferenced) asserted.add(e);
  return { selfMocks, blocks, assertedExports: [...asserted].sort(), importsModule };
}

// ===========================================================================
// The diff
// ===========================================================================

export type ReasonCode =
  | "run-errors"
  | "collection-error"
  | "guard-fail"
  | "zero-tests"
  | "failed-tests"
  | "skipped-tests"
  | "self-mock"
  | "no-export-asserted"
  | "file-missing"
  | "packet-missing";

export interface Reason {
  code: ReasonCode;
  detail: string;
}

export interface FileVerdict {
  file: string;
  tests: number;
  passed: number;
  failed: number;
  skipped: number;
  verdict: "executed-green" | "not-proven";
  reasons: Reason[];
  selfMocks: SelfMock[];
  assertedExports: string[];
}

export interface RowAttribution {
  id: string;
  index: number;
  key: string;
  status: "asserted" | "no-passing-test";
  /** Passing tests that cite this row (credited only when the target is executed-green). */
  passingTests: string[];
  /** Every test that cites the row, whatever its status. */
  citedBy: string[];
}

export interface TargetDelta {
  packet: string;
  moduleIds: string[];
  verdict: "executed-green" | "not-proven";
  /** The evidence the run recorded; only set on an executed-green target. */
  evidence: "executed-green" | null;
  reasons: Reason[];
  files: FileVerdict[];
  exports: string[];
  assertedExports: string[];
  unassertedExports: string[];
  rows: {
    total: number;
    asserted: string[];
    uncovered: string[];
    detail: RowAttribution[];
  };
  /** Passing tests that cite no §5.4 row — attribution the designer should add. */
  uncitedPassingTests: string[];
}

export interface LadderDelta {
  baseline: string;
  before: Record<UnitRung, number>;
  after: Record<UnitRung, number>;
  moved: { moduleId: string; from: UnitRung; to: UnitRung }[];
}

export interface UnitCoverageDelta {
  tool: "ui:unit-coverage-diff";
  version: string;
  suite: "unit";
  generated: string;
  results: string;
  /** results.json `run.started` — which run this judged. */
  runStarted: string | null;
  runErrors: string[];
  totals: {
    targets: number;
    executedGreen: number;
    notProven: number;
    rows: number;
    rowsAsserted: number;
  };
  targets: TargetDelta[];
  /** Files in the run that are not QALC files, or could not be attributed. */
  ignored: { file: string; reason: string }[];
  ladder: LadderDelta | null;
}

interface ResultsShape {
  tool?: string;
  suite?: string;
  evidence?: string;
  run?: {
    started?: string;
    requestedSpecs?: string[];
    specsExecuted?: string[];
    errors?: { message?: string }[];
    guards?: { file?: string; severity?: string; check?: string; message?: string }[];
  };
  tests?: { file?: string; title?: string; status?: string }[];
}

const norm = (s: string): string => s.replace(/\\/g, "/").replace(/^\.\//, "");
const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

function matchBlock(title: string, blocks: TestBlock[]): TestBlock | null {
  const t = squash(title);
  return (
    blocks.find((b) => squash(b.fullTitle) === t) ??
    blocks.find((b) => t.endsWith(" > " + squash(b.name)) || t === squash(b.name)) ??
    blocks.find((b) => t.endsWith(squash(b.name))) ??
    null
  );
}

const RUNG_ORDER: UnitRung[] = ["none", "imported", "partial", "asserted", "executed-green"];

export function computeUnitCoverageDiff(opts: {
  root: string;
  qaOut: string;
  results: ResultsShape;
  resultsLabel: string;
  baseline?: UnitCoverage | null;
  baselineLabel?: string;
  now?: string;
}): UnitCoverageDelta {
  const { root, qaOut, results } = opts;
  const aliases = detectAliases(root);
  const tests = (results.tests ?? []).filter(
    (t): t is { file: string; title: string; status: string } => typeof t.file === "string" && typeof t.title === "string",
  );
  const byFile = new Map<string, { title: string; status: string }[]>();
  for (const t of tests) {
    const f = norm(t.file);
    byFile.set(f, [...(byFile.get(f) ?? []), { title: t.title, status: t.status }]);
  }
  const files = [
    ...new Set([
      ...byFile.keys(),
      ...(results.run?.requestedSpecs ?? []).map(norm),
      ...(results.run?.specsExecuted ?? []).map(norm),
    ]),
  ].sort();

  const errors = (results.run?.errors ?? []).map((e) => String(e.message ?? "")).filter(Boolean);
  const mentions = (msg: string, file: string) =>
    msg.replace(/\\/g, "/").includes(file) || msg.includes(path.basename(file));
  const globalErrors = errors.filter((m) => !files.some((f) => mentions(m, f)));
  const failGuards = (results.run?.guards ?? []).filter((g) => g.severity === "fail" && g.file);

  const ignored: { file: string; reason: string }[] = [];
  const perPacket = new Map<string, { packet: ModulePacketInfo | null; files: FileVerdict[]; blocks: Map<string, TestBlock[]> }>();

  for (const file of files) {
    const abs = path.resolve(root, file);
    if (!fs.existsSync(abs)) {
      ignored.push({ file, reason: "not on disk — cannot read its provenance header" });
      continue;
    }
    const src = fs.readFileSync(abs, "utf8");
    const prov = parseProvenance(src);
    if (!prov.hasProvenance || !prov.packet) {
      ignored.push({ file, reason: "no qalc-provenance header — a human test, measured by ui:unit-coverage, never judged here" });
      continue;
    }
    if (prov.suite && prov.suite !== "unit") {
      ignored.push({ file, reason: `provenance says suite ${prov.suite} — not a unit-suite file` });
      continue;
    }

    const packetFile = path.join(qaOut, PACKET_DIR.unit, `${prov.packet}.md`);
    const entry =
      perPacket.get(prov.packet) ??
      {
        packet: fs.existsSync(packetFile) ? parseModulePacket(fs.readFileSync(packetFile, "utf8"), prov.packet) : null,
        files: [],
        blocks: new Map<string, TestBlock[]>(),
      };
    perPacket.set(prov.packet, entry);

    const ts0 = byFile.get(file) ?? [];
    const count = (s: string) => ts0.filter((t) => t.status === s).length;
    const fv: FileVerdict = {
      file,
      tests: ts0.length,
      passed: count("passed"),
      failed: count("failed"),
      skipped: ts0.length - count("passed") - count("failed"),
      verdict: "not-proven",
      reasons: [],
      selfMocks: [],
      assertedExports: [],
    };
    const why = (code: ReasonCode, detail: string) => fv.reasons.push({ code, detail });

    if (globalErrors.length) why("run-errors", globalErrors.join(" | ").slice(0, 600));
    for (const m of errors.filter((m) => mentions(m, file))) why("collection-error", m.slice(0, 600));
    for (const g of failGuards.filter((g) => norm(g.file!) === file)) why("guard-fail", `[${g.check ?? "guard"}] ${g.message ?? ""}`.slice(0, 600));
    if (!fv.tests) why("zero-tests", "the file produced zero tests — a silent collection failure is not evidence");
    if (fv.failed) why("failed-tests", `${fv.failed} of ${fv.tests} test(s) failed — goes to triage`);
    if (fv.skipped) why("skipped-tests", `${fv.skipped} of ${fv.tests} test(s) skipped — the designed tests did not all execute`);

    if (!entry.packet) {
      why("packet-missing", `packet ${prov.packet} is not on disk at ${norm(path.relative(root, packetFile))}`);
    } else {
      const a = analyzeTestFile(src, abs, { root, aliases, packet: entry.packet });
      entry.blocks.set(file, a.blocks);
      fv.selfMocks = a.selfMocks;
      fv.assertedExports = a.assertedExports;
      for (const s of a.selfMocks) why("self-mock", `line ${s.line}: ${s.detail}`);
      if (!a.assertedExports.length)
        why(
          "no-export-asserted",
          a.importsModule
            ? `none of the packet's exports (${entry.packet.exports.map((e) => e.name).join(", ") || "none listed"}) is referenced by a test that asserts`
            : `the file never imports the module under test (${entry.packet.importSpecifier ?? entry.packet.moduleFile ?? "?"})`,
        );
    }
    fv.verdict = fv.reasons.length ? "not-proven" : "executed-green";
    entry.files.push(fv);
  }

  const targets: TargetDelta[] = [];
  for (const [id, e] of [...perPacket].sort((a, b) => a[0].localeCompare(b[0]))) {
    const verdict = e.files.every((f) => f.verdict === "executed-green") && e.files.length ? "executed-green" : "not-proven";
    const exports = e.packet ? e.packet.exports.map((x) => x.name) : [];
    const asserted = [...new Set(e.files.flatMap((f) => f.assertedExports))].sort();
    const rows = e.packet?.rows ?? [];
    const detail: RowAttribution[] = rows.map((r) => ({
      id: r.id,
      index: r.index,
      key: r.key,
      status: "no-passing-test",
      passingTests: [],
      citedBy: [],
    }));
    const uncited: string[] = [];
    for (const f of e.files) {
      const blocks = e.blocks.get(f.file) ?? [];
      for (const t of byFile.get(f.file) ?? []) {
        const b = matchBlock(t.title, blocks);
        const cites = citedRows(`${t.title}\n${b?.source ?? ""}`, rows);
        const label = `${f.file} :: ${t.title}`;
        for (const rid of cites) {
          const d = detail.find((x) => x.id === rid)!;
          d.citedBy.push(label);
          if (t.status === "passed") d.passingTests.push(label);
        }
        if (t.status === "passed" && !cites.length) uncited.push(label);
      }
    }
    for (const d of detail) if (verdict === "executed-green" && d.passingTests.length) d.status = "asserted";
    targets.push({
      packet: id,
      moduleIds: e.packet?.moduleIds ?? [],
      verdict,
      evidence: verdict === "executed-green" ? "executed-green" : null,
      reasons: e.files.flatMap((f) => f.reasons.map((r) => ({ code: r.code, detail: e.files.length > 1 ? `${f.file}: ${r.detail}` : r.detail }))),
      files: e.files,
      exports,
      assertedExports: asserted,
      unassertedExports: exports.filter((x) => !asserted.includes(x)),
      rows: {
        total: rows.length,
        asserted: detail.filter((d) => d.status === "asserted").map((d) => d.id),
        uncovered: detail.filter((d) => d.status !== "asserted").map((d) => d.id),
        detail,
      },
      uncitedPassingTests: uncited.sort(),
    });
  }

  return {
    tool: "ui:unit-coverage-diff",
    version: VERSION,
    suite: "unit",
    generated: opts.now ?? new Date().toISOString(),
    results: opts.resultsLabel,
    runStarted: results.run?.started ?? null,
    runErrors: errors,
    totals: {
      targets: targets.length,
      executedGreen: targets.filter((t) => t.verdict === "executed-green").length,
      notProven: targets.filter((t) => t.verdict === "not-proven").length,
      rows: targets.reduce((n, t) => n + t.rows.total, 0),
      rowsAsserted: targets.reduce((n, t) => n + t.rows.asserted.length, 0),
    },
    targets,
    ignored,
    ladder: opts.baseline ? ladderDelta(opts.baseline, targets, opts.baselineLabel ?? "baseline") : null,
  };
}

/**
 * Before → after over DERIVABLE modules only (the unit-coverage denominator).
 * Only an `executed-green` target moves its module: its asserted exports join
 * the baseline's; all exports asserted → `executed-green`, some → at least
 * `partial`. A rung never moves down here — this run adds evidence, it does not
 * re-measure the human corpus (that is `ui:unit-coverage`'s job).
 */
export function ladderDelta(baseline: UnitCoverage, targets: TargetDelta[], label: string): LadderDelta {
  const blank = (): Record<UnitRung, number> => ({ none: 0, imported: 0, partial: 0, asserted: 0, "executed-green": 0 });
  const greenExports = new Map<string, Set<string>>();
  for (const t of targets.filter((x) => x.verdict === "executed-green"))
    for (const m of t.moduleIds) {
      const s = greenExports.get(m) ?? new Set<string>();
      for (const e of t.assertedExports) s.add(e);
      greenExports.set(m, s);
    }
  const before = blank();
  const after = blank();
  const moved: LadderDelta["moved"] = [];
  for (const m of [...baseline.modules].sort((a, b) => a.moduleId.localeCompare(b.moduleId))) {
    if (m.oracle !== "derivable") continue;
    before[m.rung]++;
    let to: UnitRung = m.rung;
    const g = greenExports.get(m.moduleId);
    if (g && g.size) {
      const all = new Set([...m.assertedExports, ...g]);
      const computed: UnitRung = m.exports.length && m.exports.every((e) => all.has(e)) ? "executed-green" : "partial";
      if (RUNG_ORDER.indexOf(computed) > RUNG_ORDER.indexOf(to)) to = computed;
    }
    after[to]++;
    if (to !== m.rung) moved.push({ moduleId: m.moduleId, from: m.rung, to });
  }
  return { baseline: label, before, after, moved };
}

// ===========================================================================
// Report
// ===========================================================================

export function renderDelta(d: UnitCoverageDelta): string {
  const L: string[] = [];
  L.push(`# Unit suite — coverage delta (QALC files)`, ``);
  L.push(`generated: ${d.generated}  ·  results: \`${d.results}\`${d.runStarted ? `  ·  run started ${d.runStarted}` : ""}`, ``);
  L.push(
    `Evidence vocabulary: \`executed-green\` or \`not-proven\` only — never \`runtime-proven\` (gate-policy §5 inv. 8). ` +
      `A green file that mocks its own module, asserts none of its packet's exports, or ran zero tests is \`not-proven\`.`,
    ``,
  );
  L.push(
    `**${d.totals.executedGreen} executed-green · ${d.totals.notProven} not-proven** of ${d.totals.targets} target(s) · ` +
      `§5.4 rows asserted ${d.totals.rowsAsserted}/${d.totals.rows}`,
    ``,
  );
  if (d.runErrors.length) {
    L.push(`## Run errors`, ``);
    for (const e of d.runErrors) L.push(`- ${e.replace(/\n/g, " ").slice(0, 300)}`);
    L.push(``);
  }
  if (d.ladder) {
    L.push(`## Derivable-module ladder (before → after)`, ``, `baseline: \`${d.ladder.baseline}\``, ``);
    L.push(`| rung | before | after |`, `|---|---|---|`);
    for (const r of RUNG_ORDER) L.push(`| ${r} | ${d.ladder.before[r]} | ${d.ladder.after[r]} |`);
    L.push(``);
    if (d.ladder.moved.length) {
      for (const m of d.ladder.moved) L.push(`- \`${m.moduleId}\`: ${m.from} → ${m.to}`);
      L.push(``);
    }
  }
  L.push(`## Targets`, ``);
  if (!d.targets.length) L.push(`None — no QALC unit file in this run.`, ``);
  for (const t of d.targets) {
    L.push(`### ${t.packet} — ${t.verdict}`, ``);
    for (const f of t.files) L.push(`- \`${f.file}\`: ${f.passed} passed · ${f.failed} failed · ${f.skipped} skipped → ${f.verdict}`);
    if (t.reasons.length) {
      L.push(``, `Reasons:`);
      for (const r of t.reasons) L.push(`- **${r.code}** — ${r.detail}`);
    }
    L.push(
      ``,
      `Exports asserted: ${t.assertedExports.length}/${t.exports.length}` +
        (t.unassertedExports.length ? ` (not asserted: ${t.unassertedExports.map((e) => `\`${e}\``).join(", ")})` : ""),
    );
    L.push(`§5.4 rows asserted: ${t.rows.asserted.length}/${t.rows.total}`, ``);
    if (t.rows.total) {
      L.push(`| row | first cell | status | passing tests citing it |`, `|---|---|---|---|`);
      for (const r of t.rows.detail)
        L.push(`| ${r.id} | ${r.key.replace(/\|/g, "\\|")} | ${r.status} | ${r.passingTests.length} |`);
      L.push(``);
    }
    if (t.uncitedPassingTests.length) {
      L.push(`Passing tests citing no §5.4 row (${t.uncitedPassingTests.length}):`);
      for (const u of t.uncitedPassingTests) L.push(`- ${u}`);
      L.push(``);
    }
  }
  if (d.ignored.length) {
    L.push(`## Not judged`, ``);
    for (const i of d.ignored) L.push(`- \`${i.file}\` — ${i.reason}`);
    L.push(``);
  }
  return L.join("\n");
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(argv: string[], name: string): string | null {
  const i = argv.indexOf(`--${name}`);
  return i > -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const root = path.resolve(arg(argv, "root") ?? process.cwd());
  const qaOut = path.resolve(root, arg(argv, "out") ?? "ui-graph-out");
  const resultsArg = arg(argv, "results");
  if (!resultsArg) {
    console.error(`[ui:unit-coverage-diff] --results <run-dir>/results.json is required`);
    return 2;
  }
  const resultsFile = path.resolve(root, resultsArg.endsWith(".json") ? resultsArg : path.join(resultsArg, "results.json"));
  if (!fs.existsSync(resultsFile)) {
    console.error(`[ui:unit-coverage-diff] no results at ${resultsFile}`);
    return 2;
  }
  const results = JSON.parse(fs.readFileSync(resultsFile, "utf8")) as ResultsShape;
  if (results.suite && results.suite !== "unit") {
    console.error(`[ui:unit-coverage-diff] results are suite ${results.suite}; this tool judges the unit suite only.`);
    return 2;
  }
  if (results.evidence && results.evidence !== "executed-green") {
    console.error(`[ui:unit-coverage-diff] results carry evidence ${results.evidence}; the unit suite's only evidence class is executed-green.`);
    return 2;
  }
  let baseline: UnitCoverage | null = null;
  const baselineArg = arg(argv, "baseline");
  if (baselineArg) {
    const bf = path.resolve(root, baselineArg);
    if (!fs.existsSync(bf)) {
      console.error(`[ui:unit-coverage-diff] no baseline at ${bf}`);
      return 2;
    }
    baseline = JSON.parse(fs.readFileSync(bf, "utf8")) as UnitCoverage;
  }

  const d = computeUnitCoverageDiff({
    root,
    qaOut,
    results,
    resultsLabel: norm(path.relative(root, resultsFile)),
    baseline,
    baselineLabel: baselineArg ? norm(path.relative(root, path.resolve(root, baselineArg))) : undefined,
  });
  const qaDir = path.join(qaOut, "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  fs.writeFileSync(path.join(qaDir, "unit-coverage-delta.json"), JSON.stringify(d, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(qaDir, "unit-coverage-delta.md"), renderDelta(d), "utf8");

  console.log(
    `[ui:unit-coverage-diff] ${d.totals.executedGreen} executed-green · ${d.totals.notProven} not-proven of ${d.totals.targets} target(s) · ` +
      `§5.4 rows asserted ${d.totals.rowsAsserted}/${d.totals.rows}`,
  );
  for (const t of d.targets.filter((x) => x.verdict === "not-proven"))
    console.log(`[ui:unit-coverage-diff]   not-proven ${t.packet}: ${[...new Set(t.reasons.map((r) => r.code))].join(", ")}`);
  if (d.ladder)
    console.log(
      `[ui:unit-coverage-diff] ladder executed-green ${d.ladder.before["executed-green"]} → ${d.ladder.after["executed-green"]} ` +
        `(${d.ladder.moved.length} module(s) moved)`,
    );
  console.log(`[ui:unit-coverage-diff] wrote ${norm(path.relative(root, path.join(qaDir, "unit-coverage-delta.md")))}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
