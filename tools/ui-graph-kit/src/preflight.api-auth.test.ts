/**
 * Preflight's `api-auth` check in both modes, plus the session-broker-only
 * `karma-proxy` check. Offline: no URL is configured, so nothing is probed.
 *
 * Bearer apps must behave exactly as before; a session-broker app is judged on
 * its role's env var NAMES and its login module, never on a token. No env
 * VALUE may appear anywhere in the report.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runPreflight, type PreflightReport } from "./preflight.js";
import { karmaProxySnippet } from "./api-auth.js";

const ENV = {
  token: "QALC_PFT_TOKEN",
  user: "QALC_PFT_USER",
  pass: "QALC_PFT_PASS",
};
const VALUES = { token: "tok-SECRET-91827364", user: "user-SECRET-alice", pass: "pass-SECRET-hunter2" };

function setEnv(which: (keyof typeof ENV)[]): void {
  for (const k of Object.keys(ENV) as (keyof typeof ENV)[]) {
    if (which.includes(k)) process.env[ENV[k]] = VALUES[k];
    else delete process.env[ENV[k]];
  }
}

function app(opts: { authBlock?: string[]; tokenEnv?: boolean; loginSrc?: string | null; karma?: string }): { root: string; config: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-pf-auth-"));
  if (opts.loginSrc !== null && opts.loginSrc !== undefined) {
    fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
    fs.writeFileSync(path.join(root, "e2e", "fixtures.ts"), opts.loginSrc);
  }
  fs.writeFileSync(
    path.join(root, "angular.json"),
    JSON.stringify({
      projects: {
        App: {
          architect: {
            test: {
              builder: "@angular-devkit/build-angular:karma",
              options: { karmaConfig: "karma.conf.js" },
              configurations: { "qalc-staged": { main: "src/test-qalc.ts" } },
            },
          },
        },
      },
    }),
  );
  fs.writeFileSync(path.join(root, "karma.conf.js"), opts.karma ?? "module.exports = function (config) { config.set({ port: 9876 }); };");
  const config = path.join(root, "qa-pipeline.config.yaml");
  fs.writeFileSync(
    config,
    [
      "apps:",
      "  t-app:",
      "    short: tapp",
      `    root: ${root.replace(/\\/g, "/")}`,
      ...(opts.tokenEnv ? [`    api-token-env: ${ENV.token}`] : []),
      "    roles:",
      `      admin: { email: ${ENV.user}, password: ${ENV.pass} }`,
      "    component:",
      "      stack: angular",
      ...(opts.authBlock ?? []),
    ].join("\n"),
  );
  return { root, config };
}

const BROKER_BLOCK = [
  "    api-auth:",
  "      mode: session-broker",
  "      role: admin",
  "      login-module: e2e/fixtures.ts",
  "      harvest-headers: [encht]",
  "      api-prefix: /xwdapi",
  "      port: 9877",
];
const LOGIN_SRC = "export async function login(browser, creds) { return { cookies: [], origins: [] }; }\n";

async function run(a: { root: string; config: string }, suite: "component" | "automation" = "component"): Promise<PreflightReport> {
  return runPreflight({ root: a.root, config: a.config, app: "t-app", suite, timeoutMs: 1000 });
}
const check = (r: PreflightReport, id: string) => r.checks.find((c) => c.check === id);
const noValues = (r: PreflightReport) => {
  const s = JSON.stringify(r);
  for (const v of Object.values(VALUES)) assert.ok(!s.includes(v), "the report carries an env VALUE");
};

test("preflight api-auth: bearer (unchanged)", async (t) => {
  await t.test("no api-token-env -> fail naming the key; no karma-proxy check", async () => {
    setEnv([]);
    const a = app({});
    const r = await run(a);
    assert.equal(check(r, "api-auth")?.status, "fail");
    assert.match(check(r, "api-auth")!.detail, /api-token-env/);
    assert.equal(check(r, "karma-proxy"), undefined, "bearer apps get no new check");
    fs.rmSync(a.root, { recursive: true, force: true });
  });

  await t.test("token env declared: unset fails, set passes; the value is never reported", async () => {
    const a = app({ tokenEnv: true });
    setEnv([]);
    assert.equal(check(await run(a), "api-auth")?.status, "fail");
    setEnv(["token"]);
    const r = await run(a);
    assert.equal(check(r, "api-auth")?.status, "pass");
    assert.equal(check(r, "api-auth")?.detail, `${ENV.token} is set`);
    noValues(r);
    fs.rmSync(a.root, { recursive: true, force: true });
  });
});

test("preflight api-auth: session-broker", async (t) => {
  await t.test("no token needed; unset role env vars fail BY NAME", async () => {
    setEnv(["token"]);
    const a = app({ authBlock: BROKER_BLOCK, loginSrc: LOGIN_SRC });
    setEnv([]);
    const r = await run(a);
    const c = check(r, "api-auth")!;
    assert.equal(c.status, "fail");
    assert.match(c.detail, new RegExp(`${ENV.user}, ${ENV.pass}`));
    assert.doesNotMatch(c.detail, /api-token-env/);
    fs.rmSync(a.root, { recursive: true, force: true });
  });

  await t.test("env set + login module exporting the function -> pass, and no value in the report", async () => {
    setEnv(["user", "pass"]);
    const a = app({ authBlock: BROKER_BLOCK, loginSrc: LOGIN_SRC });
    const r = await run(a);
    const c = check(r, "api-auth")!;
    assert.equal(c.status, "pass", c.detail);
    assert.match(c.detail, /--probe-auth/);
    assert.deepEqual(c.data?.["env"], [ENV.user, ENV.pass]);
    noValues(r);
    fs.rmSync(a.root, { recursive: true, force: true });
  });

  await t.test("login module missing, or not exporting the function -> fail", async () => {
    setEnv(["user", "pass"]);
    const missing = app({ authBlock: BROKER_BLOCK, loginSrc: null });
    assert.match(check(await run(missing), "api-auth")!.detail, /does not exist/);
    const noExport = app({ authBlock: BROKER_BLOCK, loginSrc: "async function login() {}\n" });
    const c = check(await run(noExport), "api-auth")!;
    assert.equal(c.status, "fail");
    assert.match(c.detail, /exports no `login`/);
    for (const a of [missing, noExport]) fs.rmSync(a.root, { recursive: true, force: true });
  });

  await t.test("a malformed api-auth block fails, it does not fall back to bearer", async () => {
    setEnv(["token"]);
    const a = app({ tokenEnv: true, authBlock: ["    api-auth:", "      mode: session-broker", "      role: admin"] });
    const c = check(await run(a), "api-auth")!;
    assert.equal(c.status, "fail");
    assert.match(c.detail, /missing: login-module, api-prefix/);
    fs.rmSync(a.root, { recursive: true, force: true });
  });

  await t.test("karma-proxy: warns with the snippet when absent, passes when present, skips for automation", async () => {
    setEnv(["user", "pass"]);
    const without = app({ authBlock: BROKER_BLOCK, loginSrc: LOGIN_SRC });
    const w = check(await run(without), "karma-proxy")!;
    assert.equal(w.status, "warn");
    assert.match(w.detail, /no `proxies`/);
    assert.equal(w.data?.["snippet"], karmaProxySnippet("/xwdapi", 9877));
    assert.equal(w.data?.["karmaConfig"], "karma.conf.js");

    const withProxy = app({
      authBlock: BROKER_BLOCK,
      loginSrc: LOGIN_SRC,
      karma: `module.exports = function (config) { config.set({ ${karmaProxySnippet("/xwdapi", 9877)} port: 9876 }); };`,
    });
    assert.equal(check(await run(withProxy), "karma-proxy")?.status, "pass");
    assert.equal(check(await run(withProxy, "automation"), "karma-proxy")?.status, "skip");
    for (const a of [without, withProxy]) fs.rmSync(a.root, { recursive: true, force: true });
  });

  setEnv([]);
});
