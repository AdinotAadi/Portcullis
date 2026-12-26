/**
 * `ui:session-broker` — a local auth proxy for QA APIs that authenticate with a
 * login session cookie plus a header the app mints per request in the browser.
 *
 * WHY
 * ---
 * The Angular component suite's live mode runs in Karma's real Chrome and
 * reaches the QA API through Karma `proxies`. A bearer-token API needs nothing
 * more. pwdapp's API does: every call carries the session cookie AND an `encht`
 * header (an RSA-encrypted timestamp, valid ~30 s) that the app's interceptor
 * mints. QA cannot mint it. The E2E harness (`e2e/qalc/vault-api.ts`) solved
 * this by reusing the newest `encht` the app itself sent from a logged-in page,
 * and re-opening a page when that gets older than its freshness window. This
 * broker does the same thing as a process:
 *
 *   Karma Chrome --/xwdapi/*--> Karma proxies --> 127.0.0.1:<port> (this)
 *        --> QA API, with Cookie + harvested headers injected
 *
 * STRUCTURE
 * ---------
 * The proxy and the header store depend only on a `CredentialSource`, so both
 * are tested against local fakes with no browser. `PlaywrightCredentialSource`
 * is the real one: headless Chromium, the app's own login function, a kept-alive
 * page, and the app's own outgoing requests as the header supply.
 *
 * SECRETS
 * -------
 * Credential values come only from the environment (role env NAMES in config).
 * No cookie, header or credential value is ever logged or printed: every line
 * this module emits goes through a `Redactor` that knows each such value.
 *
 * CLI:
 *   npx tsx session-broker.ts --app <name> [--config <yaml>] [--root <dir>]
 *        [--port <n>] [--api-base-url <url>] [--insecure] [--headed] [--probe]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { roleCredentialEnv, type SessionBrokerAuth } from "./api-auth.js";

// ===========================================================================
// Credentials, the source interface, redaction.
// ===========================================================================

export interface Credentials {
  /** The `Cookie` header value for the API origin. */
  cookie: string;
  /** Harvested header name (lower-case) -> value. */
  headers: Record<string, string>;
  /** When these were harvested (ms epoch, the source's clock). */
  at: number;
}

/**
 * Where credentials come from. `latest()` is the passive supply (whatever the
 * app sent most recently); `mint()` makes the app send a fresh request now.
 */
export interface CredentialSource {
  latest(): Promise<Credentials | null>;
  mint(): Promise<Credentials>;
  close(): Promise<void>;
  /** Path (+query) of the app's own newest GET matching `probe-request`, if seen. */
  probePath?(): string | null;
}

/** Replaces every known secret value with `[redacted]`. */
export class Redactor {
  private readonly values = new Set<string>();
  add(v: string | null | undefined): void {
    if (typeof v !== "string") return;
    const t = v.trim();
    // Very short strings would redact ordinary words; no real secret is this short.
    if (t.length >= 4) this.values.add(t);
  }
  addCredentials(c: Credentials): void {
    this.add(c.cookie);
    for (const part of c.cookie.split(";")) {
      const i = part.indexOf("=");
      if (i > 0) this.add(part.slice(i + 1));
    }
    for (const v of Object.values(c.headers)) this.add(v);
  }
  scrub(text: string): string {
    let out = text;
    // Longest first, so a value containing another is removed whole.
    for (const v of [...this.values].sort((a, b) => b.length - a.length)) out = out.split(v).join("[redacted]");
    return out;
  }
}

export type Log = (line: string) => void;

// ===========================================================================
// Header store — staleness and refresh, as vault-api.ts does it.
// ===========================================================================

export class HeaderStore {
  private inflight: Promise<Credentials> | null = null;
  private forceMint = false;
  mints = 0;

  constructor(
    private readonly source: CredentialSource,
    private readonly refreshMs: number,
    private readonly redactor: Redactor = new Redactor(),
    private readonly now: () => number = Date.now,
  ) {}

  /** Fresh credentials: the passive supply when young enough, else a coalesced mint. */
  async get(): Promise<Credentials> {
    if (!this.forceMint) {
      const c = await this.source.latest();
      if (c && this.now() - c.at <= this.refreshMs) {
        this.redactor.addCredentials(c);
        return c;
      }
    }
    if (!this.inflight) {
      this.mints++;
      this.inflight = this.source.mint().finally(() => {
        this.inflight = null;
      });
    }
    const fresh = await this.inflight;
    this.forceMint = false;
    this.redactor.addCredentials(fresh);
    return fresh;
  }

  /** The upstream rejected what we sent: mint before the next call. */
  invalidate(): void {
    this.forceMint = true;
  }
}

// ===========================================================================
// The proxy.
// ===========================================================================

/**
 * Upstream URL for a proxied request, or null when it is outside the prefix.
 *
 * Accepts both shapes of API base URL: one that already ends with the prefix
 * (`https://host/xwdapi/`, the documented QA URL) and a bare origin
 * (`https://host/`), so the prefix is never doubled nor dropped.
 */
export function targetUrl(apiBase: string, apiPrefix: string, reqUrl: string): URL | null {
  const prefix = "/" + apiPrefix.replace(/^\/+|\/+$/g, "");
  const u = new URL(reqUrl, "http://broker.local");
  if (u.pathname !== prefix && !u.pathname.startsWith(prefix + "/")) return null;
  const rest = u.pathname.slice(prefix.length); // "" or "/api/..."
  const base = new URL(apiBase);
  const basePath = base.pathname.replace(/\/+$/, "");
  const joined = basePath.toLowerCase().endsWith(prefix.toLowerCase()) ? basePath + rest : basePath + prefix + rest;
  return new URL(`${base.origin}${joined || "/"}${u.search}`);
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

/**
 * The headers sent upstream. The browser's own Cookie and any copy of a
 * harvested header are replaced; Origin is rewritten to the app's own origin
 * (what the app sends from its real host) or dropped when that is unknown; the
 * Karma page's Referer is dropped — both point at http://localhost:9876, which
 * the API has no reason to accept.
 */
export function forwardHeaders(
  incoming: http.IncomingHttpHeaders,
  creds: Credentials,
  opts: { harvestHeaders: string[]; appOrigin: string | null; upstreamHost: string },
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const harvested = new Set(opts.harvestHeaders.map((h) => h.toLowerCase()));
  for (const [k, v] of Object.entries(incoming)) {
    const key = k.toLowerCase();
    if (v === undefined || HOP_BY_HOP.has(key)) continue;
    if (key === "cookie" || key === "origin" || key === "referer" || harvested.has(key)) continue;
    out[key] = v;
  }
  out["host"] = opts.upstreamHost;
  if (creds.cookie) out["cookie"] = creds.cookie;
  for (const [k, v] of Object.entries(creds.headers)) out[k.toLowerCase()] = v;
  if (incoming["origin"] && opts.appOrigin) out["origin"] = opts.appOrigin;
  return out;
}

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

export interface ProxyOptions {
  store: HeaderStore;
  redactor: Redactor;
  apiBase: string;
  apiPrefix: string;
  harvestHeaders: string[];
  /** Origin of the app's UI (Origin rewrite); null drops Origin instead. */
  appOrigin: string | null;
  port: number;
  host?: string;
  /** Accept an unverifiable upstream TLS chain. Off unless asked for. */
  insecure?: boolean;
  log?: Log;
}

export interface ProxyHandle {
  port: number;
  close(): Promise<void>;
}

export function startProxy(opts: ProxyOptions): Promise<ProxyHandle> {
  const log: Log = (l) => (opts.log ?? ((x: string) => console.log(x)))(opts.redactor.scrub(l));
  const server = http.createServer((req, res) => {
    void handle(req, res);
  });

  const fail = (res: http.ServerResponse, status: number, msg: string): void => {
    const safe = opts.redactor.scrub(msg);
    if (!res.headersSent) res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    res.end(`session-broker: ${safe}`);
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const target = targetUrl(opts.apiBase, opts.apiPrefix, req.url ?? "/");
    if (!target) return fail(res, 404, `only ${opts.apiPrefix}/* is proxied`);
    let creds: Credentials;
    try {
      creds = await opts.store.get();
    } catch (e) {
      log(`[ui:session-broker] no session for ${req.method} ${target.pathname}: ${(e as Error).message}`);
      return fail(res, 503, `could not obtain a session: ${(e as Error).message}`);
    }
    const headers = forwardHeaders(req.headers, creds, {
      harvestHeaders: opts.harvestHeaders,
      appOrigin: opts.appOrigin,
      upstreamHost: target.host,
    });
    const mod = target.protocol === "https:" ? https : http;
    const up = mod.request(
      target,
      {
        method: req.method,
        headers,
        ...(target.protocol === "https:" ? { rejectUnauthorized: !opts.insecure } : {}),
      },
      (ur) => {
        const status = ur.statusCode ?? 502;
        if (status === 401) {
          opts.store.invalidate();
          log(`[ui:session-broker] ${req.method} ${target.pathname} -> 401; the next call re-mints the session headers`);
        }
        const h: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(ur.headers)) {
          // The broker owns the session; the test browser must not take cookies from it.
          if (v === undefined || k === "set-cookie" || HOP_BY_HOP.has(k)) continue;
          h[k] = v;
        }
        res.writeHead(status, h);
        ur.pipe(res);
      },
    );
    up.on("error", (err: NodeJS.ErrnoException) => {
      const code = err.code ?? err.message;
      const msg = TLS_CHAIN_CODES.has(code)
        ? `${target.origin} presented a TLS chain Node cannot verify (${code}) — set NODE_EXTRA_CA_CERTS to the CA bundle, or start the broker with --insecure for a known-internal CA`
        : `upstream ${target.origin} failed: ${code}`;
      log(`[ui:session-broker] ${req.method} ${target.pathname}: ${msg}`);
      if (res.headersSent) res.destroy();
      else fail(res, 502, msg);
    });
    req.pipe(up);
  }

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host ?? "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

// ===========================================================================
// The real source: Playwright + the app's own login function.
// ===========================================================================

/** A route URL on an app that may use hash routing (`/xwdui/#/<route>`). */
export function routeUrl(baseUrl: string, route: string | null): string {
  if (!route) return baseUrl;
  const r = route.replace(/^\/+/, "");
  if (baseUrl.includes("#")) return `${baseUrl.split("#")[0]}#/${r}`;
  return new URL(r, baseUrl.endsWith("/") ? baseUrl : baseUrl + "/").href;
}

export interface PlaywrightSourceOptions {
  root: string;
  auth: SessionBrokerAuth;
  /** Env var NAMES holding the login. */
  credEnv: { usernameEnv: string; passwordEnv: string };
  baseUrl: string;
  apiBase: string;
  insecure: boolean;
  headed: boolean;
  log: Log;
  /** How long to wait for the app to send a tokened request, per attempt. */
  mintTimeoutMs?: number;
}

/* Minimal structural types — the kit does not depend on Playwright. */
type PwRequest = { url(): string; method(): string; headers(): Record<string, string> };
type PwPage = {
  on(ev: "request", fn: (r: PwRequest) => void): void;
  goto(url: string, o?: unknown): Promise<unknown>;
  reload(o?: unknown): Promise<unknown>;
  waitForRequest(pred: (r: PwRequest) => boolean, o?: { timeout?: number }): Promise<PwRequest>;
  close(): Promise<void>;
  context(): PwContext;
};
type PwContext = {
  newPage(): Promise<PwPage>;
  cookies(urls?: string | string[]): Promise<{ name: string; value: string }[]>;
};
type PwBrowser = { newContext(o?: unknown): Promise<PwContext>; close(): Promise<void> };

export class PlaywrightCredentialSource implements CredentialSource {
  private seen: Record<string, string> = {};
  private seenAt = 0;
  private probe: string | null = null;

  private constructor(
    private readonly o: PlaywrightSourceOptions,
    private readonly browser: PwBrowser,
    private readonly ctx: PwContext,
    private readonly page: PwPage,
  ) {}

  static async start(o: PlaywrightSourceOptions): Promise<PlaywrightCredentialSource> {
    const loginFile = path.resolve(o.root, o.auth.loginModule);
    if (!fs.existsSync(loginFile)) throw new Error(`login-module ${o.auth.loginModule} does not exist under ${o.root}`);
    // One Playwright instance for the broker and the login module: resolve it
    // from the login module's own location, as its own import does.
    const req = createRequire(loginFile);
    let pw: { chromium: { launch(o?: unknown): Promise<PwBrowser> } };
    try {
      pw = req("@playwright/test");
    } catch {
      pw = req("playwright");
    }
    const mod = (await import(pathToFileURL(loginFile).href)) as Record<string, unknown>;
    const def = (mod["default"] ?? {}) as Record<string, unknown>;
    const login = (mod[o.auth.loginExport] ?? def[o.auth.loginExport]) as
      | ((browser: unknown, creds: unknown) => Promise<unknown>)
      | undefined;
    if (typeof login !== "function")
      throw new Error(`${o.auth.loginModule} has no exported function \`${o.auth.loginExport}\``);

    const browser = await pw.chromium.launch({ headless: !o.headed });
    try {
      const arg =
        o.auth.loginArg === "values"
          ? { username: process.env[o.credEnv.usernameEnv] ?? "", password: process.env[o.credEnv.passwordEnv] ?? "" }
          : { usernameEnv: o.credEnv.usernameEnv, passwordEnv: o.credEnv.passwordEnv };
      o.log(`[ui:session-broker] logging in through ${o.auth.loginModule}#${o.auth.loginExport} (role ${o.auth.role})`);
      const result = await login(browser, arg);

      // The login function may hand back a storage state (pwdapp's does: it
      // closes its own context), a context, or a logged-in page.
      let ctx: PwContext;
      let page: PwPage;
      const r = result as Record<string, unknown> | null;
      if (r && typeof r["context"] === "function" && typeof r["goto"] === "function") {
        page = r as unknown as PwPage;
        ctx = page.context();
      } else if (r && typeof r["newPage"] === "function") {
        ctx = r as unknown as PwContext;
        page = await ctx.newPage();
      } else if (r && Array.isArray(r["cookies"])) {
        ctx = await browser.newContext({ storageState: r, ignoreHTTPSErrors: o.insecure });
        page = await ctx.newPage();
      } else throw new Error(`${o.auth.loginExport}() returned neither a Page, a BrowserContext nor a storage state`);

      const src = new PlaywrightCredentialSource(o, browser, ctx, page);
      page.on("request", (rq) => src.observe(rq));
      await src.mint(page);
      return src;
    } catch (e) {
      await browser.close().catch(() => {});
      throw e;
    }
  }

  private underPrefix(url: string): URL | null {
    try {
      const u = new URL(url);
      const p = this.o.auth.apiPrefix.toLowerCase();
      const lp = u.pathname.toLowerCase();
      return lp === p || lp.startsWith(p + "/") ? u : null;
    } catch {
      return null;
    }
  }

  private carriesAll(r: PwRequest): boolean {
    const h = r.headers();
    return this.o.auth.harvestHeaders.every((n) => !!h[n]);
  }

  private observe(r: PwRequest): void {
    const u = this.underPrefix(r.url());
    if (!u) return;
    const h = r.headers();
    if (this.o.auth.harvestHeaders.length && this.carriesAll(r)) {
      const next: Record<string, string> = {};
      for (const n of this.o.auth.harvestHeaders) next[n] = h[n] as string;
      this.seen = next;
      this.seenAt = Date.now();
    }
    const want = this.o.auth.probeRequest?.toLowerCase();
    if (r.method() === "GET" && (!want || u.pathname.toLowerCase().includes(want))) this.probe = u.pathname + u.search;
  }

  private async cookieHeader(): Promise<string> {
    const cookies = await this.ctx.cookies(this.o.apiBase);
    return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  }

  async latest(): Promise<Credentials | null> {
    if (!this.o.auth.harvestHeaders.length) return { cookie: await this.cookieHeader(), headers: {}, at: Date.now() };
    if (!this.seenAt) return null;
    return { cookie: await this.cookieHeader(), headers: { ...this.seen }, at: this.seenAt };
  }

  /**
   * Make the app send a fresh tokened request: open the warm route (one retry
   * by reload — vault-api.ts learned a slow QA can miss the first 30 s). Later
   * mints use a throw-away page in the same context, so the kept page stays put.
   */
  async mint(onPage?: PwPage): Promise<Credentials> {
    const timeout = this.o.mintTimeoutMs ?? 30_000;
    const url = routeUrl(this.o.baseUrl, this.o.auth.warmRoute);
    const pg = onPage ?? (await this.ctx.newPage());
    if (!onPage) pg.on("request", (rq) => this.observe(rq));
    try {
      if (this.o.auth.harvestHeaders.length) {
        for (let attempt = 1; ; attempt++) {
          const seen = pg.waitForRequest((r) => !!this.underPrefix(r.url()) && this.carriesAll(r), { timeout });
          try {
            if (attempt === 1) await pg.goto(url);
            else await pg.reload();
            await seen;
            break;
          } catch (e) {
            seen.catch(() => {});
            if (attempt >= 2)
              throw new Error(
                `the app sent no ${this.o.auth.apiPrefix} request carrying ${this.o.auth.harvestHeaders.join(", ")} within ${timeout}ms of opening ${url} (${(e as Error).message.split("\n")[0]})`,
              );
          }
        }
      } else if (onPage) await pg.goto(url);
    } finally {
      if (!onPage) await pg.close().catch(() => {});
    }
    const c = await this.latest();
    if (!c) throw new Error("no session headers were harvested");
    return c;
  }

  probePath(): string | null {
    return this.probe;
  }

  async close(): Promise<void> {
    await this.page.close().catch(() => {});
    await this.browser.close().catch(() => {});
  }
}

// ===========================================================================
// Setup from config.
// ===========================================================================

export interface BrokerSetup {
  root: string;
  appName: string;
  auth: SessionBrokerAuth;
  credEnv: { usernameEnv: string; passwordEnv: string };
  baseUrl: string;
  baseUrlEnv: string | null;
  apiBase: string;
}

export interface BrokerOptions {
  root?: string | null;
  config?: string | null;
  app?: string | null;
  apiBaseUrl?: string | null;
  port?: number | null;
  insecure?: boolean;
  headed?: boolean;
  log?: Log;
}

/** Resolve everything the broker needs from config + env NAMES. No values are read here. */
export async function resolveBrokerSetup(o: BrokerOptions): Promise<BrokerSetup | { error: string }> {
  const { parseYaml, resolveApp, appNodeOf, defaultConfigCandidates } = await import("./preflight.js");
  const { parseApiAuth } = await import("./api-auth.js");
  const searchRoot = path.resolve(o.root ?? process.cwd());
  const candidates = o.config ? [path.resolve(o.config)] : defaultConfigCandidates(searchRoot);
  const configPath = candidates.find((c) => fs.existsSync(c));
  if (!configPath) return { error: `no qa-pipeline.config.yaml found (looked in: ${candidates.join(", ")})` };
  const config = parseYaml(fs.readFileSync(configPath, "utf8"), configPath);
  const app = resolveApp(config, o.app ?? undefined);
  if ("error" in app) return app;
  const auth = parseApiAuth(appNodeOf(config, app.name));
  if ("error" in auth) return auth;
  if (auth.mode !== "session-broker") return { error: `app ${app.name} uses api-auth mode ${auth.mode}, not session-broker` };
  const credEnv = roleCredentialEnv(app.roles, auth.role);
  if ("error" in credEnv) return credEnv;
  const root = path.resolve(o.root ?? app.root ?? process.cwd());

  const env = (n: string | null) => (n ? (process.env[n] ?? "").trim() : "");
  const baseUrl = env(app.baseUrlEnv) || app.defaultBaseUrl;
  if (!baseUrl) return { error: `no app base URL — set ${app.baseUrlEnv ?? "the base-url-env"} or default-base-url` };
  const apiBase = o.apiBaseUrl || env(app.apiBaseUrlEnv) || app.defaultApiBaseUrl;
  if (!apiBase) return { error: `no API base URL — set ${app.apiBaseUrlEnv ?? "api-base-url-env"} or pass --api-base-url` };
  const prod = app.productionUrlPatterns.find((p) => {
    try {
      return new RegExp(p, "i").test(apiBase) || new RegExp(p, "i").test(baseUrl);
    } catch {
      return apiBase.toLowerCase().includes(p.toLowerCase());
    }
  });
  if (prod) return { error: `the API or app URL matches production-url-patterns entry "${prod}" — refusing` };
  const port = o.port ?? null;
  return {
    root,
    appName: app.name,
    auth: port !== null ? { ...auth, port } : auth,
    credEnv,
    baseUrl,
    baseUrlEnv: app.baseUrlEnv,
    apiBase,
  };
}

export interface BrokerHandle {
  port: number;
  apiBase: string;
  apiPrefix: string;
  store: HeaderStore;
  source: CredentialSource;
  redactor: Redactor;
  stop(): Promise<void>;
}

/**
 * Start the store and the proxy over any credential source. The seam the tests
 * use with a fake source; `startSessionBroker` uses it with the real one.
 */
export async function startBrokerWith(
  source: CredentialSource,
  o: {
    auth: SessionBrokerAuth;
    apiBase: string;
    appOrigin: string | null;
    redactor?: Redactor;
    insecure?: boolean;
    port?: number;
    log?: Log;
    now?: () => number;
  },
): Promise<BrokerHandle> {
  const redactor = o.redactor ?? new Redactor();
  const store = new HeaderStore(source, o.auth.refreshMs, redactor, o.now);
  let stopping: Promise<void> | null = null;
  const proxy = await startProxy({
    store,
    redactor,
    apiBase: o.apiBase,
    apiPrefix: o.auth.apiPrefix,
    harvestHeaders: o.auth.harvestHeaders,
    appOrigin: o.appOrigin,
    port: o.port ?? o.auth.port,
    insecure: o.insecure,
    log: o.log,
  });
  return {
    port: proxy.port,
    apiBase: o.apiBase,
    apiPrefix: o.auth.apiPrefix,
    store,
    source,
    redactor,
    // Idempotent: karma-run's finally and a signal handler may both call it.
    stop: () =>
      (stopping ??= (async () => {
        await proxy.close();
        await source.close();
      })()),
  };
}

/** Log in, harvest, listen. Throws (with a scrubbed message) when any step fails. */
export async function startSessionBroker(o: BrokerOptions & { listenPort?: number }): Promise<BrokerHandle> {
  const redactor = new Redactor();
  const rawLog: Log = o.log ?? ((l) => console.log(l));
  const log: Log = (l) => rawLog(redactor.scrub(l));
  const setup = await resolveBrokerSetup(o);
  if ("error" in setup) throw new Error(setup.error);
  const unset = [setup.credEnv.usernameEnv, setup.credEnv.passwordEnv].filter((n) => !(process.env[n] ?? "").trim());
  if (unset.length) throw new Error(`role ${setup.auth.role} login env vars unset: ${unset.join(", ")}`);
  redactor.add(process.env[setup.credEnv.usernameEnv]);
  redactor.add(process.env[setup.credEnv.passwordEnv]);
  // The login module reads the app URL from its own env var; a config default
  // (a URL, never a secret) fills it for this process only.
  if (setup.baseUrlEnv && !(process.env[setup.baseUrlEnv] ?? "").trim()) process.env[setup.baseUrlEnv] = setup.baseUrl;

  let source: PlaywrightCredentialSource;
  try {
    source = await PlaywrightCredentialSource.start({
      root: setup.root,
      auth: setup.auth,
      credEnv: setup.credEnv,
      baseUrl: setup.baseUrl,
      apiBase: setup.apiBase,
      insecure: !!o.insecure,
      headed: !!o.headed,
      log,
    });
  } catch (e) {
    throw new Error(redactor.scrub((e as Error).message));
  }
  try {
    const handle = await startBrokerWith(source, {
      auth: setup.auth,
      apiBase: setup.apiBase,
      appOrigin: new URL(setup.baseUrl).origin,
      redactor,
      insecure: o.insecure,
      port: o.listenPort ?? setup.auth.port,
      log,
    });
    log(
      `[ui:session-broker] READY http://127.0.0.1:${handle.port}${setup.auth.apiPrefix}/ -> ${setup.apiBase} ` +
        `(injecting Cookie${setup.auth.harvestHeaders.length ? " + " + setup.auth.harvestHeaders.join(", ") : ""}; refresh after ${setup.auth.refreshMs}ms)`,
    );
    return handle;
  } catch (e) {
    await source.close();
    const code = (e as NodeJS.ErrnoException).code;
    throw new Error(code === "EADDRINUSE" ? `port ${o.listenPort ?? setup.auth.port} is already in use — is a broker already running?` : redactor.scrub((e as Error).message));
  }
}

// ===========================================================================
// Probe.
// ===========================================================================

export interface ProbeOutcome {
  ok: boolean;
  status: number | null;
  path: string | null;
  detail: string;
}

/** One harmless GET through a running broker: the app's own newest matching GET, replayed. */
export async function probeThrough(handle: BrokerHandle): Promise<ProbeOutcome> {
  const p = handle.source.probePath?.() ?? null;
  if (!p) return { ok: false, status: null, path: null, detail: `the app sent no GET under ${handle.apiPrefix} matching probe-request to replay` };
  const shown = p.split("?")[0] as string;
  return new Promise((resolve) => {
    const req = http.request(
      { host: "127.0.0.1", port: handle.port, path: p, method: "GET", headers: { accept: "application/json" } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          if (body.length < 256_000) body += c;
        });
        res.on("end", () => {
          const status = res.statusCode ?? null;
          let envelopeError = false;
          try {
            const j = JSON.parse(body) as { IsError?: unknown };
            envelopeError = j?.IsError === true;
          } catch {
            /* a non-JSON body is judged on status alone */
          }
          const ok = status !== null && status >= 200 && status < 300 && !envelopeError;
          const why = !ok && status !== null && status >= 500 && body.startsWith("session-broker:") ? ` — ${body.slice(0, 300)}` : "";
          resolve({
            ok,
            status,
            path: shown,
            detail: handle.redactor.scrub(
              `GET ${shown} -> HTTP ${status}${envelopeError ? " (envelope IsError=true)" : ""}${why}`,
            ),
          });
        });
      },
    );
    req.on("error", (e) => resolve({ ok: false, status: null, path: shown, detail: `GET ${shown} failed: ${e.message}` }));
    req.setTimeout(60_000, () => req.destroy(new Error("timed out after 60s")));
    req.end();
  });
}

/** Start (ephemeral port), log in, probe once, stop. Never throws; never prints a secret. */
export async function probeSessionBroker(o: BrokerOptions): Promise<ProbeOutcome> {
  let handle: BrokerHandle | null = null;
  try {
    handle = await startSessionBroker({ ...o, listenPort: 0 });
    return await probeThrough(handle);
  } catch (e) {
    return { ok: false, status: null, path: null, detail: (e as Error).message };
  } finally {
    await handle?.stop().catch(() => {});
  }
}

// ===========================================================================
// CLI.
// ===========================================================================

const USAGE = `
ui:session-broker — local auth proxy for cookie-session + app-minted-header APIs

  npx tsx session-broker.ts --app <name> [options]

  --app <name>          app key or short name (config must set api-auth.mode: session-broker)
  --config <file>       qa-pipeline.config.yaml (default: ./, e:/QALC/, <root>/)
  --root <dir>          app root (default: the config's root)
  --port <n>            listen port (default: api-auth.port)
  --api-base-url <url>  override the QA API URL
  --insecure            accept an unverifiable upstream TLS chain (else set NODE_EXTRA_CA_CERTS)
  --headed              show the browser
  --probe               log in, make one read-only GET through the proxy, print PASS/FAIL, exit

Credential values come only from the role's env vars; none is ever printed.
`;

function cliArg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  const v = process.argv[i + 1];
  return i > -1 && v && !v.startsWith("--") ? v : null;
}

async function runCli(): Promise<number> {
  if (process.argv.includes("--help")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const portRaw = cliArg("port");
  const o: BrokerOptions = {
    app: cliArg("app"),
    config: cliArg("config"),
    root: cliArg("root"),
    apiBaseUrl: cliArg("api-base-url"),
    port: portRaw ? Number.parseInt(portRaw, 10) : null,
    insecure: process.argv.includes("--insecure"),
    headed: process.argv.includes("--headed"),
  };
  if (process.argv.includes("--probe")) {
    const r = await probeSessionBroker(o);
    console.log(`[ui:session-broker] probe ${r.ok ? "PASS" : "FAIL"}: ${r.detail}`);
    return r.ok ? 0 : 1;
  }
  let handle: BrokerHandle;
  try {
    handle = await startSessionBroker(o);
  } catch (e) {
    console.error(`[ui:session-broker] FAIL: ${(e as Error).message}`);
    return 1;
  }
  await new Promise<void>((resolve) => {
    const stop = () => resolve();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  await handle.stop();
  console.log("[ui:session-broker] stopped");
  return 0;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = import.meta.url;
    const invoked = pathToFileURL(path.resolve(entry)).href;
    return process.platform === "win32" ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
  } catch {
    return false;
  }
}

if (isMainModule()) void runCli().then((code) => process.exit(code));
