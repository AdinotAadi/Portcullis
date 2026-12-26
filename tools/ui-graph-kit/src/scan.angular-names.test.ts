/**
 * Angular accessible names — name from content and attribute i18n keys.
 *
 *   npx tsx --test src/scan.angular-names.test.ts
 *
 * Reduced from a live component run: a button holding
 * `<i></i> {{ 'X.ReviewRequests' | translate }} <span class="badge-count">{{ n }}</span>`
 * was stated as the static "Review requests"; its accessible name is
 * "Review requests 0". And `<textarea [placeholder]="'X.Hint' | translate">`
 * resolved to English but dropped its key, so the packet never told the
 * TestBed to load the bundle and the placeholder rendered as the key.
 *
 * Templates are parsed with `@angular/compiler`; the kit carries it as a
 * devDependency, so these run without an app. QALC_NG_NODE_MODULES overrides.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Scanner } from "./scan.js";
import type { ElementNode, GraphNode } from "./types.js";

const KIT_MODULES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules");
const NG_MODULES = process.env.QALC_NG_NODE_MODULES ?? KIT_MODULES;
const HAVE_COMPILER = fs.existsSync(path.join(NG_MODULES, "@angular", "compiler"));
const SKIP = HAVE_COMPILER ? false : `no @angular/compiler under ${NG_MODULES} — set QALC_NG_NODE_MODULES`;

function scan(files: Record<string, string>): ElementNode[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ng-names-"));
  fs.symlinkSync(NG_MODULES, path.join(root, "node_modules"), "junction");
  for (const [rel, body] of Object.entries(files)) {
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
  }).run() as unknown as { nodes: GraphNode[] };
  try {
    fs.unlinkSync(path.join(root, "node_modules")); // the junction only — never its target
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* never fail on a leaked temp dir */
  }
  return out.nodes.filter((n): n is ElementNode => n.type === "element");
}

const BUNDLE = JSON.stringify({
  X: { ReviewRequests: "Review requests", Hint: "Describe why", Save: "Save", Draft: "draft", Close: "Close" },
});

const COMPONENT = `
import { Component } from "@angular/core";
@Component({ selector: "app-names", templateUrl: "./names.component.html" })
export class NamesComponent {
  pendingPromotionCount = 0;
  showNew = false;
  note = "";
  openReview() {}
  save() {}
}
`;

const TEMPLATE = `
<button id="review" data-testid="review-requests" (click)="openReview()"><i class="pi pi-inbox"></i> {{ 'X.ReviewRequests' | translate }} <span class="badge-count">{{ pendingPromotionCount }}</span></button>
<button id="draft" (click)="save()">{{ 'X.Save' | translate }} <span>{{ 'X.Draft' | translate }}</span></button>
<button id="nested" (click)="save()"><span><b>{{ 'X.Close' | translate }}</b></span></button>
<button id="gated" (click)="save()">{{ 'X.Save' | translate }} <span *ngIf="showNew">new</span></button>
<button id="hidden" (click)="save()">{{ 'X.Save' | translate }} <span aria-hidden="true">x</span></button>
<button id="own" (click)="save()">{{ 'X.Save' | translate }}</button>
<button id="step" (click)="save()">{{ 'X.Save' | translate }} <span>{{ showNew ? 'Next' : 'Done' }}</span></button>
<button id="long" (click)="save()"><span>${"Lorem ipsum dolor sit amet ".repeat(8)}</span></button>
<button id="inner" (click)="save()">{{ 'X.Save' | translate }} <span><app-badge>{{ pendingPromotionCount }}</app-badge></span></button>
<p-accordion>
  <p-accordionTab id="body-only" header="Identity">
    <span>Identity, Type and Values</span> <label>Environment *</label> <label>{{ 'X.Hint' | translate }}</label>
  </p-accordionTab>
  <p-accordionTab id="with-header">
    <ng-template pTemplate="header"><span>{{ 'X.ReviewRequests' | translate }}</span></ng-template>
    <span>Environment *</span> <label>Secret Name *</label>
  </p-accordionTab>
</p-accordion>
<textarea id="note" [(ngModel)]="note" [placeholder]="'X.Hint' | translate"></textarea>
<input id="plain" type="text" placeholder="{{ 'X.Hint' | translate }}" />
`;

test("Angular accessible names", { skip: SKIP }, async (t) => {
  const els = scan({
    "src/assets/i18n/en.json": BUNDLE,
    "src/app/names/names.component.ts": COMPONENT,
    "src/app/names/names.component.html": TEMPLATE,
  });
  const byId = (id: string) => {
    const e = els.find((x) => x.attrs.id === id);
    assert.ok(e, `element #${id} is extracted`);
    return e;
  };

  await t.test("a descendant interpolation makes the name-from-content dynamic", () => {
    const e = byId("review");
    // The element's own text stays as before — E2E's prefix locator reads it.
    assert.equal(e.name.value, "Review requests");
    assert.equal(e.name.continues, true);
    assert.equal(e.name.i18nKey, "X.ReviewRequests");
    assert.equal(e.name.content?.dynamic, true);
    assert.match(e.name.content?.expression ?? "", /pendingPromotionCount/);
  });

  await t.test("static descendant text is part of the name, in document order", () => {
    assert.deepEqual(byId("draft").name.content, { value: "Save draft", dynamic: false, i18nKey: "X.Save" });
  });

  await t.test("a button with no own text is named by its deeper descendants", () => {
    const e = byId("nested");
    assert.equal(e.name.content?.value, "Close");
    assert.equal(e.name.content?.dynamic, false);
    assert.equal(e.name.content?.i18nKey, "X.Close");
  });

  await t.test("text under a structural condition makes the name dynamic", () => {
    const c = byId("gated").name.content;
    assert.equal(c?.dynamic, true);
    assert.match(c?.expression ?? "", /ngIf:showNew/);
  });

  await t.test("aria-hidden descendants are left out of the name", () => {
    assert.deepEqual(byId("hidden").name.content, { value: "Save", dynamic: false, i18nKey: "X.Save" });
  });

  await t.test("an element with only its own text records no content name", () => {
    assert.equal(byId("own").name.content, undefined);
  });

  await t.test("native button: a ternary interpolation in a descendant makes the name dynamic", () => {
    const c = byId("step").name.content;
    assert.equal(c?.dynamic, true);
    assert.match(c?.expression ?? "", /showNew \?/);
  });

  await t.test("a long content name is capped at 120 characters with an ellipsis", () => {
    const v = byId("long").name.content?.value ?? "";
    assert.ok(v.length <= 120, `length ${v.length}`);
    assert.ok(v.endsWith("…"));
  });

  await t.test("a custom host nested in a native button is not read (projected content)", () => {
    assert.deepEqual(byId("inner").name.content, { value: "Save", dynamic: false, i18nKey: "X.Save" });
  });

  await t.test("p-accordionTab: its projected BODY never names it — it stays as before (no content name)", () => {
    const e = byId("body-only");
    assert.equal(e.tag, "p-accordionTab");
    assert.equal(e.name.content, undefined);
    assert.doesNotMatch(String(e.name.value ?? ""), /Environment/);
  });

  await t.test("p-accordionTab: a pTemplate=\"header\" subtree may name it, and only that subtree", () => {
    const e = byId("with-header");
    assert.deepEqual(e.name.content, { value: "Review requests", dynamic: false, i18nKey: "X.ReviewRequests" });
  });

  await t.test("a textarea is a textbox, and its translated placeholder keeps its key", () => {
    const e = byId("note");
    assert.equal(e.role, "textbox");
    assert.equal(e.name.source, "placeholder");
    assert.equal(e.name.value, "Describe why");
    assert.equal(e.name.i18nKey, "X.Hint");
  });

  await t.test("an interpolated placeholder attribute keeps its key too", () => {
    const e = byId("plain");
    assert.equal(e.name.source, "placeholder");
    assert.equal(e.name.value, "Describe why");
    assert.equal(e.name.i18nKey, "X.Hint");
  });
});
