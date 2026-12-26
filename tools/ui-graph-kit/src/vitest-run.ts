/**
 * QALC vitest runner — `ui:unit-run` and `ui:component-run` (TASKS.md T3.5).
 *
 * The execution surface for the two jsdom suites, and the sibling of `run.ts`:
 * same contract, same normalised output shape, different engine. One module
 * serves both suites because they differ only in which files are named and
 * what the result is called — the unit suite runs pure modules, the component
 * suite renders one component, and vitest cannot tell them apart.
 *
 *   - only the files named on `--specs` run — never a whole directory;
 *   - `--retry=0` is forced on the command line (gate-policy §5.3, and
 *     invariant §1's "a retried pass is never evidence"). It is passed as an
 *     argument precisely so it overrides whatever `retry` the app's own vitest
 *     config sets — QALC must not depend on an app config it does not own;
 *   - test files are never written, moved or rewritten. Promotion
 *     (`*.staged.tsx` -> `*.test.tsx`) is the orchestrator's move at T3.6,
 *     never this runner's;
 *   - `results.json` is written even when vitest crashes, is absent, or emits
 *     no report at all (try/finally) — a run that leaves no evidence is
 *     indistinguishable from a run that never happened.
 *
 * EVIDENCE VOCABULARY. This runner produces `executed-green`, never
 * `runtime-proven` (decisions 35 and 50, gate-policy invariant §8). A jsdom
 * pass is real evidence on its own axis and is not evidence on the automation
 * axis. Nothing here writes that word; the verifier does, and it reads
 * `tool` below to know which vocabulary it is in.
 *
 * NO TRACES. There is no browser and no trace fixture, so there is no
 * `traces` block. Decision 43 already has the triager handling `traceDir:
 * null` — the vitest error output is the record.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { normalizeVitestReport, type VitestRunResults } from "./vitest-run.js";
 *
 * CLI use:
 *
 *   npx tsx vitest-run.ts --root <app-root> --suite unit|component \
 *                         --specs a.test.ts b.test.ts --out <dir> [--qa-out ui-graph-out]
 *
 * Before vitest starts, every named file passes the pre-execution guard
 * (`spec-guard.ts`); a failing guard exits 2 without running anything.
 *
 * Exit code mirrors vitest's.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { formatFinding, runPreExecGuards, type GuardFinding } from "./spec-guard.js";
import { testFileHashes } from "./provenance.js";

const VERSION = "0.1";
const MAX_ERROR_MESSAGE = 2000;
const MAX_STACK_HEAD_LINES = 6;
const MAX_STACK_HEAD_CHARS = 1000;

// ===========================================================================
// Normalised output — deliberately the same shape as run.ts's RunResults,
// minus the traces block, so downstream stages read one structure.
// ===========================================================================

export type TestStatus = "passed" | "failed" | "skipped";

export type VitestSuite = "unit" | "component";

/**
 * Whether a RUN-LEVEL error leaves the per-test results interpretable
 * (decision 66, Prep). `fatal` — no parseable report, nothing collected, a
 * missing spec, a spawn/config/compile/collection failure: the run cannot be
 * judged test by test and is reported as infrastructure. `non-fatal` — a note
 * the per-test results survive (Karma's partial-attribution warning).
 */
export type RunErrorKind = "fatal" | "non-fatal";

export interface NormalizedError {
  message: string;
  stack: string | null;
  /**
   * Set on every `run.errors[]` entry; per-test errors leave it unset. Optional
   * because it is additive (decision 66) — results files written before it
   * exist carry none, and `fatalRunErrors` reads that absence as fatal.
   */
  kind?: RunErrorKind;
}

/**
 * The messages of the run-level errors that make a run uninterpretable.
 *
 * A MISSING `kind` counts as fatal: a results file that predates the field
 * cannot say its errors were harmless, so it fails closed rather than being
 * judged test by test on evidence nobody vouched for (decision 66).
 */
export function fatalRunErrors(errors: { message: string; kind?: string }[]): string[] {
  return errors.filter((e) => e.kind !== "non-fatal").map((e) => e.message);
}

export interface NormalizedTest {
  /** Test file, root-relative, forward slashes. */
  file: string;
  /** Full title path, " > "-joined — matches run.ts's `title`. */
  title: string;
  status: TestStatus;
  durationMs: number;
  errors: NormalizedError[];
  /** Retries actually taken. Forced to 0; a non-zero value is a defect. */
  retries: number;
  projectName: string | null;
}

export interface VitestRunBlock {
  started: string;
  wallMs: number;
  command: string;
  cwd: string;
  exitCode: number | null;
  retriesConfigured: 0;
  requestedSpecs: string[];
  /** Requested files that do not exist on disk — reported, never invented. */
  missingSpecs: string[];
  /** Files that actually produced tests. */
  specsExecuted: string[];
  /**
   * Files that ran but were NOT requested. vitest treats positional args as
   * filename *filters*, not exact paths, exactly as Playwright does — so a
   * filter can over-match. Non-empty here means "only these run" was violated
   * and the run's scope is not what the runner asked for.
   */
  unexpectedFiles: string[];
  /** False when vitest emitted no parseable JSON report. */
  reporterParsed: boolean;
  /** Run-level errors: config errors, "no test files found", spawn failures. */
  errors: NormalizedError[];
  /**
   * Pre-execution guard findings (`spec-guard.ts`): provenance, packet /
   * contract hashes, open-question count, assertion lint. Any `fail` stops the
   * run before vitest starts.
   */
  guards: GuardFinding[];
  /**
   * sha256 of each executed file's content (`testFileHashes`). Coverage
   * credits a green result only to a file that still hashes the same.
   */
  fileHashes?: Record<string, string>;
  /**
   * Ways this run departed from the app's configuration on purpose — e.g. a
   * `--browser` override of the suite's `karma-browser`. Evidence produced
   * under a deviation is still evidence, but the report must say so.
   */
  deviations?: string[];
}

export interface VitestRunResults {
  tool: "ui:unit-run" | "ui:component-run";
  suite: VitestSuite;
  /**
   * The evidence class a green run earns. `executed-green` — mocks only.
   * `executed-green-live` — the run made REAL calls to the QA API (component
   * live mode, decision 64): stronger than mocked, still not `runtime-proven`
   * (no deployed app drove it), and never mixed with either (decisions 35/50).
   */
  evidence?: "executed-green" | "executed-green-live";
  version: string;
  run: VitestRunBlock;
  totals: { tests: number; passed: number; failed: number; skipped: number };
  tests: NormalizedTest[];
}

// ===========================================================================
// vitest JSON reporter shape (only the fields we consume).
// ===========================================================================

interface VitestAssertion {
  ancestorTitles?: unknown;
  fullName?: unknown;
  title?: unknown;
  status?: unknown;
  duration?: unknown;
  failureMessages?: unknown;
}

interface VitestFileResult {
  name?: unknown;
  status?: unknown;
  message?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  assertionResults?: unknown;
}

interface VitestReport {
  numTotalTests?: unknown;
  success?: unknown;
  testResults?: unknown;
}

// ===========================================================================
// Normalisation
// ===========================================================================

const ANSI = /\[[0-9;]*[A-Za-z]/g;

function clean(s: string): string {
  return s.replace(ANSI, "").trim();
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max) + `\n… [truncated ${s.length - max} chars]`;
}

/** Forward slashes, relative to the app root when it is inside it. */
function relFile(root: string, file: string): string {
  const abs = path.resolve(file);
  const r = path.resolve(root);
  const out = abs.startsWith(r) ? path.relative(r, abs) : abs;
  return out.replace(/\\/g, "/");
}

/**
 * vitest puts the whole failure — message and stack — in one string per
 * failure. Split the first stack-looking line off so the message stays
 * readable and the stack stays short, matching run.ts's NormalizedError.
 */
function splitFailure(raw: string): NormalizedError {
  const text = clean(raw);
  const lines = text.split("\n");
  const firstFrame = lines.findIndex((l) => /^\s+at\s/.test(l));
  if (firstFrame === -1)
    return { message: truncate(text, MAX_ERROR_MESSAGE), stack: null };
  const message = truncate(lines.slice(0, firstFrame).join("\n").trim(), MAX_ERROR_MESSAGE);
  const stack = truncate(
    lines.slice(firstFrame, firstFrame + MAX_STACK_HEAD_LINES).join("\n"),
    MAX_STACK_HEAD_CHARS,
  );
  return { message, stack: stack || null };
}

function statusOf(v: unknown): TestStatus {
  // vitest: passed | failed | pending | todo | skipped. Everything that did
  // not assert is `skipped` — `result: skipped` already carries "did not run"
  // (decision 35), so no new value is minted here.
  if (v === "passed") return "passed";
  if (v === "failed") return "failed";
  return "skipped";
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/**
 * Turn a vitest JSON report into the normalised shape. Pure — no filesystem,
 * no process. Exported so the tests and the triager prompt builder can use it
 * without running anything.
 */
export function normalizeVitestReport(report: unknown, root: string): NormalizedTest[] {
  const r = (report ?? {}) as VitestReport;
  const out: NormalizedTest[] = [];
  for (const rawFile of asArray(r.testResults)) {
    const f = rawFile as VitestFileResult;
    const file = relFile(root, str(f.name) ?? "");
    for (const rawTest of asArray(f.assertionResults)) {
      const a = rawTest as VitestAssertion;
      const ancestors = asArray(a.ancestorTitles).filter(
        (x): x is string => typeof x === "string",
      );
      const title =
        str(a.fullName) ?? [...ancestors, str(a.title) ?? ""].filter(Boolean).join(" > ");
      const failures = asArray(a.failureMessages).filter(
        (x): x is string => typeof x === "string",
      );
      out.push({
        file,
        title: ancestors.length ? [...ancestors, str(a.title) ?? ""].filter(Boolean).join(" > ") : title,
        status: statusOf(a.status),
        durationMs: typeof a.duration === "number" ? Math.round(a.duration) : 0,
        errors: failures.map(splitFailure),
        retries: 0,
        projectName: null,
      });
    }
  }
  return out;
}

/**
 * Suite-level failures — a file that crashed before any test could be
 * collected, so it reports a `message` and an EMPTY `assertionResults`.
 *
 * `normalizeVitestReport` walks assertions only, so this class of failure left
 * no trace in `results.json` at all. A hoisting `ReferenceError` in a mock
 * factory, a syntax error, a bad import: all of them produced zero tests, and
 * the only thing written to the file the triager reads was a guess about the
 * `include` glob. On the first real run that guess was flatly wrong — the
 * command had been given `--config` — and it pointed the reader at the config
 * instead of at line 23 of the test.
 */
export function collectionFailures(
  report: unknown,
  root: string,
): { file: string; message: string }[] {
  const r = (report ?? {}) as VitestReport;
  const out: { file: string; message: string }[] = [];
  for (const rawFile of asArray(r.testResults)) {
    const f = rawFile as VitestFileResult;
    if (asArray(f.assertionResults).length) continue; // it collected; not this case
    const message = str(f.message);
    if (!message || !message.trim()) continue;
    out.push({ file: relFile(root, str(f.name) ?? ""), message: message.trim() });
  }
  return out;
}

/**
 * Files that exist and were named, but produced no tests at all.
 *
 * This is the quietest failure vitest has, and it must never pass as a
 * clean run. Positional arguments are filters over the collected set, so
 * a file the config's `include` does not match yields an empty collection
 * — vitest exits 1, writes a valid report containing zero tests, and
 * records no error anywhere. Left unreported that reads as "0/0 passed",
 * which is indistinguishable from success and would let a staged file be
 * marked executed without ever having run.
 *
 * Pure, and exported so the classification is testable without spawning
 * vitest. Every error here is `fatal` (decision 66): a requested file that
 * collected nothing is a compile or collection failure, and the run's
 * per-test results say nothing about it.
 */
export function collectionGapErrors(opts: {
  root: string;
  /** Requested files that exist on disk, as given on `--specs`. */
  present: string[];
  /** Root-relative files that produced at least one test. */
  specsExecuted: string[];
  suiteFailures: { file: string; message: string }[];
  reporterParsed: boolean;
  /** The command line run — consulted only for whether it carried `--config`. */
  command: string;
}): NormalizedError[] {
  const { root, present, specsExecuted, suiteFailures, reporterParsed, command } = opts;
  const out: NormalizedError[] = [];
  const collectedNothing = reporterParsed
    ? present.map((s) => relFile(root, s)).filter((f) => !specsExecuted.includes(f))
    : [];
  if (!collectedNothing.length) return out;
  // The REAL cause first, when vitest recorded one. A file that crashed at
  // collection reports a suite-level `message` and no assertions; reporting
  // only the glob theory sent the last run's reader to the config instead
  // of to the failing line.
  for (const sf of suiteFailures)
    out.push({
      message: `${sf.file} failed during collection — NO tests ran: ${truncate(clean(sf.message), MAX_ERROR_MESSAGE)}`,
      stack: null,
      kind: "fatal",
    });
  const explained = new Set(suiteFailures.map((sf) => sf.file));
  const unexplained = collectedNothing.filter((f) => !explained.has(f));
  if (unexplained.length) {
    // Only now is the include-glob theory worth stating — and only when the
    // command did NOT already carry a --config, since with one present the
    // advice is not merely unhelpful but false.
    const hadConfig = command.includes("--config");
    out.push({
      message:
        `${unexplained.length} requested file(s) exist but produced NO tests: ${unexplained.join(", ")}. ` +
        `vitest positional args filter the collected set rather than adding to it, so a file the resolved config's \`include\` does not match collects nothing and still exits cleanly.` +
        (!hadConfig && /\.staged\./.test(unexplained.join(" "))
          ? ` Staged files (*.staged.{ts,tsx}) are outside the default glob by design (decision 37) — pass --config pointing at a config whose \`include\` covers the staged dir.`
          : hadConfig
            ? ` A --config was already supplied, so an include mismatch is unlikely — look for a collection-time error in the vitest output.`
            : ""),
      stack: null,
      kind: "fatal",
    });
  }
  return out;
}

export function totalsOf(tests: NormalizedTest[]): VitestRunResults["totals"] {
  return {
    tests: tests.length,
    passed: tests.filter((t) => t.status === "passed").length,
    failed: tests.filter((t) => t.status === "failed").length,
    skipped: tests.filter((t) => t.status === "skipped").length,
  };
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : fallback;
}

/** Everything after `--specs` up to the next `--flag`. */
function specList(): string[] {
  const i = process.argv.indexOf("--specs");
  if (i === -1) return [];
  const out: string[] = [];
  for (let j = i + 1; j < process.argv.length; j++) {
    if (process.argv[j].startsWith("--")) break;
    out.push(process.argv[j]);
  }
  return out;
}

/** Resolve the app's own vitest binary — never a globally installed one. */
function vitestBin(root: string): string | null {
  const ext = process.platform === "win32" ? ".cmd" : "";
  const p = path.join(root, "node_modules", ".bin", `vitest${ext}`);
  return fs.existsSync(p) ? p : null;
}

function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const suiteArg = arg("suite", "unit");
  const suite: VitestSuite = suiteArg === "component" ? "component" : "unit";
  const tool: VitestRunResults["tool"] = suite === "component" ? "ui:component-run" : "ui:unit-run";
  // Live mode is the component suite's only (decision 64): the unit suite stays mocked.
  const live = process.argv.includes("--live") && suite === "component";
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const requested = specList();

  const started = new Date().toISOString();
  const t0 = Date.now();

  /**
   * A requested path must be an existing *file*. A directory passed here would
   * be handed to vitest as a filter matching everything beneath it, which is
   * the "never a whole directory" half of this runner's contract failing
   * silently — the run would be green and its scope would not be what the
   * orchestrator asked for.
   */
  const isFile = (s: string) => {
    const p = path.resolve(root, s);
    return fs.existsSync(p) && fs.statSync(p).isFile();
  };
  const present = requested.filter(isFile);
  const directories = requested.filter(
    (s) => fs.existsSync(path.resolve(root, s)) && !isFile(s),
  );
  // Truly absent only — a directory is on disk, it is just not a spec file,
  // and it is reported under its own error rather than as "missing".
  const missingSpecs = requested.filter((s) => !fs.existsSync(path.resolve(root, s)));

  const reportFile = path.join(outDir, `${suite}-vitest-report.json`);
  fs.mkdirSync(outDir, { recursive: true });

  // Every run-level error this runner writes is `fatal` (decision 66): each one
  // means vitest never ran, never reported, or collected nothing from a named
  // file. It has no warnings the per-test results survive; deviations, where a
  // run has them, live in `run.deviations`, not here.
  const runErrors: NormalizedError[] = [];
  let exitCode: number | null = null;
  let reporterParsed = false;
  let tests: NormalizedTest[] = [];
  let suiteFailures: { file: string; message: string }[] = [];
  let command = "";
  let guards: GuardFinding[] = [];

  try {
    if (!requested.length) {
      runErrors.push({
        message:
          "No --specs given. This runner never collects a directory: the orchestrator names the files, so a run's scope is always exactly what was asked for.",
        stack: null,
        kind: "fatal",
      });
      return 2;
    }
    if (directories.length) {
      runErrors.push({
        message:
          `--specs must name files, not directories: ${directories.join(", ")}. ` +
          `vitest would take a directory as a filter matching everything beneath it, so the run would be green with a scope nobody asked for.`,
        stack: null,
        kind: "fatal",
      });
      return 2;
    }
    if (!present.length) {
      runErrors.push({
        message: `None of the ${requested.length} requested file(s) exist under ${root}. Requested: ${requested.join(", ")}`,
        stack: null,
        kind: "fatal",
      });
      return 2;
    }

    // Pre-execution guard (S3/S4/S5). Runs before the engine so a stale or
    // unfalsifiable file never produces a green result to be mistaken for
    // evidence. `--qa-out` names the directory holding ui-graph.json and qa/.
    const guard = runPreExecGuards({
      root,
      suite,
      files: present,
      qaOut: arg("qa-out", "ui-graph-out")!,
    });
    guards = guard.findings;
    if (!guard.ok) {
      for (const g of guard.findings.filter((x) => x.severity === "fail"))
        runErrors.push({ message: formatFinding(g), stack: null, kind: "fatal" });
      return 2;
    }

    const bin = vitestBin(root);
    if (!bin) {
      runErrors.push({
        message: `No vitest binary at ${path.join(root, "node_modules/.bin")}. The suite runs on the app's own vitest (decision 36 — QALC reuses the app's config), so install it there rather than pointing at another app's.`,
        stack: null,
        kind: "fatal",
      });
      return 2;
    }

    // `--retry=0` on the command line, overriding the app config (§5.3).
    //
    // `--config` matters more than it looks. vitest positional arguments are
    // *filters over the collected set*, not paths: a file the resolved
    // config's `include` does not match cannot be run by naming it, and
    // vitest 3.2.4 has no `--include` flag to widen it from the command line.
    // Staged files (`*.staged.tsx`, decision 37) are deliberately outside the
    // default glob, so running them needs a config whose `include` covers the
    // staged dir. The orchestrator passes it; this runner never invents one.
    const configFile = arg("config", null);
    const args = [
      "run",
      ...present.map((s) => s.replace(/\\/g, "/")),
      ...(configFile ? ["--config", configFile] : []),
      "--retry=0",
      "--reporter=json",
      `--outputFile=${reportFile}`,
    ];
    command = `${path.basename(bin)} ${args.join(" ")}`;

    // Component LIVE mode (decision 64): the staged tests call the real QA API.
    // The runner exports where it is; the token stays in the environment the
    // human set (its NAME is `api-token-env`), and is never written anywhere.
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (live) {
      const api = arg("api-base-url", process.env.QALC_API_BASE_URL ?? null);
      if (!api) {
        runErrors.push({
          message: "--live needs the QA API target: pass --api-base-url (preflight's `api-target`) or set QALC_API_BASE_URL.",
          stack: null,
          kind: "fatal",
        });
        return 2;
      }
      env.QALC_LIVE = "1";
      env.QALC_API_BASE_URL = api;
    }
    env.QALC_CONTRACTS_DIR ??= path.resolve(root, arg("qa-out", "ui-graph-out")!, "qa", "api-contracts");
    const proc = spawnSync(bin, args, {
      cwd: root,
      encoding: "utf8",
      shell: process.platform === "win32",
      maxBuffer: 64 * 1024 * 1024,
      env,
    });
    exitCode = proc.status;

    if (proc.error)
      runErrors.push({ message: `vitest failed to spawn: ${proc.error.message}`, stack: null, kind: "fatal" });


    if (fs.existsSync(reportFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(reportFile, "utf8"));
        tests = normalizeVitestReport(parsed, root);
        suiteFailures = collectionFailures(parsed, root);
        reporterParsed = true;
      } catch (e) {
        runErrors.push({
          message: `vitest wrote ${path.basename(reportFile)} but it did not parse: ${(e as Error).message}`,
          stack: null,
          kind: "fatal",
        });
      }
    } else {
      const tail = clean(`${proc.stdout ?? ""}\n${proc.stderr ?? ""}`).split("\n").slice(-20).join("\n");
      runErrors.push({
        message: truncate(
          `vitest emitted no JSON report. Exit ${exitCode}. Output tail:\n${tail}`,
          MAX_ERROR_MESSAGE,
        ),
        stack: null,
        kind: "fatal",
      });
    }
    return exitCode ?? 1;
  } finally {
    const specsExecuted = [...new Set(tests.map((t) => t.file))];
    const requestedNorm = new Set(present.map((s) => relFile(root, s)));
    const unexpectedFiles = specsExecuted.filter((f) => !requestedNorm.has(f));

    runErrors.push(
      ...collectionGapErrors({ root, present, specsExecuted, suiteFailures, reporterParsed, command }),
    );

    const results: VitestRunResults = {
      tool,
      suite,
      evidence: live ? "executed-green-live" : "executed-green",
      version: VERSION,
      run: {
        started,
        wallMs: Date.now() - t0,
        command,
        cwd: root,
        exitCode,
        retriesConfigured: 0,
        requestedSpecs: requested,
        missingSpecs,
        specsExecuted,
        unexpectedFiles,
        reporterParsed,
        errors: runErrors,
        guards,
        fileHashes: testFileHashes(root, specsExecuted),
      },
      totals: totalsOf(tests),
      tests,
    };

    const outFile = path.join(outDir, "results.json");
    fs.writeFileSync(outFile, JSON.stringify(results, null, 2), "utf8");

    const t = results.totals;
    console.log(
      `[${tool}] ${t.passed}/${t.tests} passed · ${t.failed} failed · ${t.skipped} skipped · ${results.run.wallMs}ms`,
    );
    if (missingSpecs.length)
      console.log(`[${tool}] MISSING (not on disk): ${missingSpecs.join(", ")}`);
    if (unexpectedFiles.length)
      console.log(
        `[${tool}] UNEXPECTED (ran but not requested — scope violated): ${unexpectedFiles.join(", ")}`,
      );
    for (const g of guards.filter((x) => x.severity === "warn")) console.log(`[${tool}] ${formatFinding(g)}`);
    for (const e of runErrors) console.log(`[${tool}] error: ${e.message.split("\n")[0]}`);
    console.log(`[${tool}] wrote ${path.relative(root, outFile).replace(/\\/g, "/")}`);
  }
}

// Only run when invoked directly — importing this module has no side effects.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
