/**
 * Assertion lint — rejects assertions that cannot fail (BLOCKERS N21, S4).
 *
 * WHY THIS EXISTS
 * ---------------
 * Every designer brief carries the rule "no assertion may be one that cannot
 * fail" (component-packet §5.9 rule 5, module-packet §5.9, the test designer's
 * oracle rules). It was prose only. In run `…-1745` an assertion of exactly
 * this class — `expect.any(...)` as a value's sole constraint — went through an
 * approved Gate B, was transcribed, executed green, and was counted as
 * coverage. A green row that cannot go red is not evidence; it is a row that
 * inflates the numerator while proving nothing.
 *
 * This is the mechanical half of that rule. It is deliberately NARROW: every
 * pattern below is one that a human reviewer would also reject without
 * needing the packet, so a finding here is never a judgement call.
 *
 * WHAT IS REJECTED
 * ----------------
 *  1. `no-assertion`       a test body with no `expect…(` call at all.
 *                          (A helper whose name starts with `expect`, e.g.
 *                          `expectApi(...)`, counts — it wraps one.)
 *  2. `weak-terminal`      the LAST assertion of a test is `toBeDefined()`,
 *                          `toBeTruthy()`, `not.toBeUndefined()`,
 *                          `not.toBeNull()` or `not.toBeFalsy()`.
 *  3. `any-only`           every expected argument is `expect.any(...)` /
 *                          `expect.anything()` (e.g. `toEqual(expect.any(String))`,
 *                          `toHaveBeenCalledWith(expect.anything())`).
 *  4. `pins-nothing`       `toMatchObject` / `objectContaining` whose object
 *                          pins no concrete value — empty, or every leaf is an
 *                          asymmetric "any" matcher.
 *  5. `unfixtured-test`    (automation only) `test` imported from
 *                          `@playwright/test` instead of the app's trace
 *                          fixture — such a spec produces zero trace rows and
 *                          so can never be credited (G40a, N55).
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { lintAssertions } from "./assert-lint.js";
 */

import ts from "typescript";

export type LintSuite = "unit" | "component" | "automation";

export type LintRule = "no-assertion" | "weak-terminal" | "any-only" | "pins-nothing" | "unfixtured-test";

export interface LintFinding {
  rule: LintRule;
  /** 1-based line of the offending node. */
  line: number;
  /** Test title, when the finding belongs to one test. */
  test: string | null;
  message: string;
}

const TEST_FNS = new Set(["it", "test", "fit"]);
const WEAK_TERMINAL = new Set(["toBeDefined", "toBeTruthy"]);
const WEAK_TERMINAL_NEGATED = new Set(["toBeUndefined", "toBeNull", "toBeFalsy"]);
const OBJECT_MATCHERS = new Set(["toMatchObject"]);
/** Matchers whose expected arguments are values the actual must equal. */
const VALUE_MATCHERS = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "toMatchObject",
  "toHaveBeenCalledWith",
  "toHaveBeenLastCalledWith",
  "toHaveBeenNthCalledWith",
  "toHaveReturnedWith",
  "toContainEqual",
  "toHaveProperty",
]);

interface Chain {
  matcher: string;
  negated: boolean;
  args: readonly ts.Expression[];
  node: ts.CallExpression;
}

/** Name of a callee: `it`, `test.only` -> `test`, `expect.soft` -> `expect`. */
function rootName(e: ts.Expression): string | null {
  let cur: ts.Expression = e;
  while (ts.isPropertyAccessExpression(cur)) cur = cur.expression;
  return ts.isIdentifier(cur) ? cur.text : null;
}

/** Is `e` an `expect.any(...)` / `expect.anything()` / `jasmine.any(...)` / `jasmine.anything()`? */
function isAnyMatcher(e: ts.Expression): boolean {
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false;
  const owner = e.expression.expression;
  const name = e.expression.name.text;
  return (
    ts.isIdentifier(owner) &&
    (owner.text === "expect" || owner.text === "jasmine") &&
    (name === "any" || name === "anything")
  );
}

/** `expect.objectContaining({...})` / `jasmine.objectContaining({...})` -> its object arg. */
function objectContainingArg(e: ts.Expression): ts.Expression | null {
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return null;
  const owner = e.expression.expression;
  if (!ts.isIdentifier(owner) || (owner.text !== "expect" && owner.text !== "jasmine")) return null;
  return e.expression.name.text === "objectContaining" ? e.arguments[0] ?? null : null;
}

/**
 * True when an expected value pins NO concrete fact: an any-matcher, or an
 * object / objectContaining whose every leaf pins nothing (an empty object
 * included). Anything else — a literal, an identifier, a call — is treated as
 * pinning something; the lint never guesses what a variable holds.
 */
function pinsNothing(e: ts.Expression): boolean {
  if (isAnyMatcher(e)) return true;
  const inner = objectContainingArg(e);
  if (inner) return pinsNothing(inner);
  if (ts.isObjectLiteralExpression(e)) {
    const props = e.properties.filter(ts.isPropertyAssignment);
    if (props.length !== e.properties.length) return false; // spread / shorthand: unknown, assume pinned
    return props.every((p) => pinsNothing(p.initializer));
  }
  return false;
}

/**
 * Recognise `expect(x)[.not|.resolves|.rejects]*.matcher(args)`.
 * Returns null for anything that is not such a chain.
 */
function asChain(call: ts.CallExpression): Chain | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const matcher = call.expression.name.text;
  let negated = false;
  let cur: ts.Expression = call.expression.expression;
  while (ts.isPropertyAccessExpression(cur)) {
    const n = cur.name.text;
    if (n === "not") negated = !negated;
    else if (n !== "resolves" && n !== "rejects") return null;
    cur = cur.expression;
  }
  if (!ts.isCallExpression(cur)) return null;
  const root = rootName(cur.expression);
  if (root !== "expect") return null;
  // `expect.poll(fn)` / `expect.soft(x)` are still expect roots.
  return { matcher, negated, args: call.arguments, node: call };
}

/** A call that counts as an assertion: an expect chain, or an `expect*` helper. */
function isAssertionCall(call: ts.CallExpression): boolean {
  if (asChain(call)) return true;
  const callee = call.expression;
  return ts.isIdentifier(callee) && /^expect[A-Z]/.test(callee.text);
}

function testTitle(call: ts.CallExpression): string {
  const a = call.arguments[0];
  if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) return a.text;
  return "<dynamic title>";
}

function testBody(call: ts.CallExpression): ts.Node | null {
  for (const a of call.arguments)
    if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) return a.body;
  return null;
}

/** Is this call a test declaration: `it(...)`, `test(...)`, `test.only(...)`, `it.each(...)(...)`? */
function isTestCall(call: ts.CallExpression): boolean {
  const e = call.expression;
  if (ts.isIdentifier(e)) return TEST_FNS.has(e.text);
  if (ts.isPropertyAccessExpression(e)) {
    // test.only / test.fixme are tests; test.describe / test.beforeEach / test.use are not.
    const n = e.name.text;
    return rootName(e) !== null && TEST_FNS.has(rootName(e)!) && (n === "only" || n === "fixme" || n === "fail");
  }
  return false;
}

export function lintAssertions(source: string, fileName: string, suite: LintSuite): LintFinding[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: LintFinding[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  // Rule 5 — the fixture import (automation only).
  if (suite === "automation") {
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      if (st.moduleSpecifier.text !== "@playwright/test") continue;
      const named = st.importClause?.namedBindings;
      if (named && ts.isNamedImports(named) && named.elements.some((el) => el.name.text === "test"))
        out.push({
          rule: "unfixtured-test",
          line: lineOf(st),
          test: null,
          message:
            "`test` is imported from @playwright/test. QALC specs must import `test` from the app's trace fixture — a spec without it records zero trace rows and can never be credited (N55).",
        });
    }
  }

  // Rules 3 and 4 apply to every chain in the file, inside a test or not.
  const visitChains = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const c = asChain(n);
      if (c && VALUE_MATCHERS.has(c.matcher) && c.args.length && !c.negated) {
        if (OBJECT_MATCHERS.has(c.matcher) && pinsNothing(c.args[0]))
          out.push({
            rule: "pins-nothing",
            line: lineOf(n),
            test: null,
            message: `\`${c.matcher}\` with an object that pins no concrete value — it passes for any object of that shape.`,
          });
        else if (c.args.every((a) => pinsNothing(a)))
          out.push({
            rule: "any-only",
            line: lineOf(n),
            test: null,
            message: `\`${c.matcher}\` whose every expected argument is an any-matcher (or an object of them) — it cannot fail for a value of the right type.`,
          });
      }
    }
    ts.forEachChild(n, visitChains);
  };
  visitChains(sf);

  // Rules 1 and 2 — per test.
  const visitTests = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && isTestCall(n)) {
      const body = testBody(n);
      if (body) {
        const calls: ts.CallExpression[] = [];
        const collect = (m: ts.Node): void => {
          if (ts.isCallExpression(m) && isAssertionCall(m)) calls.push(m);
          ts.forEachChild(m, collect);
        };
        collect(body);
        const title = testTitle(n);
        if (!calls.length) {
          out.push({
            rule: "no-assertion",
            line: lineOf(n),
            test: title,
            message: "test contains no assertion — it can only fail by throwing, so a pass proves nothing.",
          });
        } else {
          // Source order; the last one is the row's terminal assertion.
          calls.sort((a, b) => a.getStart(sf) - b.getStart(sf));
          const last = asChain(calls[calls.length - 1]);
          if (
            last &&
            ((!last.negated && WEAK_TERMINAL.has(last.matcher)) ||
              (last.negated && WEAK_TERMINAL_NEGATED.has(last.matcher)))
          )
            out.push({
              rule: "weak-terminal",
              line: lineOf(last.node),
              test: title,
              message: `the test's final assertion is \`${last.negated ? "not." : ""}${last.matcher}()\`, which passes for almost any value.`,
            });
        }
      }
    }
    ts.forEachChild(n, visitTests);
  };
  visitTests(sf);

  return out.sort((a, b) => a.line - b.line);
}
