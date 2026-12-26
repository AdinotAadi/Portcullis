/**
 * `ui:confirm` — stage 7b "confirm" (decision 66): the scripts around the
 * three blind judges. One entry point, one subcommand per step of the order
 *
 *   execute → prep → triage → select → judges → tally → … → issues
 *
 *   prep    keys every failed test, clusters, links known issues, writes the
 *           case manifests and sealed grants (never reads triage)
 *   select  orders the cases within budget by the triager's verdicts and
 *           writes `confirm/dispatch.json` (the only step that reads triage)
 *
 * The logic lives in `confirm-prep.ts`; this file only parses flags and maps
 * outcomes to exit codes. Usage and IO errors exit 2 with usage; a fatal run
 * is a result, not an error (`QALC-CONFIRM-PREP: INFRA …`, exit 0).
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { main } from "./confirm.js";
 *
 * CLI use:
 *
 *   npx tsx confirm.ts prep   --run <run-id> [--root .] [--out ui-graph-out] [--results <path>]
 *                             [--suite unit|component|automation] [--live]
 *                             [--grant-max-files 25] [--grant-ttl-hours 12]
 *   npx tsx confirm.ts select --run <run-id> [--root .] [--out ui-graph-out]
 *                             [--max-cases 10] [--max-cases-per-target 3]
 *   npx tsx confirm.ts scrap  --issue <ISSUE-n> --gate <decision-file> [--root .] [--out ui-graph-out] [--run <run>]
 *                             (decision 68 — only when a human wrote the held-reevaluate decision)
 */

import { pathToFileURL } from "node:url";
import { issuesMain } from "./confirm-issues.js";
import { scrapMain } from "./confirm-scrap.js";
import { tallyMain } from "./confirm-tally.js";
import {
  CONFIRM_SUITES,
  ConfirmInputError,
  DEFAULT_GRANT_MAX_FILES,
  DEFAULT_GRANT_TTL_HOURS,
  DEFAULT_MAX_CASES,
  DEFAULT_MAX_CASES_PER_TARGET,
  prep,
  select,
  type ConfirmSuite,
} from "./confirm-prep.js";

const USAGE =
  `usage: confirm.ts prep   --run <run-id> [--root .] [--out ui-graph-out] [--results <path>]\n` +
  `                         [--suite ${CONFIRM_SUITES.join("|")}] [--live]\n` +
  `                         [--grant-max-files ${DEFAULT_GRANT_MAX_FILES}] [--grant-ttl-hours ${DEFAULT_GRANT_TTL_HOURS}]\n` +
  `       confirm.ts select --run <run-id> [--root .] [--out ui-graph-out]\n` +
  `                         [--max-cases ${DEFAULT_MAX_CASES}] [--max-cases-per-target ${DEFAULT_MAX_CASES_PER_TARGET}]
` +
  `       confirm.ts tally  --run <run-id> [--root .] [--gate-on split|split+disputed-majority|any-dispute]
` +
  `       confirm.ts issues --run <run-id> [--root .] [--out ui-graph-out]\n` +
  `       confirm.ts scrap  --issue <ISSUE-n> --gate <decision-file> [--root .] [--out ui-graph-out] [--run <run>]`;

function arg(argv: string[], name: string): string | null {
  const i = argv.indexOf(`--${name}`);
  return i > -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
}

/** A positive integer flag, or its default; anything else is a usage error. */
function intArg(argv: string[], name: string, fallback: number): number {
  const v = arg(argv, name);
  if (v === null) {
    if (argv.includes(`--${name}`)) throw new ConfirmInputError(`--${name} needs a value`);
    return fallback;
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new ConfirmInputError(`--${name} must be a positive integer, got ${v}`);
  return n;
}

function need(argv: string[], name: string): string {
  const v = arg(argv, name);
  if (!v) throw new ConfirmInputError(`--${name} is required`);
  return v;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const sub = argv.find((a, i) => !a.startsWith("--") && (i === 0 || !argv[i - 1].startsWith("--")));
  try {
    switch (sub) {
      case "prep": {
        const suite = arg(argv, "suite");
        if (suite !== null && !(CONFIRM_SUITES as readonly string[]).includes(suite))
          throw new ConfirmInputError(`--suite ${suite} is not one of ${CONFIRM_SUITES.join(" | ")}`);
        const r = prep({
          root: arg(argv, "root") ?? process.cwd(),
          run: need(argv, "run"),
          out: arg(argv, "out") ?? undefined,
          results: arg(argv, "results") ?? undefined,
          suite: (suite ?? undefined) as ConfirmSuite | undefined,
          live: argv.includes("--live"),
          grantMaxFiles: intArg(argv, "grant-max-files", DEFAULT_GRANT_MAX_FILES),
          grantTtlHours: intArg(argv, "grant-ttl-hours", DEFAULT_GRANT_TTL_HOURS),
        });
        for (const f of r.index.fatal) console.log(`[ui:confirm] fatal: ${f.split("\n")[0]}`);
        console.log(r.line);
        return 0;
      }
      case "select": {
        const r = select({
          root: arg(argv, "root") ?? process.cwd(),
          run: need(argv, "run"),
          out: arg(argv, "out") ?? undefined,
          maxCases: intArg(argv, "max-cases", DEFAULT_MAX_CASES),
          maxCasesPerTarget: intArg(argv, "max-cases-per-target", DEFAULT_MAX_CASES_PER_TARGET),
        });
        console.log(r.line);
        return 0;
      }
      // Each owns its own flags and exit code (confirm-tally.ts, confirm-issues.ts).
      case "tally":
        return tallyMain(argv.filter((a) => a !== "tally"));
      case "issues":
        return issuesMain(argv.filter((a) => a !== "issues"));
      case "scrap":
        return scrapMain(argv.filter((a) => a !== "scrap"));
      default:
        throw new ConfirmInputError(`unknown or missing subcommand ${sub ?? "<none>"}`);
    }
  } catch (e) {
    if (e instanceof ConfirmInputError) {
      console.error(`[ui:confirm] ${e.message}`);
      console.error(USAGE);
      return 2;
    }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
