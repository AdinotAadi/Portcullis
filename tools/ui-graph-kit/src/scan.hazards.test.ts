/**
 * `hazardsIn` (U16 / C14) and the widened `globalIOIn` seam list (U17).
 *
 * A hazard line in a packet must be a recorded fact a reader can find in the
 * file — so each case asserts the exact text recorded, and a near-miss that
 * must NOT be recorded.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { angularModuleKind, globalIOIn, hazardsIn, ngFormRulesIn, reducerArmsIn } from "./scan.js";

const sf = (src: string) => ts.createSourceFile("x.ts", src, ts.ScriptTarget.Latest, true);

test("hazardsIn", async (t) => {
  await t.test("clock, random and timers are named as written", () => {
    const h = hazardsIn(
      sf(`const a = Date.now(); const b = new Date(); const c = new Date(0); Math.random(); crypto.randomUUID(); setTimeout(f, 10); window.setInterval(g, 5);`),
    );
    assert.deepEqual(h.clock, ["Date.now()", "new Date()"], "new Date(0) is deterministic and not recorded");
    assert.deepEqual(h.random, ["Math.random()", "crypto.randomUUID()"]);
    assert.deepEqual(h.timers, ["setInterval", "setTimeout"]);
  });

  await t.test("env reads name the VARIABLE — Vite, Node and Angular spellings", () => {
    const h = hazardsIn(
      sf(`const u = import.meta.env.VITE_API_URL; const n = process.env.NODE_ENV; const b = environment.baseUrl;`),
    );
    assert.deepEqual(h.env, ["environment.baseUrl", "import.meta.env.VITE_API_URL", "process.env.NODE_ENV"]);
  });

  await t.test("module state: top-level calls and a reassigned module let", () => {
    const h = hazardsIn(sf(`let token = null;\nconst k = 1;\ninit();\nexport function set(t) { token = t; }`));
    assert.deepEqual(h.moduleState, ["module let token is reassigned", "top-level call init()"]);
  });

  await t.test("a file with none of it records nothing", () => {
    assert.deepEqual(hazardsIn(sf(`export const add = (a: number, b: number) => a + b;`)), {});
  });
});

test("globalIOIn — U17 seams", () => {
  const io = globalIOIn(
    sf(`document.cookie = "a=1"; window.open("/x"); location.assign("/y"); new BroadcastChannel("c"); document.title;`),
  );
  const names = io.map((i) => `${i.name}:${i.kind}`).sort();
  assert.deepEqual(names, [
    "BroadcastChannel:network",
    "document.cookie:storage",
    "location.assign:navigation",
    "window.open:navigation",
  ]);
});

test("angularModuleKind (U5) — from decorators and implements, never file names", () => {
  assert.equal(angularModuleKind(sf(`@Injectable() export class AuthGuard implements CanActivate { canActivate() { return true; } }`)), "guard");
  assert.equal(angularModuleKind(sf(`export const authGuard: CanActivateFn = () => true;`)), "guard");
  assert.equal(angularModuleKind(sf(`@Injectable() export class R implements Resolve<X> { resolve() { return null; } }`)), "resolver");
  assert.equal(angularModuleKind(sf(`@Injectable() export class I implements HttpInterceptor { intercept(r, n) { return n.handle(r); } }`)), "interceptor");
  assert.equal(angularModuleKind(sf(`@Pipe({ name: "safe" }) export class SafePipe { transform(v) { return v; } }`)), "pipe");
  assert.equal(angularModuleKind(sf(`@Injectable() export class GuardService { check() { return true; } }`)), null, "a name is not a kind");
});

test("reducerArmsIn (U2) — switch arms and createSlice keys", () => {
  assert.deepEqual(
    reducerArmsIn(sf(`function r(s, action) { switch (action.type) { case "add": return s; case "remove": return s; default: return s; } }`)),
    ["add", "remove"],
  );
  assert.deepEqual(reducerArmsIn(sf(`const slice = createSlice({ name: "x", initialState: {}, reducers: { open(s) {}, close(s) {} } });`)), ["close", "open"]);
  assert.deepEqual(reducerArmsIn(sf(`function f(x) { switch (x) { case 1: return 2; } }`)), [], "a switch on something other than a type is not a reducer");
});

test("ngFormRulesIn (U6) — validators as the error KEY a test asserts", () => {
  const rules = ngFormRulesIn(
    sf(`class C { constructor(private fb: FormBuilder) {}
  init() {
    this.agentForm = this.fb.group({
      name: ["", [Validators.required, Validators.maxLength(255)]],
      email: ["", Validators.email],
      note: [""],
    });
    this.other = new FormGroup({ age: new FormControl(0, [Validators.min(18), isAdult]) });
  } }`),
  );
  assert.deepEqual(rules, [
    { group: "agentForm", fields: [{ name: "name", validators: ["required", "maxlength{requiredLength:255}"] }, { name: "email", validators: ["email"] }] },
    { group: "other", fields: [{ name: "age", validators: ["min{min:18}", "custom:isAdult"] }] },
  ]);
});
