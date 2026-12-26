/**
 * Angular template AST — the narrow view `ui.angular.ts` needs.
 *
 * WHY A WRAPPER RATHER THAN USING `@angular/compiler` DIRECTLY
 * -----------------------------------------------------------
 * Two reasons, both learned rather than assumed.
 *
 * **Its class names are minified.** `parseTemplate` returns nodes whose
 * `constructor.name` is `Element$1`, not `Element`, so the obvious duck test is
 * already wrong in the shipped package. Discriminating on the *properties* a
 * node has is the only stable read, and doing that in one place beats doing it
 * at every call site.
 *
 * **It is not a public API contract.** `@angular/compiler`'s template AST is
 * stable in practice and is the only correct way to read a template — a regex
 * over `<button` would produce a plausible, confident, wrong element table,
 * which is the failure class this project has spent a month removing. But the
 * dependency belongs behind one seam, so that when it moves, one file moves.
 *
 * The module is resolved from the APPLICATION's `node_modules`, because the kit
 * runs on the app's toolchain — the same constraint N32 established when the
 * scanner called a TypeScript 4.8 API against an Angular 14 app pinned to 4.6.
 */

import { createRequire } from "node:module";
import * as path from "node:path";

/** A static attribute: `id="save"`. */
export interface NgAttr {
  name: string;
  value: string;
}

/** A bound input: `[disabled]="busy"` — `source` is the expression text. */
export interface NgBound {
  name: string;
  source: string | null;
}

/** An output: `(click)="save()"` — `source` is the handler text. */
export interface NgOutput {
  name: string;
  source: string | null;
}

export interface NgElement {
  kind: "element";
  name: string;
  /** 1-based, to match every other line number in the graph. */
  line: number;
  /** Byte offset just after the tag name, where an attribute can be inserted. */
  insertAt: number;
  attributes: NgAttr[];
  inputs: NgBound[];
  outputs: NgOutput[];
  children: NgNode[];
  /**
   * Structural directives wrapping this element, outermost first:
   * `["ngIf:canSave", "ngFor:let r of rows"]`. Angular models `*ngIf` as a
   * `Template` node wrapping the element, so this flattens that wrapper onto
   * the element it actually guards — which is what a test needs to know.
   */
  structural: string[];
  /**
   * The `pTemplate` name of the explicit `<ng-template pTemplate="…">` this
   * node was unwrapped from (`header`, `content`, …), when it was. Set on that
   * template's top-level nodes only. Lets a custom host such as
   * `p-accordionTab` be named by its HEADER template, never by its body.
   */
  slot?: string;
}

export interface NgText {
  kind: "text";
  /** Literal text, or the interpolation source for a bound text node. */
  value: string;
  /** True when this came from `{{ … }}` rather than from literal text. */
  bound: boolean;
  line: number;
  /** See `NgElement.slot`. */
  slot?: string;
}

export type NgNode = NgElement | NgText;

export interface NgParseResult {
  nodes: NgNode[];
  /**
   * Pipe names used anywhere in this template.
   *
   * A pipe is a TEMPLATE dependency, not a constructor one, so it appears
   * in no injection list — and a TestBed that does not import the module
   * declaring it fails at COMPILE time with NG0302 before any assertion
   * runs. 131 of the reference app's 195 templates use `translate`.
   */
  pipes: string[];
  /** Template syntax errors. A template that will not parse is a declared gap. */
  errors: string[];
}

/** Resolve `@angular/compiler` from the app, never from the kit. */
function loadCompiler(appRoot: string): { parseTemplate: Function } | null {
  try {
    const req = createRequire(path.join(appRoot, "package.json"));
    return req("@angular/compiler") as { parseTemplate: Function };
  } catch {
    return null;
  }
}

type Raw = Record<string, unknown>;

const isElement = (n: Raw): boolean =>
  Array.isArray(n["attributes"]) && Array.isArray(n["outputs"]) && typeof n["name"] === "string";

const isTemplateWrapper = (n: Raw): boolean =>
  Array.isArray(n["templateAttrs"]) && Array.isArray(n["children"]);

const isBoundText = (n: Raw): boolean => n["value"] !== undefined && n["sourceSpan"] !== undefined;

/**
 * Byte offset immediately after `<tagname`, where a new attribute goes.
 *
 * Taken from the START span, not the whole span: an element with children
 * spans to its closing tag, and inserting there would land in the middle of
 * its content.
 */
function insertOffset(n: Raw): number {
  const span = n["startSourceSpan"] as Raw | undefined;
  const start = (span?.["start"] as Raw | undefined)?.["offset"];
  const name = String(n["name"] ?? "");
  return typeof start === "number" ? start + 1 + name.length : -1;
}

/** `startSourceSpan.start.line` is 0-based; the graph is 1-based everywhere. */
function lineOf(n: Raw): number {
  const span = (n["startSourceSpan"] ?? n["sourceSpan"]) as Raw | undefined;
  const start = span?.["start"] as Raw | undefined;
  const l = start?.["line"];
  return typeof l === "number" ? l + 1 : 0;
}

const textOf = (v: unknown): string =>
  typeof v === "string" ? v : String((v as Raw)?.["source"] ?? "").trim();

/**
 * Parse one template into the shape above.
 *
 * `structural` is threaded down rather than attached to the wrapper, because a
 * `Template` node is a compiler artefact: what a test cares about is that *this
 * button* only exists when `canSave` is true.
 */
export function parseNgTemplate(
  appRoot: string,
  source: string,
  fileName: string,
): NgParseResult {
  const compiler = loadCompiler(appRoot);
  if (!compiler)
    return {
      nodes: [],
      pipes: [],
      errors: [
        "@angular/compiler could not be resolved from the application — its templates cannot be read",
      ],
    };

  let parsed: Raw;
  try {
    parsed = compiler.parseTemplate(source, fileName) as Raw;
  } catch (e) {
    return { nodes: [], pipes: [], errors: [`template did not parse: ${(e as Error).message}`] };
  }

  const errors = ((parsed["errors"] as unknown[] | undefined) ?? []).map((e) => String(e));
  const pipes = new Set<string>();

  /**
   * Pipe names in one Angular expression.
   *
   * Read from the EXPRESSION source the compiler produced, not from the raw
   * HTML — `{{ 'HOME.X' | translate }}` arrives here as `'HOME.X' | translate`.
   * `||` is excluded explicitly: it is boolean-or, and treating it as a pipe
   * named after the next identifier would invent a dependency.
   */
  const collectPipes = (expr: string): void => {
    if (!expr) return;
    for (const m of expr.replace(/\|\|/g, " ").matchAll(/\|\s*([A-Za-z_$][\w$]*)/g))
      pipes.add(m[1]);
  };

  // `*ngIf="cond; else ref"`: the `<ng-template #ref>` is the ELSE branch, so
  // its content is visible exactly when `cond` is false. Collected first,
  // because the template may be declared before or after the `*ngIf`.
  const elseOf = new Map<string, string>();
  const collectElse = (raw: unknown[]): void => {
    for (const item of raw) {
      const n = item as Raw;
      if (isTemplateWrapper(n)) {
        const ta = (n["templateAttrs"] as Raw[]) ?? [];
        const cond = ta.find((a) => a["name"] === "ngIf");
        const els = ta.find((a) => a["name"] === "ngIfElse");
        const ref = els ? textOf(els["value"]) : "";
        const c = cond ? textOf(cond["value"]) : "";
        if (ref && c) elseOf.set(ref, c);
      }
      const kids = n["children"];
      if (Array.isArray(kids)) collectElse(kids);
    }
  };
  collectElse((parsed["nodes"] as unknown[]) ?? []);

  // ng-bootstrap dropdowns: `<div ngbDropdown> <button ngbDropdownToggle> <div ngbDropdownMenu>`.
  // The menu's items do not exist until the toggle is clicked (and with `container="body"` they
  // render in <body>, not in place). They used to look always-visible, so row actions such as
  // Generate / Renew / Share were designed as if they sat in the grid cell. Model the menu as a
  // gate the toggle opens: `ngTemplate:#dropdownMenu@L<host line>`.
  let dropdownHost: number | null = null;
  const hasAttr = (n: Raw, name: string) =>
    ((n["attributes"] as Raw[]) ?? []).some((a) => String(a["name"]) === name) ||
    ((n["inputs"] as Raw[]) ?? []).some((a) => String(a["name"]) === name);
  const convert = (raw: unknown[], structural: string[]): NgNode[] => {
    const out: NgNode[] = [];
    for (const item of raw) {
      const n = item as Raw;

      if (isTemplateWrapper(n)) {
        // `*ngIf` / `*ngFor` — unwrap onto the element it guards.
        const attrs = (n["templateAttrs"] as Raw[]).map((a) => {
          const v = textOf(a["value"]);
          return v ? `${String(a["name"])}:${v}` : String(a["name"]);
        });
        // An EXPLICIT `<ng-template #ref>` (not `*ngIf` sugar) renders nothing
        // until code stamps it out, typically a modal opened with
        // `modalService.open(this.refTpl)`, or an `ngIf; else ref` branch. Its
        // content was unwrapped with no condition at all, so a dialog's fields
        // looked visible on page load. Record the reference as a gate.
        if (n["tagName"] === "ng-template")
          for (const r of (n["references"] as Raw[] | undefined) ?? [])
            if (typeof r["name"] === "string") {
              const cond = elseOf.get(r["name"]);
              attrs.push(cond ? `ngIf:!(${cond})` : `ngTemplate:#${r["name"]}`);
            }
        const kids = convert((n["children"] as unknown[]) ?? [], [...structural, ...attrs]);
        const slot =
          n["tagName"] === "ng-template"
            ? ((n["attributes"] as Raw[] | undefined) ?? []).find((a) => String(a["name"]) === "pTemplate")?.["value"]
            : undefined;
        if (typeof slot === "string" && slot.trim()) for (const k of kids) k.slot ??= slot.trim();
        out.push(...kids);
        continue;
      }

      if (isElement(n)) {
        const outerHost = dropdownHost;
        if (hasAttr(n, "ngbDropdown")) dropdownHost = lineOf(n);
        const ddKey = dropdownHost !== null ? `dropdownMenu@L${dropdownHost}` : null;
        // `[hidden]="expr"` keeps the element in the DOM but display:none while `expr` holds (wizard
        // steps: the add-secret modal's step-2 sections sit under `[hidden]="newSecretStep !== 2"`).
        // It was ignored, so step-2 controls looked visible on step 1. It gates like `*ngIf="!(expr)"`.
        const hiddenIn = ((n["inputs"] as Raw[]) ?? []).find((a) => String(a["name"]) === "hidden");
        const hiddenExpr = hiddenIn ? textOf(hiddenIn["value"]) : "";
        const ownStructural = [
          ...structural,
          ...(ddKey && hasAttr(n, "ngbDropdownMenu") ? [`ngTemplate:#${ddKey}`] : []),
          ...(hiddenExpr ? [`ngIf:!(${hiddenExpr})`] : []),
        ];
        const extraAttrs =
          ddKey && hasAttr(n, "ngbDropdownToggle") ? [{ name: "__opensTemplate", value: ddKey }] : [];
        const children = convert((n["children"] as unknown[]) ?? [], []);
        dropdownHost = outerHost;
        out.push({
          kind: "element",
          name: String(n["name"]),
          line: lineOf(n),
          insertAt: insertOffset(n),
          attributes: [
            ...((n["attributes"] as Raw[]) ?? []).map((a) => ({
              name: String(a["name"]),
              value: typeof a["value"] === "string" ? a["value"] : "",
            })),
            ...extraAttrs,
          ],
          inputs: ((n["inputs"] as Raw[]) ?? []).map((a) => {
            collectPipes(textOf(a["value"]));
            return {
              name: String(a["name"]),
              source: textOf(a["value"]) || null,
            };
          }),
          outputs: ((n["outputs"] as Raw[]) ?? []).map((a) => ({
            name: String(a["name"]),
            source: textOf(a["handler"]) || null,
          })),
          children,
          structural: ownStructural,
        });
        continue;
      }

      if (isBoundText(n)) {
        const v = n["value"];
        const bound = typeof v !== "string";
        const value = bound ? textOf(v) : String(v);
        if (bound) collectPipes(value);
        if (value.trim()) out.push({ kind: "text", value, bound, line: lineOf(n) });
      }
    }
    return out;
  };

  const nodes = convert((parsed["nodes"] as unknown[]) ?? [], []);
  return { nodes, errors, pipes: [...pipes] };
}
