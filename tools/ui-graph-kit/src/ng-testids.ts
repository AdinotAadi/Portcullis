/**
 * `ui:ng-testids` — propose `data-testid` attributes for Angular templates.
 *
 *   npx tsx scripts/ui-graph/ng-testids.ts [--config <yaml>] [--app <name>]
 *   … --write        apply the proposals (default is preview only)
 *   … --limit <n>    cap the number proposed
 *   … --only <file:line>[,…]  just these elements (as approved at the testid gate)
 *   … --include <re> only templates whose path matches (e.g. a module's folder),
 *                    so a team can accept one module's ids at a time
 *
 * WHY THIS IS SCOPED, AND WHY IT IS PREVIEW BY DEFAULT
 * ----------------------------------------------------
 * The graph marks 2,251 elements `needsTestId`. Writing all of them would be a
 * diff across 195 templates handed to a team that has not yet seen a single
 * passing test, which is how a pilot dies. So this proposes ids only where the
 * evidence says a locator is *actually unusable*, and it prints rather than
 * writes unless told otherwise.
 *
 * THE EVIDENCE IT USES, AND WHAT THAT EVIDENCE COST TO GET
 * --------------------------------------------------------
 * Not `needsTestId` alone — that flag fires on fragility score as well as on
 * ambiguity, and most of its 2,251 are elements whose locator works fine.
 *
 * The real signal came from running the locators. Scoping every element to its
 * nearest id-bearing ancestor fixed 73 of 84 known-ambiguous locators *as
 * expressions* and none of them *in practice*, because on this app's biggest
 * screens there is exactly one id in the whole subtree:
 *
 *     8x  page.locator('#frmAddEditAsset').getByPlaceholder('Select User Attribute')
 *     5x  page.locator('#frmAddEditAsset').getByPlaceholder('Select Policy')
 *
 * The innermost id-bearing ancestor IS the outermost. Scoping cannot narrow
 * what has nothing to narrow to, and no cleverer container heuristic changes
 * that — the templates do not contain the boundary. An id on the element is the
 * only thing that separates these, which is exactly what this tool is for and
 * exactly why it did not run first.
 *
 * WHAT IT WILL NOT DO
 * -------------------
 * It never touches an element that already has a usable locator, never proposes
 * an id that collides with one already in the file, and never edits anything
 * outside the templates the graph attributes elements to.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parseNgTemplate, type NgElement, type NgNode } from "./ng-template.js";
import { parseYamlFile, resolveApp } from "./preflight.js";
import type { ElementNode, UiGraph } from "./types.js";

export interface Proposal {
  file: string;
  line: number;
  tag: string;
  testId: string;
  /** Why this element, in one line. */
  reason: string;
  insertAt: number;
}

/**
 * No locator the conventions allow: only CSS selectors, a bare role with no
 * name (`getByRole('button')` matches every button), or none at all.
 */
const unlocatable = (n: ElementNode): boolean =>
  !n.locators.length ||
  n.locators.every((l) => /^page\.locator\(/.test(l.expression) || /^page\.getByRole\('[\w-]+'\)$/.test(l.expression));

/** Elements whose locator is ambiguous — the original candidates. */
export function ambiguousElements(graph: UiGraph): ElementNode[] {
  return testIdCandidates(graph).filter((n) => n.ambiguity.strictModeRisk);
}

/**
 * G13 — every element that NEEDS a test id to be addressed at all:
 *  - strict-mode collisions (the original scope);
 *  - UNLOCATABLE elements (fragility ≥ 45: no reliable locator of any kind);
 *  - `clickable` elements (G11) whose best locator is structural CSS — no
 *    role and no text to find them by;
 *  - elements with no locator the conventions allow (CSS only, a nameless
 *    role, or none), whatever their fragility score.
 * An element that already carries a static test id is never proposed again.
 */
export function testIdCandidates(graph: UiGraph): ElementNode[] {
  return graph.nodes.filter(
    (n): n is ElementNode =>
      n.type === "element" &&
      !(n.attrs.testId && !n.attrs.testId.startsWith("{")) &&
      (n.ambiguity.strictModeRisk ||
        n.fragility.score >= 45 ||
        (n.kind === "clickable" && (n.locators[0]?.strategy ?? "css") === "css") ||
        unlocatable(n)),
  );
}

/** Why this element is proposed — one line for the diff a human accepts. */
export function candidateReason(el: ElementNode): string {
  if (el.ambiguity.strictModeRisk)
    return `collides with ${el.ambiguity.duplicates.length} sibling(s) on ${el.name.value ? `name "${el.name.value}"` : el.kind}`;
  if (el.kind === "clickable") return "a clickable non-semantic tag with no role or text to locate it by";
  if (unlocatable(el) && el.fragility.score < 45)
    return `no usable locator (${el.locators[0]?.expression ?? "none"})`;
  return `no reliable locator (fragility ${el.fragility.score}: ${el.fragility.reasons.slice(0, 2).join("; ")})`;
}

const flatten = (nodes: NgNode[], out: NgElement[] = []): NgElement[] => {
  for (const n of nodes)
    if (n.kind === "element") {
      out.push(n);
      flatten(n.children, out);
    }
  return out;
};

/**
 * A stable id for an element, unique within its file.
 *
 * Derived from the component, the tag and the accessible name — never from the
 * element's ordinal in the graph, which changes whenever a template above it
 * does. An id that moves is worse than no id: it turns every unrelated edit
 * into a test failure.
 */
export function proposeId(el: ElementNode, taken: Set<string>): string {
  const slug = (s: string) =>
    s
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 40);
  // A row-like clickable has a dynamic name (`{{ b.name }}`); its first static
  // class says what it is far better than its kind does.
  const cls = (el.attrs.className ?? "").split(/\s+/).find((c) => c && !/[{}]/.test(c));
  // A dynamic label (`mode === 'edit' ? … : …`) says nothing stable; the click
  // handler (`save()`) does.
  const handler = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(String((el.handlers as Record<string, unknown>)?.onClick ?? ""))?.[1];
  const label = el.name.value && !el.name.dynamic ? el.name.value : (handler ?? cls ?? el.kind);
  const base =
    [slug(path.basename(el.file).replace(/\.component\.html$/, "")), slug(el.tag), slug(label)]
      .filter(Boolean)
      .join("-") || "el";
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  taken.add(id);
  return id;
}

export function proposalsFor(root: string, graph: UiGraph, limit: number, include?: RegExp | null): Proposal[] {
  const wanted = testIdCandidates(graph);
  const byFile = new Map<string, ElementNode[]>();
  for (const el of wanted) {
    if (!el.file.endsWith(".html")) continue;
    if (include && !include.test(el.file)) continue;
    if (!byFile.has(el.file)) byFile.set(el.file, []);
    byFile.get(el.file)!.push(el);
  }

  const out: Proposal[] = [];
  for (const [file, els] of byFile) {
    const abs = path.join(root, file);
    let source: string;
    try {
      source = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const parsed = parseNgTemplate(root, source, file);
    const flat = flatten(parsed.nodes);
    const taken = new Set<string>([...source.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]));

    for (const el of els) {
      // Match by line AND tag. The graph and the parser read the same file with
      // the same parser, so this is a lookup rather than a guess — but it is
      // still asserted, because a silent miss would shift an insertion into a
      // neighbouring element's attributes.
      const hit = flat.find((n) => n.line === el.line && n.name === el.tag && n.insertAt > 0);
      if (!hit) continue;
      out.push({
        file,
        line: el.line,
        tag: el.tag,
        testId: proposeId(el, taken),
        reason: candidateReason(el),
        insertAt: hit.insertAt,
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Apply, deepest offset first so earlier insertions do not shift later ones. */
export function applyProposals(root: string, proposals: Proposal[]): number {
  const byFile = new Map<string, Proposal[]>();
  for (const p of proposals) {
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file)!.push(p);
  }
  let n = 0;
  for (const [file, ps] of byFile) {
    const abs = path.join(root, file);
    let src = fs.readFileSync(abs, "utf8");
    for (const p of [...ps].sort((a, b) => b.insertAt - a.insertAt)) {
      src = src.slice(0, p.insertAt) + ` data-testid="${p.testId}"` + src.slice(p.insertAt);
      n++;
    }
    fs.writeFileSync(abs, src, "utf8");
  }
  return n;
}

// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

async function main(): Promise<void> {
  const configPath = arg("config", null);
  const appKey = arg("app", null);
  const cfg = configPath && fs.existsSync(configPath) ? parseYamlFile(configPath) : null;
  const resolved = cfg ? resolveApp(cfg, appKey ?? undefined) : null;
  const appCfg = resolved && !("error" in resolved) ? resolved : null;
  const root = path.resolve(arg("root", null) ?? appCfg?.root ?? process.cwd());
  const limit = Number(arg("limit", "200"));
  const includeSrc = arg("include", null);
  const include = includeSrc ? new RegExp(includeSrc) : null;

  const graph = JSON.parse(
    fs.readFileSync(path.join(root, "ui-graph-out", "ui-graph.json"), "utf8"),
  ) as UiGraph;

  // --only <file:line>[,…]: apply exactly the proposals a gate approved.
  const only = (arg("only", null) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const proposals = proposalsFor(root, graph, limit, include).filter(
    (p) => !only.length || only.some((o) => o === `${p.file}:${p.line}` || (p.file.endsWith(o.split(":")[0]!) && String(p.line) === o.split(":")[1])),
  );
  const write = process.argv.includes("--write");

  console.log(`ui:ng-testids — ${proposals.length} proposal(s)${write ? "" : "  (preview — pass --write to apply)"}`);
  const byFile = new Map<string, Proposal[]>();
  for (const p of proposals) {
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file)!.push(p);
  }
  for (const [file, ps] of byFile) {
    console.log(`\n  ${file}  (${ps.length})`);
    for (const p of ps.slice(0, 8))
      console.log(`    :${String(p.line).padStart(4)}  <${p.tag}>  data-testid="${p.testId}"   — ${p.reason}`);
    if (ps.length > 8) console.log(`    … ${ps.length - 8} more`);
  }

  const outFile = path.join(root, "ui-graph-out", "qa", "testid-proposals.json");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ generated: new Date().toISOString(), proposals }, null, 2));
  console.log(`\n  wrote ui-graph-out/qa/testid-proposals.json`);

  if (write) console.log(`  applied ${applyProposals(root, proposals)} attribute(s)`);
  else console.log("  nothing written — this is a proposal for the app team to accept");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(`[ui:ng-testids] ${(e as Error).message}`);
    process.exit(1);
  });
