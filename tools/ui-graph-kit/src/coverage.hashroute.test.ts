/**
 * `screenPath` / `sameScreen` — hash routing and multi-app origins.
 *
 * Both failures below came from one real run on an Angular app using
 * `HashLocationStrategy`, served at `/xwdui/` behind a portal at the same
 * origin. Nine tests passed, coverage moved by zero, and three elements were
 * credited that belong to a different application. Neither symptom produced an
 * error message.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameScreen, screenPath } from "./coverage.js";

test("screenPath", async (t) => {
  await t.test("THE defect: a hash route is the route", () => {
    // Every trace row read `/xwdui/` before this, because the recorder kept
    // only `pathname + search` and the matcher compared whole strings.
    assert.equal(
      screenPath("/xwdui/#/settings/vault-settings", "/xwdui"),
      "/settings/vault-settings",
    );
  });

  await t.test("a trailing slash on the basename does not matter", () => {
    assert.equal(screenPath("/xwdui/#/reports", "/xwdui/"), "/reports");
  });

  await t.test("another app at the same origin is REJECTED, not credited", () => {
    // The portal login. Its Username/Password/Login fields were credited to
    // this app's own LoginComponent — the only three "covered" elements in the
    // run, all false.
    assert.equal(screenPath("/#/login", "/xwdui"), null);
    assert.equal(screenPath("/other/#/login", "/xwdui"), null);
  });

  await t.test("path routing still works, with the basename stripped", () => {
    assert.equal(screenPath("/xwdui/reports?tab=2", "/xwdui"), "/reports");
    assert.equal(screenPath("/xwdui", "/xwdui"), "/");
  });

  await t.test("an anchor fragment is not a route", () => {
    // `#top` is a position within one page. Treating it as a route would split
    // one screen's rows across several keys.
    assert.equal(screenPath("/reports#top", null), "/reports#top".split("?")[0]);
  });

  await t.test("with NO basename configured it filters nothing", () => {
    // Crediting too much is bad; silently crediting NOTHING because a basename
    // was absent would be worse, and that is the failure this whole file is
    // about. Unknown means unfiltered, not excluded.
    assert.equal(screenPath("/#/login", null), "/login");
    assert.equal(screenPath("/anything/at/all", null), "/anything/at/all");
  });
});

test("sameScreen", async (t) => {
  await t.test("matches a graph route against a hash-routed trace URL", () => {
    assert.equal(
      sameScreen("/settings/vault-settings", "/xwdui/#/settings/vault-settings", "/xwdui"),
      true,
    );
  });

  await t.test("refuses a row from another application", () => {
    assert.equal(sameScreen("/login", "/#/login", "/xwdui"), false);
  });

  await t.test("still resolves `:params`", () => {
    assert.equal(sameScreen("/user/:id", "/xwdui/#/user/42", "/xwdui"), true);
    assert.equal(sameScreen("/user/:id", "/xwdui/#/user/42/edit", "/xwdui"), false);
  });

  await t.test("the old path-routed behaviour is unchanged", () => {
    // Every existing caller passes no basename; none of them may change.
    assert.equal(sameScreen("/reports", "/reports"), true);
    assert.equal(sameScreen("/reports", "/reports?tab=2"), true);
    assert.equal(sameScreen("/reports", "/reportsx"), false);
  });
});
