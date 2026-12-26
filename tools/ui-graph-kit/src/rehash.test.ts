/**
 * Gate 008 (`packet-hash-churn`): the component `packet-hash` is versioned.
 * Version 2 hashes the allowlisted sections only; the guard and the lane
 * decision accept exactly one reading per version; and `ui:rehash` migrates a
 * version-1 (or unversioned lane-era) header only when it can PROVE the packet
 * changed outside the hashed sections alone.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
  ARRANGE_FACTS_PLACEHOLDER,
  arrangeOnlyPacketHash,
  headingKeptPacketHash,
  contextStrippedPacketHash,
  hashedPacketText,
  normalizeHashedSection,
  packetSections,
  stripContextSections,
  legacyComponentReadings,
  neutralizeContextSections,
  arrangeFactsSection,
  componentPacketHash,
  extractArrangeFacts,
  locateArrangeFacts,
  neutralizeArrangeFacts,
  parseSourceAnswers,
  renderSourceAnswers,
  unknownSections,
  modulePacketHash,
} from "./source-answers.js";
import { decideLane, type SnapshotStore } from "./maintenance.js";
import { frontmatterField, packetBodyHashes, packetBodyReadings, runPreExecGuards } from "./spec-guard.js";
import { hashesAtDispatch } from "./ledger.js";
import { answersPrefixes, compareSections, proveContextOnly, restampHeader, runRehash } from "./rehash.js";
import { main as componentMain } from "./component-backlog.js";
import type { GraphNode, UiGraph } from "./types.js";

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

const ID = "app.components.Card";
const FM = ["---", `source-answers: ${ID}`, "by: qa-source-oracle", "run: r1", "---", ""].join("\n");
const PASS1 = FM + "\nORACLE: Card\n\nQ1: Constructor?\nANSWER: none\n\n```\nQ2: tag?\nANSWER: button\n```\n";
const PASS2 = PASS1 + "\n---\n\n<!-- pass 2: run r1, gate 006 -->\n\nQ1: Extents?\nANSWER: :10–:20\n";
const PASS3 = PASS2 + "\n---\n\n<!-- pass 3: run r1 -->\n\nQ1: Placeholder?\nANSWER: literal\n";
// The same three passes in the oracle's contract format — what the emitter
// accepts (validateSourceAnswers): numbering continues across passes.
const VPASS1 = FM + "\nQ1: Constructor?\nANSWER: none\nCITE: src/a.ts:3 `constructor() {}`\nCONF: certain\n";
const VPASS2 = VPASS1 + "\n---\n\n<!-- pass 2: run r1, gate 006 -->\n\nQ2: Extents?\nANSWER: :10–:20\nCITE: src/a.ts:10 `@Input() extents`\nCONF: certain\n";
const VPASS3 = VPASS2 + "\n---\n\n<!-- pass 3: run r1 -->\n\nQ3: Placeholder?\nANSWER: literal\nCITE: src/a.html:4 `placeholder=\"Name\"`\nCONF: certain\n";

interface Parts { s2?: string; s4?: string; s5?: string; cov?: string; maint?: string | null }
// Laid out in the emitter's order: 5.1, 5.2, 5.4, 5.5, 5.7 (+observed), 5.8?, 5.11?, 9, 5.9.
const bodyWith = (raw: string | null, mission = "Drive Card.", p: Parts = {}): string =>
  `## 5.1 Mission\n\n${mission}\n\n` +
  `## 5.2 Import & render\n\n${p.s2 ?? "render(Card)"}\n\n` +
  `## 5.4 Oracle inventory\n\n${p.s4 ?? "| 1 | role+name | button Like |"}\n\n` +
  `## 5.5 Mock surface\n\n${p.s5 ?? "None."}\n\n` +
  `## 5.7 Existing coverage\n\n${p.cov ?? "**Covered by: nobody**"}\n\n### Observed in runs — context, NOT an oracle\n\nnone yet\n\n` +
  (p.maint ? `## 5.8 Maintenance context\n\n${p.maint}\n\n### What moved\n\nnothing\n\n` : "") +
  (raw ? arrangeFactsSection(parseSourceAnswers(raw, ID)) : "") +
  `## 9 Non-coverage — surfaces\n\nNone.\n\n## 5.9 Designer constraints\n\n1. rule\n`;

describe("componentPacketHash — allowlisted sections only", () => {
  test("unchanged by §5.11 edits; changed by an edit in a hashed section", () => {
    const h1 = componentPacketHash(bodyWith(PASS1));
    assert.equal(componentPacketHash(bodyWith(PASS2)), h1, "a new oracle pass does not move it");
    assert.equal(componentPacketHash(bodyWith(PASS3)), h1);
    assert.notEqual(sha(bodyWith(PASS2)), sha(bodyWith(PASS1)), "the plain hash did move");
    assert.notEqual(componentPacketHash(bodyWith(PASS1).replace("1. rule", "1. rule\n2. another rule")), h1, "§5.9 rules are hashed");
  });

  test("allowlist: a §9 change and a §5.1 sibling-list change leave it unchanged; a §5.4 row change moves it", () => {
    const h = componentPacketHash(bodyWith(PASS1));
    assert.equal(componentPacketHash(bodyWith(PASS1).replace("None.\n\n## 5.9", "| `<span>` | dynamic-name | interpolated |\n\n## 5.9")), h, "§9 gained a surface");
    assert.equal(
      componentPacketHash(bodyWith(PASS1, "Drive Card. **§7 split `b7.1`.** Sibling packets: `a.b7.2`, `a.b8`.")),
      componentPacketHash(bodyWith(PASS1, "Drive Card. **§7 split `b7`.** Sibling packets: `a.b8`.")),
      "§5.1 sibling ids",
    );
    assert.equal(componentPacketHash(bodyWith(PASS1, "Drive Card against 9 fact(s).")), h, "§5.1 is not hashed at all");
    assert.notEqual(componentPacketHash(bodyWith(PASS1, undefined, { s4: "| 1 | role+name | button Like (i18n key `Card.Like`) |" })), h, "§5.4 row");
    // Component-wide counts inside hashed sections are normalised out.
    assert.equal(
      componentPacketHash(bodyWith(PASS1, undefined, { s4: "| 1 | role+name | button Like |\n\n26 surface(s) yielded no row — each is listed with its unblock in §9.\n" })),
      componentPacketHash(bodyWith(PASS1, undefined, { s4: "| 1 | role+name | button Like |\n\n27 surface(s) yielded no row — each is listed with its unblock in §9.\n" })),
    );
    assert.equal(normalizeHashedSection("5.10", "| `api:GET:/x` | on mount, 2 element(s) |"), "| `api:GET:/x` | on mount, N element(s) |");
    // Only the allowlisted sections are in the hashed text.
    const t = hashedPacketText(bodyWith(PASS1, undefined, { maint: "m" }));
    assert.deepEqual([...t.matchAll(/^## (\S+)/gm)].map((m) => m[1]), ["5.2", "5.4", "5.5", "5.9"]);
  });

  test("packetSections cuts exactly and keeps §5.11 whole (a `## ` inside the answers is not a section)", () => {
    const raw = PASS1 + "\n## 5.4 Oracle inventory (inside the answers)\n";
    const b = bodyWith(raw);
    const s = packetSections(b);
    assert.equal(s.map((x) => x.text).join(""), b);
    assert.deepEqual(s.map((x) => x.key), ["5.1", "5.2", "5.4", "5.5", "5.7", "5.11", "9", "5.9"]);
    assert.equal(componentPacketHash(b), componentPacketHash(bodyWith(PASS1)));
  });

  test("§5.7 and §5.8 edits leave it unchanged; §5.2, §5.4 and §5.5 edits move it", () => {
    const h = componentPacketHash(bodyWith(PASS1));
    assert.equal(componentPacketHash(bodyWith(PASS1, undefined, { cov: "**Covered by: qalc**\n\n| test file | origin |" })), h, "§5.7 coverage flip");
    assert.equal(componentPacketHash(bodyWith(PASS1).replace("none yet", "2 passed, 1 failed")), h, "observed block inside §5.7");
    const m1 = componentPacketHash(bodyWith(PASS1, undefined, { maint: "prior A" }));
    assert.equal(componentPacketHash(bodyWith(PASS3, undefined, { maint: "prior B, diff of 4 facts", cov: "**Covered by: qalc**" })), m1, "§5.8 content + §5.7 + §5.11");
    // The headings-kept reading (still accepted) did count §5.8's presence.
    assert.notEqual(headingKeptPacketHash(bodyWith(PASS1, undefined, { maint: "prior A" })), headingKeptPacketHash(bodyWith(PASS1)));
    assert.notEqual(componentPacketHash(bodyWith(PASS1, undefined, { s2: "render(Card, { inputs })" })), h, "§5.2");
    assert.notEqual(componentPacketHash(bodyWith(PASS1, undefined, { s4: "| 1 | role+name | button Unlike |" })), h, "§5.4");
    assert.notEqual(componentPacketHash(bodyWith(PASS1, undefined, { s5: "provide LeaseHttp" })), h, "§5.5");
    const n = neutralizeContextSections(bodyWith(PASS1, undefined, { maint: "prior A" }));
    assert.match(n, /^## 5\.7 Existing coverage\n\n<!-- context: content excluded[^\n]*\n\n## 5\.8 Maintenance context\n\n<!-- context:[^\n]*\n\n## 5\.11 /m);
    assert.doesNotMatch(n, /Observed in runs|What moved/);
  });

  test("adding a §5.8 where none existed leaves it unchanged; absent and present read the same", () => {
    const h = componentPacketHash(bodyWith(PASS1));
    assert.equal(componentPacketHash(bodyWith(PASS1, undefined, { maint: "A QALC test already exists…" })), h, "§5.8 added");
    assert.equal(componentPacketHash(bodyWith(null)), h, "§5.11 itself is not counted either (its effect on §5.9 et al. still is)");
    assert.equal(stripContextSections(bodyWith(PASS3, undefined, { maint: "x", cov: "y" })), stripContextSections(bodyWith(null)));
    assert.doesNotMatch(stripContextSections(bodyWith(PASS1, undefined, { maint: "x" })), /## 5\.7|## 5\.8|## 5\.11|Observed in runs/);
  });

  test("the §5.11 placeholder of the earlier readings; a body without context hashes plain", () => {
    const none = bodyWith(null);
    assert.equal(arrangeOnlyPacketHash(none), sha(none), "no §5.11: the §5.11-only reading is the plain one");
    const bare = "## 5.1 Mission\n\nx\n\n## 9 Non-coverage — surfaces\n\nNone.\n";
    assert.equal(contextStrippedPacketHash(bare), sha(bare), "no context section at all: the plain context-stripped hash");
    assert.notEqual(arrangeOnlyPacketHash(bodyWith(PASS1)), arrangeOnlyPacketHash(none), "the §5.11-only reading kept presence");
    const n = neutralizeArrangeFacts(bodyWith(PASS2));
    assert.match(n, /^## 5\.11 Arrange facts \(qa-source-oracle\)\n\n<!-- arrange facts: content excluded/m);
    assert.ok(n.includes(ARRANGE_FACTS_PLACEHOLDER));
    assert.doesNotMatch(n, /ORACLE: Card/);
  });

  test("unknownSections: every emitted section is classified; a new one is reported", () => {
    assert.deepEqual(unknownSections(bodyWith(PASS2, undefined, { maint: "stale" })), []);
    assert.deepEqual(unknownSections(bodyWith(PASS1) + "## 5.12 Extra facts\n\nx\n"), ["## 5.12 Extra facts"]);
    assert.deepEqual(unknownSections(bodyWith(PASS1) + "## Notes\n\nx\n"), ["## Notes"]);
    // A `## ` line inside the fenced answers is not a section.
    assert.deepEqual(unknownSections(bodyWith(PASS1.replace("ANSWER: none", "ANSWER: none\n## Not a section"))), []);
  });

  test("the located section is exactly what the renderer emitted (a ``` inside the answers does not end it)", () => {
    const sa = parseSourceAnswers(PASS2, ID);
    const b = bodyWith(PASS2);
    assert.equal(extractArrangeFacts(b), renderSourceAnswers(sa).join("\n") + "\n");
    assert.ok(b.slice(locateArrangeFacts(b)!.end).startsWith("## 9 Non-coverage"));
  });
});

describe("guard, ledger and lane decision read the same hash", () => {
  test("packetBodyHashes: exactly one reading per version; other suites are plain", () => {
    const body = bodyWith(PASS2);
    const text = `---\npacket: ${ID}\n---\n\n# ${ID}\n${body}`;
    const v2 = packetBodyHashes(text, "component", 2);
    assert.equal(v2[v2.length - 1], componentPacketHash(body), "version 2: the allowlist reading of the heading-stripped body");
    assert.deepEqual(v2, packetBodyReadings(text).map(componentPacketHash));
    assert.deepEqual(packetBodyHashes(text, "component", 1), packetBodyReadings(text).map(sha), "version 1: plain");
    assert.deepEqual(packetBodyHashes(text, "component"), packetBodyHashes(text, "component", 1), "no version reads as 1");
    for (const legacy of [arrangeOnlyPacketHash(body), headingKeptPacketHash(body), contextStrippedPacketHash(body)])
      assert.ok(![...v2, ...packetBodyHashes(text, "component", 1)].includes(legacy), "no intermediate reading is accepted");
    // The intermediate forms survive only for ui:rehash.
    assert.deepEqual(legacyComponentReadings(body), [
      sha(body), arrangeOnlyPacketHash(body), headingKeptPacketHash(body), contextStrippedPacketHash(body), componentPacketHash(body),
    ]);
    assert.deepEqual(packetBodyHashes(text, "unit", 2), packetBodyHashes(text, "unit"), "unit ignores the component version");
    assert.deepEqual(packetBodyHashes(text, "unit"), packetBodyReadings(text).map(modulePacketHash), "unit: §5.11 left out");
    assert.equal(modulePacketHash(bodyWith(null)), sha(bodyWith(null)), "a module body without §5.11 hashes plain");
    assert.equal(modulePacketHash(bodyWith(PASS3)), modulePacketHash(bodyWith(PASS1)), "an oracle pass never moves a module packet");
    assert.deepEqual(packetBodyReadings(text).map(sha), packetBodyHashes(text));
  });

  test("decideLane: a version-2 test stays current across §5.11, §5.7 and §5.8 changes; one reading per version", () => {
    const core1 = bodyWith(PASS1);
    const body1 = core1 + "\n<!-- observed: run 1 -->\n";
    const core2 = bodyWith(PASS3);
    const fresh2 = core2 + "\n<!-- observed: run 2 -->\n";
    // Recorded by the versioned emitter.
    const store: SnapshotStore = {
      tool: "qalc:oracle-snapshot", id: ID, suite: "component", pins: {},
      revisions: [{ packetHash: componentPacketHash(body1), coreHash: componentPacketHash(core1), hashVersion: 2, graphHash: "g", lane: "coverage", facts: {}, body: body1 }],
    };
    const prior = { file: "t.staged.ts", packet: ID, packetHash: componentPacketHash(body1), graphHash: "g", specVersion: 1, packetHashVersion: 2, location: "staged" as const };
    const d = decideLane({ id: ID, priors: [prior], store, facts: {}, coreBody: core2, freshBody: fresh2, versionedHash: true });
    assert.equal(d.coveredCurrent, true);
    assert.equal(componentPacketHash(d.frozenBody!), prior.packetHash);
    assert.match(d.frozenBody!, /<!-- pass 3: run r1 -->/, "today's arrange facts reach the packet");
    assert.match(d.frozenBody!, /observed: run 1/, "outside the context sections the frozen body is the recorded one");
    // A frozen body never carries stale §5.7/§5.8: today's §5.7 replaces it, and a stale §5.8 goes.
    const staleBody = bodyWith(PASS1, undefined, { cov: "**Covered by: nobody**", maint: "stale: designed against another revision" });
    const store2: SnapshotStore = { ...store, revisions: [{ packetHash: componentPacketHash(staleBody), coreHash: componentPacketHash(core1), hashVersion: 2, graphHash: "g", lane: "maintenance", facts: {}, body: staleBody }] };
    const fresh3 = bodyWith(PASS3, undefined, { cov: "**Covered by: qalc**" }) + "\n<!-- observed: run 3 -->\n";
    const prior2 = { ...prior, packetHash: componentPacketHash(staleBody) };
    const d2 = decideLane({ id: ID, priors: [prior2], store: store2, facts: {}, coreBody: core2, freshBody: fresh3, versionedHash: true });
    assert.equal(d2.coveredCurrent, true);
    assert.equal(componentPacketHash(d2.frozenBody!), componentPacketHash(staleBody));
    assert.match(d2.frozenBody!, /\*\*Covered by: qalc\*\*/);
    assert.doesNotMatch(d2.frozenBody!, /## 5\.8|stale: designed/);
    assert.match(d2.frozenBody!, /<!-- pass 3: run r1 -->/);
    // The same hash with no version line reads as version 1 (plain sha256): stale until ui:rehash states the version.
    const unversioned = decideLane({ id: ID, priors: [{ ...prior, packetHashVersion: null }], store, facts: {}, coreBody: core2, freshBody: fresh2, versionedHash: true });
    assert.equal(unversioned.lane, "maintenance");
    // A version-1 test whose packet did not change at all is current, re-emitted byte for byte.
    const v1 = decideLane({ id: ID, priors: [{ ...prior, packetHash: sha(fresh2), packetHashVersion: null }], store, facts: {}, coreBody: core2, freshBody: fresh2, versionedHash: true });
    assert.equal(v1.coveredCurrent, true);
    assert.equal(v1.frozenBody, fresh2);
    // Module packets (no flag): plain sha256 throughout, so the same input is stale.
    const u = decideLane({ id: ID, priors: [prior], store, facts: {}, coreBody: core2, freshBody: fresh2 });
    assert.equal(u.lane, "maintenance");
    // An edit inside a hashed section is never current.
    const moved = decideLane({ id: ID, priors: [prior], store, facts: {}, coreBody: bodyWith(PASS3, undefined, { s4: "| 1 | role+name | button Unlike |" }), freshBody: fresh2, versionedHash: true });
    assert.equal(moved.lane, "maintenance");
  });
});

describe("rehash proof and rewrite (pure)", () => {
  test("answersPrefixes: pass 1 only, passes 1–2, the whole file", () => {
    const labels = [...new Set(answersPrefixes(PASS3).map((p) => p.label))];
    assert.deepEqual(labels, ["pass 1 only", "passes 1–2", "passes 1–3 (whole file)"]);
    assert.ok(answersPrefixes(PASS3).some((p) => p.raw === PASS1));
    assert.ok(answersPrefixes(PASS3).some((p) => p.raw === PASS2));
  });

  test("a packet that changed only in §5.11 is eligible; one that changed elsewhere is refused", () => {
    const H = sha(bodyWith(PASS1)); // stamped by the old emitter against pass 1
    const now = `---\npacket: ${ID}\n---\n\n# ${ID}\n${bodyWith(PASS3)}`;
    const ok = proveContextOnly(now, H, { raw: PASS3, id: ID });
    assert.equal(ok.status, "eligible");
    assert.equal(ok.status === "eligible" && ok.matched, "pass 1 only");
    assert.equal(ok.status === "eligible" && ok.newHash, componentPacketHash(bodyWith(PASS3)));

    const elsewhere = `---\npacket: ${ID}\n---\n\n# ${ID}\n${bodyWith(PASS3, undefined, { s5: "provide LeaseHttp" })}`;
    const no = proveContextOnly(elsewhere, H, { raw: PASS3, id: ID });
    assert.equal(no.status, "refused");
    assert.match(no.reason, /no §5\.11 reconstruction .* reproduces .*maintenance lane/);

    // Stamped before §5.11 existed: the section's arrival changed nothing else here.
    assert.equal(proveContextOnly(now, sha(bodyWith(null)), { raw: PASS3, id: ID }).status, "eligible");
    // Today's hash with no version line (the lane-era emitter): eligible, to state the version.
    const lineOnly = proveContextOnly(now, componentPacketHash(bodyWith(PASS1)), { raw: PASS3, id: ID });
    assert.equal(lineOnly.status, "eligible");
    assert.equal(lineOnly.status === "eligible" && lineOnly.matched, "current definition, version line missing");
    // A version-2 header: unchanged when it matches, refused (a real change) when it does not.
    assert.equal(proveContextOnly(now, componentPacketHash(bodyWith(PASS1)), { raw: PASS3, id: ID }, [], 2).status, "unchanged");
    const real = proveContextOnly(elsewhere, componentPacketHash(bodyWith(PASS1)), { raw: PASS3, id: ID }, [], 2);
    assert.equal(real.status, "refused");
    assert.match(real.reason, /packet changed — maintenance lane/);
    // No answers file: nothing to reconstruct from.
    assert.equal(proveContextOnly(now, H, null).status, "refused");
  });

  test("stored-revision path: a §5.7+§5.8+§5.11 change is eligible; a §5.4 change is refused", () => {
    // Designed against: pass 1, nobody covering, no §5.8.
    const then = bodyWith(PASS1);
    const H = sha(then);
    const revs = [{ packetHash: H, body: then }];
    // Today: promoted (§5.7 flips), stale prior (§5.8 added), pass 3 landed (§5.11).
    const nowBody = bodyWith(PASS3, undefined, { cov: "**Covered by: qalc**", maint: "prior test designed against a different revision" });
    const now = `---\npacket: ${ID}\n---\n\n# ${ID}\n${nowBody}`;
    // Path 1 cannot prove it (§5.7/§5.8 moved too)…
    assert.equal(proveContextOnly(now, H, { raw: PASS3, id: ID }).status, "refused");
    // …path 2 can.
    const ok = proveContextOnly(now, H, { raw: PASS3, id: ID }, revs);
    assert.equal(ok.status, "eligible", ok.reason);
    assert.match(ok.reason, /no hashed section differs \(context that did: §5\.7 Existing coverage, §5\.8 Maintenance context \(added\), §5\.11 Arrange facts/);
    assert.equal(ok.status === "eligible" && ok.newHash, componentPacketHash(nowBody));
    // A §5.4 change on top: refused, and the reason names the section.
    const s4 = bodyWith(PASS3, undefined, { cov: "**Covered by: qalc**", s4: "| 1 | role+name | button Unlike |" });
    const no = proveContextOnly(`---\npacket: ${ID}\n---\n\n# ${ID}\n${s4}`, H, { raw: PASS3, id: ID }, revs);
    assert.equal(no.status, "refused");
    assert.match(no.reason, /hashed section\(s\) differ: §5\.4 Oracle inventory/);
    // No revision hashes to the stamp: refused with that reason.
    assert.match(proveContextOnly(now, "f".repeat(64), null, revs).reason, /no stored revision \(1 on file\) hashes to ffffffffffff/);
    // The section comparison itself.
    assert.deepEqual(compareSections(then, nowBody).hashed, []);
    assert.deepEqual(compareSections(then, bodyWith(PASS1, undefined, { s5: "x" })).hashed, ["§5.5 Mock surface"]);
  });

  test("stored-revision path: a §9 + §5.1 sibling change is eligible (the re-split case)", () => {
    const then = bodyWith(PASS1, "Drive Card. Sibling packets: `a.b7`, `a.b8`.");
    const H = sha(then);
    const nowBody = bodyWith(PASS1, "Drive Card. Sibling packets: `a.b7.1`, `a.b7.2`, `a.b8`.").replace(
      "None.\n\n## 5.9",
      "| `<span>` | dynamic-name | interpolated child |\n\n## 5.9",
    );
    const r = proveContextOnly(`---\npacket: ${ID}\n---\n\n# ${ID}\n${nowBody}`, H, { raw: PASS1, id: ID }, [{ packetHash: H, body: then }]);
    assert.equal(r.status, "eligible", r.reason);
    assert.match(r.reason, /context that did: §5\.1 Mission, §9 Non-coverage — surfaces/);
    assert.deepEqual(compareSections(then, nowBody).context, ["§5.1 Mission", "§9 Non-coverage — surfaces"]);
  });

  test("restampHeader touches only the packet-hash line and adds the version and rehashed lines (CRLF kept)", () => {
    const old = "a".repeat(64);
    const neu = "b".repeat(64);
    for (const eol of ["\n", "\r\n"]) {
      const src = [`/** qalc-provenance`, ` *  spec: ${ID}`, ` *  packet-hash: ${old}`, ` *  graph-hash: g`, ` */`, `it("x", () => {});`, ``].join(eol);
      const out = restampHeader(src, old, neu, "008-x.decision.json")!;
      const want = [
        `/** qalc-provenance`, ` *  spec: ${ID}`, ` *  packet-hash: ${neu}`, ` *  packet-hash-version: 2`,
        ` *  rehashed: 008-x.decision.json (${old.slice(0, 12)})`, ` *  graph-hash: g`, ` */`, `it("x", () => {});`, ``,
      ].join(eol);
      assert.equal(out, want);
    }
    assert.equal(restampHeader(`/** qalc-provenance\n *  packet-hash: ${old}\n */\n`, neu, old, "g.json"), null, "the stamp must be the one proven");
    assert.equal(
      restampHeader(`/** qalc-provenance\n *  packet-hash: ${old}\n *  packet-hash-version: 2\n */\n`, old, neu, "g.json"),
      null,
      "a header that already states a version is never migrated",
    );
  });
});

// ===========================================================================
// End to end: emitter → old-stamped test → oracle pass → guard → ui:rehash
// ===========================================================================

function write(root: string, rel: string, text: string): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, "utf8");
}

function runCli(main: () => number, args: string[]): number {
  const argv = process.argv;
  const log = console.log;
  const err = console.error;
  process.argv = ["node", "cli", ...args];
  console.log = () => {};
  console.error = () => {};
  try {
    return main();
  } finally {
    process.argv = argv;
    console.log = log;
    console.error = err;
  }
}

function graphOf(buttons: string[]): UiGraph {
  const C = "component:app:src/components/Card.tsx#Card";
  return {
    version: "t", generatedAt: "t", diagnostics: [], stats: {},
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework: "react+vite" } as unknown as GraphNode,
      {
        id: C, type: "component", label: "Card", app: "app", file: "src/components/Card.tsx", line: 1, name: "Card", exportName: "Card",
        exportKind: "named", moduleSpecifier: "@/components/Card", isDefaultExport: false, kind: "fragment",
        props: [], propSpecs: [], content: [], hookOrigins: [], overlay: null, portal: false, hooks: [],
      } as unknown as GraphNode,
      ...buttons.map((name, i) => ({
        id: `element:app:${C}:${name}`, type: "element", label: name, app: "app", component: C, tag: "button", kind: "button",
        role: "button", actions: ["click"], name: { value: name, source: "text", dynamic: false }, attrs: {}, handlers: {}, states: {},
        visibility: { gates: [], repeated: false, behindOverlay: false }, scope: { chain: [], portal: false, container: null },
        validation: [], locators: [], ambiguity: { duplicates: [], strictModeRisk: false }, fragility: { score: 0, reasons: [] },
        effects: { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: false },
        hints: { needsTestId: false, suggestedTestId: null, debounceMs: null, routes: [], preconditionPath: [], preconditionSteps: [], preconditionRefs: [], settleOn: [], assertOn: { empty: [], error: [] } },
        line: 5 + i,
      }) as unknown as GraphNode),
    ],
    edges: [],
  };
}

const testFile = (hash: string): string =>
  [`/** qalc-provenance`, ` *  spec: ${ID}`, ` *  suite: component`, ` *  packet-hash: ${hash}`, ` *  graph-hash: g0`, ` */`,
    `import { expect, it } from "vitest";`, `it("x", () => { expect(1 + 1).toBe(2); });`, ``].join("\n");

describe("ui:rehash end to end", () => {
  test("§5.11-only change: guard rejects the old stamp, rehash proves and re-stamps, guard accepts; later passes keep it current", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-rehash-"));
    const out = path.join(root, "ui-graph-out");
    const packetFile = path.join(out, "qa", "component-packets", `${ID}.md`);
    const staged = `src/__tests__/qalc/staged/${ID}.staged.tsx`;
    const emit = () => assert.equal(runCli(componentMain, ["--root", root, "--out", "ui-graph-out"]), 0);
    const guardFails = () =>
      runPreExecGuards({ root, suite: "component", files: [staged] }).findings.filter((f) => f.check === "packet-hash" || f.check === "packet-missing");

    write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graphOf(["Like"])));
    write(root, `ui-graph-out/qa/source-answers/${ID}.md`, VPASS1);
    emit();
    const v1 = fs.readFileSync(packetFile, "utf8");
    const body1 = packetBodyReadings(v1).pop()!;
    // The emitter stamps the new definition, says which, and the ledger records it.
    assert.equal(frontmatterField(v1, "packet-hash"), componentPacketHash(body1));
    assert.equal(frontmatterField(v1, "packet-hash-version"), "2");
    assert.equal(hashesAtDispatch(out, "component", ID).packetHash, componentPacketHash(body1));
    // A test stamped the OLD way (plain sha256 of the pass-1 body).
    const oldH = sha(body1);
    write(root, staged, testFile(oldH));
    assert.deepEqual(guardFails(), [], "the plain reading is still accepted while the packet is unchanged");

    // Oracle pass 2 lands; the packet is rebuilt.
    write(root, `ui-graph-out/qa/source-answers/${ID}.md`, VPASS2);
    emit();
    const v2 = fs.readFileSync(packetFile, "utf8");
    assert.equal(frontmatterField(v2, "packet-hash"), frontmatterField(v1, "packet-hash"), "the stamp did not churn");
    // The version-1 test stays current: its oracle did not move, so its packet
    // is re-emitted frozen — byte for byte what it was designed against, so
    // without pass 2's facts — and the guard keeps passing.
    assert.match(v2, /^covered-current: true$/m);
    assert.doesNotMatch(v2, /<!-- pass 2/);
    assert.deepEqual(guardFails(), []);

    const gate = path.join(root, "008-run2-decisions.decision.json");
    const dry = runRehash({ root, qaOut: out, files: [staged], gateFile: gate, dryRun: true });
    assert.equal(dry[0].status, "eligible", dry[0].reason);
    assert.match(dry[0].reason, /pass 1 only/);
    assert.equal(fs.readFileSync(path.join(root, staged), "utf8"), testFile(oldH), "a dry run writes nothing");

    const real = runRehash({ root, qaOut: out, files: [staged], gateFile: gate, dryRun: false });
    assert.equal(real[0].status, "re-stamped");
    const after = fs.readFileSync(path.join(root, staged), "utf8");
    const newH = componentPacketHash(packetBodyReadings(v2).pop()!);
    assert.equal(
      after,
      testFile(oldH).replace(
        ` *  packet-hash: ${oldH}\n`,
        ` *  packet-hash: ${newH}\n *  packet-hash-version: 2\n *  rehashed: 008-run2-decisions.decision.json (${oldH.slice(0, 12)})\n`,
      ),
    );
    assert.deepEqual(guardFails(), []);
    assert.equal(runRehash({ root, qaOut: out, files: [staged], gateFile: gate, dryRun: false })[0].status, "unchanged", "idempotent");

    // Pass 3: the re-stamped test stays current and the guard keeps passing.
    write(root, `ui-graph-out/qa/source-answers/${ID}.md`, VPASS3);
    emit();
    const v3 = fs.readFileSync(packetFile, "utf8");
    assert.match(v3, /^covered-current: true$/m);
    assert.match(v3, /<!-- pass 3: run r1 -->/, "the packet carries today's arrange facts");
    assert.deepEqual(guardFails(), []);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("a packet that changed outside §5.11 is refused and the file is untouched", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-rehash-"));
    const out = path.join(root, "ui-graph-out");
    const packetFile = path.join(out, "qa", "component-packets", `${ID}.md`);
    const staged = `src/__tests__/qalc/staged/${ID}.staged.tsx`;
    const emit = () => assert.equal(runCli(componentMain, ["--root", root, "--out", "ui-graph-out"]), 0);
    write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graphOf(["Like"])));
    write(root, `ui-graph-out/qa/source-answers/${ID}.md`, VPASS1);
    emit();
    const oldH = sha(packetBodyReadings(fs.readFileSync(packetFile, "utf8")).pop()!);
    write(root, staged, testFile(oldH));
    // The oracle moves (a new button) AND a pass lands.
    write(root, "ui-graph-out/ui-graph.json", JSON.stringify(graphOf(["Like", "Share"])));
    write(root, `ui-graph-out/qa/source-answers/${ID}.md`, VPASS2);
    emit();
    const r = runRehash({ root, qaOut: out, files: [staged], gateFile: "g.json", dryRun: false });
    assert.equal(r[0].status, "refused");
    assert.match(r[0].reason, /maintenance lane/);
    assert.equal(fs.readFileSync(path.join(root, staged), "utf8"), testFile(oldH));
    fs.rmSync(root, { recursive: true, force: true });
  });
});
