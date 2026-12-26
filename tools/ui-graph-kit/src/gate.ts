/**
 * Gate packet + decision writer (`qa-run-state.md` §4).
 *
 * Every human gate writes a PAIR: the packet (what was asked, with the options
 * and what policy *would* have answered) and the decision (what was chosen).
 * `SKILL.md:184` requires the decision on disk **before** the run acts on it —
 * "never carry a decision only in the conversation".
 *
 * WHY THIS EXISTS AS A KIT MODULE
 * ------------------------------
 * Nothing in the kit wrote these. The only writer lived in the parked ADK, and
 * `report.ts` only ever READ them — so in practice the orchestrator hand-typed
 * JSON at each gate. Hand-typed audit trails drift in exactly the ways that
 * matter: a missing `policy-answer` hides that a human overrode policy, and a
 * missing packet hides what the human was actually shown.
 *
 * The `policy-answer` / `policy-reason` pair is the load-bearing part. A gate
 * where the human agrees with policy and one where they override it are
 * different events, and a decision file that records only the outcome cannot
 * tell them apart. On the first real run a human approved two specs against
 * `max-open-questions: 0` — correctly — and the only trace was prose in a
 * `notes` string.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { writeGate } from "./gate.js";
 */

import * as fs from "node:fs";
import * as path from "node:path";

export type GateName =
  | "target-selection"
  | "spec-review"
  | "test-setup"
  | "testid-codemod"
  | "jira-filing"
  | "promotion"
  /** A human grants a target extra design attempts for its current cycle (`ui:ledger record-override`). */
  | "design-attempts-override"
  /** A human authorises the one-time `packet-hash-version` migration (`ui:rehash`). */
  | "packet-hash-churn"
  /** A human settles one disputed confirm case (decision 66) — the judges split, or outvoted the triager. */
  | "confirm-dispute"
  /**
   * A human decides a held test whose packet changed (decision 68): `scrap` retires the issue and
   * the staged test; `keep` redesigns it. Never asked mid-run, never by policy.
   */
  | "held-reevaluate";

/**
 * The `confirm-dispute` options, verbatim. Every one is a verdict the human
 * CHOSE, so every one must read as an approval to `readHumanDecision` — none
 * may start with `no|hold|skip|reject|deny|abort`. `unresolved` keeps the case
 * disputed and its target `triaged`.
 */
export const CONFIRM_DISPUTE_OPTIONS = [
  "product-bug",
  "test-defect",
  "oracle-defect",
  "env-flake",
  "unresolved",
] as const;

/**
 * The `held-reevaluate` options, verbatim (decision 68). Both are choices the human made, so both
 * read as approvals to `readHumanDecision`.
 */
export const HELD_REEVALUATE_OPTIONS = ["scrap", "keep"] as const;

/**
 * A decision file that authorises a gated tool, or why it does not.
 *
 * A gated tool must check the human's answer itself rather than trust that a
 * file exists: the decision must be for THIS gate (its `gate` field, or the
 * `<seq>-<gate>.decision.json` name the skill writes), by a human, not a
 * refusal, and — when the gate is per target — for THIS target.
 */
export function readHumanDecision(
  file: string,
  gate: GateName,
  opts: { target?: string; exists?: (f: string) => boolean; read?: (f: string) => string } = {},
): { ok: true; decision: Record<string, unknown> } | { ok: false; reason: string } {
  const exists = opts.exists ?? fs.existsSync;
  const read = opts.read ?? ((f: string) => fs.readFileSync(f, "utf8"));
  if (!exists(file)) return { ok: false, reason: `gate decision ${file} not found — record the human's answer first` };
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(read(file)) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, reason: `gate decision ${file} is not JSON: ${(e as Error).message}` };
  }
  // The lane-era migration file recorded `decisions: { "packet-hash-churn": … }`; accepted for that gate only.
  const legacy = gate === "packet-hash-churn" && typeof d["decisions"] === "object" && d["decisions"] !== null && gate in (d["decisions"] as object);
  const named = typeof d["gate"] === "string" ? d["gate"] === gate : path.basename(file).endsWith(`-${gate}.decision.json`);
  if (!named && !legacy) return { ok: false, reason: `${path.basename(file)} is not a \`${gate}\` decision` };
  if (d["by"] !== "human") return { ok: false, reason: `${path.basename(file)} is not a human decision (by: ${String(d["by"])})` };
  const answer = String(d["decision"] ?? (legacy ? "approve" : ""));
  if (!answer || /^(reject|no|deny|abort|hold|skip)/i.test(answer))
    return { ok: false, reason: `${path.basename(file)} records "${answer || "(no decision)"}", not an approval` };
  if (opts.target !== undefined && d["target"] !== opts.target)
    return { ok: false, reason: `${path.basename(file)} is for target ${String(d["target"] ?? "(none)")}, not ${opts.target}` };
  return { ok: true, decision: d };
}

export interface GatePacket {
  gate: GateName;
  /** Absent for a gate that is not per-target (e.g. target-selection). */
  target?: string;
  opened: string;
  question: string;
  /** Files the human should read before answering. */
  context: string[];
  /** Verbatim from the step that raised the gate — never invented or reworded. */
  options: string[];
  /**
   * What policy WOULD answer, shown to the human rather than applied.
   * `null` when no policy rule covers this gate.
   */
  "policy-answer": string | null;
  "policy-reason": string | null;
}

export interface GateDecision {
  gate: GateName;
  target?: string;
  decision: string;
  by: "human" | "policy";
  at: string;
  notes: string;
  /**
   * True when the human chose something policy would not have.
   * Derived, never asserted by the caller — an override that records itself as
   * agreement is the one failure this file exists to prevent.
   */
  "overrode-policy"?: boolean;
}

const pad = (n: number): string => String(n).padStart(3, "0");

/**
 * Write the packet/decision pair for one gate and return their paths.
 *
 * `seq` orders the gates within a run; the caller owns it because only the
 * caller knows how many gates have already been put to the human.
 */
export function writeGate(
  runDir: string,
  seq: number,
  packet: GatePacket,
  decision: Omit<GateDecision, "overrode-policy">,
): { packetFile: string; decisionFile: string; overrodePolicy: boolean } {
  const dir = path.join(runDir, "gates");
  fs.mkdirSync(dir, { recursive: true });

  const base = `${pad(seq)}-${packet.gate}`;
  const packetFile = path.join(dir, `${base}.packet.json`);
  const decisionFile = path.join(dir, `${base}.decision.json`);

  const overrodePolicy =
    packet["policy-answer"] !== null && packet["policy-answer"] !== decision.decision;

  fs.writeFileSync(packetFile, JSON.stringify(packet, null, 2) + "\n", "utf8");
  fs.writeFileSync(
    decisionFile,
    JSON.stringify({ ...decision, "overrode-policy": overrodePolicy }, null, 2) + "\n",
    "utf8",
  );
  return { packetFile, decisionFile, overrodePolicy };
}

/**
 * Open a gate a script raises but a human answers later — `confirm-dispute` is
 * written by `ui:confirm tally` (decision 66), and the decision file arrives
 * only after the orchestrator has put the question. The packet goes at the next
 * free `seq`; the decision is written beside it with the same base name.
 */
export function writeGatePacket(runDir: string, packet: GatePacket): { packetFile: string; seq: number } {
  const dir = path.join(runDir, "gates");
  fs.mkdirSync(dir, { recursive: true });
  const used = fs
    .readdirSync(dir)
    .map((f) => /^(\d+)-/.exec(f))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => Number(m[1]));
  const seq = (used.length ? Math.max(...used) : 0) + 1;
  const packetFile = path.join(dir, `${pad(seq)}-${packet.gate}.packet.json`);
  fs.writeFileSync(packetFile, JSON.stringify(packet, null, 2) + "\n", "utf8");
  return { packetFile, seq };
}

/** Every gate pair in a run, ordered by `seq`. Used by the report. */
export function readGates(runDir: string): { packet: GatePacket | null; decision: GateDecision | null }[] {
  const dir = path.join(runDir, "gates");
  if (!fs.existsSync(dir)) return [];
  const bases = [
    ...new Set(
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.replace(/\.(packet|decision)\.json$/, "")),
    ),
  ].sort();
  const read = <T>(f: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as T;
    } catch {
      return null;
    }
  };
  return bases.map((b) => ({
    packet: read<GatePacket>(`${b}.packet.json`),
    decision: read<GateDecision>(`${b}.decision.json`),
  }));
}
