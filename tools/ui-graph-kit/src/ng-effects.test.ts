/**
 * Angular click outcomes and in-template reach paths (ng-effects.ts).
 *
 * Mirrors the three shapes that left ArconPasswordApp's E2E packets with no
 * oracle and no reach steps: a flag-gated panel (Manage Widgets → Close), a
 * dialog stamped out from `<ng-template #ref>` by `modalService.open`, and a
 * value arriving through a method parameter.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { evaluateGate, ngEffects } from "./ng-effects.js";
import type { ElementNode, GraphNode } from "./types.js";

const lit = (v: string | number | boolean | null) => ({ kind: "lit" as const, v });

test("evaluateGate: a flag set true reveals its gate; false hides it", () => {
  assert.equal(evaluateGate("showManageWidgets", new Map([["showManageWidgets", lit(true)]])), true);
  assert.equal(evaluateGate("showManageWidgets", new Map([["showManageWidgets", lit(false)]])), false);
  assert.equal(evaluateGate("showManageWidgets", new Map([["other", lit(true)]])), null);
});

test("evaluateGate: equality against a literal, and a user-chosen value", () => {
  assert.equal(evaluateGate("kind === 'branch-branch'", new Map([["kind", lit("branch-branch")]])), true);
  assert.equal(evaluateGate("kind === 'branch-branch'", new Map([["kind", lit("env-env")]])), false);
  assert.equal(evaluateGate("kind === 'branch-branch'", new Map([["kind", { kind: "chosen" as const }]])), true);
});

test("evaluateGate: negative gates are open by default, never 'revealed'", () => {
  assert.equal(evaluateGate("!isLoading", new Map([["isLoading", lit(false)]])), null);
  assert.equal(evaluateGate("!isLoading", new Map([["isLoading", lit(true)]])), false);
  assert.equal(evaluateGate("view !== 'secret'", new Map([["view", lit("root")]])), null);
  assert.equal(evaluateGate("view !== 'secret'", new Map([["view", lit("secret")]])), false);
});

test("evaluateGate: untouched conjuncts are assumed to hold", () => {
  assert.equal(evaluateGate("editing && environments.length", new Map([["editing", lit(true)]])), true);
  assert.equal(evaluateGate("editing && environments.length", new Map([["editing", lit(false)]])), false);
});

function el(id: string, line: number, extra: Partial<ElementNode>): ElementNode {
  return {
    id: `element:app:c.component.html:${line}:button:${id}`,
    type: "element",
    label: `button[${id}]`,
    app: "app",
    file: "c.component.html",
    line,
    component: "component:app:c.component.ts#CComponent",
    tag: "button",
    kind: "button",
    role: "button",
    actions: ["click"],
    name: { value: id, source: "text", dynamic: false },
    attrs: {},
    handlers: {},
    states: {},
    visibility: { gates: [], repeated: false, behindOverlay: false },
    scope: { chain: [], portal: false, container: null },
    validation: [],
    locators: [{ strategy: "getByRole", expression: `page.getByRole('button', { name: '${id}', exact: true })`, priority: 1, stable: true }],
    ambiguity: { duplicates: [], strictModeRisk: false },
    fragility: { score: 0, reasons: [] },
    effects: { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: false },
    hints: {
      needsTestId: false, suggestedTestId: null, debounceMs: null, routes: ["/c"],
      preconditionPath: [], preconditionSteps: [], preconditionRefs: [], settleOn: [],
      assertOn: { empty: [], error: [] },
    },
    ...extra,
  } as unknown as ElementNode;
}

test("ngEffects: handlers, reveals, dialogs, parameters and reach paths", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-"));
  fs.writeFileSync(
    path.join(root, "c.component.ts"),
    `
    export class CComponent {
      @ViewChild("createModal", { static: true }) createTpl: TemplateRef<any>;
      showPanel = false;
      constructor(private modalService: NgbModal, private api: ThingHttpService, private router: Router) {}
      openPanel() { this.showPanel = true; this.load(); }
      private load() { this.api.getThings(1); }
      closePanel() { this.showPanel = false; }
      openCreate() { this.modalService.open(this.createTpl); }
      save() { this.api.createThing({}); this.router.navigate(['/things']); }
      pick(value: string) { this.mode = value; }
    }`,
  );
  const open = el("Open", 1, { handlers: { onClick: "openPanel()" } });
  const close = el("Close", 3, { handlers: { onClick: "closePanel()" }, visibility: { gates: ["ngIf:showPanel"], repeated: false, behindOverlay: false } });
  const newBtn = el("New", 5, { handlers: { onClick: "openCreate()" }, visibility: { gates: ["ngIf:showPanel"], repeated: false, behindOverlay: false } });
  const save = el("Save", 9, { handlers: { onClick: "save()" }, visibility: { gates: ["ngTemplate:#createModal"], repeated: false, behindOverlay: false } });
  const chooser = el("Mode", 12, { handlers: { onNgModelChange: "pick($event)" } });
  const advanced = el("Advanced", 14, { visibility: { gates: ["ngIf:mode === 'advanced'"], repeated: false, behindOverlay: false } });
  const nodes = [
    { id: "component:app:c.component.ts#CComponent", type: "component", label: "CComponent", name: "CComponent", file: "c.component.ts" },
    open, close, newBtn, save, chooser, advanced,
  ] as unknown as GraphNode[];

  const r = ngEffects(root, nodes, []);
  assert.ok(r.elements >= 4);

  assert.deepEqual(open.effects.sets, ["showPanel = true"]);
  assert.deepEqual(open.effects.calls, ["ThingHttpService.getThings"], "followed into this.load()");
  assert.equal(open.effects.reveals?.[0]?.gate, "ngIf:showPanel");
  assert.equal(close.effects.hides?.[0]?.gate, "ngIf:showPanel");
  assert.deepEqual(save.effects.navigatesTo, ["/things"]);
  assert.ok(save.effects.calls?.includes("ThingHttpService.createThing"));

  // reach: Close needs Open; Save needs Open then New (the dialog opener sits in the panel)
  assert.deepEqual(close.hints.preconditionPath, [open.id]);
  assert.deepEqual(save.hints.preconditionPath, [open.id, newBtn.id]);
  assert.match(save.hints.preconditionSteps[1]!, /opens <ng-template #createModal>/);

  // a value that arrives through a parameter: pick($event) -> this.mode = value
  assert.equal(chooser.effects.reveals?.[0]?.gate, "ngIf:mode === 'advanced'");
  assert.deepEqual(advanced.hints.preconditionPath, [chooser.id]);
  assert.match(advanced.hints.preconditionSteps[0]!, /^choose the option/);
});

test("ngEffects: a child component behind its host tag's *ngIf inherits the parent's opener", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-host-"));
  fs.writeFileSync(path.join(root, "p.component.ts"), `export class PComponent { showBuilder = false; open() { this.showBuilder = true; } }`);
  fs.writeFileSync(path.join(root, "c.component.ts"), `export class CComponent { }`);
  const opener = el("New Report", 3, {
    component: "component:app:p.component.ts#PComponent",
    file: "p.component.html",
    handlers: { onClick: "open()" },
  } as Partial<ElementNode>);
  const inner = el("Write SQL", 7, { component: "component:app:c.component.ts#CComponent", file: "c.component.html" } as Partial<ElementNode>);
  const nodes = [
    { id: "component:app:p.component.ts#PComponent", type: "component", label: "PComponent", name: "PComponent", file: "p.component.ts" },
    { id: "component:app:c.component.ts#CComponent", type: "component", label: "CComponent", name: "CComponent", file: "c.component.ts" },
    opener, inner,
  ] as unknown as GraphNode[];
  const edges = [{ id: "e1", type: "RENDERS", from: "component:app:p.component.ts#PComponent", to: "component:app:c.component.ts#CComponent",
    meta: { reach: "conditional", condition: "showBuilder" } }] as unknown as import("./types.js").Edge[];
  ngEffects(root, nodes, edges);
  assert.equal(opener.effects.reveals?.[0]?.gate, "ngIf:showBuilder");
  assert.deepEqual(inner.hints.preconditionPath, [opener.id]);
  assert.match(String((inner.visibility as { hostGates?: string[] }).hostGates?.[0]), /showBuilder/);
});

test("ngEffects: a reach step through a repeated opener carries a strict-mode warning", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-rep-"));
  fs.writeFileSync(path.join(root, "c.component.ts"), `export class CComponent { view = 'landing'; openRoot() { this.view = 'root'; } }`);
  const opener = el("Open Root", 2, {
    handlers: { onClick: "openRoot()" },
    visibility: { gates: [], repeated: true, behindOverlay: false },
  });
  const inner = el("Import", 6, { visibility: { gates: ["ngIf:view === 'root'"], repeated: false, behindOverlay: false } });
  const nodes = [
    { id: "component:app:c.component.ts#CComponent", type: "component", label: "CComponent", name: "CComponent", file: "c.component.ts" },
    opener, inner,
  ] as unknown as GraphNode[];
  ngEffects(root, nodes, []);
  assert.deepEqual(inner.hints.preconditionPath, [opener.id]);
  assert.match(inner.hints.preconditionSteps[0]!, /STRICT-MODE RISK: this opener repeats per row/);
});

test("ngEffects: a reach step through a handler with an error toast is marked GUARDED", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-guard-"));
  fs.writeFileSync(
    path.join(root, "c.component.ts"),
    `export class CComponent { step = 1; constructor(private toast: ToastMsgService) {} next() { if (!this.name) { this.toast.error("x"); return; } this.step = 2; } }`,
  );
  const cont = el("Continue", 2, { handlers: { onClick: "next()" } });
  const save = el("Save", 6, { visibility: { gates: ["ngIf:step === 2"], repeated: false, behindOverlay: false } });
  const nodes = [
    { id: "component:app:c.component.ts#CComponent", type: "component", label: "CComponent", name: "CComponent", file: "c.component.ts" },
    cont, save,
  ] as unknown as GraphNode[];
  ngEffects(root, nodes, []);
  assert.deepEqual(save.hints.preconditionPath, [cont.id]);
  assert.match(save.hints.preconditionSteps[0]!, /GUARDED: the handler returns early unless `name` \(no input in the graph sets it — ask\)/);
});

test("ngEffects: a guard's checked properties are recorded and named in the reach step", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-req-"));
  fs.writeFileSync(
    path.join(root, "c.component.ts"),
    `export class CComponent { step = 1; name = ''; typeId = 0;
       constructor(private toast: ToastMsgService) {}
       next() { if (!this.name?.trim() || !this.typeId) { this.toast.error("x"); return; } this.step = 2; } }`,
  );
  const nameInput = el("Name", 1, { handlers: { onNgModelChange: "name = $event" } });
  const cont = el("Continue", 2, { handlers: { onClick: "next()" } });
  const save = el("Save", 6, { visibility: { gates: ["ngIf:step === 2"], repeated: false, behindOverlay: false } });
  const nodes = [
    { id: "component:app:c.component.ts#CComponent", type: "component", label: "CComponent", name: "CComponent", file: "c.component.ts" },
    nameInput, cont, save,
  ] as unknown as GraphNode[];
  ngEffects(root, nodes, []);
  assert.deepEqual(cont.effects.requires, ["name", "typeId"]);
  const step = save.hints.preconditionSteps.find((s) => /Continue/.test(s))!;
  assert.match(step, /GUARDED: the handler returns early unless `name` \(set by `page\.getByRole\('button', \{ name: 'Name'/);
  assert.match(step, /`typeId` \(no input in the graph sets it — ask\)/);
});

test("ngEffects: a shared modal's Confirm is bridged to the host's (output) handler", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-bridge-"));
  fs.writeFileSync(path.join(root, "m.component.ts"),
    `export class ModalComponent { @Output("modalResult") modalResult = new EventEmitter<any>();
       modalClick(v: boolean) { this.modalResult.emit(v); } }`);
  fs.writeFileSync(path.join(root, "p.component.ts"),
    `export class PComponent {
       @ViewChild("deleteProjectModal") deleteTpl: TemplateRef<any>;
       constructor(private modalService: NgbModal, private api: ProjectHttpService) {}
       openDeleteModal() { this.modalService.open(this.deleteTpl); }
       confirmDelete() { this.api.deleteProject(1); }
       closeDeleteModal() { this.api.noop(); } }`);
  const P = "component:app:p.component.ts#PComponent";
  const M = "component:app:m.component.ts#ModalComponent";
  const opener = el("Delete", 3, { component: P, file: "p.component.html", handlers: { onClick: "openDeleteModal()" } } as Partial<ElementNode>);
  const yes = el("Yes", 20, { component: M, file: "m.component.html", handlers: { onClick: "modalClick(true)" } } as Partial<ElementNode>);
  const no = el("No", 17, { component: M, file: "m.component.html", handlers: { onClick: "modalClick(false)" } } as Partial<ElementNode>);
  const nodes = [
    { id: P, type: "component", label: "PComponent", name: "PComponent", file: "p.component.ts" },
    { id: M, type: "component", label: "ModalComponent", name: "ModalComponent", file: "m.component.ts" },
    opener, yes, no,
  ] as unknown as GraphNode[];
  const edges = [{ id: "e1", type: "BINDS_OUTPUTS", from: P, to: M,
    meta: { outputs: [{ name: "modalResult", source: "$event ? confirmDelete() : closeDeleteModal()" }],
            gates: ["ngTemplate:#deleteProjectModal"], file: "p.component.html", line: 43 } }] as unknown as import("./types.js").Edge[];
  const r = ngEffects(root, nodes, edges);
  assert.equal(r.bridged, 2);
  const byLabel = (id: string) => nodes.find((n) => n.id === `${id}~via~p.component.html:43`) as unknown as ElementNode;
  const yesB = byLabel(yes.id);
  const noB = byLabel(no.id);
  assert.deepEqual(yesB.effects.calls, ["ProjectHttpService.deleteProject"], "Yes runs the true branch only");
  assert.deepEqual(noB.effects.calls, ["ProjectHttpService.noop"], "No runs the false branch only");
  assert.deepEqual(yesB.hints.preconditionPath, [opener.id], "reached through the host's opener");
  assert.equal((yesB.hints as { bridgedFrom?: string }).bridgedFrom, yes.id);
});

test("ngEffects: an event-bus emit opens a subscriber's gate, and a getter gate is evaluated through fetched data", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-bus-"));
  fs.writeFileSync(path.join(root, "bus.service.ts"),
    `export class BusService { private create = new Subject<string>();
       emitCreate(t: string) { this.create.next(t); }
       listenCreate() { return this.create.asObservable(); } }`);
  fs.writeFileSync(path.join(root, "list.component.ts"),
    `import { BusService } from "./bus.service";
     export class ListComponent { constructor(private bus: BusService) {} newPolicy() { this.bus.emitCreate("access"); } }`);
  fs.writeFileSync(path.join(root, "wiz.component.ts"),
    `import { BusService } from "./bus.service";
     export class WizComponent { policyType = ''; preview: any = null;
       constructor(private bus: BusService, private api: Api) {}
       ngOnInit() { this.bus.listenCreate().pipe(x).subscribe((t: string) => this.open(t)); }
       open(t: string) { this.policyType = ''; this.policyType = t; }
       get hasPreview(): boolean { return !!this.preview?.Success; }
       async run() { this.preview = await firstValueFrom(this.api.previewQuery()); } }`);
  const L = "component:app:list.component.ts#ListComponent";
  const W = "component:app:wiz.component.ts#WizComponent";
  const newBtn = el("New", 1, { component: L, file: "list.component.html", handlers: { onClick: "newPolicy()" }, hints: { ...el("x", 0, {}).hints, routes: ["/p"] } } as Partial<ElementNode>);
  const step = el("Step", 5, { component: W, file: "wiz.component.html", visibility: { gates: ["ngIf:policyType"], repeated: false, behindOverlay: false }, hints: { ...el("x", 0, {}).hints, routes: ["/p"] } } as Partial<ElementNode>);
  const runBtn = el("Preview", 6, { component: W, file: "wiz.component.html", handlers: { onClick: "run()" }, hints: { ...el("x", 0, {}).hints, routes: ["/p"] } } as Partial<ElementNode>);
  const chart = el("Chart", 7, { component: W, file: "wiz.component.html", visibility: { gates: ["ngIf:hasPreview"], repeated: false, behindOverlay: false }, hints: { ...el("x", 0, {}).hints, routes: ["/p"] } } as Partial<ElementNode>);
  const nodes = [
    { id: L, type: "component", label: "ListComponent", name: "ListComponent", file: "list.component.ts" },
    { id: W, type: "component", label: "WizComponent", name: "WizComponent", file: "wiz.component.ts" },
    newBtn, step, runBtn, chart,
  ] as unknown as GraphNode[];
  const r = ngEffects(root, nodes, []);
  assert.ok(r.busOpeners >= 1);
  assert.deepEqual(step.hints.preconditionPath, [newBtn.id], "the bus emitter opens the wizard");
  assert.deepEqual(chart.hints.preconditionPath, [runBtn.id], "the getter gate opens through the fetched preview");
  assert.match(chart.hints.preconditionSteps[0]!, /^click /, "a fetched value is clicked, not 'chosen'");
});

test("ngEffects: a grid cell's this.parent?.m() runs the page method that renders it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-cell-"));
  fs.writeFileSync(path.join(root, "cell.component.ts"), `export class CellComponent { parent: any; generate() { this.parent?.generateCredential(this.row); } }`);
  fs.writeFileSync(path.join(root, "page.component.ts"),
    `export class PageComponent { @ViewChild("leaseModal") leaseTpl: TemplateRef<any>;
       constructor(private modalService: NgbModal) {}
       generateCredential(row: any) { this.modalService.open(this.leaseTpl); } }`);
  const C = "component:app:cell.component.ts#CellComponent";
  const P = "component:app:page.component.ts#PageComponent";
  const gen = el("Generate", 3, { component: C, file: "cell.component.html", handlers: { onClick: "generate()" } } as Partial<ElementNode>);
  const inModal = el("Request", 9, { component: P, file: "page.component.html", visibility: { gates: ["ngTemplate:#leaseModal"], repeated: false, behindOverlay: false } } as Partial<ElementNode>);
  const nodes = [
    { id: C, type: "component", label: "CellComponent", name: "CellComponent", file: "cell.component.ts" },
    { id: P, type: "component", label: "PageComponent", name: "PageComponent", file: "page.component.ts" },
    gen, inModal,
  ] as unknown as GraphNode[];
  const edges = [{ id: "e1", type: "RENDERS", from: P, to: C, meta: { reach: "always" } }] as unknown as import("./types.js").Edge[];
  const r = ngEffects(root, nodes, edges);
  assert.ok(r.parentOpeners >= 1);
  assert.deepEqual(inModal.hints.preconditionPath, [gen.id]);
});

test("ngEffects: an ngbDropdownToggle opens its dropdown menu, so menu items reach through it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ngfx-dd-"));
  fs.writeFileSync(path.join(root, "cell.component.ts"), `export class CellComponent { generate() {} }`);
  const C = "component:app:cell.component.ts#CellComponent";
  const toggle = el("Toggle", 2, { component: C, file: "cell.component.html", hints: { ...el("x", 0, {}).hints, opensTemplate: "dropdownMenu@L1" } } as Partial<ElementNode>);
  const item = el("Generate", 4, { component: C, file: "cell.component.html", handlers: { onClick: "generate()" }, visibility: { gates: ["ngTemplate:#dropdownMenu@L1"], repeated: false, behindOverlay: false } } as Partial<ElementNode>);
  const nodes = [{ id: C, type: "component", label: "CellComponent", name: "CellComponent", file: "cell.component.ts" }, toggle, item] as unknown as GraphNode[];
  ngEffects(root, nodes, []);
  assert.deepEqual(item.hints.preconditionPath, [toggle.id]);
});
