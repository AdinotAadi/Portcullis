/**
 * Maintenance-lane detection — shared by `ui:module-backlog` and
 * `ui:component-backlog` (shared gap S2, component C15 §5.8).
 *
 * WHY THIS EXISTS
 * ---------------
 * Both emitters wrote `lane: coverage` as a literal. A packet whose oracle
 * moved under an existing QALC test was emitted exactly like a packet nobody
 * had ever tested, and the runner guard (`spec-guard.ts`) then failed the old
 * test on `packet-hash` with nothing telling a designer WHAT moved. The
 * contracts' §2 lanes and §5.8 were unimplementable.
 *
 * THE RULE
 * --------
 * A target has a prior test when a staged or promoted file in the suite's
 * configured directories carries a `qalc-provenance` header naming the
 * packet id. Then:
 *
 *  - the header's `packet-hash` is the hash of the body being emitted now
 *    → the test is CURRENT: `lane: coverage`, `covered-current: true`, ranked
 *    last, and the packet body is re-emitted byte-identical so the runner
 *    guard keeps passing;
 *  - otherwise → `lane: maintenance`, and the packet gains §5.8: the prior
 *    file, its header values, the prior spec document, and WHAT MOVED — a
 *    diff of the oracle snapshot recorded when the prior packet revision was
 *    emitted against the facts stated now.
 *
 * WHY A "CORE" HASH AND FROZEN BODIES
 * -----------------------------------
 * A packet body also carries context that moves for reasons that are not the
 * oracle: its rank (another module changed), §5.7 existing coverage (the
 * QALC test itself got promoted), and the S6 "observed in runs" block (a run
 * happened). Comparing raw body hashes would put every such target in the
 * maintenance lane after every run — and the runner guard would fail every
 * test the next time. So each emitter also builds a CORE body with that
 * context neutralised, and every emitted revision is recorded with its core
 * hash. A prior test whose recorded revision has today's core hash is current,
 * and its exact body is re-emitted (frozen) — the packet it was designed
 * against, byte for byte. Fresh context still reaches disk: `qa/observed/`,
 * the coverage JSONs and the backlog JSON are rewritten every time.
 *
 * WHERE THINGS LIVE (relative to `qaOut`, default `<root>/ui-graph-out`)
 *   qa/oracle-snapshots/<id>.json   one per packet id — revisions + pins
 *   qa/test-specs/<id>.md           prior unit spec (automation shares the dir)
 *   qa/component-specs/<id>.md      prior component spec
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { frontmatterField, parseProvenance } from "./spec-guard.js";
import {
  componentPacketHash,
  modulePacketHash,
  withTodaysContext,
  CONFIRM_FEEDBACK_CLOSE,
  CONFIRM_FEEDBACK_OPEN,
} from "./source-answers.js";
import { heldTargets, loadLedger, ISSUE_ID, type HeldRecord, type Ledger, type LedgerSuite } from "./ledger.js";
import { validateVote, type TallyRow, type TargetRollUp } from "./confirm-tally.js";
import { readHumanDecision } from "./gate.js";
import { compareOracleRows, type OracleRow, type ReevalRow, type ReevalVerdict } from "./oracle-rows.js";

export type MaintSuite = "unit" | "component";

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

// ===========================================================================
// Prior tests
// ===========================================================================

export interface PriorTest {
  /** Root-relative, forward slashes. */
  file: string;
  packet: string;
  packetHash: string | null;
  graphHash: string | null;
  specVersion: number | null;
  /** `packet-hash-version` of the header; null reads as 1 (see spec-guard). */
  packetHashVersion: number | null;
  /** `staged` = in the suite's staged dir; `promoted` = in its collected dir. */
  location: "staged" | "promoted";
}

export interface TestDir {
  dir: string;
  location: "staged" | "promoted";
}

const TEST_EXT = /\.(tsx?|mts)$/;

/**
 * Every QALC test in the given directories, keyed by the packet id its
 * provenance header names. Directories are read ONE level deep: promotion is a
 * rename into `<dir>/<id>.test.ts`, and a recursive walk would pick up the
 * other suite's files where one suite's dir contains the other's (saas keeps
 * `unit/` under the component dir).
 */
export function indexPriorTests(root: string, dirs: TestDir[], suite: MaintSuite): Map<string, PriorTest[]> {
  const out = new Map<string, PriorTest[]>();
  const seen = new Set<string>();
  for (const d of dirs) {
    const abs = path.resolve(root, d.dir);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) continue;
    for (const f of fs.readdirSync(abs).sort()) {
      if (!TEST_EXT.test(f) || f.endsWith(".d.ts")) continue;
      const p = path.join(abs, f);
      const key = path.resolve(p).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let src: string;
      try {
        if (!fs.statSync(p).isFile()) continue;
        src = fs.readFileSync(p, "utf8");
      } catch {
        continue;
      }
      const prov = parseProvenance(src);
      if (!prov.hasProvenance || !prov.packet) continue;
      // The unit contract states `suite:`; the component contract does not.
      if (prov.suite && prov.suite !== suite) continue;
      const list = out.get(prov.packet) ?? [];
      list.push({
        file: path.relative(root, p).replace(/\\/g, "/"),
        packet: prov.packet,
        packetHash: prov.packetHash,
        graphHash: prov.graphHash,
        specVersion: prov.specVersion,
        packetHashVersion: prov.packetHashVersion,
        location: d.location,
      });
      out.set(prov.packet, list);
    }
  }
  for (const l of out.values())
    l.sort((a, b) => (a.location === b.location ? a.file.localeCompare(b.file) : a.location === "promoted" ? -1 : 1));
  return out;
}

/** Where the prior spec document lives, relative to `qaOut`, when it exists. */
export function priorSpecDoc(qaOut: string, suite: MaintSuite, id: string): string | null {
  const rel = `qa/${suite === "component" ? "component-specs" : "test-specs"}/${id}.md`;
  return fs.existsSync(path.join(qaOut, rel)) ? rel : null;
}

// ===========================================================================
// Oracle facts and their diff
// ===========================================================================

/** The §5.4-relevant facts of one packet: stable key → stated value. */
export type OracleFacts = Record<string, string>;

/**
 * Turn `[key, value]` pairs into facts. A key seen twice gets `#2`, `#3`…
 * in order, so two identical-looking rows are both kept and the result is a
 * deterministic function of the input order.
 */
export function factsFrom(pairs: [string, string][]): OracleFacts {
  const counts = new Map<string, number>();
  const out: OracleFacts = {};
  for (const [k, v] of pairs) {
    const n = (counts.get(k) ?? 0) + 1;
    counts.set(k, n);
    out[n === 1 ? k : `${k}#${n}`] = v;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => a[0].localeCompare(b[0])));
}

export interface FactDiff {
  added: { key: string; value: string }[];
  removed: { key: string; value: string }[];
  changed: { key: string; from: string; to: string }[];
}

export function diffFacts(before: OracleFacts, after: OracleFacts): FactDiff {
  const added: FactDiff["added"] = [];
  const removed: FactDiff["removed"] = [];
  const changed: FactDiff["changed"] = [];
  for (const k of Object.keys(after).sort()) {
    if (!(k in before)) added.push({ key: k, value: after[k] });
    else if (before[k] !== after[k]) changed.push({ key: k, from: before[k], to: after[k] });
  }
  for (const k of Object.keys(before).sort()) if (!(k in after)) removed.push({ key: k, value: before[k] });
  return { added, removed, changed };
}

export const diffSize = (d: FactDiff): number => d.added.length + d.removed.length + d.changed.length;

// ===========================================================================
// Snapshot store
// ===========================================================================

export interface SnapshotRevision {
  /** Hash of the body emitted for this revision — what a test header cites. */
  packetHash: string;
  /** Hash of the core body (context neutralised). Equal core = same oracle and shape. */
  coreHash: string;
  /**
   * The component `packet-hash-version` both hashes were taken under. Absent
   * on revisions recorded before versioning, which read as version 1.
   */
  hashVersion?: number;
  graphHash: string;
  lane: "coverage" | "maintenance";
  facts: OracleFacts;
  /** The body exactly as emitted, so a current test's packet can be re-emitted frozen. */
  body: string;
}

export interface SnapshotStore {
  tool: "qalc:oracle-snapshot";
  id: string;
  suite: MaintSuite;
  /** Oldest first. */
  revisions: SnapshotRevision[];
  /**
   * A prior test whose packet revision was never recorded (it predates this
   * store) is diffed against the newest revision on file the FIRST time it is
   * seen — and that choice is pinned here, so the §5.8 it produces is the same
   * on every later emission (determinism: same inputs, same body).
   */
  pins: Record<string, string | null>;
}

const snapshotFile = (qaOut: string, id: string): string => path.join(qaOut, "qa", "oracle-snapshots", `${id}.json`);

export function readSnapshot(qaOut: string, id: string): SnapshotStore | null {
  const f = snapshotFile(qaOut, id);
  if (!fs.existsSync(f)) return null;
  try {
    const s = JSON.parse(fs.readFileSync(f, "utf8")) as SnapshotStore;
    if (!Array.isArray(s.revisions)) return null;
    return { ...s, pins: s.pins ?? {} };
  } catch {
    return null; // an unreadable store is the same as none; never a crash
  }
}

/** How many unreferenced revisions a store keeps besides the pinned/prior ones. */
export const KEEP_REVISIONS = 6;

/**
 * Record the revision just emitted and write the store. Revisions a prior test
 * or a pin still refers to are always kept; of the rest, the newest
 * `KEEP_REVISIONS`.
 */
export function commitRevision(
  qaOut: string,
  suite: MaintSuite,
  id: string,
  store: SnapshotStore | null,
  rev: SnapshotRevision,
  opts: { keep?: string[]; pins?: Record<string, string | null> } = {},
): SnapshotStore {
  const base: SnapshotStore = store ?? { tool: "qalc:oracle-snapshot", id, suite, revisions: [], pins: {} };
  const pins = { ...base.pins, ...(opts.pins ?? {}) };
  const revisions = base.revisions.filter((r) => r.packetHash !== rev.packetHash);
  revisions.push(rev);
  const keep = new Set([...(opts.keep ?? []), ...Object.keys(pins), ...Object.values(pins).filter((v): v is string => !!v)]);
  const recent = new Set(revisions.slice(-KEEP_REVISIONS).map((r) => r.packetHash));
  const kept = revisions.filter((r) => keep.has(r.packetHash) || recent.has(r.packetHash));
  const keptHashes = new Set(kept.map((r) => r.packetHash));
  // A pin whose prior hash is neither kept nor asked for is dead weight.
  const livePins = Object.fromEntries(
    Object.entries(pins).filter(([k]) => (opts.keep ?? []).includes(k) || keptHashes.has(k)).sort((a, b) => a[0].localeCompare(b[0])),
  );
  const out: SnapshotStore = { tool: "qalc:oracle-snapshot", id, suite, revisions: kept, pins: livePins };
  const f = snapshotFile(qaOut, id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(out, null, 2) + "\n", "utf8");
  return out;
}

// ===========================================================================
// The decision
// ===========================================================================

export interface LaneDecision {
  lane: "coverage" | "maintenance";
  /** A prior test exists and was designed against the packet as it is now. */
  coveredCurrent: boolean;
  /** Every prior test for this packet (promoted first). */
  priors: PriorTest[];
  /** The test the decision rests on: the current one, or the stale one to amend. */
  prior: PriorTest | null;
  /** When current: the body to emit verbatim (its hash is the prior's header hash). */
  frozenBody: string | null;
  /** Maintenance only: what the diff was computed against. */
  baseline: { kind: "revision" | "pinned" | "none"; packetHash: string | null; graphHash: string | null } | null;
  diff: FactDiff | null;
  /** Set when the prior test names the UNSPLIT packet this one was split from (§7). */
  viaParent: string | null;
  /** Pins to record with the revision (see SnapshotStore.pins). */
  pins: Record<string, string | null>;
}

export interface LaneInput {
  id: string;
  /** Prior tests naming THIS id. */
  priors: PriorTest[];
  store: SnapshotStore | null;
  facts: OracleFacts;
  /** The body with rank, coverage and observed context neutralised, and no §5.8. */
  coreBody: string;
  /** The body as it would be emitted in the coverage lane now. */
  freshBody: string;
  /**
   * §7 split packets: the id they were split from, its prior tests and store.
   * Used only when no test names this id yet.
   */
  parent?: { id: string; priors: PriorTest[]; store: SnapshotStore | null; siblingKeys: Set<string> };
  /**
   * Component packets: hashes are versioned (`packet-hash-version`, see
   * spec-guard). A header or revision is matched with the ONE reading of its
   * own version — version 2 is `componentPacketHash`, the allowlisted sections
   * only; version 1 is plain sha256. Unset (module packets): `modulePacketHash`
   * throughout — plain sha256 of the body without §5.11.
   */
  versionedHash?: boolean;
  /**
   * Why this target must be re-designed although its packet may be current —
   * a `test-defect` verdict or a quarantine escalation in the run ledger
   * (`maintenanceRequests`). With a prior test it is never `covered-current`.
   */
  forceMaintenance?: string | null;
}

/**
 * Decide the lane for one target. Pure apart from its inputs: the caller reads
 * the store and the prior-test index, and records the revision afterwards.
 */
export function decideLane(inp: LaneInput): LaneDecision {
  const versioned = inp.versionedHash === true;
  /** The hash of `body` under definition `v` — exactly one reading per version. */
  const hashFor = (body: string, v: number | null | undefined): string =>
    versioned ? ((v ?? 1) >= 2 ? componentPacketHash(body) : sha256(body)) : modulePacketHash(body);
  // A revision is "the same core" when today's core hashes, under the
  // revision's own definition, to the core hash it recorded.
  const sameCore = (rev: SnapshotRevision): boolean => hashFor(inp.coreBody, rev.hashVersion) === rev.coreHash;
  // A re-emitted (frozen or current) body never carries stale context. Under
  // version 2 only the allowlisted sections are hashed, so when today's fresh
  // body states the same ones it IS the body to emit (same packet-hash,
  // today's §5.1/§5.7/§5.8/§5.11/§9); otherwise the recorded body is kept with
  // today's §5.7, §5.8 and §5.11 put in. Under version 1 every byte is hashed,
  // so the recorded body is re-emitted exactly.
  const refreeze = (body: string, v: number | null): string => {
    if (!versioned || (v ?? 1) < 2) return body;
    if (componentPacketHash(body) === componentPacketHash(inp.freshBody)) return inp.freshBody;
    return withTodaysContext(body, inp.freshBody);
  };
  const none: LaneDecision = {
    lane: "coverage",
    coveredCurrent: false,
    priors: [],
    prior: null,
    frozenBody: null,
    baseline: null,
    diff: null,
    viaParent: null,
    pins: {},
  };

  // The revision a header hash cites: by its recorded hash, or — for a
  // component header — by recomputing each stored body under that header's
  // definition (a revision recorded before versioning has a v1 hash on file).
  const revOf = (store: SnapshotStore | null, h: string | null, v: number | null = null) =>
    h
      ? (store?.revisions.find((r) => r.packetHash === h) ??
        (versioned ? (store?.revisions.find((r) => hashFor(r.body, v) === h) ?? null) : null))
      : null;

  if (inp.priors.length) {
    // Current: some prior test was designed against this packet as it is now —
    // unless the ledger says the test itself is wrong.
    for (const p of inp.forceMaintenance ? [] : inp.priors) {
      if (!p.packetHash) continue;
      const v = p.packetHashVersion;
      if (hashFor(inp.freshBody, v) === p.packetHash)
        return { ...none, coveredCurrent: true, priors: inp.priors, prior: p, frozenBody: inp.freshBody };
      const rev = revOf(inp.store, p.packetHash, v);
      if (rev && sameCore(rev) && hashFor(rev.body, v) === p.packetHash)
        return { ...none, coveredCurrent: true, priors: inp.priors, prior: p, frozenBody: refreeze(rev.body, v) };
      if (hashFor(inp.coreBody, v) === p.packetHash)
        return { ...none, coveredCurrent: true, priors: inp.priors, prior: p, frozenBody: refreeze(inp.coreBody, v) };
    }
    // Stale: amend the promoted test when there is one (priors are sorted so).
    const prior = inp.priors[0];
    const pins: Record<string, string | null> = {};
    let baseline: LaneDecision["baseline"];
    let before: OracleFacts | null = null;
    const rev =
      revOf(inp.store, prior.packetHash, prior.packetHashVersion) ??
      inp.priors.map((p) => revOf(inp.store, p.packetHash, p.packetHashVersion)).find(Boolean) ??
      null;
    if (rev) {
      before = rev.facts;
      baseline = { kind: "revision", packetHash: rev.packetHash, graphHash: rev.graphHash };
    } else {
      const key = prior.packetHash ?? `file:${prior.file}`;
      const pinned = inp.store?.pins?.[key];
      const target =
        pinned !== undefined
          ? pinned
          : (inp.store?.revisions[inp.store.revisions.length - 1]?.packetHash ?? null);
      pins[key] = target;
      const pr = revOf(inp.store, target);
      if (pr) {
        before = pr.facts;
        baseline = { kind: "pinned", packetHash: pr.packetHash, graphHash: pr.graphHash };
      } else baseline = { kind: "none", packetHash: null, graphHash: null };
    }
    return {
      lane: "maintenance",
      coveredCurrent: false,
      priors: inp.priors,
      prior,
      frozenBody: null,
      baseline,
      diff: before ? diffFacts(before, inp.facts) : null,
      viaParent: null,
      pins,
    };
  }

  // §7: a split packet whose parent (unsplit) packet has a test. That test
  // covers this packet's rows among others — it is the thing to amend.
  if (inp.parent?.priors.length) {
    const prior = inp.parent.priors[0];
    const rev = revOf(inp.parent.store, prior.packetHash, prior.packetHashVersion);
    const last = inp.parent.store?.revisions[inp.parent.store.revisions.length - 1] ?? null;
    const base = rev ?? last;
    let diff: FactDiff | null = null;
    if (base) {
      // Only this split's rows, plus parent rows no split states any more.
      const mine = new Set(Object.keys(inp.facts));
      const before = Object.fromEntries(
        Object.entries(base.facts).filter(([k]) => mine.has(k) || !inp.parent!.siblingKeys.has(k)),
      );
      diff = diffFacts(before, inp.facts);
    }
    return {
      lane: "maintenance",
      coveredCurrent: false,
      priors: inp.parent.priors,
      prior,
      frozenBody: null,
      baseline: base
        ? { kind: rev ? "revision" : "pinned", packetHash: base.packetHash, graphHash: base.graphHash }
        : { kind: "none", packetHash: null, graphHash: null },
      diff,
      viaParent: inp.parent.id,
      pins: {},
    };
  }
  return none;
}

// ===========================================================================
// §5.8 rendering
// ===========================================================================

/** A value safe in one table cell, clipped. */
const cellOf = (s: string, n = 220): string => {
  const t = String(s).replace(/\s+/g, " ").trim();
  const c = t.length > n ? `${t.slice(0, n - 1)}…` : t;
  return c.replace(/\|/g, "\\|");
};

/** Rows printed per diff table before the rest are counted, not listed. */
export const MAX_DIFF_ROWS = 60;

/**
 * The §5.8 Maintenance context section, as lines. Deterministic: it depends
 * only on the decision (prior header values, baseline, diff) and the prior
 * spec's presence — never on the clock.
 */
export function renderMaintenanceSection(
  d: LaneDecision,
  opts: { suite: MaintSuite; id: string; qaOut: string; graphHash: string },
): string[] {
  if (d.lane !== "maintenance" || !d.prior) return [];
  const L: string[] = [];
  const specId = d.viaParent ?? opts.id;
  const spec = priorSpecDoc(opts.qaOut, opts.suite, specId);
  L.push(`## 5.8 Maintenance context`, ``);
  L.push(
    d.viaParent
      ? `This packet is a §7 split of \`${d.viaParent}\`, and a QALC test already exists for that ` +
          `unsplit packet. Amend it into this packet's own test file: keep every assertion that still ` +
          `cites a row in §5.4 below, and flag — never silently drop — any it must lose.`
      : `A QALC test already exists for this packet, and it was designed against a DIFFERENT packet ` +
          `revision. A passing test against a stale oracle is silent under-coverage, so this is a ` +
          `maintenance target even if it still passes. Amend it: keep every assertion that still cites ` +
          `a row in §5.4, and flag — never silently drop — any it must lose.`,
    ``,
  );
  L.push(`| prior | value |`, `|---|---|`);
  L.push(`| test file | \`${d.prior.file}\` (${d.prior.location}) |`);
  for (const p of d.priors.slice(1)) L.push(`| also names this packet | \`${p.file}\` (${p.location}) |`);
  L.push(`| packet-hash | ${d.prior.packetHash ? `\`${d.prior.packetHash}\`` : "*none in its header*"} |`);
  L.push(
    `| graph-hash | ${d.prior.graphHash ? `\`${d.prior.graphHash}\`` : "*none in its header*"}` +
      `${d.prior.graphHash && d.prior.graphHash !== opts.graphHash ? " — the graph has moved since" : d.prior.graphHash ? " — same graph" : ""} |`,
  );
  L.push(`| spec-version | ${d.prior.specVersion ?? "*not stated*"} |`);
  L.push(
    `| prior spec | ${spec ? `\`${spec}\` — read it; bump its \`spec-version\` when you amend` : `*none on disk at \`qa/${opts.suite === "component" ? "component-specs" : "test-specs"}/${specId}.md\`*`} |`,
  );
  L.push(``);

  L.push(`### What moved`, ``);
  if (!d.diff) {
    L.push(
      `**Not computable.** No oracle snapshot exists for the packet revision the prior test was ` +
        `designed against (it predates \`qa/oracle-snapshots/\`). Compare the prior spec's cited rows ` +
        `against §5.4 row by row; a row the spec cites that §5.4 no longer states is a dropped ` +
        `assertion to flag.`,
      ``,
    );
    return L;
  }
  const base = d.baseline;
  L.push(
    base?.kind === "revision"
      ? `Diffed against the oracle snapshot recorded when packet revision \`${(base.packetHash ?? "").slice(0, 12)}…\` — the one the prior test cites — was emitted.`
      : `Diffed against the newest oracle snapshot that was on file when the prior test was first seen (revision \`${(base?.packetHash ?? "").slice(0, 12)}…\`, pinned). ` +
          `The revision the prior test cites was never snapshotted, so a fact that moved BEFORE that snapshot is not shown here.`,
    ``,
  );
  if (!diffSize(d.diff)) {
    L.push(
      `**No oracle fact moved.** The packet body changed for another reason (emitter wording, the ` +
        `mock surface, hazards, the render snippet). Re-validate the prior spec against this packet; ` +
        `its assertions stand unless a section they rely on changed.`,
      ``,
    );
    return L;
  }
  const table = (title: string, head: string, rows: string[]) => {
    if (!rows.length) return;
    L.push(`**${title} (${rows.length})**`, ``, head, `|---|---|${head.split("|").length > 4 ? "---|" : ""}`);
    for (const r of rows.slice(0, MAX_DIFF_ROWS)) L.push(r);
    if (rows.length > MAX_DIFF_ROWS) L.push(``, `…and ${rows.length - MAX_DIFF_ROWS} more (see \`qa/oracle-snapshots/${opts.id}.json\`).`);
    L.push(``);
  };
  table("Added — stated now, not when the prior test was designed", `| fact | value |`, d.diff.added.map((a) => `| \`${cellOf(a.key, 160)}\` | ${cellOf(a.value)} |`));
  table("Removed — the prior test may assert these; flag each one it does", `| fact | value then |`, d.diff.removed.map((a) => `| \`${cellOf(a.key, 160)}\` | ${cellOf(a.value)} |`));
  table("Changed", `| fact | then | now |`, d.diff.changed.map((c) => `| \`${cellOf(c.key, 160)}\` | ${cellOf(c.from)} | ${cellOf(c.to)} |`));
  return L;
}

/** Frontmatter lines for the lane (frontmatter is outside the packet hash). */
export function laneFrontmatter(d: LaneDecision, frozen: boolean): string[] {
  return [
    `lane: ${d.lane}`,
    `covered-current: ${d.coveredCurrent}`,
    `prior-test: ${d.prior ? d.prior.file : "null"}`,
    ...(d.viaParent ? [`split-from-tested: ${d.viaParent}`] : []),
    ...(frozen
      ? [`body-frozen: true   # re-emitted verbatim — the prior test was designed against this exact body; fresh context is in qa/observed/ and the coverage JSONs`]
      : []),
  ];
}

/** `lane:maintenance` / `covered-current` rank reason, or null. */
export function laneReason(d: LaneDecision): string | null {
  if (d.lane === "maintenance") return d.viaParent ? `lane:maintenance(split-of-tested:${d.viaParent})` : "lane:maintenance";
  if (d.coveredCurrent) return "covered-current(ranked-last)";
  return null;
}

// ===========================================================================
// Held on bug (decision 66) — shared by all three backlog emitters
// ===========================================================================

/**
 * A held target as every backlog JSON lists it (top-level `held`), with the
 * staged test file its packet names — so the orchestrator re-executes those
 * files each run with no agents, and never has to ask a designer which file.
 */
export interface HeldListing {
  target: string;
  issue: string;
  since: string;
  /**
   * The packet's `test-file` (unit/component) or `spec-file` (automation) —
   * with no packet on disk, the test whose provenance names the target; null when unknown.
   */
  stagedFile: string | null;
  /**
   * AUTOMATION backlog only (decision 66 "Grant"): the held target's cluster
   * `componentIds` and `elementIds`, so `ui:confirm prep` can grant its files
   * though a held target is not re-emitted in `targets[]`. Empty when unknown.
   */
  componentIds?: string[];
  elementIds?: string[];
  /**
   * Decision 68: set when the packet this emission would write differs from the one the held
   * staged test was designed against. Absent when the packet is unchanged or nothing could be compared.
   */
  reevaluation?: HeldReevaluation;
}

/** The `blockedBy` entry of a held target — printed `[BLOCKED] held-on-bug: ISSUE-n` (gate-policy §4). */
export const heldBlockedBy = (issue: string): string => `held-on-bug: ${issue}`;

/**
 * Held targets an emitter of `suite` must block, keyed by target id. A
 * ledger target with no suite (a verdict recorded without a dispatch) counts
 * for every suite, exactly as `maintenanceRequests` counts it — an emitter
 * only ever acts on the ids it emits.
 */
export function heldForSuite(l: Ledger, suite: LedgerSuite): Map<string, HeldRecord> {
  const suiteOf = new Map(Object.values(l.targets).map((t) => [t.id, t.suite] as const));
  const out = new Map<string, HeldRecord>();
  for (const h of heldTargets(l)) {
    const s = suiteOf.get(h.target) ?? null;
    if (s === null || s === suite) out.set(h.target, { issue: h.issue, since: h.since });
  }
  return out;
}

/**
 * Held wins over maintenance (decision 66): a held target's staged test
 * caught a confirmed bug or an oracle defect, so a redesign would spend a
 * design attempt on a test that is right. The ledger can still hold a
 * `test-defect` from an earlier cycle (or a quarantine escalation) for the
 * same target — `maintenanceRequests` does not know about holds, and the
 * ledger is not this module's to change — so each emitter drops the request
 * here. File-keyed requests are left to the caller, which alone knows which
 * file belongs to which packet.
 */
export function withoutHeld<R extends { targets: Map<string, string> }>(requests: R, held: ReadonlyMap<string, unknown>): R {
  const targets = new Map([...requests.targets].filter(([id]) => !held.has(id)));
  return { ...requests, targets };
}

/**
 * The `held` listing for one backlog: every held target of the suite, sorted
 * by id, whether or not this emission re-emitted it — a held target that
 * drifted out of the graph still has a staged file to re-execute. The staged
 * file is read from the packet's own frontmatter (`field`), the single
 * source of truth for it; a null-suite ledger target is listed only when
 * this suite has a packet for it. With no packet on disk (a §7 split
 * superseded it, the target left the graph) `fallback` may name the file
 * from the tests' own provenance headers; otherwise the file is unknown (null).
 */
export function heldListing(
  l: Ledger,
  suite: LedgerSuite,
  packetFile: (id: string) => string,
  field: "test-file" | "spec-file",
  fallback: (id: string) => string | null = () => null,
  ids?: (id: string) => { componentIds: string[]; elementIds: string[] },
): HeldListing[] {
  const suiteOf = new Map(Object.values(l.targets).map((t) => [t.id, t.suite] as const));
  const out: HeldListing[] = [];
  for (const h of heldTargets(l)) {
    const s = suiteOf.get(h.target) ?? null;
    const f = packetFile(h.target);
    const text = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
    if (s !== suite && !(s === null && text !== null)) continue;
    const named = text === null ? fallback(h.target) : frontmatterField(text, field);
    out.push({
      ...h,
      stagedFile: named && named !== "null" ? named : null,
      ...(ids ? { componentIds: ids(h.target).componentIds, elementIds: ids(h.target).elementIds } : {}),
    });
  }
  return out;
}

// ===========================================================================
// Held test whose packet changed → re-evaluated against the bug index (decision 68)
// ===========================================================================

export interface HeldReevaluation {
  verdict: ReevalVerdict;
  rows: ReevalRow[];
}

/** A human's `held-reevaluate` answer for an issue, written whenever they choose (decision 68). */
export const heldReevaluateDecisionFile = (qaOut: string, issue: string): string =>
  path.join(qaOut, "qa", "held-reevaluate", `${issue}.decision.json`);

/**
 * Decision 68, trigger and comparison — shared by all three emitters. For one held target: when the
 * packet the emitter would write hashes differently from the held staged test's provenance
 * `packet-hash`, compare the issue's recorded `oracle_rows` with that packet. Null when there is
 * nothing to compare (no staged file, no provenance, the hash still matches).
 *
 * `newHashes(v)` returns the hashes the new packet has under `packet-hash-version` `v` (null when
 * the header states none), so a component test stamped under an older hash definition is not
 * mistaken for a changed product (`ui:rehash` owns that migration).
 *
 * A `keep` decision file for the issue (human, gate `held-reevaluate`, this target) overrides
 * whatever the script concluded. A `scrap` there is NOT acted on here: scrapping is
 * `ui:confirm scrap`, the one place that deletes a test. Reads only the staged test (its own
 * header), the packet text passed in, `known-issues.json` and the decision file.
 */
export function reevaluateHeld(o: {
  root: string;
  qaOut: string;
  target: string;
  issue: string;
  stagedFile: string | null;
  packetText: string;
  newHashes: (version: number | null) => string[];
}): HeldReevaluation | null {
  try {
    if (!o.stagedFile || !ISSUE_ID.test(o.issue)) return null;
    const abs = path.resolve(o.root, o.stagedFile);
    const rel = path.relative(o.root, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(abs)) return null;
    const prov = parseProvenance(fs.readFileSync(abs, "utf8"));
    if (!prov.hasProvenance || !prov.packetHash) return null;
    if (o.newHashes(prov.packetHashVersion).includes(prov.packetHash)) return null;

    const known = readJsonOrNull(path.join(o.qaOut, "qa", "known-issues.json")) as { issues?: { id?: unknown; oracle_rows?: unknown }[] } | null;
    const issue = (Array.isArray(known?.issues) ? known!.issues : []).find((i) => i?.id === o.issue);
    const recorded = Array.isArray(issue?.oracle_rows)
      ? (issue!.oracle_rows as OracleRow[]).filter((r) => r && typeof r.id === "string" && typeof r.text === "string")
      : null;
    const cmp = compareOracleRows(recorded, o.packetText);

    const d = readHumanDecision(heldReevaluateDecisionFile(o.qaOut, o.issue), "held-reevaluate", { target: o.target });
    if (d.ok && d.decision["decision"] === "keep") return { verdict: "keep", rows: cmp.rows };
    return cmp;
  } catch {
    return null;
  }
}

/** Put each re-evaluation on its target's `held[]` entry. */
export function attachReevaluations(listing: HeldListing[], byTarget: ReadonlyMap<string, HeldReevaluation>): HeldListing[] {
  return listing.map((h) => (byTarget.has(h.target) ? { ...h, reevaluation: byTarget.get(h.target)! } : h));
}

/** The CLI HELD section's extra lines for one held target (empty when it was not re-evaluated). */
export function heldReevalLines(h: HeldListing): string[] {
  const r = h.reevaluation;
  if (!r) return [];
  const same = r.rows.filter((x) => x.now !== null && x.now.trim() === x.was.trim()).length;
  const L = [`    packet changed — re-evaluation: ${r.verdict} (${same}/${r.rows.length} oracle row(s) of ${h.issue} unchanged)`];
  if (r.verdict !== "keep")
    for (const x of r.rows)
      L.push(`      ${x.id}: ${x.now === null ? "gone" : x.now.trim() === x.was.trim() ? "unchanged" : "changed"}`);
  return L;
}

/**
 * The §5.8 block for a `keep` verdict: the redesign goes through Gate B as usual, and these are the
 * assertions to keep. Delimited like the confirm feedback, so the packet hash strips it. Only row
 * ids appear — the §5.4 text is in the packet already.
 */
export function heldKeepFeedback(issue: string, ev: HeldReevaluation): string[] {
  const ids = ev.rows.map((r) => `\`${r.id}\``).join(", ");
  return [
    CONFIRM_FEEDBACK_OPEN,
    `**Held test kept (decision 68)** — the packet changed, but ${ev.rows.length ? "the §5.4 rows" : "the oracle"} ${issue} rests on still stand. ` +
      `Keep the assertions that cite ${ids || "them"} — they caught ${issue}; redesign the rest against this packet.`,
    CONFIRM_FEEDBACK_CLOSE,
    ``,
  ];
}

// ===========================================================================
// Confirmed test defect → §5.8 feedback (decision 66) — shared by all three emitters
// ===========================================================================

/** Longest finding quoted per failing test, after whitespace is collapsed. */
export const CONFIRM_SUMMARY_MAX = 300;
/** Longest test title quoted on the keep line. */
const KEEP_TITLE_MAX = 200;

/**
 * A run id or case key used as ONE path segment. Both come from files a
 * script wrote, but a key that could climb (`../code/<key>`) would let this
 * helper read a sealed file — so anything with a separator is refused.
 */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const readJsonOrNull = (f: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

const oneLine = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * The §5.8 block that tells a designer WHY the confirm stage sent `target`
 * back as a confirmed `test-defect` (decision 66 "Next actions"), as lines
 * ending in one blank line — or null, when there is nothing to say or any
 * source is missing. Never throws: a backlog is never failed by feedback.
 *
 * FIREWALL (gate-policy §5 invariant 10). Nothing derived from application
 * source may reach a designer, so the sources are exactly these, and no other:
 *
 *  - `<qaOut>/qa/run-ledger.json` — the target's latest `test-defect` verdict
 *    names the run; the target's last verdict must still be `test-defect`, or
 *    the feedback is about a test that has since moved on;
 *  - `<root>/runs/<run>/confirm/tally.json` — verdict LABELS only by contract:
 *    the target's roll-up (`next: test-defect`, `keep[]`) and its rows;
 *  - `<root>/runs/<run>/confirm/judgements/<key>-oracle.json` — the
 *    source-blind oracle judge's `plain_summary`, for each of the target's own
 *    (not inherited) TEST_DEFECT rows, and nothing else from that file;
 *  - `<root>/runs/<run>/confirm/index.json` — the kept tests' titles;
 *  - `<qaOut>/qa/known-issues.json` — issue ids only (never its titles).
 *
 * It never opens `confirm/code/` (the code judge reads source), `confirm/grants/`,
 * `issues/`, `jira-drafts/` or `triage/`.
 *
 * The block is delimited so `modulePacketHash` / `automationPacketHash` strip
 * it (component packets exclude §5.8 wholesale): it is feedback about the
 * prior test, exactly as §5.11 is context, and a spec designed against the
 * packet must not go stale because feedback was added.
 */
export function confirmFeedback(root: string, qaOut: string, target: string): string[] | null {
  try {
    const t = loadLedger(qaOut).targets[target];
    if (!t || t.lastVerdict !== "test-defect") return null;
    const run = [...(t.verdicts ?? [])].reverse().find((v) => v.verdict === "test-defect")?.run;
    if (!run || !SEGMENT.test(run)) return null;
    const confirm = path.join(root, "runs", run, "confirm");

    const tally = readJsonOrNull(path.join(confirm, "tally.json")) as { rows?: unknown; targets?: unknown } | null;
    if (!tally || !Array.isArray(tally.rows) || !Array.isArray(tally.targets)) return null;
    const roll = (tally.targets as TargetRollUp[]).find((x) => x?.target === target);
    if (!roll || roll.next !== "test-defect") return null;

    // The oracle judge's finding, one per failing test the judges confirmed as
    // a test defect. Inherited members share their representative's case and
    // have no vote of their own. A void vote (uncited) did not count in the
    // tally, so it is not quoted either.
    const findings: string[] = [];
    const own = (tally.rows as TallyRow[])
      .filter((r) => r?.target === target && r.outcome === "TEST_DEFECT" && r.status !== "inherited" && !r.inherited_from)
      .filter((r) => typeof r.key === "string" && SEGMENT.test(r.key))
      .sort((a, b) => a.key.localeCompare(b.key));
    for (const r of own) {
      const v = validateVote(readJsonOrNull(path.join(confirm, "judgements", `${r.key}-oracle.json`)) ?? undefined, r.key, "oracle");
      if ("error" in v || !v.vote.plain_summary?.trim()) continue;
      // The oracle judge may have been outvoted; a label says so (labels are not source-derived).
      const label = v.vote.verdict === "TEST_DEFECT" ? "" : `(oracle judge voted ${v.vote.verdict}) `;
      findings.push(oneLine(`${label}${v.vote.plain_summary}`, CONFIRM_SUMMARY_MAX));
    }

    // Sibling tests that caught a confirmed bug: their assertions are right and must survive the redesign.
    const keep = Array.isArray(roll.keep) ? roll.keep.filter((k): k is string => typeof k === "string") : [];
    let titles: string[] = [];
    if (keep.length) {
      const index = readJsonOrNull(path.join(confirm, "index.json")) as { failures?: { key?: unknown; title?: unknown }[] } | null;
      const failures = Array.isArray(index?.failures) ? index!.failures : [];
      titles = keep
        .map((k) => failures.find((f) => f?.key === k)?.title)
        .filter((x): x is string => typeof x === "string" && !!x.trim())
        .map((x) => JSON.stringify(oneLine(x, KEEP_TITLE_MAX)));
    }
    if (!findings.length && !titles.length) return null;

    const L: string[] = [CONFIRM_FEEDBACK_OPEN];
    const head = `**Confirmed test defect (decision 66, run ${run})**`;
    if (findings.length === 1) L.push(`${head} — ${findings[0]}`);
    else if (findings.length) L.push(`${head} — the source-blind oracle judge's finding, one line per failing test:`, ...findings.map((f) => `- ${f}`));
    else L.push(`${head} — the judges found the prior test, not the app, at fault.`);
    if (titles.length) {
      const known = readJsonOrNull(path.join(qaOut, "qa", "known-issues.json")) as { issues?: { id?: unknown; target?: unknown; runs?: unknown }[] } | null;
      const ids = (Array.isArray(known?.issues) ? known!.issues : [])
        .filter((i) => i?.target === target && Array.isArray(i.runs) && i.runs.includes(run))
        .map((i) => i.id)
        .filter((id): id is string => typeof id === "string" && ISSUE_ID.test(id));
      const caught = ids.length ? [...new Set(ids)].join(", ") : "a confirmed bug";
      L.push(``, `Keep these assertions — they caught ${caught}: ${titles.join(", ")}`);
    }
    L.push(CONFIRM_FEEDBACK_CLOSE, ``);
    return L;
  } catch {
    return null;
  }
}
