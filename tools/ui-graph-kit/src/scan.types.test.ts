/**
 * Regression tests for named-type expansion — BLOCKERS N13 and N15.
 *
 * Both defects shipped because nothing exercised `expandNamedType` beyond the
 * one shape it handled: an interface, declared in the same file, with no
 * heritage clause. The run then proved the cost — `OnboardingDraft` expanded in
 * one packet and withheld from another in the same results.json, and a designer
 * left able to express only `{} as OnboardingDraft`.
 *
 * These run against a real temp project through the public `Scanner`, because
 * `expandNamedType` is private and its callers are what actually matter.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Scanner } from "./scan.js";
import type { ModuleNode, GraphNode, ParamSpec } from "./types.js";

/** Write a throwaway app, scan it, hand back its module nodes. */
function scan(files: Record<string, string>): ModuleNode[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-types-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  const s = new Scanner({
    root,
    appName: "fixture",
    srcDirs: ["src"],
    // `resolveImport` joins the alias target onto `root`, so the target is
    // RELATIVE. Passing an absolute path here silently resolves to nothing.
    aliases: { "@": "src" },
    baseUrl: "http://localhost",
    basename: "/",
    exclude: [],
  });
  const out = s.run() as unknown as { nodes: GraphNode[] };
  const nodes = (out?.nodes ?? []).filter((n): n is ModuleNode => n.type === "module");
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* a leaked temp dir must never fail a test */
  }
  return nodes;
}

const paramsOf = (mods: ModuleNode[], file: string, exportName: string): ParamSpec[] => {
  const m = mods.find((x) => x.file.replace(/\\/g, "/").endsWith(file));
  assert.ok(m, `no module node for ${file}`);
  const e = (m.exports ?? []).find((x) => x.name === exportName);
  assert.ok(e, `no export ${exportName} in ${file}`);
  return (e as unknown as { params?: ParamSpec[] }).params ?? [];
};

const memberNames = (p: ParamSpec | undefined): string[] =>
  ((p as unknown as { members?: { name: string }[] })?.members ?? []).map((m) => m.name).sort();

test("expandNamedType", async (t) => {
  await t.test("expands an interface declared in the same file (the case that always worked)", () => {
    const mods = scan({
      "src/a.ts": `
        export interface Opts { auth?: string; retry?: boolean }
        export function go(o: Opts) { return o; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/a.ts", "go")[0]), ["auth", "retry"]);
  });

  await t.test("N15 — follows an `extends` clause and merges inherited members", () => {
    const mods = scan({
      "src/a.ts": `
        export interface Base { method?: string; signal?: unknown }
        export interface Opts extends Base { auth?: string }
        export function go(o: Opts) { return o; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/a.ts", "go")[0]), [
      "auth",
      "method",
      "signal",
    ]);
  });

  await t.test("N15 — an own member SHADOWS the inherited one of the same name", () => {
    const mods = scan({
      "src/a.ts": `
        export interface Base { method?: string }
        export interface Opts extends Base { method: "POST" }
        export function go(o: Opts) { return o; }
      `,
    });
    const p = paramsOf(mods, "src/a.ts", "go")[0];
    const members = (p as unknown as { members?: { name: string; type: string | null }[] }).members ?? [];
    const method = members.filter((m) => m.name === "method");
    assert.equal(method.length, 1, "`method` must appear once, not twice");
    assert.match(String(method[0].type), /POST/, "the OWN member must win over the inherited one");
  });

  await t.test("N15 — expands an intersection type alias", () => {
    const mods = scan({
      "src/a.ts": `
        export interface Base { method?: string }
        export type Opts = Base & { auth?: string };
        export function go(o: Opts) { return o; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/a.ts", "go")[0]), ["auth", "method"]);
  });

  await t.test("N13 — expands a type imported from ANOTHER file", () => {
    const mods = scan({
      "src/types.ts": `export interface Draft { account: { email: string }; tenants: string[] }`,
      "src/svc.ts": `
        import type { Draft } from "@/types";
        export function save(draft: Draft) { return draft; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/svc.ts", "save")[0]), ["account", "tenants"]);
  });

  await t.test("N13 — follows a relative import too, not only an alias", () => {
    const mods = scan({
      "src/types.ts": `export interface Draft { a: string }`,
      "src/svc.ts": `
        import type { Draft } from "./types";
        export function save(d: Draft) { return d; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/svc.ts", "save")[0]), ["a"]);
  });

  await t.test("N13+N15 — a cross-file type that itself extends a third file", () => {
    const mods = scan({
      "src/base.ts": `export interface Base { method?: string }`,
      "src/types.ts": `
        import type { Base } from "@/base";
        export interface Opts extends Base { auth?: string }
      `,
      "src/svc.ts": `
        import type { Opts } from "@/types";
        export function go(o: Opts) { return o; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/svc.ts", "go")[0]), ["auth", "method"]);
  });

  await t.test("a self-referential type terminates instead of recursing forever", () => {
    const mods = scan({
      "src/a.ts": `
        export interface Node2 { next?: Node2; value: string }
        export function go(n: Node2) { return n; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/a.ts", "go")[0]), ["next", "value"]);
  });

  await t.test("a mutually-recursive pair terminates", () => {
    const mods = scan({
      "src/a.ts": `
        export interface A extends B { a: string }
        export interface B extends A { b: string }
        export function go(x: A) { return x; }
      `,
    });
    const names = memberNames(paramsOf(mods, "src/a.ts", "go")[0]);
    assert.ok(names.includes("a"), "must still carry its own member");
  });

  await t.test("an unresolvable type yields NO members rather than invented ones", () => {
    const mods = scan({
      "src/svc.ts": `
        import type { Gone } from "some-package-not-on-disk";
        export function go(g: Gone) { return g; }
      `,
    });
    assert.deepEqual(memberNames(paramsOf(mods, "src/svc.ts", "go")[0]), []);
  });
});
