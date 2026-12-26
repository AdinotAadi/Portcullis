/**
 * QALC spec runner — `ui:run`.
 *
 * Executes an EXPLICIT list of spec files under Playwright with tracing on,
 * and normalises the result into a stable `results.json` the triager and
 * coverage-diff read. It is the pipeline's only execution surface, so its
 * contract is narrow on purpose:
 *
 *   - only the spec files named on `--specs` run — never a whole directory;
 *   - `UI_TRACE=1` always (gate-policy §1 `runner.trace: on`): runtime proof
 *     is the entire point of the stage;
 *   - `retries = 0` is forced on the command line (gate-policy §5.3 — a
 *     retried pass is never recorded as runtime proof, and flakes belong in
 *     triage, not in a re-run);
 *   - spec files are never written, moved or rewritten;
 *   - `results.json` is written even when Playwright crashes, is absent, or
 *     produces no report at all (try/finally) — a run that leaves no evidence
 *     is indistinguishable from a run that never happened.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { normalizeReport, mergeTraces, type RunResults } from "./run.js";
 *
 * CLI use:
 *
 *   npx tsx run.ts --root <app-root> --specs a.spec.ts b.spec.ts --out <dir>
 *
 * Exit code mirrors Playwright's.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { formatFinding, runPreExecGuards, type GuardFinding } from "./spec-guard.js";

const VERSION = "0.1";
/** gate-policy §1 `runner.quarantine-tag`. */
export const QUARANTINE_TAG = "@qalc-quarantine";
const MAX_ERROR_MESSAGE = 2000;
const MAX_STACK_HEAD_LINES = 6;
const MAX_STACK_HEAD_CHARS = 1000;
const MAX_STDOUT_BYTES = 128 * 1024 * 1024;

// ===========================================================================
// Normalised output types — the shape downstream stages depend on.
// ===========================================================================

export type TestStatus = "passed" | "failed" | "skipped";

export interface NormalizedError {
  /** Playwright's message, ANSI-stripped, truncated to 2000 chars. */
  message: string;
  /** First few stack frames only — enough to locate, not to bury. */
  stack: string | null;
  /**
   * Set on every `run.errors[]` entry; per-test errors leave it unset
   * (decision 66, Prep). `fatal` — the run cannot be judged test by test (no
   * report, nothing collected, a missing spec, a spawn/config/compile failure).
   * `non-fatal` — a note the per-test results survive. Optional because it is
   * additive: results written before it carry none, and `fatalRunErrors`
   * (vitest-run.ts) reads that absence as fatal.
   */
  kind?: "fatal" | "non-fatal";
}

export interface NormalizedTest {
  /** Spec file, root-relative, forward slashes. */
  file: string;
  /** Full title path, " > "-joined — matches the trace fixture's `test` field. */
  title: string;
  status: TestStatus;
  durationMs: number;
  errors: NormalizedError[];
  /** Retries actually taken. Enforced to 0; a non-zero value is a defect. */
  retries: number;
  projectName: string | null;
  /** Playwright tags (`@smoke`, `@qalc-quarantine`) — spec-level and test-level. */
  tags: string[];
  /**
   * Test annotations, e.g. `{type: "qalc-api", description: "<apiId>|<status>|schema-ok"}`
   * pushed by the `expectApi` support helper. coverage-diff reads these.
   */
  annotations: { type: string; description: string | null }[];
  /**
   * Tagged `@qalc-quarantine` (gate-policy §1). Reported separately and NEVER
   * credited as proof, whatever its status (G40b).
   */
  quarantined: boolean;
}

export interface RunBlock {
  started: string;
  wallMs: number;
  workers: number | null;
  playwrightVersion: string | null;
  command: string;
  cwd: string;
  exitCode: number | null;
  retriesConfigured: 0;
  requestedSpecs: string[];
  /** Requested specs that do not exist on disk — reported, never invented. */
  missingSpecs: string[];
  /** Spec files that actually produced tests. */
  specsExecuted: string[];
  /**
   * Files that ran but were NOT requested. Playwright treats positional args
   * as substring/regex filters over the collected set, not as exact paths, so
   * a filter can over-match. Non-empty here means "only these run" was
   * violated and the run's scope is not what the runner asked for.
   */
  unexpectedFiles: string[];
  /** False when Playwright emitted no parseable JSON report. */
  reporterParsed: boolean;
  /** Run-level errors: config errors, "no tests found", spawn failures. */
  errors: NormalizedError[];
  /** Pre-execution guard findings (`spec-guard.ts`). Any `fail` stops the run before Playwright starts. */
  guards: GuardFinding[];
}

export interface TraceBlock {
  dir: string;
  files: number;
  rows: number;
  tests: number;
  /** Shard directories whose rows were merged into `dir`. */
  mergedFrom: string[];
  filesMerged: number;
  rowsMerged: number;
  /** Rows dropped as exact duplicates of rows already in the canonical dir. */
  rowsDeduped: number;
  /**
   * Executed (non-skipped) tests of THIS run that wrote no trace row (G40a).
   * The run-level zero-trace error catches a whole run with no evidence; this
   * catches the one spec among many that imported `test` from the wrong place.
   * Such a test proves nothing about coverage, pass or fail.
   */
  untracedTests: string[];
}

export interface RunResults {
  tool: "ui:run";
  version: string;
  run: RunBlock;
  totals: { tests: number; passed: number; failed: number; skipped: number };
  tests: NormalizedTest[];
  traces: TraceBlock;
}

// ===========================================================================
// Playwright JSON reporter shape (only the fields we consume).
// ===========================================================================

interface PwLocation {
  file?: string;
  line?: number;
  column?: number;
}
interface PwError {
  message?: string;
  stack?: string;
  value?: string;
  location?: PwLocation;
}
interface PwResult {
  status?: string;
  duration?: number;
  retry?: number;
  error?: PwError;
  errors?: PwError[];
  workerIndex?: number;
}
interface PwTest {
  status?: string;
  projectName?: string;
  results?: PwResult[];
  annotations?: { type?: string; description?: string }[];
}
interface PwSpec {
  title?: string;
  file?: string;
  ok?: boolean;
  tags?: string[];
  tests?: PwTest[];
}
interface PwSuite {
  title?: string;
  file?: string;
  specs?: PwSpec[];
  suites?: PwSuite[];
}
interface PwReport {
  config?: {
    workers?: number;
    version?: string;
    rootDir?: string;
    metadata?: { actualWorkers?: number };
  };
  suites?: PwSuite[];
  errors?: PwError[];
  stats?: { startTime?: string; duration?: number };
}

// ===========================================================================
// Helpers.
// ===========================================================================

/**
 * Playwright colourises error text; raw ANSI in results.json helps nobody.
 * ESC is written as \u001B rather than as a literal control byte, so the
 * source survives any editor, linter or encoding round-trip intact.
 */
const ANSI = /\u001B\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Root-relative, forward-slashed — the canonical file identity everywhere. */
function relPosix(root: string, file: string): string {
  const abs = path.isAbsolute(file) ? file : path.resolve(root, file);
  const rel = path.relative(root, abs);
  return toPosix(rel.startsWith("..") ? abs : rel);
}

export function normalizeError(err: PwError): NormalizedError {
  const raw = stripAnsi(err.message ?? err.value ?? "").trim();
  const stackRaw = stripAnsi(err.stack ?? "").trim();
  let stack: string | null = null;
  if (stackRaw) {
    // "Stack head": the first frames, which name the failing line. The tail is
    // Playwright internals and never explains a product bug.
    const lines = stackRaw.split(/\r?\n/).filter((l) => /^\s*at\s/.test(l));
    const head = (lines.length ? lines : stackRaw.split(/\r?\n/))
      .slice(0, MAX_STACK_HEAD_LINES)
      .join("\n");
    stack = head.slice(0, MAX_STACK_HEAD_CHARS) || null;
  }
  const loc = err.location?.file
    ? ` (${toPosix(err.location.file)}:${err.location.line ?? 0})`
    : "";
  return {
    message: `${raw}${loc}`.slice(0, MAX_ERROR_MESSAGE),
    stack,
  };
}

/**
 * A top-level error from Playwright's report (`report.errors[]`), as a
 * run-level error. Always `fatal` (decision 66): Playwright puts config
 * errors, "No tests found" and spec files that fail to compile or import
 * there — failures from before or outside any test, which no per-test result
 * accounts for. `normalizeError` itself stays kind-free, because it also
 * builds per-test errors.
 */
export function reportRunError(err: PwError): NormalizedError {
  return { ...normalizeError(err), kind: "fatal" };
}

/** Playwright result statuses collapse to the three the pipeline records. */
function mapStatus(resultStatus: string | undefined, testStatus: string | undefined): TestStatus {
  const s = resultStatus ?? testStatus ?? "";
  if (s === "passed" || s === "expected") return "passed";
  if (s === "skipped") return "skipped";
  // failed | timedOut | interrupted | unexpected | flaky → failed.
  return "failed";
}

/**
 * Pull a JSON object out of reporter stdout. Playwright normally prints only
 * the report, but a warning line ahead of it must not lose the whole run.
 */
export function extractJson(stdout: string): PwReport | null {
  const text = stdout.trim();
  if (!text) return null;
  try {
    return JSON.parse(text) as PwReport;
  } catch {
    /* fall through to a brace scan */
  }
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1)) as PwReport;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ===========================================================================
// Report normalisation.
// ===========================================================================

export function normalizeReport(report: PwReport, root: string): NormalizedTest[] {
  const out: NormalizedTest[] = [];

  const walk = (suite: PwSuite, titles: string[], file: string | null): void => {
    const here = suite.title ? [...titles, suite.title] : titles;
    const suiteFile = suite.file ?? file;

    for (const spec of suite.specs ?? []) {
      const specFile = spec.file ?? suiteFile;
      // Playwright repeats the file name as the outermost suite title; the
      // trace fixture's `test` field is titlePath.join(" > "), which includes
      // it. Keeping the same shape lets the triager join traces to tests.
      const titlePath = [...here, spec.title ?? ""].filter((t) => t.length > 0);
      // Tags: Playwright reports them on the spec (`{ tag }` details and
      // `@word` in the title both land here); a title-embedded tag is read
      // too, for reporters that do not populate `tags`.
      const tags = [
        ...new Set([...(spec.tags ?? []), ...((spec.title ?? "").match(/@[\w-]+/g) ?? [])]),
      ].sort();
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        const annotations = (test.annotations ?? [])
          .filter((a) => typeof a.type === "string")
          .map((a) => ({ type: a.type as string, description: a.description ?? null }));
        const last = results.length ? results[results.length - 1] : undefined;
        const errors: NormalizedError[] = [];
        const seen = new Set<string>();
        for (const r of results) {
          // Playwright reports the SAME failure twice: once in `result.error`
          // and again as `result.errors[0]`, differing only in where the code
          // frame is glued on. Taking `errors[]` when present (and `error`
          // only as its fallback) keeps one entry per real failure instead of
          // handing the triager a doubled evidence list.
          const source = r.errors?.length ? r.errors : r.error ? [r.error] : [];
          for (const e of source) {
            const n = normalizeError(e);
            if (!n.message && !n.stack) continue;
            // Identity is the first line — the assertion summary. The frames
            // below it vary per attempt and would defeat the dedupe.
            const k = (n.message.split("\n")[0] ?? "").trim();
            if (seen.has(k)) continue;
            seen.add(k);
            errors.push(n);
          }
        }
        out.push({
          file: specFile ? relPosix(root, specFile) : "(unknown)",
          title: titlePath.join(" > "),
          status: mapStatus(last?.status, test.status),
          durationMs: results.reduce((sum, r) => sum + (r.duration ?? 0), 0),
          errors,
          retries: Math.max(0, results.length - 1),
          // Playwright emits "" when the config declares no projects; an
          // empty string reads as a real project name downstream, so null it.
          projectName: test.projectName ? test.projectName : null,
          tags,
          annotations,
          quarantined: tags.includes(QUARANTINE_TAG),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, here, suiteFile);
  };

  for (const suite of report.suites ?? []) walk(suite, [], suite.file ?? null);
  return out;
}

// ===========================================================================
// Trace collection (R9).
//
// The hardened fixture writes one JSONL per test into `UI_TRACE_DIR ?? ui-trace`
// (cwd-relative). Sharded or differently-configured runs fragment that across
// directories, and coverage.ts only reads ONE. So after the run we fold every
// shard directory into the canonical one.
//
// Merge is additive and non-destructive: pre-existing canonical files are
// never rewritten or deleted, incoming files never overwrite (numeric suffix,
// same convention as the fixture), and rows already present verbatim in the
// canonical directory are dropped. Identity is the FULL row — the whole
// normalised JSON line — so nothing is collapsed on a partial key.
// ===========================================================================

function jsonlFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".jsonl"))
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/** Stable identity for a trace row: key-sorted JSON of the parsed object. */
/**
 * Did this executed spec correspond to one we asked for?
 *
 * Not set membership, which is what this was and why it failed. `--specs`
 * names files relative to the app ROOT (`e2e/qalc/login.spec.ts`), and
 * Playwright reports `t.file` relative to its `testDir` (`login.spec.ts`).
 * The two never matched once a config set `testDir` -- and QALC's own config
 * does, so the scope guard fired on every correctly-scoped Angular run:
 *
 *   specs requested : 1
 *   specs executed  : 1  UNEXPECTED: websm.login.spec.ts
 *
 * A guard that cries wolf on every run is a guard nobody reads, which is
 * exactly when it is needed (N40: Karma ran every staged file while the run
 * reported on two).
 *
 * So: match on a path-SEGMENT-boundary suffix, in either direction, because
 * the two strings name one file from two roots. `login.spec.ts` matches
 * `e2e/qalc/login.spec.ts`; `other-login.spec.ts` does not, because the
 * boundary check refuses a match that starts mid-segment. That distinction is
 * the whole reason this is not a `.endsWith()`.
 */
export function isRequested(executedFile: string, requested: readonly string[]): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const e = norm(executedFile);
  return requested.some((r) => {
    const q = norm(r);
    if (e === q) return true;
    const [long, short] = e.length >= q.length ? [e, q] : [q, e];
    return long.endsWith(`/${short}`);
  });
}
function rowIdentity(line: string): string | null {
  const t = line.trim();
  if (!t) return null;
  try {
    const obj: unknown = JSON.parse(t);
    if (typeof obj !== "object" || obj === null) return t;
    const rec = obj as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    return JSON.stringify(keys.map((k) => [k, rec[k]]));
  } catch {
    // An unparseable line is still evidence; identify it by its exact text.
    return t;
  }
}

/** Candidate shard directories that must be folded into `canonical`. */
export function shardDirs(root: string, canonical: string, inboundTraceDir?: string): string[] {
  const found = new Set<string>();
  const add = (d: string): void => {
    const abs = path.resolve(d);
    if (abs === canonical) return;
    try {
      if (fs.statSync(abs).isDirectory() && jsonlFiles(abs).length) found.add(abs);
    } catch {
      /* not a directory — not a shard */
    }
  };
  if (inboundTraceDir) add(path.resolve(root, inboundTraceDir));
  // Siblings: ui-trace-1, ui-trace-shard2, …
  const parent = path.dirname(canonical);
  const stem = path.basename(canonical);
  try {
    for (const e of fs.readdirSync(parent, { withFileTypes: true }))
      if (e.isDirectory() && e.name !== stem && e.name.startsWith(`${stem}-`))
        add(path.join(parent, e.name));
  } catch {
    /* no parent to scan */
  }
  // Children: ui-trace/shard-1/…
  try {
    for (const e of fs.readdirSync(canonical, { withFileTypes: true }))
      if (e.isDirectory()) add(path.join(canonical, e.name));
  } catch {
    /* canonical may not exist yet */
  }
  return [...found].sort();
}

/**
 * Executed tests with no row in any of `freshFiles` (the trace files this run
 * wrote). Skipped tests are excluded — they never ran, so no trace is owed.
 */
export function untracedTests(tests: readonly NormalizedTest[], freshFiles: readonly string[]): string[] {
  const traced = new Set<string>();
  for (const f of freshFiles) {
    let text = "";
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const t = (JSON.parse(line) as Record<string, unknown>)["test"];
        if (typeof t === "string") traced.add(t);
      } catch {
        /* an unparseable row names no test */
      }
    }
  }
  return tests.filter((t) => t.status !== "skipped" && !traced.has(t.title)).map((t) => t.title);
}

/** `overflow` rows the recorder appends when its buffer cap dropped rows (G39). */
export function overflowRows(files: readonly string[]): { url: string; dropped: number }[] {
  const out: { url: string; dropped: number }[] = [];
  for (const f of files) {
    let text = "";
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('"overflow"')) continue;
      try {
        const r = JSON.parse(line) as { kind?: string; url?: string; dropped?: number };
        if (r.kind === "overflow") out.push({ url: r.url ?? "?", dropped: r.dropped ?? 0 });
      } catch {
        /* not a row */
      }
    }
  }
  return out;
}

export function mergeTraces(root: string, canonical: string, inboundTraceDir?: string): TraceBlock {
  const seen = new Set<string>();
  let rows = 0;
  const tests = new Set<string>();

  const indexFile = (file: string): string[] => {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      return [];
    }
    return text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  };

  const countRow = (line: string): void => {
    rows++;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj["test"] === "string") tests.add(obj["test"]);
    } catch {
      /* unparseable rows still count as rows, just not as tests */
    }
  };

  // 1. Index what the canonical directory already holds.
  for (const file of jsonlFiles(canonical))
    for (const line of indexFile(file)) {
      const id = rowIdentity(line);
      if (id) seen.add(id);
      countRow(line);
    }

  // 2. Fold in every shard.
  const sources = shardDirs(root, canonical, inboundTraceDir);
  let filesMerged = 0;
  let rowsMerged = 0;
  let rowsDeduped = 0;
  const mergedFrom: string[] = [];

  for (const dir of sources) {
    let usedDir = false;
    for (const file of jsonlFiles(dir)) {
      const keep: string[] = [];
      for (const line of indexFile(file)) {
        const id = rowIdentity(line);
        if (id && seen.has(id)) {
          rowsDeduped++;
          continue;
        }
        if (id) seen.add(id);
        keep.push(line);
      }
      if (!keep.length) continue;
      fs.mkdirSync(canonical, { recursive: true });
      const stem = path.basename(file, ".jsonl");
      let target = path.join(canonical, `${stem}.jsonl`);
      for (let n = 2; fs.existsSync(target); n++)
        target = path.join(canonical, `${stem}-${n}.jsonl`);
      fs.writeFileSync(target, `${keep.join("\n")}\n`, "utf8");
      filesMerged++;
      rowsMerged += keep.length;
      usedDir = true;
      for (const line of keep) countRow(line);
    }
    if (usedDir) mergedFrom.push(toPosix(dir));
  }

  return {
    dir: toPosix(canonical),
    files: jsonlFiles(canonical).length,
    rows,
    tests: tests.size,
    mergedFrom,
    filesMerged,
    rowsMerged,
    rowsDeduped,
    untracedTests: [],
  };
}

// ===========================================================================
// The run.
// ===========================================================================

/**
 * How to launch Playwright.
 *
 * Windows detail that is not optional: since the CVE-2024-27980 fix (Node
 * >=18.20 / 20.12 / 22) `spawnSync` REFUSES to run a `.cmd` or `.bat` without
 * `shell: true`, and `npx` on Windows is `npx.cmd`. Spawning it shell-less
 * fails with EINVAL — Playwright never starts, and the run silently reports
 * zero tests. So the app's own CLI entry point is invoked directly with the
 * current Node binary: no shell, no PATH lookup, no quoting, and provably the
 * Playwright version the app has installed.
 */
export interface Launcher {
  cmd: string;
  args: string[];
  /** Human-readable form recorded in results.json. */
  label: string;
  shell: boolean;
}

export function playwrightLauncher(root: string, pwArgs: string[]): Launcher {
  for (const rel of [
    ["node_modules", "@playwright", "test", "cli.js"],
    ["node_modules", "playwright", "cli.js"],
  ]) {
    const cli = path.join(root, ...rel);
    if (fs.existsSync(cli))
      return {
        cmd: process.execPath,
        args: [cli, ...pwArgs],
        label: `node ${toPosix(path.relative(root, cli))} ${pwArgs.join(" ")}`,
        shell: false,
      };
  }
  // No local install: fall back to npx, with the shell Windows requires.
  const win = process.platform === "win32";
  return {
    cmd: win ? "npx.cmd" : "npx",
    args: ["playwright", ...pwArgs],
    label: `npx playwright ${pwArgs.join(" ")}`,
    shell: win,
  };
}

export interface RunOptions {
  root: string;
  specs: string[];
  out: string;
  /** Playwright config path, passed straight through when given. */
  config?: string | null;
  /** The verified QA target: injected as E2E_BASE_URL/PW_BASE_URL for the run. */
  baseUrl?: string | null;
  workers?: number | null;
  traceDir?: string | null;
  /** Extra args appended verbatim after the enforced ones. */
  passthrough?: string[];
  /** Directory holding ui-graph.json and qa/ — for the pre-execution guard. Default `<root>/ui-graph-out`. */
  qaOut?: string | null;
  /**
   * The verified QA API target (preflight's `api-target`). Injected as
   * QALC_API_BASE_URL for `expectApi` read-backs and the cleanup fixture.
   */
  apiBaseUrl?: string | null;
}

export function executeRun(options: RunOptions): { results: RunResults; exitCode: number } {
  const root = path.resolve(options.root);
  const outDir = path.resolve(options.out);
  const started = new Date();
  const startedMs = Date.now();

  fs.mkdirSync(outDir, { recursive: true });

  const requestedSpecs = options.specs.map((s) => relPosix(root, s));
  const missingSpecs = options.specs
    .filter((s) => !fs.existsSync(path.isAbsolute(s) ? s : path.resolve(root, s)))
    .map((s) => relPosix(root, s));

  // Canonical trace dir. The fixture resolves UI_TRACE_DIR against cwd, so an
  // absolute value keeps every worker, project and shard writing to one place.
  const canonicalTraceDir = path.resolve(root, options.traceDir ?? "ui-trace");
  const inboundTraceDir = process.env["UI_TRACE_DIR"];

  // Positional args are FILTERS, not paths — forward slashes only, because a
  // Windows backslash is a regex escape and would silently match nothing.
  const pwArgs = ["test", ...requestedSpecs, "--reporter=json", "--retries=0"];
  if (options.config) pwArgs.push(`--config=${options.config}`);
  if (options.workers && options.workers > 0) pwArgs.push(`--workers=${options.workers}`);
  if (options.passthrough?.length) pwArgs.push(...options.passthrough);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UI_TRACE: "1", // gate-policy §1 runner.trace: on — never optional here
    UI_TRACE_DIR: canonicalTraceDir,
  };
  // The tests run against exactly the URL the caller resolved (preflight's
  // probed target, or the dev's explicit choice) — never a config file's
  // hardcoded fallback drifting from what was verified reachable.
  if (options.baseUrl) {
    env["E2E_BASE_URL"] = options.baseUrl;
    env["PW_BASE_URL"] = options.baseUrl;
  }
  if (options.apiBaseUrl) env["QALC_API_BASE_URL"] = options.apiBaseUrl;
  // `uid()` (support/unique.ts) stamps created data with the run, so
  // `ui:sweep` can tell this run's leftovers from another's.
  env["QALC_RUN_ID"] ??= path.basename(outDir).replace(/[^A-Za-z0-9-]/g, "").slice(0, 24) || started.toISOString().slice(0, 13);
  env["QALC_CONTRACTS_DIR"] ??= path.resolve(root, options.qaOut ?? "ui-graph-out", "qa", "api-contracts");

  const launcher = playwrightLauncher(root, pwArgs);
  const command = launcher.label;
  // Every run-level error below carries a `kind` (decision 66). Everything that
  // stops Playwright, starves it of a report or of a spec is `fatal`; only the
  // trace-evidence notes further down are `non-fatal`.
  const runErrors: NormalizedError[] = [];
  if (missingSpecs.length)
    runErrors.push({
      message: `spec file(s) not found on disk: ${missingSpecs.join(", ")}`,
      stack: null,
      kind: "fatal",
    });

  // Pre-execution guard (S3/S4/G40a): provenance, packet/contract hashes,
  // open-question count, assertion lint, and the trace-fixture import. A
  // failing guard means Playwright never starts — there is nothing a run of
  // a stale or unfalsifiable spec could prove.
  const guard = runPreExecGuards({
    root,
    suite: "automation",
    files: requestedSpecs.filter((s) => !missingSpecs.includes(s)),
    qaOut: options.qaOut ?? "ui-graph-out",
  });
  if (!guard.ok) {
    for (const g of guard.findings.filter((x) => x.severity === "fail"))
      runErrors.push({ message: formatFinding(g), stack: null, kind: "fatal" });
    return {
      results: {
        tool: "ui:run",
        version: VERSION,
        run: {
          started: started.toISOString(),
          wallMs: Date.now() - startedMs,
          workers: options.workers ?? null,
          playwrightVersion: null,
          command: `(not run — pre-execution guard failed) ${command}`,
          cwd: root,
          exitCode: null,
          retriesConfigured: 0,
          requestedSpecs,
          missingSpecs,
          specsExecuted: [],
          unexpectedFiles: [],
          reporterParsed: false,
          errors: runErrors,
          guards: guard.findings,
        },
        totals: { tests: 0, passed: 0, failed: 0, skipped: 0 },
        tests: [],
        traces: {
          dir: toPosix(canonicalTraceDir),
          files: jsonlFiles(canonicalTraceDir).length,
          rows: 0,
          tests: 0,
          mergedFrom: [],
          filesMerged: 0,
          rowsMerged: 0,
          rowsDeduped: 0,
          untracedTests: [],
        },
      },
      exitCode: 2,
    };
  }

  // Trace files present before the run. The canonical dir accumulates across
  // runs (merge is non-destructive), so "which tests of THIS run traced" is
  // answered from the files this run added, never from the whole directory.
  const traceFilesBefore = new Set(jsonlFiles(canonicalTraceDir));

  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;

  try {
    const proc = spawnSync(launcher.cmd, launcher.args, {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: MAX_STDOUT_BYTES,
      shell: launcher.shell,
    });
    stdout = proc.stdout ?? "";
    stderr = proc.stderr ?? "";
    exitCode = proc.status;
    if (proc.error)
      runErrors.push({
        message: `playwright could not be started: ${proc.error.message}`,
        stack: null,
        kind: "fatal",
      });
    if (proc.signal)
      runErrors.push({ message: `playwright terminated by signal ${proc.signal}`, stack: null, kind: "fatal" });
  } catch (err) {
    runErrors.push({ message: `spawn failed: ${(err as Error).message}`, stack: null, kind: "fatal" });
  }

  // Raw reporter output is kept verbatim next to the normalised form, so a
  // normalisation bug can never destroy the only copy of the evidence.
  try {
    fs.writeFileSync(path.join(outDir, "playwright-raw.json"), stdout, "utf8");
    if (stderr.trim()) fs.writeFileSync(path.join(outDir, "playwright-stderr.txt"), stderr, "utf8");
  } catch {
    /* evidence-of-evidence is best-effort; results.json is the contract */
  }

  const report = extractJson(stdout);
  const tests = report ? normalizeReport(report, root) : [];
  for (const e of report?.errors ?? []) runErrors.push(reportRunError(e));
  if (!report) {
    const tail = stripAnsi(`${stdout}\n${stderr}`)
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .slice(-12)
      .join("\n");
    runErrors.push({
      message: `playwright produced no parseable JSON report${tail ? `; output tail:\n${tail}` : ""}`.slice(
        0,
        MAX_ERROR_MESSAGE,
      ),
      stack: null,
      kind: "fatal",
    });
  }

  const executed = [...new Set(tests.map((t) => t.file))].sort();
  const unexpectedFiles = executed.filter((f) => !isRequested(f, requestedSpecs));

  const traces = mergeTraces(root, canonicalTraceDir, inboundTraceDir);
  traces.untracedTests = untracedTests(tests, jsonlFiles(canonicalTraceDir).filter((f) => !traceFilesBefore.has(f)));

  // A run that executed tests and recorded ZERO trace rows has produced no
  // runtime evidence at all.
  //
  // That is not a smaller success. `ui:coverage-diff` credits
  // `runtime-proven` from these rows and nothing else, so a green run with no
  // traces moves coverage by zero and looks, from every artefact downstream,
  // exactly like a run that proved nothing — which is what it is. The usual
  // cause is a spec importing `test` from `@playwright/test` instead of from
  // the trace fixture, which no compiler or linter objects to.
  //
  // This is N35's shape in the automation lane: a zero that reads as success.
  // Stated as a run-level error so it reaches results.json, the report, and
  // anyone reading a run they did not watch.
  //
  // `non-fatal` (decision 66), as are the two trace notes after it. They say
  // the COVERAGE evidence is missing or short, not that the tests' outcomes
  // are: pass/fail still come from Playwright's own parsed report, so each
  // failure can be judged on its own. Coverage stays fail-closed regardless —
  // `ui:coverage-diff` credits nothing a trace row does not show.
  const tracingOff = (process.env["UI_TRACE"] ?? "").trim() === "0";
  if (!tracingOff && tests.length > 0 && traces.rows === 0)
    runErrors.push({
      message:
        `${tests.length} test(s) executed and recorded ZERO trace rows, so this run proved nothing ` +
        `about coverage: \`ui:coverage-diff\` credits \`runtime-proven\` from trace rows alone. ` +
        `The usual cause is a spec importing \`test\` from \`@playwright/test\` rather than from the ` +
        `QALC trace fixture — nothing in the toolchain objects to that, and the run stays green. ` +
        `Check the spec's import, that the fixture resolves, and that UI_TRACE is not 0.`,
      stack: null,
      kind: "non-fatal",
    });

  // Per-test version of the check above (G40a): some tests traced, these did
  // not. One wrongly-imported spec among twenty passes unnoticed by the
  // run-level check; it must not pass unnoticed here.
  if (!tracingOff && traces.rows > 0 && traces.untracedTests.length)
    runErrors.push({
      message:
        `${traces.untracedTests.length} executed test(s) wrote NO trace rows and prove nothing about coverage: ` +
        `${traces.untracedTests.slice(0, 10).join("; ")}${traces.untracedTests.length > 10 ? "; …" : ""}. ` +
        `Check each spec imports \`test\` from the QALC trace fixture.`,
      stack: null,
      kind: "non-fatal",
    });

  // G39 — the recorder's buffer is capped; when a page exceeded it, the dump
  // carries an `overflow` row. Coverage from that page is an undercount.
  const overflow = overflowRows(jsonlFiles(canonicalTraceDir).filter((f) => !traceFilesBefore.has(f)));
  if (overflow.length)
    runErrors.push({
      message:
        `${overflow.length} page(s) exceeded the trace recorder's buffer, dropping ${overflow.reduce((n, o) => n + o.dropped, 0)} row(s) ` +
        `(${overflow.slice(0, 3).map((o) => o.url).join(", ")}${overflow.length > 3 ? ", …" : ""}). Coverage from those pages is an UNDERCOUNT.`,
      stack: null,
      kind: "non-fatal",
    });

  const quarantined = tests.filter((t) => t.quarantined);
  if (quarantined.length)
    console.log(
      `[ui:run] ${quarantined.length} quarantined test(s) ran (${QUARANTINE_TAG}) — reported, never credited as proof.`,
    );

  const results: RunResults = {
    tool: "ui:run",
    version: VERSION,
    run: {
      started: started.toISOString(),
      wallMs: Date.now() - startedMs,
      workers: report?.config?.metadata?.actualWorkers ?? report?.config?.workers ?? options.workers ?? null,
      playwrightVersion: report?.config?.version ?? null,
      command,
      cwd: root,
      exitCode,
      retriesConfigured: 0,
      requestedSpecs,
      missingSpecs,
      specsExecuted: executed,
      unexpectedFiles,
      reporterParsed: report !== null,
      errors: runErrors,
      guards: guard.findings,
    },
    totals: {
      tests: tests.length,
      passed: tests.filter((t) => t.status === "passed").length,
      failed: tests.filter((t) => t.status === "failed").length,
      skipped: tests.filter((t) => t.status === "skipped").length,
    },
    tests,
    traces,
  };

  // A run that produced no report is still a failed run, not a silent zero.
  const effectiveExit = exitCode ?? 1;
  return { results, exitCode: effectiveExit };
}

// ===========================================================================
// CLI.
// ===========================================================================

/** Collect a variadic flag's values: everything up to the next `--flag`. */
export function argList(argv: string[], name: string): string[] {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return [];
  const out: string[] = [];
  for (let j = i + 1; j < argv.length; j++) {
    const v = argv[j];
    if (v === undefined || v.startsWith("--")) break;
    out.push(v);
  }
  return out;
}

function arg(argv: string[], name: string, fallback: string | null): string | null {
  const i = argv.indexOf(`--${name}`);
  const v = i > -1 ? argv[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : fallback;
}

const USAGE = `
ui:run — execute an explicit spec list with tracing on

  npx tsx run.ts --root <app-root> --specs <file...> [--out <dir>]

  --specs <file...>   spec files to run — ONLY these run (required)
  --root <dir>        app root; Playwright runs with this as cwd (default: cwd)
  --out <dir>         where results.json is written (default: <root>/ui-graph-out/qa)
  --config <file>     Playwright config to pass through
  --workers <n>       worker count (default: Playwright's own)
  --trace-dir <dir>   canonical ui-trace dir (default: <root>/ui-trace)
  --qa-out <dir>      dir holding ui-graph.json and qa/ (default: <root>/ui-graph-out)
  --api-base-url <u>  the QA API target preflight verified; exported as QALC_API_BASE_URL
  --json              print results.json to stdout as well
  --help              this text

Always sets UI_TRACE=1 and forces --retries=0. Writes results.json even on crash.
Every spec first passes the pre-execution guard (provenance, packet/contract
hashes, open-question count, assertion lint, trace-fixture import); a failing
guard exits 2 without starting Playwright.
Exit code mirrors Playwright's.
`;

function runCli(): void {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    process.stdout.write(USAGE);
    return;
  }

  const root = path.resolve(arg(argv, "root", null) ?? process.cwd());
  const specs = argList(argv, "specs");
  const outDir = path.resolve(arg(argv, "out", null) ?? path.join(root, "ui-graph-out", "qa"));
  const workersRaw = arg(argv, "workers", null);

  let results: RunResults | null = null;
  let exitCode = 1;
  try {
    if (!specs.length) {
      // A usage error still produces evidence: the runner records that this
      // invocation ran nothing, rather than inferring a silent success.
      results = {
        tool: "ui:run",
        version: VERSION,
        run: {
          started: new Date().toISOString(),
          wallMs: 0,
          workers: null,
          playwrightVersion: null,
          command: `npx playwright test (not invoked)`,
          cwd: root,
          exitCode: 2,
          retriesConfigured: 0,
          requestedSpecs: [],
          missingSpecs: [],
          specsExecuted: [],
          unexpectedFiles: [],
          reporterParsed: false,
          errors: [{ message: "--specs is required and must name at least one spec file", stack: null, kind: "fatal" }],
          guards: [],
        },
        totals: { tests: 0, passed: 0, failed: 0, skipped: 0 },
        tests: [],
        traces: {
          dir: toPosix(path.resolve(root, "ui-trace")),
          files: 0,
          rows: 0,
          tests: 0,
          mergedFrom: [],
          filesMerged: 0,
          rowsMerged: 0,
          rowsDeduped: 0,
          untracedTests: [],
        },
      };
      exitCode = 2;
      return;
    }

    const outcome = executeRun({
      root,
      specs,
      out: outDir,
      config: arg(argv, "config", null),
      baseUrl: arg(argv, "base-url", null),
      workers: workersRaw ? Number.parseInt(workersRaw, 10) : null,
      traceDir: arg(argv, "trace-dir", null),
      qaOut: arg(argv, "qa-out", null),
      apiBaseUrl: arg(argv, "api-base-url", null),
    });
    results = outcome.results;
    exitCode = outcome.exitCode;
  } catch (err) {
    // Any unexpected throw still leaves a well-formed results.json behind.
    results = results ?? {
      tool: "ui:run",
      version: VERSION,
      run: {
        started: new Date().toISOString(),
        wallMs: 0,
        workers: null,
        playwrightVersion: null,
        command: "npx playwright test",
        cwd: root,
        exitCode: null,
        retriesConfigured: 0,
        requestedSpecs: specs.map((s) => toPosix(s)),
        missingSpecs: [],
        specsExecuted: [],
        unexpectedFiles: [],
        reporterParsed: false,
        errors: [{ message: `ui:run crashed: ${(err as Error).message}`, stack: null, kind: "fatal" }],
        guards: [],
      },
      totals: { tests: 0, passed: 0, failed: 0, skipped: 0 },
      tests: [],
      traces: {
        dir: toPosix(path.resolve(root, "ui-trace")),
        files: 0,
        rows: 0,
        tests: 0,
        mergedFrom: [],
        filesMerged: 0,
        rowsMerged: 0,
        rowsDeduped: 0,
        untracedTests: [],
      },
    };
    exitCode = 1;
  } finally {
    if (results) {
      try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(
          path.join(outDir, "results.json"),
          `${JSON.stringify(results, null, 2)}\n`,
          "utf8",
        );
      } catch (writeErr) {
        process.stderr.write(`[ui:run] FATAL: could not write results.json — ${(writeErr as Error).message}\n`);
        exitCode = exitCode || 1;
      }
      if (argv.includes("--json")) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
      else {
        const r = results.run;
        const t = results.totals;
        process.stdout.write(
          [
            ``,
            `ui:run — ${t.tests} tests · ${t.passed} passed · ${t.failed} failed · ${t.skipped} skipped`,
            `  specs requested : ${r.requestedSpecs.length}${r.missingSpecs.length ? ` (${r.missingSpecs.length} missing on disk)` : ""}`,
            `  specs executed  : ${r.specsExecuted.length}${r.unexpectedFiles.length ? `  UNEXPECTED: ${r.unexpectedFiles.join(", ")}` : ""}`,
            `  traces          : ${results.traces.files} files · ${results.traces.rows} rows · ${results.traces.tests} tests${results.traces.mergedFrom.length ? ` (merged ${results.traces.filesMerged} files from ${results.traces.mergedFrom.length} shard dirs, ${results.traces.rowsDeduped} dup rows dropped)` : ""}`,
            `  playwright      : ${r.playwrightVersion ?? "unknown"} · workers ${r.workers ?? "?"} · retries 0 · exit ${r.exitCode ?? "null"}`,
            `  results.json    : ${toPosix(path.join(outDir, "results.json"))}`,
            ...r.errors.map((e) => `  ! ${e.message.split("\n")[0] ?? ""}`),
            ``,
          ].join("\n"),
        );
      }
    }
    process.exitCode = exitCode;
  }
}

/**
 * Main-module check that holds under tsx and node alike: run the CLI only
 * when this file is the entry script, never on import.
 */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = import.meta.url;
    const invoked = pathToFileURL(path.resolve(entry)).href;
    return process.platform === "win32"
      ? self.toLowerCase() === invoked.toLowerCase()
      : self === invoked;
  } catch {
    return false;
  }
}

if (isMainModule()) runCli();
