/**
 * Observed-in-runs facts — shared gap S6 (N14): what earlier QALC runs SAW,
 * fed back into packets as CONTEXT, never as an oracle.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every run learned something the next packet could not know: that a test for
 * this packet last passed on a given day, that an endpoint answered 201 and
 * validated against its contract, that the triager judged a failure a product
 * bug. None of it reached the next packet, so the next designer re-asked.
 *
 * WHY IT IS NEVER AN ORACLE
 * -------------------------
 * A value seen at run time is exactly what the application HAPPENS to do — the
 * characterization test every packet contract forbids. So these facts are
 * printed in §5.7 under a banner that says so, and a designer may use them to
 * decide what to ask, never what to assert.
 *
 * INPUTS (all optional; absence is tolerated everywhere)
 *   <root>/runs/<run>/results.json          ui:unit-run / ui:component-run / ui:run
 *   <qaOut>/runs/<run>/results.json         the same, where a runner wrote under the out dir
 *   <root>/runs/<run>/triage/*.json         the triager's verdicts — schema not fixed; read tolerantly
 *   <root>/runs/<run>/confirm/tally.json    the confirm stage's tally (decision 66); when a run has
 *                                           one, its confirmed LABELS replace that run's triage verdicts
 *
 * Never read: `confirm/code/`, `confirm/grants/`, `issues/`, `jira-drafts/`.
 * These facts reach a designer through §5.7, and those folders hold content
 * derived from application source (gate-policy §5 invariant 10). The tally is
 * designer-readable by contract — it carries verdict labels only.
 *
 * A test is tied to a packet through its file's `qalc-provenance` header; a
 * file that no longer exists falls back to the naming convention
 * (`<id>.staged.ts[x]`, `<id>.test.ts[x]`, `<id>.spec.ts`).
 *
 * OUTPUT
 *   <qaOut>/qa/observed/<id>.json   one per packet id seen in any run
 *
 * Library use — importing this module has NO side effects.
 *
 * CLI:  npx tsx src/observed-facts.ts [--root .] [--out ui-graph-out] [--dirs a,b,c]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parseProvenance } from "./spec-guard.js";

export interface ObservedRun {
  run: string;
  /** ISO date-time from `run.started`, else read off the run directory name; null when neither states one. */
  date: string | null;
  suite: string | null;
  tool: string | null;
  files: string[];
  passed: number;
  failed: number;
  skipped: number;
  total: number;
}

export interface ObservedFacts {
  tool: "qalc:observed-facts";
  packet: string;
  note: string;
  /** Oldest first. */
  runs: ObservedRun[];
  last: ObservedRun | null;
  totals: { runs: number; passed: number; failed: number; skipped: number };
  /** apiId → statuses seen in `qalc-api` annotations (`<apiId>|<status>|schema-ok`). */
  endpoints: Record<string, string[]>;
  /**
   * Verdict → count, per failed test of this packet. From a run's confirm
   * tally when it has one (confirmed labels only), else from its triage files.
   */
  triage: Record<string, number>;
  /** Where the `triage` counts came from. Absent in files written before the confirm stage. */
  verdictsFrom?: ("confirm" | "triage")[];
  /** Result files read, relative to root. */
  sources: string[];
  /** How the test files were tied to this packet. */
  idFrom: ("provenance" | "filename")[];
}

export const OBSERVED_NOTE = "observed in runs — context, NOT an oracle; never assertable";

interface ResultsTest {
  file?: string;
  status?: string;
  annotations?: { type?: string; description?: string }[];
}
interface ResultsFile {
  tool?: string;
  suite?: string;
  run?: { started?: string };
  tests?: ResultsTest[];
}

/** `20260929-1500-…` → `2026-09-29T15:00`. */
function dateFromRunName(name: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:-(\d{2})(\d{2}))?/.exec(name);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}${m[4] ? `T${m[4]}:${m[5]}` : ""}`;
}

/** The packet id a test-file NAME implies, by the staged/promoted naming convention. */
export function idFromFileName(file: string): string | null {
  const b = path.basename(file);
  const m = /^(.+?)\.(?:staged|test|spec)\.(?:tsx?|mts)$/.exec(b);
  return m ? m[1] : null;
}

function listRunDirs(base: string): string[] {
  if (!fs.existsSync(base)) return [];
  try {
    return fs
      .readdirSync(base)
      .filter((d) => {
        try {
          return fs.statSync(path.join(base, d)).isDirectory();
        } catch {
          return false;
        }
      })
      .sort()
      .map((d) => path.join(base, d));
  } catch {
    return [];
  }
}

function readJson(f: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Every packet id → what runs observed for it.
 *
 * `searchDirs` (root-relative) are where a results entry's `file` is looked
 * for when it is not root-relative — Playwright reports paths relative to its
 * `testDir`, so `websm.login.spec.ts` alone must still reach its header.
 */
export function collectObservedFacts(opts: { root: string; qaOut: string; searchDirs?: string[] }): Map<string, ObservedFacts> {
  const root = path.resolve(opts.root);
  const qaOut = path.resolve(opts.qaOut);
  const provCache = new Map<string, { id: string | null; from: "provenance" | "filename" }>();

  const idOf = (file: string): { id: string | null; from: "provenance" | "filename" } => {
    const hit = provCache.get(file);
    if (hit) return hit;
    const candidates = [path.resolve(root, file), ...(opts.searchDirs ?? []).map((d) => path.resolve(root, d, path.basename(file)))];
    let res: { id: string | null; from: "provenance" | "filename" } | null = null;
    for (const c of candidates) {
      try {
        if (!fs.existsSync(c) || !fs.statSync(c).isFile()) continue;
        const p = parseProvenance(fs.readFileSync(c, "utf8"));
        if (p.packet) {
          res = { id: p.packet, from: "provenance" };
          break;
        }
      } catch {
        /* unreadable — try the next candidate */
      }
    }
    res ??= { id: idFromFileName(file), from: "filename" };
    provCache.set(file, res);
    return res;
  };

  const out = new Map<string, ObservedFacts>();
  const get = (id: string): ObservedFacts => {
    let f = out.get(id);
    if (!f) {
      f = {
        tool: "qalc:observed-facts",
        packet: id,
        note: OBSERVED_NOTE,
        runs: [],
        last: null,
        totals: { runs: 0, passed: 0, failed: 0, skipped: 0 },
        endpoints: {},
        triage: {},
        verdictsFrom: [],
        sources: [],
        idFrom: [],
      };
      out.set(id, f);
    }
    return f;
  };

  const runDirs = [...listRunDirs(path.join(root, "runs")), ...listRunDirs(path.join(qaOut, "runs"))];
  const seenDirs = new Set<string>();
  for (const dir of runDirs) {
    const key = path.resolve(dir).toLowerCase();
    if (seenDirs.has(key)) continue;
    seenDirs.add(key);
    const runName = path.basename(dir);
    const rf = path.join(dir, "results.json");
    const results = fs.existsSync(rf) ? (readJson(rf) as ResultsFile | null) : null;
    if (results && Array.isArray(results.tests)) {
      const rel = path.relative(root, rf).replace(/\\/g, "/");
      const perId = new Map<string, ObservedRun>();
      const endpointsPerId = new Map<string, Map<string, Set<string>>>();
      for (const t of results.tests) {
        if (!t || typeof t.file !== "string") continue;
        const { id, from } = idOf(t.file);
        if (!id) continue;
        const f = get(id);
        if (!f.idFrom.includes(from)) f.idFrom.push(from);
        let r = perId.get(id);
        if (!r) {
          r = {
            run: runName,
            date: (typeof results.run?.started === "string" ? results.run.started : null) ?? dateFromRunName(runName),
            suite: typeof results.suite === "string" ? results.suite : null,
            tool: typeof results.tool === "string" ? results.tool : null,
            files: [],
            passed: 0,
            failed: 0,
            skipped: 0,
            total: 0,
          };
          perId.set(id, r);
        }
        if (!r.files.includes(t.file)) r.files.push(t.file);
        r.total++;
        if (t.status === "passed") r.passed++;
        else if (t.status === "failed" || t.status === "timedOut" || t.status === "interrupted") r.failed++;
        else r.skipped++;
        for (const a of t.annotations ?? []) {
          if (a?.type !== "qalc-api" || typeof a.description !== "string") continue;
          const [apiId, status] = a.description.split("|");
          if (!apiId || !status) continue;
          const m = endpointsPerId.get(id) ?? new Map<string, Set<string>>();
          const s = m.get(apiId) ?? new Set<string>();
          s.add(status);
          m.set(apiId, s);
          endpointsPerId.set(id, m);
        }
      }
      for (const [id, r] of perId) {
        const f = get(id);
        r.files.sort();
        f.runs.push(r);
        if (!f.sources.includes(rel)) f.sources.push(rel);
        for (const [apiId, sts] of endpointsPerId.get(id) ?? []) {
          f.endpoints[apiId] = [...new Set([...(f.endpoints[apiId] ?? []), ...sts])].sort();
        }
      }
    }

    // The confirm tally, when this run has one, is the verdict of record: three
    // blind judges counted by script outrank the one triager they may have
    // overruled. Counting both would tally the same failure twice — once as the
    // triager saw it and once as it was confirmed.
    const tallyFile = path.join(dir, "confirm", "tally.json");
    const tally = fs.existsSync(tallyFile) ? (readJson(tallyFile) as { rows?: unknown } | null) : null;
    const confirmed = !!tally && Array.isArray(tally.rows);
    if (confirmed) {
      const rel = path.relative(root, tallyFile).replace(/\\/g, "/");
      for (const r of tally!.rows as Record<string, unknown>[]) {
        if (!r || typeof r !== "object" || typeof r.target !== "string" || !r.target) continue;
        const label = confirmedLabel(r);
        if (!label) continue;
        const f = get(r.target);
        f.triage[label] = (f.triage[label] ?? 0) + 1;
        if (!f.verdictsFrom!.includes("confirm")) f.verdictsFrom!.push("confirm");
        if (!f.sources.includes(rel)) f.sources.push(rel);
      }
    }

    // The triager's output: schema not fixed. Any object carrying a string
    // `verdict` and a file-ish field counts; everything else is ignored.
    const tdir = path.join(dir, "triage");
    if (!confirmed && fs.existsSync(tdir)) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(tdir).filter((x) => x.endsWith(".json")).sort();
      } catch {
        files = [];
      }
      for (const tf of files) {
        const j = readJson(path.join(tdir, tf));
        const visit = (v: unknown, depth: number): void => {
          if (depth > 6 || v === null || typeof v !== "object") return;
          if (Array.isArray(v)) {
            for (const x of v) visit(x, depth + 1);
            return;
          }
          const o = v as Record<string, unknown>;
          const verdict = typeof o.verdict === "string" ? o.verdict : null;
          const file = [o.file, o.spec, o.testFile, o.specFile].find((x): x is string => typeof x === "string") ?? null;
          const packet = typeof o.packet === "string" ? o.packet : null;
          if (verdict && (file || packet)) {
            const id = packet ?? (file ? idOf(file).id : null);
            if (id) {
              const f = get(id);
              f.triage[verdict] = (f.triage[verdict] ?? 0) + 1;
              if (!f.verdictsFrom!.includes("triage")) f.verdictsFrom!.push("triage");
              const rel = path.relative(root, path.join(tdir, tf)).replace(/\\/g, "/");
              if (!f.sources.includes(rel)) f.sources.push(rel);
            }
          }
          for (const x of Object.values(o)) visit(x, depth + 1);
        };
        visit(j, 0);
      }
    }
  }

  for (const f of out.values()) {
    f.runs.sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")) || a.run.localeCompare(b.run));
    f.last = f.runs[f.runs.length - 1] ?? null;
    f.totals = {
      runs: f.runs.length,
      passed: f.runs.reduce((n, r) => n + r.passed, 0),
      failed: f.runs.reduce((n, r) => n + r.failed, 0),
      skipped: f.runs.reduce((n, r) => n + r.skipped, 0),
    };
    f.sources.sort();
    f.idFrom.sort();
    f.verdictsFrom!.sort();
    f.endpoints = Object.fromEntries(Object.entries(f.endpoints).sort((a, b) => a[0].localeCompare(b[0])));
    f.triage = Object.fromEntries(Object.entries(f.triage).sort((a, b) => a[0].localeCompare(b[0])));
  }
  return out;
}

/**
 * A tally row's outcome as the lowercase verdict vocabulary the triager and
 * the ledger use, or null when the row confirms nothing yet. LABELS only —
 * the row's other fields are never copied.
 *
 *  - PENDING, SPLIT, NEEDS_VERIFICATION, and a majority awaiting the
 *    `confirm-dispute` gate: not settled, so not a fact.
 *  - UNMAPPED, QUARANTINED: never judged.
 *  - UNCONFIRMED: budget overflow — the triager's verdict stands for the
 *    ledger, but nobody confirmed it, and this counter says "confirmed".
 *  - KNOWN_ISSUE: the failure matched an issue an earlier run confirmed.
 */
export function confirmedLabel(row: { outcome?: unknown; needs_gate?: unknown }): string | null {
  if (row.needs_gate === true) return null;
  switch (row.outcome) {
    case "PRODUCT_BUG":
    case "KNOWN_ISSUE":
      return "product-bug";
    case "TEST_DEFECT":
      return "test-defect";
    case "ORACLE_DEFECT":
      return "oracle-defect";
    case "ENV_FLAKE":
      return "env-flake";
    default:
      return null;
  }
}

const observedFile = (qaOut: string, id: string): string => path.join(qaOut, "qa", "observed", `${id}.json`);

/** Write one file per packet id. Returns the ids written. */
export function writeObservedFacts(qaOut: string, facts: Map<string, ObservedFacts>): string[] {
  const ids = [...facts.keys()].sort();
  if (!ids.length) return [];
  fs.mkdirSync(path.join(qaOut, "qa", "observed"), { recursive: true });
  for (const id of ids) fs.writeFileSync(observedFile(qaOut, id), JSON.stringify(facts.get(id), null, 2) + "\n", "utf8");
  return ids;
}

export function readObservedFacts(qaOut: string, id: string): ObservedFacts | null {
  const f = observedFile(qaOut, id);
  if (!fs.existsSync(f)) return null;
  const j = readJson(f) as ObservedFacts | null;
  return j && typeof j === "object" && Array.isArray(j.runs) ? j : null;
}

/** Collect, write, and return — what an emitter calls once per run. */
export function refreshObservedFacts(opts: { root: string; qaOut: string; searchDirs?: string[] }): Map<string, ObservedFacts> {
  const facts = collectObservedFacts(opts);
  writeObservedFacts(opts.qaOut, facts);
  return facts;
}

/**
 * The §5.7 block. Deterministic in its input (no clock). Printed only when a
 * facts file exists; the banner is the point — nothing here is assertable.
 */
export function renderObservedBlock(f: ObservedFacts | null | undefined): string[] {
  if (!f || (!f.runs.length && !Object.keys(f.triage).length)) return [];
  const L: string[] = [];
  L.push(
    `### Observed in runs — context, NOT an oracle`,
    ``,
    `> **Never assertable.** These are facts earlier QALC runs SAW while executing this packet's ` +
      `test file (\`qa/observed/${f.packet}.json\`). A value seen at run time is what the application ` +
      `happens to do — asserting it is the characterization test §0 forbids. Use them to decide what ` +
      `to ASK, never what to assert; every assertion still cites §5.4.`,
    ``,
  );
  if (f.last)
    L.push(
      `- **Last run:** \`${f.last.run}\`${f.last.date ? ` (${f.last.date})` : ""}${f.last.suite ? `, suite \`${f.last.suite}\`` : ""} — ` +
        `${f.last.passed} passed, ${f.last.failed} failed, ${f.last.skipped} skipped of ${f.last.total}.`,
    );
  if (f.totals.runs > 1)
    L.push(
      `- **Across ${f.totals.runs} run(s):** ${f.totals.passed} passed, ${f.totals.failed} failed, ${f.totals.skipped} skipped.`,
    );
  const eps = Object.entries(f.endpoints);
  if (eps.length) {
    L.push(`- **Endpoint statuses observed** (\`qalc-api\` annotations — the response validated against its contract):`);
    for (const [id, sts] of eps) L.push(`  - \`${id}\` → ${sts.map((s) => `\`${s}\``).join(", ")}`);
  }
  const tv = Object.entries(f.triage);
  if (tv.length) {
    const from = f.verdictsFrom ?? [];
    const head = !from.includes("confirm")
      ? "**Triage verdicts:**"
      : from.includes("triage")
        ? "**Verdicts** (confirmed by three blind judges where a run had a confirm tally, else the triager's):"
        : "**Confirmed verdicts** (three blind judges, counted by `ui:confirm tally`):";
    L.push(`- ${head} ${tv.map(([v, n]) => `\`${v}\` ×${n}`).join(", ")}.`);
  }
  if (f.idFrom.includes("filename"))
    L.push(`- Some results were tied to this packet by file NAME only — the file was not on disk to read its provenance header.`);
  L.push(``);
  return L;
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const qaOut = path.resolve(root, arg("out", "ui-graph-out")!);
  const dirs = (arg("dirs", "") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const facts = refreshObservedFacts({ root, qaOut, searchDirs: dirs });
  console.log(`[observed-facts] ${facts.size} packet id(s) observed in runs -> ${path.relative(root, path.join(qaOut, "qa", "observed")).replace(/\\/g, "/")}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
