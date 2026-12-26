/**
 * Playwright fixture that records which UI elements a test actually touched.
 *
 * Import `test` from here instead of `@playwright/test` and tracing is
 * automatic — no per-test code. Each test writes one JSONL file to
 * `ui-trace/`, which `scripts/ui-graph/coverage.ts` joins against the UI graph.
 *
 *   import { test, expect } from '../fixtures/trace';
 *
 * Guarantees:
 *  - The recorder script is resolved relative to THIS file (works from both the
 *    kit's `templates/` layout and the installed `client/e2e/fixtures/` layout).
 *    If it cannot be found, the fixture THROWS listing every path it tried —
 *    tracing never silently no-ops.
 *  - Contexts created inside tests via `browser.newContext()` (multi-role /
 *    RBAC patterns) are instrumented and drained too, not just the
 *    fixture-provided `context`. `browser.newPage()` is covered as well
 *    (it routes through `newContext`).
 *  - Every context is drained BEFORE it closes: `context.close()` is patched to
 *    harvest the trace buffer first, and anything still open is drained in
 *    teardown. A context or page the test already closed is skipped gracefully.
 *  - Trace filenames are collision-free across projects, parallel workers,
 *    shards, retries and repeat-each runs; an existing file gets a numeric
 *    suffix instead of being overwritten.
 *  - Rows are deduped (sessionStorage/window.name mirrors, multiple pages of
 *    one context) before writing.
 *
 * Set `UI_TRACE=0` to disable (e.g. for a quick local debug run) — disabling
 * never throws. `UI_TRACE_DIR` overrides the output directory.
 */

import { test as base, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page, TestInfo } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const TRACE_DIR = process.env.UI_TRACE_DIR ?? "ui-trace";
const ENABLED = process.env.UI_TRACE !== "0";

interface TraceEntry {
  kind: string;
  [k: string]: unknown;
}

// ---------------------------------------------------------------------------
// R6 — recorder resolution: relative to this file, loud failure when missing.
// ---------------------------------------------------------------------------

/**
 * Directory of this fixture file.
 *
 * Playwright compiles the specs and fixtures of a project WITHOUT
 * `"type": "module"` to CommonJS, where a literal `import.meta` is a
 * SyntaxError at load, even in a branch that never runs (seen on an Angular
 * app, where every spec failed to load). Under CommonJS `__dirname` always
 * exists. Under native ESM it does not, and `import.meta.url` is read through
 * an indirect eval, falling back to the working directory.
 */
function fixtureDir(): string {
  if (typeof __dirname !== "undefined") return __dirname;
  // `import.meta` is a SYNTAX error in a CommonJS module, and the guard
  // above cannot protect against it: the file never parses, so no runtime
  // check is ever reached. An app without `"type": "module"` got
  // `SyntaxError: Cannot use 'import.meta' outside a module` and recorded no
  // traces at all. Indirect eval keeps the token out of the CJS parser's
  // view, so the guard above can do its job.
  //
  // Eval'd code is parsed as a Script, where `import.meta` can still be
  // rejected, so a failure falls back to the working directory (Playwright
  // runs from the project root); resolveRecorder() already probes the
  // cwd-relative install path, so the recorder is still found.
  try {
    const metaUrl = (0, eval)("import.meta.url") as string;
    return path.dirname(fileURLToPath(metaUrl));
  } catch {
    return process.cwd();
  }
}

let cachedRecorderPath: string | null = null;

/**
 * Probe the known layouts from this file's own directory:
 *  - kit template:   templates/trace.fixture.ts  →  ../src/tracer/recorder.js
 *  - installed app:  client/e2e/fixtures/trace.ts → ../../../scripts/ui-graph/tracer/recorder.js
 *  - legacy fallback: cwd-relative (Playwright runs from the project root)
 * Throws with every tried path when none exists — never a silent no-op.
 */
function resolveRecorder(): string {
  if (cachedRecorderPath) return cachedRecorderPath;
  const dir = fixtureDir();
  const tried = [
    ...new Set([
      path.resolve(dir, "../src/tracer/recorder.js"),
      path.resolve(dir, "../../../scripts/ui-graph/tracer/recorder.js"),
      path.resolve(process.cwd(), "scripts/ui-graph/tracer/recorder.js"),
    ]),
  ];
  for (const candidate of tried) {
    if (fs.existsSync(candidate)) {
      cachedRecorderPath = candidate;
      return candidate;
    }
  }
  throw new Error(
    [
      "ui-graph trace fixture: recorder script not found — runtime coverage would be silently lost.",
      "Tried:",
      ...tried.map((p) => `  - ${p}`),
      "Install the tracer at scripts/ui-graph/tracer/recorder.js (kit: src/tracer/recorder.js),",
      "or set UI_TRACE=0 to run without tracing.",
    ].join("\n"),
  );
}

// ---------------------------------------------------------------------------
// Per-worker state. Each Playwright worker is its own process and runs tests
// serially, so module-level state is scoped to "the current test of this
// worker". `trackedContexts`/`harvestedRows` are reset after every test.
// ---------------------------------------------------------------------------

/** Contexts that already carry the init script + close patch (never re-patch). */
const instrumented = new WeakSet<BrowserContext>();
/** Contexts whose buffer was already flushed to a file; a later close() must not re-harvest into the next test. */
const flushed = new WeakSet<BrowserContext>();
/** Contexts to drain at the end of the current test. */
let trackedContexts = new Set<BrowserContext>();
/** Rows recovered from contexts the test closed itself (harvested in the close patch). */
let harvestedRows: TraceEntry[] = [];

/** Pull the recorder buffer out of every still-open page of a context. */
async function drainContext(context: BrowserContext): Promise<TraceEntry[]> {
  const rows: TraceEntry[] = [];
  let pages: Page[] = [];
  try {
    pages = context.pages();
  } catch {
    return rows; // context already gone — nothing left to drain
  }
  for (const page of pages) {
    if (page.isClosed()) continue;
    // G39 — every FRAME, not only the main one. The recorder is an init
    // script, so it runs in each iframe too; draining only `page` lost every
    // interaction inside an embedded form (e-sign, payment, captcha). A
    // cross-origin frame Playwright cannot evaluate in is skipped, stated by
    // absence — the same as a crashed page.
    for (const frame of page.frames()) {
      try {
        const raw = await frame.evaluate(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          () => (window as any).__uiTraceDump?.() ?? "[]",
        );
        rows.push(...(JSON.parse(raw) as TraceEntry[]));
      } catch {
        // A navigated-away, crashed or just-closed frame loses its buffer;
        // the rest still count. Never let one frame break the teardown.
      }
    }
  }
  return rows;
}

/**
 * R7 + drain guarantee — inject the recorder and patch `close()` so the buffer
 * is harvested BEFORE the context (and its pages) disappear. Applied to the
 * fixture-provided context and to every context a test creates itself.
 */
async function instrumentContext(context: BrowserContext): Promise<void> {
  trackedContexts.add(context);
  if (instrumented.has(context)) return;
  instrumented.add(context);
  await context.addInitScript({ path: resolveRecorder() });
  const originalClose = context.close.bind(context);
  context.close = (async (...args: Parameters<BrowserContext["close"]>) => {
    if (!flushed.has(context)) {
      flushed.add(context);
      try {
        harvestedRows.push(...(await drainContext(context)));
      } catch {
        // Harvest is best-effort; closing must always succeed.
      }
    }
    trackedContexts.delete(context);
    return originalClose(...args);
  }) as BrowserContext["close"];
}

// ---------------------------------------------------------------------------
// R10 — dedupe rows across the sessionStorage/window.name mirrors and across
// pages of one context. Identity: t + kind + path + url (+ the signature
// fields), keeping the larger interaction count of any duplicate pair.
// ---------------------------------------------------------------------------

function dedupeRows(rows: TraceEntry[]): TraceEntry[] {
  const seen = new Map<string, TraceEntry>();
  const out: TraceEntry[] = [];
  for (const row of rows) {
    const key = JSON.stringify([
      row.t,
      row.kind,
      row.path,
      row.url,
      row.testId,
      row.id,
      row.role,
      row.name,
    ]);
    const prev = seen.get(key);
    if (prev) {
      const a = typeof prev.count === "number" ? prev.count : 1;
      const b = typeof row.count === "number" ? row.count : 1;
      prev.count = Math.max(a, b);
    } else {
      seen.set(key, row);
      out.push(row);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// R8 — collision-free trace file naming.
// ---------------------------------------------------------------------------

function traceFilePath(testInfo: TestInfo): string {
  const sanitize = (s: string) =>
    s.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const title = sanitize(testInfo.titlePath.join(" > ")).slice(0, 100) || "untitled";
  const project = sanitize(testInfo.project.name).slice(0, 40) || "default";
  const shard = testInfo.config.shard
    ? `s${testInfo.config.shard.current}of${testInfo.config.shard.total}-`
    : "";
  const ids = `${shard}p${testInfo.parallelIndex}-w${testInfo.workerIndex}-r${testInfo.retry}-q${testInfo.repeatEachIndex}`;
  const stem = `${project}--${title}--${ids}`;
  let target = path.join(TRACE_DIR, `${stem}.jsonl`);
  // Should be unique already; if a file is somehow still in the way, take a
  // numbered sibling instead of overwriting evidence.
  for (let n = 2; fs.existsSync(target); n++)
    target = path.join(TRACE_DIR, `${stem}-${n}.jsonl`);
  return target;
}

function writeTrace(rows: TraceEntry[], testInfo: TestInfo): void {
  if (!rows.length) return;
  fs.mkdirSync(TRACE_DIR, { recursive: true });
  const payload = rows
    .map((e) =>
      JSON.stringify({
        ...e,
        test: testInfo.titlePath.join(" > "),
        file: path.relative(process.cwd(), testInfo.file).replace(/\\/g, "/"),
        status: testInfo.status,
      }),
    )
    .join("\n");
  fs.writeFileSync(traceFilePath(testInfo), payload + "\n", "utf8");
}

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------

export const test = base.extend<{ _uiTraceFlush: void }>({
  /**
   * R7 — worker-scoped (override keeps the base fixture's scope): patch
   * `browser.newContext()` so contexts created inside tests are instrumented
   * and tracked exactly like the fixture-provided one. `browser.newPage()`
   * goes through `newContext` internally, so it is covered too.
   */
  browser: async ({ browser }, use) => {
    if (!ENABLED) {
      await use(browser);
      return;
    }
    resolveRecorder(); // R6: fail the worker loudly and early when missing
    const originalNewContext = browser.newContext;
    browser.newContext = (async (
      ...args: Parameters<Browser["newContext"]>
    ) => {
      const context = await originalNewContext.apply(browser, args);
      await instrumentContext(context);
      return context;
    }) as Browser["newContext"];
    try {
      await use(browser);
    } finally {
      browser.newContext = originalNewContext;
    }
  },

  /** The fixture-provided context is instrumented as before. */
  context: async ({ context }, use) => {
    if (ENABLED) await instrumentContext(context);
    await use(context);
  },

  /**
   * Auto fixture: after each test, drain every context that is still open,
   * merge in rows harvested from contexts the test already closed, dedupe,
   * and write one JSONL file for this test. Runs whether or not the test
   * touched `context`/`page` (a test may only ever call `browser.newContext`).
   */
  _uiTraceFlush: [
    async ({}, use, testInfo) => {
      await use();
      if (!ENABLED) return;
      try {
        const rows = [...harvestedRows];
        for (const context of trackedContexts) {
          flushed.add(context); // its close() must not re-harvest into the next test
          try {
            rows.push(...(await drainContext(context)));
          } catch {
            // One dead context must not lose the rest of the evidence.
          }
        }
        writeTrace(dedupeRows(rows), testInfo);
      } finally {
        harvestedRows = [];
        trackedContexts = new Set();
      }
    },
    { auto: true },
  ],
});

export { expect };
