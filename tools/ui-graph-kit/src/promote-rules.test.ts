/**
 * When promotion may replace an existing promoted test (module-packet §6):
 * only a maintenance amendment of the same packet, never a human file.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { maintenanceReplaceAllowed } from "./promote-rules.js";

const ID = "pwdapp.src.app.shared.services.http.http-secret-share.service";

const unit = (packet: string, version: number) =>
  `/** qalc-provenance\n *  packet: ${packet}\n *  suite: unit\n *  packet-hash: p1\n *  graph-hash: g1\n *  spec-version: ${version}\n */\n`;

const comp = (id: string, hash: string) =>
  `/** qalc-provenance\n *  spec: ${id}\n *  suite: component\n *  packet-hash: ${hash}\n *  graph-hash: g\n *  goal: executed-green\n */\n`;

test("unit header: only the same packet at a higher spec-version", () => {
  assert.equal(maintenanceReplaceAllowed(unit(ID, 2), unit(ID, 1)).ok, true);
  assert.equal(maintenanceReplaceAllowed(unit(ID, 1), unit(ID, 1)).ok, false, "same version");
  assert.equal(maintenanceReplaceAllowed(unit(ID, 1), unit(ID, 2)).ok, false, "downgrade");
  assert.equal(maintenanceReplaceAllowed(unit(ID, 2), unit("other", 1)).ok, false, "different packet");
  assert.equal(maintenanceReplaceAllowed(unit(ID, 2), "describe('human', () => {});").ok, false, "human file");
  assert.equal(maintenanceReplaceAllowed("no header", unit(ID, 1)).ok, false, "staged without header");
});

test("component header (spec:, no spec-version): amends on a new packet-hash", () => {
  const ok = maintenanceReplaceAllowed(comp(ID, "new0000000000"), comp(ID, "old0000000000"));
  assert.equal(ok.ok, true, ok.reason);
  assert.match(ok.reason, /packet-hash old000000000… → new000000000…/);
  assert.equal(maintenanceReplaceAllowed(comp(ID, "same"), comp(ID, "same")).ok, false, "same revision");
  assert.equal(maintenanceReplaceAllowed(comp(ID, "new"), comp("other", "old")).ok, false, "different packet");
  assert.equal(maintenanceReplaceAllowed(comp(ID, "new"), "describe('human', () => {});").ok, false, "human file");
});

test("component header: hashes under different packet-hash-version are not compared", () => {
  const v2 = (id: string, hash: string) => comp(id, hash).replace(" *  graph-hash:", " *  packet-hash-version: 2\n *  graph-hash:");
  const r = maintenanceReplaceAllowed(v2(ID, "new0000000000"), comp(ID, "old0000000000"));
  assert.equal(r.ok, false);
  assert.match(r.reason, /different packet-hash-version \(2 vs 1\).*ui:rehash/);
  assert.equal(maintenanceReplaceAllowed(v2(ID, "new0000000000"), v2(ID, "old0000000000")).ok, true, "same version, new revision");
});
