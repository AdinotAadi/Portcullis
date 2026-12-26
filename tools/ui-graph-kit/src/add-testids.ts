/**
 * Codemod: give every unlocatable element a stable `data-testid`.
 *
 * Reads the blocked list out of ui-graph.json and inserts the already-computed
 * suggested id into the JSX opening tag. Dry-run by default.
 *
 *   npx tsx scripts/ui-graph/add-testids.ts              # preview
 *   npx tsx scripts/ui-graph/add-testids.ts --write      # apply
 *   npx tsx scripts/ui-graph/add-testids.ts --write --include-collisions
 *
 * Two things it refuses to do, because both would make the graph lie:
 *   - touch files under components/ui: one id there would be stamped onto every
 *     instance of that primitive across the app.
 *   - annotate a custom component that does not spread props onto a DOM node,
 *     since the attribute would be silently dropped at runtime.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import type { ComponentNode, ElementNode, UiGraph } from "./types.js";

const WRITE = process.argv.includes("--write");
const INCLUDE_COLLISIONS = process.argv.includes("--include-collisions");
const LIMIT = (() => {
  const i = process.argv.indexOf("--limit");
  return i > -1 && process.argv[i + 1] ? Number(process.argv[i + 1]) : Infinity;
})();

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const root = path.resolve(arg("root", process.cwd()));
const graphPath = path.join(root, arg("out", "ui-graph-out"), "ui-graph.json");
if (!fs.existsSync(graphPath)) {
  console.error(`[testids] no graph at ${graphPath} — run scripts/ui-graph/index.ts first`);
  process.exit(1);
}

const graph: UiGraph = JSON.parse(fs.readFileSync(graphPath, "utf8"));
const elements = graph.nodes.filter((n): n is ElementNode => n.type === "element");
const components = graph.nodes.filter((n): n is ComponentNode => n.type === "component");

const INCLUDE_STRUCTURAL = process.argv.includes("--include-structural");

/**
 * Table plumbing is better reached with `getByRole('row').filter({hasText})`
 * than with a static id stamped on every generated row, so it is opt-in.
 */
const STRUCTURAL = new Set(["row", "cell", "columnheader", "rowgroup", "table"]);

const isPrimitiveFile = (f?: string) => /components\/ui\//.test(f ?? "");
const isBlocked = (e: ElementNode) =>
  e.fragility.score >= 45 || (e.locators[0]?.priority ?? 9) > 5;

// -- does <Tag> forward unknown props to a DOM node? -----------------------

const forwardCache = new Map<string, boolean>();

/** Custom components only reach the DOM with `{...props}`; without it the
 *  attribute vanishes and the testid would be a phantom. */
function forwardsProps(tag: string): boolean {
  if (/^[a-z]/.test(tag)) return true; // intrinsic HTML element
  const cached = forwardCache.get(tag);
  if (cached !== undefined) return cached;

  const owner = components.find((c) => c.name === tag);
  if (!owner?.file) {
    // Unresolved: almost always a Radix/shadcn re-export, which forwards.
    forwardCache.set(tag, true);
    return true;
  }
  const full = path.join(root, owner.file);
  let ok = true;
  try {
    const src = fs.readFileSync(full, "utf8");
    // A JSX spread anywhere in the component is good enough evidence.
    ok = /\{\s*\.\.\.\s*(props|rest|restProps|others|rprops)\b/.test(src) || isPrimitiveFile(owner.file);
  } catch {
    ok = false;
  }
  forwardCache.set(tag, ok);
  return ok;
}

// -- select targets --------------------------------------------------------

interface Target {
  el: ElementNode;
  testId: string;
}

const used = new Set<string>();
for (const e of elements) if (e.attrs.testId) used.add(e.attrs.testId);

const skipped = { primitive: 0, noForward: 0, noSuggestion: 0, hasTestId: 0, structural: 0 };
const targets: Target[] = [];

for (const el of elements) {
  const wanted = isBlocked(el) || (INCLUDE_COLLISIONS && el.ambiguity.strictModeRisk);
  if (!wanted) continue;
  if (el.attrs.testId) {
    skipped.hasTestId++;
    continue;
  }
  if (isPrimitiveFile(el.file)) {
    skipped.primitive++;
    continue;
  }
  if (!INCLUDE_STRUCTURAL && STRUCTURAL.has(el.kind)) {
    skipped.structural++;
    continue;
  }
  if (!forwardsProps(el.tag)) {
    skipped.noForward++;
    continue;
  }
  let id = el.hints.suggestedTestId;
  if (!id) {
    skipped.noSuggestion++;
    continue;
  }
  // Suggested ids are derived from component + label, so duplicates happen.
  if (used.has(id)) {
    let n = 2;
    while (used.has(`${id}-${n}`)) n++;
    id = `${id}-${n}`;
  }
  used.add(id);
  targets.push({ el, testId: id });
  if (targets.length >= LIMIT) break;
}

// -- apply per file --------------------------------------------------------

interface Edit {
  pos: number;
  text: string;
  label: string;
}

const byFile = new Map<string, Target[]>();
for (const t of targets) byFile.set(t.el.file!, [...(byFile.get(t.el.file!) ?? []), t]);

let applied = 0;
let unmatched = 0;
const preview: string[] = [];

for (const [rel, list] of byFile) {
  const full = path.join(root, rel);
  const text = fs.readFileSync(full, "utf8");
  const sf = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  // Index every JSX opening tag by "line:tag", preserving source order so
  // repeated tags on one line still line up with the graph's elements.
  const index = new Map<string, ts.Node[]>();
  const walk = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const key = `${line}:${node.tagName.getText(sf)}`;
      index.set(key, [...(index.get(key) ?? []), node]);
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);

  const consumed = new Map<string, number>();
  const edits: Edit[] = [];

  for (const t of list) {
    const key = `${t.el.line}:${t.el.tag}`;
    const bucket = index.get(key);
    if (!bucket?.length) {
      unmatched++;
      continue;
    }
    const n = consumed.get(key) ?? 0;
    const node = bucket[Math.min(n, bucket.length - 1)];
    consumed.set(key, n + 1);

    const opening = node as ts.JsxOpeningElement | ts.JsxSelfClosingElement;
    if (
      opening.attributes.properties.some(
        (p) => ts.isJsxAttribute(p) && /^data-test-?id$/.test(p.name?.getText(sf) ?? ""),
      )
    ) {
      skipped.hasTestId++;
      continue;
    }
    edits.push({
      pos: opening.tagName.end,
      text: ` data-testid="${t.testId}"`,
      label: `${rel}:${t.el.line} <${t.el.tag}> -> ${t.testId}`,
    });
  }

  if (!edits.length) continue;
  // Apply back-to-front so earlier offsets stay valid.
  edits.sort((a, b) => b.pos - a.pos);
  let out = text;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.pos);

  if (WRITE) fs.writeFileSync(full, out, "utf8");
  applied += edits.length;
  for (const e of edits) preview.push(e.label);
}

// -- report ----------------------------------------------------------------

console.log(`[testids] candidates: ${targets.length}`);
console.log(
  `[testids] skipped: ${skipped.primitive} design-system primitives, ${skipped.structural} table plumbing, ${skipped.noForward} non-forwarding components, ${skipped.hasTestId} already tagged, ${skipped.noSuggestion} without a suggestion`,
);
if (unmatched) console.log(`[testids] ${unmatched} could not be located in source (graph is stale?)`);
console.log(`[testids] ${WRITE ? "applied" : "would apply"} ${applied} edits across ${byFile.size} files`);
if (!WRITE) {
  for (const p of preview.slice(0, 25)) console.log(`  ${p}`);
  if (preview.length > 25) console.log(`  … ${preview.length - 25} more`);
  console.log(`[testids] dry run — pass --write to apply`);
}
