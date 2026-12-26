/**
 * `ui:confirm tally` — counts the three blind votes on every confirm case and
 * decides what moves the state machine (decision 66).
 *
 * WHY A SCRIPT
 * ------------
 * The votes are cast by models; the count must not be. A model asked "what do
 * these three votes add up to" is a fourth opinion, and the one with the least
 * evidence. So the rules are code, in the order decision 66 states them:
 *
 *   1. fewer than three valid votes → PENDING (re-dispatch the missing lens);
 *      a non-NEEDS_VERIFICATION vote with no citation is void
 *   2. two or more identical verdicts win; otherwise SPLIT
 *   3. veto A — PRODUCT_BUG stands only if the oracle judge did not find the
 *      assertion unbacked
 *   4. veto B — a code-judge PRODUCT_BUG citing a divergence in a granted file
 *      turns a TEST_DEFECT majority into SPLIT (the unrecoverable error is a
 *      real bug sent back to the designer)
 *   5. ENV_FLAKE stands only on the env judge's own cited ENV_FLAKE vote
 *   6. confidence UNANIMOUS | MAJORITY; `cause_located` for a product bug the
 *      code judge pinned to a granted file
 *   7. reconcile with the triager — CORROBORATED, overrode-triage or DISPUTED,
 *      by `--gate-on`
 *   8. a per-target roll-up for the next action only:
 *      oracle-defect > test-defect > product-bug > env-flake
 *
 * WHAT IT NEVER WRITES
 * --------------------
 * `tally.json` and the `confirm-dispute` gate packets sit where designers can
 * read them, so they carry verdict LABELS only — never a citation, a
 * divergence, or the code judge's summary (gate-policy §5 invariant 10). A
 * human settling a dispute is pointed at the sealed vote file instead.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { decideCase, rollUp, runTally } from "./confirm-tally.js";
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIRM_DISPUTE_OPTIONS, readHumanDecision, writeGatePacket, type GatePacket } from "./gate.js";

// ===========================================================================
// Shapes
// ===========================================================================

export const VOTE_VERDICTS = ["PRODUCT_BUG", "TEST_DEFECT", "ORACLE_DEFECT", "ENV_FLAKE", "NEEDS_VERIFICATION"] as const;
export type VoteVerdict = (typeof VOTE_VERDICTS)[number];
/** The four verdicts that can move the state machine. */
export type FinalVerdict = Exclude<VoteVerdict, "NEEDS_VERIFICATION">;
export type Lens = "oracle" | "code" | "env" | "env-harness";
export type GateOn = "split" | "split+disputed-majority" | "any-dispute";
export const GATE_ON: readonly GateOn[] = ["split", "split+disputed-majority", "any-dispute"];

export interface Vote {
  key: string;
  lens: Lens;
  verdict: VoteVerdict;
  citations: string[];
  plain_summary?: string;
  assertion_backed?: "yes" | "no" | "unclear";
  divergence?: string;
  /** The oracle/env judge's statement of what would settle a NEEDS_VERIFICATION vote. */
  settles_with?: string;
}

export type Outcome =
  | FinalVerdict
  | "SPLIT"
  | "NEEDS_VERIFICATION"
  | "PENDING"
  | "KNOWN_ISSUE"
  | "UNMAPPED"
  | "QUARANTINED"
  | "UNCONFIRMED";

export type TriageTag = "CORROBORATED" | "overrode-triage" | "DISPUTED" | "settled-at-gate" | "none";

export interface CaseDecision {
  outcome: Outcome;
  /** `ARRANGE`: one cited arrange-mismatch vote the two source-blind judges could not contest (rule 2a). */
  confidence: "UNANIMOUS" | "MAJORITY" | "ARRANGE" | null;
  cause_located: boolean;
  /** Which rule overturned a majority, when one did. */
  veto: "A" | "B" | "env-burden" | null;
  missing_lenses: string[];
  invalid: string[];
}

export interface TallyRow {
  key: string;
  target: string;
  cluster: string | null;
  status: string;
  /** Verdict labels only — never citations (invariant 10). */
  votes: Partial<Record<"oracle" | "code" | "env", VoteVerdict>>;
  outcome: Outcome;
  confidence: "UNANIMOUS" | "MAJORITY" | "ARRANGE" | "DETERMINISTIC" | null;
  cause_located: boolean;
  triage: TriageTag;
  triage_verdict: string | null;
  veto: CaseDecision["veto"];
  needs_gate: boolean;
  gate: string | null;
  settled: string | null;
  inherited_from: string | null;
  known_issue: string | null;
  /**
   * Rule 2a: the ARRANGE question for `qa-source-oracle`, taken from the source-BLIND oracle judge's
   * `settles_with` — never from the code judge, so it is safe in this designer-readable file.
   */
  arrange_question?: string | null;
  missing_lenses: string[];
  invalid: string[];
}

export type NextAction = "oracle-defect" | "test-defect" | "product-bug" | "env-flake" | "disputed" | "pending" | "none";

export interface TargetRollUp {
  target: string;
  next: NextAction;
  /** The `ui:ledger record-verdict --verdict` value, when the next action is a verdict. */
  ledger_verdict: "oracle-defect" | "test-defect" | "product-bug" | "env-flake" | null;
  /** Keys whose confirmed bug becomes (or links to) an issue. */
  issue_keys: string[];
  /** On a redesign: keys whose assertions caught a confirmed bug and must be kept. */
  keep: string[];
  unconfirmed: boolean;
}

// ===========================================================================
// One vote
// ===========================================================================

/** A vote as the judge wrote it, or why it does not count. */
export function validateVote(raw: unknown, key: string, lens: Lens): { vote: Vote } | { error: string } {
  if (raw === undefined) return { error: `${lens}: no vote file` };
  if (raw === null || typeof raw !== "object") return { error: `${lens}: not a JSON object` };
  const v = raw as Record<string, unknown>;
  if (v.key !== key) return { error: `${lens}: vote is for case ${String(v.key)}, not ${key}` };
  if (v.lens !== lens) return { error: `${lens}: vote names lens ${String(v.lens)}` };
  if (!VOTE_VERDICTS.includes(v.verdict as VoteVerdict)) return { error: `${lens}: unknown verdict ${String(v.verdict)}` };
  const citations = Array.isArray(v.citations) ? v.citations.filter((c): c is string => typeof c === "string" && !!c.trim()) : [];
  // An uncited verdict is an opinion; only "I cannot tell" may stand without evidence.
  if (v.verdict !== "NEEDS_VERIFICATION" && !citations.length)
    return { error: `${lens}: ${String(v.verdict)} with no citation — void, counted as missing` };
  return {
    vote: {
      key,
      lens,
      verdict: v.verdict as VoteVerdict,
      citations,
      plain_summary: typeof v.plain_summary === "string" ? v.plain_summary : undefined,
      settles_with: typeof v.settles_with === "string" ? v.settles_with : undefined,
      assertion_backed: v.assertion_backed as Vote["assertion_backed"],
      divergence: typeof v.divergence === "string" ? v.divergence : undefined,
    },
  };
}

const posix = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();

/** Does a `divergence: "<path>:<line>"` point into one of the case's granted files? */
export function divergenceInGrant(divergence: string | undefined, grantFiles: string[]): boolean {
  if (!divergence) return false;
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(divergence.trim());
  if (!m) return false;
  const file = posix(m[1]);
  return grantFiles.some((g) => {
    const gf = posix(g);
    return file === gf || file.endsWith("/" + gf);
  });
}

// ===========================================================================
// One case — rules 1 to 6
// ===========================================================================

export function decideCase(votes: { oracle?: Vote; code?: Vote; env?: Vote }, grantFiles: string[], invalid: string[] = []): CaseDecision {
  const missing = (["oracle", "code", "env"] as const).filter((l) => !votes[l]);
  const none: CaseDecision = { outcome: "PENDING", confidence: null, cause_located: false, veto: null, missing_lenses: [...missing], invalid };
  if (missing.length) return none;

  const { oracle, code, env } = votes as Required<typeof votes>;
  const all = [oracle, code, env];
  const counts = new Map<VoteVerdict, number>();
  for (const v of all) counts.set(v.verdict, (counts.get(v.verdict) ?? 0) + 1);
  let majority: VoteVerdict | null = null;
  for (const [verdict, n] of counts) if (n >= 2) majority = verdict;

  const base = { cause_located: false, veto: null, missing_lenses: [], invalid } as const;
  if (!majority) return { ...base, outcome: "SPLIT", confidence: null };
  const confidence = counts.get(majority) === 3 ? "UNANIMOUS" : "MAJORITY";
  // Rule 2a: the test's own arrange is wrong (a mock or fixture the real call does not match), the
  // code judge cites where, and the two blind judges could only say "cannot tell without source".
  // They are not disagreeing — only one judge can see the evidence. A test defect is cheap to be
  // wrong about: the redesign goes through Gate B and re-runs. A product bug never wins this way.
  if (
    majority === "NEEDS_VERIFICATION" &&
    counts.get("NEEDS_VERIFICATION") === 2 &&
    code.verdict === "TEST_DEFECT" &&
    code.divergence === "arrange_mismatch"
  )
    return { ...base, outcome: "TEST_DEFECT", confidence: "ARRANGE" };
  if (majority === "NEEDS_VERIFICATION") return { ...base, outcome: "NEEDS_VERIFICATION", confidence };

  const codeCitesGrant = code.verdict === "PRODUCT_BUG" && divergenceInGrant(code.divergence, grantFiles);

  // Veto A: an assertion its own oracle does not back cannot prove a bug.
  if (majority === "PRODUCT_BUG" && oracle.assertion_backed === "no")
    return { ...base, outcome: "SPLIT", confidence: null, veto: "A" };
  // Veto B: a cited code divergence is not outvoted into "the test was wrong".
  if (majority === "TEST_DEFECT" && codeCitesGrant) return { ...base, outcome: "SPLIT", confidence: null, veto: "B" };
  // The verdict that makes work disappear needs the env judge's own cited vote.
  if (majority === "ENV_FLAKE" && env.verdict !== "ENV_FLAKE")
    return { ...base, outcome: "SPLIT", confidence: null, veto: "env-burden" };

  return {
    ...base,
    outcome: majority as FinalVerdict,
    confidence,
    cause_located: majority === "PRODUCT_BUG" && codeCitesGrant,
  };
}

// ===========================================================================
// Rule 7 — reconcile with the triager
// ===========================================================================

const FROM_TRIAGE: Record<string, FinalVerdict> = {
  "product-bug": "PRODUCT_BUG",
  "test-defect": "TEST_DEFECT",
  "env-flake": "ENV_FLAKE",
};

export function reconcile(
  d: CaseDecision,
  triageVerdict: string | null,
  gateOn: GateOn,
): { triage: TriageTag; needs_gate: boolean } {
  if (d.outcome === "PENDING") return { triage: "none", needs_gate: false };
  // Nothing but a human can move a split or an "I cannot tell" majority.
  if (d.outcome === "SPLIT" || d.outcome === "NEEDS_VERIFICATION")
    return { triage: triageVerdict ? "DISPUTED" : "none", needs_gate: true };
  const t = triageVerdict ? FROM_TRIAGE[triageVerdict] : undefined;
  if (!t) return { triage: "none", needs_gate: false };
  if (t === d.outcome) return { triage: "CORROBORATED", needs_gate: false };
  const gate =
    gateOn === "any-dispute" || (gateOn === "split+disputed-majority" && d.confidence === "MAJORITY");
  return gate ? { triage: "DISPUTED", needs_gate: true } : { triage: "overrode-triage", needs_gate: false };
}

// ===========================================================================
// Rule 8 — per-target roll-up
// ===========================================================================

const PRECEDENCE: FinalVerdict[] = ["ORACLE_DEFECT", "TEST_DEFECT", "PRODUCT_BUG", "ENV_FLAKE"];
const LEDGER: Record<FinalVerdict, TargetRollUp["ledger_verdict"]> = {
  ORACLE_DEFECT: "oracle-defect",
  TEST_DEFECT: "test-defect",
  PRODUCT_BUG: "product-bug",
  ENV_FLAKE: "env-flake",
};

/** The verdict a row contributes to its target, or null when it contributes none yet. */
function effective(r: TallyRow): FinalVerdict | null {
  if (r.needs_gate) return null;
  if (r.outcome === "KNOWN_ISSUE") return "PRODUCT_BUG";
  if (r.outcome === "UNCONFIRMED") return r.triage_verdict ? FROM_TRIAGE[r.triage_verdict] ?? null : null;
  return (PRECEDENCE as string[]).includes(r.outcome) ? (r.outcome as FinalVerdict) : null;
}

export function rollUp(rows: TallyRow[]): TargetRollUp[] {
  const byTarget = new Map<string, TallyRow[]>();
  for (const r of rows) {
    if (!byTarget.has(r.target)) byTarget.set(r.target, []);
    byTarget.get(r.target)!.push(r);
  }
  const out: TargetRollUp[] = [];
  for (const [target, rs] of [...byTarget].sort(([a], [b]) => a.localeCompare(b))) {
    const issue_keys = rs.filter((r) => ["PRODUCT_BUG", "ORACLE_DEFECT"].includes(effective(r) ?? "")).map((r) => r.key);
    const unconfirmed = rs.some((r) => r.outcome === "UNCONFIRMED");
    let next: NextAction;
    if (rs.some((r) => r.outcome === "PENDING")) next = "pending";
    else if (rs.some((r) => r.needs_gate || (["SPLIT", "NEEDS_VERIFICATION"].includes(r.outcome) && !r.settled)))
      next = "disputed";
    else {
      const verdicts = new Set(rs.map(effective).filter((v): v is FinalVerdict => !!v));
      const top = PRECEDENCE.find((v) => verdicts.has(v));
      next = top ? (LEDGER[top] as NextAction) : rs.some((r) => r.settled === "unresolved") ? "disputed" : "none";
    }
    out.push({
      target,
      next,
      ledger_verdict: ["oracle-defect", "test-defect", "product-bug", "env-flake"].includes(next)
        ? (next as TargetRollUp["ledger_verdict"])
        : null,
      issue_keys,
      keep: next === "test-defect" ? rs.filter((r) => effective(r) === "PRODUCT_BUG").map((r) => r.key) : [],
      unconfirmed,
    });
  }
  return out;
}

// ===========================================================================
// The run — files in, tally.json and gate packets out
// ===========================================================================

interface IndexEntry {
  key: string;
  target: string;
  title?: string;
  status: string;
  cluster?: string | null;
  case?: string | null;
  inherited_from?: string | null;
  known_issue?: string | null;
  deterministic_verdict?: string | null;
}

const readJson = (f: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return undefined;
  }
};

export interface TallyResult {
  ok: boolean;
  rows: TallyRow[];
  targets: TargetRollUp[];
  opened: string[];
  lines: string[];
}

export function runTally(opts: { root: string; run: string; gateOn: GateOn; now?: () => string }): TallyResult {
  const now = opts.now ?? (() => new Date().toISOString());
  const runDir = path.join(opts.root, "runs", opts.run);
  const confirm = path.join(runDir, "confirm");
  const rel = (f: string) => path.relative(opts.root, f).replace(/\\/g, "/");

  const index = readJson(path.join(confirm, "index.json")) as { failures?: IndexEntry[]; fatal?: string[] } | undefined;
  if (!index || !Array.isArray(index.failures))
    return { ok: false, rows: [], targets: [], opened: [], lines: [`QALC-CONFIRM: FAIL no readable ${rel(path.join(confirm, "index.json"))} — run ui:confirm prep first`] };

  // Without select's dispatch every case is judged; with it, its overflow stays unconfirmed.
  const dispatch = readJson(path.join(confirm, "dispatch.json")) as
    | { judge?: { key: string }[]; unconfirmed?: { key: string }[] }
    | undefined;
  const judged = dispatch?.judge ? new Set(dispatch.judge.map((j) => j.key)) : null;

  const triageOf = (key: string): { verdict: string | null; confidence: string | null } => {
    const t = readJson(path.join(runDir, "triage", `${key}.json`)) as { verdict?: string; confidence?: string } | undefined;
    return { verdict: typeof t?.verdict === "string" ? t.verdict : null, confidence: t?.confidence ?? null };
  };

  // Dispute packets already opened, by the case they name, with any human answer.
  const disputes = new Map<string, { packet: string; settled: string | null }>();
  const gatesDir = path.join(runDir, "gates");
  const packetFiles = fs.existsSync(gatesDir)
    ? fs.readdirSync(gatesDir).filter((f) => f.endsWith("-confirm-dispute.packet.json")).sort()
    : [];
  for (const f of packetFiles) {
    const packetFile = path.join(gatesDir, f);
    const p = readJson(packetFile) as GatePacket | undefined;
    const caseRef = p?.context?.find((c) => /confirm\/cases\/[^/]+\.json$/.test(c));
    if (!p || !caseRef) continue;
    const d = readHumanDecision(packetFile.replace(/\.packet\.json$/, ".decision.json"), "confirm-dispute", {
      target: p.target,
    });
    const answer = d.ok ? String(d.decision.decision) : null;
    disputes.set(path.basename(caseRef, ".json"), {
      packet: rel(packetFile),
      settled: answer && (CONFIRM_DISPUTE_OPTIONS as readonly string[]).includes(answer) ? answer : null,
    });
  }

  const rows: TallyRow[] = [];
  const blank = (e: IndexEntry): TallyRow => {
    const t = triageOf(e.key);
    return {
      key: e.key,
      target: e.target,
      cluster: e.cluster ?? null,
      status: e.status,
      votes: {},
      outcome: "PENDING",
      confidence: null,
      cause_located: false,
      triage: "none",
      triage_verdict: t.verdict,
      veto: null,
      needs_gate: false,
      gate: null,
      settled: null,
      inherited_from: e.inherited_from ?? null,
      known_issue: e.known_issue ?? null,
      missing_lenses: [],
      invalid: [],
    };
  };

  const entries = [...index.failures].sort((a, b) => a.key.localeCompare(b.key));
  const byKey = new Map<string, TallyRow>();

  for (const e of entries) {
    const row = blank(e);
    if (e.status === "known-issue") row.outcome = "KNOWN_ISSUE";
    else if (e.status === "unmapped") row.outcome = "UNMAPPED";
    else if (e.status === "quarantined") row.outcome = "QUARANTINED";
    else if (e.status === "deterministic") {
      row.outcome = "TEST_DEFECT";
      row.confidence = "DETERMINISTIC";
    } else if (e.status === "case" && judged && !judged.has(e.key)) row.outcome = "UNCONFIRMED";
    else if (e.status === "case") {
      const caseFile = readJson(path.join(confirm, "cases", `${e.key}.json`)) as { lenses?: string[] } | undefined;
      const envLens: Lens = caseFile?.lenses?.includes("env-harness") ? "env-harness" : "env";
      const grant = readJson(path.join(confirm, "grants", `${e.key}.json`)) as { files?: string[] } | undefined;
      const invalid: string[] = [];
      const take = (file: string, lens: Lens): Vote | undefined => {
        const r = validateVote(readJson(file), e.key, lens);
        if ("error" in r) {
          if (fs.existsSync(file)) invalid.push(r.error);
          return undefined;
        }
        return r.vote;
      };
      const votes = {
        oracle: take(path.join(confirm, "judgements", `${e.key}-oracle.json`), "oracle"),
        code: take(path.join(confirm, "code", `${e.key}.json`), "code"),
        env: take(path.join(confirm, "judgements", `${e.key}-${envLens}.json`), envLens),
      };
      const d = decideCase(votes, grant?.files ?? [], invalid);
      const rec = reconcile(d, row.triage_verdict, opts.gateOn);
      Object.assign(row, {
        votes: { oracle: votes.oracle?.verdict, code: votes.code?.verdict, env: votes.env?.verdict },
        outcome: d.outcome,
        confidence: d.confidence,
        cause_located: d.cause_located,
        veto: d.veto,
        arrange_question: d.confidence === "ARRANGE" ? votes.oracle?.settles_with ?? null : null,
        missing_lenses: d.missing_lenses,
        invalid: d.invalid,
        ...rec,
      });
      const prior = disputes.get(e.key);
      if (prior) row.gate = prior.packet;
      if (row.needs_gate && prior?.settled) {
        row.needs_gate = false;
        row.settled = prior.settled;
        row.triage = "settled-at-gate";
        if (prior.settled !== "unresolved") row.outcome = prior.settled.toUpperCase().replace(/-/g, "_") as FinalVerdict;
      }
    }
    for (const k of Object.keys(row.votes) as (keyof TallyRow["votes"])[]) if (!row.votes[k]) delete row.votes[k];
    rows.push(row);
    byKey.set(row.key, row);
  }

  // Inherited members take their representative's decision; their own triage tag is their own.
  for (const row of rows) {
    if (row.status !== "inherited" || !row.inherited_from) continue;
    const rep = byKey.get(row.inherited_from);
    if (!rep) {
      row.invalid.push(`representative ${row.inherited_from} is not in the index`);
      continue;
    }
    row.outcome = rep.outcome;
    row.confidence = rep.confidence;
    row.cause_located = rep.cause_located;
    row.settled = rep.settled;
    row.gate = rep.gate;
    // The member follows its representative; a dispute is settled once, on the representative.
    if (["SPLIT", "NEEDS_VERIFICATION", "PENDING"].includes(rep.outcome) || rep.needs_gate) {
      row.triage = row.triage_verdict ? "DISPUTED" : "none";
    } else {
      const t = row.triage_verdict ? FROM_TRIAGE[row.triage_verdict] : undefined;
      row.triage = !t ? "none" : t === rep.outcome ? "CORROBORATED" : "overrode-triage";
    }
  }

  // Open a dispute gate for each case that needs a human and has none yet.
  const opened: string[] = [];
  for (const row of rows) {
    if (!row.needs_gate || row.gate) continue;
    const casePath = rel(path.join(confirm, "cases", `${row.key}.json`));
    const entry = entries.find((e) => e.key === row.key);
    const summary = (lens: string, file: string) => {
      const v = readJson(file) as { verdict?: string; plain_summary?: string } | undefined;
      return v?.verdict ? `${lens}: ${v.verdict}${v.plain_summary ? ` — "${v.plain_summary}"` : ""}` : `${lens}: (no vote)`;
    };
    const envLens = (readJson(path.join(confirm, "cases", `${row.key}.json`)) as { lenses?: string[] } | undefined)?.lenses?.includes("env-harness")
      ? "env-harness"
      : "env";
    const oracleFile = path.join(confirm, "judgements", `${row.key}-oracle.json`);
    const envFile = path.join(confirm, "judgements", `${row.key}-${envLens}.json`);
    const t = triageOf(row.key);
    const question = [
      `Disputed confirm case ${row.key} — target ${row.target}${entry?.title ? `, test "${entry.title}"` : ""}.`,
      summary("oracle judge", oracleFile),
      summary(`${envLens} judge`, envFile),
      // Invariant 10: the code judge's summary and citations are source-derived — a label and a pointer only.
      `code judge: ${row.votes.code ?? "(no vote)"}${row.cause_located ? ", cause located" : ""} — details sealed in ${rel(path.join(confirm, "code", `${row.key}.json`))}; open it in your editor.`,
      `triager: ${t.verdict ?? "(no verdict)"}${t.confidence ? ` (${t.confidence})` : ""}.`,
      `tally: ${row.outcome}${row.veto ? ` (veto ${row.veto})` : ""}${row.triage === "DISPUTED" && row.outcome !== "SPLIT" ? " — against the triager" : ""}.`,
      "Which verdict should move this target? `unresolved` leaves it triaged.",
    ].join("\n");
    const { packetFile } = writeGatePacket(runDir, {
      gate: "confirm-dispute",
      target: row.target,
      opened: now(),
      question,
      context: [casePath, rel(oracleFile), rel(envFile), rel(path.join(runDir, "triage", `${row.key}.json`))],
      options: [...CONFIRM_DISPUTE_OPTIONS],
      "policy-answer": null,
      "policy-reason": "never by policy — gate-policy §2 confirm-dispute",
    });
    row.gate = rel(packetFile);
    opened.push(row.gate);
    for (const m of rows) if (m.inherited_from === row.key) m.gate = row.gate;
  }

  const targets = rollUp(rows);
  const pending = rows.filter((r) => r.outcome === "PENDING");
  const awaiting = rows.filter((r) => r.needs_gate);
  fs.writeFileSync(
    path.join(confirm, "tally.json"),
    JSON.stringify({ run: opts.run, gate_on: opts.gateOn, rows, targets }, null, 2) + "\n",
    "utf8",
  );

  const count = (o: string) => rows.filter((r) => r.status === "case" && r.outcome === o).length;
  const lines: string[] = [];
  lines.push("| case | oracle | code | env | outcome | confidence | triage |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const r of rows.filter((r) => r.status === "case"))
    lines.push(
      `| ${r.key} | ${r.votes.oracle ?? "—"} | ${r.votes.code ?? "—"} | ${r.votes.env ?? "—"} | ${r.outcome}${r.veto ? ` (veto ${r.veto})` : ""} | ${r.confidence ?? "—"} | ${r.triage} |`,
    );
  for (const r of rows) for (const i of r.invalid) lines.push(`  x ${r.key}: ${i}`);
  for (const r of pending) lines.push(`  PENDING ${r.key}: re-dispatch ${r.missing_lenses.join(", ")}`);
  for (const g of opened) lines.push(`  GATE opened: ${g}`);
  const judgedRows = rows.filter((r) => r.status === "case" && r.outcome !== "UNCONFIRMED");
  const ok = pending.length === 0;
  lines.push(
    `QALC-CONFIRM: ${ok ? "PASS" : "FAIL"} ${rows.length} failure(s): ${judgedRows.length} judged — ` +
      `${count("PRODUCT_BUG")} product-bug, ${count("TEST_DEFECT")} test-defect, ${count("ORACLE_DEFECT")} oracle-defect, ` +
      `${count("ENV_FLAKE")} env-flake, ${count("SPLIT") + count("NEEDS_VERIFICATION")} unsettled; ` +
      `${pending.length} pending; ${awaiting.length} awaiting confirm-dispute; ` +
      `${rows.filter((r) => r.outcome === "KNOWN_ISSUE").length} known-issue, ${rows.filter((r) => r.status === "inherited").length} inherited, ` +
      `${rows.filter((r) => r.outcome === "UNCONFIRMED").length} unconfirmed`,
  );
  return { ok, rows, targets, opened, lines };
}

// ===========================================================================
// CLI — `ui:confirm tally --run <id> [--root .] [--gate-on <mode>]`
// ===========================================================================

export const TALLY_USAGE =
  "usage: ui:confirm tally --run <run-id> [--root .] [--gate-on split|split+disputed-majority|any-dispute]";

export function tallyMain(argv: string[]): number {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i !== -1 ? argv[i + 1] : undefined;
  };
  const run = arg("run");
  const gateOn = (arg("gate-on") ?? "split+disputed-majority") as GateOn;
  if (!run || !GATE_ON.includes(gateOn)) {
    console.error(TALLY_USAGE);
    return 2;
  }
  const r = runTally({ root: path.resolve(arg("root") ?? "."), run, gateOn });
  for (const l of r.lines) console.log(l);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(tallyMain(process.argv.slice(2)));
}
