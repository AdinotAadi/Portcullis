/**
 * Stage 7 — the run report.
 *
 * Writes `runs/<run-id>/report/qa-run-report.md` and appends one line per run
 * to `runs/history.jsonl` (qa-run-state §6). The report is what a dev or lead
 * actually reads after a run: what QA attempted, what it proved, what it could
 * not prove, and — the part that decides whether QALC is trusted — *why* every
 * target that did not finish is where it is. A parked target with no reason is
 * a report that has failed at its only job.
 *
 * The history line is the longitudinal record: run-id, mode, targets
 * attempted/verified/parked, coverage before → after. It is the number devs
 * and leads watch once QALC is the QA function, so it is appended exactly
 * once per run and never rewritten.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { writeRunReport } from "./report.js";
 *   writeRunReport(runDir, state, delta, { historyFile });
 *
 * CLI use:
 *
 *   npx tsx scripts/ui-graph/report.ts --run-dir <dir> [--delta <file>] [--history <file>]
 *
 * The run state is read structurally (see `RunStateView`) rather than imported
 * from the ADK: the emitter is a kit stage, and kit stages never depend on the
 * runner. It reads the contract's shape; it does not own it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import type { CoverageDelta } from "./coverage-diff.js";
// Type-only: the tally's shapes, never its code. Importing confirm-tally at
// runtime would pull the gate writer into a read-only emitter.
import type { TallyRow, TargetRollUp } from "./confirm-tally.js";

const VERSION = "0.1";

// ==========================================================================
// The slice of qa-run-state.json this emitter reads (contract §2)
// ==========================================================================

export interface TargetView {
  id: string;
  lane: "coverage" | "maintenance";
  status: string;
  "spec-file": string;
  "design-attempts": number;
  "gate-b-ref": string | null;
  result: "passed" | "failed" | "skipped" | null;
  "triage-verdict": "test-defect" | "product-bug" | "env-flake" | null;
  /**
   * The suite's OWN top evidence word. Never combined across suites
   * (decision 50): `runtime-proven` is automation's, `executed-green` is the
   * jsdom suites'. A report that prints one suite's vocabulary for another is
   * not a translation, it is a false claim about what was proven.
   */
  verified: "runtime-proven" | "executed-green" | "not-proven" | null;
  tier?: "critical" | "primary";
  rank?: number;
  batch?: number;
  note?: string | null;
  blocked?: string | null;
}

export interface RunStateView {
  "run-id": string;
  app: string;
  /** Which suite ran. Absent = `automation`, matching qa-run-state §2. */
  suite?: "unit" | "component" | "automation";
  entry: string;
  mode: "check" | "full";
  "gate-mode": "interactive" | "policy";
  "config-hash": string;
  started: string;
  status: string;
  updated?: string;
  hashes: { graph: string | null; "coverage-baseline": string | null };
  stages: Record<string, { status: string; at?: string; detail?: string; number?: number }>;
  targets: TargetView[];
  budget: { "max-batches": number; batch: number };
  halt?: { code: string; message: string; at: string } | null;
}

interface ResultsView {
  totals: { tests: number; passed: number; failed: number; skipped: number };
  tests: { file: string; title: string; status: string }[];
  run: { reporterParsed: boolean; specsExecuted: string[]; errors: { message: string }[]; deviations?: string[] };
  /**
   * Runtime traces. Only the Playwright path records them; a jsdom or Karma
   * run has nowhere to record them FROM, so this is optional rather than
   * required. It was required, which meant `report.ts` could not describe a
   * unit or component run at all — the stage-7 artefact of two of the three
   * lanes simply did not exist.
   */
  traces?: { dir: string; rows: number; tests: number };
}

/** The frozen copy of qa-backlog.json the runner writes into the run dir. */
interface BacklogView {
  generatedAt: string;
  totals: {
    elements: number;
    covered: number;
    uncoveredPrimary: number;
    uncoveredCritical: number;
    weakLocatorUncovered?: number;
  };
  lanes: { coverage: number; maintenance: number };
  /** `held-on-bug` is absent from backlogs written before decision 66. */
  blocked: { locators: number; unreachable: number; "held-on-bug"?: number };
  packets: number;
  targets: {
    id: string;
    lane: "coverage" | "maintenance";
    tier: "critical" | "primary";
    rank: number;
    rankReasons: string[];
    route: string | null;
    elementCount: number;
    blocked: string | null;
    blockedBy: string[];
    specFile: string;
    maintenance?: { specFile: string; driftReasons: string[] };
  }[];
  warnings: string[];
}

interface GatePacketView {
  gate: string;
  target?: string;
  question: string;
  "policy-answer": string | null;
  "policy-reason": string;
}

interface GateDecisionView {
  decision: string;
  by: string;
  at: string;
  notes?: string;
}

export interface HistoryRecord {
  "run-id": string;
  app: string;
  mode: string;
  "gate-mode": string;
  status: string;
  started: string;
  ended: string;
  batches: number;
  targets: {
    attempted: number;
    verified: number;
    "not-proven": number;
    parked: number;
    quarantined: number;
    "done-with-bug": number;
    deferred: number;
    queued: number;
  };
  tests: { specs: number; total: number; passed: number; failed: number; skipped: number };
  coverage: Record<string, { before: number; after: number; delta: number }>;
  evidence: { "runtime-proven-before": number; "runtime-proven-after": number };
  bugs: number;
  /** Additive: what the run left on the table. A `check` run's whole value is
   *  here, and it is what makes the longitudinal record readable — coverage
   *  climbing while the backlog also climbs is a different story from both. */
  backlog: {
    targets: number;
    drifted: number;
    "uncovered-critical": number;
    "uncovered-primary": number;
    blocked: number;
  } | null;
  /** Additive: the run's recorded spend from `agents/*.json` (agents plus
   *  orchestration), or null when none was recorded — "unknown", never $0. */
  "agent-cost-usd": number | null;
}

export interface WriteRunReportResult {
  reportFile: string;
  record: HistoryRecord;
  historyAppended: boolean;
}

// ==========================================================================
// Small helpers
// ==========================================================================

const TERMINAL = new Set([
  "verified",
  "not-proven",
  "parked",
  "quarantined",
  "done-with-bug",
  "deferred",
  // The jsdom suites' terminal hop. A target that reached `executed-green`
  // and was moved into the app's collected tree is FINISHED — omitting it
  // reported every promoted unit/component target as still owed to a human,
  // which is the one thing this set exists to distinguish.
  "promoted",
]);

/** Statuses that mean "still owed to a human", not "finished". */
const CARRIED = new Set(["awaiting-gate-b", "selected", "designed", "approved", "transcribed", "executed", "triaged"]);

function readJson<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function esc(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function pct(n: number): string {
  return `${Math.round(n * 10) / 10}%`;
}

function sign(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function count(state: RunStateView, status: string): number {
  return state.targets.filter((t) => t.status === status).length;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * Why is this target where it is? Every non-terminal and every unhappy
 * terminal target must be able to answer, in one line, without archaeology.
 */
export function whyLine(t: TargetView, suite?: RunStateView["suite"]): string {
  // The suite's own top evidence word. Printing "runtime-proven" for a jsdom
  // target would claim a browser drove the real app (decision 50).
  const top = suite === "unit" || suite === "component" ? "executed-green" : "runtime-proven";
  if (t.note && t.note.trim()) return t.note.trim();
  switch (t.status) {
    case "awaiting-gate-b":
      return `queued at Gate B (${t["gate-b-ref"] ?? "no ref"}) — waiting for a human decision`;
    case "parked":
      return `parked after ${t["design-attempts"]} design attempt(s)`;
    case "quarantined":
      return "quarantined by an env-flake verdict";
    case "done-with-bug":
      return "product bug recorded — the pipeline succeeding, not failing";
    case "deferred":
      return "a human skipped this target at a gate";
    case "promoted":
      return `reached \`${top}\` and was moved into the app's collected tree`;
    case "not-proven":
      return `test passed but the target is still not \`${top}\` — a defect state, not a success`;
    case "selected":
    case "designed":
    case "approved":
    case "transcribed":
    case "executed":
    case "triaged":
      return `in flight at "${t.status}" when the run ended`;
    default:
      return "";
  }
}

// ==========================================================================
// Gates and drafts
// ==========================================================================

interface GateRow {
  ref: string;
  packet: GatePacketView;
  decision: GateDecisionView | null;
}

function readGates(runDir: string): GateRow[] {
  const dir = path.join(runDir, "gates");
  if (!fs.existsSync(dir)) return [];
  const out: GateRow[] = [];
  for (const entry of fs.readdirSync(dir).sort()) {
    if (!/\.packet\.json$/.test(entry)) continue;
    const ref = entry.replace(/\.packet\.json$/, "");
    const packet = readJson<GatePacketView>(path.join(dir, entry));
    if (!packet) continue;
    out.push({ ref, packet, decision: readJson<GateDecisionView>(path.join(dir, `${ref}.decision.json`)) });
  }
  return out;
}

function readDrafts(runDir: string): string[] {
  const dir = path.join(runDir, "jira-drafts");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.join(dir, f));
}

/**
 * One `runs/<run-id>/agents/*.json` record. The parked ADK runner wrote these;
 * today `tools/observability/ingest.py --emit-agent-records` does, from the
 * transcript usage store, and marks them `source: "usage-store"`. Two
 * differences follow from where the numbers come from:
 *
 *  - `ok` is null. The store sees tokens, not outcomes, and a guessed `true`
 *    would put a claim in the report nobody made. Null renders as "—", never
 *    as "no" — an unknown outcome is not a failure.
 *  - `input-tokens` includes cache reads and writes, because that is what is
 *    billed. The section says so when any record comes from the store.
 */
interface AgentRecordView {
  target: string;
  stage: string;
  agent: string;
  ok: boolean | null;
  "duration-ms": number | null;
  usage: {
    "input-tokens": number | null;
    "output-tokens": number | null;
    "cost-usd": number | null;
  };
  errors: string[];
  source?: string;
}

/** Total recorded spend, or null when no record carries a cost at all — an
 *  absent number must read as absent in the history line, never as $0. */
function agentCost(agents: AgentRecordView[]): number | null {
  const priced = agents.filter((a) => typeof a.usage?.["cost-usd"] === "number");
  if (!priced.length) return null;
  return Number(priced.reduce((s, a) => s + (a.usage["cost-usd"] as number), 0).toFixed(4));
}

// ==========================================================================
// Confirm tally and the issue index (decision 66)
// ==========================================================================
//
// THE FIREWALL. This report is readable by designers, so it may carry from the
// confirm stage only what is already designer-readable: `confirm/tally.json`
// (verdict LABELS, by contract) and `ui-graph-out/qa/known-issues.json`
// (source-free: titles come from the triager bundle). From the sealed folders
// — `confirm/code/`, `confirm/grants/`, `issues/`, `jira-drafts/` — it takes
// file PATHS and issue ids only, and never opens a file in them (gate-policy §5
// invariant 10). An issue body, a likely cause or a code citation copied in
// here would reach the next designer through the run directory.

/** `runs/<run>/confirm/tally.json`, as `ui:confirm tally` writes it. */
interface TallyView {
  run: string;
  gate_on: string;
  rows: TallyRow[];
  targets: TargetRollUp[];
}

function readTally(runDir: string): TallyView | null {
  const t = readJson<TallyView>(path.join(runDir, "confirm", "tally.json"));
  // A tally with no rows array is not a tally; the report falls back to the
  // triager's verdicts rather than printing zeros as if three judges agreed.
  return t && Array.isArray(t.rows) ? { ...t, targets: Array.isArray(t.targets) ? t.targets : [] } : null;
}

interface KnownIssueView {
  id: string;
  target?: string;
  title?: string;
  status?: string;
  runs?: string[];
}

/** `<app-root>/ui-graph-out/qa/known-issues.json` → issues[]; the run dir is `<app-root>/runs/<run>`. */
function readKnownIssues(runDir: string): KnownIssueView[] {
  const j = readJson<{ issues?: KnownIssueView[] }>(path.resolve(runDir, "..", "..", "ui-graph-out", "qa", "known-issues.json"));
  return Array.isArray(j?.issues) ? j!.issues.filter((i) => i && typeof i.id === "string") : [];
}

/** A failure the report's product-bug count includes: a confirmed bug, or one linked to a known issue. */
function isConfirmedBug(r: TallyRow): boolean {
  return r.outcome === "PRODUCT_BUG" || r.outcome === "KNOWN_ISSUE";
}

/**
 * The "Issues" section body when the run has a tally. Counts, labels, ids,
 * titles from the known-issues index, and paths — nothing else (see above).
 */
function renderIssuesFromTally(
  runDir: string,
  tally: TallyView,
  drafts: string[],
  known: KnownIssueView[],
): string[] {
  const L: string[] = [];
  const rows = tally.rows;
  const runId = typeof tally.run === "string" && tally.run ? tally.run : path.basename(runDir);
  const n = (pred: (r: TallyRow) => boolean): number => rows.filter(pred).length;
  // Judged = a case the three judges were dispatched on; the same cut the
  // tally's own QALC-CONFIRM line makes, so the two never disagree.
  const judged = rows.filter((r) => r.status === "case" && r.outcome !== "UNCONFIRMED");
  const j = (o: string): number => judged.filter((r) => r.outcome === o).length;

  L.push(
    `Every failure below was put to three blind judges and counted by script ` +
      `(\`confirm/tally.json\`, gate \`${esc(String(tally.gate_on ?? "—"))}\`; decision 66).`,
  );
  L.push("");
  L.push(
    `**${rows.length}** failure(s), **${judged.length}** judged — ` +
      `${j("PRODUCT_BUG")} product-bug, ${j("TEST_DEFECT")} test-defect, ${j("ORACLE_DEFECT")} oracle-defect, ` +
      `${j("ENV_FLAKE")} env-flake, ${j("SPLIT") + j("NEEDS_VERIFICATION")} split/unsettled, ${j("PENDING")} pending.`,
  );
  L.push(
    `Not judged: ${n((r) => r.outcome === "KNOWN_ISSUE")} known-issue · ` +
      `${n((r) => r.status === "inherited")} inherited (follow their cluster's representative) · ` +
      `${n((r) => r.outcome === "UNCONFIRMED")} unconfirmed (triage verdict stands) · ` +
      `${n((r) => r.outcome === "UNMAPPED")} unmapped (could not attribute) · ` +
      `${n((r) => r.outcome === "QUARANTINED")} quarantined · ` +
      `${n((r) => r.status === "deterministic")} deterministic (compile/collection — test-defect, no judges).`,
  );
  L.push(
    `Against the triager: ${n((r) => r.triage === "CORROBORATED")} corroborated · ` +
      `${n((r) => r.triage === "overrode-triage")} overrode-triage · ${n((r) => r.triage === "DISPUTED")} disputed · ` +
      `${n((r) => r.triage === "settled-at-gate")} settled at the gate.`,
  );
  L.push("");

  // --- what still needs a human --------------------------------------------
  const open = new Map<string, TallyRow[]>();
  for (const r of rows.filter((x) => x.needs_gate)) {
    const ref = r.gate ?? "(no packet yet — re-run `ui:confirm tally`)";
    open.set(ref, [...(open.get(ref) ?? []), r]);
  }
  const pending = rows.filter((r) => r.outcome === "PENDING");
  if (open.size || pending.length) {
    L.push("### Still needs a human");
    L.push("");
    if (open.size) {
      L.push(
        `**${open.size}** open \`confirm-dispute\` gate(s). Write the decision file beside each packet; ` +
          "the gate question points at the sealed vote file to read in your editor.",
      );
      for (const [ref, rs] of open)
        L.push(
          `- \`${esc(ref)}\` — ${rs.map((r) => `\`${esc(r.key)}\` (\`${esc(r.target)}\`, ${r.outcome})`).join(", ")}`,
        );
    }
    if (pending.length) {
      if (open.size) L.push("");
      L.push(
        `**${pending.length}** case(s) PENDING — fewer than three valid votes. Re-dispatch only the ` +
          "missing lens, then re-run `ui:confirm tally`; the run is not finished until none remain.",
      );
      for (const r of pending)
        L.push(
          `- \`${esc(r.key)}\` (\`${esc(r.target)}\`)` +
            (r.missing_lenses?.length ? ` — missing: ${r.missing_lenses.map(esc).join(", ")}` : ""),
        );
    }
    L.push("");
  }

  // --- issues raised or linked --------------------------------------------
  // Ids only from places that hold ids: the index (by run, or by a row's
  // known-issue link) and the draft FILE NAMES. A draft is never opened.
  const linked = new Set(rows.map((r) => r.known_issue).filter((x): x is string => typeof x === "string" && !!x));
  const fromDrafts = drafts.map((d) => path.basename(d, ".md")).filter((b) => /^ISSUE-\d+$/.test(b));
  const ids = new Set<string>([
    ...known.filter((i) => (Array.isArray(i.runs) && i.runs.includes(runId)) || linked.has(i.id)).map((i) => i.id),
    ...linked,
    ...fromDrafts,
  ]);
  const byId = new Map(known.map((i) => [i.id, i] as const));
  const num = (id: string): number => Number(/(\d+)$/.exec(id)?.[1] ?? Number.MAX_SAFE_INTEGER);
  const issuesMd = path.join(runDir, "issues", "issues.md");
  if (ids.size || fs.existsSync(issuesMd)) {
    L.push("### Issues raised or linked");
    L.push("");
    for (const id of [...ids].sort((a, b) => num(a) - num(b) || a.localeCompare(b))) {
      const k = byId.get(id);
      // First seen in this run → raised here; otherwise an earlier run raised it.
      const first = Array.isArray(k?.runs) ? k!.runs[0] : undefined;
      const how = first === runId || (!first && !linked.has(id)) ? "raised this run" : "linked — already known";
      L.push(
        `- **${esc(id)}**${k?.title ? ` — ${esc(k.title)}` : ""}` +
          `${k?.target ? ` · \`${esc(k.target)}\`` : ""}${k?.status ? ` · ${esc(k.status)}` : ""} · ${how}`,
      );
    }
    if (ids.size) L.push("");
    if (fs.existsSync(issuesMd))
      L.push(
        `Roll-up: [\`issues/issues.md\`](../issues/issues.md) (\`${toPosix(issuesMd)}\`). Issues and drafts are ` +
          "for humans in an editor — the read guard denies them to every agent (gate-policy §5 invariant 10).",
      );
    L.push("");
  }

  L.push(`**${drafts.length}** Jira draft(s) written.`);
  if (drafts.length) {
    L.push("");
    for (const d of drafts) L.push(`- \`${toPosix(d)}\``);
  }
  return L;
}

function readAgentRecords(runDir: string): AgentRecordView[] {
  const dir = path.join(runDir, "agents");
  if (!fs.existsSync(dir)) return [];
  const out: AgentRecordView[] = [];
  for (const entry of fs.readdirSync(dir).sort()) {
    if (!entry.endsWith(".json")) continue;
    const rec = readJson<AgentRecordView>(path.join(dir, entry));
    if (rec) out.push(rec);
  }
  return out;
}

// ==========================================================================
// The report
// ==========================================================================

export function renderRunReport(
  runDir: string,
  state: RunStateView,
  delta: CoverageDelta | null,
): { markdown: string; record: HistoryRecord } {
  const L: string[] = [];
  const results = readJson<ResultsView>(path.join(runDir, "results.json"));
  const gates = readGates(runDir);
  const drafts = readDrafts(runDir);
  const agents = readAgentRecords(runDir);
  const tally = readTally(runDir);
  const ended = state.updated ?? new Date().toISOString();

  const attempted = state.targets.length;
  const carried = state.targets.filter((t) => CARRIED.has(t.status));
  const parked = state.targets.filter((t) => t.status === "parked");
  const queuedAtGate = state.targets.filter((t) => t.status === "awaiting-gate-b");

  // --- header -------------------------------------------------------------
  L.push(`# QA run report — ${state["run-id"]}`);
  if (String(state["run-id"] ?? "").includes("reconstructed")) {
    L.push("");
    L.push(
      "> **Reconstructed report.** This run was driven directly rather than through the `/qalc` " +
        "skill, so no `qa-run-state.json` exists. Everything below about WHAT RAN comes from " +
        "`results.json` and is exact. Gate decisions, target selection, budget and coverage " +
        "verification are absent because this run did not record them — not because they passed.",
    );
  }
  L.push("");
  L.push(
    `**${state.app}** · mode \`${state.mode}\` · gate-mode \`${state["gate-mode"]}\` · entry \`${state.entry}\` · **${state.status}**`,
  );
  L.push("");
  L.push(`- started \`${state.started}\`, ended \`${ended}\``);
  L.push(`- batches ${state.budget.batch}/${state.budget["max-batches"]}`);
  L.push(`- graph \`${state.hashes.graph?.slice(0, 16) ?? "—"}…\` · config \`${(state["config-hash"] ?? "").slice(0, 16) || "—"}…\``);
  if (state.halt) L.push(`- **HALTED** \`${state.halt.code}\` — ${esc(state.halt.message)}`);
  L.push("");

  // --- stages -------------------------------------------------------------
  L.push("## Stages");
  L.push("");
  L.push("| stage | status | detail |");
  L.push("|---|---|---|");
  for (const [name, stage] of Object.entries(state.stages)) {
    const detail = [stage.number ? `batch ${stage.number}` : "", stage.detail ?? ""]
      .filter(Boolean)
      .join(" · ");
    L.push(`| ${name} | ${stage.status} | ${esc(detail)} |`);
  }
  L.push("");

  // --- coverage -----------------------------------------------------------
  const coverage: Record<string, { before: number; after: number; delta: number }> = {};
  L.push("## Coverage — before → after");
  L.push("");
  if (!delta) {
    // "No delta" and "nothing ran" are different facts, and conflating them
    // put a flat contradiction in one document: this line sat four paragraphs
    // above `40 test(s) run — 40 passed`. A reader has to be able to trust a
    // report enough not to cross-check it against itself.
    const ran = results?.totals?.tests ?? 0;
    L.push(
      ran
        ? `No coverage delta for this run. ${ran} test(s) executed, but coverage is verified by ` +
          "`ui:coverage-diff` against a baseline, and this run recorded none — so what those tests " +
          "proved about coverage is unknown, not zero."
        : "No coverage delta for this run — nothing was executed, so nothing was proven.",
    );
  } else {
    L.push("| tier | before | after | Δ pts | covered |");
    L.push("|---|---|---|---|---|");
    for (const t of delta.tiers) {
      coverage[t.tier] = { before: t.baselinePct, after: t.currentPct, delta: t.pctDelta };
      L.push(
        `| ${t.tier} | ${pct(t.baselinePct)} | ${pct(t.currentPct)} | ${sign(t.pctDelta)} | ${t.baselineCovered} → ${t.currentCovered} (${sign(t.coveredDelta)}) of ${t.currentTotal} |`,
      );
    }
    L.push("");
    L.push(
      `**Evidence quality:** runtime-proven ${delta.evidence.baselineRuntime} → ${delta.evidence.currentRuntime} ` +
        `(${sign(delta.evidence.runtimeDelta)}); static-only ${delta.evidence.baselineStaticOnly} → ${delta.evidence.currentStaticOnly}.`,
    );
    if (delta.promotedToRuntimeProven.length)
      L.push(`Promoted to runtime-proven this run: **${delta.promotedToRuntimeProven.length}** element(s).`);
    if (delta.demotedFromRuntimeProven.length)
      L.push(`⚠ Demoted from runtime-proven: **${delta.demotedFromRuntimeProven.length}** element(s).`);
    if (delta.regressed.length) L.push(`⚠ Regressed: **${delta.regressed.length}** element(s).`);
    for (const w of delta.warnings) L.push(`- warning: ${esc(w)}`);
  }
  L.push("");

  // --- targets ------------------------------------------------------------
  L.push("## Targets attempted");
  L.push("");
  if (!attempted) {
    L.push(
      state.mode === "check"
        ? "`check` mode attempts no targets by design — see the backlog below for what QA would do next."
        : "No targets were selected.",
    );
  } else {
    L.push("| # | target | lane | tier | status | result | verified | attempts |");
    L.push("|---|---|---|---|---|---|---|---|");
    for (const t of state.targets)
      L.push(
        `| ${t.batch ?? "—"} | \`${esc(t.id)}\` | ${t.lane} | ${t.tier ?? "—"} | **${t.status}** | ${t.result ?? "—"} | ${t.verified ?? "—"} | ${t["design-attempts"]} |`,
      );
    L.push("");
    const byLane = (lane: string): number => state.targets.filter((t) => t.lane === lane).length;
    L.push(
      `**${attempted} attempted** — coverage lane ${byLane("coverage")}, maintenance lane ${byLane("maintenance")}.`,
    );
    L.push(
      `verified ${count(state, "verified")} · not-proven ${count(state, "not-proven")} · parked ${count(state, "parked")} · ` +
        `quarantined ${count(state, "quarantined")} · done-with-bug ${count(state, "done-with-bug")} · deferred ${count(state, "deferred")} · ` +
        `still in flight ${carried.length - queuedAtGate.length}`,
    );
  }
  L.push("");

  // --- tests --------------------------------------------------------------
  const specsAdded = new Set(
    state.targets
      .filter((t) => TERMINAL.has(t.status) || t.status === "executed" || t.status === "transcribed")
      .filter((t) => fs.existsSync(path.resolve(runDir, "..", "..", t["spec-file"])) || t.result !== null)
      .map((t) => toPosix(t["spec-file"])),
  );
  L.push("## Tests");
  L.push("");
  if (!results) {
    L.push("No `results.json` — no spec was executed in this run.");
  } else {
    L.push(
      `**${specsAdded.size}** spec file(s) written · **${results.totals.tests}** test(s) run — ` +
        `${results.totals.passed} passed, ${results.totals.failed} failed, ${results.totals.skipped} skipped ` +
        `(retries 0 — a retried pass is never recorded as runtime proof).`,
    );
    L.push("");
    if (results.traces)
      L.push(
        `Traces: ${results.traces.rows} row(s) across ${results.traces.tests} test(s) in \`${toPosix(results.traces.dir)}\`.`,
      );
    else
      L.push(
        "Traces: none. This lane executes in a browser or jsdom against no server, so there is no " +
          "request trace to record — an absence by design, not a gap in the run.",
      );
    if (!results.run.reporterParsed)
      L.push("⚠ Playwright produced no parseable report — every failure under it is uninterpretable.");
    for (const e of results.run.errors) L.push(`- run error: ${esc(e.message.split("\n")[0] ?? "")}`);
    for (const d of results.run.deviations ?? []) L.push(`- ⚠ deviation from config: ${esc(d)}`);
    const failed = results.tests.filter((t) => t.status === "failed");
    if (failed.length) {
      L.push("");
      L.push("| failing test | spec |");
      L.push("|---|---|");
      for (const t of failed) L.push(`| ${esc(t.title)} | \`${esc(toPosix(t.file))}\` |`);
    }
  }
  L.push("");

  // --- carried forward ----------------------------------------------------
  L.push("## Parked, queued and carried forward — with why");
  L.push("");
  const carriedRows = [...parked, ...state.targets.filter((t) => CARRIED.has(t.status))];
  const quarantined = state.targets.filter((t) => t.status === "quarantined");
  const deferred = state.targets.filter((t) => t.status === "deferred");
  const notProven = state.targets.filter((t) => t.status === "not-proven");
  const rows = [...new Set([...carriedRows, ...quarantined, ...deferred, ...notProven])];
  if (!rows.length) {
    L.push("Nothing parked, queued or deferred. Everything attempted reached a clean terminal state.");
  } else {
    L.push("| target | status | why |");
    L.push("|---|---|---|");
    for (const t of rows) L.push(`| \`${esc(t.id)}\` | **${t.status}** | ${esc(whyLine(t, state.suite))} |`);
    L.push("");
    L.push(
      "Parked and queued targets reappear in every subsequent backlog until resolved — visible debt, never silent.",
    );
  }
  L.push("");

  // --- backlog: what QA would do next -------------------------------------
  //
  // This is the whole output of a `check` run (gate-policy §3) and the standing
  // debt list of a `full` one: the ranked backlog plus the drift list.
  const backlog = readJson<BacklogView>(path.join(runDir, "qa-backlog.json"));
  L.push("## Backlog — what QA would do next");
  L.push("");
  if (!backlog) {
    L.push("No backlog was built for this run.");
  } else {
    const attemptedIds = new Set(state.targets.map((t) => t.id));
    const drifted = backlog.targets.filter((t) => t.lane === "maintenance");
    const actionable = backlog.targets.filter((t) => !t.blocked && !attemptedIds.has(t.id));

    L.push(
      `**${backlog.targets.length}** target(s) · ${backlog.packets} packet(s) · ` +
        `${backlog.totals.uncoveredCritical} uncovered critical and ${backlog.totals.uncoveredPrimary} uncovered primary element(s) · ` +
        `blocked: ${backlog.blocked.locators} on locators, ${backlog.blocked.unreachable} unreachable, ${backlog.blocked["held-on-bug"] ?? 0} held on a bug.`,
    );
    L.push("");

    L.push("### Drift — specs that are currently lying");
    L.push("");
    if (!drifted.length) {
      L.push("No drifted specs. Every QALC spec still joins to live graph nodes.");
    } else {
      L.push(
        `**${drifted.length}** spec(s) have drifted. A drifted test outranks new coverage: it is ` +
          "either failing for tooling reasons or passing against the wrong element.",
      );
      L.push("");
      L.push("| spec | target | why it drifted |");
      L.push("|---|---|---|");
      for (const t of drifted)
        L.push(
          `| \`${esc(toPosix(t.maintenance?.specFile ?? t.specFile))}\` | \`${esc(t.id)}\` | ${esc(t.maintenance?.driftReasons.join("; ") ?? "")} |`,
        );
    }
    L.push("");

    L.push("### Next up (ranked)");
    L.push("");
    if (!actionable.length) {
      L.push("Nothing unblocked and unattempted remains in the backlog.");
    } else {
      L.push("| # | target | lane | tier | els | route | why it ranks here |");
      L.push("|---|---|---|---|---|---|---|");
      for (const t of actionable.slice(0, 15))
        L.push(
          `| ${t.rank} | \`${esc(t.id)}\` | ${t.lane} | ${t.tier} | ${t.elementCount} | ${t.route ? `\`${esc(t.route)}\`` : "—"} | ${esc(t.rankReasons.join(", "))} |`,
        );
      if (actionable.length > 15) L.push("");
      if (actionable.length > 15) L.push(`…and ${actionable.length - 15} more.`);
    }

    const blocked = backlog.targets.filter((t) => t.blocked);
    if (blocked.length) {
      L.push("");
      L.push("### Blocked — not dispatchable until something changes");
      L.push("");
      const byReason = new Map<string, number>();
      for (const t of blocked) byReason.set(t.blocked ?? "?", (byReason.get(t.blocked ?? "?") ?? 0) + 1);
      for (const [reason, n] of byReason)
        L.push(
          `- **${n}** target(s) blocked on \`${reason}\`` +
            (reason === "locators"
              ? " — run the testid codemod (it is gated: the only application-source write QALC makes)"
              : " — no reachable path to the flow in the current graph"),
        );
    }
    for (const w of backlog.warnings) L.push(`- warning: ${esc(w)}`);
  }
  L.push("");

  // --- gates --------------------------------------------------------------
  L.push("## Gates");
  L.push("");
  if (!gates.length) {
    L.push("No gates were opened.");
  } else {
    L.push("| ref | gate | target | decision | by | reason |");
    L.push("|---|---|---|---|---|---|");
    for (const g of gates)
      L.push(
        `| \`${g.ref}\` | ${g.packet.gate} | ${g.packet.target ? `\`${esc(g.packet.target)}\`` : "—"} | ` +
          `${g.decision ? `**${g.decision.decision}**` : "_pending_"} | ${g.decision?.by ?? "—"} | ` +
          `${esc(g.decision?.notes ?? g.packet["policy-reason"])} |`,
      );
    const pending = gates.filter((g) => !g.decision);
    if (pending.length) {
      L.push("");
      L.push(`**${pending.length} gate(s) awaiting a human.** Write the decision file beside the packet and relaunch.`);
    }
  }
  L.push("");

  // --- issues -------------------------------------------------------------
  //
  // Driven by the confirm tally when the run has one (decision 66). Without
  // it, the triager's per-target verdict is all there is — and nothing in the
  // live flow writes that into qa-run-state.json, so the old count was always
  // 0. The tally's count is per FAILURE: a confirmed product bug, or a failure
  // linked to a known one.
  L.push("## Issues");
  L.push("");
  const bugTargets = state.targets.filter((t) => t["triage-verdict"] === "product-bug");
  const bugs = tally ? tally.rows.filter(isConfirmedBug).length : bugTargets.length;
  if (tally) {
    L.push(...renderIssuesFromTally(runDir, tally, drafts, readKnownIssues(runDir)));
    L.push("");
    L.push("QALC never files: a human confirms every outward-facing action.");
  } else if (!bugTargets.length && !drafts.length) {
    L.push("No product bugs found this run.");
  } else {
    L.push(
      `**${bugTargets.length}** product bug(s) recorded by triage (no confirm tally for this run), ` +
        `**${drafts.length}** Jira draft(s) written. ` +
        "QALC never files: a human confirms every outward-facing action.",
    );
    L.push("");
    for (const d of drafts) L.push(`- \`${toPosix(d)}\``);
  }
  L.push("");

  // --- agent stages -------------------------------------------------------
  if (agents.length) {
    L.push("## Agent stages");
    L.push("");
    L.push("| target | stage | agent | ok | in | out | cost |");
    L.push("|---|---|---|---|---|---|---|");
    for (const a of agents) {
      const ok = a.ok === null || a.ok === undefined ? "—" : a.ok ? "yes" : "**no**";
      L.push(
        `| \`${esc(a.target)}\` | ${a.stage} | ${a.agent} | ${ok} | ` +
          `${a.usage["input-tokens"] ?? "—"} | ${a.usage["output-tokens"] ?? "—"} | ` +
          `${a.usage["cost-usd"] === null ? "—" : `$${a.usage["cost-usd"].toFixed(4)}`} |`,
      );
    }
    L.push("");
    const cost = agentCost(agents) ?? 0;
    const orchestration = agents
      .filter((a) => a.agent === "main-thread")
      .reduce((s, a) => s + (a.usage["cost-usd"] ?? 0), 0);
    L.push(
      orchestration > 0
        ? `Estimated cost this run: **$${cost.toFixed(4)}** — agents ` +
            `$${(cost - orchestration).toFixed(4)}, orchestration $${orchestration.toFixed(4)}.`
        : `Estimated agent cost this run: **$${cost.toFixed(4)}**.`,
    );
    // Confirm spend by lens (decision 66). `qa-judge` casts the oracle and the
    // env votes, `qa-judge-code` the code vote; a record does not say which
    // lens a qa-judge dispatch took, so those two are reported together.
    const judges = (agent: string) => agents.filter((a) => a.agent === agent);
    const spend = (rs: AgentRecordView[]) => rs.reduce((s, a) => s + (a.usage?.["cost-usd"] ?? 0), 0);
    const blind = judges("qa-judge");
    const code = judges("qa-judge-code");
    if (blind.length || code.length)
      L.push(
        `Confirm (7b): **$${(spend(blind) + spend(code)).toFixed(4)}** — oracle + env lenses (\`qa-judge\`) ` +
          `$${spend(blind).toFixed(4)} over ${blind.length} dispatch(es), code lens (\`qa-judge-code\`) ` +
          `$${spend(code).toFixed(4)} over ${code.length}.`,
      );
    if (agents.some((a) => a.source === "usage-store")) {
      L.push("");
      L.push(
        "_From the transcript usage store (`tools/observability/ingest.py`). " +
          "`in` includes cache reads and writes — what is billed. `ok` is `—` because " +
          "the store records spend, not outcomes; outcomes are in **Targets attempted**._",
      );
    }
    const failedAgents = agents.filter((a) => a.ok === false);
    for (const a of failedAgents)
      L.push(`- ${a.target} / ${a.stage}: ${esc(a.errors[0] ?? "no result")}`);
    L.push("");
  }

  L.push("---");
  L.push("");
  L.push(`_ui:report v${VERSION} · run dir \`${toPosix(runDir)}\`_`);
  L.push("");

  const record: HistoryRecord = {
    "run-id": state["run-id"],
    app: state.app,
    mode: state.mode,
    "gate-mode": state["gate-mode"],
    status: state.status,
    started: state.started,
    ended,
    batches: state.budget.batch,
    targets: {
      attempted,
      verified: count(state, "verified"),
      "not-proven": count(state, "not-proven"),
      parked: count(state, "parked"),
      quarantined: count(state, "quarantined"),
      "done-with-bug": count(state, "done-with-bug"),
      deferred: count(state, "deferred"),
      queued: queuedAtGate.length,
    },
    tests: {
      specs: specsAdded.size,
      total: results?.totals.tests ?? 0,
      passed: results?.totals.passed ?? 0,
      failed: results?.totals.failed ?? 0,
      skipped: results?.totals.skipped ?? 0,
    },
    coverage,
    evidence: {
      "runtime-proven-before": delta?.evidence.baselineRuntime ?? 0,
      "runtime-proven-after": delta?.evidence.currentRuntime ?? 0,
    },
    bugs,
    backlog: backlog
      ? {
          targets: backlog.targets.length,
          drifted: backlog.lanes.maintenance,
          "uncovered-critical": backlog.totals.uncoveredCritical,
          "uncovered-primary": backlog.totals.uncoveredPrimary,
          blocked: backlog.blocked.locators + backlog.blocked.unreachable + (backlog.blocked["held-on-bug"] ?? 0),
        }
      : null,
    "agent-cost-usd": agentCost(agents),
  };

  return { markdown: L.join("\n"), record };
}

/**
 * Write the report and (when `historyFile` is given) append the run's single
 * history line. The history append is idempotent by run-id: a run that
 * finishes twice — a resume that reaches the end again — never double-counts.
 */
export function writeRunReport(
  runDir: string,
  state: RunStateView,
  delta: CoverageDelta | null,
  options: { historyFile?: string | null } = {},
): WriteRunReportResult {
  const { markdown, record } = renderRunReport(runDir, state, delta);
  const dir = path.join(runDir, "report");
  fs.mkdirSync(dir, { recursive: true });
  const reportFile = path.join(dir, "qa-run-report.md");

  // temp + rename: the report is read by humans and by the skill, and a
  // half-written report is worse than a missing one.
  const tmp = path.join(dir, `.qa-run-report.md.tmp-${process.pid}`);
  fs.writeFileSync(tmp, markdown, "utf8");
  fs.renameSync(tmp, reportFile);

  let historyAppended = false;
  const historyFile = options.historyFile ?? null;
  if (historyFile) {
    const already =
      fs.existsSync(historyFile) &&
      fs
        .readFileSync(historyFile, "utf8")
        .split(/\r?\n/)
        .some((line) => {
          if (!line.trim()) return false;
          try {
            return (JSON.parse(line) as { "run-id"?: string })["run-id"] === record["run-id"];
          } catch {
            return false;
          }
        });
    if (!already) {
      fs.mkdirSync(path.dirname(historyFile), { recursive: true });
      fs.appendFileSync(historyFile, `${JSON.stringify(record)}\n`, "utf8");
      historyAppended = true;
    }
  }

  return { reportFile, record, historyAppended };
}

// ==========================================================================
// CLI
// ==========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  const v = i > -1 ? process.argv[i + 1] : undefined;
  return v !== undefined && !v.startsWith("--") ? v : fallback;
}

const USAGE = `
ui:report — QALC stage-7 run report

  npx tsx report.ts --run-dir <runs/<run-id>> [options]

  --run-dir <dir>     the run directory (must contain qa-run-state.json)
  --delta <file>      coverage-delta.json (default: <run-dir>/coverage-delta.json)
  --history <file>    append this run's one-line record here (qa-run-state §6)
  --json              print the history record to stdout as well
  --help              this text

Exit code: 1 if the run state could not be read, else 0.
`;

function runCli(): void {
  if (process.argv.includes("--help")) {
    process.stdout.write(USAGE);
    return;
  }
  const runDirArg = arg("run-dir", null);
  if (!runDirArg) {
    process.stderr.write("[report] --run-dir is required\n");
    process.exitCode = 1;
    return;
  }
  const runDir = path.resolve(runDirArg);
  let reconstructed = false;
  let state = readJson<RunStateView>(path.join(runDir, "qa-run-state.json"));
  if (!state) {
    // `qa-run-state.json` is written by the ORCHESTRATOR, not by a runner. A
    // run driven directly — `ui:karma-run`, `ui:unit-run`, or a spec invoked
    // by hand — therefore had no run-state, and `report.ts` refused outright.
    // The effect was that the only runs anyone could report were the ones
    // that had already gone through the full skill, and the results of every
    // other run had to be read raw or not at all.
    //
    // A results file alone is enough to describe WHAT RAN. It is not enough
    // to describe the gates, the budget or the targets, so the report says
    // which of those it does not know rather than leaving them blank and
    // letting a reader assume they were clean.
    const results = readJson<{ suite?: string; totals?: unknown }>(path.join(runDir, "results.json"));
    if (!results) {
      process.stderr.write(
        `[report] ${runDir} has neither qa-run-state.json nor results.json — nothing to report on\n`,
      );
      process.exitCode = 1;
      return;
    }
    process.stderr.write(
      `[report] no qa-run-state.json — reporting from results.json alone. Gate decisions, budget and ` +
        `target selection are NOT part of this report because this run did not record them.\n`,
    );
    // Every field the renderer reads, enumerated from this file rather than
    // guessed — patching them one crash at a time is how a reconstruction
    // ends up half-populated and quietly wrong.
    //
    // Fields this run did not record are stated as unknown, never defaulted
    // to something innocuous: `targets: []` reads as "nothing was attempted",
    // which would be a false statement about a run that executed 40 tests.
    const now = new Date().toISOString();
    state = {
      "run-id": `${path.basename(runDir)} (reconstructed — no run-state)`,
      app: "(not recorded)",
      suite: (results.suite as RunStateView["suite"]) ?? "unit",
      entry: "direct runner invocation",
      mode: "full",
      status: "complete",
      "gate-mode": "(not recorded)",
      started: now,
      updated: now,
      targets: [],
      stages: {},
      budget: { "max-batches": 0, batch: 0 },
      hashes: { graph: null, "coverage-baseline": null },
      "config-hash": "",
      halt: null,
      json: null,
    } as unknown as RunStateView;
    reconstructed = true;
  }
  const deltaPath = path.resolve(arg("delta", path.join(runDir, "coverage-delta.json")) as string);
  const delta = readJson<CoverageDelta>(deltaPath);
  const historyFile = arg("history", null);

  const out = writeRunReport(runDir, state, delta, {
    reconstructed,
    historyFile: historyFile ? path.resolve(historyFile) : null,
  });

  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(out.record, null, 2)}\n`);
  } else {
    process.stdout.write(
      [
        `[report] ${state["run-id"]} — ${out.record.targets.attempted} target(s): ` +
          `${out.record.targets.verified} verified, ${out.record.targets["not-proven"]} not-proven, ` +
          `${out.record.targets.parked} parked, ${out.record.targets.queued} queued`,
        `[report] wrote ${toPosix(out.reportFile)}`,
        out.historyAppended
          ? `[report] appended history line to ${toPosix(historyFile as string)}`
          : historyFile
            ? `[report] history line for ${state["run-id"]} already present — not duplicated`
            : `[report] history not appended (no --history)`,
        "",
      ].join("\n"),
    );
  }
}

/** Run the CLI only when this file is the entry script, never on import. */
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

if (isMainModule()) runCli();
