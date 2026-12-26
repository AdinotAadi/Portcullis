/**
 * `ui:promote` — stage 9, the move that makes a generated test the app's own.
 *
 * Promotion renames `<staged>/<target-id>.staged.ts` to
 * `<dir>/<target-id>.test.ts`. The rename IS the promotion (decision 37): a
 * staged file sits outside the app's default vitest glob by design, so until it
 * moves, `npm test` cannot see it. That is what keeps a mid-pipeline red out of
 * the developer's suite.
 *
 * WHY THIS IS A TOOL AND NOT A MANUAL STEP
 * ----------------------------------------
 * `promote-on: executed-green` was configured and read by nothing — TASKS T3.6,
 * "blocked on a decision, not on code". The decision it was blocked on is now
 * recorded in `ACCEPTANCE.md` B8: promotion is the orchestrator's move, on
 * `executed-green` only, per suite. A tool is the difference between that rule
 * being enforced and being remembered: the one thing promotion must never do is
 * move a file whose tests did not all pass, and a human doing renames by hand at
 * the end of a long run is exactly where that slips.
 *
 * WHAT IT REFUSES
 * ---------------
 *   - a target with ANY failing test in the run's results
 *   - a target with ZERO tests (a file that collected nothing is not green;
 *     it is the quietest failure vitest has)
 *   - a results file whose run recorded a FATAL run-level error (D10 / decision
 *     66: only fatal errors refuse; a non-fatal one, such as Karma's partial
 *     attribution warning, does not block an otherwise all-green run and is
 *     carried into the promotion reason as a note. A run error with no `kind`
 *     counts as fatal -- fail closed.)
 *   - a staged file that does not exist
 *   - a destination that already exists, unless --force — EXCEPT a maintenance
 *     amendment: the same packet at a higher spec-version replaces its own
 *     promoted test (module-packet §2/§6)
 *
 * It never edits test content. The header survives promotion: renaming changes
 * the name, never the provenance (module-packet §6).
 *
 * CLI:
 *   npx tsx promote.ts --root <app> --suite unit|component \
 *                      --results <results.json> [--config <yaml>] [--app <name>]
 *                      [--target <id>]... [--dry-run]
 *
 * Exit 0 when every requested target promoted or was correctly refused with a
 * recorded reason; exit 1 when a promotion was attempted and failed on I/O.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parseYaml } from "./preflight.js";
import { inspectAngularHarness, ZONE_DIAGNOSIS } from "./harness.js";
import { maintenanceReplaceAllowed } from "./promote-rules.js";
import { fatalRunErrors } from "./vitest-run.js";

const VERSION = "0.1";

export type PromoteVerdict = "promoted" | "refused" | "skipped";

export interface PromoteResult {
  target: string;
  verdict: PromoteVerdict;
  /** Why — always populated for `refused`, because a refusal with no reason is a report that failed. */
  reason: string;
  from: string | null;
  to: string | null;
  tests: { total: number; passed: number; failed: number };
}

export interface PromoteReport {
  tool: "ui:promote";
  version: string;
  suite: string;
  app: string;
  generated: string;
  /** The only verdict that moves a file. Read from config, never assumed. */
  promoteOn: string;
  results: PromoteResult[];
}

interface ResultsShape {
  suite?: string;
  /** `executed-green-live` when the run made real API calls (component live mode). */
  evidence?: string;
  run?: { errors?: { message?: string; kind?: string }[]; exitCode?: number | null };
  tests?: { file?: string; title?: string; status?: string }[];
}

/**
 * Target id -> filenames, per decision 37's naming.
 *
 * The PROMOTED extension is not a constant, because the rename is only a
 * promotion if the app's own runner then collects the file. React/vitest
 * collects `*.test.ts`; Angular's `src/test.ts` globs
 * `require.context('./', true, /.spec.ts$/)` and collects nothing else, so
 * an Angular file promoted to `.test.ts` would sit in the tree looking
 * promoted while `ng test` never ran it -- and the coverage ladder, whose
 * `TEST_FILE` regex accepts both spellings, would score it `executed-green`
 * on the strength of a test nobody executes. That is the N35 shape,
 * manufactured by QALC itself, so the extension is derived and never assumed.
 *
 * The STAGED extension is passed in rather than rebuilt: target discovery
 * accepts `.staged.tsx`, and rebuilding it as `.staged.ts` made a discovered
 * `.tsx` target report `no staged file` -- found, then declared missing.
 */
export const promotedExtFor = (stack: string | null): string =>
  stack === "angular" ? ".spec.ts" : ".test.ts";

const stagedName = (target: string, ext = ".staged.ts"): string => `${target}${ext}`;
const promotedName = (target: string, ext: string): string => `${target}${ext}`;

/**
 * Decide, from a run's results alone, whether one target earned promotion.
 *
 * Pure and exported so the rule can be tested without a filesystem — the rule
 * is the whole point of this module, and a rule you cannot test is a rule you
 * are trusting rather than enforcing.
 */
export function earnedPromotion(
  results: ResultsShape,
  stagedFile: string,
): { ok: boolean; reason: string; tests: { total: number; passed: number; failed: number } } {
  const runErrors = results.run?.errors ?? [];
  const norm = (f: string) => f.replace(/\\/g, "/").toLowerCase();
  const mine = (results.tests ?? []).filter(
    (t) => t.file && norm(t.file).endsWith(norm(stagedFile)),
  );
  const total = mine.length;
  const passed = mine.filter((t) => t.status === "passed").length;
  const failed = mine.filter((t) => t.status === "failed").length;
  const tests = { total, passed, failed };

  // A FATAL run-level error means the evidence itself is suspect, whatever
  // the per-test tallies say. Non-fatal ones (D10 / decision 66) do not block;
  // they surface as a note on the promotion. Missing `kind` = fatal.
  const fatal = fatalRunErrors(runErrors);
  if (fatal.length)
    return {
      ok: false,
      reason: `the run recorded ${fatal.length} fatal run-level error(s): ${fatal[0] || "unknown"}`,
      tests,
    };
  const notes = runErrors.filter((e) => e.kind === "non-fatal").map((e) => e.message ?? "unknown");
  if (total === 0)
    return {
      ok: false,
      reason:
        "no tests ran for this target — a file that collects nothing exits cleanly and is NOT green",
      tests,
    };
  if (failed > 0)
    return { ok: false, reason: `${failed} of ${total} test(s) failed`, tests };
  if (passed !== total)
    return {
      ok: false,
      reason: `${total - passed} of ${total} test(s) neither passed nor failed (skipped/todo) — not green`,
      tests,
    };
  const note = notes.length
    ? ` · promoted with ${notes.length} non-fatal run note(s): ${notes.join("; ")}`
    : "";
  return { ok: true, reason: `executed-green: ${passed}/${total} passed${note}`, tests };
}

// ---------------------------------------------------------------------------

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function argAll(name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < process.argv.length; i++)
    if (process.argv[i] === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1]);
  return out;
}

export function promote(opts: {
  root: string;
  suite: string;
  dir: string;
  staged: string;
  promoteOn: string;
  /** Extension the app's own runner collects. See `promotedExtFor`. */
  promotedExt: string;
  /** Per-target staged extension, as DISCOVERED on disk. */
  stagedExt?: Record<string, string>;
  results: ResultsShape;
  targets: string[];
  dryRun: boolean;
  force: boolean;
}): PromoteResult[] {
  const out: PromoteResult[] = [];
  for (const target of opts.targets) {
    const sExt = opts.stagedExt?.[target] ?? ".staged.ts";
    const from = path.join(opts.root, opts.staged, stagedName(target, sExt));
    // A LIVE-green test calls the real QA API. It must never land in the
    // developer's default `npm test` / `ng test` tree, where it would fail on
    // every machine without the API and a token — so it promotes into `live/`,
    // which the app's default config excludes and `test:live` runs.
    const live = opts.results.evidence === "executed-green-live";
    const to = path.join(opts.root, opts.dir, ...(live ? ["live"] : []), promotedName(target, opts.promotedExt));

    if (!fs.existsSync(from)) {
      out.push({
        target,
        verdict: "skipped",
        reason: `no staged file at ${path.relative(opts.root, from).replace(/\\/g, "/")}`,
        from: null,
        to: null,
        tests: { total: 0, passed: 0, failed: 0 },
      });
      continue;
    }

    const verdict = earnedPromotion(opts.results, stagedName(target, sExt));
    if (!verdict.ok) {
      out.push({
        target,
        verdict: "refused",
        reason: `${opts.promoteOn} not reached — ${verdict.reason}`,
        from,
        to: null,
        tests: verdict.tests,
      });
      continue;
    }
    let reason = verdict.reason;
    if (fs.existsSync(to) && !opts.force) {
      // The maintenance lane (module-packet §2/§6): the same packet at a higher
      // spec-version replaces its own promoted test. Anything else — a human
      // file, a different packet, the same or a lower version — still refuses.
      const amend = maintenanceReplaceAllowed(fs.readFileSync(from, "utf8"), fs.readFileSync(to, "utf8"));
      if (!amend.ok) {
        out.push({
          target,
          verdict: "refused",
          reason: `destination already exists: ${path.relative(opts.root, to).replace(/\\/g, "/")} — ${amend.reason}; pass --force to replace`,
          from,
          to,
          tests: verdict.tests,
        });
        continue;
      }
      reason = `${verdict.reason} · ${amend.reason}`;
    }
    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
    }
    out.push({
      target,
      verdict: "promoted",
      reason,
      from,
      to,
      tests: verdict.tests,
    });
  }
  return out;
}

async function main(): Promise<void> {
  const root = path.resolve(arg("root", ".") ?? ".");
  const suite = arg("suite", "unit") ?? "unit";
  const resultsPath = arg("results", null);
  const configPath = arg("config", null);
  const appKey = arg("app", null);
  const dryRun = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");

  if (!resultsPath) {
    console.error("[ui:promote] --results <results.json> is required — promotion needs evidence");
    process.exit(2);
  }
  if (!fs.existsSync(resultsPath)) {
    console.error(`[ui:promote] no results at ${resultsPath}`);
    process.exit(2);
  }
  const results = JSON.parse(fs.readFileSync(resultsPath, "utf8")) as ResultsShape;

  // Suite paths + promote-on come from config, never from a default.
  let dir = "";
  let staged = "";
  let stack: string | null = null;
  let promoteOn = "executed-green";
  if (configPath && fs.existsSync(configPath)) {
    const cfg = parseYaml(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const apps = (cfg.apps ?? {}) as Record<string, Record<string, unknown>>;
    // `resolveApp` errors on an ambiguous --app and this did not: it took
    // whichever entry happened to be first, so a promote run against a
    // multi-app config could rename files in the WRONG repository and
    // report success. Renames are not a step you get to guess at.
    const names = Object.keys(apps);
    if (!appKey && names.length > 1) {
      console.error(
        `[ui:promote] --app is required: the config defines ${names.length} apps ` +
          `(${names.join(", ")}). Promotion RENAMES files; it will not guess which repo.`,
      );
      process.exit(2);
    }
    const app = appKey ? apps[appKey] : Object.values(apps)[0];
    if (appKey && !app) {
      console.error(`[ui:promote] app "${appKey}" not in config (have: ${names.join(", ")})`);
      process.exit(2);
    }
    const suiteCfg = ((app?.[suite] ?? {}) as Record<string, unknown>) ?? {};
    stack = suiteCfg.stack ? String(suiteCfg.stack) : null;
    dir = String(suiteCfg.dir ?? "");
    staged = String(suiteCfg.staged ?? "");
    promoteOn = String(
      suiteCfg["promote-on"] ??
        ((cfg[suite] as Record<string, unknown>)?.["promote-on"] ?? "executed-green"),
    );
  }
  if (!dir || !staged) {
    console.error(
      `[ui:promote] suite \`${suite}\` has no dir/staged in config — cannot promote without knowing where`,
    );
    process.exit(2);
  }

  // Default: every staged file present.
  let targets = argAll("target");

  // Discovery records the extension it SAW. Rebuilding it as `.staged.ts`
  // sent a discovered `.tsx` target to a path that does not exist, so it was
  // found and then reported missing in the same run.
  const stagedExt: Record<string, string> = {};
  const stagedDir = path.join(root, staged);
  if (fs.existsSync(stagedDir))
    for (const f of fs.readdirSync(stagedDir)) {
      const m = /^(.*)(.staged.tsx?)$/.exec(f);
      if (m) stagedExt[m[1]] = m[2];
    }
  if (!targets.length) targets = Object.keys(stagedExt);

  const promotedExt = arg("promoted-ext", null) ?? promotedExtFor(stack);

  // Promotion's entire claim is that the app's OWN runner now collects this
  // file. Renaming it correctly is necessary and not sufficient: if the app's
  // test entry cannot boot, the promoted spec sits in the tree looking
  // promoted while `ng test` executes nothing -- and the coverage ladder,
  // which only reads the filename and the results, scores it `executed-green`
  // regardless.
  //
  // Measured, not assumed: two specs were promoted into `websm_ui` as
  // `.spec.ts`, correctly named and correctly placed, and `ng test` still
  // printed `TOTAL: 0 SUCCESS` because `src/test.ts` is broken (N35). QALC
  // would have handed over 40 green tests that never run again.
  //
  // preflight sees the same report and only WARNs, because QALC runs through
  // its own entry and a broken app entry does not stop a QA run. Here it is
  // fatal, because here the app's entry is the whole point.
  const harness = inspectAngularHarness(root);
  if (harness.brokenApp.length && !force) {
    console.error(
      `[ui:promote] REFUSED — the app's own test harness cannot load, so a promoted spec ` +
        `would never run: ${harness.brokenApp.join("; ")}.`,
    );
    console.error(`[ui:promote] ${ZONE_DIAGNOSIS}`);
    console.error(
      `[ui:promote] Fix the app's entry first, or pass --force to promote anyway ` +
        `(the files move; the evidence that they still run does not come with them).`,
    );
    process.exit(2);
  }
  if (harness.brokenApp.length && force)
    console.warn(
      `[ui:promote] --force: promoting although the app's test harness cannot load. ` +
        `These specs will NOT be executed by \`ng test\` until that is fixed: ${harness.brokenApp.join("; ")}`,
    );
  const out = promote({
    root,
    suite,
    dir,
    staged,
    promoteOn,
    promotedExt,
    stagedExt,
    results,
    targets,
    dryRun,
    force,
  });
  const report: PromoteReport = {
    tool: "ui:promote",
    version: VERSION,
    suite,
    app: appKey ?? "",
    generated: new Date().toISOString(),
    promoteOn,
    results: out,
  };

  console.log(
    `[ui:promote] ${stack ?? "react"} lane — promoting to \`${promotedExt}\`, the extension ` +
      `this app's own runner collects`,
  );
  for (const r of out) {
    const mark = r.verdict === "promoted" ? "✅" : r.verdict === "refused" ? "⛔" : "·";
    console.log(`[ui:promote] ${mark} ${r.target} — ${r.reason}`);
    if (r.verdict === "promoted")
      console.log(
        `[ui:promote]      ${path.relative(root, r.from!).replace(/\\/g, "/")} -> ${path.relative(root, r.to!).replace(/\\/g, "/")}`,
      );
  }
  const promoted = out.filter((r) => r.verdict === "promoted").length;
  console.log(
    `[ui:promote] ${promoted} promoted · ${out.filter((r) => r.verdict === "refused").length} refused · ${out.filter((r) => r.verdict === "skipped").length} skipped${dryRun ? "  (dry run — nothing moved)" : ""}`,
  );
  if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main().catch((e) => {
    console.error(`[ui:promote] ${(e as Error).message}`);
    process.exit(1);
  });
