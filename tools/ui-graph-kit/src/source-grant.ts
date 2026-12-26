/**
 * `ui:source-grant` (decision 69): the per-dispatch grant a `qa-source-oracle` reads
 * application source through, instead of `.qalc/audit-mode`.
 *
 *   npx tsx source-grant.ts --target <id> --suite <unit|component|automation> --run <run>
 *                           [--root .] [--out ui-graph-out] [--grant-max-files 25] [--grant-ttl-hours 12]
 *
 * Writes `<root>/runs/<run>/oracle/grants/<target>.json` = `{ run, target, files[], expires }`.
 * The file list is confirm's grant (decision 66 "Grant"), built by `grantFiles` from the target's
 * backlog entry and the graph; a §7 split id (`<parent>.b2`) takes its parent's files. The read
 * guard seals the folder from every agent and the main thread; the oracle's first read of its own
 * grant claims it (the guard reads the file with `fs`).
 *
 * Library use — importing this module has NO side effects.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONFIRM_SUITES,
  DEFAULT_GRANT_MAX_FILES,
  DEFAULT_GRANT_TTL_HOURS,
  grantFiles,
  loadBacklogTargets,
  type BacklogTargetLike,
  type ConfirmSuite,
  type GraphLike,
} from "./confirm-prep.js";

export interface SourceGrant {
  run: string;
  target: string;
  files: string[];
  expires: string;
}

export interface SourceGrantOptions {
  root: string;
  run: string;
  target: string;
  suite: ConfirmSuite;
  out?: string;
  maxFiles?: number;
  ttlHours?: number;
  now?: Date;
}

export interface SourceGrantResult {
  ok: boolean;
  grant: SourceGrant | null;
  file: string | null;
  line: string;
}

const SPLIT_SUFFIX = /\.(?:base|b\d+)(?:\.\d+)?$/;

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** The backlog target for `id`; a §7 split resolves to its parent (its `parentId`, else the id minus its suffix). */
export function resolveTarget(targets: Map<string, BacklogTargetLike>, id: string): BacklogTargetLike | null {
  const own = targets.get(id);
  if (own) {
    const parent = typeof own.parentId === "string" ? targets.get(own.parentId) : undefined;
    return parent ?? own;
  }
  const stripped = id.replace(SPLIT_SUFFIX, "");
  return stripped !== id ? (targets.get(stripped) ?? null) : null;
}

export function sourceGrant(opts: SourceGrantOptions): SourceGrantResult {
  const fail = (why: string): SourceGrantResult => ({
    ok: false,
    grant: null,
    file: null,
    line: `QALC-SOURCE-GRANT: FAIL ${why}`,
  });
  const { root, run, target, suite } = opts;
  if (!/^[A-Za-z0-9_.-]+$/.test(target) || target.startsWith(".")) return fail(`target id "${target}" is not a plain id`);
  if (!/^[A-Za-z0-9_.-]+$/.test(run) || run.startsWith(".")) return fail(`run id "${run}" is not a plain id`);
  const outAbs = path.resolve(root, opts.out ?? "ui-graph-out");
  const qaDir = path.join(outAbs, "qa");
  const bt = resolveTarget(loadBacklogTargets(qaDir, suite), target);
  if (!bt) return fail(`target ${target} is not in the ${suite} backlog under ${qaDir}`);
  const files = grantFiles({
    suite,
    graph: readJson<GraphLike>(path.join(outAbs, "ui-graph.json")),
    backlogTarget: bt,
    stackFiles: [],
    max: opts.maxFiles ?? DEFAULT_GRANT_MAX_FILES,
    exists: (rel) => fs.existsSync(path.resolve(root, rel)),
  }).map((f) => f.replace(/\\/g, "/"));
  if (!files.length) return fail(`no source files resolve for ${target} (is ui-graph.json current?)`);
  const now = opts.now ?? new Date();
  const grant: SourceGrant = {
    run,
    target,
    files,
    expires: new Date(now.getTime() + (opts.ttlHours ?? DEFAULT_GRANT_TTL_HOURS) * 3600 * 1000).toISOString(),
  };
  const file = path.join(root, "runs", run, "oracle", "grants", `${target}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(grant, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
  return { ok: true, grant, file, line: `QALC-SOURCE-GRANT: PASS ${files.length} file(s) for ${target}` };
}

const USAGE =
  `usage: source-grant.ts --target <id> --suite ${CONFIRM_SUITES.join("|")} --run <run> [--root .] [--out ui-graph-out]\n` +
  `                       [--grant-max-files ${DEFAULT_GRANT_MAX_FILES}] [--grant-ttl-hours ${DEFAULT_GRANT_TTL_HOURS}]`;

function arg(argv: string[], name: string): string | null {
  const i = argv.indexOf(`--${name}`);
  return i > -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
}

export function sourceGrantMain(argv: string[] = process.argv.slice(2)): number {
  const target = arg(argv, "target");
  const run = arg(argv, "run");
  const suite = arg(argv, "suite");
  const bad = (m: string): number => {
    console.error(`[ui:source-grant] ${m}`);
    console.error(USAGE);
    console.log(`QALC-SOURCE-GRANT: FAIL ${m}`);
    return 2;
  };
  if (!target) return bad("--target is required");
  if (!run) return bad("--run is required");
  if (!suite || !(CONFIRM_SUITES as readonly string[]).includes(suite)) return bad(`--suite must be one of ${CONFIRM_SUITES.join(" | ")}`);
  const num = (name: string, d: number): number | null => {
    const v = arg(argv, name);
    if (v === null) return d;
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 ? n : null;
  };
  const maxFiles = num("grant-max-files", DEFAULT_GRANT_MAX_FILES);
  const ttlHours = num("grant-ttl-hours", DEFAULT_GRANT_TTL_HOURS);
  if (maxFiles === null || ttlHours === null) return bad("--grant-max-files and --grant-ttl-hours must be positive integers");
  const r = sourceGrant({
    root: arg(argv, "root") ?? process.cwd(),
    run,
    target,
    suite: suite as ConfirmSuite,
    out: arg(argv, "out") ?? undefined,
    maxFiles,
    ttlHours,
  });
  console.log(r.line);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(sourceGrantMain(process.argv.slice(2)));
}
