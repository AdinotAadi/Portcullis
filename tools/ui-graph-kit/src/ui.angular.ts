/**
 * Angular UI producer — elements from `.html` templates.
 *
 * WHAT THIS REPLACED
 * ------------------
 * Before Phase 1 the Angular graph ran through the React producer, which walks
 * JSX. An Angular project has none, so the walk found nothing real — but it did
 * find seventeen "elements", every one of them HTML assembled as a string inside
 * a `.ts` file by an ag-Grid cell renderer:
 *
 *     label: "button[' + temp.translate.instant(\"HOME.Modify\") + \"]"
 *
 * Against ~1,633 interactive elements actually present in the reference app's
 * 195 templates, the graph reported seventeen ghosts: roughly 1% of the surface,
 * and the wrong 1%.
 *
 * A MIRROR OF `ui.react.ts`, DELIBERATELY
 * ---------------------------------------
 * The method order and names here match `ui.react.ts` — `componentsIn`,
 * `handleElement` (React: `handleJsx`), `captureUiText`, `describe`,
 * `buildElement`, `attrs`, `handlers`, `states`, `staticText`,
 * `accessibleName`, `scanRoutes`, `finalize`. Read side by side, a rule present
 * in one and missing from the other shows up as a missing method rather than as
 * a silent behavioural gap.
 *
 * That matters because the React extractor encodes rules learned from real
 * defects — why error copy is bucketed before loading copy, why a label box is
 * cleared once an input consumes it, why a name-from-content fallback is ordered
 * the way it is. Every one of those had to be answered again here rather than
 * redesigned away. Where an answer genuinely differs, the method says why.
 *
 * WHAT IS NOT HERE YET
 * --------------------
 *  - **Routes** (Phase 3). `scanRoutes` still emits nothing and says so.
 *  - **i18n labels** (Phase 4). `{{ 'HOME.Modify' | translate }}` is currently a
 *    *dynamic* name, not the string "Modify". That is honest — the label lives in
 *    `assets/i18n/en.json`, which this producer does not read yet — but it means
 *    no name-based locator is usable until Phase 4 lands.
 *  - **Material and ag-Grid** (Phase 5). `<mat-select>` is not in `INTERACTIVE`,
 *    so it is skipped rather than half-modelled, and grid membership is not
 *    marked.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { INPUT_TYPES, INTERACTIVE, NAME_FROM_CONTENT, NON_INTERACTIVE_KINDS, contentRoleOf, type Descriptor } from "./registry.js";
import type {
  AccessibleName,
  ElementAttrs,
  ElementNode,
  ComponentNode,
  ContentRow,
  ElementStates,
  GuardNode,
  PropSpec,
  RouteNode,
} from "./types.js";
import type {
  ComponentDecl,
  Ctx,
  FileExports,
  ScanServices,
  UiProducer,
} from "./ui-producer.js";
import { decoratorsOf, modifiersOf, type Stack } from "./scan.js";
import { parseNgTemplate, type NgElement, type NgNode } from "./ng-template.js";
import { loadCatalogue, resolveI18n, type Catalogue } from "./ng-i18n.js";
import { GRID_HOSTS, NG_INTERACTIVE } from "./ng-widgets.js";

/** DOM events that make a non-semantic tag something a user operates (G11). `keydown.enter` included. */
const DOM_EVENTS = /^(click|dblclick|keydown|keyup|keypress|mousedown|mouseup|change|input|submit)(\.|$)/;
import {
  joinPath,
  resolveLazyRoutingFile,
  routeTablesIn,
  type RawRoute,
  type RouteTable,
} from "./ng-routes.js";

/**
 * How a child component is reached from its parent.
 *
 * The distinction is the whole point of the edge. A tester handed
 * "CreateSecretComponent is on /secrets" walks to /secrets and finds nothing,
 * because the form is behind a button. Saying WHICH of the three it is turns a
 * URL into a route to the screen.
 */
export type NgReach =
  | { kind: "always" }
  /** `*ngIf` on the tag or on any wrapper, expression verbatim. */
  | { kind: "conditional"; condition: string }
  /** Opened through a dialog service; `action` is the method that opens it. */
  | { kind: "action"; action: string };

/** One place a component uses another, recorded during the walk. */
interface NgChildUse {
  /** Component id of the template (or class) doing the using. */
  host: string;
  /** A selector for a template usage, a class NAME for a dialog open. */
  ref: string;
  by: "selector" | "class";
  reach: NgReach;
  file: string;
  line: number;
  /** the host tag's `(output)="…"` bindings — how the parent reacts to the child */
  outputs?: { name: string; source: string | null }[];
  /** every gate on the host tag, including `ngTemplate:#ref` */
  gates?: string[];
}

/**
 * Dialog services whose `.open(SomeComponent)` renders a component.
 *
 * Matched by the DECLARED TYPE of the receiver, never by its name. `this.x.open(Y)`
 * is far too common a shape to claim as a dialog on spelling alone — a
 * `MatMenuTrigger`, an accordion and half the wrapper services in a large app
 * all have an `open`. A receiver whose type is not one of these is left alone.
 */
const DIALOG_SERVICE_TYPES = new Set([
  "MatDialog",
  "NgbModal",
  "DialogService",
]);

/** Angular's own wrappers. They carry a dash but never name a component. */
const NG_PSEUDO_TAGS = new Set(["ng-container", "ng-template", "ng-content"]);

/**
 * The `*ngIf` chain guarding an element, as a reach.
 *
 * Nested conditions are joined with `&&` because that is what they mean: an
 * element inside two `*ngIf`s is visible only when both hold. The expressions
 * are kept VERBATIM — a tester needs the app's own words to find the control
 * that satisfies them, and a normalised paraphrase would not match anything
 * they can search for.
 */
function reachFromGates(gates: string[]): NgReach {
  const conditions = gates
    .map((g) => g.slice(g.indexOf(":") + 1).trim())
    .filter(Boolean);
  return conditions.length
    ? { kind: "conditional", condition: [...new Set(conditions)].join(" && ") }
    : { kind: "always" };
}

/**
 * An icon-font child: `<i class="icon-file">`, `<span class="pi pi-plus">`,
 * `<em class="fa fa-cog">`, `<mat-icon>`. Its glyph is CSS generated content,
 * which counts toward the parent's accessible name.
 */
const ICON_CLASS = /(^|\s)(icon(-[\w-]+)?|pi(-[\w-]+)?|fa[srlb]?(-[\w-]+)?|material-icons[\w-]*|glyphicon[\w-]*|bi(-[\w-]+)?)(\s|$)/;
function hasIconChild(node: NgElement): boolean {
  for (const c of node.children) {
    if (c.kind !== "element") continue;
    if (c.name === "mat-icon") return true;
    const cls = c.attributes.find((a) => a.name === "class")?.value ?? "";
    const hasText = c.children.some((x) => x.kind === "text" && x.value.trim());
    if (!hasText && ICON_CLASS.test(cls)) return true;
    if (["span", "i", "em"].includes(c.name) && hasIconChild(c)) return true;
  }
  return false;
}

/** A child element (not an icon glyph) that renders text — static or `{{ }}` — into the name. */
function hasTextChildElement(node: NgElement): boolean {
  for (const c of node.children) {
    if (c.kind !== "element" || c.name === "mat-icon") continue;
    if (c.children.some((x) => x.kind === "text" && x.value.trim())) return true;
    if (hasTextChildElement(c)) return true;
  }
  return false;
}

/** A literal translate key: `'X.Y' | translate`. */
const TRANSLATE_KEY = /['"]([A-Za-z0-9_.-]+)['"]\s*\|\s*translate/;

/** Name sources read from one attribute — the attribute whose translate key the name carries. */
const ATTR_NAME_SOURCES: Partial<Record<string, string>> = {
  placeholder: "placeholder",
  "aria-label": "aria-label",
  title: "title",
};

/** The literal translate key an attribute is bound to: `[placeholder]="'K' | translate"` or `placeholder="{{ 'K' | translate }}"`. */
function attrI18nKey(node: NgElement, attr: string): string | null {
  const bound = node.inputs.find((i) => i.name.replace(/^attr\./, "") === attr)?.source;
  const plain = node.attributes.find((a) => a.name.replace(/^attr\./, "") === attr)?.value;
  return TRANSLATE_KEY.exec(bound ?? "")?.[1] ?? TRANSLATE_KEY.exec(plain ?? "")?.[1] ?? null;
}

/** A descendant the accessibility tree leaves out of a name: `aria-hidden="true"`, `hidden`, `<mat-icon>`. */
function hiddenFromName(node: NgElement): boolean {
  if (node.name === "mat-icon") return true;
  return node.attributes.some((a) => (a.name === "aria-hidden" && a.value.trim() === "true") || a.name === "hidden");
}

/**
 * A custom element host — an Angular component (`app-*`) or a library widget
 * (`p-accordionTab`). Custom element names carry a hyphen; native HTML ones never do.
 */
const isCustomHost = (node: NgElement): boolean => node.name.includes("-");

/** The longest name-from-content recorded; longer ones end in an ellipsis. */
const NAME_CAP = 120;

/** `(click)` -> `onClick`, so downstream code keyed on React's names still reads. */
const handlerKey = (event: string): string =>
  "on" + event.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : "")).replace(/^./, (c) => c.toUpperCase());

/** Template attribute -> the `ElementAttrs` field it fills. */
const ATTR_MAP: Record<string, keyof ElementAttrs> = {
  "data-testid": "testId",
  "data-test-id": "testId",
  id: "id",
  placeholder: "placeholder",
  "aria-label": "ariaLabel",
  "aria-labelledby": "ariaLabelledBy",
  role: "explicitRole",
  type: "type",
  name: "name",
  for: "htmlFor",
  title: "title",
  alt: "alt",
  href: "href",
  routerLink: "to",
  accept: "accept",
  class: "className",
};

/** A static `id="…"`, never a bound or interpolated one. */
function staticId(node: NgElement): string | null {
  const a = node.attributes.find((x) => x.name === "id");
  if (!a || !a.value || /[{}]/.test(a.value)) return null;
  return a.value;
}

/**
 * The innermost id-bearing ancestor, as a Playwright expression.
 *
 * Innermost rather than outermost because the point is to narrow: scoping a
 * duplicated dropdown to the page shell it shares with every other dropdown
 * would leave it exactly as ambiguous as before.
 */
function nearestContainer(ids: string[] | undefined): string | null {
  const id = ids?.[ids.length - 1];
  return id ? `page.locator('#${id}')` : null;
}

export class AngularUiProducer implements UiProducer {
  readonly stack: Stack = "angular";

  private elCounter = 0;
  private templatesRead = 0;
  /**
   * Element selector (`app-confirm`) → component id, and the tags each
   * component's template uses. Resolved in `finalize`, because a parent's
   * template is routinely walked before its child's decorator is read. The
   * Angular graph had NO `RENDERS` edges at all — so a child reachable only
   * through its parent's template counted as unreachable (G14), and component
   * coverage could not attribute a parent's test to its children.
   */
  private selectors = new Map<string, string>();
  private usedTags = new Map<string, Set<string>>();
  /** Headings / alerts / status per component (C3 / G4), attached in `finalize`. */
  private content = new Map<string, ContentRow[]>();
  private templatesMissing: string[] = [];

  /**
   * Interactions on tags `INTERACTIVE` does not list — `(click)` on a
   * `<div>`, `<span>` or `<i>`.
   *
   * Counted rather than estimated. A grep puts at least a hundred of these in
   * the reference app, but most tags span several lines so a text count
   * undercounts by an unknown margin — which is how the "217 live HTTP calls"
   * figure (N31) came to be wrong. The walk already visits every node, so it
   * can report the exact number instead of guessing at it.
   */
  private unmodelledInteractions = 0;
  private unmodelledTags = new Map<string, number>();
  /** Non-semantic tags modelled as `clickable` elements (G11). */
  private clickables = 0;
  /**
   * ag-Grid column definitions per component (G10): header label (or its
   * translation key), field, and a cell-renderer component when one is named.
   */
  private gridColumns = new Map<string, { header: string | null; key: string | null; field: string | null; renderer: string | null }[]>();
  private gridHeadersEmitted = 0;
  /** Class-field option arrays per component (G12): field name → options. */
  private optionFields = new Map<string, Map<string, { label: string | null; value: string | null }[]>>();
  /** Custom-`@Output()` bindings on component hosts — not user gestures (G11). */
  private componentOutputs = 0;

  /** Every `RouterModule.forRoot/forChild` found, keyed by the file it is in. */
  private routeTables = new Map<string, RouteTable[]>();
  /** Lazy specifiers that could not be followed — declared, never dropped. */
  private unresolvedLazy: string[] = [];
  /** `redirectTo` URLs, resolved once the whole tree is composed. */
  private pendingRedirects: { from: string; to: string }[] = [];
  /** Paths that are an expression rather than a literal. */
  private computedPaths: string[] = [];

  /** ngx-translate catalogue, loaded once on first use. */
  private catalogue: Catalogue | null = null;
  private catalogueFiles: string[] = [];
  private catalogueConflicts: string[] = [];
  /** Keys a template asks for that the English bundle does not define. */
  private missingKeys = new Set<string>();
  /** Names that stayed dynamic because the KEY itself is computed. */
  private dynamicKeys = 0;

  /** Grids seen in a template. Counted during the walk, because a grid has no
   *  actions and is therefore never EMITTED as an element — so counting
   *  emitted nodes reported zero grids in an app with dozens. */
  private gridHosts = 0;

  /**
   * `app-create-secret` -> the id of the component declaring that selector.
   *
   * Built during the walk and read in `finalize`, for the same reason the route
   * tables are: a template routinely names a component whose file this pass has
   * not opened yet, so resolving at the point of use would depend on scan order.
   */
  private selectorOwner = new Map<string, string>();
  /** Every child-component usage seen, resolved once every selector is known. */
  private childUses: NgChildUse[] = [];
  /** componentId -> pipe names its template uses. */
  readonly templatePipes = new Map<string, string[]>();

  constructor(private svc: ScanServices) {}

  // -- components -------------------------------------------------------------

  /**
   * A class carrying `@Component`.
   *
   * React asks "does this declaration's body contain JSX"; Angular asks "is this
   * class decorated". Both questions identify the same thing — a unit that
   * renders — and neither producer needs to know the other exists.
   */
  componentsIn(stmt: ts.Statement, sf: ts.SourceFile, fileExports: FileExports): ComponentDecl[] {
    if (!ts.isClassDeclaration(stmt) || !stmt.name) return [];
    if (!this.decoratorArg(stmt, "Component", sf)) return [];

    const name = stmt.name.text;
    const mods = modifiersOf(stmt);
    const hasExport = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const hasDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    const exportKind: ComponentDecl["exportKind"] =
      hasExport && hasDefault
        ? "default"
        : hasExport
          ? "named"
          : fileExports.defaultName === name
            ? "default"
            : fileExports.named.has(name)
              ? "named"
              : "none";

    return [
      {
        name,
        node: stmt,
        isDefault: exportKind === "default",
        exportKind,
        // Angular's props are `@Input()`s, not a destructuring pattern. Answered
        // here rather than left to React's reader, which would return `[]` — and
        // an empty list is a claim, not a shrug.
        props: this.inputNames(stmt, sf),
        propSpecs: this.inputSpecs(stmt, sf),
        outputs: this.outputNames(stmt, sf),
        // What `TestBed.providers` must contain. Read from the constructor
        // rather than from imports: the import graph says which files this
        // one mentions, and a test needs to know which SERVICES it asks the
        // injector for. Those are different questions and only the second
        // one has an answer a TestBed can act on (N33).
        injects: this.injectedTypes(stmt, sf),
      },
    ];
  }

  /**
   * Parse this component's template.
   *
   * React never implements this hook: its elements arrive through `handleJsx`
   * during the TypeScript walk. Angular's never can, because the DOM is in a
   * different file that the walk does not open.
   */
  onComponent(componentId: string, decl: ComponentDecl, sf: ts.SourceFile, file: string, ctx: Ctx): void {
    const cls = decl.node as ts.ClassDeclaration;
    const meta = this.decoratorArg(cls, "Component", sf);
    if (!meta) return;

    // Both of these run BEFORE the template early-returns below. A dialog body
    // frequently has no template of its own worth parsing, and a component with
    // an unresolvable templateUrl still owns its selector — bailing first would
    // make those components invisible to every parent that uses them.
    //
    // Element selectors only (`app-x`, `app-x, app-y`). An attribute selector
    // (`[appFoo]`) names a directive-like host and renders nothing of its own.
    for (const s of (this.metaString(meta, "selector", sf) ?? "").split(",")) {
      const tag = s.trim();
      if (!/^[a-z][\w-]*$/.test(tag)) continue;
      this.selectors.set(tag, componentId);
      if (!this.selectorOwner.has(tag)) this.selectorOwner.set(tag, componentId);
    }
    this.noteDialogOpens(cls, sf, componentId, file);

    const inline = this.metaString(meta, "template", sf);
    const url = this.metaString(meta, "templateUrl", sf);

    let source: string | null = inline;
    let templateName = this.svc.rel(file);
    if (source === null && url) {
      const abs = path.resolve(path.dirname(file), url);
      templateName = this.svc.rel(abs);
      try {
        source = fs.readFileSync(abs, "utf8");
      } catch {
        // A templateUrl that does not resolve is a declared gap, not a silent
        // component with no elements — those two look identical downstream.
        this.templatesMissing.push(`${this.svc.rel(file)} -> ${url}`);
        return;
      }
    }
    if (source === null) return; // neither `template` nor `templateUrl`

    const cols = this.columnDefsOf(cls, sf);
    if (cols.length) this.gridColumns.set(componentId, cols);
    const lists = this.optionFieldsOf(cls, sf);
    if (lists.size) this.optionFields.set(componentId, lists);

    const parsed = parseNgTemplate(String(this.svc.opts.root), source, templateName);
    this.templatesRead++;
    for (const e of parsed.errors)
      this.svc.diagnostics.push({
        level: "warn",
        code: "NG_TEMPLATE_PARSE",
        message: `${templateName}: ${e}`,
        file: templateName,
        line: null,
      });

    if (parsed.pipes.length) this.templatePipes.set(componentId, parsed.pipes);
    if (parsed.pipes.length) {
      const node = this.svc.nodes.find((n) => n.id === componentId);
      if (node) (node as { templatePipes?: string[] }).templatePipes = parsed.pipes;
    }
    this.walk(parsed.nodes, componentId, templateName, ctx);
  }

  // -- element handling -------------------------------------------------------

  private walk(nodes: NgNode[], componentId: string, templateFile: string, ctx: Ctx): void {
    for (const n of nodes) {
      if (n.kind !== "element") continue;
      if (n.name.includes("-")) {
        const set = this.usedTags.get(componentId) ?? new Set<string>();
        set.add(n.name);
        this.usedTags.set(componentId, set);
      }
      const childCtx = this.handleElement(n, componentId, templateFile, ctx);
      this.walk(n.children, componentId, templateFile, childCtx);
    }
  }

  /** Mirrors `ui.react.ts`'s `handleJsx`, beat for beat. */
  private handleElement(node: NgElement, componentId: string, templateFile: string, ctx: Ctx): Ctx {
    if (GRID_HOSTS.has(node.name)) this.gridHosts++;
    if (node.name === "ag-grid-angular") this.emitGridHeaders(node, componentId, templateFile, ctx);
    const attrs = this.attrs(node);
    // A plain tag with a `(click)` handler — `<div class="branch-row"
    // (click)="openBranch(env, b)">` — is the only way into some views. It has
    // no role, so it is modelled as a role-less clickable: its locator falls
    // back to text or a testid, and ng-effects can use it as an opener.
    const clickable =
      !node.name.includes("-") && node.outputs.some((o) => o.name === "click")
        ? ({ kind: "clickable", role: null, actions: ["click"] } as Descriptor)
        : null;
    const desc = this.describe(node.name, attrs) ?? clickable;

    this.captureUiText(node, componentId);

    const childCtx: Ctx = {
      ...ctx,
      labelBox: { value: null },
      // `*ngFor` is Angular's repeat. React reads `.map()` in the walk; the
      // structural directive says the same thing more plainly.
      repeated: ctx.repeated || node.structural.some((s) => s.startsWith("ngFor")),
      // A grid host makes EVERY descendant virtualised, however deep. Carried
      // on the context rather than checked at the leaf, because a cell
      // renderer three levels down has no way to know it is in a grid.
      scopeChain: GRID_HOSTS.has(node.name) ? [...ctx.scopeChain, node.name] : ctx.scopeChain,
      // An ancestor carrying a STATIC id is the only boundary this stack can
      // offer that is itself unambiguous. A bare `form` or `section` is not:
      // scoping to one would trade an ambiguous leaf for an ambiguous root.
      ancestorIds: staticId(node) ? [...(ctx.ancestorIds ?? []), staticId(node)!] : ctx.ancestorIds,
      iterVar: ctx.iterVar,
      gates: [...ctx.gates, ...node.structural.filter((s) => s.startsWith("ngIf") || s.startsWith("ngTemplate:"))],
    };

    // A custom tag MAY name another component. Recorded unresolved and matched
    // against the real selector map in `finalize` — a tag is never assumed to
    // be a component because it has a dash in it, which would make every
    // `<mat-card>` and `<p-table>` a phantom child. `childCtx.gates` is the
    // right list: it already carries every enclosing `*ngIf` plus this tag's
    // own, which is exactly the condition a tester has to satisfy to see it.
    if (node.name.includes("-") && !NG_PSEUDO_TAGS.has(node.name))
      this.childUses.push({
        host: componentId,
        ref: node.name,
        by: "selector",
        reach: reachFromGates(childCtx.gates),
        file: templateFile,
        line: node.line,
        outputs: node.outputs.map((o) => ({ name: o.name, source: o.source })),
        gates: childCtx.gates,
      });
    // C3 / G4 — headings, alerts, validation messages. Recorded before the
    // non-interactive early return, with i18n-resolved text, under the gates
    // of the element itself (a `<mat-error *ngIf="…errors?.required">`).
    const contentRole = contentRoleOf(node.name, attrs.explicitRole, attrs.className ?? "");
    if (contentRole) {
      const t = this.staticText(node);
      let keyText = "";
      for (const c of node.children) if (c.kind === "text" && c.bound) keyText ||= c.value;
      const i18nKey = /['"]([A-Za-z0-9_.-]+)['"]\s*\|\s*translate/.exec(keyText)?.[1];
      const rows = this.content.get(componentId) ?? [];
      rows.push({
        ...contentRole,
        name: t.value && !t.dynamic ? t.value : null,
        tag: node.name,
        line: node.line,
        gates: [...childCtx.gates],
        dynamic: t.dynamic || !t.value,
        ...(t.expression ? { expression: t.expression } : {}),
        ...(i18nKey ? { i18nKey } : {}),
      });
      this.content.set(componentId, rows);
    }

    if (!desc) {
      // G11 — a non-semantic tag (`<div>`, `<span>`, an `<app-*>` host) that
      // handles a DOM gesture IS something a user clicks. It becomes a
      // `clickable` element: no implicit role, so its locator is its text or a
      // test id, and its effects come from the same class-method resolver as
      // any button (G5). Custom `@Output()`s (`(saved)`, `(selectionChange)`)
      // are not gestures — they are counted apart, not as unmodelled clicks.
      const dom = node.outputs.filter((o) => DOM_EVENTS.test(o.name));
      if (dom.length) {
        const clickDesc: Descriptor = { kind: "clickable", role: null, actions: ["click"] };
        const el = this.buildElement(node, componentId, templateFile, ctx, attrs, clickDesc);
        this.svc.nodes.push(el);
        this.svc.elementsByComponent.get(componentId)?.push(el);
        this.svc.edges.push({ id: `e${this.svc.edges.length}`, type: "CONTAINS", from: componentId, to: el.id });
        this.clickables++;
      } else if (node.outputs.length) this.componentOutputs++;
      return childCtx;
    }

    if (desc.kind === "label") {
      const t = this.staticText(node);
      if (t.value) ctx.labelBox.value = t.value;
    }

    if (!desc.actions.length || NON_INTERACTIVE_KINDS.has(desc.kind)) return childCtx;

    const el = this.buildElement(node, componentId, templateFile, ctx, attrs, desc);
    this.svc.nodes.push(el);
    this.svc.elementsByComponent.get(componentId)?.push(el);
    this.svc.edges.push({
      id: `e${this.svc.edges.length}`,
      type: "CONTAINS",
      from: componentId,
      to: el.id,
    });
    return childCtx;
  }

  /**
   * Transient copy a test must wait on.
   *
   * Same three buckets and the same ORDER as React's: error is tested first,
   * because "Error loading reports" is an error oracle rather than transient
   * loading copy, and bucketing it as loading makes a test wait for permanent
   * text to disappear — a guaranteed timeout. That ordering is the rule; it was
   * not rediscovered here, it was carried across.
   */
  private captureUiText(node: NgElement, componentId: string): void {
    const bucket =
      this.svc.uiTexts.get(componentId) ??
      this.svc.uiTexts.set(componentId, { loading: [], empty: [], error: [] }).get(componentId)!;
    // An error HOST (mat-error, p-message, .invalid-feedback, or anything
    // gated on `.errors`) holds error copy whatever its wording (G3).
    const errorHost =
      /^(mat-error|p-message|p-inlinemessage)$/.test(node.name) ||
      /\b(invalid-feedback|error-message|text-danger)\b/.test(this.attrs(node).className ?? "") ||
      node.structural.some((s) => /\.errors\b|hasError\(/.test(s));
    for (const c of node.children) {
      if (c.kind !== "text") continue;
      // F2 — bound text used to be skipped outright, and on an app that
      // renders nearly every string through `| translate` that dropped
      // nearly every error, empty and loading message. A literal key resolves
      // to fixed copy; only a computed key stays out.
      const raw = c.bound ? this.i18n(c.value).value : c.value;
      if (!raw) continue;
      const t = raw.trim().replace(/\s+/g, " ");
      // Copy with no letters is decoration, not copy — the required-field `*`
      // inside a `.text-danger` span is the common case (1,715 websm elements).
      if (!t || t.length > 80 || !/\p{L}/u.test(t)) continue;
      if (errorHost || /failed|error|unable to|invalid/i.test(t)) {
        if (!bucket.error.includes(t)) bucket.error.push(t);
      } else if (/^no .+(found|yet|available)|empty|nothing to/i.test(t)) {
        if (!bucket.empty.includes(t)) bucket.empty.push(t);
      } else if (
        /^(loading|searching|please wait|processing|saving|submitting)\b/i.test(t) ||
        /(\.\.\.|…)$/.test(t)
      ) {
        if (!bucket.loading.includes(t)) bucket.loading.push(t);
      }
    }
  }

  /** Identical to React's, and shared on purpose: `INTERACTIVE` is keyed by HTML tag. */
  /**
   * Angular's widget table first, then the shared HTML one.
   *
   * Order matters: a library tag like `p-dropdown` never appears in
   * `INTERACTIVE`, and a plain `<button>` never appears in `NG_INTERACTIVE`,
   * so the two sets are disjoint — but stating the precedence means a future
   * entry that overlaps resolves to the stack-specific answer rather than to
   * whichever table happened to be consulted first.
   */
  private describe(tag: string, attrs: ElementAttrs): Descriptor | null {
    const base = NG_INTERACTIVE[tag] ?? INTERACTIVE[tag];
    if (!base) return null;
    if (tag === "input" && attrs.type) {
      const refine = INPUT_TYPES[attrs.type];
      if (refine) return { ...base, ...refine } as Descriptor;
    }
    if (tag === "input" && !attrs.type) return { ...base, ...INPUT_TYPES.text } as Descriptor;
    return base;
  }

  private buildElement(
    node: NgElement,
    componentId: string,
    templateFile: string,
    ctx: Ctx,
    attrs: ElementAttrs,
    desc: Descriptor,
  ): ElementNode {
    const id = `element:${this.svc.opts.appName}:${templateFile}:${node.line}:${node.name}:${this.elCounter++}`;
    const handlers = this.handlers(node);
    const text = this.staticText(node);
    // An `<a>` with no href/routerLink is not a link to the browser: it has no
    // accessible role, so `getByRole('link', …)` never matches `<a (click)>`.
    const plainAnchor = node.name === "a" && !attrs.href && !attrs.to;
    const role = attrs.explicitRole ?? (plainAnchor ? null : desc.role);
    const name = this.accessibleName(attrs, text, ctx.labelBox.value, role);
    // A text-named control that also holds an icon-font child renders its
    // glyph into the accessible name (`" Projects"`), so flag it for locators.
    if (name.source === "text" && hasIconChild(node)) name.iconDecorated = true;
    // `My Projects <span>({{ count }})</span>`: the child's text is part of the rendered
    // accessible name ("My Projects (8)"), so an exact "My Projects" never matched on QA.
    if (name.source === "text" && hasTextChildElement(node)) name.continues = true;
    // C6 — carry the key a resolved text name came from.
    if (name.source === "text" && !name.dynamic) {
      let bound = "";
      for (const c of node.children) if (c.kind === "text" && c.bound) bound ||= c.value;
      const key = /['"]([A-Za-z0-9_.-]+)['"]\s*\|\s*translate/.exec(bound)?.[1];
      if (key) name.i18nKey = key;
    }
    // accname "name from content": every descendant's text is in the name, not
    // only the element's own text nodes. `Review requests <span>{{ n }}</span>`
    // was stated as the static "Review requests"; its real name is "Review requests 0".
    //
    // NATIVE elements only. A custom host (`p-accordionTab`, any `app-*`) renders
    // its own template; what sits between its tags is projected BODY, and it named
    // an accordion tab with the text of every field inside it. At most its
    // `<ng-template pTemplate="header">` may name it; otherwise it keeps the name
    // it had before.
    if (role && NAME_FROM_CONTENT.has(role)) {
      if (!isCustomHost(node)) {
        if (hasTextChildElement(node)) name.content = this.contentText(node.children);
      } else {
        const header = node.children.filter((c) => c.slot === "header");
        if (header.length) name.content = this.contentText(header);
      }
    }
    // C6 for attribute-sourced names: `[placeholder]="'X.Hint' | translate"`
    // resolved to English but dropped its key, so a TestBed with a bare
    // `TranslateModule.forRoot()` rendered the key and the row failed.
    if (!name.i18nKey && name.source && ATTR_NAME_SOURCES[name.source]) {
      const key = attrI18nKey(node, ATTR_NAME_SOURCES[name.source]!);
      if (key) name.i18nKey = key;
    }

    if (name.nearbyLabel && !attrs.id && !attrs.htmlFor && !attrs.ariaLabel)
      this.svc.diagnostics.push({
        level: "info",
        code: "LABEL_NOT_ASSOCIATED",
        message: `<${node.name}> at ${templateFile}:${node.line} sits under the visible label "${name.nearbyLabel}" but has no id/for pairing — page.getByLabel() cannot reach it. Add for+id, or fall back to getByPlaceholder.`,
        file: templateFile,
        line: node.line,
      });
    if (desc.kind !== "label" && /input|textarea|password|select-trigger/.test(desc.kind))
      ctx.labelBox.value = null;

    return {
      id,
      type: "element",
      label: `${node.name}${name.value ? `[${name.value}]` : ""}`,
      app: String(this.svc.opts.appName),
      file: templateFile,
      line: node.line,
      component: componentId,
      tag: node.name,
      kind: desc.kind,
      role,
      actions: desc.actions,
      name,
      attrs,
      handlers,
      states: this.states(node),
      visibility: {
        // The tag's OWN structural directives count too: `<input *ngIf="editing">`
        // is absent in view mode, and reading only the parent's gates put it on
        // screen there.
        gates: [...ctx.gates, ...node.structural.filter((s) => s.startsWith("ngIf") || s.startsWith("ngTemplate:"))],
        repeated: ctx.repeated || node.structural.some((s) => s.startsWith("ngFor")),
        iterVar: ctx.iterVar,
        behindOverlay: ctx.behindOverlay || !!desc.behindOverlay,
      },
      scope: {
        chain: ctx.scopeChain,
        portal: ctx.portal || !!desc.portal,
        // Nearest id-bearing ancestor, as a locator.
        //
        // NOT applied to portalled content: a PrimeNG or Material popup
        // renders on <body>, outside every ancestor here, so scoping it to
        // one would find nothing at all -- strictly worse than matching
        // several.
        container:
          ctx.portal || desc.portal
            ? null
            : nearestContainer(ctx.ancestorIds),
      },
      // Handler EFFECTS start empty here and are filled by the scanner's
      // `linkApis` pass once every class is indexed: an Angular `(click)="save()"`
      // names a method on the component class, which `resolveNgHandlers`
      // follows through injected members to the service that issues the
      // request (G5). Navigation, toasts and dialog opens come from the same
      // resolved bodies.
      validation: [],
      // G12 — `[options]="statuses"` bound to a class-field literal.
      ...((): { options?: { label: string | null; value: string | null }[] } => {
        const src = node.inputs.find((i) => i.name === "options")?.source?.trim();
        const list = src && /^[A-Za-z_$][\w$]*$/.test(src) ? this.optionFields.get(componentId)?.get(src) : undefined;
        return list ? { options: list } : {};
      })(),
      locators: [], // filled in postprocess
      ambiguity: { duplicates: [], strictModeRisk: false },
      fragility: { score: 0, reasons: [] },
      effects: { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: false },
      hints: {
        needsTestId: false,
        suggestedTestId: null,
        debounceMs: null,
        routes: [],
        preconditionPath: [],
        preconditionSteps: [],
        preconditionRefs: [],
        settleOn: [],
        assertOn: { empty: [], error: [] },
        // An ngbDropdownToggle opens its dropdown menu (ng-template.ts `dropdownMenu@L<n>` gate).
        ...(node.attributes.find((a) => a.name === "__opensTemplate")
          ? { opensTemplate: node.attributes.find((a) => a.name === "__opensTemplate")!.value }
          : {}),
      },
    };
  }

  // -- attribute extraction ---------------------------------------------------

  /**
   * A whitespace-only attribute is not a value.
   *
   * `placeholder=" "` is a layout trick — it stops a floating label from
   * collapsing — and it is not text any user reads. Taken literally it became
   * an accessible name, and the producer emitted the same
   * placeholder locator for **90 different inputs on one form**. A locator
   * that matches ninety elements is not a weak locator, it is a wrong one.
   */
  private static blank(v: string | undefined): boolean {
    return v === undefined || v.trim().length === 0;
  }

  private attrs(node: NgElement): ElementAttrs {
    const out: ElementAttrs = {};
    for (const a of node.attributes) {
      // `attr.data-testid="x"` is the bound-attribute spelling of a static one.
      const key = ATTR_MAP[a.name.replace(/^attr\./, "")];
      if (key && typeof out[key] === "undefined") {
        const v = /\{\{/.test(a.value) ? (this.i18n(a.value).value ?? a.value) : a.value;
        if (!AngularUiProducer.blank(v)) (out as Record<string, unknown>)[key] = v;
      }
    }
    // A bound attribute has a value only at runtime. Recorded as an expression in
    // braces, matching how React's extractor marks a dynamic JSX attribute, so
    // postprocess's locator ranking treats the two identically.
    for (const b of node.inputs) {
      const key = ATTR_MAP[b.name.replace(/^attr\./, "")];
      if (key && typeof out[key] === "undefined") {
        // A bound attribute whose expression is a translate pipe is a literal
        // in disguise; anything else is genuinely runtime-only.
        const lit = b.source ? this.i18n(b.source).value : null;
        (out as Record<string, unknown>)[key] = lit ?? `{${b.source ?? "?"}}`;
      }
    }
    if (node.attributes.some((a) => a.name === "multiple")) out.multiple = true;
    // A role bound at runtime (`[attr.role]="x ? 'button' : null"`) is not a
    // role the graph can state; leaving the braced expression here made it the
    // element's role and a locator's `getByRole('{…}')`. Unknown → implicit role.
    if (out.explicitRole?.startsWith("{")) delete out.explicitRole;
    return out;
  }

  private handlers(node: NgElement): Record<string, string> {
    const out: Record<string, string> = {};
    for (const o of node.outputs) out[handlerKey(o.name)] = o.source ?? "";
    return out;
  }

  private states(node: NgElement): ElementStates {
    const out: ElementStates = {};
    const bound = (n: string) => node.inputs.find((i) => i.name === n)?.source ?? undefined;
    const flat = (n: string) => (node.attributes.some((a) => a.name === n) ? "true" : undefined);
    out.disabledWhen = bound("disabled") ?? flat("disabled");
    out.readOnlyWhen = bound("readonly") ?? flat("readonly");
    out.checkedWhen = bound("checked") ?? flat("checked");
    out.requiredWhen = bound("required") ?? flat("required");
    for (const k of Object.keys(out))
      if (out[k as keyof ElementStates] === undefined) delete out[k as keyof ElementStates];
    return out;
  }

  /**
   * Literal text children only.
   *
   * `{{ 'HOME.Save' | translate }}` is reported as DYNAMIC rather than as the
   * string "Save", because until Phase 4 reads `assets/i18n/en.json` this
   * producer genuinely does not know the label. Emitting the key as if it were
   * the visible text would put `HOME.Save` into a locator that then fails at
   * runtime for a reason no one could see from the packet.
   */
  /**
   * Resolve an interpolation against the app's English bundle.
   *
   * Loaded lazily and once: a project with no bundle should cost nothing, and
   * re-reading a 343-string JSON file per element would be absurd.
   */
  private i18n(expr: string): { value: string | null; dynamic: boolean } {
    if (this.catalogue === null) {
      const bundle = (this.svc.opts as { i18nBundle?: string | null }).i18nBundle ?? null;
      const loaded = loadCatalogue(String(this.svc.opts.root), bundle);
      this.catalogue = loaded.catalogue;
      this.catalogueFiles = loaded.files;
      this.catalogueConflicts = loaded.conflicts;
    }
    const r = resolveI18n(expr, this.catalogue);
    for (const k of r.missing) this.missingKeys.add(k);
    if (r.dynamic) this.dynamicKeys++;
    return { value: r.value, dynamic: r.dynamic || r.value === null };
  }

  private staticText(node: NgElement): { value: string | null; dynamic: boolean; expression?: string; alternates?: string[] } {
    const parts: string[] = [];
    const alternates: string[] = [];
    let dynamic = false;
    let expression: string | undefined;
    for (const c of node.children) {
      if (c.kind !== "text") continue;
      if (c.bound) {
        // `{{ 'HOME.Save' | translate }}` is not dynamic in any sense a test
        // cares about — the string is fixed at build time, it is just kept
        // somewhere the template does not show. Resolve it and treat the
        // result as literal text; only a computed KEY stays dynamic.
        const r = this.i18n(c.value);
        if (r.value !== null) parts.push(r.value);
        else {
          // A closed literal set — `{{ saving ? 'Saving...' : 'Modify' }}`, either
          // branch possibly a translate key. React records the RESTING branch
          // (the else, the one a test can address before acting) and keeps the
          // other as an alternate; Angular reported the whole thing as dynamic.
          const closed = this.closedSet(c.value);
          if (closed) {
            parts.push(closed.resting);
            alternates.push(...closed.alternates);
            expression ??= c.value;
          } else {
            dynamic = true;
            expression ??= c.value;
          }
        }
      } else if (c.value.trim()) parts.push(c.value.trim());
    }
    const value = parts.join(" ").replace(/\s+/g, " ").trim();
    return { value: value || null, dynamic, expression, ...(alternates.length ? { alternates } : {}) };
  }

  /**
   * The name from content (accname): the text of EVERY descendant, in document
   * order. A literal, or a translate pipe on a literal key, is a stated fact;
   * any other interpolation — or text under a structural condition (`*ngIf`,
   * `[hidden]`) — makes the whole name dynamic, because no single static
   * string matches it in every fixture state.
   *
   * A nested custom host is not read: what sits between its tags is projected
   * content it may or may not render. The result is capped at `NAME_CAP`
   * characters so a §9 entry stays readable.
   */
  private contentText(nodes: NgNode[]): NonNullable<AccessibleName["content"]> {
    const parts: string[] = [];
    let dynamic = false;
    let expression: string | undefined;
    let i18nKey: string | undefined;
    const runtime = (src: string) => {
      dynamic = true;
      expression ??= src;
    };
    const walk = (kids: NgNode[], gate: string | null): void => {
      for (const c of kids) {
        if (c.kind === "text") {
          let t: string | null = null;
          if (!c.bound) t = c.value.trim() || null;
          else {
            const r = this.i18n(c.value);
            if (r.value === null) {
              runtime(c.value.trim());
              continue;
            }
            t = r.value;
            i18nKey ??= TRANSLATE_KEY.exec(c.value)?.[1];
          }
          if (!t) continue;
          parts.push(t);
          if (gate) runtime(gate);
          continue;
        }
        if (hiddenFromName(c) || isCustomHost(c)) continue;
        const own = c.structural.length ? `*${c.structural.join(" && ")}` : null;
        walk(c.children, gate ?? own);
      }
    };
    walk(nodes, null);
    const full = parts.join(" ").replace(/\s+/g, " ").trim();
    const value = !full ? null : full.length > NAME_CAP ? `${full.slice(0, NAME_CAP - 1).trimEnd()}…` : full;
    return { value, dynamic, ...(expression ? { expression } : {}), ...(i18nKey ? { i18nKey } : {}) };
  }

  private accessibleName(
    attrs: ElementAttrs,
    text: { value: string | null; dynamic: boolean; expression?: string; alternates?: string[] },
    nearbyLabel: string | null,
    _role: string | null,
  ): AccessibleName {
    const dyn = (v: string | undefined) => !!v && v.startsWith("{");
    if (text.value && !dyn(text.value))
      return {
        value: text.value,
        source: "text",
        dynamic: false,
        ...(text.alternates?.length ? { alternates: text.alternates, expression: text.expression } : {}),
      };
    if (attrs.ariaLabel && !dyn(attrs.ariaLabel))
      return { value: attrs.ariaLabel, source: "aria-label", dynamic: false };
    if (attrs.ariaLabelledBy)
      return { value: attrs.ariaLabelledBy, source: "aria-labelledby", dynamic: false };
    if (attrs.title && !dyn(attrs.title))
      return { value: attrs.title, source: "title", dynamic: false };
    if (attrs.placeholder && !dyn(attrs.placeholder))
      return { value: attrs.placeholder, source: "placeholder", dynamic: false };
    if (nearbyLabel) return { value: nearbyLabel, source: "label", dynamic: false, nearbyLabel };
    if (text.dynamic)
      return { value: null, source: null, dynamic: true, expression: text.expression };
    return { value: null, source: null, dynamic: false };
  }

  // -- child components -------------------------------------------------------

  /**
   * `this.dialog.open(CreateSecretComponent)` — a component rendered from
   * TypeScript rather than from a template.
   *
   * Without this, a screen opened by a dialog has no edge to the component that
   * opens it, so it inherits no route and reads as dead code. The whole
   * create/edit surface of a typical admin app is behind one of these.
   *
   * The receiver is matched by DECLARED TYPE (see `DIALOG_SERVICE_TYPES`), taken
   * from the constructor's parameter properties and the class's own fields. A
   * call whose receiver is not typed as a dialog service is left alone rather
   * than guessed at.
   */
  private noteDialogOpens(
    cls: ts.ClassDeclaration,
    sf: ts.SourceFile,
    componentId: string,
    file: string,
  ): void {
    const dialogFields = new Set<string>();
    const typeNameOf = (t: ts.TypeNode | undefined): string | null =>
      t && ts.isTypeReferenceNode(t) ? t.typeName.getText(sf).split(".").pop()! : null;

    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && m.name && DIALOG_SERVICE_TYPES.has(typeNameOf(m.type) ?? ""))
        dialogFields.add(m.name.getText(sf));
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const p of m.parameters)
        if (ts.isIdentifier(p.name) && DIALOG_SERVICE_TYPES.has(typeNameOf(p.type) ?? ""))
          dialogFields.add(p.name.text);
    }
    // ag-Grid cell renderers are wired in column definitions, not templates:
    // `{ cellRenderer: RootActionsCellComponent }`. The grid's component
    // renders them, so their row actions inherit its page, routes and gates —
    // without this edge a Generate / Revoke row button had no route at all.
    // Also the registry form: `frameworkComponents: { RootActionsCell:
    // RootActionsCellComponent }` with `cellRenderer: "RootActionsCell"`.
    const inRegistry = (n: ts.PropertyAssignment): boolean => {
      const obj = n.parent;
      const owner = obj && ts.isObjectLiteralExpression(obj) ? obj.parent : undefined;
      const ownerName =
        owner && (ts.isPropertyAssignment(owner) || ts.isPropertyDeclaration(owner)) ? owner.name.getText(sf) : "";
      return /^(frameworkComponents|components)$/.test(ownerName);
    };
    const cellRefs = (n: ts.Node): void => {
      if (
        ts.isPropertyAssignment(n) &&
        ts.isIdentifier(n.initializer) &&
        (/^(cellRenderer|cellRendererFramework|cellEditor|cellEditorFramework|headerComponent|headerComponentFramework)$/.test(
          n.name.getText(sf),
        ) ||
          inRegistry(n))
      )
        this.childUses.push({
          host: componentId,
          ref: n.initializer.text,
          by: "class",
          reach: { kind: "always" },
          file: this.svc.rel(file),
          line: this.svc.lineOf(sf, n),
        });
      ts.forEachChild(n, cellRefs);
    };
    cellRefs(cls);

    if (!dialogFields.size) return;

    /** The method a call sits in — the action a tester has to trigger. */
    const enclosingMember = (n: ts.Node): string | null => {
      for (let p: ts.Node | undefined = n; p; p = p.parent) {
        if ((ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name)
          return p.name.getText(sf);
      }
      return null;
    };

    const visit = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === "open"
      ) {
        // `this.dialog` -> "dialog"; a bare `dialog` -> "dialog".
        const recv = n.expression.expression;
        const recvName = ts.isPropertyAccessExpression(recv)
          ? recv.name.text
          : ts.isIdentifier(recv)
            ? recv.text
            : null;
        const arg = n.arguments[0];
        if (recvName && dialogFields.has(recvName) && arg && ts.isIdentifier(arg))
          this.childUses.push({
            host: componentId,
            ref: arg.text,
            by: "class",
            reach: { kind: "action", action: enclosingMember(n) ?? "(opened in this component)" },
            file: this.svc.rel(file),
            line: this.svc.lineOf(sf, n),
          });
      }
      ts.forEachChild(n, visit);
    };
    visit(cls);
  }

  /**
   * Turn the recorded usages into RENDERS edges, now that every selector is known.
   *
   * This is what gives an unrouted component a URL. `postprocess`'s reachability
   * pass walks RENDERS from each route's own component, so one edge here lets a
   * child inherit its nearest routed ancestor's route — and an OPENS edge adds
   * the click a tester has to perform to get there.
   */
  private linkChildComponents(): void {
    const byName = new Map<string, string>();
    for (const c of this.svc.componentByKey.values())
      if (!byName.has(c.name)) byName.set(c.name, c.id);

    // One edge per (host, target, reach). A child used twice under the same
    // condition is one fact; used once plainly and once behind an `*ngIf` it is
    // two, and the reachability pass should see the unconditional one.
    const seen = new Set<string>();
    for (const u of this.childUses) {
      const to = u.by === "selector" ? this.selectorOwner.get(u.ref) : byName.get(u.ref);
      if (!to || to === u.host) continue; // unknown tag, or self-reference
      // Per usage, never deduped: two `<app-modal>`s in one template bind
      // `(modalResult)` to different handlers (delete project vs delete env).
      const bound = (u.outputs ?? []).filter((o) => o.source);
      if (u.by === "selector" && bound.length)
        this.svc.edges.push({
          id: `e${this.svc.edges.length}`,
          type: "BINDS_OUTPUTS",
          from: u.host,
          to,
          meta: { outputs: bound, gates: u.gates ?? [], file: u.file, line: u.line, ref: u.ref },
        });
      const key = `${u.host}|${to}|${u.reach.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);

      this.svc.edges.push({
        id: `e${this.svc.edges.length}`,
        type: "RENDERS",
        from: u.host,
        to,
        label:
          u.reach.kind === "conditional"
            ? `*ngIf="${u.reach.condition}"`
            : u.reach.kind === "action"
              ? `${u.reach.action}()`
              : undefined,
        meta: {
          reach: u.reach.kind,
          ...(u.reach.kind === "conditional" ? { condition: u.reach.condition } : {}),
          ...(u.reach.kind === "action" ? { action: u.reach.action } : {}),
          via: u.by,
          ref: u.ref,
          file: u.file,
          line: u.line,
        },
      });

      if (u.reach.kind === "action") this.linkDialogOpener(u, to);
    }
  }

  /**
   * The control that calls the opening method, as an OPENS edge.
   *
   * RENDERS alone tells the reachability pass the child belongs to the route;
   * OPENS is what makes it emit a `click <button>` precondition step, because
   * that pass reads the STEP off the element. Without this a dialog would be
   * reported as reachable at a URL with no hint that something must be pressed.
   *
   * Best effort by design: a dialog opened from a subscription or a guard has no
   * control to name, and inventing one would send a test at a button that does
   * not exist. The RENDERS edge still stands in that case.
   */
  private linkDialogOpener(u: NgChildUse, to: string): void {
    if (u.reach.kind !== "action") return;
    const action = u.reach.action;
    if (!/^[A-Za-z_$][\w$]*$/.test(action)) return;
    const word = new RegExp(`\\b${action}\\b`);
    for (const el of this.svc.elementsByComponent.get(u.host) ?? []) {
      if (!Object.values(el.handlers).some((h) => word.test(h))) continue;
      this.svc.edges.push({
        id: `e${this.svc.edges.length}`,
        type: "OPENS",
        from: el.id,
        to,
        meta: { action },
      });
      return; // one opener is a route to the screen; the rest are duplicates
    }
  }

  // -- routes -----------------------------------------------------------------

  /**
   * Collect, do not compose.
   *
   * A lazy child's routes live in a file this pass may not have reached yet,
   * so composing here would produce a URL that depends on scan order. Every
   * table is banked and the tree is assembled once, in `finalize`, when they
   * are all present.
   */
  scanRoutes(file: string): void {
    const sf = this.svc.parse(file);
    if (!sf) return;
    const tables = routeTablesIn(sf);
    if (tables.length) this.routeTables.set(file, tables);
  }

  /**
   * Walk the route tree, accumulating the URL prefix, and emit one RouteNode
   * per navigable path.
   *
   * `seen` is a cycle guard on FILES, not on paths: two feature modules that
   * lazily import each other would otherwise recurse until the stack gives
   * out. Guards accumulate down the tree because an `AuthGuard` on a parent
   * protects every child, and a packet that says a deep route is unguarded
   * because the guard is three levels up would send a test at a login wall.
   */
  private composeRoutes(
    routes: RawRoute[],
    prefix: string,
    guards: string[],
    file: string,
    seen: Set<string>,
  ): void {
    for (const r of routes) {
      if (r.path === null) {
        if (r.pathExpr) this.computedPaths.push(`${this.svc.rel(file)}:${r.line} path: ${r.pathExpr}`);
        continue;
      }
      const full = joinPath(prefix, r.path);
      const allGuards = [...guards, ...r.guards];

      // An empty-path redirect names the screen that actually renders at this
      // URL. `{ path: "", redirectTo: "list" }` alongside
      // `{ path: "list", component: ListComponent }` means navigating to the
      // parent lands on ListComponent — so without following it, the URL a
      // tester is given carries no component and the screen looks unreachable
      // even though the browser renders it.
      // A redirect names the screen a tester actually lands on, so the URL is
      // only useful once that is known. It CANNOT be resolved here: the target
      // is frequently a lazy sibling whose own component is not known until its
      // module has been composed, which may not have happened yet. Banked and
      // resolved after the whole tree is built, exactly like the route tables.
      //
      // `redirectTo` is relative to this route's PARENT, which is `prefix` —
      // not to the route itself.
      if (r.redirectTo && !r.component && !r.redirectTo.startsWith("{"))
        this.pendingRedirects.push({
          from: full,
          to: r.redirectTo.startsWith("/")
            ? r.redirectTo.replace(/\/+$/, "") || "/"
            : joinPath(prefix, r.redirectTo),
        });

      // A pure redirect is not a screen. It is recorded on the target's
      // behalf only insofar as it tells a reader the URL exists.
      if (r.component || r.children.length || r.lazyModule || r.redirectTo)
        this.emitRoute(full, r, allGuards, file);

      if (r.children.length) this.composeRoutes(r.children, full, allGuards, file, seen);

      if (r.lazyModule) {
        const target = resolveLazyRoutingFile(
          file,
          r.lazyModule,
          (from, spec) => this.svc.resolveImport(from, spec),
          (f) => this.svc.parse(f),
        );
        if (!target) {
          this.unresolvedLazy.push(`${this.svc.rel(file)}:${r.line} -> ${r.lazyModule}`);
          continue;
        }
        if (seen.has(target.file)) continue;
        seen.add(target.file);
        const sf = this.svc.parse(target.file);
        if (!sf) continue;
        for (const t of routeTablesIn(sf))
          this.composeRoutes(t.routes, full, allGuards, target.file, seen);
      }
    }
  }

  /**
   * Give every redirect the component of the URL it lands on.
   *
   * Run after the whole tree is composed, because a redirect routinely points
   * at a lazily-loaded sibling: `{ path: "secrets", redirectTo: "secret-vault" }`
   * can only be answered once `/secret-vault` has itself been resolved through
   * its module's empty-path child. Resolved at the point of declaration it
   * would see a componentless route and give up.
   *
   * Iterated, so a chain (`a -> b -> c`) settles. The loop is bounded rather
   * than followed by pointer: two routes that redirect to each other are a real
   * thing to write by accident, and this must not hang on one.
   */
  private resolveRedirects(): void {
    const routeAt = (urlPath: string): RouteNode | undefined =>
      this.svc.nodes.find(
        (n): n is RouteNode => n.type === "route" && (n as RouteNode).path === urlPath,
      );

    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (const { from, to } of this.pendingRedirects) {
        const src = routeAt(from);
        const dst = routeAt(to);
        if (!src || !dst || src.componentName || !dst.componentName) continue;
        src.componentName = dst.componentName;
        // The target's guards travel with it: they are what a tester meets on
        // arriving, and the redirect itself guards nothing.
        src.guards = [...new Set([...src.guards, ...dst.guards])];
        this.linkRouteComponent(src.id, dst.componentName, from, src.file ?? "", src.line ?? 0);
        changed = true;
      }
      if (!changed) break;
    }
  }

  private emitRoute(urlPath: string, r: RawRoute, guards: string[], file: string): void {
    const id = `route:${this.svc.opts.appName}:${urlPath}`;
    const existing = this.svc.nodes.find((n) => n.id === id) as RouteNode | undefined;
    if (existing) {
      // THE LAZY-ROUTE FIX.
      //
      // `{ path: "secrets", loadChildren: … }` emits `/secrets` with no
      // component, because the component is declared on the `{ path: "" }`
      // child inside the module that has not been opened yet. When the walk
      // reaches that child it composes to the SAME url — an empty segment
      // contributes nothing — so the old first-write-wins dedupe threw the
      // child away and, with it, the only statement of what `/secrets`
      // renders. The URL survived; the screen behind it did not, and every
      // element under it was reported unreachable.
      //
      // A route that already names a component keeps it: the first
      // declaration of a URL is the one that owns it, and this only ever
      // fills a blank.
      if (!existing.componentName && r.component) {
        existing.componentName = r.component;
        existing.guards = [...new Set([...existing.guards, ...guards])];
        this.linkRouteComponent(existing.id, r.component, urlPath, file, r.line);
      }
      return;
    }
    const withBase =
      `${(this.svc.opts.basename as string) ?? ""}/${urlPath.replace(/^\//, "")}`
        .replace(/\/{2,}/g, "/")
        .replace(/(.)\/$/, "$1") || "/";
    const route: RouteNode = {
      id,
      type: "route",
      label: urlPath,
      app: String(this.svc.opts.appName),
      file: this.svc.rel(file),
      line: r.line,
      path: urlPath,
      urlPath: withBase,
      params: [...urlPath.matchAll(/:(\w+)/g)].map((m) => m[1]),
      guards,
      componentName: r.component,
    };
    this.svc.nodes.push(route);

    // G27 — guard nodes and GUARDED_BY edges, as the React producer emits.
    // Without them every Angular route read as unguarded to the backlog, so
    // a denied-role row could never be written.
    for (const g of guards) {
      const gid = `guard:${g}${r.permission ? `:${r.permission}` : ""}`;
      if (!this.svc.nodes.some((n) => n.id === gid))
        this.svc.nodes.push({
          id: gid,
          type: "guard",
          label: r.permission ? `${g}(${r.permission})` : g,
          app: String(this.svc.opts.appName),
          guard: g,
          permission: r.permission,
        } as GuardNode);
      this.svc.edges.push({ id: `e${this.svc.edges.length}`, type: "GUARDED_BY", from: id, to: gid });
    }

    // ROUTE_RENDERS is what makes an element REACHABLE.
    //
    // Without it the graph has 98 routes and 2,237 elements and no link
    // between them, so `postprocess`'s reachability pass finds every element
    // unreachable and the backlog produces 141 targets and ZERO packets. The
    // nodes all existed; the one edge type that joins them did not, and
    // nothing upstream of the backlog noticed.
    if (!r.component) return;
    this.linkRouteComponent(id, r.component, urlPath, file, r.line);
  }

  /**
   * The ROUTE_RENDERS edge, and the diagnostic when the component cannot be
   * found.
   *
   * Split out because the lazy-route upgrade above needs exactly this and
   * nothing else — a second copy would be a second place for the edge and the
   * diagnostic to disagree about what "resolved" means.
   */
  private linkRouteComponent(
    routeId: string,
    componentName: string,
    urlPath: string,
    file: string,
    line: number,
  ): void {
    const target = [...this.svc.componentByKey.values()].find((c) => c.name === componentName);
    if (target)
      this.svc.edges.push({
        id: `e${this.svc.edges.length}`,
        type: "ROUTE_RENDERS",
        from: routeId,
        to: target.id,
      });
    else
      this.svc.diagnostics.push({
        level: "info",
        code: "ROUTE_COMPONENT_UNRESOLVED",
        message: `Route ${urlPath} renders ${componentName}, which was not found in scanned sources.`,
        file: this.svc.rel(file),
        line,
      });
  }

  // -- link passes ------------------------------------------------------------

  finalize(): void {
    for (const n of this.svc.nodes) {
      if (n.type !== "component") continue;
      const rows = this.content.get(n.id);
      if (rows?.length) (n as ComponentNode).content = rows;
    }

    // component -> component RENDERS, from the child tags each template uses.
    // A tag already recorded as a child usage gets its edge, with its reach
    // condition, from `linkChildComponents` below — one edge, not two.
    const usedAsChild = new Set(
      this.childUses.filter((u) => u.by === "selector").map((u) => `${u.host}|${u.ref}`),
    );
    for (const [parent, tags] of this.usedTags)
      for (const tag of [...tags].sort()) {
        if (usedAsChild.has(`${parent}|${tag}`)) continue;
        const child = this.selectors.get(tag);
        if (!child || child === parent) continue;
        this.svc.edges.push({ id: `e${this.svc.edges.length}`, type: "RENDERS", from: parent, to: child });
      }

    // Grid HOSTS, not grid contents.
    //
    // ag-Grid builds its rows from JavaScript, so a grid element has no
    // children in the template and nothing can inherit a grid marker. An
    // earlier version counted descendants and reported `0 element(s) sit
    // inside a virtualised grid`, which reads as "grids are handled and
    // happen to be empty" when it means "this scanner cannot see into a grid
    // at all". Counting the hosts states the second thing.

    const inOverlay = this.svc.nodes.filter(
      (n) => n.type === "element" && (n as ElementNode).scope.portal,
    ).length;
    if (this.gridHosts || inOverlay)
      this.svc.diagnostics.push({
        level: "info",
        code: "NG_WIDGET_SCOPE",
        message:
          `${inOverlay} element(s) render through an overlay attached to <body>, so their locators must be ` +
          `PAGE-scoped — a locator scoped to the component finds the trigger and never the popup. ` +
          `${this.gridHosts} grid(s) are present, and their ROWS ARE NOT IN THE GRAPH: ag-Grid and p-table build ` +
          `rows from JavaScript rather than from the template, and virtualise them, so no cell, row action ` +
          `or header is visible to this scanner. A packet for a screen with a grid describes everything ` +
          `AROUND the grid and nothing in it — treat the grid contents as an open question, never as absent.`,
        file: null,
        line: null,
      });
    // Compose from the root outwards. `forChild` tables are reached through
    // their parent's `loadChildren`; a feature module scanned in isolation has
    // no URL prefix of its own and composing it standalone would invent one.
    const roots = [...this.routeTables.entries()].flatMap(([file, ts_]) =>
      ts_.filter((t) => t.isRoot).map((t) => ({ file, table: t })),
    );
    for (const { file, table } of roots)
      this.composeRoutes(table.routes, "", [], file, new Set([file]));

    // Redirects last among the route passes: a redirect can only borrow a
    // component from a URL that has already resolved its own.
    this.resolveRedirects();

    // After the routes, because a dialog opener is an element and elements are
    // built during the walk — but before the diagnostics below, which report on
    // what was linked.
    this.linkChildComponents();

    // React's overlay pass stays on the scanner. Whether Angular's CDK overlays
    // want the same treatment is a Phase 5 question, and answering it before
    // Material tags are even recognised would be designing for nothing.
    this.svc.diagnostics.push({
      level: "info",
      code: "NG_UI_PARTIAL",
      message:
        `Angular UI extraction read ${this.templatesRead} template(s). Handler effects are resolved ` +
        `through component methods and injected services (G5). Still NOT modelled on this stack: ` +
        `ag-Grid ROW CONTENT — see below. ` +
        `See plans/ANGULAR-AUTOMATION-LANE.md.`,
      file: null,
      line: null,
    });
    if (this.clickables || this.componentOutputs)
      this.svc.diagnostics.push({
        level: "info",
        code: "NG_COMPONENT_OUTPUT",
        message:
          `${this.clickables} non-semantic tag(s) handling a DOM gesture are modelled as \`clickable\` elements ` +
          `(no role: they need a test id or text to be located). ${this.componentOutputs} binding(s) are custom ` +
          `\`@Output()\` events on component hosts — component-to-component wiring, not a user gesture, so not a target.`,
      });
    if (this.unmodelledInteractions)
      this.svc.diagnostics.push({
        level: "warn",
        code: "NG_UNMODELLED_INTERACTION",
        message:
          `${this.unmodelledInteractions} interaction handler(s) sit on tags this scanner does not model as ` +
          `elements, so those clicks are INVISIBLE to the graph: ` +
          [...this.unmodelledTags.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([t, n]) => `<${t}> ${n}`)
            .join(", ") +
          `. A count of zero elements on a screen may therefore mean the screen drives everything from ` +
          `non-semantic tags rather than that it has no controls.`,
      file: null,
      line: null,
    });
    this.svc.diagnostics.push({
      level: this.catalogueFiles.length ? "info" : "warn",
      code: "NG_I18N",
      message: this.catalogueFiles.length
        ? `Labels resolved against ${this.catalogueFiles.length} bundle(s) — ` +
          `${this.catalogueFiles.join(", ")} — ${this.catalogue?.size ?? 0} distinct strings. ` +
          (this.catalogueConflicts.length && (this.svc.opts as { i18nBundle?: string | null }).i18nBundle
            ? `${this.catalogueConflicts.length} key(s) carry DIFFERENT text in different bundles; resolved from ` +
              `the \`${(this.svc.opts as { i18nBundle?: string | null }).i18nBundle}\` bundle as configured (G16): ` +
              `${this.catalogueConflicts.slice(0, 8).join(", ")}` +
              `${this.catalogueConflicts.length > 8 ? ", …" : ""}. `
            : "") +
          (this.catalogueConflicts.length && !(this.svc.opts as { i18nBundle?: string | null }).i18nBundle
            ? `${this.catalogueConflicts.length} key(s) carry DIFFERENT text in different bundles, so the ` +
              `visible label depends on a build flag and no name is claimed for them — pass ` +
              `\`--i18n-bundle <dir>\` naming the bundle the target build runs: ` +
              `${this.catalogueConflicts.slice(0, 8).join(", ")}` +
              `${this.catalogueConflicts.length > 8 ? ", …" : ""}. `
            : "") +
          `${this.missingKeys.size} key(s) used by a template are in no bundle` +
          (this.missingKeys.size
            ? `: ${[...this.missingKeys].slice(0, 8).join(", ")}${this.missingKeys.size > 8 ? ", …" : ""}`
            : "") +
          `. ${this.dynamicKeys} interpolation(s) name a key only known at runtime and stay dynamic.`
        : "No ngx-translate bundle found, so every `| translate` label is reported as dynamic. " +
          "If this app localises its UI, name-based locators will be unusable until one is found.",
      file: null,
      line: null,
    });
    if (this.unresolvedLazy.length)
      this.svc.diagnostics.push({
        level: "warn",
        code: "NG_LAZY_ROUTE_UNRESOLVED",
        message:
          `${this.unresolvedLazy.length} lazy route(s) name a module this scanner could not follow, so ` +
          `every route BELOW them is missing from the table: ${this.unresolvedLazy.join(", ")}`,
        file: null,
        line: null,
      });
    if (this.computedPaths.length)
      this.svc.diagnostics.push({
        level: "warn",
        code: "NG_ROUTE_PATH_COMPUTED",
        message:
          `${this.computedPaths.length} route(s) build their path from an expression rather than a literal, ` +
          `so no URL is claimed for them: ${this.computedPaths.join("; ")}`,
        file: null,
        line: null,
      });
    if (this.templatesMissing.length)
      this.svc.diagnostics.push({
        level: "warn",
        code: "NG_TEMPLATE_MISSING",
        message:
          `${this.templatesMissing.length} component(s) declare a templateUrl that does not resolve, so they ` +
          `contributed no elements: ${this.templatesMissing.slice(0, 5).join(", ")}` +
          (this.templatesMissing.length > 5 ? ", …" : ""),
        file: null,
        line: null,
      });
  }

  // -- decorator reading ------------------------------------------------------

  /** The object literal passed to `@Component({...})`, if present. */
  private decoratorArg(
    cls: ts.ClassDeclaration,
    name: string,
    sf: ts.SourceFile,
  ): ts.ObjectLiteralExpression | null {
    for (const m of decoratorsOf(cls)) {
      const e = m.expression;
      if (!ts.isCallExpression(e)) continue;
      if (e.expression.getText(sf) !== name) continue;
      const arg = e.arguments[0];
      if (arg && ts.isObjectLiteralExpression(arg)) return arg;
    }
    return null;
  }

  private metaString(
    meta: ts.ObjectLiteralExpression,
    key: string,
    sf: ts.SourceFile,
  ): string | null {
    for (const p of meta.properties) {
      if (!ts.isPropertyAssignment(p) || p.name?.getText(sf) !== key) continue;
      const v = p.initializer;
      if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) return v.text;
      return null; // a computed templateUrl is a gap, not a guess
    }
    return null;
  }

  /**
   * Constructor parameter TYPES — what the injector will be asked for.
   *
   * The type, not the parameter name: `private svc: UserService` is asked
   * for as `UserService`. A generic like `HttpClient` keeps its base name so
   * it matches what a provider array would say.
   */
  private injectedTypes(cls: ts.ClassDeclaration, sf: ts.SourceFile): string[] {
    const ctor = cls.members.find(ts.isConstructorDeclaration);
    if (!ctor) return [];
    const out: string[] = [];
    for (const p of ctor.parameters) {
      if (!p.type) continue;
      const t = p.type.getText(sf).trim().replace(/<.*$/, "").trim();
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  }

  /** `@Input() foo` / `@Input('alias') foo` — Angular's props. */
  private inputNames(cls: ts.ClassDeclaration, sf: ts.SourceFile): string[] {
    return this.inputSpecs(cls, sf).map((s) => s.name);
  }

  /**
   * `@Input()`s WITH their declared types (C8). The annotation was read and
   * thrown away, so every input reached the packet as a bare name and a
   * designer had to guess — `selectedRows = 3` against an `any[]` is the
   * mistake the run log records.
   *
   * Optional: `?`, or an initializer (the input has a default). Required: a
   * definite-assignment `!`, or neither. A setter input takes its parameter's
   * type. No annotation → `type: null`, which is a SOURCE gap, not ours.
   */
  private inputSpecs(cls: ts.ClassDeclaration, sf: ts.SourceFile): PropSpec[] {
    const out: PropSpec[] = [];
    for (const m of cls.members) {
      if (!ts.isPropertyDeclaration(m) && !ts.isSetAccessor(m)) continue;
      for (const d of decoratorsOf(m)) {
        const e = d.expression;
        const call = ts.isCallExpression(e) ? e : null;
        if (!call || call.expression.getText(sf) !== "Input") continue;
        const alias = call.arguments[0];
        const name = alias && ts.isStringLiteral(alias) ? alias.text : (m.name?.getText(sf) ?? "?");
        const typeNode = ts.isPropertyDeclaration(m) ? m.type : m.parameters[0]?.type;
        const optional = ts.isPropertyDeclaration(m)
          ? Boolean(m.questionToken || m.initializer) && !m.exclamationToken
          : true;
        out.push({
          name,
          type: typeNode ? typeNode.getText(sf).replace(/\s+/g, " ").slice(0, 120) : null,
          optional,
          source: "input-decorator",
        });
      }
    }
    return out;
  }

  /**
   * G10 — ag-Grid column definitions, read from the host component's class:
   * a `columnDefs` field initializer or a `this.columnDefs = [...]` assignment
   * anywhere in the class. `headerName` may be a literal or
   * `this.translate.instant('KEY')`; a computed header stays null (a gap).
   */
  private columnDefsOf(
    cls: ts.ClassDeclaration,
    sf: ts.SourceFile,
  ): { header: string | null; key: string | null; field: string | null; renderer: string | null }[] {
    const arrays: ts.ArrayLiteralExpression[] = [];
    const visit = (n: ts.Node): void => {
      if (
        ts.isPropertyDeclaration(n) &&
        /columnDefs?$/i.test(n.name.getText(sf)) &&
        n.initializer &&
        ts.isArrayLiteralExpression(n.initializer)
      )
        arrays.push(n.initializer);
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        /columnDefs?$/i.test(n.left.getText(sf)) &&
        ts.isArrayLiteralExpression(n.right)
      )
        arrays.push(n.right);
      ts.forEachChild(n, visit);
    };
    visit(cls);
    const out: { header: string | null; key: string | null; field: string | null; renderer: string | null }[] = [];
    for (const arr of arrays)
      for (const el of arr.elements) {
        if (!ts.isObjectLiteralExpression(el)) continue;
        const prop = (k: string) =>
          el.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf) === k)
            ?.initializer;
        const h = prop("headerName");
        let header: string | null = null;
        let key: string | null = null;
        if (h && (ts.isStringLiteral(h) || ts.isNoSubstitutionTemplateLiteral(h))) header = h.text;
        else if (h) {
          key = /instant\(\s*['"]([A-Za-z0-9_.-]+)['"]/.exec(h.getText(sf))?.[1] ?? null;
          if (key) header = this.i18n(`'${key}' | translate`).value;
        }
        const f = prop("field");
        const r = prop("cellRenderer") ?? prop("cellRendererFramework");
        out.push({
          header: header && header.trim() ? header.trim() : null,
          key,
          field: f && ts.isStringLiteral(f) ? f.text : null,
          renderer: r && ts.isIdentifier(r) ? r.text : null,
        });
      }
    return out;
  }

  /**
   * G12 — class fields holding a literal option list: an array of strings, or
   * of objects with a label (`label` / `name` / `text`) and a value (`value` /
   * `code` / `id`). A label written as `translate.instant('KEY')` is resolved.
   */
  private optionFieldsOf(cls: ts.ClassDeclaration, sf: ts.SourceFile): Map<string, { label: string | null; value: string | null }[]> {
    const out = new Map<string, { label: string | null; value: string | null }[]>();
    const lit = (e: ts.Expression | undefined): string | null => {
      if (!e) return null;
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
      if (ts.isNumericLiteral(e)) return e.text;
      const key = /instant\(\s*['"]([A-Za-z0-9_.-]+)['"]/.exec(e.getText(sf))?.[1];
      return key ? this.i18n(`'${key}' | translate`).value : null;
    };
    for (const m of cls.members) {
      if (!ts.isPropertyDeclaration(m) || !m.initializer || !ts.isArrayLiteralExpression(m.initializer)) continue;
      const items = m.initializer.elements;
      if (!items.length) continue;
      const opts: { label: string | null; value: string | null }[] = [];
      let usable = true;
      for (const it of items) {
        if (ts.isStringLiteral(it)) opts.push({ label: it.text, value: it.text });
        else if (ts.isObjectLiteralExpression(it)) {
          const prop = (...ks: string[]) =>
            it.properties.find(
              (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ks.includes(p.name.getText(sf)),
            )?.initializer;
          const label = lit(prop("label", "name", "text", "displayName"));
          const value = lit(prop("value", "code", "id", "key"));
          if (label === null && value === null) usable = false;
          opts.push({ label, value });
        } else usable = false;
      }
      if (usable) out.set(m.name.getText(sf), opts);
    }
    return out;
  }

  /** One `columnheader` element per ag-Grid column; a RENDERS edge per cell renderer (G10). */
  private emitGridHeaders(host: NgElement, componentId: string, templateFile: string, ctx: Ctx): void {
    const cols = this.gridColumns.get(componentId) ?? [];
    const desc: Descriptor = { kind: "columnheader", role: "columnheader", actions: ["click"] };
    for (const c of cols) {
      if (c.header) {
        // Synthetic node: the header is rendered by ag-Grid from the class,
        // not written in the template, so it takes the host's position.
        const node: NgElement = {
          ...host,
          name: "ag-grid-column",
          attributes: [],
          inputs: [],
          outputs: [],
          children: [{ kind: "text", value: c.header, bound: false }] as NgElement["children"],
        };
        const el = this.buildElement(node, componentId, templateFile, { ...ctx, scopeChain: [...ctx.scopeChain, host.name] }, {}, desc);
        if (c.key) el.name.i18nKey = c.key;
        this.svc.nodes.push(el);
        this.svc.elementsByComponent.get(componentId)?.push(el);
        this.svc.edges.push({ id: `e${this.svc.edges.length}`, type: "CONTAINS", from: componentId, to: el.id });
        this.gridHeadersEmitted++;
      }
      if (c.renderer) {
        const target = [...this.svc.componentByKey.values()].find((x) => x.name === c.renderer);
        if (target && target.id !== componentId)
          this.svc.edges.push({ id: `e${this.svc.edges.length}`, type: "RENDERS", from: componentId, to: target.id });
      }
    }
  }

  /**
   * `cond ? A : B` where A and B are string literals or literal translate keys
   * (`('K' | translate)`). Returns the resting (else) branch and the others.
   * Anything else — a computed branch, a nested ternary — is not a closed set.
   */
  private closedSet(expr: string): { resting: string; alternates: string[] } | null {
    const inner = expr.replace(/^\s*\{\{\s*|\s*\}\}\s*$/g, "").trim();
    const m = /^[^?]+\?\s*(.+?)\s*:\s*(.+)$/.exec(inner);
    if (!m) return null;
    const branch = (b: string): string | null => {
      const t = b.trim().replace(/^\((.*)\)$/, "$1").trim();
      const lit = /^(['"])(.*)\1$/.exec(t);
      if (lit) return lit[2];
      if (/^['"][A-Za-z0-9_.-]+['"]\s*\|\s*translate$/.test(t)) return this.i18n(`{{ ${t} }}`).value;
      return null;
    };
    const a = branch(m[1]);
    const b = branch(m[2]);
    if (a === null || b === null || !b.trim()) return null;
    return { resting: b.trim(), alternates: a.trim() && a.trim() !== b.trim() ? [a.trim()] : [] };
  }

  /** `@Output()` names — the component's callback surface (C2). */
  private outputNames(cls: ts.ClassDeclaration, sf: ts.SourceFile): string[] {
    const out: string[] = [];
    for (const m of cls.members) {
      if (!ts.isPropertyDeclaration(m)) continue;
      for (const d of decoratorsOf(m)) {
        const call = ts.isCallExpression(d.expression) ? d.expression : null;
        if (!call || call.expression.getText(sf) !== "Output") continue;
        const alias = call.arguments[0];
        out.push(alias && ts.isStringLiteral(alias) ? alias.text : m.name.getText(sf));
      }
    }
    return out;
  }
}
