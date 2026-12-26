/**
 * Angular handler effects — G5 / F3.
 *
 * Every Angular element had EMPTY effects: a template's `(click)="save()"`
 * names a method on the component class, and the React path looked for a free
 * function in `el.file` — the `.html` template — and found nothing. On the
 * reference app that was 0 API effects across 2,098 elements with handlers.
 *
 * These fixtures pin the three hops: template → component method → injected
 * service method (the `ownerFn` the api node already carries), plus the
 * navigation / toast / dialog effects read from the same bodies.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Scanner } from "./scan.js";
import type { ComponentNode, ElementNode, GraphNode } from "./types.js";

const ENV = `export const environment = { baseUrl: "https://host/" };\n`;

/**
 * Templates are parsed with `@angular/compiler` resolved from the APP, never
 * the kit, so the fixture links a real Angular app's node_modules. Override
 * with QALC_NG_NODE_MODULES; without one the suite is skipped, and says so.
 */
const NG_MODULES = process.env.QALC_NG_NODE_MODULES ?? "D:/apps/websm_ui/node_modules";
const HAVE_COMPILER = fs.existsSync(path.join(NG_MODULES, "@angular", "compiler"));

function scan(files: Record<string, string>): { els: ElementNode[]; nodes: GraphNode[]; edges: { type: string; from: string; to: string }[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ng-eff-"));
  fs.symlinkSync(NG_MODULES, path.join(root, "node_modules"), "junction");
  for (const [rel, body] of Object.entries({ "src/environments/environment.ts": ENV, ...files })) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  const out = new Scanner({
    root,
    appName: "fixture",
    srcDirs: ["src"],
    aliases: { src: "src" },
    baseUrl: null,
    basename: null,
    exclude: [],
    stack: "angular",
  }).run() as unknown as { nodes: GraphNode[]; edges: { type: string; from: string; to: string }[] };
  try {
    fs.unlinkSync(path.join(root, "node_modules")); // the junction only — never its target
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* never fail on a leaked temp dir */
  }
  return { els: out.nodes.filter((n): n is ElementNode => n.type === "element"), nodes: out.nodes, edges: out.edges };
}

const SERVICE = `
import { HttpClient } from "@angular/common/http";
import { Injectable } from "@angular/core";
import { environment } from "src/environments/environment";
@Injectable()
export class TemplateService {
  baseUrl: string = environment.baseUrl;
  constructor(private http: HttpClient) {}
  create(body: any) { return this.http.post(this.baseUrl + "tplApi/api/template/create", body); }
  list() { return this.http.get(this.baseUrl + "tplApi/api/template/list"); }
}
`;

const DIALOG = `
import { Component } from "@angular/core";
@Component({ selector: "app-confirm", template: "<p>sure?</p>" })
export class ConfirmDialogComponent {}
`;

const COMPONENT = `
import { Component } from "@angular/core";
import { Router } from "@angular/router";
import { MessageService } from "primeng/api";
import { MatDialog } from "@angular/material/dialog";
import { TemplateService } from "../services/template.service";
import { ConfirmDialogComponent } from "./confirm.component";
@Component({ selector: "app-tpl", templateUrl: "./tpl.component.html" })
export class TplComponent {
  constructor(
    private svc: TemplateService,
    private router: Router,
    private messageService: MessageService,
    private dialog: MatDialog,
  ) {}
  save() {
    this.svc.create({}).subscribe(() => {
      this.messageService.add({ severity: "success", summary: "Saved", detail: "Template created" });
      this.goBack();
    });
  }
  goBack() { this.router.navigate(["/templates"]); }
  confirm() { this.dialog.open(ConfirmDialogComponent, {}); }
  noop() { const x = 1; }
}
`;

const TEMPLATE = `
<button id="save" (click)="save()">Save</button>
<button id="confirm" (click)="confirm()">Delete</button>
<button id="noop" (click)="noop()">Nothing</button>
<button id="ms" (click)="noop()">{{ saving ? 'Saving...' : 'Modify' }}</button>
<form [formGroup]="fg"><app-grid-header title="Templates"></app-grid-header></form>
`;

const INPUTS = `
import { Component, EventEmitter, Input, Output } from "@angular/core";
@Component({ selector: "app-grid-header", template: "<span>{{ title }}</span>" })
export class GridHeaderComponent {
  @Input() title!: string;
  @Input() selectedRows: any[] = [];
  @Input("pageSize") size?: number;
  @Input() loose;
  @Output() selectAll = new EventEmitter<boolean>();
}
`;

const FILES = {
  "src/app/tpl/grid-header.component.ts": INPUTS,
  "src/app/services/template.service.ts": SERVICE,
  "src/app/tpl/confirm.component.ts": DIALOG,
  "src/app/tpl/tpl.component.ts": COMPONENT,
  "src/app/tpl/tpl.component.html": TEMPLATE,
  "src/app/app-routing.module.ts": `
import { NgModule } from "@angular/core";
import { RouterModule, Routes } from "@angular/router";
import { TplComponent } from "./tpl/tpl.component";
import { AuthGuard } from "./auth.guard";
const routes: Routes = [{ path: "templates", component: TplComponent, canActivate: [AuthGuard], data: { permission: "templates.write" } }];
@NgModule({ imports: [RouterModule.forRoot(routes)], exports: [RouterModule] })
export class AppRoutingModule {}
`,
  "src/app/auth.guard.ts": `
import { Injectable } from "@angular/core";
@Injectable() export class AuthGuard implements CanActivate { canActivate() { return true; } }
`,
};

const SKIP = HAVE_COMPILER ? false : `no @angular/compiler under ${NG_MODULES} — set QALC_NG_NODE_MODULES`;

test("Angular handler effects", { skip: SKIP }, async (t) => {
  const { els, nodes, edges } = scan(FILES);
  const byId = (id: string) => els.find((e) => e.attrs.id === id || e.name?.value === id);

  await t.test("template → component method → injected service method links the api", () => {
    const save = els.find((e) => e.name?.value === "Save");
    assert.ok(save, "the Save button is extracted");
    assert.deepEqual(save.effects.api, ["api:POST:tplApi/api/template/create"]);
    assert.ok(edges.some((e) => e.type === "TRIGGERS" && e.from === save.id));
  });

  await t.test("a navigation reached through this.goBack() is recorded", () => {
    const save = els.find((e) => e.name?.value === "Save")!;
    assert.deepEqual(save.effects.navigatesTo, ["/templates"]);
  });

  await t.test("a PrimeNG MessageService toast is recorded with its level and literal", () => {
    const save = els.find((e) => e.name?.value === "Save")!;
    assert.deepEqual(save.effects.toasts, [{ level: "success", message: "Template created", dynamic: false }]);
  });

  await t.test("dialog.open(X) becomes an OPENS edge to the component", () => {
    const del = els.find((e) => e.name?.value === "Delete")!;
    assert.equal(del.effects.opens.length, 1);
    assert.match(del.effects.opens[0], /ConfirmDialogComponent$/);
    assert.ok(edges.some((e) => e.type === "OPENS" && e.from === del.id));
  });

  await t.test("C8: @Input() types and optionality are read; @Output()s are listed", () => {
    const c = nodes.find((n) => n.type === "component" && (n as ComponentNode).name === "GridHeaderComponent") as ComponentNode;
    assert.deepEqual(c.propSpecs, [
      { name: "title", type: "string", optional: false, source: "input-decorator" },
      { name: "selectedRows", type: "any[]", optional: true, source: "input-decorator" },
      { name: "pageSize", type: "number", optional: true, source: "input-decorator" },
      { name: "loose", type: null, optional: false, source: "input-decorator" },
    ]);
    assert.deepEqual(c.outputs, ["selectAll"]);
  });

  await t.test("C9: kind comes from the TEMPLATE and the de-suffixed name", () => {
    const kind = (name: string) =>
      (nodes.find((n) => n.type === "component" && (n as ComponentNode).name === name) as ComponentNode).kind;
    assert.equal(kind("ConfirmDialogComponent"), "overlay", "`Component` suffix is dropped before the name check");
    assert.equal(kind("TplComponent"), "form", "`<form [formGroup]>` in the templateUrl file");
    assert.equal(kind("GridHeaderComponent"), "fragment");
  });

  await t.test("RENDERS: a child's selector in a parent's template links parent to child", () => {
    const r = edges.filter((e) => e.type === "RENDERS" && (e.meta as { via?: string } | undefined)?.via === "selector");
    assert.equal(r.length, 1);
    assert.match(r[0].from, /#TplComponent$/);
    assert.match(r[0].to, /#GridHeaderComponent$/);
  });

  await t.test("RENDERS: a dialog opened by a method is rendered by its opener, reached by that action", () => {
    // The dialog inherits the opener's route through RENDERS; OPENS carries the click step.
    const r = edges.filter((e) => e.type === "RENDERS" && (e.meta as { via?: string } | undefined)?.via === "class");
    assert.equal(r.length, 1);
    assert.match(r[0].from, /#TplComponent$/);
    assert.match(r[0].to, /#ConfirmDialogComponent$/);
    assert.deepEqual(
      { reach: (r[0].meta as { reach?: string }).reach, action: (r[0].meta as { action?: string }).action },
      { reach: "action", action: "confirm" },
    );
  });

  await t.test("closed-set name: the resting branch, with the other as an alternate", () => {
    const b = els.find((e) => e.name?.value === "Modify");
    assert.ok(b, "the ternary button is named by its resting branch");
    assert.deepEqual(b.name.alternates, ["Saving..."]);
  });

  await t.test("G27: a route's guard and data.permission become a guard node + GUARDED_BY", () => {
    const g = nodes.find((n) => n.type === "guard") as { guard: string; permission: string | null } | undefined;
    assert.ok(g, "a guard node exists");
    assert.equal(g.guard, "AuthGuard");
    assert.equal(g.permission, "templates.write");
    assert.ok(edges.some((e) => e.type === "GUARDED_BY"));
  });

  await t.test("a handler that reaches nothing has no invented effects", () => {
    const noop = els.find((e) => e.name?.value === "Nothing")!;
    assert.deepEqual(noop.effects.api, []);
    assert.deepEqual(noop.effects.navigatesTo, []);
    assert.deepEqual(noop.effects.toasts, []);
    void byId;
  });
});
