/**
 * Angular router configuration — reading `Routes` arrays out of TypeScript.
 *
 * Kept separate from `ui.angular.ts` for the same reason `ng-template.ts` is:
 * this is a parser, it is pure apart from the resolver it is handed, and a
 * parser you can test without a scan is a parser that gets tested.
 *
 * WHAT MAKES THIS HARDER THAN IT LOOKS
 * ------------------------------------
 * A React route is one JSX element that states its own path. An Angular URL is
 * assembled from three things that are not in the same file:
 *
 *  1. **Nesting.** `{ path: "", component: MasterPage, children: [ { path: "adminconsole", … } ] }`
 *     contributes an empty segment, so the child's URL is `/adminconsole` and
 *     not `//adminconsole`. Empty parent paths are the common case here, not an
 *     edge case — every top-level route in the reference app's shell uses one.
 *
 *  2. **Lazy loading.** `loadChildren: () => import("./x.module").then(m => m.XModule)`
 *     names a module, which imports a *routing* module, which declares the real
 *     children. Two hops, both literal, and the prefix accumulated so far has to
 *     survive them.
 *
 *  3. **Guards.** `canActivate: [AuthGuard]` decides whether a test can reach
 *     the URL at all without logging in first, which is the single most useful
 *     fact about a route for an automation packet.
 *
 * WHERE IT CANNOT RESOLVE, IT SAYS SO. A `redirectTo` computed from an
 * expression (`environment.production ? "login" : "adminconsole"`) has no
 * static answer, and a lazy import whose module cannot be followed leaves a
 * subtree unreachable. Both are reported rather than dropped — a route table
 * that silently omits half an app is worse than one that admits to it.
 */

import ts from "typescript";
import { decoratorsOf } from "./scan.js";

export interface RawRoute {
  /** The literal `path`, or null when it is computed. */
  path: string | null;
  /** Source text of a non-literal path, for the gap message. */
  pathExpr: string | null;
  component: string | null;
  guards: string[];
  /**
   * The permission the route's `data` states for its guard — `data: { permission: 'X' }`,
   * `{ permissions: ['X'] }` or `{ roles: ['X'] }` — literal only; null otherwise (G27).
   */
  permission: string | null;
  redirectTo: string | null;
  children: RawRoute[];
  /** Import specifier from `loadChildren`, unresolved. */
  lazyModule: string | null;
  line: number;
}

export interface RouteTable {
  /** The file these routes were declared in. */
  file: string;
  /** True for `RouterModule.forRoot`, false for `forChild`. */
  isRoot: boolean;
  routes: RawRoute[];
}

const literal = (n: ts.Node | undefined): string | null =>
  n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;

/** `[AuthGuard, RoleGuard]` -> `["AuthGuard", "RoleGuard"]`. */
function identifierList(n: ts.Node | undefined, sf: ts.SourceFile): string[] {
  if (!n || !ts.isArrayLiteralExpression(n)) return [];
  return n.elements.map((e) => e.getText(sf).trim()).filter(Boolean);
}

/**
 * The module specifier inside `loadChildren`.
 *
 * Both spellings are handled: the arrow form
 * `() => import("./x.module").then(m => m.XModule)`, and the legacy string form
 * `"./x.module#XModule"` — which appears only in commented-out code in the
 * reference app, but costs two lines to support and would otherwise be a
 * silently dropped route the day someone uncomments one.
 */
function lazySpecifier(n: ts.Node | undefined): string | null {
  if (!n) return null;
  const s = literal(n);
  if (s) return s.split("#")[0];
  let found: string | null = null;
  const walk = (x: ts.Node) => {
    if (found) return;
    if (
      ts.isCallExpression(x) &&
      x.expression.kind === ts.SyntaxKind.ImportKeyword &&
      x.arguments[0]
    ) {
      found = literal(x.arguments[0]);
      return;
    }
    ts.forEachChild(x, walk);
  };
  walk(n);
  return found;
}

function readRoute(obj: ts.ObjectLiteralExpression, sf: ts.SourceFile): RawRoute {
  const get = (key: string): ts.Expression | undefined => {
    for (const p of obj.properties)
      if (ts.isPropertyAssignment(p) && p.name?.getText(sf) === key) return p.initializer;
    return undefined;
  };

  const pathNode = get("path");
  const path = pathNode ? literal(pathNode) : null;
  const childrenNode = get("children");
  const componentNode = get("component");

  return {
    path,
    pathExpr: pathNode && path === null ? pathNode.getText(sf).slice(0, 120) : null,
    component: componentNode && ts.isIdentifier(componentNode) ? componentNode.text : null,
    // canActivate plus the other guard hooks — each decides reachability too.
    guards: [
      ...new Set([
        ...identifierList(get("canActivate"), sf),
        ...identifierList(get("canActivateChild"), sf),
        ...identifierList(get("canLoad"), sf),
        ...identifierList(get("canMatch"), sf),
      ]),
    ],
    permission: ((): string | null => {
      const data = get("data");
      if (!data || !ts.isObjectLiteralExpression(data)) return null;
      for (const p of data.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const k = p.name.getText(sf).replace(/["']/g, "");
        if (!/^(permission|permissions|roles?|expectedRoles?)$/.test(k)) continue;
        const v = p.initializer;
        if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) return v.text;
        if (ts.isArrayLiteralExpression(v)) {
          const lits = v.elements.filter((e): e is ts.StringLiteral => ts.isStringLiteral(e)).map((e) => e.text);
          if (lits.length) return lits.join("|");
        }
      }
      return null;
    })(),
    redirectTo: get("redirectTo")
      ? (literal(get("redirectTo")) ?? `{${get("redirectTo")!.getText(sf).slice(0, 80)}}`)
      : null,
    children:
      childrenNode && ts.isArrayLiteralExpression(childrenNode)
        ? childrenNode.elements
            .filter(ts.isObjectLiteralExpression)
            .map((c) => readRoute(c, sf))
        : [],
    lazyModule: lazySpecifier(get("loadChildren")),
    line: sf.getLineAndCharacterOfPosition(obj.getStart(sf)).line + 1,
  };
}

/**
 * Every `RouterModule.forRoot/forChild(X)` in one file.
 *
 * `X` is usually an identifier naming a `const … : Routes = [...]` in the same
 * file, so identifiers are resolved locally before giving up. An array literal
 * passed inline is read directly.
 */
export function routeTablesIn(sf: ts.SourceFile): RouteTable[] {
  const arrays = new Map<string, ts.ArrayLiteralExpression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations)
      if (ts.isIdentifier(d.name) && d.initializer && ts.isArrayLiteralExpression(d.initializer))
        arrays.set(d.name.text, d.initializer);
  }

  const out: RouteTable[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      const target = n.expression.expression.getText(sf);
      if (target === "RouterModule" && (method === "forRoot" || method === "forChild")) {
        const arg = n.arguments[0];
        const arr =
          arg && ts.isArrayLiteralExpression(arg)
            ? arg
            : arg && ts.isIdentifier(arg)
              ? arrays.get(arg.text)
              : undefined;
        if (arr)
          out.push({
            file: sf.fileName,
            isRoot: method === "forRoot",
            routes: arr.elements.filter(ts.isObjectLiteralExpression).map((o) => readRoute(o, sf)),
          });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Follow a lazy `loadChildren` specifier to the file that declares the children.
 *
 * Two hops, and both are literal reads rather than inference:
 *
 *   `./x.module`  ->  x.module.ts  ->  its @NgModule imports  ->  XRoutingModule
 *                 ->  x-routing.module.ts
 *
 * The second hop matters. Resolving only the first gives a module whose own
 * `RouterModule.forChild` call is in a *different* file, so the child routes
 * would be missed and the subtree would silently vanish from the table.
 *
 * Returns null rather than guessing when either hop fails — a directory-name
 * heuristic would be right most of the time here, and "most of the time" is not
 * a property a URL table should have.
 */
export function resolveLazyRoutingFile(
  fromFile: string,
  spec: string,
  resolveImport: (from: string, spec: string) => string | null,
  parse: (file: string) => ts.SourceFile | null,
): { file: string; via: string } | null {
  const moduleFile = resolveImport(fromFile, spec);
  if (!moduleFile) return null;
  const sf = parse(moduleFile);
  if (!sf) return null;

  // Does this module declare routes itself?
  if (routeTablesIn(sf).length) return { file: moduleFile, via: "module declares routes directly" };

  // Otherwise find the *RoutingModule it imports, and follow that.
  const importedFrom = new Map<string, string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    const from = literal(stmt.moduleSpecifier);
    if (!from) continue;
    const named = stmt.importClause.namedBindings;
    if (named && ts.isNamedImports(named))
      for (const e of named.elements) importedFrom.set(e.name.text, from);
  }

  for (const stmt of sf.statements) {
    if (!ts.isClassDeclaration(stmt)) continue;
    for (const dec of decoratorsOf(stmt)) {
      const call = dec.expression;
      if (!ts.isCallExpression(call) || call.expression.getText(sf) !== "NgModule") continue;
      const arg = call.arguments[0];
      if (!arg || !ts.isObjectLiteralExpression(arg)) continue;
      for (const p of arg.properties) {
        if (!ts.isPropertyAssignment(p) || p.name?.getText(sf) !== "imports") continue;
        if (!ts.isArrayLiteralExpression(p.initializer)) continue;
        for (const e of p.initializer.elements) {
          const name = e.getText(sf).trim();
          if (!/RoutingModule$/.test(name)) continue;
          const src = importedFrom.get(name);
          if (!src) continue;
          const resolved = resolveImport(moduleFile, src);
          if (resolved) return { file: resolved, via: name };
        }
      }
    }
  }
  return null;
}

/** `/a` + `b` -> `/a/b`; an empty segment contributes nothing. */
export function joinPath(prefix: string, segment: string): string {
  const s = segment.replace(/^\/+|\/+$/g, "");
  if (!s) return prefix || "/";
  const p = (prefix === "/" ? "" : prefix).replace(/\/+$/, "");
  return `${p}/${s}`;
}
