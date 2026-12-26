/**
 * How the component suite's live mode authenticates against the QA API.
 *
 * Two modes, chosen per app by the optional `api-auth:` block:
 *
 *   bearer (default, and the meaning of an absent block)
 *     A token in the env var named by `api-token-env`. Unchanged behaviour for
 *     every app that predates this module.
 *
 *   session-broker
 *     The API authenticates with a login session cookie PLUS a header the app's
 *     own HTTP interceptor mints per request in the browser (pwdapp: `encht`, an
 *     RSA-encrypted timestamp). QA cannot mint that header, so `ui:session-broker`
 *     logs in through the app's own E2E login function, keeps the page alive,
 *     harvests the cookie and the newest minted header from the app's own
 *     requests, and serves a local proxy that injects them.
 *
 *   api-auth:
 *     mode: session-broker
 *     role: admin                       # roles.<role> holds the login env NAMES
 *     login-module: e2e/qalc/fixtures.ts
 *     login-export: login
 *     login-arg: env-names              # env-names {usernameEnv,passwordEnv} | values {username,password}
 *     harvest-headers: [encht]
 *     refresh-ms: 15000
 *     api-prefix: /xwdapi
 *     port: 9877
 *     warm-route: /secret-vault         # opened to make the app send a fresh request
 *     probe-request: Project/getProjects  # --probe replays the app's own newest GET matching this
 *
 * Importing this module has NO side effects. Values are NAMES and paths only;
 * no credential value ever passes through here.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface BearerAuth {
  mode: "bearer";
  /** Env var NAME holding the bearer token; null when the config declares none. */
  tokenEnv: string | null;
}

export interface SessionBrokerAuth {
  mode: "session-broker";
  role: string;
  loginModule: string;
  loginExport: string;
  /** What the login function takes as its second argument. */
  loginArg: "env-names" | "values";
  harvestHeaders: string[];
  refreshMs: number;
  apiPrefix: string;
  port: number;
  warmRoute: string | null;
  probeRequest: string | null;
}

export type ApiAuth = BearerAuth | SessionBrokerAuth;

export const SESSION_BROKER_DEFAULTS = {
  loginExport: "login",
  loginArg: "env-names" as const,
  harvestHeaders: [] as string[],
  refreshMs: 15_000,
  port: 9877,
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Parse an app node's `api-auth` block. Total: a malformed block yields
 * `{ error }`, never a silent fallback to bearer — falling back would send a
 * session-broker app into a token check it can never pass, for a reason no one
 * can see.
 */
export function parseApiAuth(appNode: unknown): ApiAuth | { error: string } {
  const node = isObj(appNode) ? appNode : {};
  const tokenEnv = typeof node["api-token-env"] === "string" ? (node["api-token-env"] as string) : null;
  const block = node["api-auth"];
  if (block === undefined || block === null) return { mode: "bearer", tokenEnv };
  if (!isObj(block)) return { error: "`api-auth` must be a mapping" };
  const mode = block["mode"] ?? "bearer";
  if (mode === "bearer") return { mode: "bearer", tokenEnv };
  if (mode !== "session-broker")
    return { error: `api-auth.mode "${String(mode)}" is not a mode (bearer | session-broker)` };

  const str = (k: string): string | null => (typeof block[k] === "string" && (block[k] as string).trim() ? (block[k] as string).trim() : null);
  const role = str("role");
  const loginModule = str("login-module");
  const apiPrefixRaw = str("api-prefix");
  const missing = [
    !role && "role",
    !loginModule && "login-module",
    !apiPrefixRaw && "api-prefix",
  ].filter(Boolean);
  if (missing.length) return { error: `api-auth (session-broker) is missing: ${missing.join(", ")}` };

  const loginArg = str("login-arg") ?? SESSION_BROKER_DEFAULTS.loginArg;
  if (loginArg !== "env-names" && loginArg !== "values")
    return { error: `api-auth.login-arg "${loginArg}" must be env-names or values` };

  const headersRaw = block["harvest-headers"];
  let harvestHeaders = SESSION_BROKER_DEFAULTS.harvestHeaders;
  if (headersRaw !== undefined && headersRaw !== null) {
    if (!Array.isArray(headersRaw) || headersRaw.some((h) => typeof h !== "string" || !h.trim()))
      return { error: "api-auth.harvest-headers must be a list of header names" };
    harvestHeaders = (headersRaw as string[]).map((h) => h.trim().toLowerCase());
  }

  const num = (k: string, dflt: number, min: number, max: number): number | { error: string } => {
    const v = block[k];
    if (v === undefined || v === null) return dflt;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max)
      return { error: `api-auth.${k} must be an integer in ${min}..${max}` };
    return v;
  };
  const refreshMs = num("refresh-ms", SESSION_BROKER_DEFAULTS.refreshMs, 1_000, 3_600_000);
  if (typeof refreshMs !== "number") return refreshMs;
  const port = num("port", SESSION_BROKER_DEFAULTS.port, 1, 65_535);
  if (typeof port !== "number") return port;

  const apiPrefix = "/" + apiPrefixRaw!.replace(/^\/+|\/+$/g, "");
  return {
    mode: "session-broker",
    role: role!,
    loginModule: loginModule!,
    loginExport: str("login-export") ?? SESSION_BROKER_DEFAULTS.loginExport,
    loginArg,
    harvestHeaders,
    refreshMs,
    apiPrefix,
    port,
    warmRoute: str("warm-route"),
    probeRequest: str("probe-request"),
  };
}

/**
 * The login env var NAMES for a role. The kit's identity key is `email`, but a
 * role may say `username`; either names the login field.
 */
export function roleCredentialEnv(
  roles: Record<string, Record<string, string>>,
  role: string,
): { usernameEnv: string; passwordEnv: string } | { error: string } {
  const spec = roles[role];
  if (!spec) return { error: `roles.${role} is not declared (have: ${Object.keys(roles).join(", ") || "none"})` };
  const usernameEnv = spec["username"] ?? spec["email"] ?? spec["user"];
  const passwordEnv = spec["password"];
  if (!usernameEnv || !passwordEnv)
    return { error: `roles.${role} must name both a username/email env var and a password env var` };
  return { usernameEnv, passwordEnv };
}

/** Does module source text export `name`? A text check — the module is never executed. */
export function exportsName(src: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `export\\s+(async\\s+)?function\\s*\\*?\\s*${n}\\b|export\\s+(const|let|var)\\s+${n}\\b|export\\s*\\{[^}]*\\b${n}\\b[^}]*\\}`,
  ).test(src);
}

// ===========================================================================
// Karma `proxies` detection — read from karma config / angular.json, never src.
// ===========================================================================

export interface KarmaProxyInspection {
  /** Karma config file the configuration uses, relative to root; null when unresolved. */
  karmaConfig: string | null;
  /** True when that config has a `proxies` entry routing the prefix to the broker. */
  ok: boolean;
  hasProxies: boolean;
  detail: string;
  /** The snippet the app needs, for the handover. */
  snippet: string;
}

export function karmaProxySnippet(apiPrefix: string, port: number): string {
  return `proxies: {\n  '${apiPrefix}/': 'http://127.0.0.1:${port}${apiPrefix}/'\n},`;
}

/** Which karma config a test configuration uses, per angular.json. */
export function karmaConfigFor(root: string, configuration: string | null): string | null {
  let ng: unknown;
  try {
    ng = JSON.parse(fs.readFileSync(path.join(root, "angular.json"), "utf8"));
  } catch {
    return fs.existsSync(path.join(root, "karma.conf.js")) ? "karma.conf.js" : null;
  }
  const projects = isObj(ng) && isObj(ng["projects"]) ? (ng["projects"] as Record<string, unknown>) : {};
  for (const p of Object.values(projects)) {
    if (!isObj(p)) continue;
    const targets = (isObj(p["architect"]) ? p["architect"] : isObj(p["targets"]) ? p["targets"] : {}) as Record<string, unknown>;
    const test = targets["test"];
    if (!isObj(test) || !String(test["builder"] ?? "").includes("karma")) continue;
    const opts = isObj(test["options"]) ? test["options"] : {};
    const confs = isObj(test["configurations"]) ? test["configurations"] : {};
    const conf = configuration && isObj(confs[configuration]) ? (confs[configuration] as Record<string, unknown>) : {};
    const file = (conf["karmaConfig"] ?? opts["karmaConfig"]) as unknown;
    if (typeof file === "string") return file.replace(/\\/g, "/");
  }
  return fs.existsSync(path.join(root, "karma.conf.js")) ? "karma.conf.js" : null;
}

/**
 * Does the app's Karma config route `<apiPrefix>` to the local broker? A text
 * check, deliberately: evaluating a karma config would execute app code.
 */
export function inspectKarmaProxy(
  root: string,
  configuration: string | null,
  apiPrefix: string,
  port: number,
): KarmaProxyInspection {
  const snippet = karmaProxySnippet(apiPrefix, port);
  const karmaConfig = karmaConfigFor(root, configuration);
  if (!karmaConfig)
    return { karmaConfig, ok: false, hasProxies: false, detail: "no karma config found (angular.json test target nor karma.conf.js)", snippet };
  let text = "";
  try {
    text = fs.readFileSync(path.resolve(root, karmaConfig), "utf8");
  } catch {
    return { karmaConfig, ok: false, hasProxies: false, detail: `${karmaConfig} is not readable`, snippet };
  }
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const hasProxies = /\bproxies\s*:/.test(code);
  const esc = apiPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const keyed = new RegExp(`['"\`]${esc}/?['"\`]\\s*:`).test(code);
  const target = new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`).test(code);
  const ok = hasProxies && keyed && target;
  const detail = ok
    ? `${karmaConfig} proxies ${apiPrefix} to the session broker on port ${port}`
    : !hasProxies
      ? `${karmaConfig} has no \`proxies\` entry — live calls to ${apiPrefix} will hit Karma's own server and fail; add the snippet via handover`
      : `${karmaConfig} has \`proxies\` but none routes ${apiPrefix} to http://127.0.0.1:${port} — add the snippet via handover`;
  return { karmaConfig, ok, hasProxies, detail, snippet };
}

// ===========================================================================
// Karma browser — the optional `karma-browser` of a suite's config block.
// ===========================================================================

/** What `ui:karma-run` passes as `--browsers=` when a suite names no `karma-browser`. */
export const DEFAULT_KARMA_BROWSER = "ChromeHeadless";

/**
 * Launchers Karma's own plugins register; anything else is a `customLaunchers`
 * entry the app's karma config must declare.
 */
const BUILT_IN_LAUNCHERS = new Set([
  "Chrome",
  "ChromeHeadless",
  "ChromeCanary",
  "ChromeCanaryHeadless",
  "Chromium",
  "ChromiumHeadless",
  "Firefox",
  "FirefoxHeadless",
  "FirefoxDeveloper",
  "FirefoxDeveloperHeadless",
  "FirefoxAurora",
  "FirefoxAuroraHeadless",
  "FirefoxNightly",
  "FirefoxNightlyHeadless",
  "Edge",
  "EdgeHeadless",
  "Safari",
]);

/**
 * A suite block's `karma-browser` (the `component:` / `unit:` block of an app).
 * Absent → the default. A value that is not a launcher NAME is an error, never
 * a silent fallback: it would run the suite in a browser nobody chose.
 */
export function karmaBrowserOf(suiteBlock: unknown): { browser: string; configured: boolean } | { error: string } {
  const v = isObj(suiteBlock) ? suiteBlock["karma-browser"] : undefined;
  if (v === undefined || v === null) return { browser: DEFAULT_KARMA_BROWSER, configured: false };
  if (typeof v !== "string" || !/^[A-Za-z][\w-]*$/.test(v.trim()))
    return { error: `karma-browser ${JSON.stringify(v)} is not a Karma launcher name` };
  return { browser: v.trim(), configured: true };
}

/** The `customLaunchers` entry a 1920×1080 headless launcher needs, for the handover. */
export function karmaLauncherSnippet(launcher: string): string {
  return `customLaunchers: {\n  ${launcher}: { base: 'ChromeHeadless', flags: ['--window-size=1920,1080'] }\n},`;
}

export interface KarmaLauncherInspection {
  karmaConfig: string | null;
  /** True for a built-in launcher, or a custom one the karma config declares. */
  ok: boolean;
  builtIn: boolean;
  detail: string;
  snippet: string;
}

/**
 * Does the app's Karma config declare `launcher`? A text check, like the proxy
 * one: evaluating a karma config would execute app code.
 */
export function inspectKarmaLauncher(root: string, configuration: string | null, launcher: string): KarmaLauncherInspection {
  const snippet = karmaLauncherSnippet(launcher);
  const karmaConfig = karmaConfigFor(root, configuration);
  if (BUILT_IN_LAUNCHERS.has(launcher))
    return { karmaConfig, ok: true, builtIn: true, detail: `${launcher} is a built-in Karma launcher`, snippet };
  if (!karmaConfig)
    return { karmaConfig, ok: false, builtIn: false, detail: `no karma config found (angular.json test target nor karma.conf.js) to declare ${launcher}`, snippet };
  let text = "";
  try {
    text = fs.readFileSync(path.resolve(root, karmaConfig), "utf8");
  } catch {
    return { karmaConfig, ok: false, builtIn: false, detail: `${karmaConfig} is not readable`, snippet };
  }
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const hasCustom = /\bcustomLaunchers\s*:/.test(code);
  // `karmaBrowserOf` admits only `[A-Za-z][\w-]*`, so the name needs no escaping.
  const declared = new RegExp(`(^|[\\s{,])(['"\`]?)${launcher}\\2\\s*:`).test(code);
  const ok = hasCustom && declared;
  const detail = ok
    ? `${karmaConfig} declares the custom launcher ${launcher}`
    : !hasCustom
      ? `${karmaConfig} has no \`customLaunchers\` — Karma cannot start ${launcher}; add the snippet via handover`
      : `${karmaConfig} has \`customLaunchers\` but none is named ${launcher} — add the snippet via handover`;
  return { karmaConfig, ok, builtIn: false, detail, snippet };
}
