/** Output writers: graph JSON, a human report, and per-screen test briefs. */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ElementNode, GraphNode, RouteNode, UiGraph } from "./types.js";

export function writeJson(outDir: string, graph: UiGraph) {
  fs.mkdirSync(outDir, { recursive: true });
  const f = path.join(outDir, "ui-graph.json");
  fs.writeFileSync(f, JSON.stringify(graph, null, 2), "utf8");
  return f;
}

export function writeReport(outDir: string, graph: UiGraph) {
  const els = graph.nodes.filter((n): n is ElementNode => n.type === "element");
  const routes = graph.nodes.filter((n): n is RouteNode => n.type === "route");
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const L: string[] = [];

  L.push("# UI Interaction Graph\n");
  L.push(`Generated ${graph.generatedAt}\n`);
  L.push("## Totals\n");
  for (const [k, v] of Object.entries(graph.stats)) L.push(`- **${k}**: ${v}`);

  L.push("\n## Locator health\n");
  const buckets = { solid: 0, ok: 0, weak: 0, broken: 0 };
  for (const e of els) {
    const s = e.fragility.score;
    if (s === 0) buckets.solid++;
    else if (s < 20) buckets.ok++;
    else if (s < 45) buckets.weak++;
    else buckets.broken++;
  }
  L.push(`| bucket | count | meaning |`);
  L.push(`|---|---|---|`);
  L.push(`| solid (0) | ${buckets.solid} | testid or unique role+name |`);
  L.push(`| ok (1-19) | ${buckets.ok} | usable, copy-coupled |`);
  L.push(`| weak (20-44) | ${buckets.weak} | dynamic name or collision |`);
  L.push(`| broken (45+) | ${buckets.broken} | no reliable locator — needs a testid |`);

  L.push("\n## Screens\n");
  for (const r of routes.sort((a, b) => a.path.localeCompare(b.path))) {
    const comp = graph.edges.find((e) => e.type === "ROUTE_RENDERS" && e.from === r.id);
    const onRoute = els.filter((e) => e.hints.routes.includes(r.urlPath));
    const guard = r.guards.length ? ` — guard: ${r.guards.join(", ")}` : "";
    L.push(
      `- \`${r.urlPath}\` -> ${comp ? byId.get(comp.to)?.label : "?"}${guard} — ${onRoute.length} interactive elements`,
    );
  }

  L.push("\n## Elements needing a data-testid\n");
  const needy = els
    .filter((e) => e.hints.needsTestId)
    .sort((a, b) => b.fragility.score - a.fragility.score)
    .slice(0, 80);
  L.push(`| file:line | element | why | suggested testid |`);
  L.push(`|---|---|---|---|`);
  for (const e of needy)
    L.push(
      `| ${e.file}:${e.line} | ${e.label.replace(/\|/g, "\\|")} | ${e.fragility.reasons.join("; ")} | \`${e.hints.suggestedTestId}\` |`,
    );

  L.push("\n## Diagnostics\n");
  for (const d of graph.diagnostics.slice(0, 120))
    L.push(`- **${d.code}** ${d.message}`);

  const f = path.join(outDir, "ui-graph.md");
  fs.writeFileSync(f, L.join("\n"), "utf8");
  return f;
}

/**
 * One brief per component — this is the artefact a test author (human or
 * model) reads instead of the source file.
 */
export function writeBriefs(outDir: string, graph: UiGraph) {
  const dir = path.join(outDir, "briefs");
  fs.mkdirSync(dir, { recursive: true });
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const comps = graph.nodes.filter((n) => n.type === "component");
  const els = graph.nodes.filter((n): n is ElementNode => n.type === "element");
  let count = 0;

  for (const c of comps) {
    const own = els.filter((e) => e.component === c.id);
    if (!own.length) continue;
    const L: string[] = [];
    L.push(`# ${c.label}\n`);
    L.push(`Source: \`${c.file}\`\n`);
    const routes = [...new Set(own.flatMap((e) => e.hints.routes))];
    if (routes.length) L.push(`Reachable from: ${routes.map((r) => `\`${r}\``).join(", ")}\n`);
    const pre = own.find((e) => e.hints.preconditionSteps.length)?.hints.preconditionSteps;
    if (pre?.length) L.push(`Preconditions: ${pre.join(" -> ")}\n`);

    const apis = graph.edges
      .filter((e) => e.type === "FETCHES_ON_MOUNT" && e.from === c.id)
      .map((e) => byId.get(e.to)?.label);
    if (apis.length) L.push(`Network on mount: ${apis.map((a) => `\`${a}\``).join(", ")}\n`);

    L.push(`\n## Interactive elements\n`);
    for (const e of own) {
      L.push(`### ${e.label} — \`${e.file}:${e.line}\``);
      L.push(`- kind/role: \`${e.kind}\` / \`${e.role ?? "none"}\``);
      L.push(`- actions: ${e.actions.join(", ")}`);
      L.push(`- locator: \`${e.locators[0]?.expression}\`${e.locators[0]?.notes ? ` — ${e.locators[0].notes}` : ""}`);
      if (e.locators[1]) L.push(`- fallback: \`${e.locators[1].expression}\``);
      if (e.visibility.gates.length)
        L.push(`- renders only when: ${e.visibility.gates.map((g) => `\`${g}\``).join(" AND ")}`);
      if (e.states.disabledWhen) L.push(`- disabled when: \`${e.states.disabledWhen}\``);
      if (e.states.readOnlyWhen) L.push(`- read-only when: \`${e.states.readOnlyWhen}\``);
      if (e.validation.length) L.push(`- validation: ${e.validation.join("; ")}`);
      if (e.hints.debounceMs) L.push(`- debounced ${e.hints.debounceMs}ms before it acts`);
      if (e.effects.api.length)
        L.push(`- calls: ${e.effects.api.map((a) => `\`${byId.get(a)?.label ?? a}\``).join(", ")}`);
      if (e.effects.opens.length)
        L.push(`- opens: ${e.effects.opens.map((o) => byId.get(o)?.label ?? o).join(", ")}`);
      if (e.effects.navigatesTo.length)
        L.push(`- navigates to: ${e.effects.navigatesTo.join(", ")}`);
      if (e.effects.toasts.length)
        L.push(`- toasts: ${e.effects.toasts.map((t) => `${t.level}: "${t.message}"`).join(", ")}`);
      if (e.effects.closesOverlay) L.push(`- closes its overlay`);
      if (e.hints.settleOn.length)
        L.push(`- wait for to disappear: ${e.hints.settleOn.map((s) => `"${s}"`).join(", ")}`);
      if (e.hints.assertOn.error.length)
        L.push(`- error copy to assert: ${e.hints.assertOn.error.map((s) => `"${s}"`).join(", ")}`);
      if (e.hints.assertOn.empty.length)
        L.push(`- empty-state copy: ${e.hints.assertOn.empty.map((s) => `"${s}"`).join(", ")}`);
      if (e.ambiguity.strictModeRisk)
        L.push(`- **strict-mode risk**: collides with ${e.ambiguity.duplicates.length} sibling(s)`);
      if (e.fragility.score)
        L.push(`- fragility ${e.fragility.score}: ${e.fragility.reasons.join("; ")}`);
      L.push("");
    }

    const safe = (c.file ?? c.label).replace(/[^a-zA-Z0-9]+/g, "-");
    fs.writeFileSync(path.join(dir, `${safe}--${c.label}.md`), L.join("\n"), "utf8");
    count++;
  }
  return { dir, count };
}
