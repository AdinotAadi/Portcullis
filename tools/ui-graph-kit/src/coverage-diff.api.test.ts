/**
 * G9 — the API axis of coverage-diff: an endpoint counts as verified only when
 * a PASSING, non-quarantined test asserted it against the backend contract.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { apiVerifiedFrom } from "./coverage-diff.js";

test("apiVerifiedFrom", () => {
  const v = apiVerifiedFrom({
    tests: [
      { title: "a", status: "passed", annotations: [{ type: "qalc-api", description: "api:POST:/api/x|201|schema-ok" }] },
      { title: "b", status: "failed", annotations: [{ type: "qalc-api", description: "api:GET:/api/y|200|schema-ok" }] },
      { title: "c", status: "passed", quarantined: true, annotations: [{ type: "qalc-api", description: "api:GET:/api/z|200|schema-ok" }] },
      { title: "d", status: "passed", annotations: [{ type: "other", description: "api:GET:/api/w|200|schema-ok" }] },
    ],
  });
  assert.deepEqual([...v.keys()], ["api:POST:/api/x"], "failed, quarantined and non-qalc annotations credit nothing");
  assert.deepEqual([...v.get("api:POST:/api/x")!.statuses], ["201"]);
});
