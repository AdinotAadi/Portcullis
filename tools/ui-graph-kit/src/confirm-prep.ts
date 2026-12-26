/**
 * `ui:confirm prep` and `ui:confirm select` — the scripted half of stage 7b
 * "confirm" (decision 66).
 *
 * WHY THIS EXISTS
 * ---------------
 * Three blind judges re-examine every interpretable failure before its verdict
 * moves the state machine. What each judge sees must come from RAW files —
 * the test, its Gate-B spec, its packet, the results entry, the traces, the
 * cited contracts — and never from the triager, or the second opinion is the
 * first one repeated. So the case bundle, the failure's key, its cluster and
 * the code judge's grant are computed here, by a script, before triage runs:
 *
 *   execute → prep → triage → select → judges → tally → …
 *
 * `prep` never reads `runs/<run>/triage/`. It keys every failed test (the key
 * the triager names its verdict file by — a SHA-1 no model computes), groups
 * failures that share a target, an error signature and an assertion location
 * into one cluster judged once, links clusters to open known issues with no
 * judges, and writes one case manifest and one sealed grant per representative.
 *
 * `select` runs after triage and is the ONLY step that reads the triager's
 * verdicts — solely to order the cases when the budget overflows. It writes
 * `confirm/dispatch.json`: the cases to judge and the ones left
 * "unconfirmed — triage verdict stands".
 *
 * WHAT IS NOT JUDGED
 * ------------------
 *  - a fatal run (no report, nothing collected, a missing spec, a fatal run
 *    error): infrastructure, reported as `QALC-CONFIRM-PREP: INFRA`;
 *  - one file's compile or collection failure while other files ran: a
 *    deterministic `TEST_DEFECT` (`deterministic`);
 *  - a Karma test no file can be attributed to (`unmapped`);
 *  - a quarantined test (`quarantined`);
 *  - a cluster matching an open known issue (`known-issue`);
 *  - every cluster member but the representative (`inherited`).
 *
 * DETERMINISM
 * -----------
 * `index.json` and the case files carry no timestamps and are byte-identical
 * on a re-run over the same inputs. Only a grant's `expires` moves.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { prep, select, errorSignature, testKey } from "./confirm-prep.js";
 *
 * CLI: see `confirm.ts` (`ui:confirm prep | select`).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { fatalRunErrors } from "./vitest-run.js";
import { parseProvenance, PACKET_DIR, SPEC_DIR } from "./spec-guard.js";
import { idFromFileName } from "./observed-facts.js";
import { QUARANTINE_TAG } from "./run.js";

// ===========================================================================
// Shapes (decision 66 "Shapes" — frozen there)
// ===========================================================================

export type ConfirmSuite = "unit" | "component" | "automation";
export const CONFIRM_SUITES: readonly ConfirmSuite[] = ["unit", "component", "automation"];

export type FailureStatus = "case" | "inherited" | "known-issue" | "unmapped" | "quarantined" | "deterministic";
export type Lens = "oracle" | "code" | "env" | "env-harness";

export interface IndexEntry {
  key: string;
  /** The packet id the test was designed from; null when unattributable. */
  target: string | null;
  /** Root-relative packet path, or null when the packet is not on disk. */
  packet: string | null;
  file: string;
  title: string;
  status: FailureStatus;
  cluster: string | null;
  /** Root-relative case manifest path — set only for status `case`. */
  case: string | null;
  inherited_from: string | null;
  known_issue: string | null;
  /** Set only for status `deterministic` — no judge is needed to know it. */
  deterministic_verdict: "TEST_DEFECT" | null;
  /** Why a failure is not a case; null for a case. */
  reason: string | null;
}

export interface ConfirmIndex {
  run: string;
  suite: ConfirmSuite;
  /** Root-relative results.json the index was built from. */
  results: string;
  /** Fatal run errors. Non-empty means the run is infrastructure and nothing is judged. */
  fatal: string[];
  failures: IndexEntry[];
}

export interface CaseManifest {
  key: string;
  run: string;
  suite: ConfirmSuite;
  target: string;
  packet: string | null;
  spec: string | null;
  test_file: string;
  title: string;
  error: { message: string; stack: string | null };
  traces: string;
  contracts: string[];
  setup: string[];
  grant: boolean;
  cluster: { id: string; members: string[] };
  lenses: Lens[];
}

export interface GrantFile {
  run: string;
  key: string;
  files: string[];
  expires: string;
}

export interface DispatchFile {
  run: string;
  judge: { key: string; target: string | null; case: string; lenses: Lens[] }[];
  unconfirmed: { key: string; target: string | null; triage_verdict: string | null; reason: "budget" }[];
  untriaged: string[];
}

/** The marker a case carries when its suite has no trace rows (decision 66). */
export const NO_TRACES = "none — jsdom/karma suite";
/** Title of the one index entry a file that failed to collect gets — it has no tests of its own. */
export const COLLECTION_TITLE = "(file failed to compile or collect — no tests ran)";

export const DEFAULT_GRANT_MAX_FILES = 25;
export const DEFAULT_GRANT_TTL_HOURS = 12;
export const DEFAULT_MAX_CASES = 10;
export const DEFAULT_MAX_CASES_PER_TARGET = 3;

/** An IO or usage problem — the CLI turns it into exit 2 with usage. */
export class ConfirmInputError extends Error {}

// ===========================================================================
// Loose views of the inputs (three runners, one results shape)
// ===========================================================================

interface ResultsError {
  message?: unknown;
  stack?: unknown;
  kind?: unknown;
}

interface ResultsTest {
  file?: unknown;
  title?: unknown;
  status?: unknown;
  errors?: ResultsError[];
  quarantined?: unknown;
  tags?: unknown;
}

interface ResultsRun {
  reporterParsed?: unknown;
  requestedSpecs?: unknown;
  missingSpecs?: unknown;
  errors?: ResultsError[];
}

interface ResultsFile {
  tool?: unknown;
  suite?: unknown;
  evidence?: unknown;
  run?: ResultsRun;
  tests?: ResultsTest[];
  traces?: { dir?: unknown };
}

interface GraphNodeLike {
  id: string;
  type?: string;
  file?: string;
  templateFile?: string;
  templateUrl?: string;
}

interface GraphEdgeLike {
  type: string;
  from: string;
  to: string;
  meta?: { typeOnly?: boolean };
}

export interface GraphLike {
  nodes?: GraphNodeLike[];
  edges?: GraphEdgeLike[];
}

/** A backlog JSON target, read tolerantly — three emitters, three shapes. */
export type BacklogTargetLike = Record<string, unknown> & { id?: string };

const BACKLOG_FILE: Record<ConfirmSuite, string> = {
  automation: "qa-backlog.json",
  unit: "module-backlog.json",
  component: "component-backlog.json",
};

// ===========================================================================
// Small pure helpers
// ===========================================================================

const sha1 = (s: string): string => createHash("sha1").update(s, "utf8").digest("hex");
const posix = (p: string): string => p.replace(/\\/g, "/");
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A failed test's key: `<packetId>--<sha1(packetId \n title)[:8]>`. It names
 * no file, so the staged test and its promoted twin share it — which is what
 * lets a later regression find the issue its staged run filed.
 */
export function testKey(packetId: string, title: string): string {
  return `${packetId}--${sha1(`${packetId}\n${title}`).slice(0, 8)}`;
}

/** Key of a failure no packet could be found for — the file is all there is. */
export function unmappedKey(file: string, title: string): string {
  return `unmapped--${sha1(`${file}\n${title}`).slice(0, 8)}`;
}

const ANSI = /\u001B\[[0-9;?]*[A-Za-z]/g;
const QUOTED = /"(?:[^"\\\n]|\\.)*"|(?<![A-Za-z0-9])'(?:[^'\\\n]|\\.)*'(?![A-Za-z0-9])|`(?:[^`\\\n]|\\.)*`/g;

/**
 * The normalised error signature clusters and known issues are matched on:
 * the message's first line, ANSI-free, quoted literals → `"…"`, digits → `#`,
 * whitespace collapsed, at most 200 chars. Two runs of the same bug differ in
 * ids, counts and timings; they should not differ here.
 */
export function errorSignature(message: string): string {
  const first =
    (message ?? "")
      .replace(ANSI, "")
      .replace(/\r/g, "")
      .split("\n")
      .find((l) => l.trim()) ?? "";
  return first.replace(QUOTED, '"…"').replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Strip the URL schemes bundlers and runners put in front of a frame's path. */
function cleanFramePath(p: string): string {
  let out = p.replace(/^file:\/\//, "");
  if (/^\/[A-Za-z]:[\\/]/.test(out)) out = out.slice(1);
  out = out.replace(/^webpack:\/\/[^/]*\//, "");
  return posix(out).replace(/^(\.\/)+/, "");
}

/** `{ file, line }` for every `at …` frame of a stack, in order. */
export function stackFrames(stack: string | null | undefined): { file: string; line: number }[] {
  const out: { file: string; line: number }[] = [];
  for (const raw of (stack ?? "").split("\n")) {
    const line = raw.trim();
    if (!/^at\s/.test(line)) continue;
    const m = /([^\s()]+?):(\d+)(?::\d+)?\)?$/.exec(line);
    if (m) out.push({ file: cleanFramePath(m[1]), line: Number(m[2]) });
  }
  return out;
}

/**
 * The assertion location: the first stack frame inside the test file itself,
 * as `<test file>:<line>`, or null. Matched on the basename because runners
 * print absolute, relative and bundler-prefixed paths for the same file.
 */
export function assertionLocation(stack: string | null | undefined, testFile: string): string | null {
  const base = path.posix.basename(posix(testFile));
  for (const f of stackFrames(stack)) if (path.posix.basename(f.file) === base) return `${posix(testFile)}:${f.line}`;
  return null;
}

/** Cluster id: sha1(target \n signature \n location)[:8]. */
export function clusterId(target: string, signature: string, location: string | null): string {
  return sha1(`${target}\n${signature}\n${location ?? ""}`).slice(0, 8);
}

/** A staged or promoted test file's basename with its test extensions removed. */
function stagedBase(file: string): string {
  const b = path.posix.basename(posix(file));
  return b.replace(/\.(?:staged|test|spec)\.[cm]?[jt]sx?$/, "").replace(/\.[cm]?[jt]sx?$/, "");
}

/**
 * Which requested file a Karma test the runner left as `unresolvedFile` came
 * from (decision 66, Prep): the one requested file if there was one; else the
 * one requested file whose staged basename appears in the test's describe
 * chain; else null — `unmapped`, listed "could not attribute", never judged.
 */
export function resolveKarmaFile(title: string, requested: readonly string[]): string | null {
  if (requested.length === 1) return requested[0];
  const hits = requested.filter((r) => {
    const b = stagedBase(r);
    return b.length > 0 && title.includes(b);
  });
  return hits.length === 1 ? hits[0] : null;
}

/**
 * The file a run-level error blames when it is ONE file's compile or
 * collection failure, else null. Shapes: vitest-run's
 * `<file> failed during collection — NO tests ran: …` and karma-run's
 * `<suite> failed to load: …` (the file is found by its path or basename in
 * the message — exactly one requested file must match).
 */
export function collectionFailureFile(message: string, requested: readonly string[]): string | null {
  const v = /^(.+?) failed during collection — NO tests ran:/.exec(message);
  if (v) return posix(v[1].trim());
  if (/ failed to load: /.test(message)) {
    const hits = requested.filter((r) => message.includes(r) || message.includes(path.posix.basename(r)));
    return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

/**
 * Split a run's problems into what makes the WHOLE run uninterpretable and
 * what is one file's own collection failure (decision 66, Prep). Fatal: no
 * parseable report, zero tests, a non-empty `run.missingSpecs` (vitest and
 * Karma record a partial miss only there), or any fatal run error — a missing
 * `kind` counts as fatal (`fatalRunErrors`). A single file's compile or
 * collection error is NOT whole-run fatal when other tests ran.
 */
export function classifyRun(results: ResultsFile): {
  fatal: string[];
  collectionFailures: { file: string; message: string }[];
} {
  const run = results.run;
  const tests = Array.isArray(results.tests) ? results.tests : [];
  const fatal: string[] = [];
  const collectionFailures: { file: string; message: string }[] = [];
  if (!run || typeof run !== "object") return { fatal: ["results.json has no run block"], collectionFailures };
  if (run.reporterParsed !== true) fatal.push("the runner produced no parseable report (run.reporterParsed is not true)");
  if (!tests.length) fatal.push("zero tests were collected");
  const missing = strList(run.missingSpecs);
  if (missing.length) fatal.push(`requested spec file(s) not on disk: ${missing.join(", ")}`);
  const requested = strList(run.requestedSpecs).map(posix);
  const errors = (Array.isArray(run.errors) ? run.errors : []).map((e) => ({
    message: str(e?.message) ?? "(run error with no message)",
    kind: str(e?.kind) ?? undefined,
  }));
  for (const message of fatalRunErrors(errors)) {
    const file = tests.length ? collectionFailureFile(message, requested) : null;
    if (file) collectionFailures.push({ file, message });
    else fatal.push(message);
  }
  return { fatal: [...new Set(fatal)], collectionFailures };
}

// ===========================================================================
// Grant (decision 66 "Grant")
// ===========================================================================

const TEST_FILE_RE = /\.(?:staged|test|spec)\.[cm]?[jt]sx?$/;

/** A path a grant may list: app-relative, inside the root, not a dependency, not a test. */
export function grantable(rel: string | null | undefined): rel is string {
  if (!rel) return false;
  const p = posix(rel);
  if (path.posix.isAbsolute(p) || /^[A-Za-z]:\//.test(p)) return false;
  if (p === ".." || p.startsWith("../")) return false;
  if (/(^|\/)node_modules\//.test(p)) return false;
  return !TEST_FILE_RE.test(p);
}

/** A stack frame's path as root-relative, or null when it lies outside the root. */
function frameToRootRel(root: string, file: string): string | null {
  const abs = path.isAbsolute(file) || /^[A-Za-z]:\//.test(file) ? path.resolve(file) : path.resolve(root, file);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return posix(rel);
}

/**
 * The files one case's code judge may read, in priority order, capped:
 *  1. the target's own files (automation: `cluster.componentIds` and
 *     `elements[].id`; unit: `file` + `mockSurface`; component: `component`
 *     plus its Angular template);
 *  2. application frames from the failure's stack;
 *  3. RENDERS children of the target's components;
 *  4. non-type-only IMPORTS at depth 1, then depth 2.
 * Each tier is sorted, so the list is deterministic. Tests, `node_modules`
 * and anything outside the root are never granted.
 */
export function grantFiles(opts: {
  suite: ConfirmSuite;
  graph: GraphLike | null;
  backlogTarget: BacklogTargetLike | null;
  /** Root-relative application files named by the failure's stack frames. */
  stackFiles: string[];
  max: number;
  /** Root-relative existence check — used for the Angular template sibling only. */
  exists: (rel: string) => boolean;
}): string[] {
  const nodes = new Map<string, GraphNodeLike>();
  for (const n of opts.graph?.nodes ?? []) if (n && typeof n.id === "string") nodes.set(n.id, n);
  const edges = (opts.graph?.edges ?? []).filter((e) => e && typeof e.from === "string" && typeof e.to === "string");
  const fileOf = (id: string): string | null => {
    const f = nodes.get(id)?.file;
    return typeof f === "string" ? posix(f) : null;
  };
  const t = opts.backlogTarget ?? {};

  const own: string[] = [];
  const seeds: string[] = [];
  if (opts.suite === "automation") {
    const cluster = (t.cluster ?? {}) as { componentIds?: unknown };
    const componentIds = strList(cluster.componentIds);
    const elementIds = (Array.isArray(t.elements) ? t.elements : [])
      .map((e) => str((e as { id?: unknown })?.id))
      .filter((x): x is string => !!x);
    seeds.push(...componentIds);
    for (const id of [...componentIds, ...elementIds]) {
      const f = fileOf(id);
      if (f) own.push(f);
    }
  } else if (opts.suite === "unit") {
    const file = str(t.file);
    if (file) own.push(posix(file));
    const moduleId =
      str(t.moduleId) ?? [...nodes.values()].find((n) => n.type === "module" && file && posix(n.file ?? "") === posix(file))?.id ?? null;
    if (moduleId) seeds.push(moduleId);
    for (const id of strList(t.mockSurface)) {
      const f = fileOf(id);
      if (f) own.push(f);
    }
  } else {
    const comp = str(t.component);
    if (comp) {
      seeds.push(comp);
      const node = nodes.get(comp);
      const f = fileOf(comp);
      if (f) own.push(f);
      // The node records no template today; honour one if it ever does, else
      // the Angular convention `x.component.ts` → `x.component.html`.
      const recorded = node?.templateFile ?? node?.templateUrl;
      if (typeof recorded === "string" && f) own.push(posix(path.posix.join(path.posix.dirname(f), posix(recorded))));
      else if (f && /\.component\.ts$/.test(f)) {
        const html = f.replace(/\.ts$/, ".html");
        if (opts.exists(html)) own.push(html);
      }
    }
  }

  const renders = edges.filter((e) => e.type === "RENDERS" && seeds.includes(e.from)).map((e) => fileOf(e.to));
  const importsFrom = (from: Set<string>): string[] =>
    edges.filter((e) => e.type === "IMPORTS" && from.has(e.from) && !e.meta?.typeOnly).map((e) => e.to);
  const depth1 = importsFrom(new Set(seeds));
  const depth2 = importsFrom(new Set(depth1));

  const tiers: (string | null)[][] = [own, opts.stackFiles, renders, depth1.map(fileOf), depth2.map(fileOf)];
  const out: string[] = [];
  for (const tier of tiers) {
    const sorted = [...new Set(tier.filter(grantable).map(posix))].sort(byString);
    for (const f of sorted) {
      if (out.length >= opts.max) return out;
      if (!out.includes(f)) out.push(f);
    }
  }
  return out;
}

// ===========================================================================
// IO helpers
// ===========================================================================

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Root-relative forward-slash form of a path, or its absolute posix form when outside the root. */
function displayPath(root: string, p: string): string {
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  return posix(!rel || rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel);
}

/** Atomic write (temp file + rename), as qa-run-state §1 requires of every run file. */
function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

/** Prep is the only writer of these dirs; a re-run must not leave a stale case behind. */
function clearJsonDir(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) if (f.endsWith(".json")) fs.rmSync(path.join(dir, f), { force: true });
}

export function loadBacklogTargets(qaDir: string, suite: ConfirmSuite): Map<string, BacklogTargetLike> {
  const out = new Map<string, BacklogTargetLike>();
  const list = readJson<{ targets?: unknown }>(path.join(qaDir, BACKLOG_FILE[suite]))?.targets;
  for (const t of Array.isArray(list) ? list : [])
    if (t && typeof (t as BacklogTargetLike).id === "string") out.set((t as BacklogTargetLike).id!, t as BacklogTargetLike);
  // A held automation target is not re-emitted in targets[] (decision 66); its
  // grant comes from the backlog's held[] ids, shaped like a normal target.
  // Unit/component backlogs keep every target in targets[], so need no fallback.
  if (suite === "automation") {
    const held = readJson<{ held?: unknown }>(path.join(qaDir, BACKLOG_FILE[suite]))?.held;
    for (const h of Array.isArray(held) ? held : []) {
      const id = str((h as { target?: unknown })?.target);
      if (!id || out.has(id)) continue;
      out.set(id, {
        id,
        cluster: { componentIds: strList((h as { componentIds?: unknown }).componentIds) },
        elements: strList((h as { elementIds?: unknown }).elementIds).map((e) => ({ id: e })),
      });
    }
  }
  return out;
}

/** The contract files a packet's frontmatter `api-contracts` cites (qa-relative `file:` values). */
export function packetContracts(packetText: string): string[] {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(packetText);
  const line = fm?.[1].split(/\r?\n/).find((l) => /^api-contracts\s*:/.test(l));
  if (!line) return [];
  return [...line.matchAll(/\bfile:\s*"([^"]+)"/g)].map((m) => posix(m[1]));
}

// ===========================================================================
// prep
// ===========================================================================

export interface PrepOptions {
  root: string;
  run: string;
  /** Dir holding ui-graph.json and qa/, relative to root. Default `ui-graph-out`. */
  out?: string;
  /** results.json, relative to root. Default `runs/<run>/results.json` (decision 3). */
  results?: string;
  suite?: ConfirmSuite;
  grantMaxFiles?: number;
  grantTtlHours?: number;
  /** A component run against the live QA API — the env judge looks at the environment, not the harness. */
  live?: boolean;
  /** Injected clock for grants' `expires`. */
  now?: Date;
}

export interface PrepResult {
  index: ConfirmIndex;
  cases: CaseManifest[];
  grants: GrantFile[];
  /** The final stdout line. */
  line: string;
}

interface Failure {
  file: string;
  title: string;
  target: string | null;
  key: string;
  errors: { message: string; stack: string | null }[];
  quarantined: boolean;
  /** Set when the file could not be attributed. */
  unmappedReason: string | null;
}

function suiteOf(results: ResultsFile, explicit: ConfirmSuite | undefined): ConfirmSuite {
  if (explicit) return explicit;
  if (results.tool === "ui:run") return "automation";
  const s = str(results.suite);
  if (s && (CONFIRM_SUITES as readonly string[]).includes(s)) return s as ConfirmSuite;
  throw new ConfirmInputError("cannot tell the suite from results.json (no `suite`, tool is not ui:run) — pass --suite");
}

export function prep(opts: PrepOptions): PrepResult {
  const root = path.resolve(opts.root);
  const run = opts.run;
  if (!run || /[\\/]/.test(run) || run.startsWith(".")) throw new ConfirmInputError(`--run must be a run id, got "${run ?? ""}"`);
  const outAbs = path.resolve(root, opts.out ?? "ui-graph-out");
  const qaDir = path.join(outAbs, "qa");
  const outRel = displayPath(root, outAbs);
  const runDir = path.join(root, "runs", run);
  const confirmDir = path.join(runDir, "confirm");
  const resultsAbs = path.resolve(root, opts.results ?? path.join("runs", run, "results.json"));
  if (!fs.existsSync(resultsAbs)) throw new ConfirmInputError(`no results.json at ${resultsAbs}`);
  const results = readJson<ResultsFile>(resultsAbs);
  if (!results || typeof results !== "object") throw new ConfirmInputError(`${resultsAbs} is not valid JSON`);
  const suite = suiteOf(results, opts.suite);
  const maxFiles = opts.grantMaxFiles ?? DEFAULT_GRANT_MAX_FILES;
  const ttlHours = opts.grantTtlHours ?? DEFAULT_GRANT_TTL_HOURS;
  const now = opts.now ?? new Date();

  const index: ConfirmIndex = { run, suite, results: displayPath(root, resultsAbs), fatal: [], failures: [] };
  const write = (cases: CaseManifest[], grants: GrantFile[]) => {
    clearJsonDir(path.join(confirmDir, "cases"));
    clearJsonDir(path.join(confirmDir, "grants"));
    for (const c of cases) writeAtomic(path.join(confirmDir, "cases", `${c.key}.json`), jsonText(c));
    for (const g of grants) writeAtomic(path.join(confirmDir, "grants", `${g.key}.json`), jsonText(g));
    writeAtomic(path.join(confirmDir, "index.json"), jsonText(index));
  };

  const { fatal, collectionFailures } = classifyRun(results);
  if (fatal.length) {
    index.fatal = fatal;
    write([], []);
    return { index, cases: [], grants: [], line: `QALC-CONFIRM-PREP: INFRA ${fatal.length} fatal run error(s)` };
  }

  // --- attribute every failed test to its packet -------------------------
  const headerCache = new Map<string, string | null>();
  const packetOfFile = (file: string): string | null => {
    if (headerCache.has(file)) return headerCache.get(file)!;
    let id: string | null = null;
    try {
      const abs = path.resolve(root, file);
      if (fs.existsSync(abs)) id = parseProvenance(fs.readFileSync(abs, "utf8")).packet;
    } catch {
      id = null;
    }
    id ??= idFromFileName(file);
    headerCache.set(file, id);
    return id;
  };

  const requested = strList(results.run?.requestedSpecs).map((r) => displayPath(root, r));
  const failures: Failure[] = [];
  for (const t of Array.isArray(results.tests) ? results.tests : []) {
    if (t?.status !== "failed") continue;
    const title = str(t.title) ?? "";
    let file = posix(str(t.file) ?? "");
    let unmappedReason: string | null = null;
    if (file === "unresolvedFile") {
      const resolved = resolveKarmaFile(title, requested);
      if (resolved) file = resolved;
      else unmappedReason = "could not attribute: Karma left the file unresolved and neither a single requested file nor the describe chain names one";
    }
    const target = unmappedReason ? null : packetOfFile(file);
    if (!unmappedReason && !target)
      unmappedReason = "could not attribute: the file has no qalc-provenance header and its name carries no packet id";
    const errors = (Array.isArray(t.errors) ? t.errors : []).map((e) => ({
      message: str(e?.message) ?? "",
      stack: str(e?.stack),
    }));
    const quarantined = t.quarantined === true || strList(t.tags).includes(QUARANTINE_TAG);
    failures.push({
      file,
      title,
      target,
      key: target ? testKey(target, title) : unmappedKey(file, title),
      errors,
      quarantined,
      unmappedReason,
    });
  }

  const entries: IndexEntry[] = [];
  const packetPath = (target: string): string | null => {
    const p = path.join(outAbs, PACKET_DIR[suite], `${target}.md`);
    return fs.existsSync(p) ? displayPath(root, p) : null;
  };
  const entry = (f: { key: string; target: string | null; file: string; title: string }, rest: Partial<IndexEntry> & { status: FailureStatus }): IndexEntry => ({
    key: f.key,
    target: f.target,
    packet: f.target ? packetPath(f.target) : null,
    file: f.file,
    title: f.title,
    status: rest.status,
    cluster: rest.cluster ?? null,
    case: rest.case ?? null,
    inherited_from: rest.inherited_from ?? null,
    known_issue: rest.known_issue ?? null,
    deterministic_verdict: rest.deterministic_verdict ?? null,
    reason: rest.reason ?? null,
  });

  // --- one file's collection failure: deterministic TEST_DEFECT -----------
  for (const cf of collectionFailures) {
    const file = displayPath(root, cf.file);
    const target = packetOfFile(file);
    const key = target ? testKey(target, COLLECTION_TITLE) : unmappedKey(file, COLLECTION_TITLE);
    entries.push(
      entry({ key, target, file, title: COLLECTION_TITLE }, {
        status: "deterministic",
        deterministic_verdict: "TEST_DEFECT",
        reason: cf.message.split("\n")[0],
      }),
    );
  }

  for (const f of failures) {
    if (f.unmappedReason) entries.push(entry(f, { status: "unmapped", reason: f.unmappedReason }));
    else if (f.quarantined) entries.push(entry(f, { status: "quarantined", reason: `tagged ${QUARANTINE_TAG} — reported separately, never judged` }));
  }

  // --- clusters ------------------------------------------------------------
  const judgeable = failures.filter((f) => !f.unmappedReason && !f.quarantined);
  const clusters = new Map<string, { signature: string; target: string; members: Failure[] }>();
  for (const f of judgeable) {
    const first = f.errors[0] ?? { message: "", stack: null };
    const signature = errorSignature(first.message);
    const location = f.errors.map((e) => assertionLocation(e.stack, f.file)).find((l) => l) ?? null;
    const id = clusterId(f.target!, signature, location);
    const c = clusters.get(id) ?? { signature, target: f.target!, members: [] };
    c.members.push(f);
    clusters.set(id, c);
  }

  const knownList = readJson<{ issues?: unknown }>(path.join(qaDir, "known-issues.json"))?.issues;
  const openIssues = (Array.isArray(knownList) ? knownList : []).filter(
    (i): i is { id: string; target: string; error_signature: string } =>
      !!i && (i as { status?: unknown }).status === "open" && typeof (i as { id?: unknown }).id === "string",
  );

  const graph = readJson<GraphLike>(path.join(outAbs, "ui-graph.json"));
  const backlog = loadBacklogTargets(qaDir, suite);
  const setupFile = path.join(qaDir, "test-setup.json");
  const setup = fs.existsSync(setupFile) ? [displayPath(root, setupFile)] : [];
  const live = opts.live === true || results.evidence === "executed-green-live";
  const lenses: Lens[] = suite === "automation" || (suite === "component" && live) ? ["oracle", "code", "env"] : ["oracle", "code", "env-harness"];
  const traceDir = suite === "automation" ? str(results.traces?.dir) : null;
  const expires = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();

  const cases: CaseManifest[] = [];
  const grants: GrantFile[] = [];
  for (const [id, c] of clusters) {
    const members = [...c.members].sort((a, b) => byString(a.file, b.file) || byString(a.title, b.title));
    const rep = members[0];
    const issue = openIssues.find((i) => i.target === c.target && i.error_signature === c.signature);
    if (issue) {
      for (const m of members)
        entries.push(
          entry(m, {
            status: "known-issue",
            cluster: id,
            known_issue: issue.id,
            inherited_from: m === rep ? null : rep.key,
            reason: `matches open ${issue.id} (same target and error signature) — linked, no judges`,
          }),
        );
      continue;
    }
    const caseRel = posix(path.join("runs", run, "confirm", "cases", `${rep.key}.json`));
    entries.push(entry(rep, { status: "case", cluster: id, case: caseRel }));
    for (const m of members.slice(1))
      entries.push(entry(m, { status: "inherited", cluster: id, inherited_from: rep.key, reason: `same cluster as ${rep.key} — inherits its outcome` }));

    const packet = packetPath(rep.target!);
    const packetText = packet ? fs.readFileSync(path.resolve(root, packet), "utf8") : "";
    const specAbs = path.join(outAbs, SPEC_DIR[suite], `${rep.target}.md`);
    const stackFiles = rep.errors
      .flatMap((e) => stackFrames(e.stack))
      .map((fr) => frameToRootRel(root, fr.file))
      .filter((f): f is string => !!f && fs.existsSync(path.resolve(root, f)));
    const files = grantFiles({
      suite,
      graph,
      backlogTarget: backlog.get(rep.target!) ?? null,
      stackFiles,
      max: maxFiles,
      exists: (rel) => fs.existsSync(path.resolve(root, rel)),
    });
    const first = rep.errors[0] ?? { message: "", stack: null };
    cases.push({
      key: rep.key,
      run,
      suite,
      target: rep.target!,
      packet,
      spec: fs.existsSync(specAbs) ? displayPath(root, specAbs) : null,
      test_file: rep.file,
      title: rep.title,
      error: { message: first.message, stack: first.stack },
      traces: traceDir ? `${displayPath(root, traceDir)} (rows whose "test" is: ${rep.title})` : NO_TRACES,
      contracts: packetContracts(packetText).map((f) => posix(path.posix.join(outRel, "qa", f))),
      setup,
      grant: files.length > 0,
      cluster: { id, members: members.map((m) => m.key).sort(byString) },
      lenses,
    });
    if (files.length) grants.push({ run, key: rep.key, files, expires });
  }

  entries.sort((a, b) => byString(a.key, b.key) || byString(a.file, b.file));
  index.failures = entries;
  cases.sort((a, b) => byString(a.key, b.key));
  grants.sort((a, b) => byString(a.key, b.key));
  write(cases, grants);

  const n = (s: FailureStatus) => entries.filter((e) => e.status === s).length;
  return {
    index,
    cases,
    grants,
    line:
      `QALC-CONFIRM-PREP: PASS ${entries.length} failure(s): ${n("case")} case(s), ${n("inherited")} inherited, ` +
      `${n("known-issue")} known-issue, ${n("unmapped")} unmapped, ${n("quarantined")} quarantined, ${n("deterministic")} deterministic`,
  };
}

// ===========================================================================
// select
// ===========================================================================

export interface TriageView {
  verdict: string | null;
  confidence: string | null;
}

/**
 * Budget order (decision 66 "Budget"), lower first: untriaged (no verdict to
 * stand on, so judging is the only opinion it will get), then the triager's
 * product-bug, env-flake, low/medium test-defect, high test-defect.
 */
export function triageGroup(t: TriageView | null): number {
  if (!t || !t.verdict) return 0;
  if (t.verdict === "product-bug") return 1;
  if (t.verdict === "env-flake") return 2;
  if (t.verdict === "test-defect") return t.confidence === "high" ? 4 : 3;
  return 0;
}

/**
 * Pick the cases to judge: ordered by triage group, critical tier first
 * within a group, then key; at most `maxCases` overall and
 * `maxCasesPerTarget` per target. Pure.
 */
export function orderAndSelect<T extends { key: string; target: string | null }>(
  candidates: T[],
  opts: { triage: Map<string, TriageView | null>; critical: Set<string>; maxCases: number; maxCasesPerTarget: number },
): { judge: T[]; overflow: T[] } {
  const ordered = [...candidates].sort((a, b) => {
    const g = triageGroup(opts.triage.get(a.key) ?? null) - triageGroup(opts.triage.get(b.key) ?? null);
    if (g) return g;
    const ca = a.target && opts.critical.has(a.target) ? 0 : 1;
    const cb = b.target && opts.critical.has(b.target) ? 0 : 1;
    return ca - cb || byString(a.key, b.key);
  });
  const judge: T[] = [];
  const overflow: T[] = [];
  const perTarget = new Map<string, number>();
  for (const c of ordered) {
    const used = perTarget.get(c.target ?? "") ?? 0;
    if (judge.length < opts.maxCases && used < opts.maxCasesPerTarget) {
      judge.push(c);
      perTarget.set(c.target ?? "", used + 1);
    } else overflow.push(c);
  }
  return { judge, overflow };
}

export interface SelectOptions {
  root: string;
  run: string;
  out?: string;
  maxCases?: number;
  maxCasesPerTarget?: number;
}

export function select(opts: SelectOptions): { dispatch: DispatchFile; line: string } {
  const root = path.resolve(opts.root);
  const run = opts.run;
  if (!run || /[\\/]/.test(run) || run.startsWith(".")) throw new ConfirmInputError(`--run must be a run id, got "${run ?? ""}"`);
  const qaDir = path.join(path.resolve(root, opts.out ?? "ui-graph-out"), "qa");
  const runDir = path.join(root, "runs", run);
  const indexFile = path.join(runDir, "confirm", "index.json");
  if (!fs.existsSync(indexFile)) throw new ConfirmInputError(`no index at ${indexFile} — run \`ui:confirm prep\` first`);
  const index = readJson<ConfirmIndex>(indexFile);
  if (!index || !Array.isArray(index.failures)) throw new ConfirmInputError(`${indexFile} is not a confirm index`);
  const suite = (CONFIRM_SUITES as readonly string[]).includes(index.suite) ? index.suite : null;

  const candidates = index.failures.filter((e) => e.status === "case" && e.case);
  const triage = new Map<string, TriageView | null>();
  const untriaged: string[] = [];
  for (const c of candidates) {
    const t = readJson<{ verdict?: unknown; confidence?: unknown }>(path.join(runDir, "triage", `${c.key}.json`));
    const view = t ? { verdict: str(t.verdict), confidence: str(t.confidence) } : null;
    triage.set(c.key, view);
    if (!view?.verdict) untriaged.push(c.key);
  }

  const critical = new Set<string>();
  if (suite)
    for (const [id, t] of loadBacklogTargets(qaDir, suite)) if (t.tier === "critical") critical.add(id);

  const { judge, overflow } = orderAndSelect(candidates, {
    triage,
    critical,
    maxCases: opts.maxCases ?? DEFAULT_MAX_CASES,
    maxCasesPerTarget: opts.maxCasesPerTarget ?? DEFAULT_MAX_CASES_PER_TARGET,
  });

  const fallbackLenses: Lens[] = suite === "automation" ? ["oracle", "code", "env"] : ["oracle", "code", "env-harness"];
  const dispatch: DispatchFile = {
    run,
    judge: judge.map((c) => {
      const manifest = readJson<{ lenses?: unknown }>(path.resolve(root, c.case!));
      const lenses = strList(manifest?.lenses) as Lens[];
      return { key: c.key, target: c.target, case: c.case!, lenses: lenses.length ? lenses : fallbackLenses };
    }),
    unconfirmed: overflow.map((c) => ({
      key: c.key,
      target: c.target,
      triage_verdict: triage.get(c.key)?.verdict ?? null,
      reason: "budget" as const,
    })),
    untriaged: [...untriaged].sort(byString),
  };
  writeAtomic(path.join(runDir, "confirm", "dispatch.json"), jsonText(dispatch));
  return {
    dispatch,
    line: `QALC-CONFIRM-SELECT: PASS ${dispatch.judge.length} to judge, ${dispatch.unconfirmed.length} unconfirmed`,
  };
}
