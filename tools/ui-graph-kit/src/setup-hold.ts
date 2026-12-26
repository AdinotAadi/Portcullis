/**
 * ui:setup-hold — hold back specs whose test setups are not active (G38).
 *
 *   npx tsx scripts/ui-graph/setup-hold.ts [--root .] [--out ui-graph-out]
 *                                          [--suite automation|unit|component]
 *                                          [--target <id>]… [--json]
 *
 * WHY THIS EXISTS
 * ---------------
 * The designers declare `setup-dependencies: [<id>, …]` in every test-spec's
 * frontmatter — the setups the spec cannot run without — and nothing read it.
 * A spec whose inbox, seed or helper was never stood up was transcribed and
 * run anyway, failed for an environmental reason, and cost a triage pass to
 * say so. This is the consumer: run before transcription, it compares each
 * spec's list with `qa/test-setup.json` and names every target that must wait.
 *
 * ONLY `active` SATISFIES (F1). `approved` means a human agreed to it, not
 * that anything showed it works; `detected`, `unknown`, `skipped`, `failed`
 * and an id the registry does not hold at all all block.
 *
 * Reads   <out>/qa/test-specs/*.md       (automation, unit)
 *         <out>/qa/component-specs/*.md  (component)
 *         <out>/qa/test-setup.json
 * Writes  <out>/qa/setup-hold.json
 * Exit    0 nothing held · 1 at least one target held · 2 usage error
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { findSetup, type TestSetupRegistry } from "./test-setup.js";

export type HoldSuite = "automation" | "unit" | "component";

/** Spec dirs, relative to the output dir, and the suites whose specs live there. */
export const HOLD_SPEC_DIRS: { dir: string; suites: HoldSuite[] }[] = [
  { dir: "qa/test-specs", suites: ["automation", "unit"] },
  { dir: "qa/component-specs", suites: ["component"] },
];

export interface Blocking {
  /** The id the spec declared. */
  id: string;
  /** The registry record that answers it (may differ: a catalogue alias), or null. */
  record: string | null;
  /** The record's status, or `absent` when the registry has no such setup. */
  status: string;
}

export interface HeldTarget {
  target: string;
  /** Root-relative spec path. */
  spec: string;
  suite: string | null;
  blocking: Blocking[];
}

export interface ClearTarget {
  target: string;
  spec: string;
  suite: string | null;
  dependencies: string[];
}

export interface SetupHoldReport {
  generatedAt: string;
  /** Root-relative registry path, or null when there is none. */
  registry: string | null;
  specsScanned: number;
  held: HeldTarget[];
  clear: ClearTarget[];
  /** Specs whose frontmatter has no `setup-dependencies` key — a designer-contract defect, reported, not held. */
  undeclared: { target: string; spec: string }[];
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

function frontmatter(text: string): string | null {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/.exec(text);
  return m ? m[1]!.replace(/\r\n/g, "\n") : null;
}

const clean = (v: string) => v.trim().replace(/^["'`]|["'`]$/g, "").trim();

/**
 * `setup-dependencies` from a spec's frontmatter: the inline form
 * `[a, b]` / `[]`, or a block list of `- a` lines. `null` when the key is
 * absent (not the same as an empty list).
 */
export function parseSetupDependencies(text: string): string[] | null {
  const fm = frontmatter(text);
  if (fm === null) return null;
  const lines = fm.split("\n");
  const i = lines.findIndex((l) => /^setup-dependencies\s*:/.test(l));
  if (i < 0) return null;
  const rest = lines[i]!.replace(/^setup-dependencies\s*:/, "").trim();
  if (rest.startsWith("[")) {
    const inner = rest.replace(/^\[/, "").replace(/\].*$/, "");
    return inner
      .split(",")
      .map(clean)
      .filter((x) => x && x !== "none");
  }
  if (rest && rest !== "" && !rest.startsWith("#")) {
    const v = clean(rest);
    return v && v !== "none" && v !== "null" && v !== "~" ? [v] : [];
  }
  const out: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    const m = /^\s+-\s*(.+?)\s*$/.exec(lines[j]!);
    if (!m) {
      if (/^\s*$/.test(lines[j]!)) continue;
      break;
    }
    const v = clean(m[1]!.replace(/\s+#.*$/, ""));
    if (v) out.push(v);
  }
  return out;
}

function fmValue(text: string, key: string): string | null {
  const fm = frontmatter(text);
  if (!fm) return null;
  const m = new RegExp(`^${key}\\s*:\\s*(.+)$`, "m").exec(fm);
  const v = m ? clean(m[1]!) : "";
  return v && v !== "null" ? v : null;
}

// ---------------------------------------------------------------------------
// The hold
// ---------------------------------------------------------------------------

export function readRegistryFile(file: string): TestSetupRegistry | null {
  if (!fs.existsSync(file)) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as TestSetupRegistry;
    return v && Array.isArray(v.setups) ? v : null;
  } catch {
    return null;
  }
}

export function computeSetupHold(opts: {
  root: string;
  /** Output dir holding `qa/` (default `<root>/ui-graph-out`). */
  outDir?: string;
  suite?: HoldSuite;
  /** Restrict to these target ids. */
  targets?: string[];
}): SetupHoldReport {
  const root = path.resolve(opts.root);
  const outDir = path.resolve(root, opts.outDir ?? "ui-graph-out");
  const regFile = path.join(outDir, "qa", "test-setup.json");
  const reg = readRegistryFile(regFile);
  const rel = (p: string) => path.relative(root, p).replace(/\\/g, "/");

  const report: SetupHoldReport = {
    generatedAt: new Date().toISOString(),
    registry: reg ? rel(regFile) : null,
    specsScanned: 0,
    held: [],
    clear: [],
    undeclared: [],
  };
  const wanted = opts.targets?.length ? new Set(opts.targets) : null;

  for (const { dir, suites } of HOLD_SPEC_DIRS) {
    if (opts.suite && !suites.includes(opts.suite)) continue;
    const abs = path.join(outDir, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).filter((n) => n.endsWith(".md")).sort()) {
      const file = path.join(abs, f);
      const text = fs.readFileSync(file, "utf8");
      const target =
        fmValue(text, "target") ?? fmValue(text, "target-id") ?? fmValue(text, "packet") ?? path.basename(f, ".md");
      if (wanted && !wanted.has(target) && !wanted.has(path.basename(f, ".md"))) continue;
      // Both unit and automation specs share qa/test-specs; a spec that says
      // which suite it is for is filtered by it.
      const suite = fmValue(text, "suite") ?? (suites.length === 1 ? suites[0]! : null);
      if (opts.suite && suite && suite !== opts.suite) continue;
      report.specsScanned++;
      const deps = parseSetupDependencies(text);
      if (deps === null) {
        report.undeclared.push({ target, spec: rel(file) });
        continue;
      }
      const blocking: Blocking[] = [];
      for (const id of deps) {
        const rec = reg ? findSetup(reg, id) : undefined;
        if (!rec) blocking.push({ id, record: null, status: reg ? "absent" : "absent (no test-setup.json)" });
        else if (rec.status !== "active") blocking.push({ id, record: rec.id, status: rec.status });
      }
      if (blocking.length) report.held.push({ target, spec: rel(file), suite, blocking });
      else report.clear.push({ target, spec: rel(file), suite, dependencies: deps });
    }
  }
  return report;
}

export function writeSetupHold(outDir: string, report: SetupHoldReport): string {
  const file = path.join(outDir, "qa", "setup-hold.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n", "utf8");
  return file;
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
function argAll(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1]!);
  });
  return out;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url.toLowerCase() === pathToFileURL(path.resolve(entry)).href.toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const root = path.resolve(arg("root", null) ?? process.cwd());
  const outDir = path.resolve(root, arg("out", null) ?? "ui-graph-out");
  const suiteArg = arg("suite", null);
  if (suiteArg !== null && suiteArg !== "automation" && suiteArg !== "unit" && suiteArg !== "component") {
    console.error(`[setup-hold] --suite ${suiteArg} is not a suite (unit | component | automation)`);
    process.exit(2);
  }
  const report = computeSetupHold({
    root,
    outDir,
    suite: (suiteArg as HoldSuite | null) ?? undefined,
    targets: argAll("target"),
  });
  const file = writeSetupHold(outDir, report);
  if (process.argv.includes("--json")) console.log(JSON.stringify(report));
  else {
    if (!report.registry) console.log(`[setup-hold] no qa/test-setup.json — every declared dependency blocks (run ui:test-setup)`);
    for (const h of report.held)
      console.log(
        `[setup-hold] HELD  ${h.target} — ${h.blocking.map((b) => `${b.id} (${b.status})`).join(", ")}`,
      );
    for (const u of report.undeclared)
      console.log(`[setup-hold] WARN  ${u.target} — spec frontmatter has no setup-dependencies key (${u.spec})`);
    console.log(
      `[setup-hold] ${report.specsScanned} spec(s): ${report.held.length} held, ${report.clear.length} clear` +
        `${report.undeclared.length ? `, ${report.undeclared.length} undeclared` : ""} — wrote ${path.relative(root, file)}`,
    );
  }
  process.exit(report.held.length ? 1 : 0);
}
