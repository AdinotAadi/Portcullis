/**
 * `api-auth` config parsing, the Karma `proxies` detector, and the intake /
 * karma-run consumers of session-broker mode.
 *
 * The invariant that matters most: an app with NO `api-auth` block is bearer,
 * exactly as before this mode existed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  exportsName,
  inspectKarmaProxy,
  karmaConfigFor,
  karmaProxySnippet,
  parseApiAuth,
  roleCredentialEnv,
} from "./api-auth.js";
import { appNodeOf, parseYaml, parseYamlFile, resolveApp, type AppConfig } from "./preflight.js";
import { fieldsFor } from "./intake.js";
import { sessionBrokerAuthFor } from "./karma-run.js";

const REPO_CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "qa-pipeline.config.yaml");

test("parseApiAuth", async (t) => {
  await t.test("no block is bearer, carrying api-token-env (today's behaviour)", () => {
    assert.deepEqual(parseApiAuth({ "api-token-env": "QA_API_TOKEN" }), { mode: "bearer", tokenEnv: "QA_API_TOKEN" });
    assert.deepEqual(parseApiAuth({}), { mode: "bearer", tokenEnv: null });
    assert.deepEqual(parseApiAuth({ "api-auth": null, "api-token-env": "T" }), { mode: "bearer", tokenEnv: "T" });
  });

  await t.test("an explicit bearer block is bearer", () => {
    assert.deepEqual(parseApiAuth({ "api-auth": { mode: "bearer" }, "api-token-env": "T" }), { mode: "bearer", tokenEnv: "T" });
  });

  await t.test("session-broker: every key, header names lower-cased, prefix normalised", () => {
    const a = parseApiAuth({
      "api-auth": {
        mode: "session-broker",
        role: "admin",
        "login-module": "e2e/qalc/fixtures.ts",
        "login-export": "signIn",
        "login-arg": "values",
        "harvest-headers": ["EncHT", "x-csrf"],
        "refresh-ms": 20000,
        "api-prefix": "xwdapi/",
        port: 9900,
        "warm-route": "/secret-vault",
        "probe-request": "Project/getProjects",
      },
    });
    assert.deepEqual(a, {
      mode: "session-broker",
      role: "admin",
      loginModule: "e2e/qalc/fixtures.ts",
      loginExport: "signIn",
      loginArg: "values",
      harvestHeaders: ["encht", "x-csrf"],
      refreshMs: 20000,
      apiPrefix: "/xwdapi",
      port: 9900,
      warmRoute: "/secret-vault",
      probeRequest: "Project/getProjects",
    });
  });

  await t.test("session-broker defaults", () => {
    const a = parseApiAuth({ "api-auth": { mode: "session-broker", role: "admin", "login-module": "m.ts", "api-prefix": "/api" } });
    assert.ok(!("error" in a) && a.mode === "session-broker");
    if ("error" in a || a.mode !== "session-broker") return;
    assert.equal(a.loginExport, "login");
    assert.equal(a.loginArg, "env-names");
    assert.deepEqual(a.harvestHeaders, []);
    assert.equal(a.refreshMs, 15000);
    assert.equal(a.port, 9877);
    assert.equal(a.warmRoute, null);
  });

  await t.test("a malformed block is an error, never a silent bearer", () => {
    for (const block of [
      { mode: "oauth" },
      { mode: "session-broker", "login-module": "m.ts", "api-prefix": "/x" },
      { mode: "session-broker", role: "a", "login-module": "m.ts", "api-prefix": "/x", port: 70000 },
      { mode: "session-broker", role: "a", "login-module": "m.ts", "api-prefix": "/x", "harvest-headers": "encht" },
      { mode: "session-broker", role: "a", "login-module": "m.ts", "api-prefix": "/x", "login-arg": "token" },
      "session-broker",
    ])
      assert.ok("error" in parseApiAuth({ "api-auth": block }), JSON.stringify(block));
  });

  await t.test("parses through the shared YAML reader and resolveApp", () => {
    const cfg = parseYaml(
      [
        "apps:",
        "  a:",
        "    api-token-env: QA_API_TOKEN",
        "  b:",
        "    api-auth:",
        "      mode: session-broker",
        "      role: admin",
        "      login-module: e2e/f.ts",
        "      harvest-headers: [encht]",
        "      api-prefix: /xwdapi",
        "      port: 9877",
      ].join("\n"),
    );
    const a = resolveApp(cfg, "a") as AppConfig;
    const b = resolveApp(cfg, "b") as AppConfig;
    assert.deepEqual(a.apiAuth, { mode: "bearer", tokenEnv: "QA_API_TOKEN" });
    assert.equal((b.apiAuth as { mode: string }).mode, "session-broker");
  });

  await t.test("the repo config: pwdapp is session-broker, websm-ui stays bearer", () => {
    const cfg = parseYamlFile(REPO_CONFIG);
    const pwd = resolveApp(cfg, "pwdapp") as AppConfig;
    assert.equal((pwd.apiAuth as { mode: string }).mode, "session-broker");
    const sb = pwd.apiAuth as { role: string; loginModule: string; harvestHeaders: string[]; apiPrefix: string; port: number };
    assert.equal(sb.role, "admin");
    assert.equal(sb.loginModule, "e2e/qalc/fixtures.ts");
    assert.deepEqual(sb.harvestHeaders, ["encht"]);
    assert.equal(sb.apiPrefix, "/xwdapi");
    assert.equal(pwd.defaultApiBaseUrl, "https://mim.arconnet.com/xwdapi/");
    const websm = resolveApp(cfg, "websm-ui") as AppConfig;
    assert.deepEqual(websm.apiAuth, { mode: "bearer", tokenEnv: "QA_API_TOKEN" });
    assert.ok(appNodeOf(cfg, "pwdapp"));
  });
});

test("roleCredentialEnv and exportsName", async (t) => {
  await t.test("a role names its login env vars by email or username", () => {
    assert.deepEqual(roleCredentialEnv({ admin: { email: "U", password: "P" } }, "admin"), { usernameEnv: "U", passwordEnv: "P" });
    assert.deepEqual(roleCredentialEnv({ admin: { username: "U2", password: "P2" } }, "admin"), { usernameEnv: "U2", passwordEnv: "P2" });
    assert.ok("error" in roleCredentialEnv({ admin: { email: "U" } }, "admin"));
    assert.ok("error" in roleCredentialEnv({}, "admin"));
  });

  await t.test("exportsName recognises the export forms, not a mere mention", () => {
    assert.ok(exportsName("export async function login(browser) {}", "login"));
    assert.ok(exportsName("export function login() {}", "login"));
    assert.ok(exportsName("export const login = async () => {}", "login"));
    assert.ok(exportsName("export { a, login as login, b }", "login"));
    assert.ok(!exportsName("async function login() {}\nexport { other }", "login"));
    assert.ok(!exportsName("export function loginAs() {}", "login"));
  });
});

/** A throw-away Angular-ish root: angular.json + a karma config. */
function ngRoot(karmaBody: string, opts: { confKarma?: string } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-sb-ng-"));
  fs.writeFileSync(
    path.join(root, "angular.json"),
    JSON.stringify({
      projects: {
        App: {
          architect: {
            test: {
              builder: "@angular-devkit/build-angular:karma",
              options: { main: "src/test.ts", karmaConfig: "karma.conf.js" },
              configurations: { "qalc-staged": { main: "src/test-qalc.ts", ...(opts.confKarma ? { karmaConfig: opts.confKarma } : {}) } },
            },
          },
        },
      },
    }),
  );
  fs.writeFileSync(path.join(root, opts.confKarma ?? "karma.conf.js"), karmaBody);
  return root;
}

test("Karma proxies detection", async (t) => {
  await t.test("qalc-staged inherits the default karma config unless it names its own", () => {
    const a = ngRoot("module.exports = () => {}");
    assert.equal(karmaConfigFor(a, "qalc-staged"), "karma.conf.js");
    const b = ngRoot("module.exports = () => {}", { confKarma: "karma.qalc.conf.js" });
    assert.equal(karmaConfigFor(b, "qalc-staged"), "karma.qalc.conf.js");
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  });

  await t.test("no proxies -> not ok, with the handover snippet", () => {
    const root = ngRoot("module.exports = function (config) { config.set({ port: 9876 }); };");
    const k = inspectKarmaProxy(root, "qalc-staged", "/xwdapi", 9877);
    assert.equal(k.ok, false);
    assert.equal(k.hasProxies, false);
    assert.match(k.detail, /no `proxies`/);
    assert.equal(k.snippet, karmaProxySnippet("/xwdapi", 9877));
    assert.match(k.snippet, /'\/xwdapi\/': 'http:\/\/127\.0\.0\.1:9877\/xwdapi\/'/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  await t.test("the snippet itself satisfies the detector; a proxy elsewhere does not", () => {
    const good = ngRoot(`module.exports = function (config) { config.set({ ${karmaProxySnippet("/xwdapi", 9877)} port: 9876 }); };`);
    assert.equal(inspectKarmaProxy(good, "qalc-staged", "/xwdapi", 9877).ok, true);
    const other = ngRoot(`module.exports = function (config) { config.set({ proxies: { '/assets/': 'http://localhost:4200/assets/' } }); };`);
    const k = inspectKarmaProxy(other, "qalc-staged", "/xwdapi", 9877);
    assert.equal(k.ok, false);
    assert.equal(k.hasProxies, true);
    const commented = ngRoot(`module.exports = function (config) { config.set({ // proxies: { '/xwdapi/': 'http://127.0.0.1:9877/xwdapi/' }\n }); };`);
    assert.equal(inspectKarmaProxy(commented, "qalc-staged", "/xwdapi", 9877).ok, false, "a commented-out entry is not a proxy");
    for (const r of [good, other, commented]) fs.rmSync(r, { recursive: true, force: true });
  });
});

/** A config with one bearer app and one session-broker app rooted at `root`. */
function writeConfig(root: string): string {
  const file = path.join(root, "qa-pipeline.config.yaml");
  const r = root.replace(/\\/g, "/");
  fs.writeFileSync(
    file,
    [
      "apps:",
      "  bearer-app:",
      "    short: ba",
      "    root: /nowhere/bearer",
      "    api-base-url-env: QALC_T_API",
      "    api-token-env: QALC_T_TOKEN",
      "    roles:",
      "      admin: { email: QALC_T_BA_USER, password: QALC_T_BA_PASS }",
      "  broker-app:",
      "    short: sb",
      `    root: ${r}`,
      "    api-base-url-env: QALC_T_API",
      "    roles:",
      "      admin: { email: QALC_T_SB_USER, password: QALC_T_SB_PASS }",
      "    api-auth:",
      "      mode: session-broker",
      "      role: admin",
      "      login-module: e2e/fixtures.ts",
      "      harvest-headers: [encht]",
      "      api-prefix: /xwdapi",
      "      port: 9877",
    ].join("\n"),
  );
  return file;
}

test("intake lists the role's login for a session-broker app, the token for a bearer app", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-sb-intake-"));
  const cfg = parseYamlFile(writeConfig(root));
  const broker = fieldsFor(resolveApp(cfg, "sb") as AppConfig, "component", root).map((f) => f.name);
  assert.ok(broker.includes("QALC_T_SB_USER") && broker.includes("QALC_T_SB_PASS"), broker.join(","));
  assert.ok(!broker.includes("QA_API_TOKEN"));
  const pass = fieldsFor(resolveApp(cfg, "sb") as AppConfig, "component", root).find((f) => f.name === "QALC_T_SB_PASS");
  assert.equal(pass?.secret, true);
  const bearer = fieldsFor(resolveApp(cfg, "ba") as AppConfig, "component", root).map((f) => f.name);
  assert.ok(bearer.includes("QALC_T_TOKEN"));
  assert.ok(!bearer.includes("QALC_T_BA_USER"), "a bearer component run does not ask for a login");
  fs.rmSync(root, { recursive: true, force: true });
});

test("karma-run finds session-broker mode by --app or by root, and nothing for bearer", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-sb-karma-"));
  const config = writeConfig(root);
  const byRoot = await sessionBrokerAuthFor(root, null, config);
  assert.equal(byRoot?.app, "broker-app");
  assert.equal(byRoot?.auth.port, 9877);
  assert.equal((await sessionBrokerAuthFor(root, "sb", config))?.auth.apiPrefix, "/xwdapi");
  assert.equal(await sessionBrokerAuthFor(root, "ba", config), null);
  assert.equal(await sessionBrokerAuthFor(path.join(root, "elsewhere"), null, config), null);
  fs.rmSync(root, { recursive: true, force: true });
});
