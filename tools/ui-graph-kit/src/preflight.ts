/**
 * QALC stage-0 preflight — `ui:preflight`.
 *
 * Establishes that a QA run *can* run before any agent, packet or spec exists.
 * Environment truth decays between sessions, so qa-run-state §5.2 makes this
 * unskippable on every entry (fresh or resume) and gate-policy §5.1 forbids
 * disabling it in any mode.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { runPreflight, parseYaml, type PreflightReport } from "./preflight.js";
 *   const report = await runPreflight({ root, app, config });
 *
 * CLI use:
 *
 *   npx tsx preflight.ts --root <app-root> --config <qa-pipeline.config.yaml> \
 *                        --app <app-name> [--json] [--smoke]
 *
 * Checks (each yields `{check, status: pass|fail|warn, detail}`):
 *   1. env-vars          required env var NAMES from the config's role table
 *   2. browsers-path     PLAYWRIGHT_BROWSERS_PATH set and the directory exists
 *   3. target-reachable  HTTP GET the base URL, redirects followed, 15s cap
 *   4. artifact-freshness  ui-graph.json / coverage.json vs newest source mtime
 *   5. spec-dir          the QALC-owned suite home exists or is creatable
 *   6. login-smoke       (--smoke only) a generated Playwright spec loads the
 *                        login route and asserts the form renders
 *
 * Exit code is non-zero if any check is `fail`. `warn` never fails a run — it
 * is the state a human should see but a headless run may proceed through.
 *
 * Writes nothing outside `ui-graph-out/`: gate-policy §5.7 requires a
 * `check`-mode run to touch nothing but `ui-graph-out/` and `runs/`, so the
 * optional smoke spec is generated into a scratch directory *inside*
 * `ui-graph-out/` and removed afterwards.
 *
 * Credential VALUES are never read, logged, hashed or emitted — only the NAMES
 * of the variables that must carry them (target-packet §1.4, gate-policy §5.6).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as https from "node:https";
import * as http from "node:http";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { provisionersOf } from "./provision.js";
import { contentHash } from "./provenance.js";
import { inspectAngularHarness, ZONE_DIAGNOSIS } from "./harness.js";
import { exportsName, inspectKarmaLauncher, inspectKarmaProxy, karmaBrowserOf, parseApiAuth, roleCredentialEnv, type ApiAuth } from "./api-auth.js";

// ===========================================================================
// Public result types — the machine form the ADK runner reads at stage 0.
// ===========================================================================

export type CheckStatus = "pass" | "fail" | "warn" | "skip";

/**
 * The suites a run can be for. A check that cannot apply to the selected suite
 * is reported `skip`, never omitted and never failed — gate-policy invariant
 * §1: "a non-applicable preflight check is reported as skipped, never omitted".
 */
export type Suite = "unit" | "component" | "automation";

export const ALL_SUITES: Suite[] = ["unit", "component", "automation"];

/**
 * Which suites each check applies to (T2.6).
 *
 * This map is the whole point of the task. Before it, a unit run was blocked at
 * stage 0 by `browsers-path` and three unset E2E credentials — none of which a
 * jsdom suite has any use for, because there is no browser and no login.
 *
 * A check absent from this map applies to every suite.
 */
export const CHECK_SUITES: Record<string, Suite[]> = {
  // Environment truth that only a real browser driving a real deployment needs.
  "env-vars": ["automation"],
  "browsers-path": ["automation"],
  "target-reachable": ["automation"],
  "login-smoke": ["automation"],
  provisioners: ["automation"],
  "data-requirements": ["automation"],
  "spec-dir": ["automation"],
  // The jsdom suites' own equivalents.
  "suite-dir": ["unit", "component"],
  "vitest-runner": ["unit", "component"],
  "staged-project": ["unit", "component"],
  "harness-boot": ["unit", "component"],
  "staged-excluded-from-build": ["unit", "component"],
  // Real API testing (decided 2026-09-30): the automation and component suites
  // hit the QA API for real, so its URL, reachability and contract are
  // mandatory for them. The unit suite stays mocked and needs none of it.
  "api-target": ["automation", "component"],
  "api-contract": ["automation", "component"],
  "api-auth": ["automation", "component"],
  // Session-broker apps only: the Karma `proxies` entry routing the API prefix
  // to the local broker (an app change, made via handover).
  "karma-proxy": ["component"],
  // Angular Karma suites: the optional `karma-browser` launcher is declared in
  // the app's karma config (a custom one is an app change, made via handover).
  "karma-browser": ["unit", "component"],
  // config + artifact-freshness apply everywhere and are intentionally absent.
};

export function appliesToSuite(check: string, suite: Suite): boolean {
  const only = CHECK_SUITES[check];
  return !only || only.includes(suite);
}

export interface CheckResult {
  /** Stable check id — the runner keys off this, not the prose. */
  check: string;
  status: CheckStatus;
  /** One human-readable line. Never contains a credential value. */
  detail: string;
  /** Structured extras for the runner; never contains a credential value. */
  data?: Record<string, unknown>;
}

export interface PreflightReport {
  tool: "ui:preflight";
  version: string;
  app: string;
  appShort: string;
  root: string;
  configPath: string | null;
  at: string;
  /** False when any check failed — the runner must stop at stage 0. */
  ok: boolean;
  counts: { pass: number; warn: number; fail: number; skip: number };
  /** The suite this board was evaluated for. */
  suite: Suite;
  checks: CheckResult[];
  /**
   * Staleness guards for qa-run-state §2 `hashes` + `config-hash`.
   * `null` when the artefact is missing (which is itself a failing check).
   */
  hashes: {
    config: string | null;
    graph: string | null;
    "coverage-baseline": string | null;
  };
  artifacts: {
    outDir: string;
    graph: string | null;
    coverage: string | null;
    specDir: string;
    conventions: string | null;
  };
  /** Resolved target URL — a URL only; it carries no credentials. */
  baseUrl: string | null;
  baseUrlSource: string | null;
  /** Resolved QA API base URL — what live API calls go to. A URL only. */
  apiBaseUrl: string | null;
  apiBaseUrlSource: string | null;
  /** NAMES only, per target-packet §1.4. */
  envVars: {
    required: string[];
    missing: string[];
    present: string[];
    optional: Record<string, boolean>;
  };
  /** What to run when artefacts are stale. */
  rescanCommand: string;
}

export interface PreflightOptions {
  root?: string;
  app?: string;
  config?: string | null;
  out?: string;
  baseUrl?: string | null;
  /** Override the QA API base URL (precedence: flag > config env > default-api-base-url). */
  apiBaseUrl?: string | null;
  smoke?: boolean;
  /** Which suite this run is for. Checks that cannot apply to it are skipped. */
  suite?: Suite;
  /** Accept an unverifiable TLS chain as `pass` instead of `warn`. */
  insecure?: boolean;
  /** Session-broker apps: log in and make one read-only GET through the broker. */
  probeAuth?: boolean;
  timeoutMs?: number;
}

const VERSION = "0.1";
const DEFAULT_TIMEOUT_MS = 15_000;

// ===========================================================================
// Minimal YAML reader.
//
// qa-pipeline.config.yaml is a bounded schema (gate-policy §1): nested block
// maps, block and flow sequences, flow maps, comments — including a flow
// sequence inside a flow map, which a role entry carrying a `permissions:`
// list actually needs. This reader covers exactly that and THROWS on anything
// outside it: anchors/aliases, block scalars, multi-document streams, tab
// indentation, duplicate keys, unbalanced brackets. A config that silently
// mis-parses is far more dangerous than one that refuses to load, because
// every downstream stage trusts it.
//
// Deliberately dependency-free: preflight must run before `npm install` has
// necessarily been proven in the app it is inspecting.
// ===========================================================================

export type YamlValue = string | number | boolean | null | YamlValue[] | YamlMap;
export interface YamlMap {
  [key: string]: YamlValue;
}

interface RawLine {
  indent: number;
  text: string;
  /** 1-based source line, for error messages. */
  n: number;
}

/** Remove a trailing `# comment`, honouring quoted spans. */
function stripComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    // A `#` only opens a comment at line start or after whitespace.
    if (c === "#" && (i === 0 || /\s/.test(line[i - 1] ?? " "))) return line.slice(0, i);
  }
  return line;
}

function yamlLines(src: string, file: string): RawLine[] {
  const out: RawLine[] = [];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (/^\s*\t/.test(raw))
      throw new Error(`${file}:${i + 1}: tab indentation is not supported — use spaces`);
    const body = stripComment(raw);
    if (!body.trim()) continue;
    if (/^---\s*$/.test(body.trim()) || /^\.\.\.\s*$/.test(body.trim()))
      throw new Error(`${file}:${i + 1}: multi-document YAML is not supported`);
    const indent = body.length - body.replace(/^ +/, "").length;
    out.push({ indent, text: body.trim(), n: i + 1 });
  }
  return out;
}

/**
 * Split a flow collection body on its TOP-LEVEL commas, honouring quotes and
 * nesting. Nested flow collections are supported one recursion at a time via
 * `parseScalar`, because the config genuinely needs them — a role entry reads
 * `{ email: E2E_…, password: E2E_…, permissions: [A, B] }`, a flow sequence
 * inside a flow map.
 */
function splitFlow(inner: string, file: string, n: number): string[] {
  const parts: string[] = [];
  let buf = "";
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i] as string;
    if (quote) {
      if (c === "\\" && quote === '"') {
        buf += c + (inner[i + 1] ?? "");
        i++;
        continue;
      }
      if (c === quote) quote = null;
      buf += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      buf += c;
      continue;
    }
    if (c === "[" || c === "{") {
      depth++;
      buf += c;
      continue;
    }
    if (c === "]" || c === "}") {
      depth--;
      if (depth < 0) throw new Error(`${file}:${n}: unbalanced "${c}" in a flow collection`);
      buf += c;
      continue;
    }
    if (c === "," && depth === 0) {
      parts.push(buf);
      buf = "";
      continue;
    }
    buf += c;
  }
  if (depth !== 0) throw new Error(`${file}:${n}: unterminated nested flow collection`);
  if (buf.trim()) parts.push(buf);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function unquote(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"'))
    return s
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'"))
    return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** Find the `:` that separates a block-mapping key from its value. */
function keySplit(text: string): number {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    // Stop at the first flow opener: everything after it belongs to the value.
    if (c === "[" || c === "{") return -1;
    if (c === ":" && (i + 1 >= text.length || /\s/.test(text[i + 1] ?? " "))) return i;
  }
  return -1;
}

/** Guards against a pathological or hand-mangled config nesting forever. */
const MAX_FLOW_DEPTH = 8;

function parseScalar(s: string, file: string, n: number, depth = 0): YamlValue {
  const t = s.trim();
  if (!t) return null;
  if (depth > MAX_FLOW_DEPTH)
    throw new Error(`${file}:${n}: flow collections nested deeper than ${MAX_FLOW_DEPTH}`);
  if (t.startsWith("&") || t.startsWith("*"))
    throw new Error(`${file}:${n}: YAML anchors/aliases are not supported`);
  if (t === "|" || t === ">" || t.startsWith("|") || t.startsWith(">"))
    throw new Error(`${file}:${n}: block scalars are not supported`);

  if (t.startsWith("[")) {
    if (!t.endsWith("]"))
      throw new Error(`${file}:${n}: unterminated flow sequence`);
    return splitFlow(t.slice(1, -1), file, n).map((p) => parseScalar(p, file, n, depth + 1));
  }
  if (t.startsWith("{")) {
    if (!t.endsWith("}")) throw new Error(`${file}:${n}: unterminated flow mapping`);
    const map: YamlMap = {};
    for (const part of splitFlow(t.slice(1, -1), file, n)) {
      const i = keySplit(part);
      if (i < 0) throw new Error(`${file}:${n}: flow mapping entry without a key: ${part}`);
      const k = unquote(part.slice(0, i).trim());
      map[k] = parseScalar(part.slice(i + 1), file, n, depth + 1);
    }
    return map;
  }

  if (t === "null" || t === "~" || t === "Null" || t === "NULL") return null;
  if (t === "true" || t === "True" || t === "TRUE") return true;
  if (t === "false" || t === "False" || t === "FALSE") return false;
  if (/^-?\d+$/.test(t)) return Number.parseInt(t, 10);
  if (/^-?\d*\.\d+$/.test(t)) return Number.parseFloat(t);
  return unquote(t);
}

/** Parse one block (mapping or sequence) at `indent`, starting at `lines[i]`. */
function parseBlock(
  lines: RawLine[],
  start: number,
  indent: number,
  file: string,
): [YamlValue, number] {
  const first = lines[start];
  if (!first) return [null, start];

  // --- block sequence -----------------------------------------------------
  if (first.text.startsWith("- ") || first.text === "-") {
    const seq: YamlValue[] = [];
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      if (!line || line.indent < indent) break;
      if (line.indent > indent) throw new Error(`${file}:${line.n}: unexpected indentation`);
      if (!(line.text.startsWith("- ") || line.text === "-")) break;
      const rest = line.text === "-" ? "" : line.text.slice(2).trim();
      if (!rest) {
        const [val, next] = parseBlock(lines, i + 1, (lines[i + 1]?.indent ?? indent + 2), file);
        seq.push(val);
        i = next;
        continue;
      }
      // `- key: value` opens a nested mapping whose indent is the dash column + 2.
      if (keySplit(rest) >= 0) {
        const synthetic: RawLine[] = [
          { indent: indent + 2, text: rest, n: line.n },
          ...lines.slice(i + 1),
        ];
        const [val, next] = parseBlock(synthetic, 0, indent + 2, file);
        seq.push(val);
        i = i + next; // `next` counts the synthetic head, which stands in for line i
        continue;
      }
      seq.push(parseScalar(rest, file, line.n));
      i++;
    }
    return [seq, i];
  }

  // --- block mapping ------------------------------------------------------
  const map: YamlMap = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line || line.indent < indent) break;
    if (line.indent > indent) throw new Error(`${file}:${line.n}: unexpected indentation`);
    if (line.text.startsWith("- "))
      throw new Error(`${file}:${line.n}: sequence item inside a mapping`);

    const sep = keySplit(line.text);
    if (sep < 0) throw new Error(`${file}:${line.n}: expected "key: value" — got: ${line.text}`);
    const key = unquote(line.text.slice(0, sep).trim());
    if (Object.prototype.hasOwnProperty.call(map, key))
      throw new Error(`${file}:${line.n}: duplicate key "${key}"`);
    const inline = line.text.slice(sep + 1).trim();

    if (inline) {
      map[key] = parseScalar(inline, file, line.n);
      i++;
      continue;
    }
    // Value is the nested block below, if it is indented further.
    const next = lines[i + 1];
    if (!next || next.indent <= indent) {
      map[key] = null;
      i++;
      continue;
    }
    const [val, after] = parseBlock(lines, i + 1, next.indent, file);
    map[key] = val;
    i = after;
  }
  return [map, i];
}

/** Parse the supported YAML subset. Throws, with file:line, on anything else. */
export function parseYaml(src: string, file = "<yaml>"): YamlValue {
  const lines = yamlLines(src, file);
  if (!lines.length) return null;
  const [value] = parseBlock(lines, 0, lines[0]?.indent ?? 0, file);
  return value;
}

// ===========================================================================
// Config access helpers (total, defensive — a malformed config must produce a
// named failure, never a crash or a silent default).
// ===========================================================================

/** Accepts `unknown` so it also narrows the `| undefined` an index read yields. */
function isMap(v: unknown): v is YamlMap {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function getMap(v: YamlValue, key: string): YamlMap | null {
  if (!isMap(v)) return null;
  const child = v[key];
  return isMap(child) ? child : null;
}

function getString(v: YamlValue, key: string): string | null {
  if (!isMap(v)) return null;
  const child = v[key];
  return typeof child === "string" ? child : null;
}

export interface AppConfig {
  name: string;
  short: string;
  root: string | null;
  baseUrlEnv: string | null;
  /** Config-declared QA target — a URL, not a secret; env wins (decision 6). */
  defaultBaseUrl: string | null;
  /**
   * The env var naming the QA **API** base URL — what the automation and
   * component suites make real API calls against. Distinct from the UI base
   * URL: the SPA and its API are often different hosts.
   */
  apiBaseUrlEnv: string | null;
  /** Config-declared QA API target — a URL, not a secret; env wins. */
  defaultApiBaseUrl: string | null;
  /**
   * Where the BACKEND's API contract lives — the only source request/response
   * bodies may come from (never the frontend under test). Paths are relative
   * to the config file; `openapi` may also be a URL.
   */
  backendContract: { openapi: string | null; repo: string | null } | null;
  /** Env var holding the QA API bearer token (live calls, read-backs, cleanup). Name only. */
  apiTokenEnv: string | null;
  /**
   * How live calls authenticate (`api-auth:`). An absent block is bearer via
   * `apiTokenEnv` — today's behaviour. A malformed block is kept as its error.
   */
  apiAuth: ApiAuth | { error: string };
  /** Angular: the translation bundle the target build runs (G16). */
  i18nBundle: string | null;
  /** Resolved URL matching any of these is refused outright (decision 6). */
  productionUrlPatterns: string[];
  /** role name → { email: ENV_NAME, password: ENV_NAME } */
  roles: Record<string, Record<string, string>>;
  specDir: string | null;
  conventions: string | null;
  /**
   * The per-suite config blocks (`unit:`, `component:`) verbatim.
   *
   * Kept as raw maps rather than normalised fields: this reader is shared, and
   * the suite blocks gain keys (`staged`, `staged-vitest-config`, `kinds`,
   * `max-exports`) faster than a typed projection can track them. A projection
   * that silently drops a key is worse than none — that is exactly how the
   * `suite-dir` check came to report "no unit.dir configured" for an app whose
   * config declared one.
   */
  suites: Record<string, Record<string, unknown>>;
}

/**
 * Resolve one app out of the config. When `app` is omitted and exactly one app
 * is declared, that one is used; otherwise the caller must name it, because
 * guessing which application a QA run targets is not a recoverable mistake.
 */
/** Parse a qa-pipeline.config.yaml from disk (single-parser rule). */
export function parseYamlFile(file: string): YamlValue {
  return parseYaml(fs.readFileSync(file, "utf8"), file);
}

/** The RAW mapping node for one app — for fields AppConfig does not type (provisioners). */
export function appNodeOf(config: YamlValue, app?: string | null): unknown {
  const apps = getMap(config, "apps");
  if (!apps) return null;
  const names = Object.keys(apps);
  let name = app ?? null;
  if (name && !apps[name])
    name = names.find((n) => getString(apps[n] ?? null, "short") === name) ?? name;
  if (!name) name = names.length === 1 ? names[0] : null;
  return name ? (apps[name] ?? null) : null;
}

/**
 * Cross-app context for provisioners: a script provisioning for one app often
 * drives ANOTHER (the user-side shortcode is generated on the admin side), so
 * every app's resolved base URL is exposed as `QALC_<SHORT>_BASE_URL`.
 */
export function crossAppEnv(config: YamlValue, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  const apps = getMap(config, "apps");
  if (!apps) return out;
  for (const [name, node] of Object.entries(apps)) {
    const short = (getString(node, "short") ?? name).toUpperCase().replace(/[^A-Z0-9]+/g, "_");
    const envName = getString(node, "base-url-env");
    const fromEnv = envName ? (env[envName] ?? "").trim() : "";
    const url = fromEnv || getString(node, "default-base-url");
    if (url) out[`QALC_${short}_BASE_URL`] = url;
    const apiEnvName = getString(node, "api-base-url-env");
    const apiUrl = (apiEnvName ? (env[apiEnvName] ?? "").trim() : "") || getString(node, "default-api-base-url");
    if (apiUrl) out[`QALC_${short}_API_BASE_URL`] = apiUrl;
  }
  return out;
}

export function resolveApp(config: YamlValue, app?: string): AppConfig | { error: string } {
  const apps = getMap(config, "apps");
  if (!apps) return { error: "config has no `apps:` block" };
  const names = Object.keys(apps);
  if (!names.length) return { error: "config `apps:` block is empty" };

  let name = app ?? null;
  if (name && !apps[name]) {
    // Accept the short name too — `--app admin` is what a human types.
    const byShort = names.find((n) => getString(apps[n] ?? null, "short") === name);
    if (!byShort)
      return { error: `app "${name}" not in config (have: ${names.join(", ")})` };
    name = byShort;
  }
  if (!name) {
    if (names.length > 1)
      return { error: `--app is required (config declares: ${names.join(", ")})` };
    name = names[0] as string;
  }

  const node = apps[name] ?? null;
  if (!isMap(node)) return { error: `app "${name}" is not a mapping` };

  const roles: Record<string, Record<string, string>> = {};
  const roleMap = getMap(node, "roles");
  if (roleMap) {
    for (const [role, spec] of Object.entries(roleMap)) {
      if (!isMap(spec)) continue;
      const entry: Record<string, string> = {};
      for (const [field, envName] of Object.entries(spec))
        if (typeof envName === "string") entry[field] = envName;
      roles[role] = entry;
    }
  }

  const prodPatterns: string[] = [];
  const rawProd = isMap(node) ? (node as Record<string, unknown>)["production-url-patterns"] : null;
  if (Array.isArray(rawProd)) for (const p of rawProd) if (typeof p === "string") prodPatterns.push(p);

  return {
    name,
    short: getString(node, "short") ?? name,
    root: getString(node, "root"),
    baseUrlEnv: getString(node, "base-url-env"),
    defaultBaseUrl: getString(node, "default-base-url"),
    apiBaseUrlEnv: getString(node, "api-base-url-env"),
    defaultApiBaseUrl: getString(node, "default-api-base-url"),
    backendContract: (() => {
      const bc = getMap(node, "backend-contract");
      if (!bc) return null;
      return { openapi: getString(bc, "openapi"), repo: getString(bc, "repo") };
    })(),
    apiTokenEnv: getString(node, "api-token-env"),
    apiAuth: parseApiAuth(node),
    i18nBundle: getString(node, "i18n-bundle"),
    productionUrlPatterns: prodPatterns,
    roles,
    specDir: getString(node, "spec-dir"),
    conventions: getString(node, "conventions"),
    suites: (() => {
      const out: Record<string, Record<string, unknown>> = {};
      for (const s of ["unit", "component", "automation"]) {
        const block = getMap(node, s);
        if (block) out[s] = block as Record<string, unknown>;
      }
      return out;
    })(),
  };
}

// ===========================================================================
// Filesystem helpers.
// ===========================================================================

/**
 * Playwright's reporters emit ANSI colour and cursor-control sequences. Left
 * in, they corrupt both the terminal table and the `--json` detail strings:
 * a cursor-move sequence is not text, but it does wreck the line holding it.
 * ESC is written as the \u001B escape below, so no literal control byte ever
 * lives in this source file.
 */
const ANSI = /\u001B\[[0-9;?]*[A-Za-z]/g;

function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

/** Last `n` meaningful lines of a child process's output, ANSI-free. */
function outputTail(out: string, n: number, max: number): string {
  return stripAnsi(out)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(-n)
    .join(" · ")
    .slice(0, max);
}

/**
 * Byte hash — for artefacts with no JSON content model, i.e. the YAML config.
 */
function sha256File(file: string): string | null {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/**
 * Content hash for a JSON artefact, ignoring its generation stamp (N37).
 *
 * The run-state hashes must agree with the ones the backlog and coverage
 * tools record, or every provenance comparison downstream reads a mismatch
 * that means nothing. One definition, in `provenance.ts`, used by all of them.
 */
function contentHashFile(file: string): string | null {
  try {
    return contentHash(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Source directories the graph scanner reads, and the exclusions it applies.
 * Mirrors ui-graph-kit `src/index.ts` `detectSrcDirs` + `ScanOptions.exclude`
 * so "newest source file" here means the same set of files the scan consumed —
 * a freshness verdict computed over a different file set is a lie.
 */
const SRC_DIR_CANDIDATES = ["client", "src", "app", "components", "features", "pages"];
const SRC_EXCLUDE = [
  /node_modules/,
  /[\\/]dist[\\/]/,
  /[\\/]build[\\/]/,
  /[\\/]coverage[\\/]/,
  /[\\/]ui-graph-out[\\/]/,
  /[\\/]test-results[\\/]/,
  /[\\/]\.git[\\/]/,
  /__tests__/,
  /\.test\.[jt]sx?$/,
  /\.spec\.[jt]sx?$/,
  /[\\/]e2e[-\\/]/,
];
const SRC_EXT = /\.(tsx?|jsx?)$/;

export interface NewestSource {
  file: string | null;
  mtimeMs: number;
  scanned: number;
  dirs: string[];
}

/** Newest mtime among the files the scanner would read under `root`. */
export function newestSourceFile(root: string): NewestSource {
  const dirs = SRC_DIR_CANDIDATES.filter((d) => {
    try {
      return fs.statSync(path.join(root, d)).isDirectory();
    } catch {
      return false;
    }
  });
  let newest: string | null = null;
  let newestMs = 0;
  let scanned = 0;

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (SRC_EXCLUDE.some((re) => re.test(full))) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile() || !SRC_EXT.test(entry.name)) continue;
      scanned++;
      try {
        const ms = fs.statSync(full).mtimeMs;
        if (ms > newestMs) {
          newestMs = ms;
          newest = full;
        }
      } catch {
        /* a file that vanished mid-walk cannot be the freshness bound */
      }
    }
  };
  for (const d of dirs) walk(path.join(root, d));
  return { file: newest, mtimeMs: newestMs, scanned, dirs };
}

/** The command that regenerates the graph — the app's own script if it has one. */
export function rescanCommand(root: string): string {
  const pkg = readJson(path.join(root, "package.json"));
  const scripts = pkg?.["scripts"];
  if (typeof scripts === "object" && scripts !== null) {
    for (const [name, cmd] of Object.entries(scripts as Record<string, unknown>)) {
      if (typeof cmd === "string" && /ui-graph[\\/]index\.(ts|js)/.test(cmd))
        return `npm run ${name}`;
    }
  }
  return `npx tsx scripts/ui-graph/index.ts --root .`;
}

/**
 * The command that writes THIS suite's coverage artefact.
 *
 * Not the same command as `rescanCommand`. The graph is written by
 * `ui-graph/index.ts`; every coverage file is written by a different script,
 * and each suite has its own. Naming the rescan command for a missing
 * `coverage.json` sent the reader to re-run the scan — which rewrites the graph
 * they already have and still leaves coverage.json absent, so the same FAIL
 * comes back and the instruction reads as broken.
 */
export function coverageCommand(root: string, suite: string | null): string {
  const script =
    suite === "unit"
      ? "unit-coverage"
      : suite === "component"
        ? "component-coverage"
        : "coverage";
  const pattern = new RegExp(`ui-graph[\\\\/]${script}\\.(ts|js)`);
  const pkg = readJson(path.join(root, "package.json"));
  const scripts = pkg?.["scripts"];
  if (typeof scripts === "object" && scripts !== null) {
    for (const [name, cmd] of Object.entries(scripts as Record<string, unknown>)) {
      if (typeof cmd === "string" && pattern.test(cmd)) return `npm run ${name}`;
    }
  }
  return `npx tsx scripts/ui-graph/${script}.ts --root .`;
}

// ===========================================================================
// Check 3 — reachability.
//
// The QA hosts terminate TLS with a chain Node cannot verify (observed
// 2026-08-12: the leaf is served without its intermediate, so Node reports
// UNABLE_TO_VERIFY_LEAF_SIGNATURE while Chromium recovers via AIA fetching).
// A preflight that reported "unreachable" there would be lying about a live
// host, so a TLS-chain failure is classified apart from a connectivity
// failure: the probe is retried without chain verification, and a host that
// answers is reported `warn` (reachable, chain unverifiable) rather than
// `fail`. `--insecure` promotes that to `pass` for a known-internal CA.
// Harness change (RV-1): the unverified retry now happens ONLY with --insecure;
// without it a chain failure is reported as `fail` with the TLS code and a hint.
// ===========================================================================

const TLS_CHAIN_CODES = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_UNTRUSTED",
]);

export interface ProbeResult {
  ok: boolean;
  status: number | null;
  finalUrl: string | null;
  /** Set when the response arrived only with chain verification disabled. */
  tlsUnverified: boolean;
  tlsError: string | null;
  /** Transport-level failure code when nothing answered at all. */
  errorCode: string | null;
  bytes: number;
  looksLikeLogin: boolean;
  ms: number;
}

const LOGIN_HINT =
  /<form|type=["']password["']|name=["']password["']|sign[ -]?in|log[ -]?in|<input/i;

/** Follow redirects with chain verification OFF — diagnostic path only. */
function probeInsecure(
  url: string,
  timeoutMs: number,
  hops = 5,
): Promise<{ status: number | null; finalUrl: string; body: string; errorCode: string | null }> {
  return new Promise((resolve) => {
    const visit = (current: string, left: number): void => {
      let parsed: URL;
      try {
        parsed = new URL(current);
      } catch {
        resolve({ status: null, finalUrl: current, body: "", errorCode: "ERR_INVALID_URL" });
        return;
      }
      const mod = parsed.protocol === "http:" ? http : https;
      const req = mod.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === "http:" ? 80 : 443),
          path: `${parsed.pathname}${parsed.search}`,
          method: "GET",
          rejectUnauthorized: false,
          timeout: timeoutMs,
          headers: { accept: "text/html,*/*", "user-agent": "qalc-preflight" },
        },
        (res) => {
          const code = res.statusCode ?? null;
          const loc = res.headers.location;
          if (code && code >= 300 && code < 400 && loc && left > 0) {
            res.resume();
            visit(new URL(loc, current).href, left - 1);
            return;
          }
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            if (body.length < 64_000) body += chunk;
          });
          res.on("end", () => resolve({ status: code, finalUrl: current, body, errorCode: null }));
        },
      );
      req.on("timeout", () => {
        req.destroy();
        resolve({ status: null, finalUrl: current, body: "", errorCode: "ETIMEDOUT" });
      });
      req.on("error", (err: NodeJS.ErrnoException) => {
        resolve({
          status: null,
          finalUrl: current,
          body: "",
          errorCode: err.code ?? err.message,
        });
      });
      req.end();
    };
    visit(url, hops);
  });
}

/** GET `url`, following redirects, with a hard timeout. Never throws. */
export async function probeUrl(
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  insecure = false,
): Promise<ProbeResult> {
  const started = Date.now();
  const base: ProbeResult = {
    ok: false,
    status: null,
    finalUrl: null,
    tlsUnverified: false,
    tlsError: null,
    errorCode: null,
    bytes: 0,
    looksLikeLogin: false,
    ms: 0,
  };

  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "text/html,*/*", "user-agent": "qalc-preflight" },
    });
    const body = (await res.text()).slice(0, 64_000);
    return {
      ...base,
      ok: true,
      status: res.status,
      finalUrl: res.url || url,
      bytes: body.length,
      looksLikeLogin: LOGIN_HINT.test(body),
      ms: Date.now() - started,
    };
  } catch (err) {
    const cause = (err as { cause?: NodeJS.ErrnoException }).cause;
    const code = cause?.code ?? (err as Error).name;

    if (code && TLS_CHAIN_CODES.has(code)) {
      // The handshake got far enough to present a certificate: the host is up.
      // Chain verification is switched off ONLY when the caller passed --insecure
      // (known-internal CA). Without it no unverified request is made (RV-1).
      if (!insecure)
        return { ...base, tlsUnverified: true, tlsError: code, errorCode: code, ms: Date.now() - started };
      const retry = await probeInsecure(url, timeoutMs);
      return {
        ...base,
        ok: retry.status !== null,
        status: retry.status,
        finalUrl: retry.finalUrl,
        tlsUnverified: true,
        tlsError: code,
        errorCode: retry.errorCode,
        bytes: retry.body.length,
        looksLikeLogin: LOGIN_HINT.test(retry.body),
        ms: Date.now() - started,
      };
    }
    return { ...base, errorCode: code ?? "UNKNOWN", ms: Date.now() - started };
  }
}

// ===========================================================================
// Check 6 — optional login smoke.
// ===========================================================================

function playwrightAvailable(root: string): { ok: boolean; detail: string; cli: string | null } {
  const local = path.join(root, "node_modules", "@playwright", "test", "package.json");
  if (fs.existsSync(local)) {
    const pkg = readJson(local);
    const v = typeof pkg?.["version"] === "string" ? (pkg["version"] as string) : "?";
    const cli = path.join(root, "node_modules", "@playwright", "test", "cli.js");
    return {
      ok: true,
      detail: `@playwright/test ${v}`,
      cli: fs.existsSync(cli) ? cli : null,
    };
  }
  return { ok: false, detail: "@playwright/test not installed under the app root", cli: null };
}

/**
 * Generate + run a throwaway spec that loads the login route.
 *
 * The scratch directory lives under `outDir` (i.e. inside `ui-graph-out/`),
 * NOT under `os.tmpdir()`, for two reasons that are both load-bearing:
 *
 *  1. Node resolves `@playwright/test` by walking `node_modules` upward from
 *     the importing file. On Windows the temp dir is routinely on a different
 *     volume from the app (`C:\…\Temp` vs `e:\idv_master\…`), so a generated
 *     config in tmpdir can never reach the app's `node_modules` and dies with
 *     "Cannot find module '@playwright/test'". Under `outDir` the walk goes
 *     `ui-graph-out/` → app root → `node_modules/`, which always resolves.
 *  2. gate-policy §5.7 — a `check`-mode run writes nothing outside
 *     `ui-graph-out/` and `runs/`. A scratch dir in the app root would break
 *     that invariant; one inside `ui-graph-out/` honours it.
 *
 * The directory is removed in `finally` either way.
 */
function runLoginSmoke(
  root: string,
  outDir: string,
  url: string,
  timeoutMs: number,
): { status: CheckStatus; detail: string; data: Record<string, unknown> } {
  const avail = playwrightAvailable(root);
  if (!avail.ok)
    return {
      status: "warn",
      detail: `login smoke skipped — ${avail.detail}`,
      data: { skipped: true, reason: "playwright-absent" },
    };

  fs.mkdirSync(outDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(outDir, ".qalc-smoke-"));
  try {
    const specFile = path.join(dir, "login.smoke.spec.ts");
    const configFile = path.join(dir, "smoke.config.ts");
    // `ignoreHTTPSErrors` mirrors the reachability finding: the QA hosts serve
    // an incomplete chain, and a smoke that fails on TLS proves nothing.
    fs.writeFileSync(
      configFile,
      [
        `import { defineConfig } from "@playwright/test";`,
        `export default defineConfig({`,
        `  testDir: ${JSON.stringify(dir)},`,
        `  timeout: ${timeoutMs * 2},`,
        `  retries: 0,`,
        `  workers: 1,`,
        `  reporter: "line",`,
        `  use: {`,
        `    baseURL: ${JSON.stringify(url)},`,
        `    ignoreHTTPSErrors: true,`,
        `    headless: ${process.env["E2E_HEADLESS"] === "0" ? "false" : "true"},`,
        `  },`,
        `});`,
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      specFile,
      [
        `import { test, expect } from "@playwright/test";`,
        ``,
        `// QALC preflight smoke — generated, throwaway. Proves the login route`,
        `// renders an interactable form. It authenticates nothing and reads no`,
        `// credential: a failing login is a stage-0 finding, not a test.`,
        `test("login route renders a form", async ({ page }) => {`,
        `  const res = await page.goto(${JSON.stringify(url)}, { waitUntil: "domcontentloaded" });`,
        `  expect(res, "no response from the target").not.toBeNull();`,
        `  expect(res!.status(), "target returned a server error").toBeLessThan(500);`,
        `  const fields = page.locator("input, form");`,
        `  await expect(fields.first()).toBeVisible({ timeout: ${timeoutMs} });`,
        `});`,
        "",
      ].join("\n"),
      "utf8",
    );

    // Windows: `npx` is `npx.cmd`, and since the CVE-2024-27980 fix Node
    // refuses to spawn a .cmd without `shell: true` (EINVAL). Prefer the app's
    // own CLI entry invoked with the current Node binary — no shell, no PATH
    // lookup, and provably the Playwright the app has installed.
    const env: NodeJS.ProcessEnv = { ...process.env, UI_TRACE: "0" };
    const win = process.platform === "win32";
    const pwArgs = ["test", "--config", configFile];
    const proc = avail.cli
      ? spawnSync(process.execPath, [avail.cli, ...pwArgs], {
          cwd: root,
          env,
          encoding: "utf8",
          timeout: timeoutMs * 6,
          shell: false,
        })
      : spawnSync(win ? "npx.cmd" : "npx", ["playwright", ...pwArgs], {
          cwd: root,
          env,
          encoding: "utf8",
          timeout: timeoutMs * 6,
          shell: win,
        });
    const tail = outputTail(`${proc.stdout ?? ""}\n${proc.stderr ?? ""}`, 6, 600);

    if (proc.error)
      return {
        status: "warn",
        detail: `login smoke could not start — ${proc.error.message}`,
        data: { skipped: true, reason: "spawn-failed" },
      };
    if (proc.status === 0)
      return {
        status: "pass",
        detail: `login smoke passed against ${url} (${avail.detail})`,
        data: { exitCode: 0 },
      };
    return {
      status: "fail",
      detail: `login smoke failed (exit ${proc.status ?? "null"}): ${tail}`,
      data: { exitCode: proc.status, output: tail },
    };
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* a leftover temp dir is not worth failing preflight over */
    }
  }
}

// ===========================================================================
// The preflight itself.
// ===========================================================================

/** Locations searched for the config when `--config` is not given. */
export function defaultConfigCandidates(root: string): string[] {
  return [
    path.join(process.cwd(), "qa-pipeline.config.yaml"),
    path.resolve("e:/QALC/qa-pipeline.config.yaml"),
    path.join(root, "qa-pipeline.config.yaml"),
  ];
}

export async function runPreflight(options: PreflightOptions = {}): Promise<PreflightReport> {
  const at = new Date().toISOString();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const checks: CheckResult[] = [];
  const suite: Suite = options.suite ?? "automation";
  const add = (
    check: string,
    status: CheckStatus,
    detail: string,
    data?: Record<string, unknown>,
  ): void => {
    // Reported as skipped, never omitted (gate-policy invariant §1). The
    // caller's computed status is discarded rather than downgraded: a check
    // that does not apply has no finding to report, only a reason.
    if (!appliesToSuite(check, suite)) {
      checks.push({
        check,
        status: "skip",
        detail: `not applicable to suite ${suite}`,
      });
      return;
    }
    checks.push(data ? { check, status, detail, data } : { check, status, detail });
  };

  // --- config -------------------------------------------------------------
  let configPath: string | null = null;
  let config: YamlValue = null;
  let configError: string | null = null;

  const searchRoot = path.resolve(options.root ?? process.cwd());
  const candidates = options.config ? [path.resolve(options.config)] : defaultConfigCandidates(searchRoot);
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    configPath = c;
    try {
      config = parseYaml(fs.readFileSync(c, "utf8"), c);
    } catch (err) {
      configError = (err as Error).message;
    }
    break;
  }
  if (!configPath) configError = `no qa-pipeline.config.yaml found (looked in: ${candidates.join(", ")})`;

  const resolved = configError ? { error: configError } : resolveApp(config, options.app);
  const appCfg: AppConfig | null = "error" in resolved ? null : resolved;
  if (!appCfg)
    add("config", "fail", `config unusable — ${(resolved as { error: string }).error}`, {
      configPath,
    });
  else
    add("config", "pass", `loaded ${appCfg.name} (short "${appCfg.short}") from ${configPath}`, {
      configPath,
      app: appCfg.name,
    });

  const appName = appCfg?.name ?? options.app ?? "unknown";
  const appShort = appCfg?.short ?? appName;
  const root = path.resolve(options.root ?? appCfg?.root ?? process.cwd());
  const outDir = path.resolve(root, options.out ?? "ui-graph-out");

  // --- check 1: required env var NAMES ------------------------------------
  // Values are never read; `present` means "set and non-empty", nothing more.
  const required: string[] = [];
  if (appCfg?.baseUrlEnv) required.push(appCfg.baseUrlEnv);
  if (appCfg?.apiBaseUrlEnv && !appCfg.defaultApiBaseUrl) required.push(appCfg.apiBaseUrlEnv);
  for (const spec of Object.values(appCfg?.roles ?? {}))
    for (const envName of Object.values(spec)) if (!required.includes(envName)) required.push(envName);

  const isSet = (name: string): boolean => (process.env[name] ?? "").trim().length > 0;
  const missing = required.filter((n) => !isSet(n));
  const present = required.filter((n) => isSet(n));
  const optional: Record<string, boolean> = {};
  for (const name of ["PW_BASE_URL", "E2E_HEADLESS", "UI_TRACE", "UI_TRACE_DIR"])
    optional[name] = isSet(name);

  if (!required.length)
    add("env-vars", "fail", "config declares no role credential env var names to check", {
      required,
    });
  else if (missing.length)
    add(
      "env-vars",
      "fail",
      `${missing.length}/${required.length} required env vars unset: ${missing.join(", ")}`,
      { required, missing, present, optional },
    );
  else
    add("env-vars", "pass", `all ${required.length} required env vars are set: ${required.join(", ")}`, {
      required,
      missing,
      present,
      optional,
    });

  // --- check 2: PLAYWRIGHT_BROWSERS_PATH ----------------------------------
  const browsersPath = (process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? "").trim();
  if (!browsersPath)
    add(
      "browsers-path",
      "fail",
      "PLAYWRIGHT_BROWSERS_PATH is unset — required on this machine; browsers will not be found",
      { set: false },
    );
  else if (browsersPath === "0")
    add("browsers-path", "warn", "PLAYWRIGHT_BROWSERS_PATH=0 — browsers resolved from the package dir", {
      set: true,
      value: "0",
    });
  else {
    let dirOk = false;
    let entries = 0;
    try {
      const st = fs.statSync(browsersPath);
      dirOk = st.isDirectory();
      if (dirOk) entries = fs.readdirSync(browsersPath).filter((e) => /^[a-z_]+-\d+$/i.test(e)).length;
    } catch {
      dirOk = false;
    }
    if (!dirOk)
      add("browsers-path", "fail", `PLAYWRIGHT_BROWSERS_PATH set but not a directory: ${browsersPath}`, {
        set: true,
        path: browsersPath,
        exists: false,
      });
    else if (!entries)
      add(
        "browsers-path",
        "warn",
        `PLAYWRIGHT_BROWSERS_PATH exists but holds no browser builds: ${browsersPath} — run \`npx playwright install\``,
        { set: true, path: browsersPath, exists: true, builds: 0 },
      );
    else
      add("browsers-path", "pass", `PLAYWRIGHT_BROWSERS_PATH → ${browsersPath} (${entries} browser builds)`, {
        set: true,
        path: browsersPath,
        exists: true,
        builds: entries,
      });
  }

  // --- check 3: target reachable ------------------------------------------
  let baseUrl: string | null = null;
  let baseUrlSource: string | null = null;
  if (options.baseUrl) {
    baseUrl = options.baseUrl;
    baseUrlSource = "--base-url";
  } else if (appCfg?.baseUrlEnv && isSet(appCfg.baseUrlEnv)) {
    baseUrl = (process.env[appCfg.baseUrlEnv] ?? "").trim();
    baseUrlSource = `env:${appCfg.baseUrlEnv}`;
  } else if (isSet("PW_BASE_URL")) {
    baseUrl = (process.env["PW_BASE_URL"] ?? "").trim();
    baseUrlSource = "env:PW_BASE_URL";
  } else if (appCfg?.defaultBaseUrl) {
    // Decision 6: the config's QA target is the resolution floor — a bare
    // environment still probes the right host instead of failing blind.
    baseUrl = appCfg.defaultBaseUrl;
    baseUrlSource = "config:default-base-url";
  }

  // Decision 6's production guard: a resolved URL matching a declared
  // production pattern is refused outright — QALC never runs against prod.
  let prodRefused = false;
  if (baseUrl && appCfg?.productionUrlPatterns.length) {
    const hit = appCfg.productionUrlPatterns.find((p) => {
      try {
        return new RegExp(p, "i").test(baseUrl!);
      } catch {
        return baseUrl!.toLowerCase().includes(p.toLowerCase());
      }
    });
    if (hit) {
      add(
        "target-reachable",
        "fail",
        `resolved base URL ${baseUrl} matches production-url-patterns entry "${hit}" — refusing to run against production`,
        { probed: null, source: baseUrlSource },
      );
      baseUrl = null;
      prodRefused = true;
    }
  }

  if (!baseUrl) {
    if (!prodRefused)
      add(
        "target-reachable",
        "fail",
        `no base URL to probe — set ${appCfg?.baseUrlEnv ?? "E2E_BASE_URL"} or PW_BASE_URL, or pass --base-url`,
        { probed: null },
      );
  } else {
    const p = await probeUrl(baseUrl, timeoutMs, !!options.insecure);
    const data: Record<string, unknown> = {
      probed: baseUrl,
      source: baseUrlSource,
      status: p.status,
      finalUrl: p.finalUrl,
      ms: p.ms,
      tlsUnverified: p.tlsUnverified,
      tlsError: p.tlsError,
      looksLikeLogin: p.looksLikeLogin,
    };
    const shape = p.looksLikeLogin ? "login/form page" : "response";
    if (!p.ok)
      add(
        "target-reachable",
        "fail",
        `${baseUrl} unreachable after ${p.ms}ms — ${p.errorCode ?? "no response"}` +
          (p.tlsUnverified ? " (TLS chain unverifiable; set NODE_EXTRA_CA_CERTS, or re-run with --insecure to probe without verification)" : ""),
        data,
      );
    else if ((p.status ?? 0) >= 500)
      add("target-reachable", "fail", `${baseUrl} answered HTTP ${p.status} — target is up but erroring`, data);
    else if (p.tlsUnverified && !options.insecure)
      add(
        "target-reachable",
        "warn",
        `${baseUrl} reachable (HTTP ${p.status}, ${shape}) but its TLS chain is unverifiable by Node (${p.tlsError}) — ` +
          `Playwright needs \`ignoreHTTPSErrors: true\`, or set NODE_EXTRA_CA_CERTS; re-run with --insecure to accept`,
        data,
      );
    else if (p.tlsUnverified)
      add(
        "target-reachable",
        "pass",
        `${baseUrl} reachable (HTTP ${p.status}, ${shape}) — TLS chain accepted unverified per --insecure (${p.tlsError})`,
        data,
      );
    else if ((p.status ?? 0) >= 400)
      add(
        "target-reachable",
        (p.status ?? 0) === 404 ? "warn" : "pass",
        `${baseUrl} answered HTTP ${p.status} — host is up${(p.status ?? 0) === 404 ? ", but the route 404s" : " and the route is guarded, which counts as reachable"}`,
        data,
      );
    else
      add("target-reachable", "pass", `${baseUrl} reachable — HTTP ${p.status}, ${shape}, ${p.ms}ms`, data);
  }

  // --- check 3b: API target (automation + component) ----------------------
  //
  // Real API testing: the automation suite asserts real request/response
  // pairs and the component suite's live mode calls the QA API from jsdom. A
  // run with no reachable API target would silently fall back to "API calls
  // are wait conditions only" — the exact gap this check closes. So an unset,
  // unreachable, erroring or production API URL is a FAIL, never a skip.
  let apiBaseUrl: string | null = null;
  let apiBaseUrlSource: string | null = null;
  if (options.apiBaseUrl) {
    apiBaseUrl = options.apiBaseUrl;
    apiBaseUrlSource = "--api-base-url";
  } else if (appCfg?.apiBaseUrlEnv && isSet(appCfg.apiBaseUrlEnv)) {
    apiBaseUrl = (process.env[appCfg.apiBaseUrlEnv] ?? "").trim();
    apiBaseUrlSource = `env:${appCfg.apiBaseUrlEnv}`;
  } else if (appCfg?.defaultApiBaseUrl) {
    apiBaseUrl = appCfg.defaultApiBaseUrl;
    apiBaseUrlSource = "config:default-api-base-url";
  }
  const apiProdHit =
    apiBaseUrl && appCfg?.productionUrlPatterns.length
      ? appCfg.productionUrlPatterns.find((p) => {
          try {
            return new RegExp(p, "i").test(apiBaseUrl!);
          } catch {
            return apiBaseUrl!.toLowerCase().includes(p.toLowerCase());
          }
        })
      : undefined;
  if (!appCfg?.apiBaseUrlEnv && !appCfg?.defaultApiBaseUrl && !options.apiBaseUrl)
    add(
      "api-target",
      "fail",
      "config declares no `api-base-url-env` (or `default-api-base-url`) for this app — the automation and component suites make real API calls and need the QA API's URL",
      { probed: null },
    );
  else if (apiProdHit) {
    add(
      "api-target",
      "fail",
      `resolved API base URL ${apiBaseUrl} matches production-url-patterns entry "${apiProdHit}" — refusing to make API calls against production`,
      { probed: null, source: apiBaseUrlSource },
    );
    apiBaseUrl = null;
  } else if (!apiBaseUrl)
    add("api-target", "fail", `no API base URL — set ${appCfg?.apiBaseUrlEnv} or pass --api-base-url`, {
      probed: null,
    });
  // Recorded as a skip by `add`; branching here only avoids a network probe a
  // unit run has no use for.
  else if (!appliesToSuite("api-target", suite)) add("api-target", "pass", "not probed");
  else {
    const p = await probeUrl(apiBaseUrl, timeoutMs, !!options.insecure);
    const data: Record<string, unknown> = {
      probed: apiBaseUrl,
      source: apiBaseUrlSource,
      status: p.status,
      ms: p.ms,
      tlsUnverified: p.tlsUnverified,
    };
    if (!p.ok)
      add(
        "api-target",
        "fail",
        `${apiBaseUrl} unreachable after ${p.ms}ms — ${p.errorCode ?? "no response"}` +
          (p.tlsUnverified ? " (TLS chain unverifiable; set NODE_EXTRA_CA_CERTS, or re-run with --insecure to probe without verification)" : ""),
        data,
      );
    else if ((p.status ?? 0) >= 500)
      add("api-target", "fail", `${apiBaseUrl} answered HTTP ${p.status} — the API is up but erroring`, data);
    else if (p.tlsUnverified && !options.insecure)
      add(
        "api-target",
        "warn",
        `${apiBaseUrl} reachable (HTTP ${p.status}) but its TLS chain is unverifiable by Node (${p.tlsError}) — set NODE_EXTRA_CA_CERTS, or re-run with --insecure to accept`,
        data,
      );
    else
      add(
        "api-target",
        "pass",
        `${apiBaseUrl} reachable — HTTP ${p.status}${(p.status ?? 0) >= 400 ? " (root route guarded or absent, host is up)" : ""}, ${p.ms}ms`,
        data,
      );
  }

  // --- check 3c: backend contract -----------------------------------------
  //
  // Request and response bodies come from the BACKEND's contract — an OpenAPI
  // document or the backend repo — never from the frontend under test, which
  // would make every API assertion a characterization test. No contract means
  // no API oracle, so the suites would be back to wait-only API rows.
  {
    const bc = appCfg?.backendContract ?? null;
    const base = configPath ? path.dirname(configPath) : root;
    const resolveLocal = (p: string) => (path.isAbsolute(p) ? p : path.resolve(base, p));
    if (!bc || (!bc.openapi && !bc.repo))
      add(
        "api-contract",
        "fail",
        "config declares no `backend-contract` (`openapi:` path/URL or `repo:` path) — API request/response oracles must come from the backend, never the frontend under test",
      );
    else {
      const problems: string[] = [];
      const found: string[] = [];
      if (bc.openapi) {
        if (/^https?:\/\//i.test(bc.openapi) && !appliesToSuite("api-contract", suite)) {
          found.push(`openapi ${bc.openapi} (not probed for suite ${suite})`);
        } else if (/^https?:\/\//i.test(bc.openapi)) {
          const p = await probeUrl(bc.openapi, timeoutMs, !!options.insecure);
          if (p.ok && (p.status ?? 0) < 400) found.push(`openapi ${bc.openapi} (HTTP ${p.status})`);
          else problems.push(`openapi ${bc.openapi} → ${p.ok ? `HTTP ${p.status}` : (p.errorCode ?? "unreachable")}`);
        } else if (fs.existsSync(resolveLocal(bc.openapi))) found.push(`openapi ${bc.openapi}`);
        else problems.push(`openapi ${resolveLocal(bc.openapi)} does not exist`);
      }
      if (bc.repo) {
        if (fs.existsSync(resolveLocal(bc.repo)) && fs.statSync(resolveLocal(bc.repo)).isDirectory())
          found.push(`backend repo ${bc.repo}`);
        else problems.push(`backend repo ${resolveLocal(bc.repo)} is not a directory`);
      }
      if (problems.length)
        add("api-contract", "fail", `backend contract not readable: ${problems.join("; ")}`, { found, problems });
      else add("api-contract", "pass", `backend contract available: ${found.join("; ")}`, { found });
    }
  }

  // --- check 3d: API auth for jsdom live calls (component) ----------------
  //
  // A browser run authenticates by logging in; a jsdom test calling the API
  // directly needs a bearer token instead. The token lives in the environment
  // only — its NAME is configured, its value is never read into any artefact.
  //
  // A session-broker app (`api-auth.mode: session-broker`) has no token: the
  // broker logs in with the role's credentials and injects the session cookie
  // plus the app-minted headers. Its check is the role env NAMES and the login
  // module; `--probe-auth` additionally logs in and probes through the broker.
  const apiAuth = appCfg?.apiAuth ?? null;
  if (apiAuth && "error" in apiAuth) add("api-auth", "fail", `config \`api-auth\` unusable — ${apiAuth.error}`);
  else if (apiAuth?.mode === "session-broker") {
    const data: Record<string, unknown> = { mode: "session-broker", role: apiAuth.role, loginModule: apiAuth.loginModule };
    const credEnv = roleCredentialEnv(appCfg?.roles ?? {}, apiAuth.role);
    const loginFile = path.resolve(root, apiAuth.loginModule);
    if ("error" in credEnv) add("api-auth", "fail", `session-broker: ${credEnv.error}`, data);
    else {
      const names = [credEnv.usernameEnv, credEnv.passwordEnv];
      data["env"] = names;
      const unset = names.filter((n) => !isSet(n));
      if (unset.length)
        add(
          "api-auth",
          "fail",
          `session-broker: role ${apiAuth.role} login env vars unset: ${unset.join(", ")} — export them for this session (never write them to a file)`,
          data,
        );
      else if (!fs.existsSync(loginFile))
        add("api-auth", "fail", `session-broker: login-module ${apiAuth.loginModule} does not exist under ${root}`, data);
      else if (!exportsName(fs.readFileSync(loginFile, "utf8"), apiAuth.loginExport))
        add("api-auth", "fail", `session-broker: ${apiAuth.loginModule} exports no \`${apiAuth.loginExport}\``, data);
      else if (options.probeAuth && appliesToSuite("api-auth", suite)) {
        const { probeSessionBroker } = await import("./session-broker.js");
        const r = await probeSessionBroker({
          root,
          config: configPath,
          app: appCfg?.name ?? null,
          apiBaseUrl,
          insecure: !!options.insecure,
          log: () => {},
        });
        data["probe"] = { ok: r.ok, status: r.status, path: r.path };
        add("api-auth", r.ok ? "pass" : "fail", `session-broker probe ${r.ok ? "PASS" : "FAIL"}: ${r.detail}`, data);
      } else
        add(
          "api-auth",
          "pass",
          `session-broker: ${names.join(", ")} set; ${apiAuth.loginModule}#${apiAuth.loginExport} present — ` +
            `re-run with --probe-auth to log in and probe through the broker`,
          data,
        );
    }
    // The broker is useless to Karma unless the app's karma config routes the
    // API prefix to it. Read from angular.json / the karma config, never src.
    if (/angular/i.test(String(appCfg?.suites?.["component"]?.["stack"] ?? ""))) {
      const k = inspectKarmaProxy(root, "qalc-staged", apiAuth.apiPrefix, apiAuth.port);
      add("karma-proxy", k.ok ? "pass" : "warn", k.ok ? k.detail : `${k.detail}. Snippet: ${k.snippet.replace(/\s+/g, " ")}`, {
        karmaConfig: k.karmaConfig,
        hasProxies: k.hasProxies,
        snippet: k.snippet,
      });
    }
  } else if (!appCfg?.apiTokenEnv)
    add(
      "api-auth",
      "fail",
      "config declares no `api-token-env` — the automation and component suites call the QA API for real and need a bearer token supplied through the environment",
    );
  else if (!isSet(appCfg.apiTokenEnv))
    add("api-auth", "fail", `${appCfg.apiTokenEnv} is unset — export a QA API token for this session (never write it to a file)`, {
      env: appCfg.apiTokenEnv,
    });
  else add("api-auth", "pass", `${appCfg.apiTokenEnv} is set`, { env: appCfg.apiTokenEnv });

  // --- check 4: artefact freshness ----------------------------------------
  //
  // Each suite has its OWN coverage artefact. `coverage.json` is the E2E one,
  // produced by `ui:coverage` from a browser run; the jsdom suites produce
  // `qa/unit-coverage.json` and `qa/component-coverage.json`. Demanding the
  // automation artefact for a unit run blocks a perfectly ready lane on a file
  // that lane never produces — and, worse, would have the orchestrator run a
  // browser coverage pass to satisfy a check about a jsdom run.
  const graphPath = path.join(outDir, "ui-graph.json");
  const coverageName =
    suite === "unit"
      ? "qa/unit-coverage.json"
      : suite === "component"
        ? "qa/component-coverage.json"
        : "coverage.json";
  const coveragePath = path.join(outDir, coverageName);
  const graphExists = fs.existsSync(graphPath);
  const coverageExists = fs.existsSync(coveragePath);
  const rescan = rescanCommand(root);
  const coverageCmd = coverageCommand(root, suite);
  const newest = newestSourceFile(root);

  // Two spellings, because two emitters. `ui-graph.json` and the automation
  // `coverage.json` write `generatedAt`; the unit and component coverage
  // emitters write `generated`. Reading only the first spelling made this
  // check warn "no readable generatedAt" about an artefact generated sixty
  // seconds earlier — and a gate that is permanently amber is a gate nobody
  // reads.
  const stampOf = (file: string): number | null => {
    const json = readJson(file);
    const raw = json?.["generatedAt"] ?? json?.["generated"];
    if (typeof raw !== "string") return null;
    const t = Date.parse(raw);
    return Number.isNaN(t) ? null : t;
  };

  if (!graphExists || !coverageExists) {
    const absent = [!graphExists ? "ui-graph.json" : null, !coverageExists ? coverageName : null]
      .filter(Boolean)
      .join(" + ");
    // One command per missing artefact, in the order they have to be run — the
    // graph first, because coverage is measured against it — each naming the
    // file it writes. Naming only the rescan command, as this once did, told a
    // reader with a perfectly good graph and no coverage file to re-run the
    // scan, which cannot produce the file they are missing.
    const fix = [
      !graphExists ? `\`${rescan}\` (writes ui-graph.json)` : null,
      !coverageExists ? `\`${coverageCmd}\` (writes ${coverageName})` : null,
    ]
      .filter(Boolean)
      .join(", then ");
    add("artifact-freshness", "fail", `missing ${absent} under ${outDir} — run ${fix}`, {
      outDir,
      graph: graphExists,
      coverage: coverageExists,
      rescan,
      coverageCommand: coverageCmd,
    });
  } else {
    const graphAt = stampOf(graphPath);
    const covAt = stampOf(coveragePath);
    const data: Record<string, unknown> = {
      outDir,
      graphGeneratedAt: graphAt ? new Date(graphAt).toISOString() : null,
      coverageGeneratedAt: covAt ? new Date(covAt).toISOString() : null,
      newestSource: newest.file,
      newestSourceAt: newest.mtimeMs ? new Date(newest.mtimeMs).toISOString() : null,
      sourceFilesScanned: newest.scanned,
      sourceDirs: newest.dirs,
      rescan,
    };
    const reasons: string[] = [];
    if (graphAt === null) reasons.push("ui-graph.json has no readable generatedAt");
    else if (newest.mtimeMs > graphAt)
      reasons.push(`ui-graph.json predates ${path.relative(root, newest.file ?? "")}`);
    if (covAt === null) reasons.push(`${coverageName} has no readable generated/generatedAt`);
    else if (graphAt !== null && covAt < graphAt) reasons.push(`${coverageName} is older than ui-graph.json`);
    else if (newest.mtimeMs > (covAt ?? 0))
      reasons.push(`${coverageName} predates ${path.relative(root, newest.file ?? "")}`);

    if (reasons.length) {
      // Same reasoning as the missing-artefact branch: a stale coverage file is
      // not fixed by re-scanning. Both commands are named when both are stale,
      // in the order they have to run.
      const graphStale = reasons.some((r) => r.startsWith("ui-graph.json"));
      const covStale = reasons.some((r) => r.startsWith(coverageName));
      const fix = [graphStale ? rescan : null, covStale ? coverageCmd : null].filter(
        Boolean,
      ) as string[];
      add(
        "artifact-freshness",
        "warn",
        `artefacts are stale — ${reasons.join("; ")}; re-run ${(fix.length ? fix : [rescan])
          .map((c) => `\`${c}\``)
          .join(" then ")}`,
        data,
      );
    }
    else
      add(
        "artifact-freshness",
        "pass",
        `artefacts current — graph ${data["graphGeneratedAt"] as string} is newer than all ${newest.scanned} source files`,
        data,
      );
  }

  // --- check 5: spec dir ---------------------------------------------------
  const specDirRel = appCfg?.specDir ?? "client/e2e/qalc";
  const specDir = path.resolve(root, specDirRel);
  const conventionsRel = appCfg?.conventions ?? null;
  const conventions = conventionsRel ? path.resolve(root, conventionsRel) : null;
  const conventionsOk = conventions ? fs.existsSync(conventions) : false;
  {
    const data: Record<string, unknown> = {
      specDir,
      exists: fs.existsSync(specDir),
      conventions,
      conventionsExists: conventionsOk,
    };
    let status: CheckStatus = "pass";
    let detail: string;
    if (fs.existsSync(specDir)) {
      if (!fs.statSync(specDir).isDirectory()) {
        status = "fail";
        detail = `spec-dir path exists but is a file: ${specDir}`;
      } else {
        const specs = fs.readdirSync(specDir).filter((f) => /\.spec\.ts$/.test(f)).length;
        data["specFiles"] = specs;
        detail = `spec-dir ${specDirRel} exists (${specs} spec files)`;
      }
    } else {
      // Not a failure: the transcriber creates it. It IS a failure if the
      // parent chain is unwritable, because that surfaces at stage 3 instead.
      let parent = path.dirname(specDir);
      while (parent && !fs.existsSync(parent) && parent !== path.dirname(parent))
        parent = path.dirname(parent);
      const writable = ((): boolean => {
        try {
          fs.accessSync(parent, fs.constants.W_OK);
          return true;
        } catch {
          return false;
        }
      })();
      data["nearestExistingParent"] = parent;
      data["parentWritable"] = writable;
      status = writable ? "warn" : "fail";
      detail = writable
        ? `spec-dir ${specDirRel} does not exist yet — will be created under ${parent}`
        : `spec-dir ${specDirRel} cannot be created — ${parent} is not writable`;
    }
    if (status === "pass" && !conventionsOk)
      detail += `; qa-conventions.md missing at ${conventionsRel ?? "(unconfigured)"} — the designer needs it (target-packet §1.1)`;
    if (!conventionsOk && status === "pass") status = "warn";
    add("spec-dir", status, detail, data);
  }

  // --- check 6: published data requirements --------------------------------
  // The per-app credential manifest (ui:data-needs) tells the dev running this
  // exactly which credentials to supply. Missing ones are a WARN, not a fail:
  // targets needing them queue/park with a named reason instead of blocking
  // every other flow. The role env vars in check 1 remain the hard requirement.
  {
    const manifestPath = path.join(outDir, "qa", "data-requirements.json");
    if (!fs.existsSync(manifestPath)) {
      add(
        "data-requirements",
        "warn",
        `no credential manifest at qa/data-requirements.json — run \`npm run ui:data-needs\` to publish which credentials this app's tests need`,
        { manifest: manifestPath, exists: false },
      );
    } else {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
          credentials?: { label: string; suggestedEnvVar: string | null; component: string }[];
          fileFixtures?: unknown[];
        };
        const creds = (manifest.credentials ?? []).filter((c) => c.suggestedEnvVar);
        const unset = creds.filter((c) => !(process.env[c.suggestedEnvVar!] ?? "").trim());
        const data: Record<string, unknown> = {
          manifest: manifestPath,
          total: creds.length,
          set: creds.length - unset.length,
          missing: unset.map((c) => ({ envVar: c.suggestedEnvVar, label: c.label, component: c.component })),
          fileFixtures: (manifest.fileFixtures ?? []).length,
        };
        if (!creds.length)
          add("data-requirements", "pass", "manifest published — this app's flows need no credentials", data);
        else if (!unset.length)
          add("data-requirements", "pass", `all ${creds.length} published credentials present in the environment`, data);
        else {
          const shown = unset.slice(0, 6).map((c) => `${c.suggestedEnvVar} (${c.component})`);
          const more = unset.length > shown.length ? ` … +${unset.length - shown.length} more` : "";
          add(
            "data-requirements",
            "warn",
            `${creds.length - unset.length}/${creds.length} published credentials set — flows needing the rest will queue: ${shown.join(", ")}${more}. Full list: qa/data-requirements.md`,
            data,
          );
        }
      } catch (err) {
        add("data-requirements", "warn", `manifest unreadable (${String(err)}) — regenerate with \`npm run ui:data-needs\``, {
          manifest: manifestPath,
        });
      }
    }
  }

  // --- check 7: declared provisioners ---------------------------------------
  // Page-made credentials (a generated API key, the user-side shortcode minted
  // on the admin side) are created by provisioner scripts AFTER preflight
  // green. Here we only verify the declarations are runnable and report which
  // exports the environment already carries.
  {
    const specs = provisionersOf(appNodeOf(config, options.app ?? appCfg?.name));
    if (specs.length) {
      const rows = specs.map((s) => {
        const scriptOk = fs.existsSync(path.resolve(root, s.script));
        const satisfied = s.exports.length > 0 && s.exports.every((e) => isSet(e));
        return { ...s, scriptOk, satisfied };
      });
      const broken = rows.filter((r) => !r.scriptOk && !r.optional);
      const pending = rows.filter((r) => r.scriptOk && !r.satisfied);
      const data: Record<string, unknown> = {
        declared: rows.map((r) => ({
          name: r.name,
          script: r.script,
          exports: r.exports,
          scriptExists: r.scriptOk,
          exportsAlreadySet: r.satisfied,
          optional: r.optional,
        })),
      };
      if (broken.length)
        add(
          "provisioners",
          "fail",
          `${broken.length} provisioner script(s) missing: ${broken.map((b) => `${b.name} (${b.script})`).join(", ")}`,
          data,
        );
      else if (pending.length)
        add(
          "provisioners",
          "pass",
          `${specs.length} declared; ${pending.length} will run after preflight to mint: ${pending.flatMap((p) => p.exports).join(", ")}`,
          data,
        );
      else
        add("provisioners", "pass", `${specs.length} declared — every export already present; nothing to mint`, data);
    }
  }

  // --- check 8: optional login smoke --------------------------------------
  if (options.smoke) {
    if (!baseUrl)
      add("login-smoke", "warn", "login smoke skipped — no base URL resolved", {
        skipped: true,
        reason: "no-base-url",
      });
    else {
      const smoke = runLoginSmoke(root, outDir, baseUrl, timeoutMs);
      add("login-smoke", smoke.status, smoke.detail, smoke.data);
    }
  }

  // --- checks 9-11: the jsdom suites' own prerequisites (T2.6) -------------
  // The unit/component equivalents of spec-dir, the browser binary and the
  // runner config. Without these the board would only *skip* the automation
  // checks for a jsdom run, which is half the job — it must also say what a
  // jsdom run actually needs.
  {
    const suiteCfg = appCfg?.suites?.[suite];

    // 9. the suite's own directories and conventions
    const dirRel = typeof suiteCfg?.dir === "string" ? suiteCfg.dir : null;
    const stagedRel = typeof suiteCfg?.staged === "string" ? suiteCfg.staged : null;
    const conv = typeof suiteCfg?.conventions === "string" ? suiteCfg.conventions : null;
    if (!dirRel) {
      add("suite-dir", "fail", `no \`${suite}.dir\` configured — the emitter has nowhere to place a test`);
    } else {
      const exists = fs.existsSync(path.join(root, dirRel));
      const convOk = conv ? fs.existsSync(path.join(root, conv)) : false;
      let s: CheckStatus = exists ? "pass" : "warn";
      let d = exists ? `${dirRel} exists` : `${dirRel} does not exist yet — will be created`;
      if (stagedRel) d += `; staged at ${stagedRel}`;
      if (!convOk) {
        s = "warn";
        d += `; conventions missing at ${conv ?? "(unconfigured)"} — both agents HALT without it`;
      }
      add("suite-dir", s, d, {
        dir: dirRel,
        staged: stagedRel,
        conventions: conv,
        conventionsPresent: convOk,
      });
    }

    // 10. the app's OWN vitest binary. Decision 36 reuses the app's config, so
    //     borrowing another app's runner would silently change the world the
    //     test runs in.
    // The runner is whatever the app's stack uses: vitest for React/Vite,
    // the Angular CLI for Karma. Decision 36 is about running on the APP's own
    // runner, not about which runner that is — so probe for the one this app
    // actually has rather than failing a perfectly good Angular project for
    // not being a Vite project.
    const isAngular = fs.existsSync(path.join(root, "angular.json"));
    const bin = (name: string) =>
      path.join(root, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
    const wanted = isAngular ? "ng" : "vitest";
    const hasRunner = fs.existsSync(bin(wanted));
    add(
      "vitest-runner",
      hasRunner ? "pass" : "fail",
      hasRunner
        ? `${wanted} present at node_modules/.bin/${wanted}${isAngular ? " (Angular CLI + Karma)" : ""}`
        : `no ${wanted} at node_modules/.bin — this suite runs on the app's own runner (decision 36); install it here`,
      { stack: isAngular ? "angular" : "react", runner: wanted },
    );

    // 11. the staged project (decision 55). A staged file sits outside the
    //     default glob by design, so without a way to select it a generated
    //     test collects ZERO tests and still exits cleanly — which reads as
    //     "0/0 passed".
    //
    //     Angular selects it with a `configurations.qalc-staged` entry on the
    //     test target, pointing at QALC's own entry and tsconfig; vitest with a
    //     `qalc-staged` project or a separate staged config. Same requirement,
    //     different mechanism.
    if (isAngular) {
      const ajPath = path.join(root, "angular.json");
      let cfg: Record<string, unknown> | null = null;
      try {
        const aj = JSON.parse(fs.readFileSync(ajPath, "utf8")) as {
          projects?: Record<string, { architect?: Record<string, { configurations?: Record<string, Record<string, unknown>> }> }>;
        };
        cfg = Object.values(aj.projects ?? {})[0]?.architect?.["test"]?.configurations?.["qalc-staged"] ?? null;
      } catch {
        cfg = null;
      }
      const mainFile = typeof cfg?.["main"] === "string" ? (cfg["main"] as string) : null;
      const tsFile = typeof cfg?.["tsConfig"] === "string" ? (cfg["tsConfig"] as string) : null;
      const missing = [
        !cfg ? "no `architect.test.configurations.qalc-staged` in angular.json" : null,
        mainFile && !fs.existsSync(path.join(root, mainFile)) ? `main \`${mainFile}\` does not exist` : null,
        tsFile && !fs.existsSync(path.join(root, tsFile)) ? `tsConfig \`${tsFile}\` does not exist` : null,
        cfg && !mainFile ? "the configuration declares no `main`" : null,
      ].filter((x): x is string => x !== null);

      add(
        "staged-project",
        missing.length ? "fail" : "pass",
        missing.length
          ? `${missing.join("; ")} — a staged test would collect ZERO tests and still exit cleanly (decision 55)`
          : `\`qalc-staged\` test configuration wired to ${mainFile} + ${tsFile}`,
        { configuration: cfg ?? null, missing },
      );

      // 11b. the Karma browser. `karma-browser` is optional (default
      //      ChromeHeadless); a custom launcher must be declared in the app's
      //      karma config, which is an app change made via handover — so a
      //      missing one WARNS, like `karma-proxy`, rather than failing.
      const kb = karmaBrowserOf(suiteCfg);
      if ("error" in kb) add("karma-browser", "fail", `config \`${suite}.${kb.error}\``);
      else if (!kb.configured)
        add("karma-browser", "pass", `no \`${suite}.karma-browser\` configured — ui:karma-run launches ${kb.browser}`, {
          browser: kb.browser,
          configured: false,
        });
      else {
        const l = inspectKarmaLauncher(root, "qalc-staged", kb.browser);
        add("karma-browser", l.ok ? "pass" : "warn", l.ok ? l.detail : `${l.detail}. Snippet: ${l.snippet.replace(/\s+/g, " ")}`, {
          browser: kb.browser,
          configured: true,
          karmaConfig: l.karmaConfig,
          builtIn: l.builtIn,
          snippet: l.snippet,
        });
      }
    } else {
    const cfgFiles = ["vitest.config.ts", "vitest.config.js"]
      .map((n) => path.join(root, n))
      .filter((p) => fs.existsSync(p));
    const stagedCfg =
      typeof suiteCfg?.["staged-vitest-config"] === "string"
        ? (suiteCfg["staged-vitest-config"] as string)
        : null;

    if (!cfgFiles.length) {
      add("staged-project", "fail", "no vitest.config.ts — nothing to attach the staged project to");
    } else {
      const declares = (p: string): boolean => {
        const text = fs.readFileSync(p, "utf8");
        return /projects\s*:/.test(text) && /qalc-staged/.test(text);
      };
      const missing = cfgFiles.filter((p) => !declares(p)).map((p) => path.basename(p));
      if (!missing.length)
        add(
          "staged-project",
          "pass",
          `\`qalc-staged\` project declared in ${cfgFiles.map((p) => path.basename(p)).join(" + ")}`,
        );
      else if (stagedCfg && fs.existsSync(path.join(root, stagedCfg)))
        add("staged-project", "pass", `staged config at ${stagedCfg}`);
      else
        add(
          "staged-project",
          "fail",
          `no \`qalc-staged\` project in ${missing.join(" + ")} — a staged test would collect ZERO tests and still exit cleanly (decision 55)`,
          { configs: cfgFiles.map((p) => path.basename(p)), missing },
        );
    }
    }
  }

  // --- check: staged-excluded-from-build -----------------------------------
  //
  // Does QALC's staged directory break the APP'S OWN BUILD?
  //
  // Angular's build tsconfig includes `src/**/*.ts` and excludes the app's own
  // test files by name — typically `test.ts` and `**/*.spec.ts`. QALC's staged
  // files are `*.staged.ts` and match neither, so `ng build` and `ng serve`
  // compile them, hit the Jasmine globals they use, and FAIL:
  //
  //   error TS2593: Cannot find name 'describe'.
  //   error TS2304: Cannot find name 'beforeEach'.
  //
  // Found by trying to `ng serve` an app QALC had been installed into. The
  // isolation promise was that a staged file can never redden a developer's
  // run, and it held for `ng test` — the spec glob genuinely does not match
  // them. Nobody checked the BUILD, which is worse: a broken build stops
  // everything, not just the tests.
  //
  // The fix is one line in a file QALC does not own, so this reports it
  // precisely rather than applying it.
  {
    const suiteCfg = (appCfg?.suites?.[suite] ?? {}) as Record<string, unknown>;
    const stagedDir = typeof suiteCfg["staged"] === "string" ? (suiteCfg["staged"] as string) : null;
    const buildTsconfigs = ["src/tsconfig.app.json", "tsconfig.app.json"]
      .map((f) => path.join(root, f))
      .filter((f) => fs.existsSync(f));

    if (!stagedDir || !buildTsconfigs.length) {
      add(
        "staged-excluded-from-build",
        "pass",
        buildTsconfigs.length
          ? "no staged dir configured for this suite — nothing can leak into the build"
          : "no Angular build tsconfig found — this check applies to `ng build` only",
        {},
      );
    } else {
      const stagedUnderSrc = stagedDir.replace(/\\/g, "/").startsWith("src/");
      const excluded = buildTsconfigs.filter((f) => {
        const raw = fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "");
        // BOTH the staged specs AND QALC's own Karma entry.
        //
        // Excluding only `*.staged.ts` moved the build failure one file over:
        // `src/test-qalc.ts` uses the same Jasmine globals and leaks the same
        // way. A check that passes while the build still fails is worse than
        // no check, so this requires both.
        return /\.staged\./.test(raw) && /test-qalc/.test(raw);
      });
      if (!stagedUnderSrc)
        add(
          "staged-excluded-from-build",
          "pass",
          `staged dir \`${stagedDir}\` is outside the build's source root`,
          { stagedDir },
        );
      else if (excluded.length === buildTsconfigs.length)
        add(
          "staged-excluded-from-build",
          "pass",
          `staged files are excluded from ${buildTsconfigs.map((f) => path.relative(root, f)).join(", ")}`,
          { stagedDir },
        );
      else {
        // Name exactly what each file is missing. The check requires BOTH
        // exclusions, and a message naming only `*.staged.ts` sent an app that
        // already had it to apply a fix that fixes nothing.
        const missing = buildTsconfigs
          .filter((f) => !excluded.includes(f))
          .map((f) => {
            const raw = fs.readFileSync(f, "utf8");
            const need = [
              ...(/\.staged\./.test(raw) ? [] : [`"**/*.staged.ts"`]),
              ...(/test-qalc/.test(raw) ? [] : [`"test-qalc.ts"` + (f.includes("src") ? "" : ` (i.e. \`src/test-qalc.ts\`)`)]),
            ];
            return { file: path.relative(root, f).replace(/\\/g, "/"), need };
          });
        add(
          "staged-excluded-from-build",
          "fail",
          `QALC's test files will BREAK \`ng build\` and \`ng serve\`: \`${stagedDir}\` and QALC's ` +
            `Karma entry \`src/test-qalc.ts\` sit under the build's source root, and ` +
            missing.map((m) => `${m.file} does not exclude ${m.need.join(" or ")}`).join("; ") +
            `. The compiler reaches the Jasmine globals those files use and fails with ` +
            `TS2593/TS2304. Fix: add ${[...new Set(missing.flatMap((m) => m.need))].join(" and ")} ` +
            `to that file's \`exclude\` array, beside the \`"**/*.spec.ts"\` already there. That ` +
            `file belongs to the app, so QALC reports this rather than editing it.`,
          { stagedDir, buildTsconfigs: buildTsconfigs.map((f) => path.relative(root, f)), missing },
        );
      }
    }
  }

  // --- check: harness-boot -------------------------------------------------
  //
  // Can the test harness load AT ALL? The facts come from `harness.ts`; what
  // differs here is the judgement.
  //
  // QALC runs through the `qalc-staged` configuration's own entry. If that
  // boots, QALC can run, and a broken entry belonging to the app is a finding
  // to report rather than a reason to block a QA run that does not use it.
  // Failing the run over someone else's bug would be the gate crying wolf,
  // and a gate that cries wolf gets ignored. `promote` reads the SAME report
  // and reaches the opposite verdict, for the opposite reason -- see there.
  {
    const h = inspectAngularHarness(root);
    if (!h.applicable) {
      // vitest/jsdom: the equivalent boot risk is a setupFile that does not
      // exist, which vitest reports clearly rather than silently -- so this is
      // a pass with a stated reason rather than an unchecked gap.
      add(
        "harness-boot",
        "pass",
        "no angular.json — vitest reports a missing setupFile or config error directly, so a silent zero-test run is not the failure mode here",
        {},
      );
    } else if (h.brokenQalc.length)
      add(
        "harness-boot",
        "fail",
        `QALC's own test entry cannot load: ${h.brokenQalc.join("; ")}. ${ZONE_DIAGNOSIS}`,
        { entries: h.entries.map((e) => e.file), broken: [...h.brokenQalc, ...h.brokenApp], polyfillsDeclared: h.polyfillsDeclared },
      );
    else if (h.brokenApp.length)
      add(
        "harness-boot",
        "warn",
        `QALC's entry loads, but the APP's own does not: ${h.brokenApp.join("; ")}. ${ZONE_DIAGNOSIS} ` +
          `This does not block a QALC run — QALC uses its own entry — but it means the app's existing suite ` +
          `executes ZERO tests while its CI reports success, and any test PROMOTED into that suite will not run ` +
          `either. Report it to the app team.`,
        { entries: h.entries.map((e) => e.file), appBroken: h.brokenApp, polyfillsDeclared: h.polyfillsDeclared },
      );
    else if (h.entries.length)
      add(
        "harness-boot",
        "pass",
        `${h.entries.length} test entr${h.entries.length === 1 ? "y" : "ies"} can load (${h.ok.join(", ")})`,
        { entries: h.ok, polyfillsDeclared: h.polyfillsDeclared },
      );
    else
      add(
        "harness-boot",
        "warn",
        "angular.json present but no test target `main` found — cannot check whether the harness boots",
        {},
      );
  }

  // --- report --------------------------------------------------------------
  const counts = {
    pass: checks.filter((c) => c.status === "pass").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
    skip: checks.filter((c) => c.status === "skip").length,
  };

  return {
    tool: "ui:preflight",
    version: VERSION,
    app: appName,
    suite,
    appShort,
    root,
    configPath,
    at,
    ok: counts.fail === 0,
    counts,
    checks,
    hashes: {
      config: configPath ? sha256File(configPath) : null,
      graph: graphExists ? contentHashFile(graphPath) : null,
      "coverage-baseline": coverageExists ? contentHashFile(coveragePath) : null,
    },
    artifacts: {
      outDir,
      graph: graphExists ? graphPath : null,
      coverage: coverageExists ? coveragePath : null,
      specDir,
      conventions,
    },
    baseUrl,
    baseUrlSource,
    apiBaseUrl,
    apiBaseUrlSource,
    envVars: { required, missing, present, optional },
    rescanCommand: rescan,
  };
}

// ===========================================================================
// CLI.
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1]?.startsWith("--")
    ? (process.argv[i + 1] as string)
    : fallback;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

const USAGE = `
ui:preflight — QALC stage-0 environment gate

  npx tsx preflight.ts [options]

  --root <dir>        app root (default: the config's root for --app, else cwd)
  --config <file>     qa-pipeline.config.yaml (default: ./ then e:/QALC/ then <root>/)
  --app <name>        app key or short name from the config's apps: block
  --out <dir>         graph output dir under root (default: ui-graph-out)
  --base-url <url>    override the target URL (precedence: flag > config env > PW_BASE_URL)
  --api-base-url <url> override the QA API URL (precedence: flag > api-base-url-env > default-api-base-url)
  --suite <name>      unit | component | automation (default: automation).
                      Checks that cannot apply to the suite are reported SKIP.
  --smoke             also run a generated Playwright login smoke
  --insecure          accept an unverifiable TLS chain as pass, not warn
  --probe-auth        session-broker apps: log in, one read-only GET through the broker
  --timeout <ms>      per-probe timeout (default: ${DEFAULT_TIMEOUT_MS})
  --json              emit the machine report on stdout instead of a table
  --help              this text

Exit code: 1 if any check failed, else 0. Warnings never fail the run.
`;

const STATUS_MARK: Record<CheckStatus, string> = { pass: "PASS", fail: "FAIL", warn: "WARN", skip: "SKIP" };

export function renderTable(report: PreflightReport): string {
  const L: string[] = [];
  L.push("");
  L.push(`ui:preflight — ${report.app} (${report.appShort})`);
  L.push(`  root    ${report.root}`);
  L.push(`  config  ${report.configPath ?? "(none found)"}`);
  L.push(`  target  ${report.baseUrl ?? "(unresolved)"}${report.baseUrlSource ? `  [${report.baseUrlSource}]` : ""}`);
  L.push("");

  const width = Math.max(...report.checks.map((c) => c.check.length), 6);
  L.push(`  ${"CHECK".padEnd(width)}  STATUS  DETAIL`);
  L.push(`  ${"-".repeat(width)}  ------  ${"-".repeat(56)}`);
  for (const c of report.checks) {
    // Wrap the detail so a long remediation stays readable in a terminal.
    const words = c.detail.split(" ");
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      if ((cur + " " + w).trim().length > 88) {
        lines.push(cur.trim());
        cur = w;
      } else cur += ` ${w}`;
    }
    if (cur.trim()) lines.push(cur.trim());
    L.push(`  ${c.check.padEnd(width)}  ${STATUS_MARK[c.status].padEnd(6)}  ${lines[0] ?? ""}`);
    for (const extra of lines.slice(1)) L.push(`  ${" ".repeat(width)}          ${extra}`);
  }

  L.push("");
  L.push(
    `  ${report.counts.pass} pass · ${report.counts.warn} warn · ${report.counts.fail} fail` +
      (report.counts.skip ? ` · ${report.counts.skip} skip (not applicable to suite ${report.suite})` : ""),
  );
  if (report.hashes.graph)
    L.push(`  graph-hash    ${report.hashes.graph.slice(0, 16)}…  (run-state hashes.graph)`);
  if (report.hashes["coverage-baseline"])
    L.push(
      `  coverage-hash ${report.hashes["coverage-baseline"].slice(0, 16)}…  (run-state hashes.coverage-baseline)`,
    );
  if (report.hashes.config)
    L.push(`  config-hash   ${report.hashes.config.slice(0, 16)}…  (run-state config-hash)`);
  L.push("");
  L.push(report.ok ? "  PREFLIGHT OK — the run may proceed." : "  PREFLIGHT FAILED — stage 0 blocks the run.");
  L.push("");
  return L.join("\n");
}

async function runCli(): Promise<void> {
  if (flag("help")) {
    process.stdout.write(USAGE);
    return;
  }
  const timeoutRaw = arg("timeout", null);
  // An unrecognised --suite used to fall back to `automation` silently, so a
  // typo (`--suite units`) ran the browser/credential checks against a jsdom
  // suite and failed it for reasons that could not apply (F5). A value that
  // is not a suite is a usage error, never a guess.
  const suiteArg = arg("suite", null);
  if (suiteArg !== null && !(ALL_SUITES as string[]).includes(suiteArg)) {
    console.error(`[ui:preflight] --suite ${suiteArg} is not a suite. Use one of: ${ALL_SUITES.join(", ")}.`);
    process.exitCode = 2;
    return;
  }
  const report = await runPreflight({
    root: arg("root", null) ?? undefined,
    app: arg("app", null) ?? undefined,
    suite: (suiteArg as Suite | null) ?? "automation",
    config: arg("config", null),
    out: arg("out", null) ?? undefined,
    baseUrl: arg("base-url", null),
    apiBaseUrl: arg("api-base-url", null),
    smoke: flag("smoke"),
    insecure: flag("insecure"),
    probeAuth: flag("probe-auth"),
    timeoutMs: timeoutRaw ? Number.parseInt(timeoutRaw, 10) : undefined,
  });

  if (flag("json")) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(renderTable(report));

  process.exitCode = report.ok ? 0 : 1;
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

if (isMainModule()) void runCli();
