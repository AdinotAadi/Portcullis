/**
 * `ui:intake` — stage 0. Publish the fields a run needs, so a human can fill
 * them ONCE, in one place, before anything fails.
 *
 *   npx tsx scripts/ui-graph/intake.ts --suite automation [--config <yaml>] [--app <name>]
 *   … --check          report what is still unset, exit 1 if anything is
 *   … --json           machine-readable
 *
 * WHY THIS EXISTS
 * ---------------
 * Preflight already refuses a run whose credentials are unset, which is
 * correct — a suite that runs without them produces meaningless results. But
 * refusing is not the same as *asking*, and a person discovering three missing
 * values one failure at a time is the experience this stage exists to prevent:
 *
 *     env-vars       FAIL  3/3 required env vars unset: E2E_BASE_URL, …
 *     browsers-path  FAIL  PLAYWRIGHT_BROWSERS_PATH is unset
 *
 * Those are not defects. They are the values only the human has, and nothing in
 * the pipeline had ever *listed* them in one place for a given project.
 *
 * WHAT IT WILL NOT DO
 * -------------------
 * **It never writes a value.** The template it emits carries names, purposes
 * and evidence, and blank right-hand sides. Secrets live in the environment for
 * a session and nowhere else — not in the config, not in a run directory, not
 * in a report, and not in the file this tool writes. If the template is ever
 * found with values in it, that is a finding, not a convenience.
 *
 * ONE DERIVATION, NOT TWO
 * -----------------------
 * The required set is computed exactly as `preflight.ts` computes it — the base
 * URL env var, then every env var named by every role. A second implementation
 * would drift, and the first time it drifted, intake would tell a person they
 * were ready for a run that preflight then refused.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parseYamlFile, resolveApp, type AppConfig } from "./preflight.js";
import { roleCredentialEnv } from "./api-auth.js";

export type Suite = "unit" | "component" | "automation";

export interface Field {
  name: string;
  /** What it is, in one line a human can act on. */
  purpose: string;
  /** Why the pipeline believes this app needs it. */
  evidence: string;
  required: boolean;
  /** True when set and non-empty in the current environment. */
  set: boolean;
  /** A safe, non-secret suggestion — a URL, never a credential. */
  suggestion: string | null;
  secret: boolean;
  /**
   * `env` — a value exported for the session (never written anywhere).
   * `config` — a key in qa-pipeline.config.yaml (a path or a choice, never a secret).
   * Absent means `env`.
   */
  kind?: "env" | "config";
}

export interface IntakeReport {
  tool: "ui:intake";
  app: string;
  suite: Suite;
  generated: string;
  fields: Field[];
  missingRequired: string[];
}

const isSet = (name: string): boolean => (process.env[name] ?? "").trim().length > 0;

/**
 * Every field this app's suite needs.
 *
 * `unit` needs none of it — it runs in jsdom against mocks — and saying so
 * explicitly beats presenting an empty list that reads like a bug.
 *
 * `component` needs the QA API target and a token: its live mode makes real
 * API calls from jsdom (decided 2026-09-30). `automation` needs those plus the
 * browser-run values below.
 */
export function fieldsFor(appCfg: AppConfig | null, suite: Suite, root: string): Field[] {
  const out: Field[] = [];

  // Config requisites every suite can need — asked in the SAME single prompt.
  const stackOf = (s: string) => String((appCfg?.suites?.[s] as { stack?: string } | undefined)?.stack ?? "react");
  if (suite !== "automation") {
    const block = appCfg?.suites?.[suite] as { "staged-vitest-config"?: string | null } | undefined;
    if (block && stackOf(suite) !== "angular")
      out.push({
        name: `${suite}.staged-vitest-config`,
        purpose: "The vitest config that collects staged files (decision 55). Needed to execute any staged test.",
        evidence: `config: apps.${appCfg?.name}.${suite}.staged-vitest-config`,
        required: true,
        set: typeof block["staged-vitest-config"] === "string" && !!block["staged-vitest-config"],
        suggestion: "vitest.qalc-staged.config.ts (it imports the app's own vitest config)",
        secret: false,
        kind: "config",
      });
  }
  if (suite === "unit") return out;

  // The QA API URL and token are REQUISITES for both suites that make real API
  // calls (decision 64): automation asserts real responses and tears down what
  // it creates; component live mode calls the API from jsdom. A configured
  // default URL is a suggestion to confirm, not consent.
  const apiEnv = appCfg?.apiBaseUrlEnv ?? "QA_API_BASE_URL";
  out.push({
    name: apiEnv,
    purpose: "Base URL of the QA **API** — live API assertions, read-backs and test-data cleanup call it directly.",
    evidence: `config: apps.${appCfg?.name}.api-base-url-env`,
    required: true,
    set: isSet(apiEnv),
    suggestion: appCfg?.defaultApiBaseUrl ?? null,
    secret: false,
  });
  const apiAuth = appCfg?.apiAuth;
  if (apiAuth && !("error" in apiAuth) && apiAuth.mode === "session-broker") {
    // No token: `ui:session-broker` logs in as the configured role and injects
    // the session cookie and the app-minted headers. The role's login is the
    // requisite instead.
    const credEnv = roleCredentialEnv(appCfg?.roles ?? {}, apiAuth.role);
    const fields: [string, string, boolean][] =
      "error" in credEnv ? [] : [
        [credEnv.usernameEnv, "username", false],
        [credEnv.passwordEnv, "password", true],
      ];
    for (const [envName, field, secret] of fields) {
      if (out.some((f) => f.name === envName)) continue;
      out.push({
        name: envName,
        purpose: `Login ${field} of the \`${apiAuth.role}\` role — the session broker logs in with it for live API calls. Environment only — never a file.`,
        evidence: `config: apps.${appCfg?.name}.api-auth.role -> roles.${apiAuth.role}`,
        required: true,
        set: isSet(envName),
        suggestion: null,
        secret,
      });
    }
  } else {
    const tokenEnv = appCfg?.apiTokenEnv ?? "QA_API_TOKEN";
    out.push({
      name: tokenEnv,
      purpose: "Bearer token for the QA API — live calls, read-backs and cleanup. Environment only — never a file.",
      evidence: `config: apps.${appCfg?.name}.api-token-env`,
      required: true,
      set: isSet(tokenEnv),
      suggestion: null,
      secret: true,
    });
  }
  const bc = appCfg?.backendContract ?? null;
  out.push({
    name: "backend-contract",
    purpose: "Where the BACKEND's API contract lives — an OpenAPI file/URL or the backend repo. The only source of request/response bodies.",
    evidence: `config: apps.${appCfg?.name}.backend-contract`,
    required: true,
    set: !!(bc && (bc.openapi || bc.repo)),
    suggestion: null,
    secret: false,
    kind: "config",
  });
  if (stackOf("component") === "angular" || /angular/i.test(String(appCfg?.suites?.["unit"]?.["stack"] ?? "")))
    out.push({
      name: "i18n-bundle",
      purpose: "Which translation bundle the TARGET build runs (e.g. `i18n` or `i18nci`) — keys that differ between bundles stay unnamed until it is set.",
      evidence: `config: apps.${appCfg?.name}.i18n-bundle`,
      required: false,
      set: !!appCfg?.i18nBundle,
      suggestion: null,
      secret: false,
      kind: "config",
    });
  if (suite === "component") return out;

  const baseEnv = appCfg?.baseUrlEnv ?? null;
  if (baseEnv)
    out.push({
      name: baseEnv,
      purpose: "Base URL the suite drives. Every spec navigates relative to this.",
      evidence: `config: apps.${appCfg?.name}.base-url-env`,
      required: true,
      set: isSet(baseEnv),
      suggestion: appCfg?.defaultBaseUrl ?? null,
      secret: false,
    });

  for (const [role, spec] of Object.entries(appCfg?.roles ?? {}))
    for (const [field, envName] of Object.entries(spec)) {
      if (out.some((f) => f.name === envName)) continue;
      out.push({
        name: envName,
        purpose: `${field} for the \`${role}\` role.`,
        evidence: `config: apps.${appCfg?.name}.roles.${role}.${field}`,
        required: true,
        set: isSet(envName),
        suggestion: null,
        secret: /pass|secret|token|key/i.test(field) || /PASS|SECRET|TOKEN|KEY/.test(envName),
      });
    }

  out.push({
    name: "PLAYWRIGHT_BROWSERS_PATH",
    purpose: "Directory holding the downloaded browsers.",
    evidence: "required by this machine's Playwright install",
    required: true,
    set: isSet("PLAYWRIGHT_BROWSERS_PATH"),
    suggestion: null,
    secret: false,
  });

  // Credentials the GRAPH says the app's flows need, beyond the configured
  // roles. Additive on purpose: the config knows who logs in, the graph knows
  // what a form then asks for.
  const manifest = path.join(root, "ui-graph-out", "qa", "data-requirements.json");
  try {
    const j = JSON.parse(fs.readFileSync(manifest, "utf8")) as {
      credentials?: { label: string; suggestedEnvVar: string | null; component?: string }[];
    };
    for (const c of j.credentials ?? []) {
      if (!c.suggestedEnvVar || out.some((f) => f.name === c.suggestedEnvVar)) continue;
      out.push({
        name: c.suggestedEnvVar,
        purpose: `Value for "${c.label}".`,
        evidence: `graph: ${c.component ?? "a form on a covered route"} (ui:data-needs)`,
        required: false,
        set: isSet(c.suggestedEnvVar),
        suggestion: null,
        secret: true,
      });
    }
  } catch {
    /* no manifest yet — `ui:data-needs` has not been run, which is not an error */
  }

  return out;
}

function renderEnv(app: string, suite: Suite, fields: Field[]): string {
  const L: string[] = [
    `# QALC intake — ${app} / ${suite}`,
    "#",
    "# Fill the right-hand sides and `source` this file, or export the values by",
    "# whatever means your shell uses. Then re-run `ui:intake --check`.",
    "#",
    "# DO NOT COMMIT THIS FILE ONCE FILLED. It is written blank on purpose: QALC",
    "# never records a credential, and a filled template on disk is exactly the",
    "# leak the rest of the pipeline is careful to avoid.",
    "",
  ];
  for (const f of fields.filter((x) => x.kind !== "config")) {
    L.push(`# ${f.purpose}`);
    L.push(`#   evidence : ${f.evidence}`);
    L.push(`#   required : ${f.required ? "yes" : "no (flow-specific)"}`);
    if (f.suggestion) L.push(`#   suggested: ${f.suggestion}`);
    if (f.secret) L.push("#   SECRET   : never write this into a file that is committed");
    L.push(`${f.name}=${f.set ? "   # already set in this environment" : ""}`);
    L.push("");
  }
  return L.join("\n");
}

function renderMd(app: string, suite: Suite, fields: Field[]): string {
  const missing = fields.filter((f) => f.required && !f.set);
  const L: string[] = [
    `# Intake — ${app} (${suite})`,
    "",
    suite === "automation"
      ? "These are the values the pipeline cannot derive. Fill them once, here, rather than discovering them one preflight failure at a time."
      : suite === "component"
        ? "The `component` suite runs in jsdom, but its live mode calls the QA API for real: it needs the API's URL and a token. No browsers, no login."
        : `The \`${suite}\` suite needs no credentials, no base URL and no browsers — it runs against no server. Nothing to fill.`,
    "",
  ];
  if (!fields.length) return L.join("\n");

  L.push(
    `**${fields.filter((f) => f.set).length} of ${fields.length} already set.** ` +
      (missing.length ? `${missing.length} required value(s) still missing.` : "Nothing required is missing."),
    "",
    "| field | status | purpose | why this app needs it |",
    "|---|---|---|---|",
  );
  for (const f of fields)
    L.push(
      `| \`${f.name}\` | ${f.set ? "✅ set" : f.required ? "❌ **missing**" : "· optional"} | ${f.purpose} | ${f.evidence} |`,
    );

  L.push(
    "",
    "## How to supply them",
    "",
    "```bash",
    ...fields.filter((f) => !f.set && f.kind !== "config").map((f) => `export ${f.name}=${f.suggestion ?? "..."}`),
    "```",
    "",
    ...(fields.some((f) => !f.set && f.kind === "config")
      ? [
          "Config requisites — set in `qa-pipeline.config.yaml` under this app (paths and choices, never secrets):",
          "",
          ...fields
            .filter((f) => !f.set && f.kind === "config")
            .map((f) => `- \`${f.name}\` — ${f.purpose}${f.suggestion ? ` (suggested: ${f.suggestion})` : ""}`),
        ]
      : []),
    "",
    "## Rules",
    "",
    "- **Values never go on disk.** Not in the config, not in a run directory, not in a report.",
    "- **A suggested base URL is not consent.** Confirm the target before pointing a suite at it.",
    "- **Never invent a value to get past a failure.** A suite that runs with a wrong credential produces results that look like findings.",
  );
  return L.join("\n");
}

export function runIntake(opts: {
  root: string;
  app: string;
  suite: Suite;
  appCfg: AppConfig | null;
  write: boolean;
}): IntakeReport {
  const fields = fieldsFor(opts.appCfg, opts.suite, opts.root);
  const report: IntakeReport = {
    tool: "ui:intake",
    app: opts.app,
    suite: opts.suite,
    generated: new Date().toISOString(),
    fields,
    missingRequired: fields.filter((f) => f.required && !f.set).map((f) => f.name),
  };

  if (opts.write) {
    const dir = path.join(opts.root, "ui-graph-out", "qa");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "intake.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(dir, "INTAKE.md"), renderMd(opts.app, opts.suite, fields), "utf8");
    if (fields.length)
      fs.writeFileSync(path.join(dir, "intake.env.template"), renderEnv(opts.app, opts.suite, fields), "utf8");
  }
  return report;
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

async function main(): Promise<void> {
  const suite = (arg("suite", "automation") ?? "automation") as Suite;
  const configPath = arg("config", null);
  const appKey = arg("app", null);
  const cfg = configPath && fs.existsSync(configPath) ? parseYamlFile(configPath) : null;
  const resolved = cfg ? resolveApp(cfg, appKey ?? undefined) : null;
  const appCfg = resolved && !("error" in resolved) ? resolved : null;
  if (resolved && "error" in resolved) {
    console.error("[ui:intake] " + resolved.error);
    process.exit(2);
  }
  const root = path.resolve(arg("root", null) ?? appCfg?.root ?? process.cwd());
  const app = appCfg?.name ?? appKey ?? path.basename(root);

  const report = runIntake({ root, app, suite, appCfg, write: !process.argv.includes("--check") });

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.missingRequired.length ? 1 : 0;
    return;
  }

  console.log(`ui:intake — ${app} (${suite})`);
  if (!report.fields.length) {
    console.log(`  the ${suite} suite needs no external values — nothing to fill`);
    return;
  }
  console.log("");
  for (const f of report.fields)
    console.log(
      `  ${f.set ? "✅" : f.required ? "❌" : "· "} ${f.name.padEnd(30)} ${f.set ? "set" : f.required ? "MISSING" : "optional"}   ${f.purpose}`,
    );
  console.log("");
  console.log(
    `  ${report.fields.filter((f) => f.set).length}/${report.fields.length} set` +
      (report.missingRequired.length
        ? ` · ${report.missingRequired.length} required missing: ${report.missingRequired.join(", ")}`
        : " · nothing required is missing"),
  );
  if (!process.argv.includes("--check"))
    console.log(`  wrote ui-graph-out/qa/INTAKE.md + intake.env.template + intake.json`);
  process.exitCode = report.missingRequired.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(`[ui:intake] ${(e as Error).message}`);
    process.exit(1);
  });

