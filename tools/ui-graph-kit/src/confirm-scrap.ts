/**
 * `ui:confirm scrap` — retires a held test a human has judged redundant (decision 68).
 *
 * WHY A SCRIPT, AND WHY IT NEVER DECIDES
 * --------------------------------------
 * A held test whose packet changed is re-evaluated by every backlog; when the bug-index rows it
 * rested on are gone, the backlog only PROPOSES it obsolete. Deleting a test that caught a real
 * bug is not a call a script makes. So this subcommand acts only on a human's decision file
 * (`gate: held-reevaluate`, `decision: scrap`, `by: human`, for the issue's target) and then
 * does, in one place, the three things that belong together:
 *
 *   1. the issue becomes `obsolete` ("product changed") — no longer open, so prep stops
 *      linking failures to it and a re-hit of the same failure files a new issue;
 *   2. the held staged test file is removed — and ONLY a file inside the configured staged / spec
 *      dir; anything else is refused;
 *   3. the ledger hold is released (`releaseHold`, the same core `ui:ledger release-hold` runs).
 *
 * The next backlog then offers the target as ordinary work on the new packet. A `keep` decision is
 * refused here: the backlog applies it. Every refusal happens before anything is changed.
 *
 * Pure core (`scrapIssue`) + a thin main, like confirm-tally.ts. Library use — importing this
 * module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { readHumanDecision } from "./gate.js";
import { ISSUE_ID, loadLedger, releaseHold, saveLedger } from "./ledger.js";
import { frontmatterField } from "./spec-guard.js";
import { parseYaml } from "./preflight.js";
import type { KnownIssue } from "./confirm-issues.js";

/** Used when no config names a dir: the kit's own defaults (module/component fallbacks, backlog's spec dir). */
const DEFAULT_DIRS = ["client/e2e/qalc", "src/__tests__/qalc/unit/staged", "src/__tests__/qalc/staged"];

const TEST_FILE = /\.(?:tsx?|mts)$/;

export interface ScrapResult {
  ok: boolean;
  lines: string[];
}

const readJson = <T>(f: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return undefined;
  }
};

/** The dirs a held test may live in: every app's `spec-dir` and `unit.staged` / `component.staged`, plus any given. */
export function configuredTestDirs(root: string, configPath: string | null, extra: string[] = []): string[] {
  const out = [...extra];
  const file = configPath ?? path.join(root, "qa-pipeline.config.yaml");
  try {
    if (fs.existsSync(file)) {
      const apps = (parseYaml(fs.readFileSync(file, "utf8")) as { apps?: Record<string, Record<string, unknown>> }).apps ?? {};
      for (const a of Object.values(apps)) {
        if (typeof a["spec-dir"] === "string") out.push(a["spec-dir"]);
        for (const suite of ["unit", "component"]) {
          const s = a[suite] as Record<string, unknown> | undefined;
          if (s && typeof s["staged"] === "string") out.push(s["staged"]);
        }
      }
    }
  } catch {
    /* an unreadable config falls back to the defaults below */
  }
  return out.length ? out : DEFAULT_DIRS;
}

/** The staged file a held target names: the backlog's `held[]` entry, else its packet's `test-file` / `spec-file`. */
export function heldStagedFile(qaOut: string, target: string): string | null {
  const qa = path.join(qaOut, "qa");
  let backlogs: string[] = [];
  try {
    backlogs = fs.readdirSync(qa).filter((f) => /backlog\.json$/.test(f)).sort();
  } catch {
    /* none */
  }
  for (const f of backlogs) {
    const j = readJson<{ held?: { target?: string; stagedFile?: string | null }[] }>(path.join(qa, f));
    const h = j?.held?.find((x) => x?.target === target);
    if (h?.stagedFile) return h.stagedFile;
  }
  for (const [dir, field] of [["packets", "spec-file"], ["module-packets", "test-file"], ["component-packets", "test-file"]] as const) {
    const p = path.join(qa, dir, `${target}.md`);
    try {
      const v = frontmatterField(fs.readFileSync(p, "utf8"), field);
      if (v && v !== "null") return v;
    } catch {
      /* next */
    }
  }
  return null;
}

/**
 * Validate everything, then scrap. Returns the lines to print; the last is
 * `QALC-CONFIRM-SCRAP: PASS|FAIL …`.
 */
export function scrapIssue(opts: {
  root: string;
  qaOut?: string;
  issue: string;
  gate: string;
  run?: string;
  configPath?: string | null;
  stagedDirs?: string[];
}): ScrapResult {
  const root = path.resolve(opts.root);
  const qaOut = opts.qaOut ?? path.join(root, "ui-graph-out");
  const fail = (why: string): ScrapResult => ({ ok: false, lines: [`QALC-CONFIRM-SCRAP: FAIL ${why} — nothing changed`] });

  if (!ISSUE_ID.test(opts.issue)) return fail(`${opts.issue} is not an issue id (expected ISSUE-<n>)`);
  const knownFile = path.join(qaOut, "qa", "known-issues.json");
  const known: KnownIssue[] = readJson<{ issues?: KnownIssue[] }>(knownFile)?.issues ?? [];
  const issue = known.find((k) => k.id === opts.issue);
  if (!issue) return fail(`${opts.issue} is not in ${path.relative(root, knownFile).replace(/\\/g, "/")}`);
  if (issue.status !== "open") return fail(`${opts.issue} is ${issue.status}, not open — only an open issue can be scrapped`);

  // The human's answer: THIS gate, by a human, for THIS issue's target, and scrap.
  const d = readHumanDecision(opts.gate, "held-reevaluate", { target: issue.target });
  if (!d.ok) return fail(d.reason);
  const answer = String(d.decision["decision"]);
  if (answer !== "scrap")
    return fail(`${path.basename(opts.gate)} records "${answer}", not scrap — a keep is applied by the next backlog, never here`);

  let ledger;
  try {
    ledger = loadLedger(qaOut);
  } catch (e) {
    return fail((e as Error).message);
  }
  const held = ledger.targets[issue.target]?.held;
  if (!held) return fail(`${issue.target} is not held — there is no hold to release`);
  if (held.issue !== issue.id) return fail(`${issue.target} is held on ${held.issue}, not ${issue.id}`);

  // The file: from the backlog's held[] entry (else the packet), and only inside a configured test dir.
  const staged = heldStagedFile(qaOut, issue.target);
  let remove: string | null = null;
  if (staged) {
    const abs = path.resolve(root, staged);
    const dirs = configuredTestDirs(root, opts.configPath ?? null, opts.stagedDirs).map((x) => path.resolve(root, x));
    const inside = dirs.some((dir) => {
      const rel = path.relative(dir, abs);
      return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (!inside || !TEST_FILE.test(abs))
      return fail(`${staged} is not a test file inside a configured staged/spec dir (${dirs.map((x) => path.relative(root, x).replace(/\\/g, "/")).join(", ")}) — refusing to delete it`);
    if (fs.existsSync(abs)) {
      if (!fs.statSync(abs).isFile()) return fail(`${staged} is not a file`);
      remove = abs;
    }
  }

  // Past every refusal. The ledger core re-validates the gate; it cannot refuse a gate just read.
  const run = opts.run ?? issue.runs.at(-1) ?? "unknown";
  const rel = releaseHold(ledger, { target: issue.target, run, gate: opts.gate });
  if (!rel.ok) return fail(rel.message);
  issue.status = "obsolete";
  issue.obsolete_reason = "product changed";
  fs.writeFileSync(knownFile, JSON.stringify({ issues: known }, null, 2) + "\n", "utf8");
  if (remove) fs.rmSync(remove);
  saveLedger(qaOut, ledger);

  return {
    ok: true,
    lines: [
      `QALC-CONFIRM-SCRAP: PASS ${issue.id} obsolete (product changed); ${
        remove ? `removed ${path.relative(root, remove).replace(/\\/g, "/")}` : "no staged file on disk"
      }; hold on ${issue.target} released`,
    ],
  };
}

export const SCRAP_USAGE =
  "usage: ui:confirm scrap --issue <ISSUE-n> --gate <decision-file> [--root .] [--out ui-graph-out] [--run <run>] [--config <qa-pipeline.config.yaml>] [--staged-dir <dir>]";

export function scrapMain(argv: string[]): number {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  const issue = arg("issue");
  const gate = arg("gate");
  if (!issue || !gate) {
    console.error(SCRAP_USAGE);
    return 2;
  }
  const root = path.resolve(arg("root") ?? ".");
  const stagedDir = arg("staged-dir");
  const r = scrapIssue({
    root,
    qaOut: path.resolve(root, arg("out") ?? "ui-graph-out"),
    issue,
    gate: path.resolve(root, gate),
    run: arg("run"),
    configPath: arg("config") ? path.resolve(root, arg("config")!) : null,
    stagedDirs: stagedDir ? [stagedDir] : [],
  });
  for (const l of r.lines) console.log(l);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(scrapMain(process.argv.slice(2)));
}
