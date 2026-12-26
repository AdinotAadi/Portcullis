/**
 * Component prop TYPES (C7), nested type expansion (U13) — React.
 * Angular `@Input()` types (C8) are pinned in scan.angular-effects.test.ts,
 * which has the Angular compiler available.
 *
 * `ComponentNode.props` was names only, so a designer had to guess every
 * prop's type — and a guess is a characterization test in waiting.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Scanner } from "./scan.js";
import type { ComponentNode, GraphNode, ModuleNode } from "./types.js";

function scan(files: Record<string, string>): GraphNode[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-props-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  const out = new Scanner({
    root,
    appName: "fixture",
    srcDirs: ["src"],
    aliases: { "@": "src" },
    baseUrl: "http://localhost",
    basename: "/",
    exclude: [],
  }).run() as unknown as { nodes: GraphNode[] };
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* never fail on a leaked temp dir */
  }
  return out.nodes;
}

const comp = (nodes: GraphNode[], name: string) =>
  nodes.find((n): n is ComponentNode => n.type === "component" && (n as ComponentNode).name === name)!;

test("React prop specs", async (t) => {
  const nodes = scan({
    "src/types.ts": `export interface LanguageOption { code: string; label: string }\n`,
    "src/Pills.tsx": `
import type { LanguageOption } from "@/types";
interface PillsProps { options: LanguageOption[]; value?: string; onChange: (v: string) => void }
export function Pills({ options, value, onChange, size = "sm" }: PillsProps & { size?: string }) {
  return <button onClick={() => onChange(options[0].code)}>{value}</button>;
}
`,
    "src/Inline.tsx": `export function Inline({ label, count = 1 }: { label: string; count?: number }) { return <p>{label}{count}</p>; }\n`,
    "src/Untyped.tsx": `export function Untyped({ title }) { return <h1>{title}</h1>; }\n`,
  });

  await t.test("inline literal annotation: types, and a default makes a prop optional", () => {
    assert.deepEqual(comp(nodes, "Inline").propSpecs, [
      { name: "label", type: "string", optional: false, source: "annotation" },
      { name: "count", type: "number", optional: true, source: "annotation" },
    ]);
  });

  await t.test("no annotation → type null, a stated source gap", () => {
    assert.deepEqual(comp(nodes, "Untyped").propSpecs, [
      { name: "title", type: null, optional: false, source: "destructuring" },
    ]);
  });

  await t.test("an intersection annotation is a gap for the props it cannot read", () => {
    const specs = comp(nodes, "Pills").propSpecs!;
    // `PillsProps & {…}` is neither a literal nor a plain reference, so nothing
    // is guessed; `size`'s default still marks it optional.
    assert.equal(specs.find((s) => s.name === "size")?.optional, true);
    assert.ok(specs.every((s) => s.type === null));
  });
});

test("U13: nested member expansion reaches through a named field type", () => {
  const nodes = scan({
    "src/model.ts": `export interface Address { city: string; zip?: string }\nexport interface Account { name: string; address: Address }\n`,
    "src/save.ts": `import type { Account } from "@/model";\nexport function saveAccount(account: Account): void { void account; }\n`,
  });
  const m = nodes.find((n): n is ModuleNode => n.type === "module" && n.file.endsWith("save.ts"))!;
  const param = m.exports.find((e) => e.name === "saveAccount")!.params![0];
  const address = param.members!.find((x) => x.name === "address")!;
  assert.deepEqual(address.members, [
    { name: "city", type: "string", optional: false },
    { name: "zip", type: "string", optional: true },
  ]);
});
