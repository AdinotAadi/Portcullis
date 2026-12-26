/**
 * Hash-routed apps and foreign pages in runtime coverage.
 *
 * ArconPasswordApp is served at `/xwdui/#/<route>` and is launched from a
 * portal login on the same origin (`/#/login`). Before this fix the tracer
 * dropped the hash, so every screen collapsed onto `/xwdui/` and no routed
 * element could be credited; and the portal's Username/Password/Login fields
 * were credited to the app's own LoginComponent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isForeignUrl, parseTraces, sameScreen, screenPath } from "./coverage.js";

test("screenPath reads the route from a hash-routed URL", () => {
  assert.equal(screenPath("/xwdui/#/secret-vault"), "/secret-vault");
  assert.equal(screenPath("/xwdui/#/settings/vault-settings?tab=2"), "/settings/vault-settings");
  assert.equal(screenPath("/xwdui/#/"), "/");
});

test("screenPath keeps path routing and strips a base href", () => {
  assert.equal(screenPath("/users/42?x=1"), "/users/42");
  assert.equal(screenPath("/app/users", "/app/"), "/users");
  assert.equal(screenPath("/app", "/app"), "/");
  // a plain anchor is not a hash route
  assert.ok(sameScreen("/docs", "/docs#section-2"));
});

test("sameScreen matches graph routes against hash-routed URLs", () => {
  assert.ok(sameScreen("/secret-vault", "/xwdui/#/secret-vault"));
  assert.ok(sameScreen("/settings/vault-settings", "/xwdui/#/settings/vault-settings"));
  assert.ok(sameScreen("/secret/:id", "/xwdui/#/secret/77"));
  assert.ok(!sameScreen("/secret-vault", "/xwdui/#/secret-policy"));
  // unchanged behaviour for path routing
  assert.ok(sameScreen("/templates", "/templates?page=2"));
});

test("isForeignUrl flags pages outside the app base path", () => {
  assert.ok(isForeignUrl("/#/login", "/xwdui/"));
  assert.ok(isForeignUrl("/", "/xwdui/"));
  assert.ok(isForeignUrl("/xwdui2/#/x", "/xwdui/"), "a sibling prefix is not the app");
  assert.ok(!isForeignUrl("/xwdui/#/secret-vault", "/xwdui/"));
  assert.ok(!isForeignUrl("/xwdui", "/xwdui/"));
  assert.ok(!isForeignUrl("/#/login", null), "no base path configured: nothing is foreign");
});

test("parseTraces drops rows from foreign pages and keeps hash-routed rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-trace-"));
  const rows = [
    { kind: "fill", role: "textbox", name: "Username", placeholder: "Username", url: "/#/login" },
    { kind: "click", role: "button", name: "Login", url: "/#/login/password" },
    { kind: "route", url: "/xwdui/#/settings/vault-settings" },
    { kind: "fill", role: "textbox", name: "Search settings by label", url: "/xwdui/#/settings/vault-settings" },
  ];
  fs.writeFileSync(path.join(dir, "t.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"));

  const withBase = parseTraces(dir, { appBasePath: "/xwdui/" });
  assert.equal(withBase.foreign, 2);
  assert.equal(withBase.usages.length, 1);
  assert.equal(withBase.usages[0]!.url, "/xwdui/#/settings/vault-settings");
  assert.ok(withBase.visited.includes("/xwdui/#/settings/vault-settings"));

  const noBase = parseTraces(dir);
  assert.equal(noBase.foreign, 0);
  assert.equal(noBase.usages.length, 3);
});
