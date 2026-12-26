/**
 * `ui:ledger` — the persistent run ledger (S8, TASKS T3.4).
 *
 * WHY THIS EXISTS
 * ---------------
 * Orchestration is a chat session (qa-run-state, SCOPE note), and a chat
 * session forgets. Three rules in the contracts only mean something if they
 * are remembered ACROSS sessions:
 *
 *  - `design-attempts` caps at 2 (run-state §3, gate-policy §4). "No
 *    fix-until-green spirals" is unenforceable if every new session starts the
 *    count at zero.
 *  - A spec quarantined `quarantine-max-age-runs` (3) runs escalates to a
 *    maintenance target (gate-policy §4). Age is a count of runs — it needs
 *    memory of the previous runs.
 *  - The `packet-hash` / `contract-hash` values a target was designed against
 *    (debt ledger :123) — what S2's drift detection keys its oracle snapshots on.
 *
 * So this file is the memory: `<qaOut>/qa/run-ledger.json`, written atomically
 * (temp file + rename, like the run state), deterministic in ordering (targets
 * and quarantine entries sorted by key; histories in the order they happened).
 *
 * THE DESIGN-ATTEMPT CAP
 * ----------------------
 * Every `record-dispatch` is one design attempt. The count is per CYCLE: a
 * green verdict (`executed-green`, `executed-green-live`, `runtime-proven`)
 * closes the cycle, so a later maintenance re-design starts again at 1. Within
 * a cycle the third dispatch is REFUSED (exit 2) and the target is marked
 * `parked` with its evidence — the dispatch history and every verdict it
 * earned — for humans. A parked target refuses every later dispatch until a
 * human clears it (`record-verdict … --verdict` cannot unpark; editing the
 * ledger is a human act, on purpose).
 *
 * EVIDENCE VOCABULARY
 * -------------------
 * Verdicts are recorded as given, but the vocabularies never mix (gate-policy
 * invariant §8): `runtime-proven` is accepted only for an `automation` target,
 * `executed-green` only for `unit` / `component`, `executed-green-live` only
 * for `component`. A mismatch is refused, not coerced.
 *
 * CONFIRMED VERDICTS AND HELD TARGETS (decision 66)
 * -------------------------------------------------
 * `oracle-defect` is the confirm stage's fourth outcome: the packet's oracle is
 * itself wrong, so a redesign against the same packet would only spend the
 * second design attempt. It is not green and it never requests maintenance —
 * the target HOLDS instead. A target that caught a confirmed bug (product-bug)
 * or an oracle defect is marked `held` with its issue id (`--held ISSUE-n`);
 * held staged files are re-executed every run with no agents, and the first
 * green verdict clears the hold (all-green → promoted, issue fixed-verified).
 * When a human settled a disputed case at the `confirm-dispute` gate, the
 * decision file is the verdict's evidence (`--gate`), checked like an override's.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { loadLedger, recordDispatch, saveLedger } from "./ledger.js";
 *
 * CLI use (`--out` defaults to `ui-graph-out`, relative to `--root`):
 *
 *   npx tsx ledger.ts --root <app> record-dispatch --target <id> --suite <s> --run <runId>
 *   npx tsx ledger.ts --root <app> record-verdict  --target <id> --run <runId> --verdict <v> [--held ISSUE-n] [--gate <decision.json>]
 *   npx tsx ledger.ts --root <app> record-run      --results <run-dir>/results.json --run <runId> --suite <s>
 *   npx tsx ledger.ts --root <app> release-hold    --target <id> --run <runId> --gate <held-reevaluate decision.json>
 *   npx tsx ledger.ts --root <app> status [--json]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  COMPONENT_PACKET_HASH_VERSION,
  frontmatterField,
  packetBodyHashes,
  parseProvenance,
  PACKET_DIR,
} from "./spec-guard.js";
import { CONFIRM_DISPUTE_OPTIONS, readHumanDecision } from "./gate.js";

const VERSION = "0.1";

/** run-state §3 / gate-policy §4: initial design + one triage loop. */
export const DESIGN_ATTEMPT_CAP = 2;

/** The most extra design attempts one human override may grant (`record-override --extra`). */
export const MAX_OVERRIDE_EXTRA = 2;
/** gate-policy `maintenance.quarantine-max-age-runs`. */
export const QUARANTINE_MAX_AGE_RUNS = 3;
/** gate-policy `runner.quarantine-tag`. */
export const QUARANTINE_TAG = "@qalc-quarantine";

export const LEDGER_FILE = "qa/run-ledger.json";

// ===========================================================================
// Shapes
// ===========================================================================

export type LedgerSuite = "unit" | "component" | "automation";

export const VERDICTS = [
  "executed-green",
  "executed-green-live",
  "runtime-proven",
  "test-defect",
  "product-bug",
  /** decision 66: the packet's oracle is wrong — the target holds; no redesign, no maintenance request. */
  "oracle-defect",
  "env-flake",
  "parked",
  "not-proven",
] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Verdicts that close a design cycle — the next dispatch starts at attempt 1. */
const GREEN: ReadonlySet<Verdict> = new Set<Verdict>(["executed-green", "executed-green-live", "runtime-proven"]);

/**
 * Verdicts that may put a target on hold (decision 66 "Held on bug"): the
 * staged test caught a confirmed product bug, or exposed a wrong oracle. A
 * test-defect or env-flake is the test's or the environment's fault — holding
 * on it would hide a redesign or a quarantine.
 */
const HOLDS: ReadonlySet<Verdict> = new Set<Verdict>(["product-bug", "oracle-defect"]);

/** The app-wide issue id `ui:confirm issues` assigns (`known-issues.json` `issues[].id`). */
export const ISSUE_ID = /^ISSUE-\d+$/;

export interface ContractHashAtDispatch {
  id: string;
  file: string | null;
  hash: string;
}

export interface DispatchRecord {
  run: string;
  at: string;
  /** Attempt number within the current design cycle (1-based). */
  attempt: number;
  /** Recomputed from the packet body on disk — never trusted from its own frontmatter. Null when the packet is missing. */
  packetHash: string | null;
  /** The packet frontmatter `packet-hash`, when it has one (lets a reader see a stale stamp). */
  packetHashStamped: string | null;
  /** The packet's frontmatter `graph-hash`, when present. */
  graphHash: string | null;
  contractHashes: ContractHashAtDispatch[];
  /** Set when the packet file was not on disk at dispatch. */
  packetMissing?: true;
}

export interface VerdictRecord {
  run: string;
  at: string;
  verdict: Verdict;
  /** The human's `confirm-dispute` decision file that settled this verdict (decision 66), when one did. */
  gate?: string;
}

/** run-state §2 `held`: the issue a target is held on, and the run that first held it. */
export interface HeldRecord {
  issue: string;
  since: string;
}

export interface RunResultRecord {
  run: string;
  at: string;
  passed: number;
  failed: number;
  skipped: number;
  files: string[];
}

export interface ParkedRecord {
  at: string;
  run: string;
  reason: string;
  /** Human-readable evidence lines: every dispatch and verdict of the cycle that parked. */
  evidence: string[];
}

/** A human's recorded grant of extra design attempts for one cycle. */
export interface OverrideRecord {
  run: string;
  at: string;
  /** How many attempts this grant adds to the cap for the current cycle. */
  extra: number;
  /** The gate decision file that carries the human's answer — the grant's evidence. */
  gate: string;
}

export interface LedgerTarget {
  id: string;
  suite: LedgerSuite | null;
  status: "active" | "parked";
  /** Attempts in the current design cycle — what the cap is checked against. */
  designAttempts: number;
  /** Extra attempts a human granted for the CURRENT cycle (`record-override`); reset when the cycle closes. */
  extraAttempts?: number;
  /** Every override ever granted, across cycles. */
  overrides?: OverrideRecord[];
  /** Every dispatch ever recorded, across cycles. */
  totalDispatches: number;
  lastVerdict: Verdict | null;
  dispatches: DispatchRecord[];
  verdicts: VerdictRecord[];
  results: RunResultRecord[];
  parked: ParkedRecord | null;
  /**
   * Set while the target is held on a confirmed bug or oracle defect (decision
   * 66). Absent, not null, on a target never held — older ledgers lack the key.
   */
  held?: HeldRecord;
}

export interface QuarantineEntry {
  /** `<file>::<title>` — the key the map is sorted by. */
  key: string;
  file: string;
  title: string;
  suite: LedgerSuite | null;
  /** Packet id from the file's provenance header, when it has one. */
  target: string | null;
  status: "quarantined" | "released";
  /** Runs in which the test was seen still quarantined. */
  age: number;
  firstRun: string;
  lastRun: string;
  runs: string[];
  escalate: "escalate-to-maintenance" | null;
}

export interface Ledger {
  tool: "ui:ledger";
  version: string;
  updated: string | null;
  /** Run ids `record-run` has consumed — makes it idempotent per run. */
  runsRecorded: string[];
  targets: Record<string, LedgerTarget>;
  quarantine: Record<string, QuarantineEntry>;
}

export function emptyLedger(): Ledger {
  return { tool: "ui:ledger", version: VERSION, updated: null, runsRecorded: [], targets: {}, quarantine: {} };
}

// ===========================================================================
// Persistence
// ===========================================================================

export function ledgerPath(qaOut: string): string {
  return path.join(qaOut, LEDGER_FILE);
}

export function loadLedger(qaOut: string): Ledger {
  const f = ledgerPath(qaOut);
  if (!fs.existsSync(f)) return emptyLedger();
  const raw = JSON.parse(fs.readFileSync(f, "utf8")) as Partial<Ledger>;
  if (raw.tool !== "ui:ledger") throw new Error(`${f} is not a ui:ledger file (tool: ${String(raw.tool)})`);
  return {
    ...emptyLedger(),
    ...raw,
    runsRecorded: raw.runsRecorded ?? [],
    targets: raw.targets ?? {},
    quarantine: raw.quarantine ?? {},
  };
}

const sortRecord = <T>(r: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.keys(r).sort().map((k) => [k, r[k]]));

/** Canonical ordering: sorted maps, histories in recorded order. */
export function normalizeLedger(l: Ledger): Ledger {
  return {
    tool: "ui:ledger",
    version: VERSION,
    updated: l.updated,
    runsRecorded: [...l.runsRecorded],
    targets: sortRecord(l.targets),
    quarantine: sortRecord(l.quarantine),
  };
}

/** Atomic: write a sibling temp file, then rename over the ledger. */
export function saveLedger(qaOut: string, l: Ledger, now: string = new Date().toISOString()): string {
  const f = ledgerPath(qaOut);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const out = normalizeLedger({ ...l, updated: now });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, f);
  return f;
}

// ===========================================================================
// Packet reading — hashes at dispatch
// ===========================================================================

/**
 * The `api-contracts` frontmatter entries a packet cites:
 * `api-contracts: [{id: "…", file: "…", contract-hash: "…"}, …]`.
 */
export function parsePacketContracts(packetText: string): ContractHashAtDispatch[] {
  const line = frontmatterField(packetText, "api-contracts");
  if (!line) return [];
  const out: ContractHashAtDispatch[] = [];
  for (const m of line.matchAll(/\{([^}]*)\}/g)) {
    const get = (k: string): string | null => {
      const f = new RegExp(`(?:^|[\\s,])${k}\\s*:\\s*"?([^",}]+)"?`).exec(m[1]);
      return f ? f[1].trim() : null;
    };
    const hash = get("contract-hash");
    const id = get("id");
    if (id && hash) out.push({ id, file: get("file"), hash });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function packetFileFor(qaOut: string, suite: LedgerSuite, target: string): string {
  return path.join(qaOut, PACKET_DIR[suite], `${target}.md`);
}

/** Hashes the dispatch was made against, read from the packet on disk. */
export function hashesAtDispatch(
  qaOut: string,
  suite: LedgerSuite,
  target: string,
): Pick<DispatchRecord, "packetHash" | "packetHashStamped" | "graphHash" | "contractHashes" | "packetMissing"> {
  const f = packetFileFor(qaOut, suite, target);
  if (!fs.existsSync(f))
    return { packetHash: null, packetHashStamped: null, graphHash: null, contractHashes: [], packetMissing: true };
  const text = fs.readFileSync(f, "utf8");
  // Component packets: the definition the frontmatter names. A packet written
  // before `packet-hash-version` existed may carry either, so both are tried
  // and the stamp picks; the current definition comes last.
  const statedVersion = frontmatterField(text, "packet-hash-version");
  const computed = statedVersion
    ? packetBodyHashes(text, suite, Number(statedVersion))
    : [...packetBodyHashes(text, suite, 1), ...packetBodyHashes(text, suite, COMPONENT_PACKET_HASH_VERSION)];
  const stamped = frontmatterField(text, "packet-hash");
  return {
    // The reading that matches the stamp when there is one; otherwise the
    // heading-stripped reading the unit/component emitters use.
    packetHash: stamped && computed.includes(stamped) ? stamped : computed[computed.length - 1],
    packetHashStamped: stamped,
    graphHash: frontmatterField(text, "graph-hash"),
    contractHashes: parsePacketContracts(text),
  };
}

// ===========================================================================
// Operations
// ===========================================================================

function newTarget(id: string, suite: LedgerSuite | null): LedgerTarget {
  return {
    id,
    suite,
    status: "active",
    designAttempts: 0,
    totalDispatches: 0,
    lastVerdict: null,
    dispatches: [],
    verdicts: [],
    results: [],
    parked: null,
  };
}

/** Evidence lines for a parked record: what was tried and what came back. */
function cycleEvidence(t: LedgerTarget): string[] {
  const cycleStart = t.dispatches.length - t.designAttempts;
  const out: string[] = [];
  for (const d of t.dispatches.slice(cycleStart))
    out.push(
      `dispatch attempt ${d.attempt} in run ${d.run} at ${d.at}; packet-hash ${d.packetHash ? d.packetHash.slice(0, 12) + "…" : "<packet missing>"}`,
    );
  const firstAt = t.dispatches[cycleStart]?.at ?? "";
  for (const v of t.verdicts.filter((x) => x.at >= firstAt)) out.push(`verdict ${v.verdict} in run ${v.run} at ${v.at}`);
  for (const r of t.results.filter((x) => x.at >= firstAt))
    out.push(`results in run ${r.run}: ${r.passed} passed, ${r.failed} failed, ${r.skipped} skipped (${r.files.join(", ")})`);
  return out;
}

export interface DispatchOutcome {
  ok: boolean;
  /** Attempt number this dispatch was recorded as, when accepted. */
  attempt: number | null;
  message: string;
  target: LedgerTarget;
}

export function recordDispatch(
  l: Ledger,
  opts: { qaOut: string; target: string; suite: LedgerSuite; run: string; now?: string; cap?: number },
): DispatchOutcome {
  const now = opts.now ?? new Date().toISOString();
  const cap = opts.cap ?? DESIGN_ATTEMPT_CAP;
  const t = (l.targets[opts.target] ??= newTarget(opts.target, opts.suite));
  if (t.suite && t.suite !== opts.suite)
    return {
      ok: false,
      attempt: null,
      target: t,
      message: `target ${t.id} is recorded as suite ${t.suite}; refusing a ${opts.suite} dispatch — evidence is filed per suite.`,
    };
  t.suite = opts.suite;

  if (t.status === "parked")
    return {
      ok: false,
      attempt: null,
      target: t,
      message: `target ${t.id} is PARKED (${t.parked?.reason ?? "cap reached"}) — it needs a human, not a third design.`,
    };

  const effectiveCap = cap + (t.extraAttempts ?? 0);
  if (t.designAttempts >= effectiveCap) {
    t.status = "parked";
    t.lastVerdict = "parked";
    t.verdicts.push({ run: opts.run, at: now, verdict: "parked" });
    t.parked = {
      at: now,
      run: opts.run,
      reason: `design-attempts cap ${effectiveCap} reached — dispatch ${t.designAttempts + 1} refused (run-state §3)`,
      evidence: cycleEvidence(t),
    };
    return {
      ok: false,
      attempt: null,
      target: t,
      message: `REFUSED: ${t.id} already had ${t.designAttempts} design attempt(s) this cycle (cap ${effectiveCap}). Parked with its evidence for humans.`,
    };
  }

  t.designAttempts++;
  t.totalDispatches++;
  t.dispatches.push({ run: opts.run, at: now, attempt: t.designAttempts, ...hashesAtDispatch(opts.qaOut, opts.suite, opts.target) });
  const d = t.dispatches[t.dispatches.length - 1];
  return {
    ok: true,
    attempt: t.designAttempts,
    target: t,
    message:
      `dispatch recorded: ${t.id} attempt ${t.designAttempts}/${effectiveCap}` +
      (t.extraAttempts ? ` (cap ${cap} + ${t.extraAttempts} by human override)` : "") +
      (d.packetMissing ? " — WARNING: packet not on disk, no hashes recorded" : ` · packet-hash ${d.packetHash!.slice(0, 12)}…`) +
      (d.contractHashes.length ? ` · ${d.contractHashes.length} contract hash(es)` : ""),
  };
}

/**
 * Invariant §8: a verdict from one evidence vocabulary is never filed under another suite.
 * Only the green verdicts are suite-specific; the failure verdicts — `oracle-defect`
 * included (decision 66) — are the confirm stage's, and every suite has one.
 */
export function verdictAllowed(verdict: Verdict, suite: LedgerSuite | null): string | null {
  if (!suite) return null;
  if (verdict === "runtime-proven" && suite !== "automation")
    return `runtime-proven is producible only by suite automation, not ${suite} (gate-policy invariant §8)`;
  if (verdict === "executed-green" && suite === "automation")
    return `executed-green is jsdom-suite evidence; an automation target earns runtime-proven or not-proven`;
  if (verdict === "executed-green-live" && suite !== "component")
    return `executed-green-live is producible only by suite component run --live`;
  return null;
}

/**
 * Record one verdict for a target.
 *
 * `held` (decision 66 "Held on bug") marks the target held on that issue; it is
 * accepted only with a verdict that may hold (`product-bug`, `oracle-defect`).
 * A green verdict clears the hold — the held file went all-green, so it
 * promotes and its issue is fixed-verified. `parked` does not: parking is a
 * human matter about the design budget, and the bug is still unfixed.
 *
 * `gate` is the human's `confirm-dispute` decision that settled a disputed case.
 * Its answer must BE the verdict recorded — a decision for product-bug cannot
 * evidence a test-defect — and `unresolved` settles nothing, so it is refused.
 *
 * Every refusal happens before the ledger is touched.
 */
export function recordVerdict(
  l: Ledger,
  opts: {
    target: string;
    run: string;
    verdict: Verdict;
    suite?: LedgerSuite;
    now?: string;
    /** `ISSUE-n` — hold the target on this issue. */
    held?: string;
    /** The `confirm-dispute` decision file that settled this verdict. */
    gate?: string;
    gateExists?: (f: string) => boolean;
    gateRead?: (f: string) => string;
  },
): { ok: boolean; message: string } {
  const now = opts.now ?? new Date().toISOString();
  if (!(VERDICTS as readonly string[]).includes(opts.verdict))
    return { ok: false, message: `unknown verdict ${opts.verdict} — one of ${VERDICTS.join(" | ")}` };
  if (opts.held !== undefined) {
    if (!HOLDS.has(opts.verdict))
      return {
        ok: false,
        message: `REFUSED: --held is accepted only with verdict ${[...HOLDS].join(" or ")}, not ${opts.verdict} — only a confirmed bug or oracle defect holds a target (decision 66)`,
      };
    if (!ISSUE_ID.test(opts.held))
      return { ok: false, message: `REFUSED: --held ${opts.held} is not an issue id (expected ISSUE-<n>)` };
  }
  if (opts.gate !== undefined) {
    // The human's answer must be THIS gate, for THIS target, by a human.
    const decision = readHumanDecision(opts.gate, "confirm-dispute", {
      target: opts.target,
      exists: opts.gateExists,
      read: opts.gateRead,
    });
    if (!decision.ok) return { ok: false, message: `REFUSED: ${decision.reason}` };
    const answer = String(decision.decision["decision"]);
    if (answer === "unresolved")
      return {
        ok: false,
        message: `REFUSED: ${path.basename(opts.gate)} records "unresolved" — the case stays disputed and its target triaged; there is no verdict to record`,
      };
    if (!(CONFIRM_DISPUTE_OPTIONS as readonly string[]).includes(answer))
      return { ok: false, message: `REFUSED: ${path.basename(opts.gate)} records "${answer}", not a confirm-dispute option (${CONFIRM_DISPUTE_OPTIONS.join(" | ")})` };
    if (answer !== opts.verdict)
      return { ok: false, message: `REFUSED: ${path.basename(opts.gate)} settled the case as ${answer}, not ${opts.verdict}` };
  }
  const t = (l.targets[opts.target] ??= newTarget(opts.target, opts.suite ?? null));
  if (!t.suite && opts.suite) t.suite = opts.suite;
  const bad = verdictAllowed(opts.verdict, t.suite);
  if (bad) return { ok: false, message: `REFUSED: ${bad}` };

  t.verdicts.push({ run: opts.run, at: now, verdict: opts.verdict, ...(opts.gate !== undefined ? { gate: opts.gate } : {}) });
  t.lastVerdict = opts.verdict;
  if (opts.verdict === "parked" && t.status !== "parked") {
    t.status = "parked";
    t.parked = { at: now, run: opts.run, reason: "parked by recorded verdict", evidence: cycleEvidence(t) };
  }
  // A green verdict closes the design cycle; a maintenance re-design starts over.
  if (GREEN.has(opts.verdict) && t.status === "active") {
    t.designAttempts = 0;
    t.extraAttempts = 0; // an override is granted for one cycle, never carried into the next
  }
  let holdNote = "";
  if (opts.held !== undefined) {
    // Re-holding on the same issue (the same failure, linked to its known issue)
    // keeps the run that first held it; a different issue starts a new hold.
    if (t.held?.issue !== opts.held) t.held = { issue: opts.held, since: opts.run };
    holdNote = ` · held on ${t.held.issue} since ${t.held.since}`;
  } else if (GREEN.has(opts.verdict) && t.held) {
    holdNote = ` · hold on ${t.held.issue} cleared (all-green → promote; issue fixed-verified)`;
    delete t.held;
  }
  return {
    ok: true,
    message:
      `verdict recorded: ${t.id} ${opts.verdict} (run ${opts.run})` +
      holdNote +
      (opts.gate !== undefined ? ` · settled at gate ${opts.gate}` : ""),
  };
}

/**
 * Release a target's hold (decision 68). A held test whose packet changed was judged redundant,
 * and a human said `scrap` at the `held-reevaluate` gate: the decision file must exist, be for
 * THAT gate, by a human, for THIS target, and answer `scrap` — a `keep` is handled by the
 * backlog, not here. Only `held` is deleted: verdicts, design attempts and the status are the
 * ledger's history, and the next backlog offers the target as ordinary work. Every refusal
 * happens before the ledger is touched.
 */
export function releaseHold(
  l: Ledger,
  opts: {
    target: string;
    run: string;
    gate: string;
    gateExists?: (f: string) => boolean;
    gateRead?: (f: string) => string;
  },
): { ok: boolean; message: string } {
  const decision = readHumanDecision(opts.gate, "held-reevaluate", { target: opts.target, exists: opts.gateExists, read: opts.gateRead });
  if (!decision.ok) return { ok: false, message: `REFUSED: ${decision.reason}` };
  const answer = String(decision.decision["decision"]);
  if (answer !== "scrap")
    return { ok: false, message: `REFUSED: ${path.basename(opts.gate)} records "${answer}", not scrap — only a scrap releases a hold (a keep is handled by the backlog)` };
  const t = l.targets[opts.target];
  if (!t?.held) return { ok: false, message: `REFUSED: ${opts.target} is not held — nothing to release` };
  const issue = t.held.issue;
  delete t.held;
  return { ok: true, message: `hold released: ${opts.target} (was held on ${issue}; run ${opts.run}, scrapped at gate ${opts.gate})` };
}

/**
 * A human grants a target extra design attempts for its CURRENT cycle.
 *
 * The cap is a rule, so raising it for one target is a gate decision, and it
 * needs that gate's evidence: the decision file must exist on disk, written
 * before this call (skill: "every answer is written to disk before you act on
 * it"). It never unparks — a parked target stays a human's ledger edit — and
 * the grant expires when the cycle closes on a green verdict.
 */
export function recordOverride(
  l: Ledger,
  opts: {
    target: string;
    run: string;
    gate: string;
    extra?: number;
    suite?: LedgerSuite;
    now?: string;
    gateExists?: (f: string) => boolean;
    gateRead?: (f: string) => string;
  },
): { ok: boolean; message: string } {
  const now = opts.now ?? new Date().toISOString();
  const extra = opts.extra ?? 1;
  if (!Number.isInteger(extra) || extra < 1 || extra > MAX_OVERRIDE_EXTRA)
    return { ok: false, message: `REFUSED: --extra must be an integer from 1 to ${MAX_OVERRIDE_EXTRA}, got ${opts.extra}` };
  // The human's answer must be THIS gate, for THIS target, and an approval.
  const decision = readHumanDecision(opts.gate, "design-attempts-override", {
    target: opts.target,
    exists: opts.gateExists,
    read: opts.gateRead,
  });
  if (!decision.ok) return { ok: false, message: `REFUSED: ${decision.reason}` };
  const t = (l.targets[opts.target] ??= newTarget(opts.target, opts.suite ?? null));
  if (t.status === "parked")
    return { ok: false, message: `REFUSED: ${t.id} is PARKED — an override grants attempts to an active target; unparking is a human ledger edit` };
  t.extraAttempts = (t.extraAttempts ?? 0) + extra;
  (t.overrides ??= []).push({ run: opts.run, at: now, extra, gate: opts.gate });
  return { ok: true, message: `override recorded: ${t.id} +${extra} design attempt(s) this cycle (gate ${opts.gate})` };
}

interface ResultsTest {
  file?: string;
  title?: string;
  status?: string;
  tags?: string[];
  quarantined?: boolean;
}

const isQuarantined = (t: ResultsTest): boolean =>
  t.quarantined === true ||
  (Array.isArray(t.tags) && t.tags.includes(QUARANTINE_TAG)) ||
  (typeof t.title === "string" && t.title.includes(QUARANTINE_TAG));

export interface RunOutcome {
  ok: boolean;
  message: string;
  skipped: boolean;
  escalated: string[];
}

/**
 * Consume one run's `results.json`. Idempotent per run id: recording the same
 * run twice changes nothing, so a resumed session cannot age a quarantine twice.
 */
export function recordRun(
  l: Ledger,
  opts: {
    results: { tests?: ResultsTest[] };
    run: string;
    suite: LedgerSuite;
    /** App root — test files are read (provenance header only) to attribute them to a packet. */
    root?: string;
    now?: string;
    maxAge?: number;
  },
): RunOutcome {
  const now = opts.now ?? new Date().toISOString();
  const maxAge = opts.maxAge ?? QUARANTINE_MAX_AGE_RUNS;
  if (l.runsRecorded.includes(opts.run))
    return { ok: true, skipped: true, escalated: [], message: `run ${opts.run} already recorded — nothing changed` };

  const tests = (opts.results.tests ?? []).filter((t): t is ResultsTest & { file: string; title: string } =>
    typeof t.file === "string" && typeof t.title === "string",
  );

  // file → packet id, from the provenance header.
  const packetOf = new Map<string, string | null>();
  const targetFor = (file: string): string | null => {
    if (packetOf.has(file)) return packetOf.get(file)!;
    let id: string | null = null;
    if (opts.root) {
      const abs = path.resolve(opts.root, file);
      try {
        if (fs.existsSync(abs)) id = parseProvenance(fs.readFileSync(abs, "utf8")).packet;
      } catch {
        id = null;
      }
    }
    packetOf.set(file, id);
    return id;
  };

  // Per-target results.
  const perTarget = new Map<string, RunResultRecord>();
  for (const t of tests) {
    const id = targetFor(t.file);
    if (!id) continue;
    const r = perTarget.get(id) ?? { run: opts.run, at: now, passed: 0, failed: 0, skipped: 0, files: [] };
    if (t.status === "passed") r.passed++;
    else if (t.status === "failed") r.failed++;
    else r.skipped++;
    if (!r.files.includes(t.file)) r.files.push(t.file);
    perTarget.set(id, r);
  }
  for (const [id, r] of [...perTarget].sort((a, b) => a[0].localeCompare(b[0]))) {
    const t = (l.targets[id] ??= newTarget(id, opts.suite));
    r.files.sort();
    t.results.push(r);
  }

  // Quarantine ageing.
  const escalated: string[] = [];
  const seen = new Set<string>();
  for (const t of tests) {
    const key = `${t.file}::${t.title}`;
    seen.add(key);
    const prev = l.quarantine[key];
    if (!isQuarantined(t)) {
      if (prev && prev.status === "quarantined") {
        prev.status = "released";
        prev.lastRun = opts.run;
        prev.escalate = null;
      }
      continue;
    }
    const e: QuarantineEntry =
      prev && prev.status === "quarantined"
        ? prev
        : {
            key,
            file: t.file,
            title: t.title,
            suite: opts.suite,
            target: targetFor(t.file),
            status: "quarantined",
            age: 0,
            firstRun: opts.run,
            lastRun: opts.run,
            runs: [],
            escalate: null,
          };
    e.age++;
    e.lastRun = opts.run;
    e.runs.push(opts.run);
    if (e.age >= maxAge && !e.escalate) {
      e.escalate = "escalate-to-maintenance";
      escalated.push(key);
    }
    l.quarantine[key] = e;
  }

  l.runsRecorded.push(opts.run);
  return {
    ok: true,
    skipped: false,
    escalated,
    message:
      `run ${opts.run} recorded: ${tests.length} test(s), ${perTarget.size} QALC target(s), ` +
      `${tests.filter(isQuarantined).length} quarantined` +
      (escalated.length ? `, ${escalated.length} newly escalated to maintenance` : ""),
  };
}

// ===========================================================================
// Status
// ===========================================================================

/**
 * What the ledger says must be re-designed — read by every backlog emitter,
 * so the maintenance lane is reached by a script rather than by whoever
 * remembers to pass `--maintain`:
 *
 *  - a target whose last recorded verdict is `test-defect` (triage blamed the
 *    test, not the product) and that is still active;
 *  - a quarantined test escalated to maintenance (`quarantine-max-age-runs`).
 *
 * Keyed by target id and by spec file; each value is the reason. Both clear
 * themselves: a green verdict replaces `test-defect`, and a passing run
 * releases the quarantine.
 *
 * `oracle-defect` is deliberately absent: the packet's oracle is wrong, so a
 * redesign against the same packet would only spend the second design attempt
 * (decision 66). That target holds — see `heldTargets` — until the packet
 * producer's issue is fixed.
 */
export function maintenanceRequests(
  l: Ledger,
  suite: LedgerSuite,
): { targets: Map<string, string>; files: Map<string, string> } {
  const targets = new Map<string, string>();
  const files = new Map<string, string>();
  for (const t of Object.values(l.targets))
    if (t.status === "active" && t.lastVerdict === "test-defect" && (t.suite === null || t.suite === suite))
      targets.set(t.id, "ledger: last verdict test-defect");
  for (const q of Object.values(l.quarantine)) {
    if (q.status !== "quarantined" || q.escalate !== "escalate-to-maintenance") continue;
    if (q.suite !== null && q.suite !== suite) continue;
    const why = `ledger: quarantined ${q.age} run(s), escalated to maintenance`;
    files.set(q.file.replace(/\\/g, "/"), why);
    if (q.target && !targets.has(q.target)) targets.set(q.target, why);
  }
  return { targets, files };
}

/**
 * Targets held on a confirmed bug or oracle defect (decision 66 "Held on bug"),
 * sorted by target id. Every backlog lists these as
 * `blockedBy: "held-on-bug: <issue>"`; each later run re-executes their staged
 * files with no agents.
 */
export function heldTargets(l: Ledger): { target: string; issue: string; since: string }[] {
  return Object.values(l.targets)
    .filter((t) => t.held)
    .map((t) => ({ target: t.id, issue: t.held!.issue, since: t.held!.since }))
    .sort((a, b) => a.target.localeCompare(b.target));
}

export interface LedgerStatus {
  parked: { id: string; suite: LedgerSuite | null; reason: string; at: string; evidence: string[] }[];
  /** Held on a confirmed bug or oracle defect — re-executed every run with no agents (decision 66). */
  held: { target: string; issue: string; since: string }[];
  /** Active targets whose cycle is at the cap — the next dispatch will be refused and park them. */
  overBudget: { id: string; suite: LedgerSuite | null; designAttempts: number; lastVerdict: Verdict | null }[];
  escalations: { key: string; target: string | null; age: number; firstRun: string; lastRun: string }[];
  quarantined: number;
  targets: number;
}

export function ledgerStatus(l: Ledger, cap: number = DESIGN_ATTEMPT_CAP): LedgerStatus {
  const targets = Object.values(sortRecord(l.targets));
  const q = Object.values(sortRecord(l.quarantine));
  return {
    parked: targets
      .filter((t) => t.status === "parked")
      .map((t) => ({
        id: t.id,
        suite: t.suite,
        reason: t.parked?.reason ?? "parked",
        at: t.parked?.at ?? "",
        evidence: t.parked?.evidence ?? [],
      })),
    held: heldTargets(l),
    overBudget: targets
      .filter((t) => t.status === "active" && t.designAttempts >= cap + (t.extraAttempts ?? 0))
      .map((t) => ({ id: t.id, suite: t.suite, designAttempts: t.designAttempts, lastVerdict: t.lastVerdict })),
    escalations: q
      .filter((e) => e.status === "quarantined" && e.escalate)
      .map((e) => ({ key: e.key, target: e.target, age: e.age, firstRun: e.firstRun, lastRun: e.lastRun })),
    quarantined: q.filter((e) => e.status === "quarantined").length,
    targets: targets.length,
  };
}

export function renderStatus(s: LedgerStatus, cap: number = DESIGN_ATTEMPT_CAP): string {
  const L: string[] = [];
  L.push(`[ui:ledger] ${s.targets} target(s) · ${s.parked.length} parked · ${s.held.length} held · ${s.overBudget.length} at budget · ${s.quarantined} quarantined test(s) · ${s.escalations.length} escalation(s)`);
  L.push(``, `PARKED (needs a human — reappears in every backlog until resolved):`);
  if (!s.parked.length) L.push(`  none`);
  for (const p of s.parked) {
    L.push(`  ${p.id} [${p.suite ?? "?"}] — ${p.reason} (${p.at})`);
    for (const e of p.evidence) L.push(`      · ${e}`);
  }
  L.push(``, `HELD ON BUG (re-executed every run with no agents — all-green promotes and marks the issue fixed-verified):`);
  if (!s.held.length) L.push(`  none`);
  for (const h of s.held) L.push(`  ${h.target} — held-on-bug: ${h.issue} since run ${h.since}`);
  L.push(``, `AT DESIGN BUDGET (${cap} attempts used this cycle — the next dispatch is refused and parks the target):`);
  if (!s.overBudget.length) L.push(`  none`);
  for (const o of s.overBudget) L.push(`  ${o.id} [${o.suite ?? "?"}] — ${o.designAttempts} attempt(s), last verdict ${o.lastVerdict ?? "none"}`);
  L.push(``, `QUARANTINE ESCALATIONS (escalate-to-maintenance — fix the flake or retire the test at a gate):`);
  if (!s.escalations.length) L.push(`  none`);
  for (const e of s.escalations)
    L.push(`  ${e.key}${e.target ? ` (packet ${e.target})` : ""} — quarantined ${e.age} run(s), ${e.firstRun} → ${e.lastRun}`);
  return L.join("\n");
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(argv: string[], name: string): string | null {
  const i = argv.indexOf(`--${name}`);
  return i > -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
}

const SUITES: readonly string[] = ["unit", "component", "automation"];
const SUBCOMMANDS: readonly string[] = ["record-dispatch", "record-verdict", "record-override", "record-run", "release-hold", "status"];

export function main(argv: string[] = process.argv.slice(2)): number {
  const root = path.resolve(arg(argv, "root") ?? process.cwd());
  const qaOut = path.resolve(root, arg(argv, "out") ?? "ui-graph-out");
  const sub = argv.find((a) => SUBCOMMANDS.includes(a)) ?? argv.find((a, i) => !a.startsWith("--") && (i === 0 || !argv[i - 1].startsWith("--")));
  const cap = Number(arg(argv, "cap") ?? DESIGN_ATTEMPT_CAP);
  const maxAge = Number(arg(argv, "max-age") ?? QUARANTINE_MAX_AGE_RUNS);
  const need = (name: string): string => {
    const v = arg(argv, name);
    if (!v) throw new UsageError(`--${name} is required for ${sub}`);
    return v;
  };
  const suiteArg = (required: boolean): LedgerSuite | undefined => {
    const v = required ? need("suite") : arg(argv, "suite");
    if (v === null || v === undefined) return undefined;
    if (!SUITES.includes(v)) throw new UsageError(`--suite ${v} is not one of ${SUITES.join(" | ")}`);
    return v as LedgerSuite;
  };

  try {
    let ledger: Ledger;
    try {
      ledger = loadLedger(qaOut);
    } catch (e) {
      console.error(`[ui:ledger] ${(e as Error).message}`);
      return 2;
    }
    switch (sub) {
      case "record-dispatch": {
        const r = recordDispatch(ledger, { qaOut, target: need("target"), suite: suiteArg(true)!, run: need("run"), cap });
        saveLedger(qaOut, ledger); // a refusal that parks is a state change too
        (r.ok ? console.log : console.error)(`[ui:ledger] ${r.message}`);
        return r.ok ? 0 : 2;
      }
      case "record-verdict": {
        // A bare `--held` / `--gate` (no value) is a usage error, not a silent no-op.
        for (const flag of ["held", "gate"])
          if (argv.includes(`--${flag}`) && !arg(argv, flag)) throw new UsageError(`--${flag} needs a value`);
        const gate = arg(argv, "gate");
        const r = recordVerdict(ledger, {
          target: need("target"),
          run: need("run"),
          verdict: need("verdict") as Verdict,
          suite: suiteArg(false),
          held: arg(argv, "held") ?? undefined,
          gate: gate ? path.resolve(root, gate) : undefined,
        });
        if (r.ok) saveLedger(qaOut, ledger);
        (r.ok ? console.log : console.error)(`[ui:ledger] ${r.message}`);
        return r.ok ? 0 : 2;
      }
      case "record-override": {
        const r = recordOverride(ledger, {
          target: need("target"),
          run: need("run"),
          gate: path.resolve(root, need("gate")),
          extra: arg(argv, "extra") ? Number(arg(argv, "extra")) : 1,
          suite: suiteArg(false),
        });
        if (r.ok) saveLedger(qaOut, ledger);
        (r.ok ? console.log : console.error)(`[ui:ledger] ${r.message}`);
        return r.ok ? 0 : 2;
      }
      case "record-run": {
        const resultsArg = need("results");
        const resultsFile = path.resolve(root, resultsArg.endsWith(".json") ? resultsArg : path.join(resultsArg, "results.json"));
        if (!fs.existsSync(resultsFile)) {
          console.error(`[ui:ledger] no results at ${resultsFile}`);
          return 2;
        }
        const results = JSON.parse(fs.readFileSync(resultsFile, "utf8")) as { tests?: ResultsTest[] };
        const r = recordRun(ledger, { results, run: need("run"), suite: suiteArg(true)!, root, maxAge });
        if (!r.skipped) saveLedger(qaOut, ledger);
        console.log(`[ui:ledger] ${r.message}`);
        for (const k of r.escalated) console.log(`[ui:ledger] escalate-to-maintenance: ${k}`);
        return 0;
      }
      case "release-hold": {
        const r = releaseHold(ledger, { target: need("target"), run: need("run"), gate: path.resolve(root, need("gate")) });
        if (r.ok) saveLedger(qaOut, ledger);
        (r.ok ? console.log : console.error)(`[ui:ledger] ${r.message}`);
        return r.ok ? 0 : 2;
      }
      case "status": {
        const s = ledgerStatus(ledger, cap);
        console.log(argv.includes("--json") ? JSON.stringify(s, null, 2) : renderStatus(s, cap));
        return 0;
      }
      default:
        throw new UsageError(`unknown or missing subcommand ${sub ?? "<none>"}`);
    }
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`[ui:ledger] ${e.message}`);
      console.error(
        `usage: ledger.ts [--root .] [--out ui-graph-out] record-dispatch --target <id> --suite <s> --run <runId>\n` +
          `       ledger.ts record-verdict --target <id> --run <runId> --verdict <${VERDICTS.join("|")}> [--suite <s>]\n` +
          `                 [--held <ISSUE-n>]          (product-bug | oracle-defect only — holds the target; a green verdict clears it)\n` +
          `                 [--gate <decision.json>]    (the human's confirm-dispute decision; its answer must be --verdict)\n` +
          `       ledger.ts record-override --target <id> --run <runId> --gate <decision.json> [--extra 1] [--suite <s>]\n` +
          `       ledger.ts record-run --results <results.json> --run <runId> --suite <s>\n` +
          `       ledger.ts release-hold --target <id> --run <runId> --gate <decision.json>   (a held-reevaluate scrap decision, by a human)\n` +
          `       ledger.ts status [--json]`,
      );
      return 2;
    }
    throw e;
  }
}

class UsageError extends Error {}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
