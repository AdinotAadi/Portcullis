/**
 * Can the test harness load AT ALL?
 *
 * Every other readiness check asks whether the pieces are PRESENT — a runner
 * binary, a staged config, a suite directory. None asks whether they WORK, and
 * a harness that cannot boot is the most expensive thing to discover late,
 * because it looks exactly like success: the run exits 0 having executed
 * nothing.
 *
 * Not hypothetical (blocker N35). `websm_ui`'s own `ng test` reports
 * `TOTAL: 0 SUCCESS` with exit code 0 across 89 spec files and 183 `it()`
 * blocks, because `src/test.ts` imports `zone.js/dist/zone-testing` without
 * first importing `zone.js`, and the project declares no `polyfills`. The entry
 * throws `ReferenceError: Zone is not defined` at load, webpack 404s
 * `/_karma_webpack_/main.js`, and Karma calls it a pass. Their CI has been
 * green over an empty suite for as long as the suite has existed.
 *
 * TWO CALLERS, ONE DEFINITION
 * ---------------------------
 *  - `preflight` asks *can QALC run here* — it cares whether **QALC's own**
 *    entry boots, and reports a broken app entry without blocking.
 *  - `promote` asks *will the app's runner execute what I am about to hand it*
 *    — it cares whether the **app's** entry boots, because promotion's whole
 *    claim is that the file is now collected.
 *
 * Those are opposite severities over the same facts, which is exactly why the
 * facts live in one place and the judgement lives in each caller. Deriving them
 * twice is how two tools come to disagree about the same repository.
 *
 * This is static and cheap. The definitive answer needs a real run — see
 * `plans/HARNESS-READINESS.md` §5.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface HarnessEntry {
  /** Where in angular.json this entry came from, e.g. `test.options.main`. */
  label: string;
  /** The entry file, as angular.json spells it. */
  file: string;
}

export interface HarnessReport {
  /** False when this is not an Angular project — nothing here applies. */
  applicable: boolean;
  entries: HarnessEntry[];
  polyfillsDeclared: boolean;
  /** Entry files that will load. */
  ok: string[];
  /** Reasons QALC's own entry will not load. */
  brokenQalc: string[];
  /** Reasons the APP's own entry will not load. */
  brokenApp: string[];
}

/** The shared explanation, so both callers say the same thing about it. */
export const ZONE_DIAGNOSIS =
  "`zone-testing` patches an existing Zone and does not create one, so the bundle throws " +
  "`ReferenceError: Zone is not defined` and the suite runs ZERO tests while exiting 0. " +
  'Fix: add `import "zone.js";` above the `zone-testing` import, or declare `polyfills` on the test target.';

export function inspectAngularHarness(root: string): HarnessReport {
  const empty: HarnessReport = {
    applicable: false,
    entries: [],
    polyfillsDeclared: false,
    ok: [],
    brokenQalc: [],
    brokenApp: [],
  };

  const angularJson = path.join(root, "angular.json");
  if (!fs.existsSync(angularJson)) return empty;

  let entries: HarnessEntry[] = [];
  let polyfillsDeclared = false;
  try {
    const aj = JSON.parse(fs.readFileSync(angularJson, "utf8")) as {
      projects?: Record<
        string,
        {
          architect?: Record<
            string,
            { options?: Record<string, unknown>; configurations?: Record<string, Record<string, unknown>> }
          >;
        }
      >;
    };
    const proj = Object.values(aj.projects ?? {})[0];
    const testTarget = proj?.architect?.["test"];
    const opts = testTarget?.options ?? {};
    polyfillsDeclared = typeof opts["polyfills"] === "string" || Array.isArray(opts["polyfills"]);
    if (typeof opts["main"] === "string")
      entries.push({ label: "test.options.main", file: opts["main"] });
    for (const [name, cfg] of Object.entries(testTarget?.configurations ?? {}))
      if (typeof cfg["main"] === "string")
        entries.push({ label: `test.configurations.${name}.main`, file: cfg["main"] as string });
  } catch {
    entries = [];
  }

  const broken: string[] = [];
  const ok: string[] = [];
  for (const e of entries) {
    const abs = path.join(root, e.file);
    if (!fs.existsSync(abs)) {
      broken.push(`${e.label} -> ${e.file} does not exist`);
      continue;
    }
    const src = fs.readFileSync(abs, "utf8");
    const iZone = src.search(/from\s+["']zone\.js["']|import\s+["']zone\.js(?:\/dist\/zone)?["']/);
    const iTesting = src.search(/["']zone\.js\/(?:dist\/)?zone-testing["']/);
    // `zone-testing` PATCHES an existing Zone; it never creates one. Zone must
    // come from this entry, before the patch, or from a declared `polyfills`.
    // Neither present means the bundle dies at load.
    if (iTesting > -1 && !polyfillsDeclared && (iZone === -1 || iZone > iTesting))
      broken.push(
        `${e.file} imports \`zone-testing\` ` +
          (iZone === -1 ? "without importing `zone.js`" : "BEFORE importing `zone.js`") +
          ", and the test target declares no `polyfills`",
      );
    else ok.push(e.file);
  }

  return {
    applicable: true,
    entries,
    polyfillsDeclared,
    ok,
    brokenQalc: broken.filter((b) => /qalc/i.test(b)),
    brokenApp: broken.filter((b) => !/qalc/i.test(b)),
  };
}
