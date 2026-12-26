/**
 * React UI producer — JSX elements and react-router routes.
 *
 * MOVED, NOT WRITTEN. Every method here came out of `scan.ts` unchanged in
 * Phase 0 of the Angular automation plan; the only edit was mechanical,
 * rewriting the fifteen shared-scanner references to `this.svc.*`. The proof
 * that nothing else changed is the golden-master test: a React app's
 * `graphContentHash` is byte-identical across the move, which it cannot be if a
 * single emitted fact differs.
 *
 * That discipline matters more than it looks. This extractor carries rules
 * learned from real defects — why error copy is bucketed before loading copy,
 * why a label box is cleared after an input consumes it, why a name-from-content
 * fallback is ordered the way it is. Rewriting it "more cleanly" while porting
 * would have quietly dropped some of them, and nothing downstream would have
 * said so.
 *
 * Its sibling `ui.angular.ts` is deliberately a structural mirror of this file
 * — same method order, same names, same emit site — so the two can be read side
 * by side and a missing rule is visible as a missing method.
 */

import ts from "typescript";
import {
  GUARD_COMPONENTS,
  INPUT_TYPES,
  INTERACTIVE,
  NAME_FROM_CONTENT,
  NON_INTERACTIVE_KINDS,
  contentRoleOf,
  type Descriptor,
} from "./registry.js";
import type { AccessibleName, ComponentNode, ContentRow, ElementAttrs, ElementNode, RouteNode } from "./types.js";
import type {
  ComponentDecl,
  Ctx,
  FileExports,
  ScanServices,
  UiProducer,
} from "./ui-producer.js";
import { modifiersOf, type Stack } from "./scan.js";

/** Tailwind/utility class strings masquerading as text — never a user-facing name. */
const CLASS_TOKENS =
  /(^|\s)(flex|grid|block|inline|hidden|absolute|relative|fixed|sticky|rounded|border|shadow|transition|cursor-|overflow-|whitespace-|truncate|(p|m|w|h|gap|space|text|bg|font|leading|tracking|top|left|right|bottom|z|min|max|opacity|ring|outline|divide|col|row)-[\w./[\]]+|(hover|focus|active|disabled|group|peer|sm|md|lg|xl):)/;

function isClassNameish(s: string) {
  return CLASS_TOKENS.test(s);
}

/** Conditions that read as "a request is in flight", so their true-branch is the busy label. */
const BUSY_CONDITION =
  /submit|saving|sending|loading|checking|pending|busy|verif|creating|updating|deleting|fetching|process/i;

/**
 * `cond ? "Saving..." : "Save"` names a closed set of two literals, only one of
 * which a test can click: the busy label exists only while a request is in
 * flight. Prefer the branch without a trailing ellipsis, else read the
 * condition, else keep the true-branch (the historic choice).
 * Returns null for anything that is not a two-literal ternary.
 */
function restingBranch(e: ts.Node): { resting: string; busy: string } | null {
  if (!ts.isConditionalExpression(e)) return null;
  const lit = (n: ts.Node): string | null =>
    ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : null;
  const t = lit(e.whenTrue);
  const f = lit(e.whenFalse);
  if (t === null || f === null) return null;
  const ellipsis = (s: string) => /(\.\.\.|…)\s*$/.test(s);
  if (ellipsis(t) !== ellipsis(f))
    return ellipsis(t) ? { resting: f, busy: t } : { resting: t, busy: f };
  if (BUSY_CONDITION.test(e.condition.getText())) return { resting: f, busy: t };
  return { resting: t, busy: f };
}


export class ReactUiProducer implements UiProducer {
  readonly stack: Stack = "react";
  /** Headings / alerts / status per component (C3 / G4), attached in `finalize`. */
  private content = new Map<string, ContentRow[]>();

  /** Element ordinal, unique within a scan. Used only by buildElement. */
  private elCounter = 0;

  constructor(private svc: ScanServices) {}

  // -- components -----------------------------------------------------------

  componentsIn(
    stmt: ts.Statement,
    sf: ts.SourceFile,
    fileExports: FileExports,
  ): ComponentDecl[] {
    const out: ComponentDecl[] = [];
    const mods = modifiersOf(stmt);
    const hasExportMod = !!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const hasDefaultMod = !!mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

    /** Inline modifiers first, then the separate-statement forms. */
    const exportKindOf = (name: string): ComponentDecl["exportKind"] => {
      if (hasExportMod && hasDefaultMod) return "default";
      if (hasExportMod) return "named";
      if (fileExports.defaultName === name) return "default";
      if (fileExports.named.has(name)) return "named";
      return "none";
    };
    const hasJsx = (n: ts.Node): boolean => {
      let found = false;
      const w = (x: ts.Node) => {
        if (found) return;
        if (
          ts.isJsxElement(x) ||
          ts.isJsxSelfClosingElement(x) ||
          ts.isJsxFragment(x)
        )
          found = true;
        else ts.forEachChild(x, w);
      };
      w(n);
      return found;
    };

    if (ts.isFunctionDeclaration(stmt) && stmt.name && hasJsx(stmt)) {
      const kind = exportKindOf(stmt.name.text);
      out.push({ name: stmt.name.text, node: stmt, isDefault: kind === "default", exportKind: kind });
    }
    if (ts.isVariableStatement(stmt))
      for (const d of stmt.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          /^[A-Z]/.test(d.name.text) &&
          hasJsx(d.initializer)
        ) {
          const kind = exportKindOf(d.name.text);
          out.push({ name: d.name.text, node: d.initializer, isDefault: kind === "default", exportKind: kind });
        }
    return out;
  }

  // -- JSX element handling -------------------------------------------------

  handleJsx(
    node: ts.JsxElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
    file: string,
    ctx: Ctx,
  ): Ctx {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const tag = opening.tagName.getText(sf);
    const attrs = this.attrs(opening, sf);
    const desc = this.describe(tag, attrs);

    // transient copy (loading / empty / error) a test must wait on
    this.captureUiText(node, ctx.componentId);

    // child-component usage edge + overlay-open bookkeeping
    if (/^[A-Z]/.test(tag)) this.svc.noteChildComponent(tag, file, ctx, opening, sf);

    const childCtx: Ctx = {
      ...ctx,
      labelBox: { value: null },
      scopeChain:
        desc?.container && desc.role
          ? [...ctx.scopeChain, desc.role]
          : ctx.scopeChain,
      portal: ctx.portal || !!desc?.portal,
      behindOverlay: ctx.behindOverlay || !!desc?.behindOverlay,
      formFieldName:
        /^(FormField|Controller)$/.test(tag) && attrs.name && !attrs.name.startsWith("{")
          ? attrs.name
          : ctx.formFieldName,
    };

    // C3 / G4 — headings, alerts, status copy. Recorded BEFORE the
    // non-interactive early return below, which is exactly where they used to
    // be dropped: a presentational component had no oracle at all.
    const contentRole = contentRoleOf(tag, attrs.explicitRole, attrs.className ?? "");
    if (contentRole && ts.isJsxElement(node)) {
      const t = this.staticText(node, sf);
      const rows = this.content.get(ctx.componentId) ?? [];
      rows.push({
        ...contentRole,
        name: t.value && !t.dynamic ? t.value : null,
        tag,
        line: this.svc.lineOf(sf, node),
        gates: [...ctx.gates],
        dynamic: t.dynamic || !t.value,
        ...(t.expression ? { expression: t.expression } : {}),
      });
      this.content.set(ctx.componentId, rows);
    }

    if (!desc) return childCtx;

    // remember label text for the next input in the same container
    if (desc.kind === "label") {
      const t = this.staticText(node, sf);
      if (t.value) ctx.labelBox.value = t.value;
    }

    if (!desc.actions.length || NON_INTERACTIVE_KINDS.has(desc.kind))
      return childCtx;

    const el = this.buildElement(node, opening, sf, file, ctx, tag, attrs, desc);
    this.svc.nodes.push(el);
    this.svc.elementsByComponent.get(ctx.componentId)?.push(el);
    this.svc.edges.push({
      id: `e${this.svc.edges.length}`,
      type: "CONTAINS",
      from: ctx.componentId,
      to: el.id,
    });
    return childCtx;
  }

  /** Direct literal children only — cheap, and enough to catch status copy. */
  private captureUiText(node: ts.Node, componentId: string) {
    if (!ts.isJsxElement(node)) return;
    const bucket =
      this.svc.uiTexts.get(componentId) ??
      this.svc.uiTexts.set(componentId, { loading: [], empty: [], error: [] }).get(componentId)!;
    for (const c of node.children) {
      if (!ts.isJsxText(c)) continue;
      const t = c.text.trim().replace(/\s+/g, " ");
      if (!t || t.length > 80) continue;
      // Error is tested FIRST: "Error loading reports" is an error oracle, not
      // transient loading copy — bucketing it as loading makes a test wait for
      // permanent text to disappear (guaranteed timeout).
      if (/failed|error|unable to|invalid/i.test(t)) {
        if (!bucket.error.includes(t)) bucket.error.push(t);
      } else if (/^no .+(found|yet|available)|empty|nothing to/i.test(t)) {
        if (!bucket.empty.includes(t)) bucket.empty.push(t);
      } else if (
        // Transient copy either LEADS with the verb ("Loading roles...") or
        // trails an ellipsis — "Avg. Processing Time (sec)" is a permanent
        // header and must never become a settle-wait.
        /^(loading|searching|please wait|processing|saving|submitting)\b/i.test(t) ||
        /(\.\.\.|…)$/.test(t)
      ) {
        if (!bucket.loading.includes(t)) bucket.loading.push(t);
      }
    }
  }

  private describe(tag: string, attrs: ElementAttrs): Descriptor | null {
    const base = INTERACTIVE[tag];
    if (!base) return null;
    if ((tag === "input" || tag === "Input") && attrs.type) {
      const refine = INPUT_TYPES[attrs.type];
      if (refine) return { ...base, ...refine } as Descriptor;
    }
    if ((tag === "input" || tag === "Input") && !attrs.type)
      return { ...base, ...INPUT_TYPES.text } as Descriptor;
    return base;
  }

  private buildElement(
    node: ts.Node,
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
    file: string,
    ctx: Ctx,
    tag: string,
    attrs: ElementAttrs,
    desc: Descriptor,
  ): ElementNode {
    const rel = this.svc.rel(file);
    const line = this.svc.lineOf(sf, opening);
    const id = `element:${this.svc.opts.appName}:${rel}:${line}:${tag}:${this.elCounter++}`;
    const handlers = this.handlers(opening, sf);
    const text = ts.isJsxElement(node)
      ? this.staticText(node, sf)
      : { value: null, dynamic: false, expression: undefined as string | undefined };

    const role = attrs.explicitRole ?? desc.role;
    const name = this.accessibleName(attrs, text, ctx.labelBox.value, role);
    if (name.nearbyLabel && !attrs.id && !attrs.htmlFor && !attrs.ariaLabel)
      this.svc.diagnostics.push({
        level: "info",
        code: "LABEL_NOT_ASSOCIATED",
        message: `<${tag}> at ${rel}:${line} sits under the visible label "${name.nearbyLabel}" but has no id/htmlFor pairing — page.getByLabel() cannot reach it. Add htmlFor+id, or fall back to getByPlaceholder.`,
        file: rel,
        line,
      });
    if (desc.kind !== "label" && /input|textarea|password|select-trigger/.test(desc.kind))
      ctx.labelBox.value = null;

    const effects = this.svc.handlerEffects(handlers, file, sf, opening);
    const bodies = this.svc.handlerBodies(handlers, file, sf);
    const debounce = /setTimeout\([\s\S]*?,\s*(\d{2,5})\s*\)/.exec(bodies);

    return {
      id,
      type: "element",
      label: `${tag}${name.value ? `[${name.value}]` : ""}`,
      app: this.svc.opts.appName,
      file: rel,
      line,
      component: ctx.componentId,
      tag,
      kind: desc.kind,
      role,
      actions: desc.actions,
      name,
      attrs,
      handlers,
      states: this.states(opening, sf),
      visibility: {
        gates: ctx.gates,
        repeated: ctx.repeated,
        iterVar: ctx.iterVar,
        behindOverlay: ctx.behindOverlay || !!desc.behindOverlay,
      },
      scope: {
        chain: ctx.scopeChain,
        portal: ctx.portal || !!desc.portal,
        container: null, // filled in postprocess
      },
      validation: this.svc.validationFor(attrs, name, file, ctx),
      locators: [], // filled in postprocess
      ambiguity: { duplicates: [], strictModeRisk: false },
      fragility: { score: 0, reasons: [] },
      effects,
      hints: {
        needsTestId: false,
        suggestedTestId: null,
        debounceMs: debounce ? Number(debounce[1]) : null,
        routes: [],
        preconditionPath: [],
        preconditionSteps: [],
        preconditionRefs: [],
        settleOn: [],
        assertOn: { empty: [], error: [] },
      },
    };
  }

  // -- attribute extraction -------------------------------------------------

  private attrs(
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
  ): ElementAttrs {
    const out: ElementAttrs = {};
    for (const p of opening.attributes.properties) {
      if (!ts.isJsxAttribute(p) || !p.name) continue;
      const key = p.name.getText(sf);
      const val = this.attrValue(p, sf);
      if (val === null) continue;
      switch (key) {
        case "data-testid":
        case "data-test-id":
          out.testId = val;
          break;
        case "id":
          out.id = val;
          break;
        case "placeholder":
          out.placeholder = val;
          break;
        case "aria-label":
          out.ariaLabel = val;
          break;
        case "aria-labelledby":
          out.ariaLabelledBy = val;
          break;
        case "role":
          out.explicitRole = val;
          break;
        case "type":
          out.type = val;
          break;
        case "name":
          out.name = val;
          break;
        case "htmlFor":
        case "for":
          out.htmlFor = val;
          break;
        case "title":
          out.title = val;
          break;
        case "alt":
          out.alt = val;
          break;
        case "href":
          out.href = val;
          break;
        case "to":
          out.to = val;
          break;
        case "accept":
          out.accept = val;
          break;
        case "className":
          out.className = val;
          break;
      }
    }
    return out;
  }

  /** Literal value of an attribute, or its expression text prefixed with `{}`. */
  private attrValue(attr: ts.JsxAttribute, sf: ts.SourceFile): string | null {
    if (!attr.initializer) return "true";
    if (ts.isStringLiteral(attr.initializer)) return attr.initializer.text;
    if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
      const e = attr.initializer.expression;
      if (ts.isStringLiteral(e)) return e.text;
      if (ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
      return `{${this.svc.clean(e.getText(sf))}}`;
    }
    return null;
  }

  private handlers(
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    for (const p of opening.attributes.properties) {
      if (!ts.isJsxAttribute(p) || !p.name) continue;
      const key = p.name.getText(sf);
      if (!/^on[A-Z]/.test(key)) continue;
      if (p.initializer && ts.isJsxExpression(p.initializer) && p.initializer.expression)
        out[key] = this.svc.clean(p.initializer.expression.getText(sf));
    }
    return out;
  }

  private states(
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
  ) {
    const out: ElementNode["states"] = {};
    for (const p of opening.attributes.properties) {
      if (!ts.isJsxAttribute(p) || !p.name) continue;
      const key = p.name.getText(sf);
      const raw =
        p.initializer && ts.isJsxExpression(p.initializer) && p.initializer.expression
          ? this.svc.clean(p.initializer.expression.getText(sf))
          : p.initializer && ts.isStringLiteral(p.initializer)
            ? p.initializer.text
            : "true";
      if (key === "disabled") out.disabledWhen = raw;
      if (key === "readOnly") out.readOnlyWhen = raw;
      if (key === "checked" || key === "defaultChecked") out.checkedWhen = raw;
      if (key === "required") out.requiredWhen = raw;
    }
    return out;
  }

  /** Literal text of a JSX element's children (the accessible name source). */
  private staticText(node: ts.Node, sf: ts.SourceFile) {
    const parts: string[] = [];
    const alternates: string[] = [];
    let dynamic = false;
    let expression: string | undefined;
    const children = ts.isJsxElement(node) ? node.children : [];
    for (const c of children) {
      if (ts.isJsxText(c)) {
        // Collapse internal newlines/indentation — a name with a raw `\r\n`
        // inside it becomes a syntactically broken locator string downstream.
        const t = c.text.replace(/\s+/g, " ").trim();
        if (t) parts.push(t);
      } else if (ts.isJsxExpression(c) && c.expression) {
        const e = c.expression;
        if (ts.isStringLiteral(e)) parts.push(e.text);
        else {
          expression = this.svc.clean(e.getText(sf));
          const pair = restingBranch(e);
          if (pair) {
            parts.push(pair.resting);
            alternates.push(pair.busy);
          } else {
            dynamic = true;
            // Pull the first literal out of a simple expression. Anything
            // containing nested JSX or a .map() is a subtree whose literals are
            // className strings, not this element's name.
            if (!/[<]|\.map\(/.test(expression)) {
              const lit = /["'`]([^"'`{}\n]{2,60})["'`]/.exec(expression);
              if (lit && !isClassNameish(lit[1])) parts.push(lit[1]);
            }
          }
        }
      } else if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) {
        const inner = this.staticText(c, sf);
        if (inner.value) parts.push(inner.value);
        if (inner.dynamic) dynamic = true;
        if (inner.alternates?.length) alternates.push(...inner.alternates);
      }
    }
    return {
      value: parts.join(" ").trim() || null,
      dynamic,
      expression,
      alternates: alternates.length ? alternates : undefined,
    };
  }

  private accessibleName(
    attrs: ElementAttrs,
    // `alternates` was missing here while being both produced (above) and read
    // by postprocess's resting-state note — the value flowed through correctly
    // at runtime and only the annotation was wrong, so tsx never complained.
    text: { value: string | null; dynamic: boolean; expression?: string; alternates?: string[] },
    nearbyLabel: string | null,
    role: string | null,
  ): AccessibleName {
    const dyn = (v?: string) => !!v && v.startsWith("{");
    const keep = (n: AccessibleName): AccessibleName => ({
      ...n,
      nearbyLabel: nearbyLabel ?? undefined,
    });

    if (attrs.ariaLabel)
      return keep({
        value: dyn(attrs.ariaLabel) ? null : attrs.ariaLabel,
        source: "aria-label",
        dynamic: dyn(attrs.ariaLabel),
        expression: attrs.ariaLabel,
      });
    if (attrs.ariaLabelledBy)
      return keep({
        value: null,
        source: "aria-labelledby",
        dynamic: true,
        expression: attrs.ariaLabelledBy,
      });
    // Only roles that take their name from contents may use descendant text —
    // otherwise a <form> would be "named" by every string inside it.
    if (text.value && role && NAME_FROM_CONTENT.has(role))
      return keep({
        value: text.value,
        source: "text",
        dynamic: text.dynamic,
        expression: text.expression,
        alternates: text.alternates,
      });
    if (attrs.alt)
      return keep({
        value: dyn(attrs.alt) ? null : attrs.alt,
        source: "alt",
        dynamic: dyn(attrs.alt),
        expression: dyn(attrs.alt) ? attrs.alt : undefined,
      });
    if (attrs.title)
      return keep({
        value: dyn(attrs.title) ? null : attrs.title,
        source: "title",
        dynamic: dyn(attrs.title),
        expression: dyn(attrs.title) ? attrs.title : undefined,
      });
    if (attrs.placeholder)
      return keep({
        value: dyn(attrs.placeholder) ? null : attrs.placeholder,
        source: "placeholder",
        dynamic: dyn(attrs.placeholder),
        expression: attrs.placeholder,
      });
    if (nearbyLabel)
      return { value: nearbyLabel, source: "label", dynamic: false, nearbyLabel };
    return { value: null, source: null, dynamic: false };
  }

  // -- routes ---------------------------------------------------------------

  scanRoutes(file: string) {
    const rel = this.svc.rel(file);
    if (!/App\.tsx$|routes?\.tsx$|Routes\.tsx$/i.test(rel)) return;
    const sf = this.svc.parse(file);
    if (!sf) return;

    // Nested <Route> paths are relative to their parent (react-router v6):
    // <Route path="/analytics"><Route path="end-user-activity"/></Route> is
    // /analytics/end-user-activity, never /end-user-activity — and never the
    // old bug's separator-less concatenation.
    const joinPaths = (parent: string, child: string) =>
      `${parent.replace(/\/$/, "")}/${child.replace(/^\//, "")}`.replace(/\/{2,}/g, "/");

    const walk = (node: ts.Node, parentPath: string) => {
      let nextParent = parentPath;
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        if (opening.tagName.getText(sf) === "Route") {
          const attrs = this.attrs(opening, sf);
          const pathAttr = attrs.to ?? this.rawAttr(opening, sf, "path");
          const isIndex = this.rawAttr(opening, sf, "index") !== null;
          if (pathAttr && /[{}]/.test(pathAttr)) {
            // `path={routes.home}` — composing a literal URL from it is a lie.
            this.svc.diagnostics.push({
              level: "warn",
              code: "ROUTE_DYNAMIC_PATH",
              message: `Route path is a runtime expression (${pathAttr}) — route skipped; resolve it statically or add it to the route file as a literal.`,
              file: rel,
              line: this.svc.lineOf(sf, opening),
            });
          } else if (pathAttr) {
            const composed = pathAttr.startsWith("/")
              ? pathAttr
              : joinPaths(parentPath || "/", pathAttr);
            this.addRoute(composed, opening, sf, file);
            nextParent = composed;
          } else if (isIndex) {
            // Index route renders at the parent's own path.
            if (parentPath) this.addRoute(parentPath, opening, sf, file);
          }
          // Pathless layout routes pass the parent path through untouched.
        }
      }
      ts.forEachChild(node, (c) => walk(c, nextParent));
    };
    walk(sf, "");
  }

  private rawAttr(
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
    key: string,
  ) {
    for (const p of opening.attributes.properties)
      if (ts.isJsxAttribute(p) && p.name?.getText(sf) === key)
        return this.attrValue(p, sf);
    return null;
  }

  private addRoute(
    routePath: string,
    opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    sf: ts.SourceFile,
    file: string,
  ) {
    const elementAttr = opening.attributes.properties.find(
      (p) => ts.isJsxAttribute(p) && p.name?.getText(sf) === "element",
    ) as ts.JsxAttribute | undefined;

    const guards: string[] = [];
    let component: string | null = null;
    let permission: string | null = null;

    if (elementAttr?.initializer && ts.isJsxExpression(elementAttr.initializer)) {
      const w = (n: ts.Node) => {
        if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
          const op = ts.isJsxElement(n) ? n.openingElement : n;
          const tag = op.tagName.getText(sf);
          if (GUARD_COMPONENTS.has(tag)) {
            guards.push(tag);
            permission ??= this.rawAttr(op, sf, "permission");
          } else if (/^[A-Z]/.test(tag) && !component) component = tag;
        }
        ts.forEachChild(n, w);
      };
      w(elementAttr.initializer);
    }

    const params = [...routePath.matchAll(/:(\w+)/g)].map((m) => m[1]);
    // Basename joins with an explicit separator — `/admin` + `bulk-idv` must
    // be `/admin/bulk-idv`, never `/adminbulk-idv`.
    const urlPath =
      `${this.svc.opts.basename ?? ""}/${routePath.replace(/^\//, "")}`
        .replace(/\/{2,}/g, "/")
        .replace(/(.)\/$/, "$1") || "/";
    const id = `route:${this.svc.opts.appName}:${routePath}`;
    if (this.svc.nodes.some((n) => n.id === id)) return;

    const route: RouteNode = {
      id,
      type: "route",
      label: routePath,
      app: this.svc.opts.appName,
      file: this.svc.rel(file),
      line: this.svc.lineOf(sf, opening),
      path: routePath,
      urlPath,
      params,
      guards,
      componentName: component,
    };
    this.svc.nodes.push(route);

    for (const g of guards) {
      const gid = `guard:${g}${permission ? `:${permission}` : ""}`;
      if (!this.svc.nodes.some((n) => n.id === gid)) {
        const gn: GuardNode = {
          id: gid,
          type: "guard",
          label: permission ? `${g}(${permission})` : g,
          app: this.svc.opts.appName,
          guard: g,
          permission,
        };
        this.svc.nodes.push(gn);
      }
      this.svc.edges.push({
        id: `e${this.svc.edges.length}`,
        type: "GUARDED_BY",
        from: id,
        to: gid,
      });
    }

    if (component) {
      const target = [...this.svc.componentByKey.values()].find(
        (c) => c.name === component,
      );
      if (target)
        this.svc.edges.push({
          id: `e${this.svc.edges.length}`,
          type: "ROUTE_RENDERS",
          from: id,
          to: target.id,
        });
      else
        this.svc.diagnostics.push({
          level: "info",
          code: "ROUTE_COMPONENT_UNRESOLVED",
          message: `Route ${routePath} renders <${component}> which was not found in scanned sources.`,
          file: this.svc.rel(file),
        });
    }
  }

  /**
   * React overlay linking runs after every file has been walked, because an
   * opener and the overlay it opens are routinely in different components.
   * Left on the scanner for now: whether Angular's overlays (CDK, 83
   * `<mat-select>`) want the same pass is a Phase 5 question, and guessing at
   * it here would be designing for a stack that has no elements yet.
   */
  finalize(): void {
    this.svc.linkOverlays();
    for (const n of this.svc.nodes) {
      if (n.type !== "component") continue;
      const rows = this.content.get(n.id);
      if (rows?.length) (n as ComponentNode).content = rows;
    }
  }
}
