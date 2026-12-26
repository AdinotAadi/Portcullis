/**
 * `ui:karma-run` — the Angular/Karma executor for the `unit` and `component`
 * suites. One Karma target (`qalc-staged`) collects every `*.staged.ts`; the
 * `--suite` flag says which suite the named files are evidence for.
 *
 * The sibling of `vitest-run.ts`, and deliberately its mirror: it writes the
 * **same `results.json` shape**, so `promote.ts`, `report.ts` and the triager
 * consume an Angular run with no change at all. Nothing downstream should be
 * able to tell which engine produced a run.
 *
 * WHY THIS EXISTS RATHER THAN A JEST MIGRATION
 * --------------------------------------------
 * The target app runs Karma 6.4 + Jasmine 3.6 through `ng test`, already wired
 * into its CI. Adding Jest to an Angular 14 repo is a real migration **in the
 * application's repo, not this one** — not QALC's decision to make. So QALC
 * adapts to the runner the app has.
 *
 * WHAT KARMA DOES NOT GIVE US, AND WHAT WE DO ABOUT IT
 * ----------------------------------------------------
 * Karma's default reporters (`progress`, `kjhtml`) are human-readable only.
 * There is no machine-readable per-test result with failure text, which is
 * exactly what the triager needs. So a run requires `karma-junit-reporter`,
 * and this module parses its XML into the normalised shape.
 *
 * THREE BEHAVIOURS COPIED FROM `vitest-run.ts`, EACH LEARNED FROM A REAL DEFECT
 * ----------------------------------------------------------------------------
 *  1. `results.json` is written in a `finally`. Every early return still emits
 *     a complete file, because a run that bailed is still a run the report has
 *     to describe.
 *  2. A requested file that produced ZERO tests is a FAILURE, not a clean pass
 *     (BLOCKERS N20). Karma's quietest failure is a spec that never loaded —
 *     the `require.context` regex did not match it, or it threw at import. The
 *     run then exits green having tested nothing, which is indistinguishable
 *     from success unless someone says so.
 *  3. `retries: 0`, always. A retried pass is not evidence.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { parseJUnitXml, type VitestRunResults } from "./karma-run.js";
 *
 * CLI use:
 *
 *   npx tsx karma-run.ts --root <app-root> --suite unit|component \
 *                        --specs a.staged.ts b.staged.ts --out <dir>
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import type {
  NormalizedError,
  NormalizedTest,
  TestStatus,
  VitestRunResults,
} from "./vitest-run.js";
import { formatFinding, runPreExecGuards, type GuardFinding } from "./spec-guard.js";
import { testFileHashes } from "./provenance.js";
import { inspectKarmaLauncher, inspectKarmaProxy, karmaBrowserOf, parseApiAuth, type SessionBrokerAuth } from "./api-auth.js";

const VERSION = "0.1";
const MAX_ERROR_MESSAGE = 2000;
const MAX_STACK_LINES = 6;
const MAX_STACK_CHARS = 1000;

const truncate = (s: string, n: number): string =>
  s.length <= n ? s : s.slice(0, n) + `… [truncated, ${s.length - n} more chars]`;

/** Strip ANSI. Karma colourises even through a reporter. */
const clean = (s: string): string =>
  s.replace(/\u001B\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");

const relFile = (root: string, f: string): string => {
  const r = path.relative(root, path.resolve(root, f)).replace(/\\/g, "/");
  return r.startsWith("..") ? f.replace(/\\/g, "/") : r;
};

// ===========================================================================
// JUnit XML -> normalised tests
// ===========================================================================

/** Decode the five XML entities a JUnit reporter emits. Order matters: `&amp;` last. */
function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#10;/g, "\n")
    .replace(/&#13;/g, "\r")
    .replace(/&#9;/g, "\t")
    .replace(/&amp;/g, "&");
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : null;
};

/**
 * Split a Jasmine failure blob into `{ message, stack }`.
 *
 * Jasmine puts the message on the first line and the stack after it, the same
 * shape `splitFailure` handles for vitest — so the triager sees one format
 * whichever engine ran.
 */
function splitFailure(raw: string): NormalizedError {
  const text = clean(raw).trim();
  if (!text) return { message: "(no failure message)", stack: null };
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^\s+at\s/.test(l));
  if (at <= 0)
    return { message: truncate(text, MAX_ERROR_MESSAGE), stack: null };
  return {
    message: truncate(lines.slice(0, at).join("\n").trim(), MAX_ERROR_MESSAGE),
    stack: truncate(lines.slice(at, at + MAX_STACK_LINES).join("\n"), MAX_STACK_CHARS),
  };
}

/**
 * Parse `karma-junit-reporter` output into normalised tests.
 *
 * Exported and pure so it can be tested without a browser, a Karma install or
 * a filesystem — the same reason `normalizeVitestReport` is exported.
 *
 * **The `file` problem, stated because it is the one real weakness here.**
 * JUnit XML has no file attribute: a `<testcase>` carries `classname` (the
 * Jasmine `describe` chain) and `name`, and nothing else. Karma cannot tell us
 * which file a spec came from. So `file` is resolved by matching the
 * describe-chain against the requested spec paths, and any test that matches
 * none is attributed to `unresolvedFile`. That is a deliberate approximation
 * and it is visible in the output rather than hidden.
 */
/**
 * A readable title from karma-junit-reporter's two overlapping fields.
 *
 * The reporter writes `classname` as the describe chain AND `name` as the
 * full spec name, which already contains that chain — so the obvious
 * `classname + " > " + name` prints every describe twice. Harmless until the
 * staged entry began wrapping each module in a `describe` named for its own
 * path (so attribution could be a fact rather than an inference), at which
 * point every row carried a 180-character path twice:
 *
 *   ./…orchestration.service.staged.ts OrchestrationService > ./…orchestration.service.staged.ts
 *   OrchestrationService issues GET to smOrchestrationApi/api/Orchestration/GetFilterData
 *
 * The path is already in `file` on the same row, and a title nobody can read
 * is a title nobody reads — including whoever is triaging the failure it
 * describes. So: drop the path wrapper, and drop the chain from `name` when
 * `name` already starts with it.
 */
export function testTitle(classname: string, name: string): string {
  const short = name.startsWith(classname) ? name.slice(classname.length).trim() : name;
  const chain = classname.replace(/^\.?\/?\S*\.staged\.tsx?\s*/, "").trim();
  return [chain, short].filter(Boolean).join(" > ");
}

export function parseJUnitXml(
  xml: string,
  opts: { root: string; requested: string[] },
): { tests: NormalizedTest[]; suiteErrors: NormalizedError[] } {
  const tests: NormalizedTest[] = [];
  const suiteErrors: NormalizedError[] = [];

  /**
   * Guess which requested file a describe-chain belongs to.
   *
   * Matching is **bidirectional**, and that is not a nicety. A QALC staged file
   * is named for its packet id — `websm.src.ArconSMApp.modules.orchestration.
   * orchestration.service.staged.ts` — while its top-level `describe` is the
   * exported symbol, `OrchestrationService`. Neither string contains the other,
   * so a one-way `classname.includes(basename)` test attributes every test to
   * nothing, `specsExecuted` comes back empty, and the zero-tests guard then
   * fires a FALSE alarm on a run where all 40 tests passed.
   *
   * So compare each dotted tail of the file id against the describe chain, in
   * both directions, and take the longest agreement.
   */
  const fileFor = (classname: string): string => {
    const norm = (s: string) => s.replace(/[^a-z0-9]/gi, "").toLowerCase();
    const hay = norm(classname);
    if (!hay) return "unresolvedFile";

    // EXACT first. `src/test-qalc.ts` wraps each module it loads in a
    // `describe` named for that module’s own path, so the full staged
    // basename is present verbatim in the describe chain of every test it
    // registers. When it is there, attribution is a fact and no inference
    // is needed — which matters, because the fuzzy pass below collapsed two
    // real files onto one on a live run and wrote a wrong `file` on 28 rows.
    for (const f of opts.requested) {
      const base = path.basename(f);
      if (classname.includes(base)) return relFile(opts.root, f);
    }

    // Fuzzy fallback, for a spec written before that wrapper existed or run
    // through a bare `ng test`. Best effort, and the caller treats it as such.

    let best: { file: string; len: number } | null = null;
    for (const f of opts.requested) {
      const id = path.basename(f).replace(/\.staged\.tsx?$/, "");
      // `a.b.c.d` -> ["a.b.c.d", "b.c.d", "c.d", "d"]: the whole id down to its
      // last segment, so a describe naming only the class still matches.
      const parts = id.split(".");
      for (let i = 0; i < parts.length; i++) {
        const cand = norm(parts.slice(i).join(""));
        if (cand.length < 4) continue; // "api", "ts" — too short to mean anything
        if (!(hay.includes(cand) || cand.includes(hay))) continue;
        const len = Math.min(cand.length, hay.length);
        if (!best || len > best.len) best = { file: relFile(opts.root, f), len };
      }
    }
    return best ? best.file : "unresolvedFile";
  };

  // Suite-level <error> with no testcases — a file that failed to load.
  for (const m of xml.matchAll(/<testsuite\b((?:[^>"]|"[^"]*")*?)>([\s\S]*?)<\/testsuite>/g)) {
    const [, head, body] = m;
    if (/<testcase\b/.test(body)) {
      // The suite header is Karma's own count; the testcases are what the
      // reporter managed to write. They disagree when an error escapes a spec
      // (karma-jasmine reports it as "An error was thrown in afterAll") and the
      // browser run ends early: the header still counts every defined `it`,
      // and the ones that never ran simply have no testcase. Totals built from
      // the testcases alone then read as a clean, smaller run — a live run lost
      // 4 of 35 tests that way with `errors: []` in results.json.
      const name = attr(head, "name") ?? "(unnamed suite)";
      const declared = Number(attr(head, "tests") ?? NaN);
      const emitted = (body.match(/<testcase\b/g) ?? []).length;
      // Both suite-level notes below are `fatal` (decision 66). The run ended
      // early or was tainted by an error outside any test, so the testcases
      // that DID report are not known to be a trustworthy subset — when unsure,
      // the contract says fatal.
      if (Number.isFinite(declared) && declared > emitted)
        suiteErrors.push({
          message: truncate(
            `${name}: Karma counted ${declared} test(s) but only ${emitted} have a result. ` +
              `${declared - emitted} test(s) never reported — treat them as NOT EXECUTED, never as passed.`,
            MAX_ERROR_MESSAGE,
          ),
          stack: null,
          kind: "fatal",
        });
      const out = /<system-out>([\s\S]*?)<\/system-out>/.exec(body)?.[1] ?? "";
      const browserErrors = Number(attr(head, "errors") ?? 0);
      const afterAll = /An error was thrown in afterAll[\s\S]*?(?=\n\s*at\s|\n,|$)/.exec(unescapeXml(out));
      if (browserErrors > 0 || afterAll)
        suiteErrors.push({
          message: truncate(
            `${name}: ${browserErrors || 1} browser-level error(s) outside any test` +
              (afterAll ? ` — ${afterAll[0].replace(/\s+/g, " ").trim()}` : "") +
              `. An error that escapes a spec can end the run early and taint the results.`,
            MAX_ERROR_MESSAGE,
          ),
          stack: null,
          kind: "fatal",
        });
      continue;
    }
    const err = /<error\b[^>]*message="([^"]*)"/.exec(body);
    const name = attr(head, "name") ?? "(unnamed suite)";
    if (err)
      suiteErrors.push({
        message: truncate(`${name} failed to load: ${unescapeXml(err[1])}`, MAX_ERROR_MESSAGE),
        stack: null,
        kind: "fatal", // a collection failure (decision 66)
      });
  }

  for (const m of xml.matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const head = m[1];
    const body = m[3] ?? "";
    const classname = attr(head, "classname") ?? "";
    const name = attr(head, "name") ?? "(unnamed)";
    const timeAttr = attr(head, "time");

    let status: TestStatus = "passed";
    const errors: NormalizedError[] = [];
    if (/<skipped\b/.test(body)) status = "skipped";
    for (const f of body.matchAll(/<(failure|error)\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/\1>)/g)) {
      status = "failed";
      const msgAttr = attr(f[2], "message") ?? "";
      const inner = unescapeXml(f[3] ?? "");
      errors.push(splitFailure([msgAttr, inner].filter(Boolean).join("\n")));
    }

    tests.push({
      file: fileFor(classname),
      // " > "-joined, matching vitest-run and run.ts, so the triager sees one shape.
      title: testTitle(classname, name),
      status,
      durationMs: timeAttr ? Math.round(parseFloat(timeAttr) * 1000) : 0,
      errors,
      retries: 0,
      projectName: null,
    });
  }

  return { tests, suiteErrors };
}

/**
 * Karma's quietest failure: the staged entry's `require.context` regex did
 * not match a file, or it threw at import and the bundle carried on. The
 * run then exits green having tested nothing — which reads as success
 * unless it is said out loud. This is N20 in Karma's clothing, and it is
 * not hypothetical: `websm_ui`'s own `ng test` reports `TOTAL: 0 SUCCESS`
 * with exit 0 because `src/test.ts` dies on `Zone is not defined`.
 *
 * TWO tiers, because the evidence behind them is not equally strong.
 *
 * `file` is INFERRED from the JUnit `classname` — the XML carries no file
 * attribute — so a per-file claim is only as good as that inference. A
 * heuristic that can be wrong must not drive a hard guard: on the first
 * live Angular run, attribution failed and the per-file guard then reported
 * "2 files produced NO tests" about a run in which all 40 passed.
 *
 * So: zero tests overall is asserted flatly, because it needs no
 * inference. A per-file gap is asserted ONLY when every test was
 * confidently attributed; otherwise the attribution limit is reported
 * instead, and no claim is made about which file is missing.
 *
 * The two tiers also differ in `kind` (decision 66). Zero tests, or a named
 * file that collected nothing, is `fatal` — a collection failure the per-test
 * results cannot speak to. The attribution limit is `non-fatal`: pass/fail
 * counts are exact, only the per-file mapping is in doubt, and Prep maps such
 * tests itself (requested file, else the staged basename, else `unmapped`).
 *
 * Pure and exported so the classification is testable without Karma.
 */
export function collectionGapErrors(opts: {
  root: string;
  /** Requested files that exist on disk, as given on `--specs`. */
  present: string[];
  tests: NormalizedTest[];
  /** Attributed files that produced tests — `unresolvedFile` already excluded. */
  specsExecuted: string[];
  reporterParsed: boolean;
  exitCode: number | null;
}): NormalizedError[] {
  const { root, present, tests, specsExecuted, reporterParsed, exitCode } = opts;
  /**
   * Attribution is trustworthy only when every test landed on a file AND the
   * files it landed on are as many as were asked for.
   *
   * "No unresolved" is not sufficient: two describes can both match the same
   * requested file and collapse onto it, leaving the other looking empty.
   * That happened on the first live run — `OrchestrationService` and
   * `ReportHttpService` both matched on the shared tail `service`, and the
   * per-file guard then reported a file as untested in a run where all 40
   * tests passed. A count check catches the collapse that a null check cannot.
   */
  const attributionComplete =
    reporterParsed &&
    !tests.some((t) => t.file === "unresolvedFile") &&
    specsExecuted.length === present.length;

  if (reporterParsed && tests.length === 0)
    return [
      {
        message:
          `The run collected ZERO tests from ${present.length} requested file(s) and still exited ${exitCode}. ` +
          `Karma collects through \`require.context\` in the configuration's \`main\` entry, not from a filename ` +
          `filter, so nothing matching means nothing runs — and the run reports success. Check that the entry ` +
          `loads (a polyfill or import error there collects nothing at all), that the files end \`.staged.ts\`, ` +
          `and that they sit under the entry's context root.`,
        stack: null,
        kind: "fatal",
      },
    ];
  if (attributionComplete) {
    const collectedNothing = present
      .map((s) => relFile(root, s))
      .filter((f) => !specsExecuted.includes(f));
    return collectedNothing.length
      ? [
          {
            message:
              `${collectedNothing.length} requested file(s) exist but produced NO tests: ${collectedNothing.join(", ")}. ` +
              `Every other requested file was accounted for, so this is a real gap rather than an attribution artefact. ` +
              `Check that the file ends \`.staged.ts\`, sits under the entry's context root, and did not throw at import.`,
            stack: null,
            kind: "fatal",
          },
        ]
      : [];
  }
  if (tests.length) {
    const unresolved = tests.filter((t) => t.file === "unresolvedFile").length;
    return [
      {
        message:
          `No per-file coverage claim is made for this run: ` +
          (unresolved
            ? `${unresolved} of ${tests.length} test(s) could not be attributed to a requested file`
            : `${tests.length} test(s) were attributed to only ${specsExecuted.length} of ${present.length} requested file(s), which means the inference collapsed two files onto one`) +
          `. JUnit XML carries no file attribute; a test's file is inferred from its \`describe\` chain, and a ` +
          `\`describe\` named for the exported symbol rather than the module defeats that inference. ` +
          `**The pass/fail counts above are unaffected and are exact.**`,
        stack: null,
        kind: "non-fatal",
      },
    ];
  }
  return [];
}

const totalsOf = (tests: NormalizedTest[]) => ({
  tests: tests.length,
  passed: tests.filter((t) => t.status === "passed").length,
  failed: tests.filter((t) => t.status === "failed").length,
  skipped: tests.filter((t) => t.status === "skipped").length,
});

// ===========================================================================
// CLI
// ===========================================================================

const arg = (name: string, dflt: string | null): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : dflt;
};

const listArg = (name: string): string[] => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return [];
  const out: string[] = [];
  for (let j = i + 1; j < process.argv.length; j++) {
    if (process.argv[j].startsWith("--")) break;
    out.push(process.argv[j]);
  }
  return out;
};

/** The app's `api-auth` when it is session-broker, else null (bearer, or no config found). */
export async function sessionBrokerAuthFor(
  root: string,
  app: string | null,
  config: string | null,
): Promise<{ app: string; configPath: string; auth: SessionBrokerAuth } | null> {
  const found = await appNodeFor(root, app, config);
  if (!found) return null;
  const auth = parseApiAuth(found.node);
  return "error" in auth || auth.mode !== "session-broker" ? null : { app: found.app, configPath: found.configPath, auth };
}

/**
 * The browser `ng test` launches for a suite: the `karma-browser` of the app's
 * `component:` / `unit:` block, else `ChromeHeadless`. No config found reads as
 * "not configured", the same as an absent key.
 */
export async function karmaBrowserFor(
  root: string,
  app: string | null,
  config: string | null,
  suite: "unit" | "component",
): Promise<{ browser: string; configured: boolean } | { error: string }> {
  const found = await appNodeFor(root, app, config);
  const node = found?.node as Record<string, unknown> | undefined;
  return karmaBrowserOf(node?.[suite]);
}

/** The app's raw config node: `--app`, else the entry whose root is this run's root. */
async function appNodeFor(
  root: string,
  app: string | null,
  config: string | null,
): Promise<{ app: string; configPath: string; node: unknown } | null> {
  const { parseYaml, resolveApp, appNodeOf, defaultConfigCandidates } = await import("./preflight.js");
  const candidates = config ? [path.resolve(config)] : defaultConfigCandidates(root);
  const configPath = candidates.find((c) => fs.existsSync(c));
  if (!configPath) return null;
  let cfg: ReturnType<typeof parseYaml>;
  try {
    cfg = parseYaml(fs.readFileSync(configPath, "utf8"), configPath);
  } catch {
    return null;
  }
  let name = app;
  if (!name) {
    // No --app: the config entry whose root is this run's root.
    const apps = (cfg as Record<string, unknown> | null)?.["apps"] as Record<string, { root?: unknown }> | undefined;
    const norm = (p: string) => path.resolve(p).toLowerCase();
    name =
      Object.entries(apps ?? {}).find(([, n]) => typeof n?.root === "string" && norm(n.root) === norm(root))?.[0] ??
      null;
  }
  if (!name) return null;
  const resolved = resolveApp(cfg, name);
  if ("error" in resolved) return null;
  return { app: resolved.name, configPath, node: appNodeOf(cfg, resolved.name) };
}

/** `ng test` as a child process, asynchronously, so an in-process broker keeps serving while it runs. */
function runNg(
  bin: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const MAX = 64 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, shell: process.platform === "win32" });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => {
      if (stdout.length < MAX) stdout += c;
    });
    child.stderr?.on("data", (c: string) => {
      if (stderr.length < MAX) stderr += c;
    });
    child.on("error", (e) => resolve({ status: null, stdout, stderr: stderr + String(e) }));
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
  });
}

async function main(): Promise<number> {
  const root = path.resolve(arg("root", process.cwd())!);
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const configuration = arg("configuration", "qalc-staged")!;
  const suiteArg = arg("suite", "unit");
  if (suiteArg !== "unit" && suiteArg !== "component") {
    console.error(`[ui:karma-run] --suite ${suiteArg} is not a Karma suite (unit | component).`);
    return 2;
  }
  const suite: "unit" | "component" = suiteArg;
  const requested = listArg("specs");
  const started = new Date().toISOString();
  const t0 = Date.now();

  let tests: NormalizedTest[] = [];
  // Every run-level error carries a `kind` (decision 66). All are `fatal` —
  // the run never started, never reported, or collected nothing — except the
  // attribution-limit note from `collectionGapErrors`, which is `non-fatal`.
  // A `--browser` override is a deviation and lives in `deviations`, not here.
  const runErrors: NormalizedError[] = [];
  let exitCode: number | null = null;
  let command = "";
  let reporterParsed = false;
  let present: string[] = [];
  let missingSpecs: string[] = [];
  let guards: GuardFinding[] = [];
  const deviations: string[] = [];
  const live = process.argv.includes("--live") && suite === "component";
  let broker: { stop(): Promise<void> } | null = null;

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

    const directories = requested.filter((s) => {
      try {
        return fs.statSync(path.resolve(root, s)).isDirectory();
      } catch {
        return false;
      }
    });
    if (directories.length) {
      runErrors.push({
        message: `--specs must name files, not directories: ${directories.join(", ")}.`,
        stack: null,
        kind: "fatal",
      });
      return 2;
    }

    present = requested.filter((s) => fs.existsSync(path.resolve(root, s)));
    missingSpecs = requested.filter((s) => !fs.existsSync(path.resolve(root, s)));

    // Karma has no positional spec filter: scope comes from the staged
    // entry’s `require.context` regex, so the runner collects every staged
    // file whatever `--specs` says. That means a mistyped or mis-delimited
    // spec list does not fail — it runs a DIFFERENT set and reports green.
    // Observed for real: one comma-joined argument resolved to a single
    // non-existent path, every requested file was missing, and the run still
    // exited 0 over 40 tests nobody had asked for. If nothing that was asked
    // for exists, the scope is not narrower than requested — it is unrelated
    // to it, and no result from it can be attributed to anything.
    if (present.length === 0 && missingSpecs.length > 0) {
      runErrors.push({
        message:
          `None of the ${missingSpecs.length} requested spec file(s) exist under ${root}: ` +
          `${missingSpecs.join(", ")}. Karma would still collect every staged file and exit 0, ` +
          `so this is failed rather than run. Note --specs takes SPACE-separated paths, not a comma-joined list.`,
        stack: null,
        kind: "fatal",
      });
      return 2;
    }

    // Pre-execution guard (S3/S4/S5) — provenance, packet/contract hashes,
    // open-question count, assertion lint. Same module the vitest runner uses.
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

    // Karma has no positional filter. Scope is enforced by the staged entry's
    // require.context regex (only `*.staged.ts` is collected) plus the
    // post-run `unexpectedFiles` check below — the same belt-and-braces
    // vitest-run.ts uses, because there too the positional args are filters.
    const reportDir = path.join(outDir, "karma");
    fs.mkdirSync(reportDir, { recursive: true });
    const xmlPath = path.join(reportDir, "results.xml");
    try {
      fs.rmSync(xmlPath, { force: true });
    } catch {
      /* a stale report that cannot be removed is caught by the parse below */
    }

    const ngBin = path.join(
      root,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "ng.cmd" : "ng",
    );
    if (!fs.existsSync(ngBin)) {
      runErrors.push({
        message: `no Angular CLI at node_modules/.bin — this suite runs on the app's own \`ng\` (decision 36); install it here`,
        stack: null,
        kind: "fatal",
      });
      return 2;
    }

    // The browser comes from the suite's optional `karma-browser` (default
    // ChromeHeadless). A custom launcher — e.g. a 1920×1080 one for a layout
    // whose stylesheet hides content below 1200 px — lives in the app's karma
    // config, so a missing declaration is a handover WARN, as for `proxies`.
    // `--browser <name>` overrides the configured launcher for this run only — e.g. plain
    // ChromeHeadless while the custom launcher's handover is still pending. It is recorded
    // in `run.deviations` (and `run.command`), so the evidence says which browser produced
    // it and that it was not the configured one.
    const browserOverride = arg("browser", null);
    const configured = await karmaBrowserFor(root, arg("app", null), arg("config", null), suite);
    const kb = browserOverride ? { browser: browserOverride, configured: false } : configured;
    if ("error" in kb) {
      runErrors.push({ message: `config ${suite}.${kb.error}`, stack: null, kind: "fatal" });
      return 2;
    }
    if (browserOverride) {
      const was = "error" in configured ? "an unreadable `karma-browser`" : `\`${configured.browser}\``;
      const why = `--browser ${browserOverride} overrode the suite's configured browser ${was} for this run`;
      deviations.push(why);
      console.error(`[ui:karma-run] WARN: ${why}; the run's evidence records it as a deviation.`);
    }
    if (kb.configured) {
      const l = inspectKarmaLauncher(root, configuration, kb.browser);
      if (!l.ok)
        console.error(`[ui:karma-run] WARN: ${l.detail}. Karma cannot launch it until the app adds (handover):\n${l.snippet}`);
    }

    const args = [
      "test",
      `--configuration=${configuration}`,
      "--watch=false",
      `--browsers=${kb.browser}`,
      "--progress=false",
      "--reporters=junit",
    ];
    command = `${path.basename(ngBin)} ${args.join(" ")}`;

    // Live mode against a cookie-session + app-minted-header API: Karma's
    // `proxies` route the API prefix to a local session broker, which must be
    // up for the whole `ng test` and is stopped in `finally`, pass or fail.
    if (live) {
      const sb = await sessionBrokerAuthFor(root, arg("app", null), arg("config", null));
      if (!sb)
        console.log(
          "[ui:karma-run] live: no session-broker `api-auth` resolved for this root (a bearer app, or no config found — pass --config <qa-pipeline.config.yaml> [--app <name>])",
        );
      if (sb) {
        const k = inspectKarmaProxy(root, configuration, sb.auth.apiPrefix, sb.auth.port);
        if (!k.ok)
          console.error(
            `[ui:karma-run] WARN: ${k.detail}. Live calls cannot reach the broker until the app adds (handover):\n${k.snippet}`,
          );
        const { startSessionBroker } = await import("./session-broker.js");
        try {
          broker = await startSessionBroker({
            root,
            config: sb.configPath,
            app: sb.app,
            insecure: process.argv.includes("--insecure"),
            log: (l) => console.log(l),
          });
        } catch (e) {
          runErrors.push({
            message: `session broker did not start, so no live call could authenticate: ${(e as Error).message}`,
            stack: null,
            kind: "fatal",
          });
          return 2;
        }
      }
    }

    const proc = await runNg(ngBin, args, {
      cwd: root,
      env: { ...process.env, QALC_JUNIT_DIR: reportDir },
    });
    exitCode = proc.status;

    const xmlFile = fs.existsSync(xmlPath)
      ? xmlPath
      : (() => {
          // karma-junit-reporter's `outputDir`/`outputFile` naming varies by
          // version; take the newest .xml under the report dir rather than
          // assuming one filename.
          try {
            const cands = fs
              .readdirSync(reportDir)
              .filter((f) => f.endsWith(".xml"))
              .map((f) => path.join(reportDir, f))
              .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
            return cands[0] ?? null;
          } catch {
            return null;
          }
        })();

    if (!xmlFile) {
      const tail = clean(`${proc.stdout ?? ""}\n${proc.stderr ?? ""}`).trim().split("\n").slice(-25).join("\n");
      runErrors.push({
        message: truncate(
          `Karma emitted no JUnit XML under ${path.relative(root, reportDir)}. Exit ${exitCode}. ` +
            `Ensure \`karma-junit-reporter\` is installed and listed in karma.conf.js plugins. Output tail:\n${tail}`,
          MAX_ERROR_MESSAGE,
        ),
        stack: null,
        kind: "fatal",
      });
      return exitCode ?? 1;
    }

    const parsed = parseJUnitXml(fs.readFileSync(xmlFile, "utf8"), { root, requested: present });
    tests = parsed.tests;
    runErrors.push(...parsed.suiteErrors);
    reporterParsed = true;
    return exitCode ?? 0;
  } finally {
    if (broker) await broker.stop().catch(() => {});
    const specsExecuted = [...new Set(tests.map((t) => t.file))].filter(
      (f) => f !== "unresolvedFile",
    );
    const requestedNorm = new Set(present.map((s) => relFile(root, s)));
    const unexpectedFiles = specsExecuted.filter((f) => !requestedNorm.has(f));

    runErrors.push(...collectionGapErrors({ root, present, tests, specsExecuted, reporterParsed, exitCode }));

    const results: VitestRunResults = {
      // Same Karma target serves both jsdom-grade suites on Angular; the
      // result must still say which suite it is evidence FOR, or a component
      // run is filed under unit coverage (C19).
      tool: suite === "component" ? "ui:component-run" : "ui:unit-run",
      suite,
      // Live mode (decision 64). In a real Chrome the QA API is reached through
      // the app's karma.conf `proxies` (an app-repo change — handover), and the
      // browser enforces CORS, so the flag records the evidence class; it cannot
      // inject a URL into the page. For an `api-auth.mode: session-broker` app
      // the proxies target the local `ui:session-broker`, started above.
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
        ...(deviations.length ? { deviations } : {}),
      },
      totals: totalsOf(tests),
      tests,
    };

    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 2) + "\n", "utf8");

    const t = results.totals;
    console.log(
      `[ui:karma-run] ${t.passed}/${t.tests} passed · ${t.failed} failed · ${t.skipped} skipped · ${results.run.wallMs}ms`,
    );
    for (const g of guards.filter((x) => x.severity === "warn")) console.log(`[ui:karma-run] ${formatFinding(g)}`);
    for (const e of runErrors) console.error(`[ui:karma-run] error: ${e.message}`);
    if (missingSpecs.length)
      console.error(`[ui:karma-run] MISSING (requested, not on disk): ${missingSpecs.join(", ")}`);
    if (unexpectedFiles.length)
      console.error(
        `[ui:karma-run] UNEXPECTED (ran but not requested — scope violated): ${unexpectedFiles.join(", ")}`,
      );
    console.log(`[ui:karma-run] wrote ${path.relative(root, path.join(outDir, "results.json"))}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().then((code) => process.exit(code));
}
