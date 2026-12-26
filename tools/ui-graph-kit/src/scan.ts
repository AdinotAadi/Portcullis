/**
 * AST scanner — walks .tsx sources and emits raw graph nodes/edges.
 *
 * Uses the TypeScript compiler API syntactically (no type checker) so it stays
 * fast and never needs a clean build to run.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import {
  GUARD_COMPONENTS,
  INPUT_TYPES,
  INTERACTIVE,
  NAME_FROM_CONTENT,
  NON_INTERACTIVE_KINDS,
  hookWrapper,
  LOCAL_MOCK_SURFACE_HOOKS,
  type Descriptor,
} from "./registry.js";
import type {
  AccessibleName,
  ApiNode,
  ComponentNode,
  Diagnostic,
  Edge,
  ElementAttrs,
  ElementNode,
  GraphNode,
  GuardNode,
  HookOrigin,
  GlobalIO,
  ModuleExport,
  ModuleHazards,
  ParamSpec,
  PropSpec,
  TypeMember,
  ModuleExportKind,
  ModuleNode,
  ModuleOracle,
  ModuleRisk,
  OracleSource,
  PolicyRule,
  RouteNode,
  UrlValueSource,
} from "./types.js";
import type { Ctx, ScanServices, UiProducer } from "./ui-producer.js";
import { AngularUiProducer } from "./ui.angular.js";
import { ReactUiProducer } from "./ui.react.js";

/**
 * Which front-end framework this app is written in.
 *
 * The module half of this scanner — exports, params, type expansion, policy
 * rules, zod — is framework-agnostic TypeScript analysis and runs unchanged for
 * both. Only the *surface* differs: React states its UI in JSX and issues
 * requests through `fetch`/`axios`; Angular states its UI in HTML templates and
 * issues requests through an injected `HttpClient`.
 *
 * Defaults to `react` so every existing config keeps its current behaviour.
 */
export type Stack = "react" | "angular";

export interface ScanOptions {
  root: string;
  appName: string;
  srcDirs: string[];
  aliases: Record<string, string>;
  basename: string | null;
  baseUrl: string | null;
  exclude: RegExp[];
  /** Default `"react"` — omitted in every pre-existing caller. */
  stack?: Stack;
  /**
   * Angular: the translation bundle directory the target build runs (`i18n`,
   * `i18nci`). Resolves keys whose text differs between bundles (G16).
   * Absent: such keys stay unresolved, as before.
   */
  i18nBundle?: string | null;
}

// `Ctx` moved to ui-producer.ts: it describes a POSITION in a screen —
// which gates reach it, whether it repeats, which overlay it sits behind —
// and those questions have the same answers whatever the template language.

/** One line, single spaces — a rule chain spanning several source lines reads
 *  as one rule in a packet table. */
/**
 * A node's modifiers, across TypeScript versions.
 *
 * `ts.canHaveModifiers` / `ts.getModifiers` arrived in **TypeScript 4.8**. The
 * kit runs from the *application's* `node_modules`, and an Angular 14 app pins
 * `typescript ~4.6.4` — a version it cannot raise without breaking `ng build`,
 * since Angular 14 refuses anything newer. Calling the 4.8 API there throws
 * `ts.getModifiers is not a function` on the very first source file.
 *
 * So the kit must work against whatever TypeScript its target has, rather than
 * the newest one. `node.modifiers` is the pre-4.8 form and is still populated
 * on the declarations this scanner reads.
 */
/**
 * A node's decorators, across TypeScript versions.
 *
 * N32 in a second place, and a nastier one. Before **TypeScript 4.8**
 * decorators live on `node.decorators`, a field entirely separate from
 * `node.modifiers`; from 4.8 they are merged into the modifier list and read
 * through `ts.getDecorators`. The reference Angular 14 app pins
 * `typescript ~4.6.4` and cannot raise it without breaking `ng build`.
 *
 * Why this needed its own helper rather than reusing `modifiersOf`: on 4.6
 * that returns `node.modifiers`, which does NOT contain decorators. So it
 * did not throw and it did not warn — it returned an answer that was simply
 * empty, and `@Component` detection silently found zero components in an
 * app with 195 of them. A compatibility shim that degrades to a wrong answer
 * instead of an error is worse than no shim at all, which is the only reason
 * this comment is this long.
 */
export function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  const api = ts as unknown as {
    canHaveDecorators?: (n: ts.Node) => boolean;
    getDecorators?: (n: ts.Node) => readonly ts.Decorator[] | undefined;
  };
  if (typeof api.canHaveDecorators === "function" && typeof api.getDecorators === "function")
    return api.canHaveDecorators(node) ? (api.getDecorators(node) ?? []) : [];
  return (node as unknown as { decorators?: readonly ts.Decorator[] }).decorators ?? [];
}
export function modifiersOf(node: ts.Node): readonly ts.ModifierLike[] {
  const api = ts as unknown as {
    canHaveModifiers?: (n: ts.Node) => boolean;
    getModifiers?: (n: ts.Node) => readonly ts.ModifierLike[] | undefined;
  };
  if (typeof api.canHaveModifiers === "function" && typeof api.getModifiers === "function")
    return api.canHaveModifiers(node) ? (api.getModifiers(node) ?? []) : [];
  return ((node as unknown as { modifiers?: readonly ts.ModifierLike[] }).modifiers ?? []);
}

/**
 * `expr satisfies T`, when the host TypeScript knows what that is.
 *
 * `ts.isSatisfiesExpression` arrived in **TypeScript 4.9**. On 4.6 the operator
 * cannot be written in the first place, so a false answer is not merely safe —
 * it is correct. Same reason as `modifiersOf`: the kit runs on the target app's
 * TypeScript, not its own.
 */
function isSatisfies(n: ts.Node): boolean {
  const f = (ts as unknown as { isSatisfiesExpression?: (x: ts.Node) => boolean })
    .isSatisfiesExpression;
  return typeof f === "function" ? f(n) : false;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Browser globals a module performs I/O through, in source order of first
 * use. AST-driven rather than a text regex so a mention inside a string or a
 * comment does not count, and so a locally-declared `const fetch = …` is not
 * mistaken for the global.
 */
export function globalIOIn(sf: ts.SourceFile): GlobalIO[] {
  const KINDS: Record<string, GlobalIO["kind"]> = {
    fetch: "network",
    XMLHttpRequest: "network",
    WebSocket: "network",
    EventSource: "network",
    localStorage: "storage",
    sessionStorage: "storage",
    indexedDB: "storage",
    caches: "storage",
    navigator: "device",
    Notification: "device",
    // U17 — seams the list used to miss. A test that does not control these
    // either leaks state across tests or navigates the jsdom window away.
    BroadcastChannel: "network",
    Worker: "device",
    location: "navigation",
    history: "navigation",
  };
  /** Members of `document` / `window` that are seams on their own (U17). */
  const MEMBER_SEAMS: Record<string, Record<string, GlobalIO["kind"]>> = {
    document: { cookie: "storage" },
    window: { open: "navigation", location: "navigation", history: "navigation", postMessage: "network" },
  };
  // Names bound in this file shadow the global and must not be reported.
  const shadowed = new Set<string>();
  const collectShadows = (n: ts.Node) => {
    if (
      (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isFunctionDeclaration(n)) &&
      n.name &&
      ts.isIdentifier(n.name)
    )
      shadowed.add(n.name.text);
    if (ts.isImportSpecifier(n)) shadowed.add(n.name.text);
    ts.forEachChild(n, collectShadows);
  };
  collectShadows(sf);

  const found = new Map<string, GlobalIO>();
  const visit = (n: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      !shadowed.has(n.expression.text) &&
      MEMBER_SEAMS[n.expression.text]?.[n.name.text]
    ) {
      const name = `${n.expression.text}.${n.name.text}`;
      if (!found.has(name)) found.set(name, { name, kind: MEMBER_SEAMS[n.expression.text][n.name.text] });
    }
    if (ts.isIdentifier(n) && KINDS[n.text] && !shadowed.has(n.text)) {
      const p = n.parent;
      // `foo.fetch` is a method on something else; `window.fetch` and
      // `globalThis.fetch` are the global reached the long way round.
      const isMemberName = p && ts.isPropertyAccessExpression(p) && p.name === n;
      const viaHost =
        isMemberName &&
        ts.isIdentifier((p as ts.PropertyAccessExpression).expression) &&
        /^(window|globalThis|self)$/.test(
          ((p as ts.PropertyAccessExpression).expression as ts.Identifier).text,
        );
      const isPropKey = p && ts.isPropertyAssignment(p) && p.name === n;
      if ((!isMemberName || viaHost) && !isPropKey) {
        // `navigator.clipboard` is more useful to a test author than bare
        // `navigator`, so carry the member when there is one.
        const name =
          p && ts.isPropertyAccessExpression(p) && p.expression === n
            ? `${n.text}.${p.name.text}`
            : n.text;
        if (!found.has(name)) found.set(name, { name, kind: KINDS[n.text] });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...found.values()];
}

/**
 * Angular reactive-form validation (U6) — the zod of this stack.
 *
 *   this.fb.group({ email: ["", [Validators.required, Validators.email]] })
 *   new FormGroup({ name: new FormControl("", Validators.maxLength(64)) })
 *
 * Each rule is recorded as the Angular ERROR KEY a test asserts with
 * `control.hasError(key)` — `required`, `email`, `minlength{requiredLength:3}`
 * — so the row can fail. A custom `ValidatorFn` is recorded by name; what key
 * it sets is the validator's own source and stays a question.
 */
export function ngFormRulesIn(sf: ts.SourceFile): { group: string; fields: { name: string; validators: string[] }[] }[] {
  const out: { group: string; fields: { name: string; validators: string[] }[] }[] = [];
  const keyOf = (v: ts.Expression): string => {
    const t = v.getText(sf).replace(/\s+/g, "");
    const m = /^Validators\.(\w+)(?:\((.*)\))?$/.exec(t);
    if (!m) return `custom:${t.slice(0, 60)}`;
    const [, name, arg] = m;
    const lower = name.toLowerCase();
    if (lower === "minlength" || lower === "maxlength") return `${lower}{requiredLength:${arg}}`;
    if (lower === "min" || lower === "max") return `${lower}{${lower}:${arg}}`;
    if (lower === "pattern") return `pattern{requiredPattern:${arg}}`;
    return lower === "requiredtrue" ? "required" : lower;
  };
  const validatorsOf = (e: ts.Expression | undefined): string[] => {
    if (!e) return [];
    if (ts.isArrayLiteralExpression(e)) return e.elements.map(keyOf);
    return [keyOf(e)];
  };
  const fieldsOf = (obj: ts.ObjectLiteralExpression) => {
    const fields: { name: string; validators: string[] }[] = [];
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const name = p.name.getText(sf).replace(/["']/g, "");
      const v = p.initializer;
      // fb.group shorthand: [initial, validators, asyncValidators]
      if (ts.isArrayLiteralExpression(v)) fields.push({ name, validators: validatorsOf(v.elements[1]) });
      // new FormControl(initial, validators) / fb.control(initial, validators)
      else if ((ts.isNewExpression(v) || ts.isCallExpression(v)) && /FormControl$|\.control$/.test(v.expression.getText(sf)))
        fields.push({ name, validators: validatorsOf(v.arguments?.[1]) });
    }
    return fields.filter((f) => f.validators.length);
  };
  const groupName = (n: ts.Node): string => {
    const p = n.parent;
    if (p && ts.isBinaryExpression(p) && ts.isPropertyAccessExpression(p.left)) return p.left.name.text;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isPropertyDeclaration(p)) return p.name.getText(sf);
    if (p && ts.isPropertyAssignment(p)) return p.name.getText(sf);
    return "form";
  };
  const visit = (n: ts.Node) => {
    const isGroup =
      (ts.isCallExpression(n) && /(^|\.)(fb|formBuilder|_fb|builder)\.group$/.test(n.expression.getText(sf))) ||
      (ts.isNewExpression(n) && n.expression.getText(sf) === "FormGroup");
    const arg = isGroup ? (n as ts.CallExpression | ts.NewExpression).arguments?.[0] : undefined;
    if (arg && ts.isObjectLiteralExpression(arg)) {
      const fields = fieldsOf(arg);
      if (fields.length) out.push({ group: groupName(n), fields });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * An Angular module's own kind (U5), or null. Class decorators and
 * `implements` clauses, plus the functional APIs typed `CanActivateFn` /
 * `ResolveFn` / `HttpInterceptorFn`.
 */
export function angularModuleKind(sf: ts.SourceFile): "guard" | "resolver" | "interceptor" | "pipe" | null {
  // An @NgModule file is wiring, whatever it happens to declare inline — a
  // module declaring a small DatePipe beside itself is not "a pipe".
  if (
    sf.statements.some(
      (st) => ts.isClassDeclaration(st) && decoratorsOf(st).some((d) => /^NgModule\b/.test(d.expression.getText(sf))),
    )
  )
    return null;
  for (const st of sf.statements) {
    if (ts.isClassDeclaration(st)) {
      const decs = decoratorsOf(st).map((d) => d.expression.getText(sf));
      if (decs.some((d) => /^Pipe\b/.test(d))) return "pipe";
      const impl = (st.heritageClauses ?? [])
        .filter((h) => h.token === ts.SyntaxKind.ImplementsKeyword)
        .flatMap((h) => h.types.map((t) => t.expression.getText(sf)));
      if (impl.some((i) => /^(CanActivate|CanActivateChild|CanDeactivate|CanLoad|CanMatch)$/.test(i))) return "guard";
      if (impl.some((i) => /^Resolve$/.test(i))) return "resolver";
      if (impl.some((i) => /^HttpInterceptor$/.test(i))) return "interceptor";
    }
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        const t = d.type?.getText(sf) ?? "";
        if (/^(CanActivateFn|CanActivateChildFn|CanDeactivateFn|CanMatchFn)\b/.test(t)) return "guard";
        if (/^ResolveFn\b/.test(t)) return "resolver";
        if (/^HttpInterceptorFn\b/.test(t)) return "interceptor";
      }
  }
  return null;
}

/**
 * The action arms a reducer declares (U2): the `case` labels of a
 * `switch (action.type)` (or `switch (type)`), and the keys of a Redux
 * Toolkit `createSlice({ reducers: { … } })`. Each arm is a transition the
 * source states, which is what makes a reducer's oracle derivable.
 */
export function reducerArmsIn(sf: ts.SourceFile): string[] {
  const arms = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isSwitchStatement(n) && /(^|\.)type$/.test(n.expression.getText(sf)))
      for (const c of n.caseBlock.clauses)
        if (ts.isCaseClause(c)) arms.add(c.expression.getText(sf).replace(/^["'`]|["'`]$/g, ""));
    if (ts.isCallExpression(n) && /(^|\.)createSlice$/.test(n.expression.getText(sf))) {
      const cfg = n.arguments[0];
      if (cfg && ts.isObjectLiteralExpression(cfg))
        for (const p of cfg.properties)
          if (ts.isPropertyAssignment(p) && p.name.getText(sf) === "reducers" && ts.isObjectLiteralExpression(p.initializer))
            for (const r of p.initializer.properties) if (r.name) arms.add(r.name.getText(sf));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...arms].sort();
}

/**
 * Recorded non-determinism and module-scope state (U16 / C14). AST-driven so a
 * mention in a string or comment does not count. Each entry names what was
 * seen, so a hazard line in a packet is a fact a reader can find, never a
 * guess from the module's kind or a package name.
 */
export function hazardsIn(sf: ts.SourceFile): ModuleHazards {
  const clock = new Set<string>();
  const random = new Set<string>();
  const env = new Set<string>();
  const moduleState = new Set<string>();
  const timers = new Set<string>();
  const streams = new Set<string>();
  const text = (n: ts.Node) => n.getText(sf);

  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = text(n.expression);
      if (/^(Date\.now|performance\.now)$/.test(callee)) clock.add(`${callee}()`);
      if (/^(Math\.random|crypto\.randomUUID|crypto\.getRandomValues|window\.crypto\.randomUUID)$/.test(callee))
        random.add(`${callee}()`);
      if (/^(window\.)?(setTimeout|setInterval)$/.test(callee) || /^(timer|interval)$/.test(callee))
        timers.add(callee.replace(/^window\./, ""));
      // G19 — rxjs `webSocket(url)`: a push channel imported, not a global.
      if (callee === "webSocket") streams.add("webSocket()");
    }
    if (ts.isNewExpression(n) && text(n.expression) === "Date" && !(n.arguments?.length)) clock.add("new Date()");
    // G19 — server push. A test cannot cause what the server pushes; it can
    // only control the channel (mock it) or wait on the UI after a user-caused event.
    if (ts.isNewExpression(n) && /^(WebSocket|EventSource|HubConnectionBuilder|signalR\.HubConnectionBuilder)$/.test(text(n.expression)))
      streams.add(`new ${text(n.expression)}()`);
    if (ts.isPropertyAccessExpression(n)) {
      const t = text(n);
      // Name the VARIABLE, not the object — `import.meta.env.VITE_API_URL`.
      const m = /^(import\.meta\.env|process\.env|environment)\.([A-Za-z_$][\w$]*)$/.exec(t);
      if (m && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && m[1] !== "environment"))
        env.add(t);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);

  // Module scope: a top-level call runs once per import and its effect
  // survives between tests; a module `let` that something reassigns is state.
  const lets = new Set<string>();
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isCallExpression(st.expression))
      moduleState.add(`top-level call ${text(st.expression.expression)}()`);
    if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Let)
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) lets.add(d.name.text);
  }
  if (lets.size) {
    const reassigned = (n: ts.Node): void => {
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        ts.isIdentifier(n.left) &&
        lets.has(n.left.text)
      )
        moduleState.add(`module let ${n.left.text} is reassigned`);
      ts.forEachChild(n, reassigned);
    };
    for (const st of sf.statements) if (!ts.isVariableStatement(st)) reassigned(st);
  }

  const out: ModuleHazards = {};
  const put = (k: keyof ModuleHazards, s: Set<string>) => {
    if (s.size) out[k] = [...s].sort();
  };
  put("clock", clock);
  put("random", random);
  put("env", env);
  put("moduleState", moduleState);
  put("timers", timers);
  put("streams", streams);
  return out;
}

/**
 * What `extractZodFields` found in one file's `z.object({...})` literals.
 *
 * The two halves exist because a field this walker cannot read is NOT the same
 * as a field that is absent, and the packet must be able to tell a designer
 * which it is looking at. Reporting only `fields` is what let §5.4 print a
 * partial table under the banner "every field": eleven required fields across
 * seven schemas were dropped in silence, every positive test row built from
 * that table failed on `…=Required`, and nothing upstream could say why.
 */
export interface ZodFieldExtraction {
  /** field -> the COMPLETE rule chain, for values written inline as `z.…`. */
  fields: Map<string, string>;
  /**
   * field -> the raw expression, for values this text walker cannot read as a
   * rule: an identifier naming a shared const or another schema, a helper call,
   * a conditional. Never silently discarded — a caller that cannot resolve one
   * must still be able to declare it.
   */
  unresolved: Map<string, string>;
}

/**
 * `email: z.string().email("...")` -> field -> the COMPLETE rule chain.
 *
 * Bracket-balanced on purpose. The original one-line regex stopped at the
 * first comma or newline, which truncated every rule that carried a message
 * or a nested type — `z.string().length(6` and `z.union([` are not rules, they
 * are fragments, and a fragment is a misleading oracle rather than a partial
 * one. That was tolerable while this fed a display; it is not tolerable now
 * that module-packet §5.4 hands these to a designer as the thing to assert.
 *
 * Only reads the body of a `z.object({...})`, so `ctx.addIssue({ code:
 * z.ZodIssueCode.custom })` inside a `.superRefine()` no longer registers as
 * a field named `code`.
 *
 * Pure, and exported for the tests: no `this`, no filesystem, no TypeScript
 * program. Give it source text, get a table back.
 */
/**
 * Walk one object literal's body from `start` (the index just after its `{`),
 * sorting each `key: value` into `fields` or `unresolved`. Returns the index of
 * the closing `}`, so a caller can resume past the span it just consumed.
 *
 * Shared by the two entry points because `z.object({...})` and the bare
 * `{...}` handed to `.extend()` are the same grammar with a different preamble.
 */
function walkObjectBody(
  text: string,
  start: number,
  fields: Map<string, string>,
  unresolved: Map<string, string>,
): number {
  let i = start;
  let depth = 0;
  let key: string | null = null;
  let valueStart = -1;
  // A value is a rule only when it is written inline as a `z.` chain. Anything
  // else is recorded rather than dropped.
  const take = (k: string, raw: string): void => {
    if (/^z\s*\./.test(raw)) fields.set(k, collapse(raw));
    else if (raw) unresolved.set(k, collapse(raw));
  };
  for (; i < text.length; i++) {
    const c = text[i];
    if (depth === 0 && c === "}") break; // end of this object literal
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && c === ":" && key === null) {
      // Back up over whitespace to read the key.
      let j = i - 1;
      while (j >= 0 && /\s/.test(text[j])) j--;
      const e = j;
      while (j >= 0 && /[\w$]/.test(text[j])) j--;
      key = text.slice(j + 1, e + 1);
      valueStart = i + 1;
    } else if (depth === 0 && c === "," && key !== null) {
      take(key, text.slice(valueStart, i).trim());
      key = null;
      valueStart = -1;
    }
  }
  // Trailing entry with no comma before `}`.
  if (key !== null && valueStart > -1) take(key, text.slice(valueStart, i).trim());
  return i;
}

export function extractZodFields(text: string): ZodFieldExtraction {
  const fields = new Map<string, string>();
  const unresolved = new Map<string, string>();
  const OBJ = /z\s*\.\s*object\s*\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = OBJ.exec(text))) {
    const end = walkObjectBody(text, m.index + m[0].length, fields, unresolved);
    // Resume past the literal just consumed. Without this the `/g` regex
    // restarts just after `z.object({` and re-enters any NESTED `z.object`,
    // merging the inner keys into this schema's map as if they were its own
    // top-level fields. That is the mirror of a dropped field and strictly
    // worse: a dropped field makes a fixture incomplete, a phantom field makes
    // a designer fixture something the schema does not have.
    OBJ.lastIndex = end;
  }
  return { fields, unresolved };
}

/**
 * The first bare `{...}` in `text` — the literal handed to `.extend()`, which
 * carries no `z.object(` preamble of its own.
 */
function extractObjectLiteral(text: string): ZodFieldExtraction {
  const fields = new Map<string, string>();
  const unresolved = new Map<string, string>();
  const open = text.indexOf("{");
  if (open > -1) walkObjectBody(text, open + 1, fields, unresolved);
  return { fields, unresolved };
}

/** One schema's resolved rule table, plus how it was arrived at. */
export interface ZodSchemaTable extends ZodFieldExtraction {
  /**
   * Set when this schema is built from another rather than written inline —
   * `accountSchema = accountSchemaBase.extend({...})`. The packet states this
   * instead of asserting, as it used to, that derived schemas' fields "are
   * recorded under the BASE schema above" — a claim the scanner never checked.
   */
  derivedFrom?: { base: string; op: string };
}

/** Derivations whose effect on the FIELD SET this walker can state honestly. */
const DERIVE_OPS = new Set(["extend", "merge", "pick", "omit"]);
/** Derivations that change validation but not which fields exist. */
const PASSTHROUGH_OPS = new Set([
  "refine",
  "superRefine",
  "partial",
  "required",
  "strict",
  "strip",
  "passthrough",
  "catchall",
  "describe",
  "optional",
  "nullable",
  "readonly",
  "brand",
  "default",
]);

/**
 * Turn `name -> initializer text` into `name -> rule table`, following
 * derivations.
 *
 * Why this is a second pass rather than part of the AST walk: a schema may be
 * derived from one declared later in the file, and the walk visits in source
 * order. Resolving inline made the result depend on declaration order, which is
 * exactly the kind of silent, input-shaped inconsistency that produced a
 * truncated §5.4 in the first place.
 *
 * The rule it will not break: **a derivation it cannot evaluate is declared,
 * never approximated.** `accountEmailVerificationSchema` was previously indexed
 * as nothing at all, and the packet then told the designer these were "schemas
 * derived from another … whose own fields the scanner records under the BASE
 * schema above" — which the scanner had not verified and, here, was not true.
 */
export function resolveZodSchemas(
  raw: Map<string, string>,
  /**
   * Every other `const` in the same file, by name. A field written as
   * `email: emailField` is not a guess to be resolved — the scanner has
   * already read `emailField`'s declaration, and substituting it recovers the
   * real rule. Six of the eleven fields lost on the first run were this shape.
   */
  consts?: Map<string, string>,
): Map<string, ZodSchemaTable> {
  const out = new Map<string, ZodSchemaTable>();
  const inFlight = new Set<string>();

  /**
   * Promote any unresolved value that is a bare identifier naming a local
   * const whose own text IS a rule. A reference to another SCHEMA is left
   * declared on purpose: its fields belong to its own table, and flattening
   * them here would reproduce the phantom-field bug one level up.
   */
  const substituteConsts = (t: ZodSchemaTable): void => {
    if (!consts?.size) return;
    for (const [field, expr] of [...t.unresolved]) {
      const id = /^([A-Za-z_$][\w$]*)$/.exec(expr)?.[1];
      if (!id || raw.has(id)) continue; // not an identifier, or it is a schema
      const decl = consts.get(id);
      if (!decl || !/^z\s*\./.test(decl.trim())) continue;
      t.fields.set(field, collapse(decl));
      t.unresolved.delete(field);
    }
  };

  const resolve = (name: string): ZodSchemaTable => {
    const cached = out.get(name);
    if (cached) return cached;
    const text = (raw.get(name) ?? "").trim();
    const empty = (): ZodSchemaTable => ({ fields: new Map(), unresolved: new Map() });

    // A cycle is a source-level impossibility, but guard rather than hang.
    if (inFlight.has(name)) return empty();
    inFlight.add(name);
    const done = (t: ZodSchemaTable): ZodSchemaTable => {
      substituteConsts(t);
      inFlight.delete(name);
      out.set(name, t);
      return t;
    };

    // Written inline: `z.object({...})`, possibly with trailing operators.
    if (/^z\s*[.\s]/.test(text)) return done(extractZodFields(text));

    // Derived: `<base>.<op>(...)`, where <base> is another declared schema.
    const m = /^([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(text);
    if (!m) return done(empty());
    const [, base, op] = m;
    if (!raw.has(base)) {
      // The base is imported or otherwise not in this file. State the shape of
      // the gap rather than pretending the fields are elsewhere.
      const t = empty();
      t.unresolved.set(`<derived>`, collapse(text));
      t.derivedFrom = { base, op };
      return done(t);
    }

    const from = resolve(base);
    const t: ZodSchemaTable = {
      fields: new Map(from.fields),
      unresolved: new Map(from.unresolved),
      derivedFrom: { base, op },
    };

    if (PASSTHROUGH_OPS.has(op)) return done(t);

    if (DERIVE_OPS.has(op)) {
      if (op === "extend") {
        // The literal handed to `.extend({...})` carries the added fields.
        const added = extractObjectLiteral(text.slice(m[0].length - 1));
        for (const [k, v] of added.fields) t.fields.set(k, v);
        for (const [k, v] of added.unresolved) t.unresolved.set(k, v);
      } else if (op === "merge") {
        const other = /\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(text.slice(m[0].length - 1));
        if (other && raw.has(other[1])) {
          const o = resolve(other[1]);
          for (const [k, v] of o.fields) t.fields.set(k, v);
          for (const [k, v] of o.unresolved) t.unresolved.set(k, v);
        } else t.unresolved.set(`<merge>`, collapse(text));
      } else {
        // pick / omit — the mask's KEYS name the fields, the values are booleans.
        const mask = /\{([\s\S]*?)\}/.exec(text.slice(m[0].length - 1));
        const keys = mask
          ? [...mask[1].matchAll(/([A-Za-z_$][\w$]*)\s*:/g)].map((x) => x[1])
          : [];
        if (!keys.length) t.unresolved.set(`<${op}>`, collapse(text));
        else if (op === "pick") {
          for (const k of [...t.fields.keys()]) if (!keys.includes(k)) t.fields.delete(k);
          for (const k of [...t.unresolved.keys()]) if (!keys.includes(k)) t.unresolved.delete(k);
        } else {
          for (const k of keys) {
            t.fields.delete(k);
            t.unresolved.delete(k);
          }
        }
      }
      return done(t);
    }

    // An operator this walker does not model. Keep the base's fields — they are
    // real — and declare the operator so the packet can say so.
    t.unresolved.set(`<${op}>`, collapse(text));
    return done(t);
  };

  for (const name of raw.keys()) resolve(name);
  return out;
}

interface RawApi {
  id: string;
  method: string;
  pathTemplate: string;
  query: string[];
  onMount: boolean;
  ownerFn: string | null;
  pos: number;
  end: number;
  file: string;
  line: number;
}

/**
 * One Angular request URL, folded. `path` names each placeholder
 * (`/labels/:tagId/:environmentId`); `idPath` is the same path with every
 * placeholder as `:param`, so a request's identity does not depend on what
 * its caller happened to name the argument.
 */
interface FoldedUrl {
  path: string;
  idPath: string;
  base: string | null;
  gap: string | null;
  pathParams: UrlValueSource[];
  queryParams: (UrlValueSource & { conditional: boolean })[];
  queryComplete: boolean;
}

/** `.ts` is included so API clients and zod schemas outside components are seen. */
const SRC_EXT = /\.(tsx|jsx|ts)$/;
const SKIP_EXT = /\.d\.ts$/;

export class Scanner {
  nodes: GraphNode[] = [];
  edges: Edge[] = [];
  diagnostics: Diagnostic[] = [];

  /** file -> local name -> resolved absolute file path */
  private importMaps = new Map<string, Map<string, string>>();
  /** file -> target file -> exported names imported TYPE-ONLY (C13). */
  private typeOnlyImports = new Map<string, Map<string, Set<string>>>();
  /**
   * Angular classes by `relFile#ClassName`: method bodies, and the declared
   * type of every injected member (`this.<member>` → `FooService`). What a
   * template handler needs to reach the service that issues a request (G5).
   */
  private ngClasses = new Map<string, { file: string; methods: Map<string, ts.Node>; members: Map<string, string> }>();
  /**
   * file -> local name -> package specifier, for imports that do NOT resolve
   * to a source file. Until T1.2 these were dropped on the floor, which is why
   * `hookNames()` could say a component calls `useNavigate` but not that it
   * comes from react-router — and therefore not which provider a render needs.
   */
  /** module ids whose source touches persistent storage — a risk signal. */
  private modulePersists = new Set<string>();
  private packageImports = new Map<string, Map<string, string>>();
  /** Files that perform network I/O through a browser global — transport wrappers (U18). */
  private networkFiles = new Set<string>();
  /** Angular request sites whose URL could not be folded, per file (U18) — declared on the module. */
  private ngUrlGaps = new Map<string, { fn: string | null; method: string; expr: string }[]>();
  /** HTTP client packages whose calls are requests whatever the import is named (U18). */
  private static readonly TRANSPORT_PACKAGES = new Set(["axios", "ky", "ofetch", "redaxios", "superagent", "node-fetch", "cross-fetch"]);
  /** file -> local name -> imported binding names, for IMPORTS edge meta. */
  private importBindings = new Map<string, Map<string, string[]>>();
  /** file -> function name -> body node (for handler effect analysis) */
  private fnBodies = new Map<string, Map<string, ts.Node>>();
  /** componentId -> state setter -> opened child tag */
  private overlayOpeners = new Map<string, Map<string, string>>();
  /** componentId -> child tag -> resolved file */
  private childResolution = new Map<string, Map<string, string>>();
  private apis: RawApi[] = [];
  private elementsByComponent = new Map<string, ElementNode[]>();
  private componentByKey = new Map<string, ComponentNode>();
  /** componentId -> transient UI copy a test must wait on / assert. */
  uiTexts = new Map<string, { loading: string[]; empty: string[]; error: string[] }>();
  /** file -> field name -> zod rule source (legacy same-file fallback) */
  private zodRules = new Map<string, Map<string, string>>();
  /** file -> schema variable name -> field -> zod rule source */
  private zodSchemas = new Map<string, Map<string, Map<string, string>>>();
  /**
   * file -> schema name -> what could NOT be read as a rule, plus how the
   * schema was derived. Parallel to `zodSchemas` rather than folded into it so
   * every existing consumer of the resolved half is untouched.
   */
  private zodSchemaGaps = new Map<string, Map<string, ZodSchemaTable>>();
  /** componentId -> field -> zod rule, resolved through zodResolver(schema) */
  private componentZod = new Map<string, Map<string, string>>();
  private elCounter = 0;

  /**
   * `HttpClient` property names per Angular class, keyed by
   * `<file>#<ClassName>` — e.g. `src/…/orchestration.service.ts#OrchestrationService`
   * -> `Set { "_http" }`.
   *
   * Resolved from the constructor's parameter TYPES, never from the property
   * name. Two spellings dominate this codebase (`_http`, `http`) and a regex on
   * either would break the moment a service injects it as `private api: HttpClient`.
   */
  private httpProps = new Map<string, Set<string>>();

  /**
   * Class property -> the literal URL prefix it contributes, per Angular class.
   * `baseUrl = environment.reportBaseUrl + "AdminReports/api/Reports/"` records
   * `{ base: "reportBaseUrl", prefix: "AdminReports/api/Reports/" }`. Without
   * this fold, 28 call sites in one file emit a path of `GetReports` and lose
   * everything in front of it.
   */
  private urlBases = new Map<string, Map<string, { base: string | null; prefix: string }>>();

  /**
   * Inherited request wrappers, per Angular class.
   *
   * A shared base class often owns the only `HttpClient` and exposes it as
   * `protected post(url, data, headers) { return this.http.post(GlobalConstants
   * .WebApiUrl + url, data, headers); }`, and every service calls `this.post(
   * this.apiUrl + "GetX", …)`. Only the base class's `this.http.post` looks
   * like a request, and its URL is a bare parameter, so without this the
   * whole request surface of such an app is one unfoldable call.
   *
   * A wrapper is recorded only when its body issues exactly ONE request and
   * that request's URL is one of the method's own parameters (optionally
   * behind a constant prefix). Anything looser would be guessing.
   */
  private httpWrappers = new Map<
    string,
    Map<
      string,
      {
        method: string;
        urlParam: number;
        /** The wrapper parameter it forwards as the request body, or -1. */
        bodyParam: number;
        base: string | null;
        prefix: string;
        internal: boolean;
      }
    >
  >();
  /** `<file>#<Class>` -> the class name in its `extends` clause. */
  private classParents = new Map<string, string>();
  /** `<file>#<Class>` -> every method name it declares (shadowing check). */
  private classMethods = new Map<string, Set<string>>();
  /** Class name -> every `<file>#<Class>` key declaring it. */
  private classKeysByName = new Map<string, string[]>();
  /** `<file>#<Class>` -> its OWN constructor's parameters, when it declares one. */
  private classCtors = new Map<string, ParamSpec[]>();

  /**
   * The stack-specific UI extractor. Chosen once, here, from the same
   * `stack` the unit lane already dispatches on — so there is one answer to
   * `which stack is this` per scan, not one per call site.
   */
  private producer: UiProducer;

  constructor(private opts: ScanOptions) {
    this.producer =
      this.stack === "angular"
        ? new AngularUiProducer(this.services())
        : new ReactUiProducer(this.services());
  }

  /**
   * The narrow view of this scanner a producer is allowed to use.
   *
   * An adapter rather than `public` fields: widening fifteen members to
   * public would let any future producer reach for whatever happens to be
   * there, and the seam would erode one convenient access at a time. The
   * collections are handed over by reference, so a producer's pushes land
   * on the scanner's own arrays exactly as they did when it was one class.
   */
  private services(): ScanServices {
    return {
      nodes: this.nodes,
      edges: this.edges,
      diagnostics: this.diagnostics,
      uiTexts: this.uiTexts,
      elementsByComponent: this.elementsByComponent,
      componentByKey: this.componentByKey,
      opts: this.opts as unknown as ScanServices["opts"],
      rel: (f) => this.rel(f),
      clean: (x) => this.clean(x),
      lineOf: (sf, n) => this.lineOf(sf, n),
      parse: (f) => this.parse(f),
      resolveImport: (from, spec) => this.resolveImport(from, spec),
      validationFor: (attrs, name, file, ctx) => this.validationFor(attrs, name, file, ctx),
      handlerEffects: (h, file, sf, node) => this.handlerEffects(h, file, sf, node),
      handlerBodies: (h, file, sf) => this.handlerBodies(h, file, sf),
      noteChildComponent: (tag, file, ctx, opening, sf) =>
        this.noteChildComponent(tag, file, ctx, opening, sf),
      linkOverlays: () => this.linkOverlays(),
    };
  }

  /** The configured stack. `react` unless a caller says otherwise. */
  private get stack(): Stack {
    return this.opts.stack ?? "react";
  }

  // -- entry ---------------------------------------------------------------

  run() {
    const files = this.collectFiles();
    this.nodes.push({
      id: `app:${this.opts.appName}`,
      type: "app",
      label: this.opts.appName,
      app: this.opts.appName,
      root: this.opts.root,
      baseUrl: this.opts.baseUrl,
      basename: this.opts.basename,
      // Was hardcoded `react+vite+react-router` on every stack, so the
      // Angular graph described itself as a React app. A field that is wrong
      // for one stack is not a small thing here: it is the first line of the
      // artefact every downstream reader opens.
      framework:
        this.stack === "angular" ? "angular+karma+angular-router" : "react+vite+react-router",
      aliases: { ...this.opts.aliases },
    });

    for (const f of files) this.indexFile(f);
    for (const f of files) this.scanFile(f);
    for (const f of files) this.producer.scanRoutes(f);
    // After scanFile: module kind depends on which declarations became
    // components and which files own an ApiNode.
    this.emitModules(files);

    this.linkApis();
    if (this.stack === "angular") this.linkNgMountFetches();
    else this.linkReactMountFetches();
    this.producer.finalize();

    return {
      nodes: this.nodes,
      edges: this.edges,
      diagnostics: this.diagnostics,
      elementsByComponent: this.elementsByComponent,
      componentByKey: this.componentByKey,
    };
  }

  // -- file discovery ------------------------------------------------------

  private collectFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (this.opts.exclude.some((r) => r.test(full.replace(/\\/g, "/"))))
          continue;
        if (e.isDirectory()) walk(full);
        else if (SRC_EXT.test(e.name) && !SKIP_EXT.test(e.name)) out.push(full);
      }
    };
    for (const d of this.opts.srcDirs) walk(path.join(this.opts.root, d));
    return out.sort();
  }

  private parse(file: string): ts.SourceFile | null {
    try {
      const text = fs.readFileSync(file, "utf8");
      return ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        /* setParentNodes */ true,
        ts.ScriptKind.TSX,
      );
    } catch (e) {
      this.diagnostics.push({
        level: "warn",
        code: "PARSE_FAIL",
        message: String(e),
        file: this.rel(file),
      });
      return null;
    }
  }

  private rel(file: string) {
    return path.relative(this.opts.root, file).replace(/\\/g, "/");
  }

  private lineOf(sf: ts.SourceFile, node: ts.Node) {
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  }

  // -- pass 1: imports + function bodies -----------------------------------

  private indexFile(file: string) {
    const sf = this.parse(file);
    if (!sf) return;
    const imports = new Map<string, string>();
    const packages = new Map<string, string>();
    const bindings = new Map<string, string[]>();
    const typeOnlyBindings = new Map<string, Set<string>>();
    const fns = new Map<string, ts.Node>();

    /** `@scope/pkg/deep` -> `@scope/pkg`; `pkg/deep` -> `pkg`. */
    const packageNameOf = (spec: string): string => {
      const parts = spec.split("/");
      return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    };

    sf.forEachChild((node) => {
      if (!ts.isImportDeclaration(node) || !node.importClause) return;
      const spec = (node.moduleSpecifier as ts.StringLiteral).text;
      const resolved = this.resolveImport(file, spec);
      const c = node.importClause;

      // Every binding this statement introduces, with the name as written in
      // the exporting module (`propertyName` when aliased) for edge meta.
      const local: string[] = [];
      const exported: string[] = [];
      if (c.name) {
        local.push(c.name.text);
        exported.push("default");
      }
      if (c.namedBindings && ts.isNamedImports(c.namedBindings))
        for (const el of c.namedBindings.elements) {
          local.push(el.name.text);
          exported.push((el.propertyName ?? el.name).text);
        }
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) {
        local.push(c.namedBindings.name.text);
        exported.push("*");
      }

      if (resolved) {
        for (const n of local) imports.set(n, resolved);
        const prior = bindings.get(resolved) ?? [];
        bindings.set(resolved, [...new Set([...prior, ...exported])].sort());
        // C13 — which of those bindings are TYPE-ONLY (`import type {…}` or
        // `import { type X }`). A type import has no runtime presence, so it is
        // never a boundary a test must mock.
        const typeOnly = typeOnlyBindings.get(resolved) ?? new Set<string>();
        if (c.isTypeOnly) exported.forEach((e) => typeOnly.add(e));
        else if (c.namedBindings && ts.isNamedImports(c.namedBindings))
          for (const el of c.namedBindings.elements)
            if (el.isTypeOnly) typeOnly.add((el.propertyName ?? el.name).text);
        typeOnlyBindings.set(resolved, typeOnly);
        return;
      }
      // Unresolved. A relative specifier that resolves to nothing is a real
      // gap and is reported; anything else is a package, and the package name
      // is exactly the fact hook origins needed.
      if (spec.startsWith(".") || spec.startsWith("/")) {
        this.diagnostics.push({
          level: "info",
          code: "UNIT_IMPORT_UNRESOLVED",
          message: `\`${spec}\` in ${this.rel(file)} resolved to no file under the scanned source dirs.`,
          file: this.rel(file),
        });
        return;
      }
      const pkg = packageNameOf(spec);
      for (const n of local) packages.set(n, pkg);
    });

    // Raw initializer text per schema name, resolved in a second pass below.
    // Collected rather than resolved inline because a schema may be derived
    // from one declared LATER in the file, and this walk is in source order.
    const rawSchemas = new Map<string, string>();
    /** Every `const` initializer's text, so a field written as an identifier
     *  (`email: emailField`) can be recovered rather than declared a gap. */
    const constTexts = new Map<string, string>();
    const collectFns = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name)
        fns.set(node.name.text, node);
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        fns.set(node.name.text, node.initializer);
        constTexts.set(node.name.text, node.initializer.getText(sf));
        // `const loginSchema = z.object({...})` — index by NAME so a form in a
        // different module can resolve it through zodResolver(loginSchema).
        const initText = node.initializer.getText(sf);
        const inline = /^z\s*[.\s]/.test(initText) && /z\s*\.\s*object\s*\(/.test(initText);
        // `const accountSchema = accountSchemaBase.extend({...})` — a derived
        // schema. Previously these matched nothing and were indexed as nothing,
        // which is why an export could reach a packet with no rule map at all.
        //
        // The leading-`z` exclusion is load-bearing: `z` is itself a valid
        // identifier, so without it `const emailField = z.string().email(...)`
        // reads as "a schema derived from `z`". It would then be indexed as an
        // empty schema AND shadow the const, so the very fields this recovers
        // would stay unresolved.
        const derived =
          !/^z\s*[.\s]/.test(initText) &&
          /^[A-Za-z_$][\w$]*\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.test(initText);
        if (inline || derived) rawSchemas.set(node.name.text, initText);
      }
      ts.forEachChild(node, collectFns);
    };
    collectFns(sf);

    const resolved = resolveZodSchemas(rawSchemas, constTexts);
    const schemas = new Map<string, Map<string, string>>();
    const gaps = new Map<string, ZodSchemaTable>();
    for (const [name, table] of resolved) {
      schemas.set(name, table.fields);
      // Keep the whole table when there is anything to declare — the emitter
      // needs both the unreadable fields and how the schema was derived.
      if (table.unresolved.size || table.derivedFrom) gaps.set(name, table);
    }

    this.importMaps.set(file, imports);
    this.packageImports.set(file, packages);
    if (globalIOIn(sf).some((g) => g.kind === "network")) this.networkFiles.add(file);
    this.importBindings.set(file, bindings);
    this.typeOnlyImports.set(file, typeOnlyBindings);
    this.fnBodies.set(file, fns);
    this.zodSchemas.set(file, schemas);
    this.zodSchemaGaps.set(file, gaps);
    this.zodRules.set(file, this.extractZod(sf.text));

    // Angular's request surface is a DI-injected member, so it has to be
    // resolved per class BEFORE any call site is visited. `indexFile` runs for
    // every file before `scanFile` runs for any, so this is the correct pass.
    if (this.stack === "angular")
      sf.forEachChild((n) => {
        if (ts.isClassDeclaration(n)) this.indexAngularClass(n, sf, file);
      });
  }

  /**
   * Record, for one Angular class: which members hold an `HttpClient`, and
   * which members hold a URL base.
   *
   * Both are resolved from DECLARATIONS, never from names. Two property
   * spellings dominate the target codebase (`_http`, `http`) and a regex on
   * either breaks the moment a service injects `private api: HttpClient` — the
   * same reason `expandNamedType` resolves a type rather than pattern-matching
   * an identifier.
   */
  private indexAngularClass(cls: ts.ClassDeclaration, sf: ts.SourceFile, file: string) {
    if (!cls.name) return;
    const key = `${this.rel(file)}#${cls.name.text}`;
    const ctor = cls.members.find(ts.isConstructorDeclaration);

    // G5 / F3 — the class's method bodies and the DECLARED type of each
    // injected member, so a template's `(click)="save()"` can be followed to
    // `save()` and on through `this.svc.create(...)` to the service method that
    // owns the request. Resolved from declarations, never from member names.
    {
      const methods = new Map<string, ts.Node>();
      const members = new Map<string, string>();
      const typeName = (t: ts.TypeNode | undefined): string | null =>
        t && ts.isTypeReferenceNode(t) ? t.typeName.getText(sf) : null;
      for (const m of cls.members) {
        if (ts.isMethodDeclaration(m) && m.body && ts.isIdentifier(m.name)) methods.set(m.name.text, m.body);
        else if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name)) {
          const init = m.initializer;
          if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) methods.set(m.name.text, init);
          // `private svc = inject(FooService)` — the modern DI spelling.
          const injected =
            init && ts.isCallExpression(init) && init.expression.getText(sf) === "inject" && init.arguments[0]
              ? init.arguments[0].getText(sf)
              : null;
          const t = injected ?? typeName(m.type);
          if (t) members.set(m.name.text, t);
        }
      }
      for (const p of ctor?.parameters ?? []) {
        if (!ts.isIdentifier(p.name)) continue;
        // Only a parameter with an access modifier becomes `this.<name>`.
        if (!modifiersOf(p).some((m) => m.kind !== ts.SyntaxKind.Decorator)) continue;
        const t = typeName(p.type);
        if (t) members.set(p.name.text, t);
      }
      this.ngClasses.set(key, { file, methods, members });
    }

    if (ctor) {
      for (const p of ctor.parameters) {
        if (!p.type || !ts.isIdentifier(p.name)) continue;
        if (!/^HttpClient\b/.test(p.type.getText(sf).trim())) continue;
        // A parameter with NO access modifier creates no class property, so
        // `this.<name>` would not exist. Six sites in the target app declare a
        // bare `http: HttpClient`; treating those as properties would invent a
        // member and then attribute calls to it.
        const mods = modifiersOf(p);
        const isProperty = mods.some(
          (m) =>
            m.kind === ts.SyntaxKind.PrivateKeyword ||
            m.kind === ts.SyntaxKind.PublicKeyword ||
            m.kind === ts.SyntaxKind.ProtectedKeyword ||
            m.kind === ts.SyntaxKind.ReadonlyKeyword,
        );
        if (!isProperty) continue;
        const set = this.httpProps.get(key) ?? new Set<string>();
        set.add(p.name.text);
        this.httpProps.set(key, set);
      }
    }

    this.classKeysByName.set(cls.name.text, [
      ...(this.classKeysByName.get(cls.name.text) ?? []),
      key,
    ]);
    const parent = cls.heritageClauses
      ?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
      ?.types[0]?.expression;
    if (parent && ts.isIdentifier(parent)) this.classParents.set(key, parent.text);
    const methods = new Set<string>();
    for (const m of cls.members)
      if (ts.isMethodDeclaration(m) && m.name && ts.isIdentifier(m.name)) methods.add(m.name.text);
    this.classMethods.set(key, methods);
    if (ctor) this.classCtors.set(key, this.paramsOf(ctor, sf) ?? []);
    this.indexHttpWrappers(cls, sf, key);

    const noteBase = (name: string, init: ts.Expression) => {
      const folded = this.foldUrlBase(init, sf);
      if (!folded) return;
      const map = this.urlBases.get(key) ?? new Map<string, { base: string | null; prefix: string }>();
      map.set(name, folded);
      this.urlBases.set(key, map);
    };

    // `baseUrl: string = environment.baseUrl;`
    for (const m of cls.members)
      if (ts.isPropertyDeclaration(m) && m.initializer && ts.isIdentifier(m.name))
        noteBase(m.name.text, m.initializer);

    // `constructor() { this.baseUrl = environment.baseUrl; }`
    for (const st of ctor?.body?.statements ?? []) {
      if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression)) continue;
      const be = st.expression;
      if (be.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      if (
        !ts.isPropertyAccessExpression(be.left) ||
        be.left.expression.kind !== ts.SyntaxKind.ThisKeyword
      )
        continue;
      noteBase(be.left.name.text, be.right);
    }
  }

  /** The `environment.<key>` a base expression hangs off, through `.replace(...)`. */
  private envKeyOf(e: ts.Expression): string | null {
    if (
      ts.isPropertyAccessExpression(e) &&
      ts.isIdentifier(e.expression) &&
      e.expression.text === "environment"
    )
      return e.name.text;
    // `environment.baseUrl.replace(/\/+$/, "")` — the strip does not change
    // which environment key the URL hangs off.
    if (
      ts.isCallExpression(e) &&
      ts.isPropertyAccessExpression(e.expression) &&
      e.expression.name.text === "replace"
    )
      return this.envKeyOf(e.expression.expression);
    return null;
  }

  private literalOf(e: ts.Expression): string | null {
    return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text : null;
  }

  /**
   * Fold a URL-base initialiser into `{ environment key, literal prefix }`.
   *
   * The prefix half is what makes `reports-http.service.ts` work: its base is
   * `environment.reportBaseUrl + "AdminReports/api/Reports/"`, and without the
   * fold its 28 call sites each emit a path of `GetReports` with everything in
   * front of it silently gone.
   */
  private foldUrlBase(
    expr: ts.Expression,
    sf: ts.SourceFile,
  ): { base: string | null; prefix: string } | null {
    void sf;
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const base = this.envKeyOf(expr.left);
      const lit = this.literalOf(expr.right);
      return base && lit !== null ? { base, prefix: lit } : null;
    }
    const base = this.envKeyOf(expr);
    if (base) return { base, prefix: "" };
    // `private apiUrl = "/rotate/api/rotate/"` — a literal path segment with no
    // base of its own. The base, if any, comes from whatever wrapper the URL
    // is handed to.
    const lit = this.literalOf(expr);
    return lit !== null ? { base: null, prefix: lit } : null;
  }

  /**
   * A constant URL base that is not `environment.*`: a static member such as
   * `GlobalConstants.WebApiUrl`. Named, never resolved to a host — the same
   * rule `envKeyOf` follows.
   */
  private constBaseOf(e: ts.Expression): string | null {
    const env = this.envKeyOf(e);
    if (env) return env;
    if (
      ts.isPropertyAccessExpression(e) &&
      ts.isIdentifier(e.expression) &&
      /^[A-Z]/.test(e.expression.text)
    )
      return `${e.expression.text}.${e.name.text}`;
    return null;
  }

  /** Record the request wrappers one class declares. See `httpWrappers`. */
  private indexHttpWrappers(cls: ts.ClassDeclaration, sf: ts.SourceFile, key: string) {
    const props = this.httpProps.get(key);
    if (!props?.size) return;
    const out = new Map<
      string,
      {
        method: string;
        urlParam: number;
        bodyParam: number;
        base: string | null;
        prefix: string;
        internal: boolean;
      }
    >();
    for (const m of cls.members) {
      if (!ts.isMethodDeclaration(m) || !m.body || !m.name || !ts.isIdentifier(m.name)) continue;
      const params = m.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : null));
      const calls: ts.CallExpression[] = [];
      const visit = (n: ts.Node): void => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          /^(get|post|put|patch|delete|head|options)$/i.test(n.expression.name.text) &&
          ts.isPropertyAccessExpression(n.expression.expression) &&
          n.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
          props.has(n.expression.expression.name.text)
        )
          calls.push(n);
        n.forEachChild(visit);
      };
      visit(m.body);
      if (calls.length !== 1 || !calls[0].arguments.length) continue;
      const call = calls[0];
      const url = call.arguments[0];
      let paramName: string | null = null;
      let base: string | null = null;
      let prefix = "";
      if (ts.isIdentifier(url)) paramName = url.text;
      else if (
        ts.isBinaryExpression(url) &&
        url.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        ts.isIdentifier(url.right)
      ) {
        paramName = url.right.text;
        const lit = this.literalOf(url.left);
        if (lit !== null) prefix = lit;
        else {
          base = this.constBaseOf(url.left);
          if (!base) continue;
        }
      }
      const urlParam = paramName ? params.indexOf(paramName) : -1;
      if (urlParam < 0) continue;
      const verb = (call.expression as ts.PropertyAccessExpression).name.text.toUpperCase();
      // `post(url, data, headers)` forwards `data` as the body: record which
      // of the wrapper's parameters that is, so a caller's argument can be named.
      const bodyArg = /^(POST|PUT|PATCH)$/.test(verb) ? call.arguments[1] : undefined;
      const bodyParam = bodyArg && ts.isIdentifier(bodyArg) ? params.indexOf(bodyArg.text) : -1;
      out.set(m.name.text, {
        method: verb,
        urlParam,
        bodyParam,
        base,
        prefix,
        // Only a protected/private helper is purely plumbing. A PUBLIC method
        // taking a whole URL is part of the service's own surface, and its
        // caller-supplied URL stays a declared gap in that service's packet.
        internal: modifiersOf(m).some(
          (x) =>
            x.kind === ts.SyntaxKind.ProtectedKeyword || x.kind === ts.SyntaxKind.PrivateKeyword,
        ),
      });
    }
    void sf;
    if (out.size) this.httpWrappers.set(key, out);
  }

  /**
   * The parent class's key, or null. Resolved by class NAME across the scanned
   * files, and only when exactly one class carries that name — an ambiguous
   * parent is not resolved rather than resolved to the wrong one.
   */
  private parentKeyOf(key: string): string | null {
    const name = this.classParents.get(key);
    if (!name) return null;
    const keys = this.classKeysByName.get(name) ?? [];
    return keys.length === 1 ? keys[0] : null;
  }

  /**
   * The wrapper `this.<name>(…)` reaches from class `key`, walking `extends`.
   * A method the class declares itself shadows anything inherited.
   */
  private lookupWrapper(key: string, name: string) {
    const seen = new Set<string>();
    for (let k: string | null = key; k && !seen.has(k); k = this.parentKeyOf(k)) {
      seen.add(k);
      const w = this.httpWrappers.get(k)?.get(name);
      if (w) return w;
      if (this.classMethods.get(k)?.has(name)) return null;
    }
    return null;
  }

  /** URL bases visible from class `key`: inherited first, own declarations win. */
  private basesOf(key: string | null) {
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let k: string | null = key; k && !seen.has(k); k = this.parentKeyOf(k)) {
      seen.add(k);
      chain.unshift(k);
    }
    const out = new Map<string, { base: string | null; prefix: string }>();
    for (const k of chain) for (const [n, b] of this.urlBases.get(k) ?? []) out.set(n, b);
    return out.size ? out : undefined;
  }

  /** `<rel file>#<ClassName>` for the class a node sits in, or null. */
  private classKeyOf(node: ts.Node, file: string): string | null {
    for (let p: ts.Node | undefined = node; p; p = p.parent)
      if (ts.isClassDeclaration(p) && p.name) return `${this.rel(file)}#${p.name.text}`;
    return null;
  }

  /**
   * Field -> rule chain for every `z.object({...})` in `text`.
   *
   * Thin delegate. The walker itself is the module-level `extractZodFields`,
   * exported so tests can drive it without constructing a Scanner or touching
   * the filesystem — the same reason `normalizeVitestReport` is exported from
   * `vitest-run.ts`. This method keeps the historical `Map` shape for callers
   * that only want the resolved half.
   */
  private extractZod(text: string) {
    return extractZodFields(text).fields;
  }

  /**
   * Resolve which zod schema validates this component's form: find
   * `zodResolver(<ident>)` in the component body — or, failing that, in the
   * body of any custom hook it calls (the useLoginForm pattern) — and follow
   * the ident through imports to the schema's field map.
   */
  private linkZodSchemas(
    compId: string,
    node: ts.Node,
    sf: ts.SourceFile,
    file: string,
    hooks: string[],
  ) {
    const fields = new Map<string, string>();
    const collect = (text: string, ctxFile: string) => {
      for (const m of text.matchAll(/zodResolver\(\s*([A-Za-z_$][\w$]*)/g)) {
        const ident = m[1];
        const local = this.zodSchemas.get(ctxFile)?.get(ident);
        const imp = this.importMaps.get(ctxFile)?.get(ident);
        const resolved = local ?? (imp ? this.zodSchemas.get(imp)?.get(ident) : undefined);
        if (resolved)
          for (const [k, v] of resolved) if (!fields.has(k)) fields.set(k, v);
      }
    };
    collect(node.getText(sf), file);
    if (!fields.size)
      for (const h of hooks) {
        if (!/^use[A-Z]/.test(h)) continue;
        let defFile = file;
        let body = this.fnBodies.get(file)?.get(h);
        if (!body) {
          const imp = this.importMaps.get(file)?.get(h);
          if (imp) {
            defFile = imp;
            body = this.fnBodies.get(imp)?.get(h);
          }
        }
        if (body) collect(body.getText(), defFile);
      }
    if (fields.size) this.componentZod.set(compId, fields);
  }

  private resolveImport(from: string, spec: string): string | null {
    let base: string | null = null;
    for (const [alias, target] of Object.entries(this.opts.aliases)) {
      if (spec === alias || spec.startsWith(alias + "/")) {
        base = path.join(
          this.opts.root,
          target,
          spec.slice(alias.length).replace(/^\//, ""),
        );
        break;
      }
    }
    if (!base && spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
    if (!base) return null; // node_modules — not our source
    for (const ext of [".tsx", ".ts", "/index.tsx", "/index.ts"]) {
      const cand = base + ext;
      if (fs.existsSync(cand)) return cand;
    }
    return fs.existsSync(base) ? base : null;
  }

  // -- pass 2: components + elements ---------------------------------------

  private scanFile(file: string) {
    const sf = this.parse(file);
    if (!sf) return;
    const rel = this.rel(file);
    let found = 0;

    // Read once per file: the separate `export default X` / `export { X }`
    // statements can sit after the declarations they export (decision 46).
    const fileExports = this.fileExports(sf);
    const moduleSpecifier = this.moduleSpecifierFor(rel);

    for (const stmt of sf.statements) {
      const comps = this.producer.componentsIn(stmt, sf, fileExports);
      found += comps.length;
      for (const decl of comps) {
        const { name, node, isDefault, exportKind } = decl;
        const compId = `component:${this.opts.appName}:${rel}#${name}`;
        const hookNamesHere = this.hookNames(node, sf);
        const comp: ComponentNode = {
          id: compId,
          type: "component",
          label: name,
          app: this.opts.appName,
          file: rel,
          line: this.lineOf(sf, node),
          name,
          exportName: name,
          exportKind,
          moduleSpecifier,
          isDefaultExport: isDefault,
          kind: this.componentKind(rel, name, node, sf),
          // A producer that knows its own stack's answer wins. React's
          // destructuring read is the fallback, not the rule.
          props: decl.props ?? this.propNames(node, sf),
          ...((): { propSpecs?: PropSpec[] } => {
            const specs = decl.propSpecs ?? (this.stack === "react" ? this.reactPropSpecs(node, sf) : undefined);
            return specs?.length ? { propSpecs: specs } : {};
          })(),
          ...(decl.outputs?.length ? { outputs: decl.outputs } : {}),
          injects: decl.injects,
          overlay: this.overlayProps(node, sf),
          portal: false,
          hooks: hookNamesHere,
          hookOrigins: this.hookOriginsFor(hookNamesHere, file),
        };
        this.nodes.push(comp);
        this.componentByKey.set(`${rel}#${name}`, comp);
        this.elementsByComponent.set(compId, []);
        this.overlayOpeners.set(compId, new Map());
        this.childResolution.set(compId, new Map());
        this.linkZodSchemas(compId, node, sf, file, comp.hooks);

        const ctx: Ctx = {
          componentId: compId,
          gates: [],
          scopeChain: [],
          portal: false,
          behindOverlay: false,
          repeated: false,
          inEffect: false,
          ownerFn: null,
          labelBox: { value: null },
        };
        // Templates first: a stack that renders from a separate file gets
        // its elements here, because the TypeScript walk below will never
        // reach them.
        this.producer.onComponent?.(compId, decl, sf, file, ctx);
        this.visit(node, sf, file, ctx);
      }
    }

    // Plain modules (api clients, services) hold endpoints that no component
    // declares directly — sweep them so those requests still land in the graph.
    if (!found)
      this.visit(sf, sf, file, {
        componentId: `module:${this.opts.appName}:${rel}`,
        gates: [],
        scopeChain: [],
        portal: false,
        behindOverlay: false,
        repeated: false,
        inEffect: false,
        ownerFn: null,
        labelBox: { value: null },
      });
  }

  /** Top-level declarations that look like React components. */
  /**
   * A file's alias-form module specifier — the inverse of alias resolution.
   * `client/features/x/Foo.tsx` + `{ "@": "client" }` -> `@/features/x/Foo`.
   *
   * Longest target first, so a nested alias is not shadowed by a broader one
   * pointing at an ancestor directory. The extension is dropped (a specifier
   * never carries one) and a trailing `/index` is collapsed, because
   * `@/features/x/index` and `@/features/x` resolve to the same module and the
   * shorter form is what a human would write.
   */
  private moduleSpecifierFor(rel: string): string | null {
    const posix = rel.replace(/\\/g, "/");
    const entries = Object.entries(this.opts.aliases).sort(
      (a, b) => b[1].length - a[1].length,
    );
    for (const [alias, target] of entries) {
      const t = target.replace(/\\/g, "/").replace(/\/$/, "");
      if (!t || (posix !== t && !posix.startsWith(t + "/"))) continue;
      const rest = posix.slice(t.length).replace(/^\//, "");
      const noExt = rest.replace(/\.(tsx|ts|jsx|js)$/, "").replace(/\/index$/, "");
      return noExt ? `${alias}/${noExt}` : alias;
    }
    return null;
  }

  /**
   * The file's *separate-statement* exports: `export default Foo` and
   * `export { Foo, Bar as Baz }`. Both may appear after the declaration they
   * export, so they cannot be read off the declaration's own modifiers — which
   * is how non-exported components came to read as exported (decision 46).
   * Re-exports from another module (`export { x } from "./y"`) are excluded:
   * they say nothing about a component declared here.
   */
  private fileExports(sf: ts.SourceFile): { defaultName: string | null; named: Set<string> } {
    let defaultName: string | null = null;
    const named = new Set<string>();
    for (const stmt of sf.statements) {
      if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
        if (ts.isIdentifier(stmt.expression)) defaultName = stmt.expression.text;
        continue;
      }
      if (
        ts.isExportDeclaration(stmt) &&
        !stmt.moduleSpecifier &&
        stmt.exportClause &&
        ts.isNamedExports(stmt.exportClause)
      )
        for (const el of stmt.exportClause.elements) {
          // `export { Foo as default }` is a default export of Foo.
          if (el.name.text === "default") defaultName = (el.propertyName ?? el.name).text;
          else named.add((el.propertyName ?? el.name).text);
        }
    }
    return { defaultName, named };
  }


  /**
   * SHAPE before PATH (C9 / N22). The path checks used to run first, so a
   * dialog vendored under `components/ui/` was a `primitive` and a form under
   * `/pages/` was a `page` — and the kinds filter then excluded exactly the
   * components worth testing.
   *
   * On Angular the class text holds no markup, so the TEMPLATE is read (inline
   * `template` or `templateUrl`), and the conventional `Component` suffix is
   * dropped before name checks — `ConfirmDialogComponent` is a dialog. Before
   * this every Angular component classified as `fragment`.
   */
  private componentKind(rel: string, name: string, node: ts.Node, sf: ts.SourceFile) {
    const ng = this.stack === "angular";
    const text = ng ? (this.ngTemplateText(node, sf) ?? "") : node.getText(sf);
    const bare = ng ? name.replace(/Component$/, "") : name;
    // Not `Sidebar`: a navigation sidebar is not an overlay (saas WizardSidebar).
    // An Angular overlay sidebar is caught by its `<p-sidebar>` tag below.
    if (/(Dialog|Sheet|Drawer|Modal|Popover|Popup)$/.test(bare)) return "overlay";
    if (/<(Sheet|Dialog|AlertDialog|Drawer)\b/.test(text)) return "overlay";
    if (ng && /<(p-dialog|p-sidebar|p-confirmDialog|mat-dialog-content|mat-dialog-actions|ngb-modal)\b|\bmat-dialog-(content|actions)\b|\bmodal-(body|header)\b/i.test(text))
      return "overlay";
    if (/<form\b/.test(text) || (ng && /\[formGroup\]/.test(text))) return "form";
    if (/\/pages\//.test(rel) || /(Page|Management|Screen)$/.test(bare)) return "page";
    if (/components\/ui\//.test(rel)) return "primitive";
    return "fragment";
  }

  /** An Angular component's template source — inline or `templateUrl` — or null. */
  private ngTemplateText(node: ts.Node, sf: ts.SourceFile): string | null {
    const dec = decoratorsOf(node).find((d) => /^Component\b/.test(d.expression.getText(sf).replace(/^@/, "")));
    const call = dec && ts.isCallExpression(dec.expression) ? dec.expression : null;
    const meta = call?.arguments[0];
    if (!meta || !ts.isObjectLiteralExpression(meta)) return null;
    const str = (key: string): string | null => {
      for (const p of meta.properties)
        if (ts.isPropertyAssignment(p) && p.name.getText(sf) === key)
          return ts.isStringLiteral(p.initializer) || ts.isNoSubstitutionTemplateLiteral(p.initializer)
            ? p.initializer.text
            : null;
      return null;
    };
    const inline = str("template");
    if (inline !== null) return inline;
    const url = str("templateUrl");
    if (!url) return null;
    try {
      return fs.readFileSync(path.resolve(path.dirname(sf.fileName), url), "utf8");
    } catch {
      return null;
    }
  }

  private propNames(node: ts.Node, sf: ts.SourceFile): string[] {
    const fn = node as ts.FunctionLikeDeclaration;
    const p = fn.parameters?.[0];
    if (!p) return [];
    if (ts.isObjectBindingPattern(p.name))
      return p.name.elements.map((e) => e.name.getText(sf));
    return [p.name.getText(sf)];
  }

  private overlayProps(node: ts.Node, sf: ts.SourceFile) {
    const props = this.propNames(node, sf);
    const open = props.find((p) => /^(open|isOpen|visible|show)$/.test(p));
    const change = props.find((p) => /^(onOpenChange|onClose|setOpen)$/.test(p));
    return open && change ? { openProp: open, changeProp: change } : null;
  }

  /**
   * One `ModuleNode` per scanned source file, plus the `IMPORTS` edges between
   * them (T1.2). A file is a module whether or not it holds a component, so
   * component files get one too — that is what lets an `IMPORTS` edge always
   * have somewhere to point.
   *
   * Runs after `scanFile`, because module kind depends on which declarations
   * turned out to be components and which files own an `ApiNode`.
   */
  private emitModules(files: string[]) {
    const apiFilesByRel = new Set(this.apis.map((a) => a.file));

    for (const file of files) {
      const sf = this.parse(file);
      if (!sf) continue;
      const rel = this.rel(file);
      const id = this.moduleIdFor(file);
      const exports = this.moduleExports(sf, rel);
      const packages = [...new Set([...(this.packageImports.get(file)?.values() ?? [])])].sort();
      const kind = this.moduleKind(exports, apiFilesByRel.has(rel), sf);
      const policyRules = this.policyRulesIn(sf, exports);
      const globalIO = globalIOIn(sf);
      const hazards = hazardsIn(sf);
      // Persistence is a risk signal: state that survives a reload can be
      // corrupted between sessions, and a silent recovery path is invisible.
      if (/\b(localStorage|sessionStorage|indexedDB)\b/.test(sf.text)) this.modulePersists.add(id);
      const reducerArms = reducerArmsIn(sf);
      const formRules = this.stack === "angular" ? ngFormRulesIn(sf) : [];
      const isComponentFile = exports.some((e) => e.kind === "component");
      const oracles = this.moduleOracles(kind, exports, policyRules, {
        reducerArms,
        hasMachine: /\bcreateMachine\s*\(/.test(sf.text),
        ownsApi: apiFilesByRel.has(rel),
        formRules: isComponentFile ? [] : formRules,
        mutatesRequest: /\.clone\(\s*\{[^}]*\b(setHeaders|setParams|headers|params)\b/.test(sf.text),
      });
      const oracle: ModuleOracle = oracles.length ? "derivable" : "none";
      const oracleReason = oracles.length
        ? `${oracles[0].kind} — ${oracles[0].reason}`
        : `no-derivable-oracle — nothing in source states what a \`${kind}\` module should return`;

      // Carry the zod field→rule maps the scanner already extracted, keyed by
      // the EXPORTED schema names. Without this a schema packet has no oracle
      // to state and the designer can only HALT.
      const rulesByName = this.zodSchemas.get(file);
      let schemaRules: Record<string, Record<string, string>> | undefined;
      if (rulesByName?.size) {
        const picked: Record<string, Record<string, string>> = {};
        for (const e of exports) {
          const fields = rulesByName.get(e.name);
          if (!fields?.size) continue;
          picked[e.name] = Object.fromEntries([...fields.entries()].sort());
        }
        if (Object.keys(picked).length) schemaRules = picked;
      }

      // …and what those maps could NOT state. Carried for the SAME exports, so
      // a packet can print "9 of 11 fields resolved; 2 unreadable: …" instead
      // of a table that reads as complete and is not.
      const gapsByName = this.zodSchemaGaps.get(file);
      let schemaGaps: ModuleNode["schemaGaps"];
      if (gapsByName?.size) {
        const picked: NonNullable<ModuleNode["schemaGaps"]> = {};
        for (const e of exports) {
          const table = gapsByName.get(e.name);
          if (!table) continue;
          const entry: NonNullable<ModuleNode["schemaGaps"]>[string] = {};
          if (table.unresolved.size)
            entry.fields = Object.fromEntries([...table.unresolved.entries()].sort());
          if (table.derivedFrom) entry.derivedFrom = table.derivedFrom;
          if (Object.keys(entry).length) picked[e.name] = entry;
        }
        if (Object.keys(picked).length) schemaGaps = picked;
      }

      this.nodes.push({
        id,
        type: "module",
        label: rel.split("/").pop() ?? rel,
        app: this.opts.appName,
        file: rel,
        line: 1,
        exports,
        kind,
        moduleSpecifier: this.moduleSpecifierFor(rel),
        packages,
        oracle,
        oracleReason,
        oracles,
        ...(policyRules.length ? { policyRules } : {}),
        // Placeholder — scored below, once the IMPORTS edges exist.
        risk: { score: 0, tier: "low", signals: [] },
        ...(schemaRules ? { schemaRules } : {}),
        ...(schemaGaps ? { schemaGaps } : {}),
        ...(globalIO.length ? { globalIO } : {}),
        ...(Object.keys(hazards).length ? { hazards } : {}),
        ...(reducerArms.length ? { reducerArms } : {}),
        ...((): { injects?: string[] } => {
          if (this.stack !== "angular") return {};
          const out = new Set<string>();
          for (const st of sf.statements) {
            if (!ts.isClassDeclaration(st) || !modifiersOf(st).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
            if (decoratorsOf(st).some((d) => /^(Component|Directive|NgModule)\b/.test(d.expression.getText(sf)))) continue;
            const ctor = st.members.find(ts.isConstructorDeclaration);
            for (const p of ctor?.parameters ?? [])
              if (p.type && ts.isTypeReferenceNode(p.type)) out.add(p.type.typeName.getText(sf));
          }
          return out.size ? { injects: [...out].sort() } : {};
        })(),
        ...(this.ngUrlGaps.get(rel)?.length ? { apiGaps: this.ngUrlGaps.get(rel) } : {}),
        ...(formRules.length ? { formRules } : {}),
      });
    }

    // IMPORTS edges. Attributed to the importing COMPONENT when a binding is
    // used inside that component's body, so a file holding two components
    // attributes each import to the one that actually uses it; otherwise to
    // the file's own module node.
    const seen = new Set<string>();
    for (const file of files) {
      const targets = this.importBindings.get(file);
      if (!targets?.size) continue;
      const fromModule = this.moduleIdFor(file);

      for (const [targetFile, names] of targets) {
        const to = this.moduleIdFor(targetFile);
        if (to === fromModule) continue; // a file importing itself is noise
        const typeOnlySet = this.typeOnlyImports.get(file)?.get(targetFile);
        const typeOnlyAll = (ns: string[]) => !!typeOnlySet?.size && ns.every((n) => typeOnlySet.has(n));
        const owners = this.componentOwnersOf(file, names);
        for (const from of owners.length ? owners : [fromModule]) {
          const key = `${from}->${to}`;
          if (seen.has(key)) continue;
          seen.add(key);
          this.edges.push({
            id: `e${this.edges.length}`,
            type: "IMPORTS",
            from,
            to,
            // `typeOnly`: every binding on this edge is a type — no runtime
            // dependency, so never a mock boundary (C13). Absent otherwise, so
            // an edge with any value import is unchanged.
            meta: typeOnlyAll(names) ? { names, typeOnly: true } : { names },
          });
        }
      }
    }

    this.scoreModuleRisk();
  }

  /**
   * Score how much it matters that each module is tested.
   *
   * Runs last, because every signal is an edge that must already exist. Every
   * signal is graph-derived — no source is re-read, so the score is
   * reproducible from `ui-graph.json` alone and a human can argue with it by
   * reading `signals`.
   *
   * This is the half that was missing. Risk was previously implied by `kind`,
   * so a `util` module was untestable AND unimportant by the same decision.
   */
  private scoreModuleRisk() {
    const modules = this.nodes.filter((n): n is ModuleNode => n.type === "module");
    const byId = new Map(modules.map((m) => [m.id, m]));
    const componentIds = new Set(
      this.nodes.filter((n) => n.type === "component").map((n) => n.id),
    );
    const apiFiles = new Set(this.apis.map((a) => a.file));

    const importersOf = new Map<string, string[]>();
    for (const e of this.edges) {
      if (e.type !== "IMPORTS") continue;
      const list = importersOf.get(e.to) ?? [];
      list.push(e.from);
      importersOf.set(e.to, list);
    }

    for (const m of modules) {
      const importers = importersOf.get(m.id) ?? [];
      const componentImporters = importers.filter((i) => componentIds.has(i)).length;
      const valueExports = m.exports.filter((e) => e.kind !== "type");
      const fnExports = valueExports.filter(
        (e) => e.kind === "function" || e.kind === "hook" || e.kind === "store",
      );
      const signals: string[] = [];

      // --- exclusions, applied before any scoring -------------------------
      // Fan-out is not risk. Without these, a shared design-system primitive
      // imported by twenty components outranks the module that decides which
      // tenant's billing data gets overwritten — which is what happened.
      if (!valueExports.length) {
        m.risk = { score: 0, tier: "low", signals: ["type-only — no runtime surface"] };
        continue;
      }
      if (valueExports.every((e) => e.kind === "component")) {
        m.risk = {
          score: 0,
          tier: "low",
          signals: ["exports only components — belongs to the component suite, not unit"],
        };
        continue;
      }
      if (m.kind === "barrel") {
        m.risk = { score: 0, tier: "low", signals: ["barrel — re-exports only"] };
        continue;
      }

      let score = 0;
      if (apiFiles.has(m.file)) {
        score += 30;
        signals.push("owns network calls");
      }
      if (m.policyRules?.length) {
        score += 25;
        signals.push(`${m.policyRules.length} policy rule(s) enforced by refusing`);
      }
      if (this.modulePersists.has(m.id)) {
        score += 20;
        signals.push("reads/writes persistent storage — state survives a reload");
      }
      if (fnExports.length) {
        // Behaviour, not reach. A module with seven functions carries seven
        // decisions; a one-line pass-through carries none however widely used.
        const pts = Math.min(15, fnExports.length * 3);
        score += pts;
        signals.push(`${fnExports.length} function export(s)`);
      }
      if (importers.length) {
        const pts = Math.min(12, importers.length * 2);
        score += pts;
        signals.push(`imported by ${importers.length}`);
      }
      if (componentImporters) {
        score += 8;
        signals.push(`rendered through ${componentImporters} component(s)`);
      }
      if (!importers.length) signals.push("no importers — dead code or an entry point");

      const tier: ModuleRisk["tier"] = score >= 50 ? "high" : score >= 25 ? "medium" : "low";
      m.risk = { score, tier, signals };
      byId.set(m.id, m);
    }
  }

  /**
   * Which components in `file` actually reference one of `names` in their own
   * body. Empty when the file holds no component that uses them — the import
   * then belongs to the module, not to a component.
   */
  private componentOwnersOf(file: string, names: string[]): string[] {
    const rel = this.rel(file);
    const out: string[] = [];
    for (const [key, comp] of this.componentByKey) {
      if (!key.startsWith(`${rel}#`)) continue;
      const body = this.fnBodies.get(file)?.get(comp.name);
      if (!body) continue;
      const text = body.getText(body.getSourceFile());
      if (names.some((n) => n !== "default" && n !== "*" && new RegExp(`\\b${n}\\b`).test(text)))
        out.push(comp.id);
    }
    return out;
  }

  /** Exported bindings of a module, with a coarse kind and arity. */
  private moduleExports(sf: ts.SourceFile, rel: string): ModuleExport[] {
    const out: ModuleExport[] = [];

    /**
     * Names in this file bound directly to `z.…`. A schema derived from
     * another (`base.extend({…})`, `.refine(…)`, `.omit(…)`) is still a
     * schema, and its text does not start with `z.` — without this, a
     * validation module reads as a bag of consts and decision 54's top
     * derivable kind is missed on exactly the files it was written for.
     */
    const directZod = new Set<string>();
    for (const stmt of sf.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const d of stmt.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer && /^z\s*[.\s]/.test(d.initializer.getText(sf)))
          directZod.add(d.name.text);
    }

    /**
     * `exportName` is what the module exposes; `classifyName` is the local
     * declaration it came from. They differ for `export default function Foo`
     * and `export { Foo as Bar }` — classifying on the exported name would
     * look up `default` in the component index and miss every default-exported
     * component.
     */
    const push = (exportName: string, node: ts.Node | null, classifyName = exportName) => {
      const members = node ? this.objectMembers(node, sf) ?? this.classMembers(node, sf, rel) : undefined;
      const params = node ? this.paramsOf(node, sf) : undefined;
      const ctorInfo = node && ts.isClassDeclaration(node) ? this.constructorOf(node, sf, rel) : undefined;
      out.push({
        name: exportName,
        kind: this.exportKindOfDecl(classifyName, node, sf, rel, directZod),
        arity: node ? this.arityOf(node) : null,
        ...(params?.length ? { params } : {}),
        ...(members?.length ? { members } : {}),
        ...(ctorInfo ? { constructorParams: ctorInfo.params } : {}),
        ...(ctorInfo?.from ? { constructorFrom: ctorInfo.from } : {}),
      });
    };

    for (const stmt of sf.statements) {
      const mods = modifiersOf(stmt);
      const isExported = !!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const isDefault = !!mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

      // Branch on the statement's own type first. A compound
      // `isExported && ts.isX(stmt)` defeats TypeScript's narrowing in the
      // else-branch, which collapses later guards to `never`.
      if (ts.isFunctionDeclaration(stmt)) {
        if (isExported && stmt.name)
          push(isDefault ? "default" : stmt.name.text, stmt, stmt.name.text);
      } else if (ts.isVariableStatement(stmt)) {
        if (isExported)
          for (const d of stmt.declarationList.declarations)
            if (ts.isIdentifier(d.name)) push(d.name.text, d.initializer ?? null);
      } else if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
        if (isExported) out.push({ name: stmt.name.text, kind: "type", arity: null });
      } else if (ts.isClassDeclaration(stmt)) {
        if (isExported && stmt.name)
          push(isDefault ? "default" : stmt.name.text, stmt, stmt.name.text);
      } else if (ts.isExportAssignment(stmt)) {
        // `export default <expr>` — classify by the referenced declaration
        // when it is a bare identifier (`export default App`).
        if (!stmt.isExportEquals)
          push(
            "default",
            stmt.expression,
            ts.isIdentifier(stmt.expression) ? stmt.expression.text : "default",
          );
      } else if (ts.isExportDeclaration(stmt)) {
        // `export { a, b as c }` — a re-export from another module still names
        // this module's surface, so it counts as an export here.
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause))
          for (const el of stmt.exportClause.elements) {
            const local = (el.propertyName ?? el.name).text;
            const decl = this.fnBodies.get(sf.fileName)?.get(local) ?? null;
            push(el.name.text, decl, local);
          }
      }
    }
    // Deterministic and deduped: a name may be both declared-exported and listed.
    const byName = new Map(out.map((e) => [e.name, e]));
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private exportKindOfDecl(
    name: string,
    node: ts.Node | null,
    sf: ts.SourceFile,
    rel: string,
    directZod: Set<string> = new Set(),
  ): ModuleExportKind {
    if (this.componentByKey.has(`${rel}#${name}`)) return "component";
    if (/^use[A-Z]/.test(name)) return "hook";
    if (!node) return "unknown";
    const text = node.getText(sf);
    // Same test the zod indexer already uses, so one definition of "a schema".
    if (/^z\s*[.\s]/.test(text)) return "schema";
    // …plus schemas DERIVED from one: `accountSchemaBase.extend({…})`,
    // `.refine()`, `.omit()`, `.merge()`. These are the common shape in a real
    // validation module and they never start with `z.`.
    if (directZod.size) {
      const head = /^([A-Za-z_$][\w$]*)\s*\./.exec(text.trim());
      if (
        head &&
        directZod.has(head[1]) &&
        /\.(extend|refine|superRefine|omit|pick|merge|partial|required|transform|array|optional)\s*\(/.test(text)
      )
        return "schema";
    }
    if (/\b(create|configureStore|createSlice|createStore)\s*\(/.test(text)) return "store";
    if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))
      return "function";
    if (ts.isClassDeclaration(node)) return "function";
    return "const";
  }

  /**
   * Members of an exported object literal, with each member's arity.
   *
   * `export const authService = { async login(c) {…}, logout: () => {…} }`
   * yields `[{name:"login",arity:1},{name:"logout",arity:0}]`.
   *
   * This is what makes an `api-client` packet callable. Handles the three
   * shapes that occur in practice: a method declaration, a property assigned a
   * function, and a shorthand referencing a function declared in the same file.
   */
  private objectMembers(
    node: ts.Node,
    sf: ts.SourceFile,
  ): { name: string; arity: number | null; params?: ParamSpec[] }[] | undefined {
    // `satisfies` / `as const` wrappers sit between the name and the literal.
    let n: ts.Node = node;
    while (ts.isAsExpression(n) || isSatisfies(n) || ts.isParenthesizedExpression(n))
      n = n.expression;
    if (!ts.isObjectLiteralExpression(n)) return undefined;

    const out: { name: string; arity: number | null; params?: ParamSpec[] }[] = [];
    for (const p of n.properties) {
      if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) {
        const params = this.paramsOf(p, sf);
        out.push({ name: p.name.text, arity: p.parameters.length, ...(params ? { params } : {}) });
      } else if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
        const v = p.initializer;
        const fnLike = ts.isArrowFunction(v) || ts.isFunctionExpression(v);
        const params = fnLike ? this.paramsOf(v, sf) : undefined;
        out.push({
          name: p.name.text,
          arity: fnLike ? v.parameters.length : null,
          ...(params ? { params } : {}),
        });
      } else if (ts.isShorthandPropertyAssignment(p)) {
        // `{ login }` — resolve the arity from the local declaration.
        const decl = this.fnBodies.get(sf.fileName)?.get(p.name.text);
        const params = decl ? this.paramsOf(decl, sf) : undefined;
        out.push({
          name: p.name.text,
          arity: decl ? this.arityOf(decl) : null,
          ...(params ? { params } : {}),
        });
      }
    }
    return out.length ? out.sort((a, b) => a.name.localeCompare(b.name)) : undefined;
  }

  /**
   * Public methods of an exported class, with each one's declared parameters.
   *
   * An Angular service is a class, so without this its packet said `kind:
   * function, arity: null` — no method names, no parameters — and a designer
   * could not write `service.getAssetsForVendor(lobId, vendor)` without
   * guessing both. Purely syntactic: what the class declares, nothing inferred.
   *
   * Private and protected members are not the surface a test calls, so they
   * are left out. Inherited public methods are not followed: they belong to
   * the parent class's own packet.
   */
  private classMembers(
    node: ts.Node,
    sf: ts.SourceFile,
    rel?: string,
  ): NonNullable<ModuleExport["members"]> | undefined {
    if (!ts.isClassDeclaration(node)) return undefined;
    const out: NonNullable<ModuleExport["members"]> = [];
    const key = rel && node.name ? `${rel}#${node.name.text}` : null;
    const hidden = (m: ts.Node) =>
      modifiersOf(m).some(
        (x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword,
      );
    const isStatic = (m: ts.Node) => modifiersOf(m).some((x) => x.kind === ts.SyntaxKind.StaticKeyword);
    for (const m of node.members) {
      if (!m.name || !ts.isIdentifier(m.name) || hidden(m)) continue;
      // `foo(x) {…}`, or `foo = (x) => {…}` — both are called the same way.
      const fn = ts.isMethodDeclaration(m)
        ? m
        : ts.isPropertyDeclaration(m) &&
            m.initializer &&
            (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer))
          ? m.initializer
          : null;
      if (!fn) continue;
      const params = this.paramsOf(fn, sf);
      const returns = this.returnKindOf(fn, sf, key);
      out.push({
        name: m.name.text,
        arity: fn.parameters.length,
        ...(params ? { params } : {}),
        ...(isStatic(m) ? { static: true } : {}),
        ...(returns ? { returns } : {}),
      });
    }
    return out.length ? out.sort((a, b) => a.name.localeCompare(b.name)) : undefined;
  }

  /**
   * What a function returns, stated only where it is certain: the declared
   * annotation; `Promise` for `async`; `void` when no `return` carries a value;
   * `Observable` when every returned value is a request (a direct `HttpClient`
   * call or a recorded wrapper, through any `.pipe(…)`) or an rxjs creator.
   * Anything else is left unstated — never guessed from a name.
   */
  private returnKindOf(
    fn: ts.FunctionLikeDeclaration,
    sf: ts.SourceFile,
    classKey: string | null,
  ): string | undefined {
    if (fn.type) return collapse(fn.type.getText(sf)).slice(0, 120);
    if (modifiersOf(fn).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return "Promise";
    const body = fn.body;
    if (!body) return undefined;
    const returned: ts.Expression[] = [];
    if (!ts.isBlock(body)) returned.push(body as ts.Expression);
    else {
      let bare = false;
      const walk = (n: ts.Node): void => {
        if (n !== body && ts.isFunctionLike(n)) return;
        if (ts.isReturnStatement(n)) {
          if (n.expression) returned.push(n.expression);
          else bare = true;
        }
        n.forEachChild(walk);
      };
      walk(body);
      if (!returned.length) return "void";
      if (bare) return undefined;
    }
    const isObservable = (e0: ts.Expression): boolean => {
      let e = e0;
      // `x.pipe(...)` is as observable as `x`.
      while (
        ts.isCallExpression(e) &&
        ts.isPropertyAccessExpression(e.expression) &&
        e.expression.name.text === "pipe"
      )
        e = e.expression.expression;
      if (ts.isNewExpression(e)) return ts.isIdentifier(e.expression) && e.expression.text === "Observable";
      if (!ts.isCallExpression(e)) return false;
      const c = e.expression;
      if (ts.isIdentifier(c)) return /^(of|from|throwError|forkJoin|combineLatest|defer|EMPTY|timer|interval)$/.test(c.text);
      if (!ts.isPropertyAccessExpression(c)) return false;
      if (c.name.text === "asObservable") return true;
      if (!classKey) return false;
      // `this.post(...)` through a recorded wrapper.
      if (c.expression.kind === ts.SyntaxKind.ThisKeyword) return !!this.lookupWrapper(classKey, c.name.text);
      // `this.http.get(...)`.
      return (
        ts.isPropertyAccessExpression(c.expression) &&
        c.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        !!this.httpProps.get(classKey)?.has(c.expression.name.text) &&
        /^(get|post|put|patch|delete|head|options|request)$/.test(c.name.text)
      );
    };
    return returned.every(isObservable) ? "Observable" : undefined;
  }

  /**
   * The constructor an exported class is actually built with — its own, or the
   * nearest parent's when it declares none. Most services in an inherited-
   * wrapper app declare no constructor and are built with the base class's
   * `(http: HttpClient)`; reporting those as "takes no parameters" would be a
   * confident, wrong statement about exactly what TestBed must provide.
   */
  private constructorOf(
    cls: ts.ClassDeclaration,
    sf: ts.SourceFile,
    rel: string,
  ): { params: ParamSpec[] | null; from?: string } {
    const own = cls.members.find(ts.isConstructorDeclaration);
    if (own) return { params: this.paramsOf(own, sf) ?? [] };
    const hasParent = cls.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
    if (!hasParent) return { params: [] };
    const seen = new Set<string>();
    let key: string | null = cls.name ? `${rel}#${cls.name.text}` : null;
    let from: string | undefined = this.classParents.get(key ?? "");
    for (key = key ? this.parentKeyOf(key) : null; key && !seen.has(key); key = this.parentKeyOf(key)) {
      seen.add(key);
      from = key.split("#").pop();
      const c = this.classCtors.get(key);
      if (c) return { params: c, from };
      if (!this.classParents.has(key)) return { params: [], from };
    }
    // An `extends` we could not follow: the parameters are unknown, not empty.
    return { params: null, ...(from ? { from } : {}) };
  }

  private arityOf(node: ts.Node): number | null {
    const fn = node as ts.FunctionLikeDeclaration;
    return Array.isArray(fn.parameters) ? fn.parameters.length : null;
  }

  /**
   * The declared parameters of a function-like node.
   *
   * Arity says how MANY arguments; this says what they are. Without it a packet
   * can state `arity 2` and still leave the call shape a guess — which is
   * exactly how an entire suite of api-client assertions came to be written
   * against a one-argument object call that does not exist.
   */
  /**
   * Members of a named object type declared in this file — `interface X {...}`
   * or `type X = {...}`. Returns undefined when the name resolves to nothing
   * local, which is reported as "not expanded" rather than guessed at.
   */
  /**
   * Expand a named type into its property members.
   *
   * Three things this does that the first version did not, each of which
   * produced a packet that under-stated a call shape (BLOCKERS N13/N15):
   *
   *  - **Follows `extends`.** `interface ApiRequestOptions extends RequestInit`
   *    reported only its OWN members, so §5.5 said `{ auth?, retryOnUnauthorized? }`
   *    while §5.4 stated a `method` per call. A designer following the packet
   *    would have asserted a field the packet said did not exist.
   *  - **Follows intersections.** `type X = A & { b: c }` is the alias form of
   *    the same thing and was skipped entirely (only `isTypeLiteralNode` matched).
   *  - **Follows imports.** A type declared in another file was simply absent.
   *    That is N13, and the run proved it: `OnboardingDraft` is expanded in the
   *    schemas packet (same file) and withheld from the onboardingService packet
   *    (one hop away), so the designer could express only `{} as OnboardingDraft`
   *    and the module threw on a nested dereference before issuing its request.
   *
   * Own members win over inherited ones — that is what `extends` means — and
   * `seen` stops a cyclic or self-referential type from recursing forever.
   */
  /**
   * `importMaps` for a file, tolerant of path-separator form.
   *
   * Built lazily and cached, because the alternative — normalising every key on
   * every lookup — runs once per named type per parameter per module.
   */
  private importsNormalised: Map<string, Map<string, string>> | null = null;
  private importsFor(fileName: string): Map<string, string> | undefined {
    const norm = (s: string): string => s.replace(/\\/g, "/").toLowerCase();
    // Rebuilt whenever `importMaps` has grown. A cache built on the FIRST call
    // froze whatever had been indexed by then — and a lookup made while files
    // are still being indexed (a constructor's parameter types) then left every
    // later file with "no imports", so its imported types silently never
    // expanded.
    if (!this.importsNormalised || this.importsNormalised.size !== this.importMaps.size) {
      this.importsNormalised = new Map();
      for (const [k, v] of this.importMaps) this.importsNormalised.set(norm(k), v);
    }
    return this.importMaps.get(fileName) ?? this.importsNormalised.get(norm(fileName));
  }

  /**
   * React props WITH types (C7). Reads the props parameter's annotation —
   * inline literal, a named type (followed across imports by
   * `expandNamedType`), or the `P` of `const X: FC<P>` — and joins it to the
   * destructuring pattern, where a default value makes a prop optional.
   *
   * Anything else (generics, `Omit<…>`, spread-only props) yields `type: null`
   * for that prop: a declared gap, never a guessed type.
   */
  private reactPropSpecs(node: ts.Node, sf: ts.SourceFile): PropSpec[] | undefined {
    const fn = node as ts.FunctionLikeDeclaration;
    const p: ts.ParameterDeclaration | undefined = Array.isArray(fn.parameters) ? fn.parameters[0] : undefined;
    if (!p) return undefined;
    let typeNode = p.type;
    const holder = node.parent;
    if (
      !typeNode &&
      holder &&
      ts.isVariableDeclaration(holder) &&
      holder.type &&
      ts.isTypeReferenceNode(holder.type) &&
      /(^|\.)(FC|FunctionComponent|VFC)$/.test(holder.type.typeName.getText(sf))
    )
      typeNode = holder.type.typeArguments?.[0];

    let members: TypeMember[] | undefined;
    if (typeNode && ts.isTypeLiteralNode(typeNode))
      members = typeNode.members
        .filter((m): m is ts.PropertySignature => ts.isPropertySignature(m))
        .map((m) => ({
          name: m.name.getText(sf),
          type: m.type ? collapse(m.type.getText(sf)).slice(0, 120) : null,
          optional: Boolean(m.questionToken),
        }));
    else if (typeNode && ts.isTypeReferenceNode(typeNode))
      members = this.expandNamedType(typeNode.typeName.getText(sf), sf);

    const byName = new Map((members ?? []).map((m) => [m.name, m] as const));
    if (ts.isObjectBindingPattern(p.name))
      return p.name.elements
        .filter((e) => !e.dotDotDotToken)
        .map((e): PropSpec => {
          const n = (e.propertyName ?? e.name).getText(sf);
          const m = byName.get(n);
          return {
            name: n,
            type: m?.type ?? null,
            optional: Boolean(m?.optional) || Boolean(e.initializer),
            ...(m?.members ? { members: m.members } : {}),
            source: m ? "annotation" : "destructuring",
          };
        });
    return members?.map((m) => ({ ...m, source: "annotation" as const }));
  }

  private expandNamedType(
    name: string,
    sf: ts.SourceFile,
    seen: Set<string> = new Set(),
    depth = 0,
  ): TypeMember[] | undefined {
    const bare = name.replace(/<.*$/, "").trim();
    if (!bare || !/^[A-Za-z_$][\w$]*$/.test(bare)) return undefined;

    const key = `${sf.fileName}#${bare}`;
    if (seen.has(key) || seen.size > 24) return undefined;
    seen.add(key);

    let members: ts.TypeElement[] | undefined;
    let classOwn: { name: string; type: string | null; optional: boolean }[] = [];
    /** Named types this one inherits from — `extends` clauses and intersection arms. */
    const bases: string[] = [];

    const find = (n: ts.Node): void => {
      if (members) return;
      if (ts.isInterfaceDeclaration(n) && n.name.text === bare) {
        members = [...n.members];
        for (const h of n.heritageClauses ?? [])
          if (h.token === ts.SyntaxKind.ExtendsKeyword)
            for (const t of h.types) bases.push(t.expression.getText(sf));
        return;
      }
      // A model CLASS used as a type (`body: VaultConfig`) — its public,
      // non-static fields are its shape. Methods are behaviour, not shape.
      if (ts.isClassDeclaration(n) && n.name?.text === bare) {
        members = [];
        classOwn = n.members
          .filter(
            (m): m is ts.PropertyDeclaration =>
              ts.isPropertyDeclaration(m) &&
              !!m.name &&
              !modifiersOf(m).some(
                (x) =>
                  x.kind === ts.SyntaxKind.PrivateKeyword ||
                  x.kind === ts.SyntaxKind.ProtectedKeyword ||
                  x.kind === ts.SyntaxKind.StaticKeyword,
              ),
          )
          .map((m) => ({
            name: m.name.getText(sf),
            type: m.type ? collapse(m.type.getText(sf)).slice(0, 120) : null,
            optional: Boolean(m.questionToken),
          }));
        for (const h of n.heritageClauses ?? [])
          if (h.token === ts.SyntaxKind.ExtendsKeyword)
            for (const t of h.types) bases.push(t.expression.getText(sf));
        return;
      }
      if (ts.isTypeAliasDeclaration(n) && n.name.text === bare) {
        if (ts.isTypeLiteralNode(n.type)) members = [...n.type.members];
        else if (ts.isIntersectionTypeNode(n.type)) {
          members = [];
          for (const part of n.type.types) {
            if (ts.isTypeLiteralNode(part)) members.push(...part.members);
            else if (ts.isTypeReferenceNode(part)) bases.push(part.typeName.getText(sf));
          }
        }
        return;
      }
      ts.forEachChild(n, find);
    };
    find(sf);

    // Not declared in this file. Follow the import to where it IS declared —
    // this is the whole of N13.
    //
    // `importMaps` is keyed by the path `collectFiles` produced, which on
    // Windows uses backslashes; `ts.createSourceFile` hands back `fileName`
    // with forward slashes. Looking up `sf.fileName` raw therefore missed on
    // EVERY file on Windows, and the fix read as correct while doing nothing.
    // Compare on a normalised key rather than trusting either form.
    if (!members) {
      const target = this.importsFor(sf.fileName)?.get(bare);
      if (!target) return undefined;
      const other = this.parse(target);
      return other ? this.expandNamedType(bare, other, seen, depth) : undefined;
    }

    // U13 — a member whose type is itself a named object type (or an array of
    // one) is expanded too, to depth 3, so `account: AccountFormValues` carries
    // AccountFormValues' fields instead of a bare name. Each branch gets its own
    // copy of `seen`, so a type used by two fields expands under both, while a
    // type that contains itself still stops.
    const nested = (typeText: string | null): TypeMember[] | undefined => {
      if (!typeText || depth >= 2) return undefined;
      const inner = typeText
        .replace(/\s*\|\s*(null|undefined)\b/g, "")
        .replace(/^Array<(.+)>$/, "$1")
        .replace(/\[\]$/, "")
        .trim();
      if (!/^[A-Z][\w$]*$/.test(inner)) return undefined;
      return this.expandNamedType(inner, sf, new Set(seen), depth + 1);
    };

    const own = members
      .filter((m): m is ts.PropertySignature => ts.isPropertySignature(m) && Boolean(m.name))
      .map((m): TypeMember => {
        const type = m.type ? collapse(m.type.getText(sf)).slice(0, 120) : null;
        const sub = nested(type);
        return { name: m.name.getText(sf), type, optional: Boolean(m.questionToken), ...(sub ? { members: sub } : {}) };
      });
    // A model class's public fields, expanded the same way as interface members.
    own.push(
      ...classOwn.map((m): TypeMember => {
        const sub = nested(m.type);
        return { ...m, ...(sub ? { members: sub } : {}) };
      }),
    );

    const byName = new Map(own.map((m) => [m.name, m] as const));
    for (const base of bases) {
      // A base may live in this file or another; expandNamedType handles both.
      const inherited = this.expandNamedType(base, sf, seen, depth);
      for (const m of inherited ?? []) if (!byName.has(m.name)) byName.set(m.name, m);
    }

    const out = [...byName.values()];
    return out.length ? out : undefined;
  }

  private paramsOf(node: ts.Node, sf: ts.SourceFile): ParamSpec[] | undefined {
    const fn = node as ts.FunctionLikeDeclaration;
    if (!Array.isArray(fn.parameters)) return undefined;
    const out: ParamSpec[] = fn.parameters.map((p, i) => {
      const type = p.type ? collapse(p.type.getText(sf)).slice(0, 160) : null;
      const optional = Boolean(p.questionToken || p.initializer);
      // A destructured parameter has no name a caller can use, but its property
      // names ARE the call shape — carry them.
      if (ts.isObjectBindingPattern(p.name)) {
        const properties = p.name.elements
          .map((e) => (ts.isIdentifier(e.name) ? e.name.text : null))
          .filter((x): x is string => Boolean(x));
        return { name: `a${i + 1}`, type, optional, ...(properties.length ? { properties } : {}) };
      }
      const expanded = type ? this.expandNamedType(type, sf) : undefined;
      return {
        name: ts.isIdentifier(p.name) ? p.name.text : `a${i + 1}`,
        type,
        optional,
        ...(expanded ? { members: expanded } : {}),
      };
    });
    return out.length ? out : undefined;
  }

  private moduleKind(
    exports: ModuleExport[],
    ownsApi: boolean,
    sf: ts.SourceFile,
  ): ModuleNode["kind"] {
    const kinds = new Set(exports.map((e) => e.kind));
    const valued = exports.filter((e) => e.kind !== "type");
    const hasComponent = kinds.has("component");

    // A barrel re-exports; it must actually HAVE a re-export. A file of only
    // imports is a side-effect setup file (jest-dom matchers, msw lifecycle),
    // which is the opposite of a barrel and must not be ranked as one.
    const onlyReExports =
      sf.statements.some(ts.isExportDeclaration) &&
      sf.statements.every((s) => ts.isExportDeclaration(s) || ts.isImportDeclaration(s));
    if (onlyReExports) return "barrel";

    if (ownsApi && !hasComponent) return "api-client";
    // A types-only file on Angular is a model: no behaviour, declared as such.
    if (!valued.length) return this.stack === "angular" && exports.length ? "model" : "util";

    // Angular has no hooks and no store convention. Falling through to the
    // React ladder would classify a `@Injectable` state holder as `store`
    // because it exports a class — a kind that cannot exist on this stack, and
    // exactly the "emit a field that cannot apply" mistake the §5.6 arity noise
    // already taught. Decide Angular's kinds explicitly and stop.
    if (this.stack === "angular") {
      // U5 — Angular's own module kinds, from decorators and `implements`
      // clauses (and the functional `CanActivateFn` / `HttpInterceptorFn`
      // spellings). They fell to util/mixed and became non-coverage.
      const ngKind = angularModuleKind(sf);
      if (ngKind) return ngKind;
      if (valued.every((e) => e.kind === "schema")) return "schema";
      if (hasComponent) return "mixed";
      if (valued.every((e) => e.kind === "function" || e.kind === "const")) return "util";
      return "mixed";
    }

    if (valued.every((e) => e.kind === "hook")) return "hooks";
    if (valued.every((e) => e.kind === "schema")) return "schema";
    if (kinds.has("store")) return "store";
    if (hasComponent) return "mixed";
    if (valued.every((e) => e.kind === "function" || e.kind === "const")) return "util";
    return "mixed";
  }

  /**
   * Decision 54's boundary, applied at scan time so the graph itself records
   * which modules a unit test can be derived for.
   */
  /**
   * Every oracle source a module has — not just the one its `kind` implies.
   *
   * The original version returned a single source chosen by `kind`, which had
   * two consequences worth stating because both were found in production data:
   *
   *  - A `kind: api-client` service module got a path-shaped oracle, so a role
   *    check that throws — the riskiest line in the file — was excluded by the
   *    rule itself. The classifier picked the right module and then forbade
   *    asserting the thing that mattered.
   *  - Anything not matching one of four kinds fell to "no oracle", which the
   *    register then reported as if it meant "needs no test".
   */
  private moduleOracles(
    kind: ModuleNode["kind"],
    exports: ModuleExport[],
    policyRules: PolicyRule[],
    found: {
      reducerArms: string[];
      hasMachine: boolean;
      ownsApi: boolean;
      mutatesRequest?: boolean;
      formRules?: { group: string; fields: { name: string; validators: string[] }[] }[];
    } = {
      reducerArms: [],
      hasMachine: false,
      ownsApi: false,
    },
  ): OracleSource[] {
    const out: OracleSource[] = [];
    if (kind === "schema" || exports.some((e) => e.kind === "schema"))
      out.push({
        kind: "zod-schema",
        reason: "the rules enumerate their own valid and invalid cases",
      });
    // U4 — a file that OWNS a request carries the api-client oracle whatever
    // its kind: a `mixed` module with one exported fetch was left with none.
    if (kind === "api-client" || found.ownsApi)
      out.push({
        kind: "api-client",
        reason: "method, path template and query params per call (response shapes are NOT recorded)",
      });
    // U2 — the reducer / state-machine oracles are granted only when the
    // extraction FOUND the arms. Granting them on kind alone put every store
    // and hook module in the denominator and every one of them HALTed at
    // design for want of the oracle the kind promised.
    if ((kind === "store" || exports.some((e) => e.kind === "store")) && found.reducerArms.length)
      out.push({ kind: "reducer", reason: `${found.reducerArms.length} action arm(s) enumerate the transitions` });
    // U6 — reactive-form validators outside a component (an exported form
    // factory or validator module). A component's own forms are the component
    // lane's oracle, read from `formRules` there, not a unit target.
    if (found.formRules?.length)
      out.push({
        kind: "ng-validators",
        reason: `${found.formRules.reduce((n, g) => n + g.fields.length, 0)} validated field(s) — each Validators.* states its error key`,
      });
    if (kind === "interceptor" && found.mutatesRequest)
      out.push({
        kind: "request-mutation",
        reason: "the interceptor states what it adds to every request (`req.clone({ setHeaders / setParams })`)",
      });
    if (kind === "hooks" && (found.hasMachine || found.reducerArms.length))
      out.push({
        kind: "state-machine",
        reason: "the states and transitions are declared in source",
      });
    // Independent of kind, and deliberately last so it is additive.
    //
    // Only a rule a test can actually reach, and whose refusal escapes its own
    // function, makes a module testable. A `throw` counts on the surface or
    // through a public caller (the refusal propagates to it); a private guard
    // nobody public calls, or one its own `catch` swallows, is real context and
    // no oracle at all.
    //
    // The U7 modes (`return` guards, `catchError`) make a module derivable only
    // when the rule sits in something a unit test can CALL — an export or an
    // exported object's member. Otherwise every component file with an
    // `if (!this.form.valid) return;` became a "derivable" unit target
    // (websm: 33 → 121), which is the component lane's surface, not this one.
    const oracleRules = policyRules.filter(
      (r) =>
        !r.caught &&
        (r.exported || ((r.mode ?? "throw") === "throw" && Boolean(r.calledBy?.length))),
    );
    if (oracleRules.length)
      out.push({
        kind: "policy",
        reason: `${oracleRules.length} rule(s) the module enforces by refusing — each condition states its own expectation`,
      });
    return out;
  }

  /**
   * Rules a module enforces by throwing: `if (<cond>) { … throw <expr> }`.
   *
   * A guard that refuses states its own oracle — the condition IS the rule, and
   * the message is the observable. Extracted verbatim so a packet can carry it
   * and the designer never has to open the module.
   *
   * Syntactic and bounded on purpose: only a `throw` lexically inside an `if`,
   * only in this file. A conditional that returns rather than throws is not
   * counted — too broad, and every early return would qualify.
   */
  private policyRulesIn(sf: ts.SourceFile, exports: ModuleExport[] = []): PolicyRule[] {
    const out: PolicyRule[] = [];
    // The surface a designer is allowed to call: every export, plus the members
    // of an exported object. A rule whose enclosing function is outside this is
    // real but unreachable, and the packet has to say which it is.
    const reachable = new Set<string>();
    for (const e of exports) {
      reachable.add(e.name);
      for (const m of e.members ?? []) reachable.add(m.name);
    }
    // Methods of an exported CLASS are callable too — an Angular guard's
    // `canActivate`, a resolver's `resolve`, a service method (U5).
    // Not a @Component / @Directive: its methods are the component lane's
    // surface, reached through a template, not called by a unit test.
    for (const st of sf.statements)
      if (
        ts.isClassDeclaration(st) &&
        st.name &&
        reachable.has(st.name.text) &&
        !decoratorsOf(st).some((d) => /^(Component|Directive)\b/.test(d.expression.getText(sf)))
      )
        for (const m of st.members)
          if (
            ts.isMethodDeclaration(m) &&
            ts.isIdentifier(m.name) &&
            // A private/protected method is not on the surface: a rule in it is
            // reached only through a public caller (`calledBy`), or not at all.
            !modifiersOf(m).some(
              (x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword,
            )
          )
            reachable.add(m.name.text);
    const enclosingFn = (n: ts.Node): string | null => {
      for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
        if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
        if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
        if (
          (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) &&
          p.parent &&
          ts.isVariableDeclaration(p.parent) &&
          ts.isIdentifier(p.parent.name)
        )
          return p.parent.name.text;
        if (
          (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) &&
          p.parent &&
          ts.isPropertyAssignment(p.parent) &&
          ts.isIdentifier(p.parent.name)
        )
          return p.parent.name.text;
      }
      return null;
    };

    /**
     * Who calls whom inside this file, by name — `helper(…)` or
     * `this.helper(…)`. Used to say which PUBLIC member reaches a private rule,
     * following private helpers transitively.
     */
    const callees = new Map<string, Set<string>>();
    const noteCalls = (name: string, body: ts.Node) => {
      const set = callees.get(name) ?? new Set<string>();
      const walk = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
          const c = n.expression;
          if (ts.isIdentifier(c)) set.add(c.text);
          else if (ts.isPropertyAccessExpression(c) && c.expression.kind === ts.SyntaxKind.ThisKeyword)
            set.add(c.name.text);
        }
        n.forEachChild(walk);
      };
      walk(body);
      callees.set(name, set);
    };
    const indexFns = (n: ts.Node): void => {
      if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name) && n.body)
        noteCalls(n.name.text, n.body);
      else if (
        (ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n)) &&
        n.name &&
        ts.isIdentifier(n.name) &&
        n.initializer &&
        (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
      )
        noteCalls(n.name.text, n.initializer.body);
      ts.forEachChild(n, indexFns);
    };
    indexFns(sf);
    const publicCallersOf = (target: string): string[] => {
      const out: string[] = [];
      for (const entry of reachable) {
        const seen = new Set<string>();
        const stack = [...(callees.get(entry) ?? [])];
        while (stack.length) {
          const n = stack.pop()!;
          if (n === target) {
            out.push(entry);
            break;
          }
          if (seen.has(n) || reachable.has(n)) continue; // a public callee is its own entry
          seen.add(n);
          stack.push(...(callees.get(n) ?? []));
        }
      }
      return out.sort();
    };

    /**
     * For each root identifier the condition tests, how it is bound in the
     * enclosing function. A parameter is reported as a parameter; a local
     * `const x = <expr>` reports that expression. Unresolvable identifiers are
     * omitted, never guessed.
     */
    const originsOf = (ifNode: ts.Node, src: ts.SourceFile): { name: string; from: string }[] => {
      const roots = new Set<string>();
      const thisMembers = new Set<string>();
      const collect = (n: ts.Node): void => {
        // `this.session.role` — the root a reader needs is `this.session`.
        if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword) {
          thisMembers.add(n.name.text);
          return;
        }
        if (ts.isIdentifier(n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n))
          roots.add(n.text);
        ts.forEachChild(n, collect);
      };
      collect((ifNode as ts.IfStatement).expression);
      if (!roots.size && !thisMembers.size) return [];

      // Walk out to the enclosing function and look at what it binds.
      let fnNode: ts.Node | undefined = ifNode.parent;
      while (fnNode && !ts.isFunctionLike(fnNode)) fnNode = fnNode.parent;
      if (!fnNode) return [];
      const fnLike = fnNode as ts.FunctionLikeDeclaration;
      const extra = (found: { name: string; from: string }[], seen: Set<string>) => {
        // U9 — beyond parameters and function locals: destructuring in the
        // function, module-scope bindings, imports, and `this.<member>`.
        const destructure = (n: ts.Node): void => {
          if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer)
            for (const el of n.name.elements)
              if (ts.isIdentifier(el.name) && roots.has(el.name.text) && !seen.has(el.name.text)) {
                seen.add(el.name.text);
                const prop = (el.propertyName ?? el.name).getText(src);
                found.push({ name: el.name.text, from: `${prop} of ${collapse(n.initializer.getText(src)).slice(0, 140)}` });
              }
          ts.forEachChild(n, destructure);
        };
        if (fnLike.body) destructure(fnLike.body);
        for (const st of src.statements) {
          if (ts.isVariableStatement(st))
            for (const d of st.declarationList.declarations)
              if (ts.isIdentifier(d.name) && roots.has(d.name.text) && !seen.has(d.name.text)) {
                seen.add(d.name.text);
                found.push({
                  name: d.name.text,
                  from: `module ${d.initializer ? collapse(d.initializer.getText(src)).slice(0, 140) : "binding"}`,
                });
              }
          if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
            const c = st.importClause;
            const names = [
              ...(c.name ? [c.name.text] : []),
              ...(c.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements.map((e) => e.name.text) : []),
            ];
            for (const n of names)
              if (roots.has(n) && !seen.has(n)) {
                seen.add(n);
                found.push({ name: n, from: `imported from ${st.moduleSpecifier.text}` });
              }
          }
        }
        // `this.<member>`: its class field initializer, or its injected type.
        let cls: ts.Node | undefined = fnNode;
        while (cls && !ts.isClassLike(cls)) cls = cls.parent;
        if (cls && ts.isClassLike(cls))
          for (const mName of thisMembers) {
            const label = `this.${mName}`;
            if (seen.has(label)) continue;
            let from: string | null = null;
            for (const m of cls.members) {
              if (ts.isPropertyDeclaration(m) && m.name.getText(src) === mName)
                from = m.initializer
                  ? `field ${collapse(m.initializer.getText(src)).slice(0, 140)}`
                  : m.type
                    ? `field: ${collapse(m.type.getText(src))}`
                    : "field";
              if (ts.isConstructorDeclaration(m))
                for (const p of m.parameters)
                  if (ts.isIdentifier(p.name) && p.name.text === mName && p.type)
                    from = `injected: ${collapse(p.type.getText(src))}`;
            }
            if (from) {
              seen.add(label);
              found.push({ name: label, from });
            }
          }
      };

      const found: { name: string; from: string }[] = [];
      for (const p of fnLike.parameters ?? [])
        if (ts.isIdentifier(p.name) && roots.has(p.name.text))
          found.push({
            name: p.name.text,
            from: `parameter${p.type ? `: ${collapse(p.type.getText(src))}` : ""}`,
          });

      const seen = new Set(found.map((f) => f.name));
      const scan = (n: ts.Node): void => {
        if (
          ts.isVariableDeclaration(n) &&
          ts.isIdentifier(n.name) &&
          roots.has(n.name.text) &&
          !seen.has(n.name.text) &&
          n.initializer
        ) {
          seen.add(n.name.text);
          // Not truncated: a cut-off `a || b || c || d` is a different rule
          // from the whole one, and the reader cannot tell which it has.
          found.push({ name: n.name.text, from: collapse(n.initializer.getText(src)) });
        }
        ts.forEachChild(n, scan);
      };
      if (fnLike.body) scan(fnLike.body);
      extra(found, seen);
      return found;
    };

    /** Enclosing `if` conditions between this node and its function (U8), outermost first. */
    const withinOf = (n: ts.Node): string[] => {
      const out: string[] = [];
      let child: ts.Node = n;
      for (let p: ts.Node | undefined = n.parent; p && !ts.isFunctionLike(p); child = p, p = p.parent)
        if (ts.isIfStatement(p)) {
          const c = collapse(p.expression.getText(sf)).slice(0, 160);
          out.unshift(p.elseStatement === child ? `!(${c})` : c);
        }
      return out;
    };

    /** A leading guard: a direct statement of the function body, preceded only by declarations or other ifs. */
    const isLeadingGuard = (ifNode: ts.IfStatement): boolean => {
      const block = ifNode.parent;
      if (!block || !ts.isBlock(block) || !block.parent || !ts.isFunctionLike(block.parent)) return false;
      for (const st of block.statements) {
        if (st === ifNode) return true;
        if (!ts.isVariableStatement(st) && !ts.isIfStatement(st)) return false;
      }
      return false;
    };

    const push = (
      node: ts.Node,
      rawCondition: string,
      rawEffect: string,
      mode: PolicyRule["mode"],
      thrown?: ts.ThrowStatement,
    ) => {
      const condition = rawCondition.slice(0, 240);
      const effect = rawEffect.slice(0, 300);
      const fn = enclosingFn(node);
      const reads = ts.isIfStatement(node) ? originsOf(node, sf) : [];
      const within = withinOf(node);
      const exported = fn ? reachable.has(fn) : false;
      // A thrown refusal propagates to whoever calls the function, so a
      // private guard reached from a public member is still observable.
      const calledBy = thrown && !exported && fn ? publicCallersOf(fn) : [];
      // A throw inside a `try` whose `catch` is in the same function is
      // absorbed there: no caller ever observes the refusal.
      let caught = false;
      if (thrown)
        for (let p: ts.Node | undefined = thrown.parent; p && !ts.isFunctionLike(p); p = p.parent)
          if (ts.isBlock(p) && p.parent && ts.isTryStatement(p.parent) && p.parent.tryBlock === p && p.parent.catchClause) {
            caught = true;
            break;
          }
      out.push({
        condition,
        effect,
        fn,
        ...(mode && mode !== "throw" ? { mode } : {}),
        ...(within.length ? { within } : {}),
        ...(reads?.length ? { reads } : {}),
        exported,
        ...(calledBy.length ? { calledBy } : {}),
        ...(caught ? { caught: true } : {}),
        ...(condition.length < rawCondition.length || effect.length < rawEffect.length ? { truncated: true } : {}),
      });
    };

    const visit = (node: ts.Node) => {
      if (ts.isIfStatement(node)) {
        let threw: ts.ThrowStatement | null = null;
        const findThrow = (n: ts.Node) => {
          if (threw) return;
          // Do not descend into a nested function — its throw belongs to it.
          // The walk starts at `thenStatement`, so any function-like reached
          // here is necessarily nested inside the branch.
          if (ts.isFunctionLike(n)) return;
          // U8 — nor into a nested `if`: its throw is ITS rule, and the walk
          // reaches it on its own, recording this condition as `within`.
          // Descending here attached the inner throw to the outer condition,
          // which is how two distinct rules printed as one.
          if (ts.isIfStatement(n)) return;
          if (ts.isThrowStatement(n)) {
            threw = n;
            return;
          }
          ts.forEachChild(n, findThrow);
        };
        findThrow(node.thenStatement);
        if (threw) {
          const t = threw as ts.ThrowStatement;
          push(node, collapse(node.expression.getText(sf)), collapse(t.expression?.getText(sf) ?? "throw"), "throw", t);
        } else if (isLeadingGuard(node)) {
          // U7 — an early-return guard is a rule too. Only the leading guards
          // of a function body count, which keeps "any if with a return" (far
          // too broad) out.
          const first = ts.isBlock(node.thenStatement) ? node.thenStatement.statements[0] : node.thenStatement;
          if (first && ts.isReturnStatement(first))
            push(
              node,
              collapse(node.expression.getText(sf)),
              first.expression ? `return ${collapse(first.expression.getText(sf))}` : "return (no value)",
              "return",
            );
        }
      }
      // U7 — `.pipe(catchError(e => …))`: the request-error path, with what it does.
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "catchError" &&
        node.arguments[0] &&
        (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0]))
      ) {
        const body = node.arguments[0].body;
        const calls: string[] = [];
        const grab = (n: ts.Node): void => {
          if (ts.isCallExpression(n)) calls.push(collapse(n.expression.getText(sf)));
          ts.forEachChild(n, grab);
        };
        grab(body);
        const effect = calls.length ? calls.map((c) => `${c}(…)`).join("; ") : collapse(body.getText(sf));
        push(node, "the request errors", effect, "catchError");
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  }

  /** The module node id for a source file — the pseudo-id scan.ts already used. */
  private moduleIdFor(file: string): string {
    return `module:${this.opts.appName}:${this.rel(file)}`;
  }

  /**
   * Where each hook came from, and what that implies for providers (T1.2).
   *
   * Resolution order matters: a local `useToast` and react-router's
   * `useNavigate` are both `use*` calls, and only the origin distinguishes
   * "mock this module" from "wrap the render in MemoryRouter".
   */
  private hookOriginsFor(names: string[], file: string): HookOrigin[] {
    const localImports = this.importMaps.get(file);
    const pkgImports = this.packageImports.get(file);
    const declaredHere = this.fnBodies.get(file);
    const out: HookOrigin[] = [];

    for (const name of names) {
      const pkg = pkgImports?.get(name);
      if (pkg) {
        const wrapper = hookWrapper(pkg, name);
        if (wrapper === undefined)
          this.diagnostics.push({
            level: "info",
            code: "UNIT_HOOK_WRAPPER_UNKNOWN",
            message: `\`${name}\` from \`${pkg}\` is not in HOOK_WRAPPERS — a render's provider requirement cannot be stated. Add a registry row.`,
            file: this.rel(file),
          });
        out.push({ name, origin: "package", module: pkg, wrapper: wrapper ?? null });
        continue;
      }

      const localFile = localImports?.get(name);
      if (localFile) {
        out.push({
          name,
          origin: "local",
          module: this.moduleIdFor(localFile),
          wrapper: this.wrapperOfLocalHook(name, localFile),
        });
        continue;
      }

      if (declaredHere?.has(name)) {
        out.push({
          name,
          origin: "local",
          module: this.moduleIdFor(file),
          wrapper: this.wrapperOfLocalHook(name, file),
        });
        continue;
      }

      this.diagnostics.push({
        level: "info",
        code: "UNIT_HOOK_ORIGIN_UNKNOWN",
        message: `\`${name}\` is called in ${this.rel(file)} but no import or local declaration was found — origin unknown.`,
        file: this.rel(file),
      });
      out.push({ name, origin: "unknown", module: null, wrapper: null });
    }
    return out;
  }

  /**
   * A local hook needs whatever provider the PACKAGE hooks inside its body
   * need — the `useLoginForm -> useNavigate -> MemoryRouter` pattern. One
   * level only: deeper chains would need a call graph, and a wrong answer here
   * is worse than a declared gap.
   *
   * A local hook that is a known mock surface (toast) requires no provider.
   */
  private wrapperOfLocalHook(name: string, file: string): string | null {
    if (LOCAL_MOCK_SURFACE_HOOKS.has(name.toLowerCase())) return null;
    const body = this.fnBodies.get(file)?.get(name);
    if (!body) return null;
    const pkgImports = this.packageImports.get(file);
    if (!pkgImports?.size) return null;
    const sf = body.getSourceFile();
    for (const inner of this.hookNames(body, sf)) {
      const pkg = pkgImports.get(inner);
      if (!pkg) continue;
      const w = hookWrapper(pkg, inner);
      if (w) return w;
    }
    return null;
  }

  private hookNames(node: ts.Node, sf: ts.SourceFile): string[] {
    const out = new Set<string>();
    const w = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression))
        if (/^use[A-Z]/.test(n.expression.text)) out.add(n.expression.text);
      ts.forEachChild(n, w);
    };
    w(node);
    return [...out];
  }

  // -- the recursive walk ---------------------------------------------------

  private visit(node: ts.Node, sf: ts.SourceFile, file: string, ctx: Ctx) {
    // ---- visibility gates: `cond && <JSX/>`
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      this.visit(node.left, sf, file, ctx);
      this.visit(node.right, sf, file, {
        ...ctx,
        gates: [...ctx.gates, this.clean(node.left.getText(sf))],
      });
      return;
    }

    // ---- visibility gates: ternary
    if (ts.isConditionalExpression(node)) {
      const cond = this.clean(node.condition.getText(sf));
      this.visit(node.condition, sf, file, ctx);
      this.visit(node.whenTrue, sf, file, { ...ctx, gates: [...ctx.gates, cond] });
      this.visit(node.whenFalse, sf, file, {
        ...ctx,
        gates: [...ctx.gates, `!(${cond})`],
      });
      return;
    }

    // ---- repetition: `.map(item => <JSX/>)`
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "map" &&
      node.arguments.length
    ) {
      const cb = node.arguments[0];
      let iterVar: string | undefined;
      if (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))
        iterVar = cb.parameters[0]?.name.getText(sf);
      this.visit(node.expression, sf, file, ctx);
      for (const a of node.arguments)
        this.visit(a, sf, file, { ...ctx, repeated: true, iterVar });
      return;
    }

    // ---- useEffect body => on-mount context
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "useEffect"
    ) {
      for (const a of node.arguments)
        this.visit(a, sf, file, { ...ctx, inEffect: true, ownerFn: "useEffect" });
      return;
    }

    // ---- object-literal member scope: `export const authService = { login(c) {…} }`
    //
    // The member name is what a test actually calls, so it is the owner a
    // packet needs. Without this the owner of every request in such a module is
    // either the object's own name or nothing at all, depending on whether that
    // name happens to match the handler-prefix regex below — `onboardingService`
    // did, because it starts with "on"; `authService` did not. That accident is
    // no basis for joining an oracle row to the member that issues it.
    if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      const nm = node.name.text;
      ts.forEachChild(node, (c) => this.visit(c, sf, file, { ...ctx, ownerFn: nm }));
      return;
    }
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      this.visit(node.initializer, sf, file, { ...ctx, ownerFn: node.name.text });
      return;
    }

    // ---- named function scope (handlers)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const nm = node.name.text;
      const init = node.initializer;
      const isFnLike =
        ts.isArrowFunction(init) ||
        ts.isFunctionExpression(init) ||
        // useCallback/useMemo/debounce wrappers around a function literal
        (ts.isCallExpression(init) &&
          init.arguments.some((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)));
      if (isFnLike || /^(handle|on|do|submit|save|delete|fetch|load|create|update)/i.test(nm)) {
        this.visit(init, sf, file, { ...ctx, ownerFn: nm });
        return;
      }
    }

    // ---- declared functions get their own ownerFn scope too
    if (ts.isFunctionDeclaration(node) && node.name) {
      const nm = node.name.text;
      ts.forEachChild(node, (c) => this.visit(c, sf, file, { ...ctx, ownerFn: nm }));
      return;
    }

    // ---- network calls
    if (ts.isCallExpression(node)) this.captureApi(node, sf, file, ctx);

    // ---- JSX
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const childCtx = this.producer.handleJsx?.(node, sf, file, ctx) ?? ctx;
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      for (const attr of opening.attributes.properties)
        this.visit(attr, sf, file, ctx);
      if (ts.isJsxElement(node))
        for (const child of node.children) this.visit(child, sf, file, childCtx);
      return;
    }

    ts.forEachChild(node, (c) => this.visit(c, sf, file, ctx));
  }


  // -- effects --------------------------------------------------------------

  /**
   * Identifiers *called* inside a handler expression — `() => handleX(id)`
   * yields `handleX`. Method calls (`api.get(...)`) are excluded: their bodies
   * are not in fnBodies anyway.
   */
  private calledIdents(src: string): string[] {
    const out = new Set<string>();
    const ref = src.match(/^[A-Za-z_$][\w$]*$/)?.[0];
    if (ref) out.add(ref); // bare `onClick={handleX}`
    for (const m of src.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const id = m[1];
      if (!Scanner.JS_KEYWORDS.has(id)) out.add(id);
    }
    return [...out];
  }

  private static readonly JS_KEYWORDS = new Set([
    "if", "for", "while", "switch", "catch", "return", "function", "typeof",
    "await", "void", "new", "in", "of", "else", "do", "try", "finally",
    "throw", "case", "default", "delete", "instanceof", "yield", "super",
  ]);

  /**
   * Resolve a called function to its body text, following imports across
   * modules, then recurse one level into the functions *it* calls. Returns
   * every (definingFileRel, fnName) pair seen plus the concatenated bodies —
   * the pairs drive api linking, the text drives effect regexes.
   */
  private resolveHandlerGraph(
    file: string,
    names: string[],
    maxDepth = 2,
  ): { owners: Map<string, Set<string>>; text: string } {
    const owners = new Map<string, Set<string>>();
    const parts: string[] = [];
    const seen = new Set<string>();

    const note = (relFile: string, name: string) => {
      const set = owners.get(relFile) ?? new Set<string>();
      set.add(name);
      owners.set(relFile, set);
    };

    const visit = (fromFile: string, name: string, depth: number) => {
      const key = `${fromFile}#${name}`;
      if (seen.has(key)) return;
      seen.add(key);

      let defFile = fromFile;
      let body = this.fnBodies.get(fromFile)?.get(name);
      if (!body) {
        const imp = this.importMaps.get(fromFile)?.get(name);
        if (imp) {
          defFile = imp;
          body = this.fnBodies.get(imp)?.get(name);
        }
      }
      note(this.rel(defFile), name);
      if (!body) return;
      // Cross-file nodes must self-locate — never slice a foreign SourceFile.
      const text = body.getText();
      parts.push(text);
      if (depth < maxDepth) {
        for (const callee of this.calledIdents(text)) visit(defFile, callee, depth + 1);
        // A service reached as an imported OBJECT's member —
        // `authService.forgotPassword(email)`. `calledIdents` skips member
        // calls by design, so every React handler that went through a service
        // object linked no request at all (saas: 0 TRIGGERS over 15 endpoints).
        // The member name is exactly the `ownerFn` the api node carries.
        for (const m of text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
          const target = this.importMaps.get(defFile)?.get(m[1]);
          if (!target) continue;
          note(this.rel(target), m[2]);
          const memberKey = `${target}#${m[1]}.${m[2]}`;
          if (seen.has(memberKey)) continue;
          seen.add(memberKey);
          // Follow into the member when its body is indexed (a named function
          // the object literal references); otherwise the owner note suffices.
          if (this.fnBodies.get(target)?.get(m[2])) visit(target, m[2], depth + 1);
        }
      }
    };

    for (const n of names) visit(file, n, 0);
    return { owners, text: parts.join("\n") };
  }

  /** Handler source plus resolved bodies (cross-module, depth 2). */
  private handlerBodies(
    handlers: Record<string, string>,
    file: string,
    _sf: ts.SourceFile,
  ): string {
    const srcs = Object.values(handlers);
    const { text } = this.resolveHandlerGraph(
      file,
      srcs.flatMap((s) => this.calledIdents(s)),
    );
    return [...srcs, text].join("\n");
  }

  /** Native constraints + any zod rule whose field name matches this control. */
  private validationFor(
    attrs: ElementAttrs,
    name: AccessibleName,
    file: string,
    ctx: Ctx,
  ): string[] {
    const out: string[] = [];
    if (attrs.type === "email") out.push("html: type=email");
    if (attrs.accept) out.push(`html: accept=${attrs.accept}`);
    const camel = (s: string) =>
      s
        .replace(/[^a-zA-Z0-9 ]/g, "")
        .split(/\s+/)
        .map((w, i) => (i ? w[0]?.toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
        .join("");
    const keys = [
      ctx.formFieldName, // <FormField name="email"> — the authoritative binding
      attrs.name,
      attrs.id,
      attrs.placeholder && !attrs.placeholder.startsWith("{") ? camel(attrs.placeholder) : null,
      name.value ? camel(name.value) : null,
    ].filter(Boolean) as string[];
    // Component-linked schema (resolved through zodResolver, cross-module)
    // outranks the same-file fallback.
    const compRules = this.componentZod.get(ctx.componentId);
    const fileRules = this.zodRules.get(file);
    const seen = new Set<string>();
    for (const rules of [compRules, fileRules]) {
      if (!rules) continue;
      for (const k of keys)
        if (rules.has(k) && !seen.has(k)) {
          seen.add(k);
          out.push(`zod ${k}: ${rules.get(k)}`);
        }
    }
    return out;
  }

  private handlerEffects(
    handlers: Record<string, string>,
    file: string,
    sf: ts.SourceFile,
    opening: ts.Node,
  ): ElementNode["effects"] {
    const eff: ElementNode["effects"] = {
      opens: [],
      navigatesTo: [],
      api: [],
      toasts: [],
      storage: [],
      closesOverlay: false,
    };
    const all = this.handlerBodies(handlers, file, sf);

    for (const m of all.matchAll(/navigate\(\s*[`"']([^`"']+)/g))
      eff.navigatesTo.push(m[1]);
    for (const m of all.matchAll(
      /(?:toast|sonner)\.?(success|error|info|warning|message)?\(\s*[`"']([^`"']*)/g,
    ))
      eff.toasts.push({ level: m[1] ?? "default", message: m[2], dynamic: false });
    for (const m of all.matchAll(
      /(sessionStorage|localStorage)\.(?:set|get|remove)Item\(\s*[`"']([^`"']+)/g,
    ))
      eff.storage.push(`${m[1]}:${m[2]}`);
    if (/onOpenChange\(\s*false|setOpen\(\s*false|onClose\(/.test(all))
      eff.closesOverlay = true;
    for (const m of all.matchAll(/\bset([A-Z]\w*)\(\s*true\s*\)/g))
      eff.opens.push(`state:set${m[1]}`); // resolved to a component in linkOverlays

    // inline `fetch`/`apiFetch` inside the handler attribute itself
    for (const api of this.apis)
      if (api.file === this.rel(file) && api.pos >= opening.pos && api.end <= opening.end)
        eff.api.push(api.id);

    return eff;
  }

  /**
   * Resolve one Angular request URL into `{ path, base }`, or a declared gap.
   *
   * Returns the literal path SUFFIX only. The host is deliberately never
   * resolved: `ConfigService` rewrites `environment` at runtime through an
   * `APP_INITIALIZER`, and in production every base is `window.location.origin`.
   * There is no host at build time to be right about, so the oracle states the
   * suffix and names which base property it hangs off — which is exactly what a
   * `HttpTestingController` suffix match needs.
   */
  private foldAngularUrl(
    arg: ts.Expression,
    sf: ts.SourceFile,
    classKey: string | null,
    at?: ts.Node,
  ): FoldedUrl {
    const bases = this.basesOf(classKey);
    const gap = (e: ts.Node): FoldedUrl => ({
      path: "",
      idPath: "",
      base: null,
      gap: collapse(e.getText(sf)).slice(0, 100),
      pathParams: [],
      queryParams: [],
      queryComplete: false,
    });

    // The function the request is issued from: its parameters are the values a
    // caller supplies, and its locals are where a URL is often assembled.
    let fn: ts.FunctionLikeDeclaration | null = null;
    for (let p: ts.Node | undefined = at?.parent; p; p = p.parent)
      if (ts.isFunctionLike(p) && (p as ts.FunctionLikeDeclaration).body) {
        fn = p as ts.FunctionLikeDeclaration;
        break;
      }
    const params = new Set(
      (fn?.parameters ?? []).map((p) => (ts.isIdentifier(p.name) ? p.name.text : "")).filter(Boolean),
    );
    const before = at ? at.getStart(sf) : Number.MAX_SAFE_INTEGER;

    /**
     * The conditions a piece is sent under, verbatim and outermost first —
     * `[]` when it is always sent. Kept as the source states them because the
     * rule IS the text: `if (pageNumber != null && pageSize != null)` sends
     * both or neither, and `if (branchId)` does not send `0`.
     */
    type Cond = string[];
    const and = (...cs: Cond[]): Cond => [...new Set(cs.flat())];
    type Piece =
      | { k: "lit"; text: string; cond: Cond }
      | { k: "slot"; src: UrlValueSource; cond: Cond }
      | { k: "base"; base: string; prefix: string; src: UrlValueSource; cond: Cond };
    const src = (e: ts.Node, kind: UrlValueSource["kind"], name?: string): UrlValueSource => {
      const text = collapse(e.getText(sf));
      const tail = /([A-Za-z_$][\w$]*)\W*$/.exec(text)?.[1] ?? "value";
      return { name: name ?? tail, kind, from: text.slice(0, 120) };
    };
    const slot = (e: ts.Node, kind: UrlValueSource["kind"], cond: Cond): Piece => ({
      k: "slot",
      src: src(e, kind),
      cond,
    });

    /** The conditions `n` runs under, relative to the function body, verbatim. */
    const txt = (e: ts.Node) => collapse(e.getText(sf));
    const conditionsOf = (n: ts.Node): Cond => {
      const out: Cond = [];
      let child: ts.Node = n;
      for (let p: ts.Node | undefined = n.parent; p && p !== fn?.body; child = p, p = p.parent) {
        if (ts.isIfStatement(p) && child !== p.expression)
          out.unshift(child === p.thenStatement ? txt(p.expression) : `!(${txt(p.expression)})`);
        else if (ts.isConditionalExpression(p) && child !== p.condition)
          out.unshift(child === p.whenTrue ? txt(p.condition) : `!(${txt(p.condition)})`);
        else if (ts.isCaseClause(p)) out.unshift(`case ${txt(p.expression)}`);
        else if (ts.isIterationStatement(p, false)) out.unshift("inside a loop");
        else if (
          ts.isBinaryExpression(p) &&
          child === p.right &&
          (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            p.operatorToken.kind === ts.SyntaxKind.BarBarToken)
        )
          out.unshift(
            p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
              ? txt(p.left)
              : `!(${txt(p.left)})`,
          );
      }
      return out;
    };
    /** `params.length` around a join is implied by its items — not a rule of its own. */
    const withoutLengthOf = (name: string, cond: Cond): Cond =>
      cond.filter((c) => !new RegExp(`^!?\\(?${name}\\.length(\\s*(>|!==?)\\s*0)?\\)?$`).test(c));
    const inFn = (visit: (n: ts.Node) => void) => {
      const walk = (n: ts.Node): void => {
        if (n !== fn?.body && ts.isFunctionLike(n)) return; // nested functions are theirs
        if (n.getStart(sf) >= before) return;
        visit(n);
        n.forEachChild(walk);
      };
      if (fn?.body) walk(fn.body);
    };

    const resolving = new Set<string>();
    /** `let url = A; if (c) url += B;` → A + (B, conditional). */
    const localString = (name: string): Piece[] | null => {
      if (resolving.has(name)) return null;
      let decl: ts.VariableDeclaration | null = null;
      inFn((n) => {
        if (!decl && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name)
          decl = n;
      });
      const d = decl as ts.VariableDeclaration | null;
      if (!d?.initializer) return null;
      resolving.add(name);
      try {
        const out = ev(d.initializer, []);
        let reassigned = false;
        inFn((n) => {
          if (
            ts.isBinaryExpression(n) &&
            ts.isIdentifier(n.left) &&
            n.left.text === name &&
            n.getStart(sf) > d.getStart(sf)
          ) {
            if (n.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
              out.push(...ev(n.right, conditionsOf(n)));
            else if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken) reassigned = true;
          }
        });
        // A plain reassignment replaces the value; following it is guessing.
        return reassigned ? null : out;
      } finally {
        resolving.delete(name);
      }
    };
    /** `const q: string[] = []; if (c) q.push(X);` → the pushed items. */
    const arrayItems = (name: string): { pieces: Piece[]; cond: Cond }[] | null => {
      let decl: ts.VariableDeclaration | null = null;
      inFn((n) => {
        if (!decl && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name)
          decl = n;
      });
      const d = decl as ts.VariableDeclaration | null;
      if (!d?.initializer || !ts.isArrayLiteralExpression(d.initializer)) return null;
      const items: { pieces: Piece[]; cond: Cond }[] = d.initializer.elements.map((x) => ({
        pieces: ev(x, []),
        cond: [],
      }));
      inFn((n) => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === "push" &&
          ts.isIdentifier(n.expression.expression) &&
          n.expression.expression.text === name
        ) {
          const cond = conditionsOf(n);
          for (const a of n.arguments) items.push({ pieces: ev(a, cond), cond });
        }
      });
      return items;
    };

    let depth = 0;
    const ev = (e0: ts.Expression, cond: Cond): Piece[] => {
      if (depth > 40) return [slot(e0, "expression", cond)];
      depth++;
      try {
        let e = e0;
        while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e))
          e = e.expression;
        const lit = this.literalOf(e);
        if (lit !== null) return [{ k: "lit", text: lit, cond }];
        if (ts.isTemplateExpression(e)) {
          const out: Piece[] = [{ k: "lit", text: e.head.text, cond }];
          for (const span of e.templateSpans)
            out.push(...ev(span.expression, cond), { k: "lit", text: span.literal.text, cond });
          return out;
        }
        if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken)
          return [...ev(e.left, cond), ...ev(e.right, cond)];
        if (ts.isConditionalExpression(e)) {
          // `params.length ? "?" + params.join("&") : ""` — sent only when the test holds.
          if (this.literalOf(e.whenFalse) === "") return ev(e.whenTrue, and(cond, [txt(e.condition)]));
          if (this.literalOf(e.whenTrue) === "")
            return ev(e.whenFalse, and(cond, [`!(${txt(e.condition)})`]));
          return [slot(e, "expression", cond)];
        }
        if (ts.isCallExpression(e)) {
          const c = e.expression;
          if (ts.isIdentifier(c) && /^(encodeURIComponent|encodeURI|String)$/.test(c.text) && e.arguments[0])
            return ev(e.arguments[0], cond).map((p) =>
              p.k === "slot" && c.text !== "String" ? { ...p, src: { ...p.src, encoded: true } } : p,
            );
          if (ts.isPropertyAccessExpression(c) && c.name.text === "toString" && !e.arguments.length)
            return ev(c.expression, cond);
          if (ts.isPropertyAccessExpression(c) && c.name.text === "join" && ts.isIdentifier(c.expression)) {
            const sep = e.arguments[0] ? this.literalOf(e.arguments[0]) : ",";
            const items = sep !== null ? arrayItems(c.expression.text) : null;
            if (items) {
              const out: Piece[] = [];
              const outer = withoutLengthOf(c.expression.text, cond);
              items.forEach((it, i) => {
                // A separator exists only if the item it precedes does.
                if (i) out.push({ k: "lit", text: sep!, cond: and(outer, it.cond) });
                out.push(...it.pieces.map((p) => ({ ...p, cond: and(outer, p.cond) })));
              });
              return out;
            }
          }
          return [slot(e, "expression", cond)];
        }
        if (ts.isIdentifier(e)) {
          if (params.has(e.text))
            return [{ k: "slot", src: { name: e.text, kind: "argument", from: e.text }, cond }];
          const local = localString(e.text);
          if (local) return local.map((p) => ({ ...p, cond: and(cond, p.cond) }));
          return [slot(e, "expression", cond)];
        }
        if (ts.isPropertyAccessExpression(e)) {
          if (e.expression.kind === ts.SyntaxKind.ThisKeyword) {
            const rec = bases?.get(e.name.text);
            const s: UrlValueSource = { name: e.name.text, kind: "member", from: `this.${e.name.text}` };
            if (rec?.base) return [{ k: "base", base: rec.base, prefix: rec.prefix, src: s, cond }];
            if (rec) return [{ k: "lit", text: rec.prefix, cond }];
            return [{ k: "slot", src: s, cond }];
          }
          const cb = this.constBaseOf(e);
          if (cb)
            return [
              {
                k: "base",
                base: cb,
                prefix: "",
                src: { name: e.name.text, kind: "constant", from: cb },
                cond,
              },
            ];
          return [slot(e, "expression", cond)];
        }
        return [slot(e, "expression", cond)];
      } finally {
        depth--;
      }
    };

    // A template literal starts with its (often empty) head, which would
    // otherwise hide a base in first position: `${this.baseUrl}GetReports`.
    let pieces = ev(arg, []).filter((p) => p.k !== "lit" || p.text !== "");
    let base: string | null = null;
    const head = pieces[0];
    if (head?.k === "base") {
      base = head.base;
      pieces = [{ k: "lit", text: head.prefix, cond: head.cond }, ...pieces.slice(1)];
    } else if (head?.k === "slot" && head.src.kind === "member") {
      // A leading `this.<prop>` we could not fold is a GAP, not a guess. Emitting
      // the raw text here is what produced `path template: this.baseUrl +
      // "smOrchestrationApi/…` — a populated, confident, wrong row.
      return gap(arg);
    }
    // A base expression anywhere else is just a value in the URL.
    pieces = pieces.map((p) => (p.k === "base" ? { k: "slot", src: p.src, cond: p.cond } : p));
    // Nothing literal at all: the URL is wholly opaque, and a row of bare
    // placeholders would be a confident statement of nothing.
    if (!pieces.some((p) => p.k === "lit" && p.text.trim())) return gap(arg);

    const pathParts: string[] = [];
    const idParts: string[] = [];
    const pathParams: UrlValueSource[] = [];
    const queryParams: (UrlValueSource & { conditional: boolean })[] = [];
    const used = new Map<string, number>();
    const uniq = (n: string) => {
      const c = (used.get(n) ?? 0) + 1;
      used.set(n, c);
      return c > 1 ? `${n}${c}` : n;
    };
    let complete = true;
    let inQuery = false;
    let key = "";
    let keyCond: Cond = [];
    // Widened with `as`: `feed` mutates it in a closure, which TypeScript's
    // narrowing cannot see — so a plain annotation reads `mode === "value"`
    // below as impossible (TS2367) when it is the branch that records values.
    let mode = "key" as "key" | "value";
    let value: UrlValueSource | null = null;
    let literal = "";
    const finish = () => {
      const when = keyCond.length ? { when: keyCond.join(" && ") } : {};
      if (key)
        queryParams.push(
          value
            ? { ...value, name: key, conditional: keyCond.length > 0, ...when }
            : { name: key, kind: "literal", from: literal, conditional: keyCond.length > 0, ...when },
        );
      key = "";
      keyCond = [];
      mode = "key";
      value = null;
      literal = "";
    };
    const feed = (text: string, cond: Cond) => {
      for (const ch of text) {
        // A second `?` can only start the query of an ALTERNATIVE branch
        // (`if (a) url += "?x=1"; else url += "?x=2"`) — in a real URL a bare
        // `?` inside a query is not a value character. Each branch's params
        // then carry their own, mutually exclusive, conditions.
        if (ch === "&" || ch === "?") finish();
        else if (ch === "=" && mode === "key") mode = "value";
        else if (mode === "key") {
          key += ch;
          keyCond = and(keyCond, cond);
        } else literal += ch;
      }
    };
    for (const p of pieces) {
      if (!inQuery) {
        if (p.k === "lit") {
          const i = p.text.indexOf("?");
          if (i < 0) {
            pathParts.push(p.text);
            idParts.push(p.text);
          } else {
            pathParts.push(p.text.slice(0, i));
            idParts.push(p.text.slice(0, i));
            inQuery = true;
            feed(p.text.slice(i + 1), p.cond);
          }
        } else if (p.k === "slot") {
          const name = uniq(p.src.name);
          pathParts.push(`:${name}`);
          idParts.push(":param");
          pathParams.push({ ...p.src, name, ...(p.cond.length ? { when: p.cond.join(" && ") } : {}) });
          // An opaque value at the end of a path can carry a query string of
          // its own; the query list is then not known to be complete.
          if (p.src.kind === "expression") complete = false;
        }
      } else if (p.k === "lit") feed(p.text, p.cond);
      else if (p.k === "slot") {
        if (mode === "value") value = p.src;
        else complete = false; // a key built at runtime
      }
    }
    finish();
    return {
      path: pathParts.join("").trim(),
      idPath: idParts.join("").trim(),
      base,
      gap: null,
      pathParams,
      queryParams,
      queryComplete: complete,
    };
  }

  /**
   * Angular's request surface: `this.<injected HttpClient>.<verb>(url, …)`.
   *
   * Returns null when this call is not one. Kept separate from the React path
   * because almost nothing is shared: the callee is a resolved DI member rather
   * than a name, and the verb is the member itself rather than an options bag.
   */
  private angularApiCall(
    node: ts.CallExpression,
    file: string,
  ): {
    method: string;
    prop: string;
    classKey: string;
    urlArg: ts.Expression | undefined;
    /** The expression sent as the body; `null` when the verb carries none. */
    bodyArg: ts.Expression | undefined | null;
    wrapper: { base: string | null; prefix: string } | null;
  } | null {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return null;
    const recv = callee.expression;

    // `this.post(this.apiUrl + "GetX", …)` — an inherited (or own) wrapper.
    if (recv.kind === ts.SyntaxKind.ThisKeyword) {
      const classKey = this.classKeyOf(node, file);
      if (!classKey) return null;
      const w = this.lookupWrapper(classKey, callee.name.text);
      if (!w) return null;
      return {
        method: w.method,
        prop: callee.name.text,
        classKey,
        urlArg: node.arguments[w.urlParam],
        bodyArg: /^(POST|PUT|PATCH)$/.test(w.method)
          ? w.bodyParam >= 0
            ? node.arguments[w.bodyParam]
            : undefined
          : null,
        wrapper: { base: w.base, prefix: w.prefix },
      };
    }

    const verb = callee.name.text.toUpperCase();
    if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(verb)) return null;
    if (
      !ts.isPropertyAccessExpression(recv) ||
      recv.expression.kind !== ts.SyntaxKind.ThisKeyword
    )
      return null;
    const classKey = this.classKeyOf(node, file);
    if (!classKey || !this.httpProps.get(classKey)?.has(recv.name.text)) return null;
    // The single request inside a recorded wrapper is a pass-through: its URL
    // is the caller's, and each caller already emits its own row.
    const owner = this.enclosingMethodName(node);
    if (owner && this.httpWrappers.get(classKey)?.get(owner)?.internal) return null;
    return {
      method: verb,
      prop: recv.name.text,
      classKey,
      urlArg: node.arguments[0],
      bodyArg: /^(POST|PUT|PATCH)$/.test(verb) ? node.arguments[1] : null,
      wrapper: null,
    };
  }

  /**
   * What a request sends as its body. A parameter of the issuing method is
   * named, with its declared type and — where the type is declared in the app
   * — its fields. Anything else is quoted, never interpreted.
   */
  private describeBody(e: ts.Expression | undefined, at: ts.Node, sf: ts.SourceFile): ApiNode["bodyShape"] {
    if (!e || e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined"))
      return { kind: "none" };
    if (ts.isIdentifier(e)) {
      for (let p: ts.Node | undefined = at.parent; p; p = p.parent)
        if (ts.isFunctionLike(p)) {
          const param = (p as ts.FunctionLikeDeclaration).parameters.find(
            (x) => ts.isIdentifier(x.name) && x.name.text === e.text,
          );
          if (!param) break;
          const type = param.type ? collapse(param.type.getText(sf)).slice(0, 160) : null;
          const members = type ? this.expandNamedType(type, sf) : undefined;
          // One level further: the named types those fields use.
          const nested: { type: string; members: NonNullable<typeof members> }[] = [];
          const seenTypes = new Set<string>([type ?? ""]);
          for (const m of members ?? [])
            for (const t of (m.type ?? "").match(/\b[A-Z][A-Za-z0-9_]*\b/g) ?? []) {
              if (seenTypes.has(t) || /^(Array|Record|Partial|Promise|Observable|Date|Map|Set)$/.test(t)) continue;
              seenTypes.add(t);
              const inner = this.expandNamedType(t, sf);
              if (inner?.length) nested.push({ type: t, members: inner });
            }
          return {
            kind: "argument",
            param: e.text,
            type,
            ...(members ? { members } : {}),
            ...(nested.length ? { nested } : {}),
          };
        }
    }
    return { kind: "expression", expr: collapse(e.getText(sf)).slice(0, 200) };
  }

  /** Name of the class method a node sits in, or null. */
  private enclosingMethodName(node: ts.Node): string | null {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
      if (ts.isMethodDeclaration(p)) return p.name && ts.isIdentifier(p.name) ? p.name.text : null;
      if (ts.isClassDeclaration(p)) return null;
    }
    return null;
  }

  /**
   * Angular's `captureApi`. Same output contract as the React path — one
   * `ApiNode` plus one `RawApi` per distinct `METHOD:path` — with three
   * deliberate differences:
   *
   *  - the verb comes from the member name, because `this._http.post(...)` is
   *    the whole statement of intent and there is no options bag to read;
   *  - the URL is folded through the class's resolved bases rather than being
   *    scraped from source text;
   *  - `onMount` is always false. `ctx.inEffect` is set only by React's
   *    `useEffect`, so an Angular row carrying it would be unfalsifiable. The
   *    emitter suppresses the column for this stack rather than printing a
   *    value that is true by construction.
   */
  private captureAngularApi(
    node: ts.CallExpression,
    sf: ts.SourceFile,
    file: string,
    ctx: Ctx,
  ) {
    const call = this.angularApiCall(node, file);
    if (!call || !call.urlArg) return;

    const folded = this.foldAngularUrl(call.urlArg, sf, call.classKey, node);
    if (call.wrapper && folded.gap === null) {
      // The wrapper's constant prefix sits in front of whatever the caller built.
      folded.path = call.wrapper.prefix + folded.path;
      folded.idPath = call.wrapper.prefix + folded.idPath;
      folded.base = call.wrapper.base ?? folded.base;
    }
    if (folded.gap !== null) {
      // Declared, not dropped. A URL this scanner cannot fold is a finding the
      // packet must carry — the alternative is the silent `return` the React
      // path still takes, which is how an endpoint vanishes without trace.
      this.diagnostics.push({
        level: "warn",
        code: "NG_URL_UNRESOLVED",
        message: `\`${call.method}\` in ${this.rel(file)} builds its URL from \`${folded.gap}\`, which this scanner cannot fold to a literal path. No oracle row is emitted for it.`,
        file: this.rel(file),
      });
      // U18 — and onto the module, so its packet can state the gap as a row.
      // The emitter never reads diagnostics, so a diagnostic alone was a gap
      // no packet could see.
      const gaps = this.ngUrlGaps.get(this.rel(file)) ?? [];
      gaps.push({ fn: ctx.ownerFn, method: call.method, expr: String(folded.gap).slice(0, 120) });
      this.ngUrlGaps.set(this.rel(file), gaps);
      return;
    }

    const cleanPath = folded.path;
    if (!cleanPath) return;

    const method = call.method;
    // Identity is the `:param` form, so two callers naming the same argument
    // differently are still one request.
    const id = `api:${method}:${folded.idPath}`;
    const query = folded.queryParams.map((q) => q.name);
    const bodyShape = call.bodyArg === null ? undefined : this.describeBody(call.bodyArg, node, sf);
    // What differs per call site: the placeholder names and argument sources.
    const perSite = {
      pathTemplate: cleanPath,
      ...(folded.pathParams.length ? { pathParams: folded.pathParams } : {}),
      ...(folded.queryParams.length ? { queryParams: folded.queryParams } : {}),
      queryComplete: folded.queryComplete,
      ...(bodyShape ? { bodyShape } : {}),
    };
    const existing = this.nodes.find((n) => n.id === id) as ApiNode | undefined;
    const relFile = this.rel(file);

    if (existing) {
      if (
        existing.file !== relFile &&
        !(existing.alsoIssuedBy ?? []).some((a) => a.file === relFile && a.fn === ctx.ownerFn)
      )
        existing.alsoIssuedBy = [
          ...(existing.alsoIssuedBy ?? []),
          { file: relFile, fn: ctx.ownerFn, ...perSite },
        ];
    } else {
      const api: ApiNode = {
        id,
        type: "api",
        label: `${method} ${cleanPath}`,
        app: this.opts.appName,
        file: relFile,
        line: this.lineOf(sf, node),
        method,
        pathTemplate: cleanPath,
        query,
        onMount: false,
        ownerFn: ctx.ownerFn,
        urlBase: folded.base,
        ...perSite,
        // An HttpClient verb is always written (U12). The second argument of
        // post/put/patch is the body — often an implicit-`any` `payload` whose
        // shape only the backend contract states (U14).
        methodExplicit: true,
        ...(/^(POST|PUT|PATCH)$/.test(method) && node.arguments[1]
          ? { body: node.arguments[1].getText(sf).replace(/\s+/g, " ").slice(0, 80) }
          : {}),
      };
      this.nodes.push(api);
    }

    this.apis.push({
      id,
      method,
      pathTemplate: cleanPath,
      query,
      onMount: false,
      ownerFn: ctx.ownerFn,
      pos: node.pos,
      end: node.end,
      file: relFile,
      line: this.lineOf(sf, node),
    });
  }

  private captureApi(node: ts.CallExpression, sf: ts.SourceFile, file: string, ctx: Ctx) {
    if (this.stack === "angular") return this.captureAngularApi(node, sf, file, ctx);
    const callee = node.expression.getText(sf);
    // Project wrappers vary (apiFetch, apiRequest, api.get, http.post…). The
    // path-shape guard below rejects anything that isn't actually a request.
    // U18 — RESOLVE the callee rather than trusting its name: global fetch /
    // XHR, a transport package import, or a local import whose module does
    // network I/O itself (a wrapper). The name pattern stays as a fallback so
    // nothing previously detected is lost.
    const calleeRoot = callee.split(".")[0];
    const resolvedTransport =
      /^(fetch|XMLHttpRequest)$/.test(calleeRoot) ||
      Scanner.TRANSPORT_PACKAGES.has(this.packageImports.get(file)?.get(calleeRoot) ?? "") ||
      this.networkFiles.has(this.importMaps.get(file)?.get(calleeRoot) ?? "");
    const isFetch =
      resolvedTransport ||
      /^(fetch|axios(\.\w+)?|(api|http|client)[A-Za-z]*(\.\w+)?|request)$/.test(callee);
    if (!isFetch || !node.arguments.length) return;
    // Unwrap helper wrappers: `apiFetch(apiUrl(`/api/X/${id}`))`.
    let urlArg = node.arguments[0];
    for (let i = 0; i < 3 && ts.isCallExpression(urlArg) && urlArg.arguments.length; i++)
      urlArg = urlArg.arguments[0];
    let raw = urlArg.getText(sf);
    if (ts.isStringLiteral(urlArg) || ts.isNoSubstitutionTemplateLiteral(urlArg))
      raw = urlArg.text;

    // `${baseUrl}/api/Users/query?q=${x}` -> /api/Users/query
    let url = raw
      .replace(/^[`"']|[`"']$/g, "")
      .replace(/\$\{[^}]*baseUrl[^}]*\}/gi, "")
      .replace(/\$\{[^}]+\}/g, ":param");
    const [pathPart, queryPart] = url.split("?");
    // A leading interpolation is the API base URL, whatever it was named.
    const cleanPath = pathPart.trim().replace(/^(:param)+/, "");
    if (!/\/api\//i.test(cleanPath) && !cleanPath.startsWith("/")) {
      // A call that RESOLVED to a transport but whose URL does not read as a
      // path is an endpoint the graph cannot name — declared, never dropped.
      if (resolvedTransport)
        this.diagnostics.push({
          level: "warn",
          code: "API_URL_UNRESOLVED",
          message: `\`${callee}\` in ${this.rel(file)} issues a request whose URL (\`${raw.slice(0, 80)}\`) this scanner cannot read as a path. No oracle row is emitted for it.`,
          file: this.rel(file),
        });
      return;
    }

    let method = "GET";
    let methodExplicit = false;
    let body: string | undefined;
    const m = /axios\.(\w+)/.exec(callee);
    if (m) {
      method = m[1].toUpperCase();
      methodExplicit = true;
      // axios.post(url, data) — the data argument IS the body.
      if (/^(POST|PUT|PATCH)$/.test(method) && node.arguments[1] && !ts.isObjectLiteralExpression(node.arguments[1]))
        body = collapse(node.arguments[1].getText(sf)).slice(0, 80);
    }
    const opts = node.arguments[1];
    if (opts && ts.isObjectLiteralExpression(opts))
      for (const p of opts.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const key = p.name.getText(sf).replace(/["']/g, "");
        if (key === "method") {
          method = p.initializer.getText(sf).replace(/["']/g, "").toUpperCase();
          methodExplicit = true;
        }
        if (key === "body" || key === "data") body = collapse(p.initializer.getText(sf)).slice(0, 80);
      }

    const id = `api:${method}:${cleanPath}`;
    const existing = this.nodes.find((n) => n.id === id) as ApiNode | undefined;
    if (existing) {
      // Same endpoint, different call site. Keep the node (edges and coverage
      // key on its id) but record the other issuer, so its own module's packet
      // can still state the row instead of silently missing it.
      const relFile = this.rel(file);
      if (
        existing.file !== relFile &&
        !(existing.alsoIssuedBy ?? []).some((a) => a.file === relFile && a.fn === ctx.ownerFn)
      )
        existing.alsoIssuedBy = [
          ...(existing.alsoIssuedBy ?? []),
          { file: relFile, fn: ctx.ownerFn },
        ];
    }
    if (!existing) {
      const api: ApiNode = {
        id,
        type: "api",
        label: `${method} ${cleanPath}`,
        app: this.opts.appName,
        file: this.rel(file),
        line: this.lineOf(sf, node),
        method,
        pathTemplate: cleanPath,
        query: queryPart ? queryPart.split("&").map((q) => q.split("=")[0]) : [],
        onMount: ctx.inEffect,
        // Carried, not recomputed: the sibling `this.apis` record below has
        // always held this. Dropping it here is what left an api-client packet
        // unable to say which exported member issues which request.
        ownerFn: ctx.ownerFn,
        ...(methodExplicit ? { methodExplicit } : {}),
        ...(body ? { body } : {}),
      };
      this.nodes.push(api);
    }
    this.apis.push({
      id,
      method,
      pathTemplate: cleanPath,
      query: queryPart ? queryPart.split("&").map((q) => q.split("=")[0]) : [],
      onMount: ctx.inEffect,
      ownerFn: ctx.ownerFn,
      pos: node.pos,
      end: node.end,
      file: this.rel(file),
      line: this.lineOf(sf, node),
    });
    if (ctx.inEffect && ctx.componentId.startsWith("component:"))
      this.edges.push({
        id: `e${this.edges.length}`,
        type: "FETCHES_ON_MOUNT",
        from: ctx.componentId,
        to: id,
      });
  }

  // -- child components / overlay openers -----------------------------------

  private noteChildComponent(
    tag: string,
    file: string,
    ctx: Ctx,
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
  ) {
    const resolved = this.importMaps.get(file)?.get(tag.split(".")[0]);
    if (resolved) this.childResolution.get(ctx.componentId)?.set(tag, resolved);

    // <Child open={showRolesInfo} .../>  =>  setShowRolesInfo -> Child
    for (const p of opening.attributes.properties) {
      if (!ts.isJsxAttribute(p) || !p.name) continue;
      if (!/^(open|isOpen|visible|show)$/.test(p.name.getText(sf))) continue;
      if (!p.initializer || !ts.isJsxExpression(p.initializer) || !p.initializer.expression)
        continue;
      const v = p.initializer.expression.getText(sf).trim();
      if (!/^[A-Za-z_$][\w$.]*$/.test(v)) continue;
      const stateVar = v.split(".").pop()!;
      const setter = "set" + stateVar[0].toUpperCase() + stateVar.slice(1);
      this.overlayOpeners.get(ctx.componentId)?.set(`state:${setter}`, tag);
    }
  }


  // -- link passes ----------------------------------------------------------

  /**
   * G5 / F3 — the Angular counterpart of `resolveHandlerGraph`.
   *
   * A template handler (`(click)="save()"`) names a METHOD of the component
   * class, and that method reaches a request through an injected member
   * (`this.svc.create(...)`). Neither hop is a free function, so the React
   * path — `fnBodies` of `el.file`, which is the `.html` template here —
   * found nothing, and every Angular element had empty effects.
   *
   * Follows `this.m(…)` within a class and `this.member.fn(…)` into the class
   * the member's DECLARED type names, to depth 3. Returns the (file, fn)
   * owners reached — the join key `ApiNode.ownerFn` already carries — and the
   * concatenated bodies for effect extraction.
   */
  private resolveNgHandlers(el: ElementNode, comp: ComponentNode): { owners: Map<string, Set<string>>; text: string } {
    return this.resolveNgFrom(
      comp,
      Object.values(el.handlers).flatMap((h) => this.calledIdents(h)),
    );
  }

  /**
   * Methods of an Angular component that run on mount — C14's Angular side.
   * React marks a request `onMount` when it sits in `useEffect`; Angular's
   * equivalent is a lifecycle hook reaching a service, so the same resolver
   * that follows a click follows `ngOnInit`.
   */
  private static readonly NG_MOUNT_HOOKS = ["ngOnInit", "ngAfterViewInit", "ngOnChanges"];

  /**
   * C14's React side, completed: a request issued INSIDE `useEffect` was
   * already an on-mount fetch, but one reached through a service call from
   * the effect (`useEffect(() => { authService.getResumeState() })`) was not
   * — the request lives in the service file, outside any effect. Resolve each
   * effect body the way a handler is resolved and link what it reaches.
   */
  private linkReactMountFetches() {
    const seen = new Set(
      this.edges.filter((e) => e.type === "FETCHES_ON_MOUNT").map((e) => `${e.from}->${e.to}`),
    );
    for (const comp of this.componentByKey.values()) {
      const abs = path.join(this.opts.root, ...(comp.file ?? "").split("/"));
      const body = this.fnBodies.get(abs)?.get(comp.name);
      if (!body) continue;
      const effects: string[] = [];
      const walk = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && /^(React\.)?use(Layout)?Effect$/.test(n.expression.getText()) && n.arguments[0])
          effects.push(n.arguments[0].getText());
        ts.forEachChild(n, walk);
      };
      walk(body);
      for (const text of effects) {
        const names = this.calledIdents(text);
        const { owners } = this.resolveHandlerGraph(abs, names);
        // Member calls written directly in the effect body.
        for (const m of text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
          const target = this.importMaps.get(abs)?.get(m[1]);
          if (!target) continue;
          const rel = this.rel(target);
          const set = owners.get(rel) ?? new Set<string>();
          set.add(m[2]);
          owners.set(rel, set);
        }
        for (const api of this.apis) {
          if (!api.ownerFn || !owners.get(api.file)?.has(api.ownerFn)) continue;
          const key = `${comp.id}->${api.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          this.edges.push({ id: `e${this.edges.length}`, type: "FETCHES_ON_MOUNT", from: comp.id, to: api.id });
        }
      }
    }
  }

  private linkNgMountFetches() {
    const seen = new Set<string>();
    for (const comp of this.componentByKey.values()) {
      const { owners } = this.resolveNgFrom(comp, Scanner.NG_MOUNT_HOOKS, { directOnly: true });
      for (const api of this.apis) {
        if (!api.ownerFn || !owners.get(api.file)?.has(api.ownerFn)) continue;
        const key = `${comp.id}->${api.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        this.edges.push({ id: `e${this.edges.length}`, type: "FETCHES_ON_MOUNT", from: comp.id, to: api.id });
      }
    }
  }

  private resolveNgFrom(
    comp: ComponentNode,
    startNames: string[],
    opts: { directOnly?: boolean } = {},
  ): { owners: Map<string, Set<string>>; text: string } {
    const owners = new Map<string, Set<string>>();
    const parts: string[] = [];
    const seen = new Set<string>();
    const note = (relFile: string, name: string) => {
      const set = owners.get(relFile) ?? new Set<string>();
      set.add(name);
      owners.set(relFile, set);
    };
    const visit = (key: string, name: string, depth: number) => {
      const k = `${key}.${name}`;
      if (seen.has(k)) return;
      seen.add(k);
      note(key.slice(0, key.lastIndexOf("#")), name);
      const cls = this.ngClasses.get(key);
      const body = cls?.methods.get(name);
      if (!cls || !body) return;
      // `directOnly` (on-mount resolution): calls inside a nested function —
      // `valueChanges.subscribe(() => this.save())`, a dialog's afterClosed —
      // run LATER, on an event, not on mount. Their text is blanked so a
      // lifecycle hook is not credited with a save it only wires up.
      let text = body.getText();
      if (opts.directOnly) {
        const nested: [number, number][] = [];
        const findNested = (n: ts.Node): void => {
          if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
            nested.push([n.getStart() - body.getStart(), n.getEnd() - body.getStart()]);
            return;
          }
          ts.forEachChild(n, findNested);
        };
        ts.forEachChild(body, findNested);
        for (const [a, b] of nested.sort((x, y) => y[0] - x[0]))
          text = text.slice(0, a) + " ".repeat(b - a) + text.slice(b);
      }
      parts.push(text);
      if (depth >= 3) return;
      for (const m of text.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\s*\(/g)) visit(key, m[1], depth + 1);
      for (const m of text.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
        const type = cls.members.get(m[1]);
        const abs = type ? this.importMaps.get(cls.file)?.get(type) : undefined;
        if (type && abs) visit(`${this.rel(abs)}#${type}`, m[2], depth + 1);
      }
    };
    const classKey = `${comp.file}#${comp.name}`;
    for (const n of startNames) visit(classKey, n, 0);
    // A start name the class does not define resolves to nothing; drop the
    // (component, name) owner it noted so it can never match an ownerFn.
    const own = owners.get(comp.file ?? "");
    for (const n of startNames) if (!this.ngClasses.get(classKey)?.methods.has(n)) own?.delete(n);
    return { owners, text: parts.join("\n") };
  }

  /** Navigation, toast and dialog effects from resolved Angular handler bodies (G5). */
  private ngEffectsFromText(el: ElementNode, text: string) {
    const eff = el.effects;
    const add = <T>(arr: T[], v: T) => {
      if (!arr.some((x) => JSON.stringify(x) === JSON.stringify(v))) arr.push(v);
    };
    // router.navigate(['/a', id]) → '/a'; router.navigateByUrl('/a/b') → '/a/b'
    for (const m of text.matchAll(/\.navigate\(\s*\[\s*[`"']([^`"']+)[`"']/g)) add(eff.navigatesTo, m[1]);
    for (const m of text.matchAll(/\.navigateByUrl\(\s*[`"']([^`"']+)[`"']/g)) add(eff.navigatesTo, m[1]);
    // PrimeNG MessageService: .add({ severity: 'success', summary: '…', detail: '…' })
    for (const m of text.matchAll(/\.add\(\s*\{([^}]*)\}/g)) {
      const body = m[1];
      const sev = /severity\s*:\s*[`"'](\w+)/.exec(body)?.[1];
      if (!sev) continue;
      const lit = /detail\s*:\s*[`"']([^`"']*)[`"']/.exec(body) ?? /summary\s*:\s*[`"']([^`"']*)[`"']/.exec(body);
      add(eff.toasts, { level: sev, message: lit?.[1] ?? "", dynamic: !lit });
    }
    // ngx-toastr: this.toastr.success('…'); Material: this.snackBar.open('…')
    for (const m of text.matchAll(/\b(?:toastr|toastrService|toaster)\s*\.\s*(success|error|info|warning)\(\s*([`"'])?([^`"',)]*)/g))
      add(eff.toasts, { level: m[1], message: m[2] ? m[3] : "", dynamic: !m[2] });
    for (const m of text.matchAll(/\bsnack[Bb]ar\s*\.\s*open\(\s*([`"'])?([^`"',)]*)/g))
      add(eff.toasts, { level: "default", message: m[1] ? m[2] : "", dynamic: !m[1] });
    // MatDialog / PrimeNG DialogService / NgbModal: .open(SomeComponent, …)
    for (const m of text.matchAll(/\b(?:dialog|dialogService|modal|modalService|matDialog)\s*\.\s*open\(\s*([A-Z][\w$]*)/g)) {
      const target = [...this.componentByKey.values()].find((c) => c.name === m[1]);
      if (target && !eff.opens.includes(target.id)) {
        eff.opens.push(target.id);
        this.edges.push({ id: `e${this.edges.length}`, type: "OPENS", from: el.id, to: target.id });
      }
    }
    for (const m of text.matchAll(/(sessionStorage|localStorage)\.(?:set|get|remove)Item\(\s*[`"']([^`"']+)/g))
      add(eff.storage, `${m[1]}:${m[2]}`);
    if (/\bdialogRef\s*\.\s*close\(|\bref\s*\.\s*close\(|\bactiveModal\s*\.\s*(close|dismiss)\(/.test(text))
      eff.closesOverlay = true;
  }

  private linkApis() {
    const compById = new Map<string, ComponentNode>();
    for (const c of this.componentByKey.values()) compById.set(c.id, c);
    for (const [compId, els] of this.elementsByComponent)
      for (const el of els) {
        if (!el.file) continue;
        const absFile = path.join(this.opts.root, ...el.file.split("/"));
        const comp = compById.get(compId);
        const angular = this.stack === "angular" && /\.html$/.test(el.file) && !!comp;
        // Every (file, fn) the handlers reach — arrow-wrapped and cross-module
        // included — so `onClick={() => saveUser(id)}` links saveUser's fetch
        // even when saveUser lives in an imported service module. On Angular the
        // handler names a class method instead (G5).
        const { owners, text } = angular
          ? this.resolveNgHandlers(el, comp!)
          : this.resolveHandlerGraph(
              absFile,
              Object.values(el.handlers).flatMap((h) => this.calledIdents(h)),
            );
        if (angular) this.ngEffectsFromText(el, text);
        // `this.apis` holds one entry per CALL SITE (only the graph's api nodes
        // are deduplicated), so a second service issuing the same endpoint
        // still links its own callers (G7).
        for (const api of this.apis) {
          if (!api.ownerFn) continue;
          if (owners.get(api.file)?.has(api.ownerFn) && !el.effects.api.includes(api.id))
            el.effects.api.push(api.id);
        }
        for (const apiId of el.effects.api)
          this.edges.push({
            id: `e${this.edges.length}`,
            type: "TRIGGERS",
            from: el.id,
            to: apiId,
          });
        void compId;
      }
  }

  private linkOverlays() {
    for (const [compId, els] of this.elementsByComponent) {
      const openers = this.overlayOpeners.get(compId);
      const resolution = this.childResolution.get(compId);
      for (const el of els) {
        const resolvedOpens: string[] = [];
        for (const key of el.effects.opens) {
          const tag = openers?.get(key);
          if (!tag) continue;
          const targetFile = resolution?.get(tag);
          const target =
            (targetFile && this.componentByKey.get(`${this.rel(targetFile)}#${tag}`)) ||
            [...this.componentByKey.values()].find((c) => c.name === tag);
          if (!target) continue;
          resolvedOpens.push(target.id);
          this.edges.push({
            id: `e${this.edges.length}`,
            type: "OPENS",
            from: el.id,
            to: target.id,
          });
        }
        el.effects.opens = resolvedOpens;
      }
    }

    // component -> component RENDERS edges
    for (const [compId, resolution] of this.childResolution)
      for (const [tag, targetFile] of resolution) {
        const target = this.componentByKey.get(`${this.rel(targetFile)}#${tag}`);
        if (target)
          this.edges.push({
            id: `e${this.edges.length}`,
            type: "RENDERS",
            from: compId,
            to: target.id,
          });
      }
  }

  private clean(s: string) {
    return s.replace(/\s+/g, " ").trim().slice(0, 300);
  }
}
