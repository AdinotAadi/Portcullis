/**
 * Angular click outcomes and in-template reach paths.
 *
 * WHY THIS EXISTS
 * ---------------
 * An Angular template shows and hides parts of itself with `*ngIf` flags that
 * the component class flips in its handler methods:
 *
 *   <button (click)="openManageWidgets()">Manage Widgets</button>
 *   <div *ngIf="showManageWidgets"> <button (click)="closeManageWidgets()">Close</button> </div>
 *
 *   openManageWidgets() { this.showManageWidgets = true; }
 *
 * The producer records each element's handler text and its `*ngIf` gates, but
 * the handler's body lives in the `.ts` class, so every Angular element came
 * out with `effects: none` and no `preconditionPath`. Designers were then left
 * with presence/enabled-state assertions only, and could not reach anything
 * behind a flag (a dialog, an edit form, a second tab).
 *
 * This pass, run after `postprocess`, reads each handler through the class:
 *
 *   - `sets`    — `this.<prop> = <value>` assignments (literal, toggle, or a
 *                 user-chosen `$event`), followed through `this.m()` calls;
 *   - `reveals` / `hides` — which same-component `*ngIf` gates those
 *                 assignments make true / false, with the elements behind each;
 *   - `navigatesTo`, `toasts`, `calls` — `router.navigate`, toastr /
 *                 MessageService literals, injected-service method calls;
 *   - `preconditionPath` — for a gated element, the opener clicks (in order)
 *                 that make its gates true, appended after the route path.
 *
 * Everything here is INFERRED from source, and the packet says so. A gate is
 * only claimed as revealed when the handler provably drives one of its atoms
 * and no atom it drives is false; atoms it does not touch (data conditions
 * such as `projects.length`) are assumed to already hold.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import type { Edge, ElementNode, GraphNode } from "./types.js";

type Value =
  | { kind: "lit"; v: string | number | boolean | null }
  | { kind: "toggle" }
  | { kind: "chosen" } // `= $event`: the user picks the value (select / ngModel)
  | { kind: "fetched" } // assigned from a service response the click triggers: achievable with valid data
  | { kind: "other" };

interface HandlerFacts {
  sets: Map<string, Value>;
  /** the handler dismisses its own dialog (`modal.close()` in the template) */
  closes?: boolean;
  navigatesTo: Set<string>;
  toasts: { level: string; message: string; dynamic: boolean }[];
  calls: Set<string>;
  /** props an early-exit guard checks before the handler does its work */
  requires?: Set<string>;
  /** `this.<output>.emit(<value>)` calls: the event this handler raises to its host */
  emits?: { prop: string; value: Value }[];
  /** `this.parent?.m(…)` / `this.params.context.parent.m(…)`: a grid cell calling its page */
  parentCalls?: string[];
}

/**
 * `if (!this.a || !this.b?.trim()) { this.toast.error(…); return; }` — the
 * properties such a guard reads. Only an `if` whose branch exits (return or
 * throw) or raises an error/warning toast counts, so ordinary branching is
 * not mistaken for validation.
 */
function guardProps(stmt: ts.IfStatement): string[] {
  // User-facing validation only: the branch must tell the user (an error or
  // warning toast). A bare `if (!this.selectedProject) return;` is a defensive
  // check on app state, not a field the tester can fill.
  let warns = false;
  const scan = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
        /^(error|warning|warn)$/.test(n.expression.name.text) && /toast|message|notif/i.test(n.expression.expression.getText()))
      warns = true;
    ts.forEachChild(n, scan);
  };
  scan(stmt.thenStatement);
  if (!warns) return [];
  const props = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword) props.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(stmt.expression);
  return [...props];
}

interface ClassInfo {
  methods: Map<string, ts.FunctionLikeDeclaration>;
  /** constructor param / property name -> declared type name */
  injected: Map<string, string>;
  /** `@ViewChild("ref")` property -> template reference name */
  viewChildren: Map<string, string>;
  /** `@Output("alias") prop` property -> the event name a host binds, `(alias)="…"` */
  outputs: Map<string, string>;
  /** imported name -> module specifier, to find an injected service's class file */
  imports: Map<string, string>;
  /** absolute path of the class file */
  file: string;
  /** `get x() { return <expr>; }` -> <expr> without `this.` — so a gate on a getter can be evaluated */
  getters: Map<string, string>;
  sf: ts.SourceFile;
}

const CLICKISH = ["onClick", "onChange", "onNgModelChange", "onOnChange", "onValueChange", "onKeyupEnter"];
const MAX_DEPTH = 3;

/** Entry point: mutates element effects and hints in place. */
export function ngEffects(root: string, nodes: GraphNode[], _edges: Edge[]): { elements: number; revealing: number; reached: number; bridged: number; busOpeners: number; parentOpeners: number } {
  const elements = nodes.filter((n): n is ElementNode => n.type === "element");
  const comps = new Map<string, { file: string; name: string }>();
  for (const n of nodes)
    if (n.type === "component" && typeof (n as { file?: string }).file === "string")
      comps.set(n.id, { file: (n as { file: string }).file, name: (n as { name?: string }).name ?? n.label });

  const classCache = new Map<string, ClassInfo | null>();
  const classOf = (compId: string): ClassInfo | null => {
    if (classCache.has(compId)) return classCache.get(compId)!;
    const c = comps.get(compId);
    let info: ClassInfo | null = null;
    if (c && /\.ts$/.test(c.file)) {
      const abs = path.resolve(root, c.file);
      if (fs.existsSync(abs)) info = readClass(abs, c.name);
    }
    classCache.set(compId, info);
    return info;
  };

  // A gate on a getter (`*ngIf="hasPreview"` with `get hasPreview() { return !!this.preview?.Success; }`)
  // is evaluated through the getter body.
  const expandGate = (compId: string, expr: string): string => {
    const g = classOf(compId)?.getters;
    if (!g?.size) return expr;
    return expr.replace(/(^|[^.\w$])([A-Za-z_$][\w$]*)/g, (m, pre: string, id: string) => (g.has(id) ? `${pre}(${g.get(id)})` : m));
  };

  // 1. Handler facts per element.
  const facts = new Map<string, HandlerFacts>();
  for (const el of elements) {
    const handlers = el.handlers ?? {};
    const keys = Object.keys(handlers).filter((k) => CLICKISH.includes(k));
    // ngbDropdownToggle: no (click) handler, but clicking it opens its menu, the
    // `ngTemplate:#dropdownMenu@L<n>` gate its items sit behind.
    const opens = (el.hints as { opensTemplate?: string }).opensTemplate;
    if (opens) {
      const f: HandlerFacts = { sets: new Map([[`#${opens}`, { kind: "lit", v: true } as Value]]), navigatesTo: new Set(), toasts: [], calls: new Set() };
      facts.set(el.id, f);
      continue;
    }
    if (!keys.length) continue;
    const cls = classOf(el.component);
    const f: HandlerFacts = { sets: new Map(), navigatesTo: new Set(), toasts: [], calls: new Set() };
    for (const k of keys) analyseTemplateHandler(handlers[k]!, cls, f);
    if (f.sets.size || f.navigatesTo.size || f.toasts.length || f.calls.size || f.closes || f.requires?.size || f.emits?.length || f.parentCalls?.length) facts.set(el.id, f);
  }

  // 1a. Output bridges. A shared child such as `<app-modal (modalResult)=
  // "$event ? confirmDelete() : closeDeleteModal()">` has ONE Confirm button in
  // its own template, and what it does depends on the host: here, delete the
  // project. For every host usage (a BINDS_OUTPUTS edge) and every child
  // element whose handler emits a bound output, a parent-side copy is made:
  // same locator, the host's gates in front of its own, and the host's handler
  // with `$event` replaced by the emitted value. It then gets the parent's
  // effects and the parent's opener as its reach, like any parent element.
  let bridged = 0;
  for (const edge of _edges) {
    if (edge.type !== "BINDS_OUTPUTS") continue;
    const meta = (edge.meta ?? {}) as {
      outputs?: { name: string; source: string | null }[];
      gates?: string[];
      file?: string;
      line?: number;
    };
    const childCls = classOf(edge.to);
    const parentCls = classOf(edge.from);
    if (!childCls || !meta.outputs?.length) continue;
    for (const c of elements.filter((e) => e.component === edge.to && !(e.hints as { bridgedFrom?: string }).bridgedFrom)) {
      const fc = facts.get(c.id);
      for (const em of fc?.emits ?? []) {
        const alias = childCls.outputs.get(em.prop) ?? em.prop;
        const binding = meta.outputs.find((o) => o.name === alias);
        if (!binding?.source) continue;
        const handler = em.value.kind === "lit" ? binding.source.replace(/\$event/g, litSource(em.value.v)) : binding.source;
        const syn = JSON.parse(JSON.stringify(c)) as ElementNode;
        syn.id = `${c.id}~via~${meta.file}:${meta.line}`;
        syn.component = edge.from;
        syn.file = meta.file ?? c.file;
        syn.line = meta.line ?? c.line;
        syn.handlers = { onClick: handler };
        syn.visibility = { ...c.visibility, gates: [...(meta.gates ?? []), ...c.visibility.gates] };
        syn.effects = { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: !!fc?.closes };
        syn.hints = { ...c.hints, preconditionPath: [], preconditionSteps: [], preconditionRefs: [] };
        (syn.hints as { bridgedFrom?: string }).bridgedFrom = c.id;
        const f: HandlerFacts = { sets: new Map(), navigatesTo: new Set(), toasts: [], calls: new Set() };
        analyseTemplateHandler(handler, parentCls, f);
        if (fc?.closes) f.closes = true;
        facts.set(syn.id, f);
        elements.push(syn);
        nodes.push(syn as unknown as GraphNode);
        bridged++;
      }
    }
  }

  // 1b. Host-tag gates. A child component rendered as
  // `<app-child *ngIf="showX">` inside a parent is only on screen when the
  // PARENT's `showX` holds, and the opener that sets it lives in the parent.
  // Its own elements carried no trace of that, so a builder hidden behind a
  // "New Custom Report" button read as always visible on page load.
  const parentsOf = new Map<string, { parent: string; condition: string | null }[]>();
  for (const e of _edges) {
    if (e.type !== "RENDERS") continue;
    const meta = (e as { meta?: { reach?: string; condition?: string } }).meta;
    const list = parentsOf.get(e.to) ?? [];
    list.push({ parent: e.from, condition: meta?.reach === "conditional" && meta.condition ? meta.condition : null });
    parentsOf.set(e.to, list);
  }
  const routesOfComp = new Map<string, Set<string>>();
  for (const el of elements) {
    const s = routesOfComp.get(el.component) ?? new Set<string>();
    for (const r of el.hints.routes) s.add(r);
    routesOfComp.set(el.component, s);
  }
  type Scoped = { comp: string; gate: string };
  const hostCache = new Map<string, Scoped[]>();
  const hostChain = (comp: string, routes: string[], seen: Set<string> = new Set()): Scoped[] => {
    const key = `${comp}|${routes.join(",")}`;
    if (hostCache.has(key)) return hostCache.get(key)!;
    if (seen.has(comp) || seen.size > 4) return [];
    seen.add(comp);
    const parents = parentsOf.get(comp) ?? [];
    // the parent that is on the same screen as this element, else the first
    const onRoute = parents.find((p) => routes.some((r) => routesOfComp.get(p.parent)?.has(r)));
    const pick = onRoute ?? parents[0];
    const out: Scoped[] = pick
      ? [...hostChain(pick.parent, routes, seen), ...(pick.condition ? [{ comp: pick.parent, gate: `ngIf:${pick.condition}` }] : [])]
      : [];
    hostCache.set(key, out);
    return out;
  };
  const scopedGates = (el: ElementNode): Scoped[] => [
    ...hostChain(el.component, el.hints.routes),
    ...(el.visibility?.gates ?? []).map((gate) => ({ comp: el.component, gate })),
  ];
  for (const el of elements) {
    const host = hostChain(el.component, el.hints.routes);
    if (host.length)
      (el.visibility as { hostGates?: string[] }).hostGates = host.map(
        (h) => `${h.gate} (on this component's tag in ${comps.get(h.comp)?.name ?? h.comp})`,
      );
  }

  // 2. Gates per component: gate text -> elements behind it (host gates count
  //    in the PARENT, where their opener lives).
  const gatedBy = new Map<string, Map<string, string[]>>(); // compId -> gate -> element ids
  for (const el of elements)
    for (const s of scopedGates(el)) {
      const g = s.gate;
      if (!g.startsWith("ngIf:") && !g.startsWith("ngTemplate:")) continue;
      let m = gatedBy.get(s.comp);
      if (!m) gatedBy.set(s.comp, (m = new Map()));
      const ids = m.get(g) ?? [];
      if (!ids.includes(el.id)) ids.push(el.id);
      m.set(g, ids);
    }

  // 3. reveals / hides, and write effects.
  const revealers = new Map<string, Map<string, ElementNode[]>>(); // compId -> gate -> opener elements
  let revealing = 0;
  const byId = new Map(elements.map((e) => [e.id, e]));
  for (const el of elements) {
    const f = facts.get(el.id);
    if (!f) continue;
    const eff = el.effects;
    eff.sets = [...f.sets].map(([p, v]) => (p.startsWith("#") ? `opens <ng-template ${p}>` : `${p} = ${valueText(v)}`)).sort();
    if (f.closes) eff.closesOverlay = true;
    for (const n of f.navigatesTo) if (!eff.navigatesTo.includes(n)) eff.navigatesTo.push(n);
    for (const t of f.toasts)
      if (!eff.toasts.some((x) => x.message === t.message && x.level === t.level)) eff.toasts.push(t);
    eff.calls = [...f.calls].sort();
    if (f.requires?.size) eff.requires = [...f.requires].sort();
    const gates = gatedBy.get(el.component);
    const reveals: { gate: string; elements: string[] }[] = [];
    const hides: { gate: string; elements: string[] }[] = [];
    if (gates)
      for (const [gate, ids] of gates) {
        const verdict = gate.startsWith("ngTemplate:")
          ? (f.sets.has(gate.slice("ngTemplate:".length)) ? true : null)
          : evaluateGate(expandGate(el.component, gate.slice("ngIf:".length)), f.sets);
        const others = ids.filter((i) => i !== el.id);
        if (!others.length) continue;
        if (verdict === true) {
          reveals.push({ gate, elements: others });
          let m = revealers.get(el.component);
          if (!m) revealers.set(el.component, (m = new Map()));
          m.set(gate, [...(m.get(gate) ?? []), el]);
        } else if (verdict === false) hides.push({ gate, elements: others });
      }
    if (reveals.length) {
      eff.reveals = reveals.sort((a, b) => a.gate.localeCompare(b.gate));
      revealing++;
    }
    if (hides.length) eff.hides = hides.sort((a, b) => a.gate.localeCompare(b.gate));
  }

  // 3b. Event-bus openers. `this.policyEvent.emitCreate(t)` on the list page,
  // with the wizard doing `this.policyEvent.listenCreate().subscribe(t =>
  // this.openForCreate(t))`, is how the create-policy wizard opens — nothing in
  // the wizard's own template or the list page's handler sets its flags. Pair
  // each service's emit and listen methods by the Subject they share, run the
  // subscriber's callback through the SUBSCRIBER's class, and make the emitting
  // click an opener for whatever gates that callback reveals.
  const svcCache = new Map<string, ClassInfo | null>();
  const serviceOf = (host: ClassInfo, type: string): ClassInfo | null => {
    const spec = host.imports.get(type);
    if (!spec || !spec.startsWith(".")) return null;
    const abs = path.resolve(path.dirname(host.file), spec) + (spec.endsWith(".ts") ? "" : ".ts");
    if (!svcCache.has(abs)) svcCache.set(abs, fs.existsSync(abs) ? readClass(abs, type) : null);
    return svcCache.get(abs)!;
  };
  // subject a service method pushes to (`this.S.next`) or exposes (`this.S.asObservable()` / `return this.S`)
  const subjectOf = (svc: ClassInfo, method: string, kind: "emit" | "listen"): string | null => {
    const m = svc.methods.get(method);
    if (!m?.body) return null;
    let found: string | null = null;
    const scan = (n: ts.Node): void => {
      if (found) return;
      if (ts.isPropertyAccessExpression(n) && n.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const parent = n.parent;
        const call = parent && ts.isPropertyAccessExpression(parent) ? parent.name.text : null;
        if (kind === "emit" ? call === "next" : call === "asObservable" || (parent && ts.isReturnStatement(parent)))
          found = n.name.text;
      }
      ts.forEachChild(n, scan);
    };
    scan(m.body);
    return found;
  };
  type Sub = { comp: string; cls: ClassInfo; type: string; listen: string; cb: ts.Node };
  const subs: Sub[] = [];
  for (const compId of comps.keys()) {
    const cls = classOf(compId);
    if (!cls) continue;
    for (const m of cls.methods.values()) {
      if (!m.body) continue;
      const scan = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "subscribe" && n.arguments[0]) {
          let src: ts.Expression = n.expression.expression;
          // strip .pipe(...) links
          while (ts.isCallExpression(src) && ts.isPropertyAccessExpression(src.expression) && src.expression.name.text === "pipe")
            src = src.expression.expression;
          if (ts.isCallExpression(src) && ts.isPropertyAccessExpression(src.expression) &&
              ts.isPropertyAccessExpression(src.expression.expression) &&
              src.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
            const type = cls.injected.get(src.expression.expression.name.text);
            if (type) subs.push({ comp: compId, cls, type, listen: src.expression.name.text, cb: n.arguments[0] });
          }
        }
        ts.forEachChild(n, scan);
      };
      scan(m.body);
    }
  }
  let busOpeners = 0;
  if (subs.length)
    for (const el of elements) {
      const f = facts.get(el.id);
      const cls = classOf(el.component);
      if (!f?.calls.size || !cls) continue;
      for (const call of f.calls) {
        const [type, method] = call.split(".");
        if (!type || !method) continue;
        const svc = serviceOf(cls, type);
        const subject = svc ? subjectOf(svc, method, "emit") : null;
        if (!svc || !subject) continue;
        // An app-wide bus (PopupEventService) has subscribers on every screen;
        // only one rendered where the click happens can react to it.
        const here = new Set(el.hints.routes);
        const onSameRoute = (comp: string) =>
          elements.some((e) => e.component === comp && e.hints.routes.some((r) => here.has(r)));
        for (const s of subs.filter((x) => x.type === type && subjectOf(svc, x.listen, "listen") === subject && onSameRoute(x.comp))) {
          const rf: HandlerFacts = { sets: new Map(), navigatesTo: new Set(), toasts: [], calls: new Set() };
          const body = ts.isArrowFunction(s.cb) || ts.isFunctionExpression(s.cb) ? s.cb.body : s.cb;
          // the subscriber's callback parameter is whatever the emitter sent
          const cbParams = new Map<string, Value>();
          if (ts.isArrowFunction(s.cb) || ts.isFunctionExpression(s.cb))
            for (const prm of s.cb.parameters) if (ts.isIdentifier(prm.name)) cbParams.set(prm.name.text, { kind: "chosen" });
          walk(body, s.cls, rf, 1, false, cbParams);
          const gates = gatedBy.get(s.comp);
          const compName = comps.get(s.comp)?.name ?? s.comp;
          for (const [p, v] of rf.sets)
            (el.effects.sets ??= []).push(`${compName}.${p.startsWith("#") ? `opens <ng-template ${p}>` : `${p} = ${valueText(v)}`} (via ${call})`);
          if (!gates) continue;
          for (const [gate, ids] of gates) {
            const verdict = gate.startsWith("ngTemplate:")
              ? (rf.sets.has(gate.slice("ngTemplate:".length)) ? true : null)
              : evaluateGate(expandGate(s.comp, gate.slice("ngIf:".length)), rf.sets);
            if (verdict !== true) continue;
            (el.effects.reveals ??= []).push({ gate, elements: ids });
            let m = revealers.get(s.comp);
            if (!m) revealers.set(s.comp, (m = new Map()));
            m.set(gate, [...(m.get(gate) ?? []), el]);
            busOpeners++;
          }
        }
      }
    }

  // 3c. Grid cells calling their page. `this.parent?.generateCredential(row)`
  // in RootActionsCellComponent runs VaultProjectsComponent.generateCredential,
  // which opens <ng-template #leaseModal>. The page is resolved as the
  // component in the same feature module that defines that method.
  const moduleOf = (file: string) => /feature\/modules\/([^/]+)/.exec(file.replace(/\\/g, "/"))?.[1] ?? null;
  let parentOpeners = 0;
  for (const el of elements) {
    const f = facts.get(el.id);
    if (!f?.parentCalls?.length) continue;
    const mod = moduleOf(el.file);
    // The page is an ANCESTOR of the cell (cell ← grid ← page, through the
    // cellRenderer and template RENDERS edges). Several pages in one module
    // define `generateCredential`; only the one that renders this grid is it.
    const ancestors = new Set<string>();
    const up = (cid: string, depth: number): void => {
      if (depth > 4) return;
      for (const p of parentsOf.get(cid) ?? []) if (!ancestors.has(p.parent)) { ancestors.add(p.parent); up(p.parent, depth + 1); }
    };
    up(el.component, 0);
    for (const method of f.parentCalls) {
      const definers = [...comps.keys()].filter((cid) => cid !== el.component && classOf(cid)?.methods.has(method));
      const own = definers.filter((cid) => ancestors.has(cid));
      const pick = own.length ? own : definers.filter((cid) => mod && moduleOf(comps.get(cid)!.file) === mod);
      for (const compId of pick) {
        const c = comps.get(compId)!;
        const pcls = classOf(compId);
        const m = pcls?.methods.get(method);
        if (!pcls || !m?.body) continue;
        const rf: HandlerFacts = { sets: new Map(), navigatesTo: new Set(), toasts: [], calls: new Set() };
        const bound = new Map<string, Value>();
        for (const prm of m.parameters) if (ts.isIdentifier(prm.name)) bound.set(prm.name.text, { kind: "chosen" });
        walk(m.body, pcls, rf, 1, false, bound);
        for (const call of rf.calls) if (!(el.effects.calls ?? []).includes(call)) (el.effects.calls ??= []).push(call);
        for (const [pp, v] of rf.sets)
          (el.effects.sets ??= []).push(`${c.name}.${pp.startsWith("#") ? `opens <ng-template ${pp}>` : `${pp} = ${valueText(v)}`} (via parent.${method})`);
        const gates = gatedBy.get(compId);
        if (!gates) continue;
        for (const [gate, ids] of gates) {
          const verdict = gate.startsWith("ngTemplate:")
            ? (rf.sets.has(gate.slice("ngTemplate:".length)) ? true : null)
            : evaluateGate(expandGate(compId, gate.slice("ngIf:".length)), rf.sets);
          if (verdict !== true) continue;
          (el.effects.reveals ??= []).push({ gate, elements: ids });
          let mm = revealers.get(compId);
          if (!mm) revealers.set(compId, (mm = new Map()));
          mm.set(gate, [...(mm.get(gate) ?? []), el]);
          parentOpeners++;
        }
      }
    }
  }

  // Inputs that set a component property (`[(ngModel)]="newSecretName"`), so a
  // GUARDED step can name what to fill.
  // A literal reset (`= null`, `= ''`, `= 0`, `= false`) is the opener clearing
  // the form, not an input a tester can use; only user-chosen or computed
  // values count as filling the property.
  const RESET = /^(null|''|""|0|false|\[\]|undefined)$/;
  const fillersOf = (comp: string, prop: string): ElementNode[] =>
    elements.filter(
      (e) =>
        e.component === comp &&
        (e.effects.sets ?? []).some((s) => {
          const [k, v = ""] = s.split(" = ");
          return k === prop && !RESET.test(v.trim());
        }),
    );

  // 4. preconditionPath: openers that make each gate of an element true.
  let reached = 0;
  const memo = new Map<string, string[] | null>();
  // A path computed while an ancestor was on the stack may have had its best
  // opener cut off by the cycle (Revoke -> leaseModal -> Cancel-4 -> Revoke).
  // Caching that provisional answer starved every later caller, so only paths
  // computed without hitting the stack are memoised.
  let cycleCut = 0;
  const pathFor = (el: ElementNode, stack: Set<string>): string[] | null => {
    if (memo.has(el.id)) return memo.get(el.id)!;
    if (stack.has(el.id)) {
      cycleCut++;
      return null;
    }
    const cutsBefore = cycleCut;
    stack.add(el.id);
    const out: string[] = [];
    for (const { comp, gate } of scopedGates(el)) {
      const openersOf = revealers.get(comp);
      // an earlier step already opened this gate
      if (out.some((id) => (openersOf?.get(gate) ?? []).some((o) => o.id === id))) continue;
      const candidates = (openersOf?.get(gate) ?? []).filter((o) => o.id !== el.id);
      if (!candidates.length) continue; // no opener: assume the gate already holds (data / loading flags)
      const best = [...candidates]
        .map((o) => ({ o, p: pathFor(o, stack) }))
        .filter((x): x is { o: ElementNode; p: string[] } => x.p !== null && !x.p.includes(el.id))
        .sort(
          (a, b) =>
            // a nameless opener (`getByRole('link')`) only when nothing named exists
            Number((a.o.locators?.[0]?.priority ?? 9) >= 6) - Number((b.o.locators?.[0]?.priority ?? 9) >= 6) ||
            Number(a.o.ambiguity?.strictModeRisk ?? false) - Number(b.o.ambiguity?.strictModeRisk ?? false) ||
            a.p.length - b.p.length ||
            (a.o.locators?.[0]?.priority ?? 9) - (b.o.locators?.[0]?.priority ?? 9) ||
            a.o.id.localeCompare(b.o.id),
        )[0];
      // No opener whose own path is usable (every candidate loops back): treat
      // this gate like a data condition that already holds, rather than
      // discarding the whole path, which would also drop gates that ARE reachable.
      if (!best) continue;
      for (const id of [...best.p, best.o.id]) if (!out.includes(id)) out.push(id);
    }
    stack.delete(el.id);
    if (cycleCut === cutsBefore) memo.set(el.id, out);
    return out;
  };

  for (const el of elements) {
    if (!scopedGates(el).length) continue;
    const p = pathFor(el, new Set());
    if (!p || !p.length) continue;
    const add = p.filter((id) => !el.hints.preconditionPath.includes(id));
    if (!add.length) continue;
    el.hints.preconditionPath = [...el.hints.preconditionPath, ...add];
    el.hints.preconditionSteps = [
      ...el.hints.preconditionSteps,
      ...add.map((id) => stepFor(byId.get(id)!, el, scopedGates(el).map((s) => s.gate), fillersOf)),
    ];
    el.hints.preconditionRefs = [
      ...el.hints.preconditionRefs,
      ...add.map((id) => {
        const n = byId.get(id)!;
        return `${n.file}:${n.line}`;
      }),
    ];
    reached++;
  }
  return { elements: facts.size, revealing, reached, bridged, busOpeners, parentOpeners };
}

/** One source-free step: the opener's locator, its action, and the state it sets. */
function stepFor(
  opener: ElementNode,
  target: ElementNode,
  allGates?: string[],
  fillersOf?: (comp: string, prop: string) => ElementNode[],
): string {
  const loc = opener.locators?.[0]?.expression ?? opener.label;
  const targetGates = new Set(allGates ?? target.visibility?.gates ?? []);
  const revealed = (opener.effects.reveals ?? []).map((r) => r.gate);
  // The gate this step opens: one of the target's own, or, for a step that
  // prepares a later opener, the gate(s) it reveals for that opener.
  const forTarget = revealed.filter((g) => targetGates.has(g));
  const opened = forTarget.length ? forTarget : revealed.slice(0, 2);
  const gates = new Set(opened);
  const why = opened.map((g) => `\`${g}\``);
  // Only the assignments that bear on the gates this step opens.
  const gateText = [...gates].join(" ").replace(/ngIf:|ngTemplate:/g, " ");
  const relevant = (opener.effects.sets ?? []).filter((s) => {
    if (s.startsWith("opens <ng-template ")) return gateText.includes(s.slice("opens <ng-template ".length, -1));
    const prop = s.split(" = ")[0]!.replace(/[.$]/g, "\\$&");
    return new RegExp(`(^|[^\\w.])${prop}(?!\\w)`).test(gateText);
  });
  const sets = relevant.length ? ` (${relevant.map((s) => `\`${s}\``).join(", ")})` : "";
  const chosen = opener.effects.sets?.some((s) => s.endsWith("= <chosen option>"));
  const verb =
    opener.kind === "select-trigger" || opener.kind === "native-select" || chosen
      ? "choose the option that satisfies the gate in"
      : opener.actions.includes("click")
        ? "click"
        : (opener.actions[0] ?? "use");
  // A step through a repeated opener must say so: the designer of a packet
  // that lists the opener only as a reach step never sees its §5.3 entry, so
  // a bare `Open Root` walked straight into a strict-mode collision.
  const repeat = opener.visibility?.repeated
    ? " — STRICT-MODE RISK: this opener repeats per row (*ngFor), so the locator matches once per row; scope it or get a Gate B ruling before acting"
    : "";
  // A handler that also raises an error/warning toast has a validation branch:
  // it advances only when the fields it checks are filled. Saying so stops a
  // designer from clicking Continue on an empty form and calling that a step.
  const req = opener.effects.requires ?? [];
  const named = req.map((p) => {
    const f = fillersOf?.(opener.component, p) ?? [];
    return f.length ? `\`${p}\` (set by ${f.map((x) => `\`${x.locators?.[0]?.expression ?? x.label}\``).join(" or ")})` : `\`${p}\` (no input in the graph sets it — ask)`;
  });
  const guarded = named.length
    ? ` — GUARDED: the handler returns early unless ${named.join(", ")} ${named.length > 1 ? "are" : "is"} set; fill ${named.length > 1 ? "them" : "it"} first`
    : (opener.effects.calls ?? []).some((c) => /Toast\w*\.(error|warning|warn)$/i.test(c))
      ? " — GUARDED: the handler also raises an error toast, so it likely validates input and will not advance until the fields it checks are filled; fill them first (their locators are in this packet or must be asked for)"
      : "";
  return `${verb} \`${loc}\`${sets} — reveals ${why.join(", ") || "the gated block"} (inferred from the handler, not observed)${repeat}${guarded}`;
}

function valueText(v: Value): string {
  if (v.kind === "lit") return typeof v.v === "string" ? `'${v.v}'` : String(v.v);
  if (v.kind === "toggle") return "!<current> (toggle)";
  if (v.kind === "chosen") return "<chosen option>";
  if (v.kind === "fetched") return "<fetched from the response>";
  return "<computed>";
}

// -- class reading -----------------------------------------------------------

function readClass(file: string, className: string): ClassInfo | null {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let cls: ts.ClassDeclaration | null = null;
  const visit = (n: ts.Node) => {
    if (ts.isClassDeclaration(n) && n.name?.text === className) cls = n;
    else ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!cls) return null;
  const methods = new Map<string, ts.FunctionLikeDeclaration>();
  const injected = new Map<string, string>();
  const viewChildren = new Map<string, string>();
  const outputs = new Map<string, string>();
  for (const m of (cls as ts.ClassDeclaration).members) {
    if (ts.isPropertyDeclaration(m) && m.name && ts.isIdentifier(m.name)) {
      const decos = ((ts as unknown as { getDecorators?: (n: ts.Node) => readonly ts.Decorator[] | undefined })
        .getDecorators?.(m) ?? (m as unknown as { decorators?: ts.Decorator[] }).decorators ?? []) as readonly ts.Decorator[];
      for (const d of decos) {
        const e = d.expression;
        if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "ViewChild") {
          const a = e.arguments[0];
          if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) viewChildren.set(m.name.text, a.text);
        }
        if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Output") {
          const a = e.arguments[0];
          outputs.set(m.name.text, a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) ? a.text : m.name.text);
        }
      }
    }
    if ((ts.isMethodDeclaration(m) || ts.isGetAccessor(m)) && m.name && ts.isIdentifier(m.name) && m.body)
      methods.set(m.name.text, m);
    if (ts.isPropertyDeclaration(m) && m.name && ts.isIdentifier(m.name) && m.initializer &&
        (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer)))
      methods.set(m.name.text, m.initializer);
    if (ts.isConstructorDeclaration(m))
      for (const p of m.parameters)
        if (ts.isIdentifier(p.name) && p.type && ts.isTypeReferenceNode(p.type))
          injected.set(p.name.text, p.type.typeName.getText(sf));
  }
  const imports = new Map<string, string>();
  for (const st of sf.statements)
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause?.namedBindings &&
        ts.isNamedImports(st.importClause.namedBindings))
      for (const el of st.importClause.namedBindings.elements) imports.set(el.name.text, st.moduleSpecifier.text);
  const getters = new Map<string, string>();
  for (const m of (cls as ts.ClassDeclaration).members)
    if (ts.isGetAccessor(m) && m.name && ts.isIdentifier(m.name) && m.body?.statements.length === 1) {
      const st = m.body.statements[0]!;
      if (ts.isReturnStatement(st) && st.expression) getters.set(m.name.text, st.expression.getText(sf).replace(/\bthis\./g, ""));
    }
  return { methods, injected, viewChildren, outputs, imports, file, getters, sf };
}

// -- handler analysis --------------------------------------------------------

/**
 * A template handler is an Angular expression, not TypeScript, but its common
 * forms parse as TS: `open()`, `a = true; load()`, `kind = $event`.
 */
function analyseTemplateHandler(src: string, cls: ClassInfo | null, f: HandlerFacts) {
  const sf = ts.createSourceFile("h.ts", src, ts.ScriptTarget.Latest, true);
  for (const st of sf.statements) walk(st, cls, f, 0, true);
}

function propOf(e: ts.Expression, template: boolean): string | null {
  // this.a.b / a.b (template scope) -> "a.b"
  const parts: string[] = [];
  let cur: ts.Expression = e;
  while (ts.isPropertyAccessExpression(cur)) {
    parts.unshift(cur.name.text);
    cur = cur.expression;
  }
  if (cur.kind === ts.SyntaxKind.ThisKeyword) return parts.length ? parts.join(".") : null;
  if (template && ts.isIdentifier(cur)) return [cur.text, ...parts].join(".");
  return null;
}

function literalOf(e: ts.Expression, params?: Map<string, Value>): Value {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { kind: "lit", v: e.text };
  if (ts.isNumericLiteral(e)) return { kind: "lit", v: Number(e.text) };
  if (e.kind === ts.SyntaxKind.TrueKeyword) return { kind: "lit", v: true };
  if (e.kind === ts.SyntaxKind.FalseKeyword) return { kind: "lit", v: false };
  if (e.kind === ts.SyntaxKind.NullKeyword) return { kind: "lit", v: null };
  if (ts.isIdentifier(e) && e.text === "$event") return { kind: "chosen" };
  // a method parameter carries whatever the caller passed (`onSearch($event)` -> `this.term = value`)
  if (ts.isIdentifier(e) && params?.has(e.text)) return params.get(e.text)!;
  return { kind: "other" };
}

function walk(
  node: ts.Node,
  cls: ClassInfo | null,
  f: HandlerFacts,
  depth: number,
  template: boolean,
  params: Map<string, Value> = new Map(),
) {
  const visit = (n: ts.Node): void => {
    // early-exit validation guards in class methods
    if (!template && ts.isIfStatement(n)) {
      const req = guardProps(n);
      if (req.length) {
        f.requires ??= new Set();
        for (const p of req) f.requires.add(p);
      }
    }
    // assignments
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const p = propOf(n.left, template);
      if (p) {
        let v = literalOf(n.right, params);
        // `this.preview = await firstValueFrom(this.api.previewQuery(sql))`:
        // data the app fetched in response to the click — achievable given
        // valid input, so it can satisfy a gate like any user-chosen value.
        if (v.kind === "other" && !template && /\bawait\b|firstValueFrom|lastValueFrom/.test(n.right.getText()))
          v = { kind: "fetched" };
        if (v.kind === "other" && ts.isPrefixUnaryExpression(n.right) &&
            n.right.operator === ts.SyntaxKind.ExclamationToken && propOf(n.right.operand, template) === p)
          v = { kind: "toggle" };
        // A caller-chosen value (a parameter the caller fills: the type picked
        // by "+ New … policy") outranks an earlier reset in the same handler.
        if (!f.sets.has(p) || f.sets.get(p)!.kind === "other" || v.kind === "chosen" || v.kind === "fetched") f.sets.set(p, v);
      }
    }
    // `true ? confirm() : close()` — after an output bridge substitutes the
    // emitted literal for `$event`, only the branch it selects runs.
    if (ts.isConditionalExpression(n)) {
      const c = n.condition.kind;
      if (c === ts.SyntaxKind.TrueKeyword) return visit(n.whenTrue);
      if (c === ts.SyntaxKind.FalseKeyword) return visit(n.whenFalse);
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      // this.parent?.m(...) / this.params.context.(component)parent.m(...):
      // an ag-Grid cell renderer calling the page that owns the grid
      if (ts.isPropertyAccessExpression(callee) &&
          /^this\.(parent|params\??\.context\??\.(parent|componentParent))\??$/.test(callee.expression.getText().replace(/\s+/g, ""))) {
        f.parentCalls ??= [];
        if (!f.parentCalls.includes(callee.name.text)) f.parentCalls.push(callee.name.text);
      }
      // this.<output>.emit(v): the event raised to the host tag
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "emit" &&
          ts.isPropertyAccessExpression(callee.expression) &&
          callee.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
        f.emits ??= [];
        f.emits.push({ prop: callee.expression.name.text, value: n.arguments[0] ? literalOf(n.arguments[0], params) : { kind: "other" } });
      }
      // this.m() / m() in a template
      let own: string | null = null;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword) own = callee.name.text;
      else if (template && ts.isIdentifier(callee)) own = callee.text;
      if (own && cls?.methods.has(own) && depth < MAX_DEPTH) {
        const m = cls.methods.get(own)!;
        const bound = new Map<string, Value>();
        m.parameters.forEach((p, i) => {
          const a = n.arguments[i];
          if (!ts.isIdentifier(p.name)) return;
          // an argument we cannot evaluate is still the caller's choice
          const v = a ? literalOf(a, params) : ({ kind: "chosen" } as Value);
          bound.set(p.name.text, v.kind === "other" ? { kind: "chosen" } : v);
        });
        if (m.body) walk(m.body, cls, f, depth + 1, false, bound);
      }
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const recvProp = propOf(callee.expression, template);
        const recvRoot = recvProp?.split(".")[0] ?? null;
        const arg0 = n.arguments[0];
        // modalService.open(this.xTpl) where xTpl is @ViewChild("ref"): stamps out <ng-template #ref>
        if (method === "open" && arg0) {
          const p = propOf(arg0, template);
          const ref = p ? cls?.viewChildren.get(p) : undefined;
          if (ref) f.sets.set(`#${ref}`, { kind: "lit", v: true });
        }
        // modal.close(...) / modal.dismiss(...) inside the dialog's own template
        if ((method === "close" || method === "dismiss") && template && ts.isIdentifier(callee.expression) &&
            /modal|dialog|ref/i.test(callee.expression.text))
          f.closes = true;
        // ...and from the class: this.activeModal.close(), this.modalRef.dismiss(), this.modalService.dismissAll().
        // Designers got "effects: none recorded" for every Cancel/Close that dismissed an NgbModal this way.
        if (((method === "close" || method === "dismiss") && recvRoot && /modal|dialog|ref$/i.test(recvRoot)) ||
            (method === "dismissAll" && recvRoot && /modal/i.test(recvRoot)))
          f.closes = true;
        // router.navigate(['/a', x]) / navigateByUrl('/a')
        if ((method === "navigate" || method === "navigateByUrl") && arg0) {
          if (ts.isArrayLiteralExpression(arg0)) {
            const lits = arg0.elements.filter((x): x is ts.StringLiteral => ts.isStringLiteral(x)).map((x) => x.text);
            if (lits.length && arg0.elements.length === lits.length) f.navigatesTo.add(joinPath(lits));
          } else if (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0)) f.navigatesTo.add(arg0.text);
        }
        // toastr.success('msg') / this.toast.error('msg')
        if (/^(success|error|info|warning|show)$/.test(method) && recvRoot && /toast/i.test(recvRoot) && arg0 &&
            (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0)))
          f.toasts.push({ level: method, message: arg0.text, dynamic: false });
        // messageService.add({ severity, detail: '...' })
        if (method === "add" && recvRoot && /message/i.test(recvRoot) && arg0 && ts.isObjectLiteralExpression(arg0)) {
          const get = (k: string) => {
            const pr = arg0.properties.find(
              (x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && x.name.getText() === k,
            );
            return pr && (ts.isStringLiteral(pr.initializer) || ts.isNoSubstitutionTemplateLiteral(pr.initializer))
              ? pr.initializer.text
              : null;
          };
          const msg = get("detail") ?? get("summary");
          if (msg) f.toasts.push({ level: get("severity") ?? "default", message: msg, dynamic: false });
        }
        // this.<injected>.<method>(...)
        if (recvProp && cls?.injected.has(recvProp) && !/^(navigate|navigateByUrl)$/.test(method)) {
          const type = cls.injected.get(recvProp)!;
          if (!/^(Router|ActivatedRoute|ChangeDetectorRef|NgZone|ElementRef|Renderer2|FormBuilder|TranslateService)$/.test(type))
            f.calls.add(`${type}.${method}`);
        }
      }
    }
    // do not descend into nested function bodies passed as callbacks of
    // subscribe()? They still run, so do descend: the flag set in
    // `.subscribe(() => this.loading = false)` is real, just later.
    ts.forEachChild(n, visit);
  };
  visit(node);
}

function joinPath(parts: string[]): string {
  const s = parts.join("/").replace(/\/+/g, "/");
  return s.startsWith("/") ? s : `/${s}`;
}

// -- gate evaluation ---------------------------------------------------------

type Tri = true | false | null;

/**
 * Evaluate an `*ngIf` expression against a handler's assignments.
 *
 * Returns true only when the handler drives at least one atom and the whole
 * expression holds with untouched atoms assumed true; false when an atom it
 * drives makes the expression false; null when it does not bear on the gate.
 */
export function evaluateGate(expr: string, sets: Map<string, Value>): Tri {
  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile("g.ts", `(${expr.replace(/\s+as\s+\w+$/, "")})`, ts.ScriptTarget.Latest, true);
  } catch {
    return null;
  }
  const st = sf.statements[0];
  if (!st || !ts.isExpressionStatement(st)) return null;
  let touched = false;

  const val = (e: ts.Expression): { known: boolean; v?: unknown; chosen?: boolean } => {
    const p = propOf(e, true);
    if (p && sets.has(p)) {
      const s = sets.get(p)!;
      touched = true;
      if (s.kind === "lit") return { known: true, v: s.v };
      if (s.kind === "chosen" || s.kind === "fetched") return { known: false, chosen: true };
      return { known: false };
    }
    const l = literalOf(e);
    if (l.kind === "lit") return { known: true, v: l.v };
    return { known: false };
  };

  const ev = (e: ts.Expression): Tri => {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    // `!!preview?.Success` is a truthiness test, not a negative gate
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken &&
        ts.isPrefixUnaryExpression(e.operand) && e.operand.operator === ts.SyntaxKind.ExclamationToken)
      return ev(e.operand.operand);
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      // `!loading`, `!collapsed`: negative gates are open by default, so a
      // handler clearing the flag does not "reveal" anything; setting it hides.
      const r = ev(e.operand);
      return r === true ? false : null;
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
        const a = ev(e.left), b = ev(e.right);
        if (a === false || b === false) return false;
        if (a === true || b === true) return true; // the other side is untouched: assumed to hold
        return null;
      }
      if (op === ts.SyntaxKind.BarBarToken) {
        const a = ev(e.left), b = ev(e.right);
        if (a === true || b === true) return true;
        if (a === false && b === false) return false;
        return null;
      }
      const eq = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(op);
      const ne = [ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(op);
      if (eq || ne) {
        const l = val(e.left), r = val(e.right);
        // `kind === 'x'` where the user chooses kind: choosing that option satisfies it
        if ((l.chosen && r.known) || (r.chosen && l.known)) return eq ? true : null;
        if (l.known && r.known) {
          const same = l.v === r.v;
          // `view !== 'secret'` holds by default; another value does not reveal it
          return eq ? same : same ? false : null;
        }
        return null;
      }
      return null;
    }
    // bare atom: `showX`, `this.showX`, `a.b`
    const p = propOf(e, true);
    if (p) {
      if (sets.has(p)) {
        const s = sets.get(p)!;
        touched = true;
        if (s.kind === "lit") return Boolean(s.v);
        if (s.kind === "toggle") return true; // a toggle opens a closed block
        if (s.kind === "chosen" || s.kind === "fetched") return true;
        return null;
      }
      // `preview?.Success` where `preview` itself came from a response
      const base = p.split(".")[0]!;
      if (base !== p && (sets.get(base)?.kind === "chosen" || sets.get(base)?.kind === "fetched")) {
        touched = true;
        return true;
      }
      return null;
    }
    return null;
  };

  const r = ev(st.expression);
  return touched ? r : null;
}

/** A literal as source text, for substituting an emitted value into a host handler. */
function litSource(v: string | number | boolean | null): string {
  if (typeof v === "string") return JSON.stringify(v);
  return String(v);
}
