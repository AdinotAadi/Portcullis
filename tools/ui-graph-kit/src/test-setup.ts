/**
 * ui:test-setup — detects the OUT-OF-BAND test infrastructure this app's E2E
 * tests will need (an inbox to read an emailed OTP from, a TOTP generator, an
 * upload fixture set, a sandbox for an external integration), proposes exactly
 * how to stand each one up, and records the human's decision.
 *
 *   npx tsx scripts/ui-graph/test-setup.ts [--root .] [--config <yaml>]
 *                                          [--app <name>] [--json]
 *   … --decide <id>=<status> [--notes "…"]   record a gate decision
 *   … --verify                               probe approved setups, update status
 *   … [--suite unit|component|automation]    evaluate only items that apply to the suite
 *   … [--catalogue <json>] [--out <dir>]     catalogue file (default: found) · output dir
 *
 * PRINCIPLES
 *  - **Minimal.** A recipe is proposed only when the graph shows evidence the
 *    tests need it. Nothing is proposed "just in case".
 *  - **Isolated.** Every recipe routes the app at a throwaway service through
 *    config/env for the TEST RUN ONLY — never by editing the app's own
 *    configuration or touching a shared environment.
 *  - **Never automatic.** This script writes a register and probes reachability.
 *    It installs nothing. A setup is acted on only after an explicit human
 *    decision at the pipeline's `test-setup` gate.
 *
 * Outputs (under `ui-graph-out/qa/`):
 *   test-setup.json   machine registry — the single source of truth
 *   TEST-SETUP.md     the human register: what is needed, why, how, decided
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ElementNode, UiGraph } from "./types.js";
import { classifyElement } from "./data-needs.js";
import { graphContentHash } from "./provenance.js";
import { parseContract } from "./api-contracts.js";
import { parseApiAuth, type ApiAuth } from "./api-auth.js";
import {
  buildPredicateContext,
  configMatches,
  depMatches,
  envMatches,
  fileExists,
  hookMatches,
  hooksFromGraph,
  type PredicateContext,
} from "./predicates.js";

// ===========================================================================
// Shapes
// ===========================================================================

export type SetupStatus =
  | "detected" // needed, awaiting a human decision
  | "approved" // human said yes; not yet proved reachable
  | "active" // approved AND verified reachable — usable by tests
  | "skipped" // human declined for this run; dependent targets are skipped
  | "failed" // approved but the verification probe failed
  | "not-needed" // previously recorded, no longer detected
  // A catalogue item with no detector (G36): the evaluator cannot tell whether
  // it is needed, so it is a gate question — never a silent skip. A human
  // answer (`--decide <id>=not-needed|approved|skipped`) replaces it.
  | "unknown";

export interface SetupEvidence {
  elementId: string;
  label: string;
  component: string;
  routes: string[];
  why: string;
}

/**
 * How an approved setup is proved usable (F1). `url`: an HTTP probe. `files`:
 * each path (root-relative) exists, and a directory is non-empty. `env`: each
 * variable is set in the environment (and, with `base32`, decodes as base32 —
 * a TOTP seed). A setup with NO probe is never promoted to `active`: it stays
 * `approved`, which is what it is — agreed to, not shown to work.
 */
export type SetupProbe =
  | { url: string; expect: string }
  | { files: string[]; expect: string }
  | { env: string[]; base32?: boolean; expect: string }
  // `fileContains`: the root-relative file exists and matches `pattern` (a
  // regex source) — e.g. the QALC Playwright config pins `timezoneId`.
  | { fileContains: string; pattern: string; expect: string };

export interface SetupRecord {
  id: string;
  title: string;
  status: SetupStatus;
  /** one line a human can act on */
  need: string;
  evidence: SetupEvidence[];
  /** backlog target ids that touch the evidence elements */
  affectedTargets: string[];
  /** env vars this setup contributes to the TEST RUN environment only */
  provides: Record<string, string>;
  isolation: string;
  steps: string[];
  /** a single command the runner may execute, but only on explicit approval */
  command: string | null;
  verify: SetupProbe | null;
  /** test-support helper written into the QALC spec dir when approved */
  helper: { path: string; template: string } | null;
  /** what a designer may rely on once this is `active` */
  capability: string;
  /** where the work has to happen (decision 32) */
  scope: SetupScope;
  /** what the agent can perform itself, right here */
  localActions: LocalAction[];
  /** what a human must change in the QA environment, if anything */
  remote: RemoteWork | null;
  /** written handover prompt, once generated */
  handoverFile: string | null;
  localRunAt: string | null;
  localRunDetail: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  notes: string | null;
  verifiedAt: string | null;
  verifyDetail: string | null;
  /**
   * The catalogue item ids this record answers (G36). One recipe can answer
   * more than one row (`email-capture` is also `mfa-email-otp`), so a spec's
   * `setup-dependencies` may cite either id. Absent on pre-G36 registries.
   */
  catalogueIds?: string[];
  /** Catalogue family letter (A–H), when the record came from the catalogue. */
  family?: string | null;
}

/** One catalogue row's outcome in this evaluation — every row gets one (§5). */
export interface CatalogueVerdict {
  id: string;
  family: string;
  /** The record (recipe id, or the item id for a detector-less item) that carries it. */
  record: string | null;
  verdict: "required" | "not-required" | "unknown" | "not-applicable";
  /** One line: why this verdict. */
  evidence: string;
}

export interface TestSetupRegistry {
  app: string;
  generatedAt: string;
  graphHash: string | null;
  setups: SetupRecord[];
  /** Every catalogue item, with its verdict — present when the catalogue was loaded (G36). */
  catalogue?: CatalogueVerdict[];
  /** The catalogue file evaluated, or null when only the coded recipes ran. */
  catalogueSource?: string | null;
}

// ---------------------------------------------------------------------------
// Where the work has to happen (decision 32)
// ---------------------------------------------------------------------------

/**
 * `local`  — everything needed can be done on this machine, by the agent.
 * `remote` — the QA environment/backend must change; a human takes a handover.
 * `mixed`  — a local part the agent does, plus a remote part it cannot.
 */
export type SetupScope = "local" | "remote" | "mixed";

/** Something the agent performs itself — no human hands required. */
export type LocalAction =
  | { kind: "shell"; command: string; why: string }
  | { kind: "mkdir"; path: string; why: string }
  | { kind: "helper"; template: string; path: string; why: string }
  | { kind: "fixtures"; dir: string; types: string[]; why: string }
  | { kind: "gitignore"; entry: string; why: string };

/** The part no local agent can do — becomes a handover prompt for a human. */
export interface RemoteWork {
  summary: string;
  /** which system/repo/branch the change lands in */
  where: string;
  changes: string[];
  constraints: string[];
  verify: string;
}

export interface LocalActionResult {
  action: LocalAction;
  ok: boolean;
  detail: string;
}

type Cfg = Record<string, unknown>;

/** A backend contract reduced to what setup detection needs. */
export interface ContractFact {
  slug: string;
  apiId: string;
  method: string;
  /** api id of the stated cleanup call, or null. */
  cleanup: string | null;
  mutates: boolean;
}

/**
 * Everything a recipe's detector may read beyond the element list. Built once
 * per evaluation by `detectSetups`.
 */
export interface DetectContext extends PredicateContext {
  /** Non-interactive content rows (headings, alerts, status) with text. */
  content: { component: string; text: string }[];
  /** API nodes: id, verb, path template. */
  apis: { id: string; method: string; path: string }[];
  /** Parsed `qa/api-contracts/*.md` (usable ones only). */
  contracts: ContractFact[];
  /** The app's `api-auth` block (`parseApiAuth`), when the run named an app config; null otherwise. */
  apiAuth?: ApiAuth | { error: string } | null;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Read `<qaOut>/qa/api-contracts/*.md` — the contracts the explorer wrote. */
export function readContractFacts(qaOut: string): ContractFact[] {
  const dir = path.join(qaOut, "qa", "api-contracts");
  if (!fs.existsSync(dir)) return [];
  const out: ContractFact[] = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
    let parsed;
    try {
      parsed = parseContract(fs.readFileSync(path.join(dir, f), "utf8"), f);
    } catch {
      continue;
    }
    if (!parsed.apiId || parsed.problems.length) continue;
    const method = /^api:([A-Z]+):/.exec(parsed.apiId)?.[1] ?? "";
    out.push({
      slug: parsed.slug,
      apiId: parsed.apiId,
      method,
      cleanup: parsed.cleanup,
      // The backend's own word wins: a read that happens to use POST says `mutates: false`.
      mutates: parsed.mutates ?? MUTATING.has(method),
    });
  }
  return out;
}

/** Contracts whose rows may mutate live data — a mutating call with a stated cleanup (G28). */
function contractStatedMutations(ctx: DetectContext): ContractFact[] {
  return ctx.contracts.filter((c) => c.mutates && c.cleanup);
}

function contractEvidence(c: ContractFact, why: string): SetupEvidence {
  return { elementId: `contract:${c.slug}`, label: c.apiId, component: "(api-contract)", routes: [], why };
}

function contentEvidence(row: { component: string; text: string }, why: string): SetupEvidence {
  return {
    elementId: `content:${row.component}:${row.text.slice(0, 40)}`,
    label: row.text,
    component: row.component.split("#").pop() ?? row.component,
    routes: [],
    why,
  };
}

// ===========================================================================
// The catalog — one entry per kind of out-of-band dependency
// ===========================================================================

/** A QALC suite, as the catalogue's `applies-to` names it. */
export type SetupSuite = "unit" | "component" | "automation";

interface Recipe {
  id: string;
  title: string;
  capability: string;
  isolation: string;
  /**
   * Which suites can ever need this (catalogue §2 `applies-to`, decision 45).
   * Absent means `[automation]` — families A–E, which every recipe below
   * belongs to. A run for another suite never evaluates it (S9b / D-03).
   */
  appliesTo?: SetupSuite[];
  /**
   * `ctx` carries the non-graph facts — dependencies and file existence
   * (T2.3), plus graph content, api nodes and the backend contracts (G36).
   * It is a second parameter rather than a replacement so the element-only
   * recipes need no change.
   */
  detect: (els: ElementNode[], ctx: DetectContext) => SetupEvidence[];
  build: (cfg: Cfg, specDir: string) => {
    need: (n: number) => string;
    provides: Record<string, string>;
    steps: string[];
    command: string | null;
    verify: SetupProbe | null;
    helper: { path: string; template: string } | null;
  };
}

const str = (cfg: Cfg, key: string, fallback: string): string =>
  typeof cfg[key] === "string" && (cfg[key] as string).trim() ? (cfg[key] as string) : fallback;

/** Text a control answers to — label, placeholder, name, id, component. */
function haystack(el: ElementNode): string {
  return [
    el.name.value,
    el.attrs.placeholder,
    el.attrs.name,
    el.attrs.id,
    el.attrs.testId,
    el.component.split("#").pop(),
    ...el.hints.routes,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function evidence(el: ElementNode, why: string): SetupEvidence {
  return {
    elementId: el.id,
    // A nameless control is common in these flows (icon buttons, code inputs);
    // fall back through every identifying attribute before the bare tag, so the
    // register names something a human can actually find on screen.
    label:
      el.name.value ??
      el.attrs.placeholder ??
      el.attrs.ariaLabel ??
      el.attrs.testId ??
      el.attrs.name ??
      el.attrs.id ??
      `${el.tag} (unnamed)`,
    component: el.component.split("#").pop() ?? el.component,
    routes: el.hints.routes,
    why,
  };
}

/**
 * Evidence that does not point at an element.
 *
 * `dep:` and `hook~` findings are facts about the app, not about a control —
 * and that is the whole reason they were added (T2.3): a camera preview and a
 * PDF canvas have no accessible name, so there is no element to cite. The
 * synthetic id names the fact itself (`dep:face-api.js`), which keeps the
 * register's "every verdict carries an evidence line" property intact and
 * reads correctly to a human. `routes: []` because a manifest fact is not
 * reachable from one route; `affectedTargets` is derived from element
 * evidence, so a manifest-only detection simply contributes none.
 */
function manifestEvidence(id: string, why: string): SetupEvidence {
  return { elementId: id, label: id, component: "(package.json)", routes: [], why };
}

const OTP_RE = /\botp\b|one.?time|verification.?code|verify.?code|passcode|enter.?code|resend.?code|resend.?otp/;
const EMAIL_RE = /e-?mail/;
const PHONE_RE = /mobile|phone|sms|msisdn/;
const MFA_RE = /\bmfa\b|\b2fa\b|authenticator|totp|two.?factor/;
const DOWNLOAD_RE = /download|export|\bcsv\b|\bpdf\b.*(download|export)/;
const WEBHOOK_RE = /webhook|callback.?url|notify.?url/;
const TIME_RE =
  /expir|\btrial\b|countdown|count.?down|time.?out|valid.?(till|until|thru)|time.?left|remaining.?time|seconds?.?left|resend.?(code|otp)?.?in\b/;
const DATE_RE = /\bdate\b|\bdob\b|birth.?date|date.?of.?birth|expiry.?date|valid.?(from|till|until)/;
const LOCKOUT_RE = /\blocked\b|lock.?out|too.?many.?(failed.?)?(login.?)?attempts|account.?(is.?)?(locked|suspended|blocked)/;
const RATE_RE = /too.?many.?requests|rate.?limit|try.?again.?later|slow.?down/;
const DOC_RE =
  /passport|id.?proof|identity.?(proof|document|card)|aadhaa?r|licen[cs]e|driving|pan.?card|national.?id|voter.?id|\bmrz\b|id.?card|id.?document/;

export const CATALOG: Recipe[] = [
  {
    id: "email-capture",
    title: "Email capture (MailHog)",
    capability:
      "Read the email an OTP/verification code was delivered in, via the MailHog HTTP API, " +
      "instead of guessing the code or hardcoding a bypass.",
    isolation:
      "The app is pointed at MailHog's SMTP port for the TEST RUN ONLY — through the app's own " +
      "SMTP settings screen (provisioner) or a backend env var. The shared QA mail path is never " +
      "reconfigured, and nothing is sent to a real inbox.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      const otp = els.filter((e) => OTP_RE.test(haystack(e)));
      // An OTP field is only an EMAIL problem when the flow also handles email.
      const emailish = new Set(
        els.filter((e) => EMAIL_RE.test(haystack(e)) || e.attrs.type === "email").map((e) => e.component),
      );
      for (const e of otp)
        if (emailish.has(e.component) || EMAIL_RE.test(haystack(e)))
          out.push(evidence(e, "OTP/verification-code control in a flow that handles email"));
      // Explicit "verify your email" affordances count on their own.
      for (const e of els)
        if (/verify.?(your.?)?e-?mail|resend.?(verification|email)/.test(haystack(e)))
          out.push(evidence(e, "email-verification affordance"));
      return out;
    },
    build: (cfg, specDir) => {
      const api = str(cfg, "api-url", "http://localhost:8025");
      const smtpHost = str(cfg, "smtp-host", "localhost");
      const smtpPort = str(cfg, "smtp-port", "1025");
      return {
        need: (n) => `${n} flow control(s) read a code delivered by email — tests need an inbox they can read`,
        provides: {
          E2E_MAILHOG_API: api,
          E2E_MAILHOG_SMTP_HOST: smtpHost,
          E2E_MAILHOG_SMTP_PORT: smtpPort,
        },
        steps: [
          `Start MailHog (disposable, no data of yours in it):`,
          `    docker run -d --name qalc-mailhog -p ${smtpPort}:1025 -p ${new URL(api).port || "8025"}:8025 mailhog/mailhog`,
          `Point the application under test at it — pick the one that does NOT disturb shared config:`,
          `    a) the app's own SMTP settings screen, set by a QALC provisioner at run time; or`,
          `    b) the backend's SMTP env vars in the QA deployment you control.`,
          `Confirm the UI at ${api} shows a message after triggering one OTP by hand.`,
        ],
        command: `docker run -d --name qalc-mailhog -p ${smtpPort}:1025 -p ${new URL(api).port || "8025"}:8025 mailhog/mailhog`,
        verify: { url: `${api.replace(/\/$/, "")}/api/v2/messages`, expect: "HTTP 200 from the MailHog API" },
        helper: { path: `${specDir}/support/mailbox.ts`, template: "support/mailbox.ts" },
      };
    },
  },
  {
    id: "sms-capture",
    title: "SMS/OTP capture (mock gateway or fixed test number)",
    capability: "Read an SMS-delivered OTP without a real handset.",
    isolation:
      "A mock SMS gateway (or the provider's sandbox) receives messages for test numbers only; " +
      "production routing is untouched.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      const phoneComps = new Set(els.filter((e) => PHONE_RE.test(haystack(e))).map((e) => e.component));
      for (const e of els)
        if (OTP_RE.test(haystack(e)) && phoneComps.has(e.component))
          out.push(evidence(e, "OTP control in a flow that handles a phone number"));
      return out;
    },
    build: (cfg) => ({
      need: (n) => `${n} control(s) read an SMS-delivered code — tests need a mock gateway or a sandbox number`,
      provides: {
        E2E_SMS_MOCK_API: str(cfg, "api-url", ""),
        E2E_TEST_PHONE: str(cfg, "test-phone", ""),
      },
      steps: [
        `Decide the mechanism with the backend owner — QALC cannot infer it:`,
        `    a) the SMS provider's sandbox (messages retrievable by API), or`,
        `    b) a mock gateway the QA backend is pointed at, or`,
        `    c) a fixed test number whose code is fixed/retrievable.`,
        `Record the retrieval URL as \`test-setup.sms-capture.api-url\` and the number as \`test-phone\`.`,
        `If none is possible, SKIP this setup: SMS-OTP flows then stay non-covered, stated in the report.`,
      ],
      command: null,
      verify: str(cfg, "api-url", "") ? { url: str(cfg, "api-url", ""), expect: "HTTP 2xx from the mock SMS API" } : null,
      helper: null,
    }),
  },
  {
    id: "totp-generator",
    title: "TOTP generator for authenticator-based MFA",
    capability: "Compute the current 6-digit MFA code from a seed, in-test.",
    isolation:
      "Uses a dedicated test account's TOTP seed held in the environment; no shared account is enrolled or reset.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      for (const e of els) if (MFA_RE.test(haystack(e))) out.push(evidence(e, "MFA/authenticator control"));
      return out;
    },
    build: (cfg, specDir) => ({
      need: (n) => `${n} MFA control(s) — tests need to compute a TOTP code rather than type one by hand`,
      provides: { E2E_TOTP_SECRET: str(cfg, "secret-env", "E2E_TOTP_SECRET") },
      steps: [
        `Enrol ONE dedicated test account in MFA by hand and keep its TOTP seed.`,
        `Export the seed as \`E2E_TOTP_SECRET\` in the environment (never in a file).`,
        `Add a TOTP dependency to the app under test: \`npm i -D otplib\`.`,
        `Tests then derive the code; no human reads an authenticator during a run.`,
      ],
      command: null,
      verify: {
        env: [str(cfg, "secret-env", "E2E_TOTP_SECRET")],
        base32: true,
        expect: "the TOTP seed is set in the environment and is valid base32",
      },
      helper: { path: `${specDir}/support/totp.ts`, template: "support/totp.ts" },
    }),
  },
  {
    id: "upload-fixtures",
    title: "Upload fixture files",
    capability: "Supply a real file of each accepted type to an upload control.",
    isolation: "Small committed fixtures under the QALC spec dir; no shared storage is written.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      for (const e of els)
        if (e.attrs.accept || e.kind === "file")
          out.push(evidence(e, `file input accepting ${e.attrs.accept ?? "(unspecified)"}`));
      return out;
    },
    build: (_cfg, specDir) => ({
      need: (n) => `${n} upload control(s) — tests need a committed fixture file per accepted type`,
      provides: { E2E_FIXTURES_DIR: `${specDir}/fixtures/files` },
      steps: [
        `Create \`${specDir}/fixtures/files/\`.`,
        `Add ONE small, non-sensitive file per accepted type seen in the register below`,
        `    (e.g. sample.pdf, sample.jpg, sample.csv — a few KB each, no real customer data).`,
        `Commit them: a spec that cannot find its fixture fails for an unrelated reason.`,
      ],
      command: null,
      verify: { files: [`${specDir}/fixtures/files`], expect: "the fixtures dir exists and holds at least one file" },
      helper: null,
    }),
  },
  {
    id: "download-capture",
    title: "Download capture directory",
    capability: "Assert on a downloaded export's filename/content.",
    isolation: "Playwright writes downloads to a per-run temp dir; nothing lands in your Downloads folder.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      for (const e of els)
        if (DOWNLOAD_RE.test(haystack(e)) && (e.role === "button" || /button|link/.test(e.kind)))
          out.push(evidence(e, "download/export affordance"));
      return out;
    },
    build: (_cfg, specDir) => ({
      need: (n) => `${n} export/download control(s) — tests need a download directory to assert against`,
      provides: { E2E_DOWNLOAD_DIR: `${specDir}/.downloads` },
      steps: [
        `No service required. The QALC Playwright config already runs headless with a`,
        `    per-run download dir; approving this records that download assertions are in scope.`,
        `Create \`${specDir}/.downloads/\` and add it to .gitignore.`,
        `Specs save downloads explicitly — \`await download.saveAs(path.join(process.env.E2E_DOWNLOAD_DIR!, name))\` —`,
        `    because the QALC config template sets no download dir of its own.`,
      ],
      command: null,
      verify: { files: [`${specDir}/.downloads`], expect: "the download dir exists" },
      helper: null,
    }),
  },
  {
    id: "webhook-receiver",
    title: "Webhook receiver",
    capability: "Observe the callback the system under test posts outward.",
    isolation: "A local receiver bound to a test-only URL; no shared endpoint is registered.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      for (const e of els) if (WEBHOOK_RE.test(haystack(e))) out.push(evidence(e, "webhook/callback URL field"));
      return out;
    },
    build: (cfg) => {
      const url = str(cfg, "url", "http://localhost:8090");
      return {
        need: (n) => `${n} webhook/callback field(s) — tests need somewhere to receive and assert the callback`,
        provides: { E2E_WEBHOOK_URL: url },
        steps: [
          `Run a disposable receiver, e.g.:`,
          `    docker run -d --name qalc-webhook -p ${new URL(url).port || "8090"}:8080 mendhak/http-https-echo`,
          `Use ${url} wherever a callback URL is required by the flow under test.`,
          `Never point a shared/staging integration at it.`,
        ],
        command: `docker run -d --name qalc-webhook -p ${new URL(url).port || "8090"}:8080 mendhak/http-https-echo`,
        verify: { url, expect: "HTTP 2xx from the echo receiver" },
        helper: null,
      };
    },
  },
  {
    id: "external-sandbox",
    title: "External integration sandbox accounts",
    capability: "Exercise a third-party integration end to end against a sandbox tenant.",
    isolation:
      "Sandbox tenants of the third party, never production tenants; credentials live in the environment only.",
    detect: (els) => {
      const out: SetupEvidence[] = [];
      const seen = new Set<string>();
      for (const e of els) {
        const c = classifyElement(e);
        if (!c || c.category !== "credential") continue;
        // A credential typed INTO the app is an integration to stand up; the
        // app's own login/profile passwords are not (they are role creds).
        if (/login|profile|user/i.test(c.component)) continue;
        // Nor are the app's own password-lifecycle forms — reset, forgot,
        // change, register, sign-up (B5: these raised a sandbox handover for
        // a password-reset page). An integration credential is a key, secret,
        // token or client id, not the user's own password.
        if (/reset|forgot|change.?pass|register|sign.?up|onboard|password/i.test(c.component)) continue;
        if (/^password$|passw(or)?d|pwd/i.test(`${e.attrs.name ?? ""} ${e.attrs.type ?? ""} ${e.name?.value ?? ""}`) &&
            !/api|client|key|secret|token/i.test(haystack(e)))
          continue;
        const key = c.component;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(evidence(e, `integration credential field in ${c.component}`));
      }
      return out;
    },
    build: () => ({
      need: (n) => `${n} integration(s) take credentials in-app — a happy-path test needs sandbox tenants`,
      provides: {},
      steps: [
        `For each integration listed below, obtain a SANDBOX tenant from its owner.`,
        `Export its credentials under the names published in \`qa/data-requirements.md\`.`,
        `Never point QALC at a production tenant of a third party.`,
        `If a sandbox is unavailable, SKIP: the negative path (rejected credentials) is still`,
        `    testable with well-formed fakes, and the happy path is recorded as non-covered.`,
      ],
      command: null,
      verify: null,
      helper: null,
    }),
  },

  // -------------------------------------------------------------------------
  // T2.3 — the first two `dep:`-driven items. Both detect things that have no
  // accessible name on screen, which is exactly why they were invisible until
  // the manifest became readable.
  // -------------------------------------------------------------------------
  {
    id: "fake-camera-media",
    title: "Fake camera media for selfie / liveness capture",
    capability:
      "Drive a camera-capture step deterministically by feeding Chromium a prepared video " +
      "clip instead of a real webcam, so selfie and liveness flows are testable headless and in CI.",
    isolation:
      "Browser launch flags for the TEST RUN ONLY. No device, no OS setting and no application " +
      "configuration is changed; the clip is a fixture in the repo.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      // Decisive: the library proves the pipeline exists. A `<video>` preview
      // and its canvas overlay have no accessible name, so element text can
      // neither confirm nor rule this out.
      const deps = depMatches(ctx, "face-api.js|@tensorflow*|react-webcam|@mediapipe/*");
      for (const d of deps)
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — a camera/liveness pipeline ships in this app`));
      for (const h of hookMatches(ctx, /usemediastream|usecamera|usewebcam/))
        out.push(manifestEvidence(`hook:${h}`, `component hook \`${h}\` — media stream acquired in the UI`));
      // Supporting, never sufficient on its own: affordance text.
      if (out.length)
        for (const e of els)
          if (/selfie|liveness|capture.?photo|take.?photo|scan.?face/.test(haystack(e)))
            out.push(evidence(e, "capture affordance in a flow that ships a camera pipeline"));
      return out;
    },
    build: (cfg) => {
      const clip = str(cfg, "clip", "e2e/fixtures/media/selfie.y4m");
      return {
        need: () =>
          `this app ships a camera/liveness pipeline — without fake media a capture step cannot run headless`,
        provides: { E2E_FAKE_VIDEO: clip },
        steps: [
          `Add a Y4M clip at \`${clip}\` (Chromium accepts .y4m for fake video capture).`,
          `    A few seconds of a face-like target is enough; it is a fixture, not a real person's likeness.`,
          `Launch Chromium with the fake-media flags in the QALC Playwright config:`,
          `    --use-fake-device-for-media-stream  --use-fake-ui-for-media-stream`,
          `    --use-file-for-fake-video-capture=${clip}`,
          `Grant the camera permission in the browser context: \`permissions: ["camera"]\`.`,
          `Verify by running one capture step and confirming the preview advances without a device.`,
        ],
        command: null,
        verify: null,
        helper: null,
      };
    },
  },
  {
    id: "pdf-assertion",
    title: "PDF text extraction for document assertions",
    capability:
      "Assert on the CONTENT of a generated or rendered PDF — that the certificate carries the " +
      "right name and reference — rather than only that a file arrived.",
    isolation: "A read-only helper in the spec dir. Nothing is installed into the application.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      const deps = depMatches(ctx, "pdfjs-dist|react-pdf|@react-pdf/*|pdf-lib|jspdf");
      for (const d of deps)
        out.push(
          manifestEvidence(
            `dep:${d}`,
            `\`${d}\` in package.json — a PDF is rendered or generated in-app, and a canvas carries no assertable text`,
          ),
        );
      // A download whose artefact is a PDF is the other route in.
      for (const e of els)
        if (/\.pdf\b|download.?(the.?)?(certificate|report|invoice|statement)/.test(haystack(e)))
          out.push(evidence(e, "download target whose artefact is a PDF"));
      return out;
    },
    build: (cfg, specDir) => ({
      need: (n) => `${n} PDF surface(s) — asserting "a file arrived" is not asserting what it says`,
      provides: {},
      steps: [
        `Add a text-extraction helper at \`${specDir}/support/pdf.ts\`.`,
        `Use the app's own \`pdfjs-dist\` where it is already a dependency, so no new package is introduced.`,
        `Extract page text and assert on it; never assert on a canvas screenshot, which is`,
        `    resolution- and font-dependent and will flake across machines.`,
        `For a downloaded PDF, read it from the download dir (see \`download-capture\`).`,
      ],
      command: null,
      verify: { files: [`${specDir}/support/pdf.ts`], expect: "the pdf text-extraction helper is in place" },
      helper: { path: `${specDir}/support/pdf.ts`, template: "support/pdf.ts" },
    }),
  },
  // -------------------------------------------------------------------------
  // Wave 7 (G18, G26, G28, G33, G36) — recipes for catalogue rows that had
  // none. Local wherever the work can be done on this machine; a handover
  // where only the QA environment can change.
  // -------------------------------------------------------------------------
  {
    id: "clock-control",
    title: "Browser clock control (page.clock)",
    capability:
      "Set the browser's 'now' and move time forward in-test (`support/clock.ts`: freezeAt / advance / " +
      "jump / setNow), so client-side expiry, trial and countdown copy is asserted deterministically.",
    isolation:
      "Browser time for the TEST RUN ONLY, per page. The machine clock, the backend and the app's " +
      "configuration are untouched. Server-side time windows are NOT controlled — they stay declared.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const e of els) if (TIME_RE.test(haystack(e))) out.push(evidence(e, "time-dependent copy on a control"));
      for (const row of ctx.content)
        if (TIME_RE.test(row.text.toLowerCase())) out.push(contentEvidence(row, "time-dependent copy (expiry / countdown / trial)"));
      for (const h of hookMatches(ctx, /usecountdown|usetimer|useidle|useinterval|usetimeout/))
        out.push(manifestEvidence(`hook:${h}`, `component hook \`${h}\` — a browser timer drives the UI`));
      for (const d of depMatches(ctx, "@ng-idle/*|ng-idle*|react-idle-timer|react-countdown*|ngx-countdown"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — idle / countdown timing in the browser`));
      return out;
    },
    build: (cfg, specDir) => ({
      need: (n) =>
        `${n} time-dependent surface(s) — expiry/countdown/trial copy is only deterministic with a controlled browser clock`,
      provides: { E2E_FIXED_NOW: str(cfg, "fixed-now", "2030-01-15T10:00:00.000Z") },
      steps: [
        `Write the clock helper to \`${specDir}/support/clock.ts\` (QALC template).`,
        `Specs call \`freezeAt(page)\` BEFORE the first \`page.goto\`, then \`advance\` / \`jump\` to reach the state under test.`,
        `Use it only where the packet's §5.5 names a time dependency (G18).`,
        `Server-side windows (token TTL, scheduled jobs) are NOT covered by this — they stay declared`,
        `    non-coverage until the backend offers time control.`,
        `Requires @playwright/test >= 1.45 (\`page.clock\`).`,
      ],
      command: null,
      verify: { files: [`${specDir}/support/clock.ts`], expect: "the clock helper is in place" },
      helper: { path: `${specDir}/support/clock.ts`, template: "support/clock.ts" },
    }),
  },
  {
    id: "unique-value",
    title: "Run-unique values for created data",
    capability:
      "Give every value a spec creates a run-unique, recognisable form (`uid(label)` → `qalc-<run>-<salt>-<label>`), " +
      "so a second run never collides with the first and `ui:sweep` can find anything left behind.",
    isolation: "A helper in the spec dir. Nothing is written to the application or the QA environment by it.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const c of contractStatedMutations(ctx))
        out.push(contractEvidence(c, `contract-stated mutating call (cleanup \`${c.cleanup}\`) — created values must be run-unique`));
      for (const e of els)
        if (e.validation.some((v) => /unique|already.?(exists|taken|registered|in use)/i.test(v)))
          out.push(evidence(e, "uniqueness rule on an input — a fixed value fails on the second run"));
      return out;
    },
    build: (_cfg, specDir) => ({
      need: (n) => `${n} surface(s) create data on a shared QA environment — every created value must be run-unique`,
      provides: {},
      steps: [
        `Write the helper to \`${specDir}/support/unique.ts\` (QALC template).`,
        `Every value a spec CREATES comes from \`uid(label)\` / \`uidEmail(label)\` — never a literal.`,
        `\`ui:run\` sets \`QALC_RUN_ID\`, so values from one run share a findable prefix.`,
      ],
      command: null,
      verify: { files: [`${specDir}/support/unique.ts`], expect: "the run-unique value helper is in place" },
      helper: { path: `${specDir}/support/unique.ts`, template: "support/unique.ts" },
    }),
  },
  {
    id: "cleanup-teardown",
    title: "Cleanup / teardown of created data",
    capability:
      "Register what a test created and delete it in teardown — pass or fail — through the contract-stated " +
      "cleanup call only (`support/cleanup.ts`, the `cleanup` fixture).",
    isolation:
      "Deletes only what the test itself created, only through the backend contract's stated cleanup endpoint, " +
      "only against the QA API base URL. Nothing pre-existing is touched.",
    detect: (_els, ctx) =>
      contractStatedMutations(ctx).map((c) =>
        contractEvidence(c, `contract-stated mutating call — its cleanup \`${c.cleanup}\` must run in teardown`),
      ),
    build: (cfg, specDir) => ({
      need: (n) => `${n} contract-stated mutating call(s) — every entity a test creates must be removed afterwards`,
      provides: {},
      steps: [
        `Write the fixture to \`${specDir}/support/cleanup.ts\` (QALC template).`,
        `It extends the trace fixture it imports as \`./trace.fixture\` — that file must sit in the same`,
        `    support dir (catalogue \`trace-fixture\`).`,
        `Set the QA API base URL as \`QA_API_BASE_URL\` (and a token in \`${str(cfg, "token-env", "QA_API_TOKEN")}\` when the`,
        `    API needs one) in the environment of whoever runs the suite — names only, never committed.`,
        `Specs register each created id: \`cleanup.register("<contract cleanup api id>", { id })\`.`,
      ],
      command: null,
      verify: { files: [`${specDir}/support/cleanup.ts`], expect: "the cleanup fixture is in place" },
      helper: { path: `${specDir}/support/cleanup.ts`, template: "support/cleanup.ts" },
    }),
  },
  {
    id: "timezone-locale-pin",
    title: "Timezone and locale pinned for the run",
    appliesTo: ["automation", "component"],
    capability:
      "Date and number formatting is identical on every machine: the browser context runs in a fixed " +
      "`timezoneId` and `locale` (`E2E_TIMEZONE` / `E2E_LOCALE`), and a jsdom run in a fixed `TZ`.",
    isolation: "Test-run configuration only — the QALC config and the test process environment. The app is untouched.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const d of depMatches(ctx, "dayjs|moment|moment-*|date-fns|date-fns-*|luxon|@date-io/*|ngx-moment|chrono-node"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — dates are formatted in-app`));
      for (const e of els)
        if (
          /^(date|datetime-local|time|month|week)$/.test(e.attrs.type ?? "") ||
          /date|calendar/i.test(`${e.kind} ${e.tag}`) ||
          DATE_RE.test(haystack(e))
        )
          out.push(evidence(e, "date/time control — its rendered value depends on timezone and locale"));
      return out;
    },
    build: (cfg, specDir) => {
      const tz = str(cfg, "timezone", "UTC");
      const locale = str(cfg, "locale", "en-US");
      const configFile = str(cfg, "config-file", `${specDir}/playwright.config.ts`);
      return {
        need: (n) => `${n} date/time surface(s) — an unpinned timezone or locale makes every date assertion machine-dependent`,
        provides: { E2E_TIMEZONE: tz, E2E_LOCALE: locale },
        steps: [
          `Automation: the QALC Playwright config's \`use\` block pins both —`,
          `    \`locale: process.env.E2E_LOCALE ?? "${locale}"\`, \`timezoneId: process.env.E2E_TIMEZONE ?? "${tz}"\``,
          `    (the QALC config template already carries them; an older copy at \`${configFile}\` may not).`,
          `Component: set \`process.env.TZ = "${tz}"\` at the top of the suite's setup file, or run with \`TZ=${tz}\`.`,
          `Backend timezone is the environment's business — record it in the conventions, do not change it.`,
        ],
        command: null,
        verify: {
          fileContains: configFile,
          pattern: "timezoneId\\s*:",
          expect: "the QALC Playwright config pins timezoneId",
        },
        helper: null,
      };
    },
  },
  {
    id: "captcha-test-keys",
    title: "Captcha provider test keys in QA",
    capability:
      "A captcha on a tested flow passes automatically in QA because the QA deployment uses the provider's " +
      "published TEST keys — no test defeats, stubs or skips it.",
    isolation:
      "A QA-deployment configuration value only. Production keys are never changed, and no test code touches the widget.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      // Decisive: the widget is an iframe with no accessible name, so only the
      // manifest (or a declared site-key variable) can see it.
      for (const d of depMatches(ctx, "react-google-recaptcha*|@hcaptcha/*|react-hcaptcha|*turnstile*|ng-recaptcha*|ngx-captcha|*recaptcha*|*hcaptcha*"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — a captcha widget ships in this app`));
      for (const n of envMatches(ctx, "*CAPTCHA*", {}).declared)
        out.push(manifestEvidence(`env:${n}`, `\`${n}\` declared in the app's env template — a captcha key is configured`));
      if (out.length)
        for (const e of els)
          if (/captcha|not a robot/.test(haystack(e))) out.push(evidence(e, "captcha affordance in a flow that ships a captcha"));
      return out;
    },
    build: () => ({
      need: () => `this app ships a captcha — without the provider's test keys in QA every flow behind it is unrunnable`,
      provides: {},
      steps: [
        `Ask the QA environment owner to configure the captcha provider's published TEST site key and secret`,
        `    in the QA deployment (reCAPTCHA, hCaptcha and Turnstile all publish always-pass test keys).`,
        `Never defeat, stub or skip the captcha in a spec, and never use production keys.`,
        `When done, decide this setup \`active\` after one manual pass through a captcha-protected flow in QA.`,
      ],
      command: null,
      verify: null,
      helper: null,
    }),
  },
  {
    id: "sso-idp-sandbox",
    title: "SSO identity-provider sandbox + test user",
    capability: "Sign in through the SSO flow with a dedicated test user in a test IdP realm/tenant.",
    isolation:
      "A test IdP realm or tenant and a dedicated test user; credentials live in the environment only. " +
      "No real user account and no production IdP tenant is used.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const d of depMatches(
        ctx,
        "@azure/msal*|oidc-client*|angular-oauth2-oidc|angular-auth-oidc-client|keycloak-js|keycloak-angular|@okta/*|@auth0/*|next-auth",
      ))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — sign-in goes through an identity provider`));
      for (const e of els)
        if (/\bsso\b|saml|okta|azure.?ad|keycloak|single.?sign.?on|sign.?in.?with.?(microsoft|google|okta|sso)/.test(haystack(e)))
          out.push(evidence(e, "SSO sign-in affordance"));
      return out;
    },
    build: (cfg) => {
      const userEnv = str(cfg, "user-env", "E2E_SSO_USER");
      const passEnv = str(cfg, "password-env", "E2E_SSO_PASSWORD");
      return {
        need: (n) => `${n} SSO signal(s) — tests need a test user in a test IdP realm to get past sign-in`,
        provides: {},
        steps: [
          `Obtain a TEST realm/tenant of the identity provider the QA deployment trusts, and one dedicated test user.`,
          `Export its credentials as \`${userEnv}\` / \`${passEnv}\` wherever the suite runs — never commit them.`,
          `If MFA is enforced on that user, the \`totp-generator\` setup is needed as well.`,
        ],
        command: null,
        verify: { env: [userEnv, passEnv], expect: "the SSO test user's credentials are set in the environment" },
        helper: null,
      };
    },
  },
  {
    id: "account-lockout-reset",
    title: "Account lockout reset / disposable accounts",
    capability:
      "Negative-login and lockout tests run repeatedly without locking a shared account: each uses a disposable " +
      "account (provisioned per run) or one that an unlock endpoint resets.",
    isolation:
      "Disposable or dedicated test accounts only — a shared role account is never driven into lockout.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const e of els) if (LOCKOUT_RE.test(haystack(e))) out.push(evidence(e, "account-lockout copy on a control"));
      for (const row of ctx.content)
        if (LOCKOUT_RE.test(row.text.toLowerCase())) out.push(contentEvidence(row, "account-lockout message"));
      for (const a of ctx.apis)
        if (/unlock|lock.?out/i.test(a.path)) out.push(manifestEvidence(a.id, "an unlock / lockout endpoint is called"));
      return out;
    },
    build: (cfg) => {
      const userEnv = str(cfg, "user-env", "E2E_LOCKOUT_USER");
      return {
        need: (n) => `${n} lockout signal(s) — repeated wrong-password tests would lock a shared account`,
        provides: {},
        steps: [
          `Provide ONE of: (a) a provisioner that creates a disposable account per run (decision 29), or`,
          `    (b) a dedicated lockout-test account plus a QA-only unlock endpoint the suite calls in teardown.`,
          `Export the account as \`${userEnv}\` (and its password env var) wherever the suite runs.`,
          `Never run a lockout test against a shared role account.`,
        ],
        command: null,
        verify: { env: [userEnv], expect: "a disposable / lockout-test account is named in the environment" },
        helper: null,
      };
    },
  },
  {
    id: "rate-limit-exemption",
    title: "Rate-limit exemption (or serial login)",
    capability:
      "Login-heavy suites do not trip the backend's rate limiter: either the test runner's IP is exempt in QA, " +
      "or the QALC config runs those projects with `workers: 1`.",
    isolation:
      "Locally, a test-run worker count only. Remotely, an allowlist entry for the test runner in QA only — " +
      "the limiter itself stays on.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const e of els) if (RATE_RE.test(haystack(e))) out.push(evidence(e, "rate-limit copy on a control"));
      for (const row of ctx.content)
        if (RATE_RE.test(row.text.toLowerCase())) out.push(contentEvidence(row, "rate-limit message"));
      // A login endpoint in an app that also shows lockout copy: repeated
      // parallel logins are exactly what a limiter punishes.
      const lockout =
        els.some((e) => LOCKOUT_RE.test(haystack(e))) || ctx.content.some((r) => LOCKOUT_RE.test(r.text.toLowerCase()));
      if (lockout)
        for (const a of ctx.apis)
          if (/login|sign.?in|auth\/token|authenticate/i.test(a.path))
            out.push(manifestEvidence(a.id, "login endpoint in an app with lockout copy — parallel logins may be throttled"));
      return out;
    },
    build: (cfg, specDir) => {
      const configFile = str(cfg, "config-file", `${specDir}/playwright.config.ts`);
      return {
        need: (n) => `${n} rate-limit signal(s) — parallel logins would produce 429s that triage reads as env-flake`,
        provides: {},
        steps: [
          `Local fallback: run login-heavy projects serially — \`workers: 1\` in \`${configFile}\`.`,
          `Or remote: ask the QA environment owner to exempt the test runner's IP from the login rate limiter.`,
          `Either way the limiter stays enabled; only the test traffic is spaced or exempted.`,
        ],
        command: null,
        verify: {
          fileContains: configFile,
          pattern: "workers\\s*:\\s*1\\b",
          expect: "the QALC config runs serially (workers: 1)",
        },
        helper: null,
      };
    },
  },
  {
    id: "fake-microphone",
    title: "Fake microphone input",
    capability:
      "Drive a record/voice step deterministically: Chromium reads a committed `.wav` instead of a real " +
      "microphone (`support/media.ts` → `fakeMediaUse({ audio })`).",
    isolation:
      "Browser launch switches for the TEST RUN ONLY; the clip is a generated fixture. No device or OS setting changes.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const d of depMatches(ctx, "*recorder*|recordrtc|wavesurfer*|@ricky0123/vad*"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — audio is captured in the browser`));
      for (const h of hookMatches(ctx, /usemicrophone|useaudiorecorder|usemediarecorder|userecorder|usespeechrecognition|usevoice/))
        out.push(manifestEvidence(`hook:${h}`, `component hook \`${h}\` — the microphone is acquired in the UI`));
      for (const e of els)
        if (/microphone|\bmic\b|record.?(audio|voice)|voice.?(note|message|recording|sample)|start.?recording|speak.?now/.test(haystack(e)))
          out.push(evidence(e, "audio-capture affordance"));
      // Supporting only — "record" alone matches every table of records.
      if (out.length)
        for (const e of els)
          if (/\brecord\b|\bvoice\b/.test(haystack(e)) && !out.some((o) => o.elementId === e.id))
            out.push(evidence(e, "record/voice copy in an app that captures audio"));
      return out;
    },
    build: (cfg, specDir) => {
      const clip = str(cfg, "clip", `${specDir}/fixtures/media/sample.wav`);
      return {
        need: (n) => `${n} audio-capture signal(s) — without a fake microphone a record step cannot run headless`,
        provides: { E2E_FAKE_AUDIO: clip },
        steps: [
          `Generate a short PCM tone at \`${clip}\` (QALC writes it; no real voice).`,
          `Write \`${specDir}/support/media.ts\`; specs use \`test.use(fakeMediaUse({ audio: process.env.E2E_FAKE_AUDIO }))\``,
          `    at file level — it adds \`--use-fake-device-for-media-stream\`, \`--use-fake-ui-for-media-stream\`,`,
          `    \`--use-file-for-fake-audio-capture\` and the \`microphone\` permission. Chromium only.`,
        ],
        command: null,
        verify: { files: [clip, `${specDir}/support/media.ts`], expect: "the audio clip and the media helper are in place" },
        helper: { path: `${specDir}/support/media.ts`, template: "support/media.ts" },
      };
    },
  },
  {
    id: "clipboard-permission",
    title: "Clipboard permission",
    capability:
      "Assert what a copy control put on the clipboard (`support/clipboard.ts` → `readClipboard(page)`), with " +
      "`clipboard-read` / `clipboard-write` granted to the page's origin for that test only.",
    isolation: "A per-test permission grant in the browser context. No config, OS or app change.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const d of depMatches(ctx, "ngx-clipboard|react-copy-to-clipboard|copy-to-clipboard|clipboard|clipboard-polyfill"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — the app writes to the clipboard`));
      for (const e of els)
        if (/\bcopy\b|clipboard/.test(haystack(e)) && (e.role === "button" || e.role === "link" || /button|link|icon/.test(e.kind)))
          out.push(evidence(e, "copy-to-clipboard control"));
      return out;
    },
    build: (_cfg, specDir) => ({
      need: (n) => `${n} copy control(s) — asserting the copied text needs clipboard permissions in the test context`,
      provides: {},
      steps: [
        `Write \`${specDir}/support/clipboard.ts\` (QALC template).`,
        `After clicking the copy control, assert \`await readClipboard(page)\` — it grants the permissions itself.`,
        `Chromium only (the permission names are Chromium's).`,
      ],
      command: null,
      verify: { files: [`${specDir}/support/clipboard.ts`], expect: "the clipboard helper is in place" },
      helper: { path: `${specDir}/support/clipboard.ts`, template: "support/clipboard.ts" },
    }),
  },
  {
    id: "print-dialog",
    title: "Print dialog suppression",
    capability:
      "Click a Print control without a native dialog blocking the run, and assert the app asked to print " +
      "(`support/print.ts` → `suppressPrint(page)` / `printCalls(page)`).",
    isolation: "An init script in the test's page replaces `window.print` with a counter. The app is untouched.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const d of depMatches(ctx, "ngx-print|react-to-print|print-js"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — the app opens the print dialog`));
      for (const e of els)
        if (/\bprint\b/.test(haystack(e)) && (e.role === "button" || e.role === "link" || /button|link|icon/.test(e.kind)))
          out.push(evidence(e, "print control"));
      return out;
    },
    build: (_cfg, specDir) => ({
      need: (n) => `${n} print control(s) — a native print dialog would block the run`,
      provides: {},
      steps: [
        `Write \`${specDir}/support/print.ts\` (QALC template).`,
        `Specs call \`suppressPrint(page)\` BEFORE \`page.goto\`, click Print, then assert \`printCalls(page)\`.`,
        `What would be printed is asserted on the page itself (optionally under \`page.emulateMedia({ media: "print" })\`).`,
      ],
      command: null,
      verify: { files: [`${specDir}/support/print.ts`], expect: "the print-suppression helper is in place" },
      helper: { path: `${specDir}/support/print.ts`, template: "support/print.ts" },
    }),
  },
  {
    id: "document-image-fixtures",
    title: "Identity-document specimen fixtures",
    appliesTo: ["automation", "component"],
    capability:
      "Upload a known-VALID and a known-INVALID identity-document specimen to an OCR / MRZ / ID-proof step, " +
      "so both the accept and the reject path have a deterministic input.",
    isolation:
      "Committed SPECIMEN images (issuer samples or synthetic documents) under the spec dir's fixtures. Never a " +
      "real person's identity document.",
    detect: (els, ctx) => {
      const out: SetupEvidence[] = [];
      for (const d of depMatches(ctx, "tesseract.js|mrz|@zxing/*|ocrad.js|mindee"))
        out.push(manifestEvidence(`dep:${d}`, `\`${d}\` in package.json — document images are read in-app (OCR / MRZ / barcode)`));
      const docComps = new Set(els.filter((e) => DOC_RE.test(haystack(e))).map((e) => e.component));
      for (const e of els)
        if ((e.attrs.accept || e.kind === "file" || e.attrs.type === "file") && (docComps.has(e.component) || DOC_RE.test(haystack(e))))
          out.push(evidence(e, "file input in an identity-document step"));
      return out;
    },
    build: (_cfg, specDir) => {
      const dir = `${specDir}/fixtures/documents`;
      return {
        need: (n) => `${n} identity-document upload signal(s) — tests need a valid and an invalid specimen document`,
        provides: { E2E_DOCUMENT_FIXTURES: dir },
        steps: [
          `QALC creates \`${dir}/valid/\` and \`${dir}/invalid/\`.`,
          `The app team supplies the specimens: at least one document the app must ACCEPT in \`valid/\` and one it`,
          `    must REJECT (blurred, expired, wrong type) in \`invalid/\` — issuer specimen or synthetic images only.`,
          `Never commit a real person's identity document.`,
        ],
        command: null,
        verify: { files: [`${dir}/valid`, `${dir}/invalid`], expect: "both specimen dirs exist and hold at least one file" },
        helper: null,
      };
    },
  },
  // Decision D4 (2026-10-14): component live mode against an API that takes a
  // login session cookie plus an app-minted header (`api-auth.mode:
  // session-broker`). The broker logs in through the AUTOMATION suite's login
  // fixture, so this item states that cross-suite dependency where the setup
  // phases can see it, instead of leaving it to preflight alone.
  {
    id: "component-session-broker",
    title: "Session broker for component live API calls",
    appliesTo: ["component"],
    capability:
      "Live component rows reach the QA API through `ui:session-broker`: it logs in as the configured role " +
      "with the automation suite's login fixture, keeps the session alive, and injects the cookie and the " +
      "app-minted headers into requests Karma proxies to it.",
    isolation:
      "A local proxy on 127.0.0.1, started and stopped by `ui:karma-component-run --live`. Credentials come " +
      "from the environment and are never printed or written. The app's Karma config gains one `proxies` " +
      "entry, by handover — QALC does not edit it.",
    detect: (_els, ctx) => {
      const a = ctx.apiAuth;
      if (!a || "error" in a || a.mode !== "session-broker") return [];
      return [
        {
          elementId: "config:api-auth",
          label: "api-auth.mode: session-broker",
          component: "(config)",
          routes: [],
          why:
            `the QA API needs a login session${a.harvestHeaders.length ? ` plus ${a.harvestHeaders.map((h) => `\`${h}\``).join(", ")}` : ""}; ` +
            `live rows log in as role \`${a.role}\` through \`${a.loginModule}#${a.loginExport}\` — the automation suite's login fixture`,
        },
      ];
    },
    build: (cfg, specDir) => {
      const login = str(cfg, "login-module", `${specDir}/fixtures.ts`);
      return {
        need: () => "component live mode authenticates through the session broker",
        provides: {},
        steps: [
          `Make sure the automation suite's login fixture exists at \`${login}\`: the broker imports its \`login\``,
          `    export, so the component suite depends on that piece of the automation suite's setup.`,
          "Export the role's login env vars for the session (names from `roles.<role>` in the config) — never in a file.",
          "Hand the Karma `proxies` snippet that `ui:preflight --suite component` prints under `karma-proxy` to the app team.",
          "Check it end to end: `npm run ui:session-broker -- --app <app> --probe` prints PASS.",
        ],
        command: null,
        verify: { files: [login], expect: "the automation suite's login fixture the broker imports is in place" },
        helper: null,
      };
    },
  },
];

// ===========================================================================
// Scope, local actions, and the remote handover (decision 32)
// ===========================================================================

/**
 * Split each recipe into "what the agent can just do" and "what only a human
 * with access to the QA environment can do". Kept beside the catalog rather
 * than inside it so the detection rules stay readable.
 */
const SCOPE: Record<
  string,
  (cfg: Cfg, specDir: string, evidence: SetupEvidence[]) => {
    scope: SetupScope;
    localActions: LocalAction[];
    remote: RemoteWork | null;
  }
> = {
  // T2.3 — both are fully local: a fixture plus browser flags, and a helper.
  // Neither touches the QA environment, so neither generates a human handover.
  "fake-camera-media": (cfg, specDir) => {
    const clip = str(cfg, "clip", "e2e/fixtures/media/selfie.y4m");
    return {
      scope: "local",
      localActions: [
        {
          kind: "mkdir",
          path: path.posix.dirname(clip),
          why: "hold the fake-capture clip the browser is pointed at",
        },
        {
          kind: "fixtures",
          dir: path.posix.dirname(clip),
          types: ["y4m"],
          why: "a deterministic video source, so a capture step runs headless and in CI",
        },
      ],
      remote: null,
    };
  },
  "pdf-assertion": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      {
        kind: "helper",
        template: "support/pdf.ts",
        path: `${specDir}/support/pdf.ts`,
        why: "extract page text so a spec can assert what the PDF says, not merely that it arrived",
      },
    ],
    remote: null,
  }),

  "email-capture": (cfg, specDir) => {
    const api = str(cfg, "api-url", "http://localhost:8025");
    const smtpPort = str(cfg, "smtp-port", "1025");
    const uiPort = new URL(api).port || "8025";
    return {
      // The catcher runs here; making the DEPLOYED backend deliver into it is
      // a QA-environment change no local agent can make.
      scope: "mixed",
      localActions: [
        {
          kind: "shell",
          command: `docker run -d --name qalc-mailhog -p ${smtpPort}:1025 -p ${uiPort}:8025 mailhog/mailhog`,
          why: "start the disposable mail catcher the tests read",
        },
        {
          kind: "helper",
          template: "support/mailbox.ts",
          path: `${specDir}/support/mailbox.ts`,
          why: "give specs a typed way to read the code out of the inbox",
        },
      ],
      remote: {
        summary:
          "Point the QA environment's mail delivery at a MailHog instance the E2E tests can read, " +
          "so OTP / verification / password-reset codes become observable to automation.",
        where: "the backend QA deployment (SMTP configuration) — a QA-branch/config change, never production",
        changes: [
          `Route outbound mail in the QA environment to the MailHog SMTP endpoint (port ${smtpPort} on the host running it).`,
          "Expose MailHog's HTTP API to whoever runs the E2E suite, and publish that URL as `E2E_MAILHOG_API`.",
          "If the QA backend cannot reach a developer machine, host MailHog beside the QA deployment instead " +
            "and hand back its API URL — the tests only need HTTP access to the inbox.",
        ],
        constraints: [
          "Config-driven: the mail redirection must be opt-in configuration, never hardcoded into the application.",
          "Non-production only: it must be impossible to enable outside QA/test environments.",
          "No behaviour change: the application must keep sending mail exactly as it does now — only delivery is redirected.",
        ],
        verify:
          "Trigger one OTP by hand in the QA app, then confirm the message appears at " +
          "`GET <E2E_MAILHOG_API>/api/v2/messages`.",
      },
    };
  },
  "sms-capture": (cfg) => ({
    scope: "remote",
    localActions: [],
    remote: {
      summary: "Make SMS-delivered codes readable by automation in the QA environment.",
      where: "the backend QA deployment (SMS provider configuration)",
      changes: [
        "Point the QA environment at the SMS provider's sandbox, or at a mock gateway whose messages can be fetched over HTTP.",
        "Alternatively, designate a fixed test number whose delivered code is retrievable.",
        "Publish the retrieval URL as `E2E_SMS_MOCK_API` and the number as `E2E_TEST_PHONE`" +
          (str(cfg, "api-url", "") ? ` (config currently expects ${str(cfg, "api-url", "")}).` : "."),
      ],
      constraints: [
        "Config-driven and QA-only, exactly as for mail.",
        "Real customer numbers must never receive a test message.",
      ],
      verify: "Trigger one SMS OTP in QA and fetch it back from the published URL.",
    },
  }),
  "totp-generator": (_cfg, specDir) => ({
    // The helper is local; enrolling an account and holding its seed is human.
    scope: "mixed",
    localActions: [
      {
        kind: "helper",
        template: "support/totp.ts",
        path: `${specDir}/support/totp.ts`,
        why: "derive the current MFA code in-test rather than typing one by hand",
      },
    ],
    remote: {
      summary: "Provide a dedicated MFA-enrolled test account and its TOTP seed.",
      where: "the QA environment (account administration) + the environment of whoever runs the suite",
      changes: [
        "Enrol ONE dedicated test account in MFA and capture its TOTP secret at enrolment time.",
        "Export that secret as `E2E_TOTP_SECRET` wherever the suite runs — never commit it.",
      ],
      constraints: [
        "A dedicated test account only; never a real user's MFA seed.",
        "The seed is a credential: environment only, never a file in the repo.",
      ],
      verify: "Run the suite's MFA login once and confirm the derived code is accepted.",
    },
  }),
  "upload-fixtures": (_cfg, specDir, evidence) => {
    // Every accept= seen in the evidence becomes a file the agent creates.
    const types = new Set<string>();
    for (const e of evidence) {
      const m = /accepting (.+)$/.exec(e.why);
      if (!m?.[1] || m[1].startsWith("{")) continue;
      for (const t of m[1].split(",")) {
        const ext = t.trim().replace(/^\./, "").toLowerCase();
        if (/^[a-z0-9]{2,5}$/.test(ext)) types.add(ext);
      }
    }
    const dir = `${specDir}/fixtures/files`;
    return {
      scope: "local",
      localActions: [
        { kind: "mkdir", path: dir, why: "hold the committed upload fixtures" },
        {
          kind: "fixtures",
          dir,
          types: [...types].sort(),
          why: "one small, non-sensitive sample per accepted type",
        },
      ],
      remote: null,
    };
  },
  "download-capture": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      { kind: "mkdir", path: `${specDir}/.downloads`, why: "per-run download target" },
      { kind: "gitignore", entry: `${specDir}/.downloads/`, why: "downloads are run output, never source" },
    ],
    remote: null,
  }),
  "webhook-receiver": (cfg) => {
    const url = str(cfg, "url", "http://localhost:8090");
    return {
      scope: "mixed",
      localActions: [
        {
          kind: "shell",
          command: `docker run -d --name qalc-webhook -p ${new URL(url).port || "8090"}:8080 mendhak/http-https-echo`,
          why: "receive and echo the callback the system under test posts",
        },
      ],
      remote: {
        summary: "Allow the QA environment to reach the test webhook receiver.",
        where: "the backend QA deployment (egress/allowlist), if callbacks originate server-side",
        changes: [
          `Permit the QA backend to POST to the receiver URL (${url} by default), or host the receiver beside QA and publish its URL.`,
        ],
        constraints: ["QA only; never register this receiver against a shared or production integration."],
        verify: "Trigger the flow once and confirm the receiver logs the callback.",
      },
    };
  },
  "external-sandbox": () => ({
    scope: "remote",
    localActions: [],
    remote: {
      summary: "Provide sandbox tenants for the third-party integrations this app configures.",
      where: "the third-party providers + the environment of whoever runs the suite",
      changes: [
        "For each integration listed in the register, obtain a SANDBOX tenant from its owner.",
        "Export its credentials under the names published in `qa/data-requirements.md`.",
      ],
      constraints: [
        "Sandbox tenants only — never a production tenant of a third party.",
        "Credentials live in the environment, never in the repo.",
      ],
      verify: "Run that integration's connection test in QA and see it succeed.",
    },
  }),

  // -------------------------------------------------------------------------
  // Wave 7 recipes (G18, G26, G28, G33).
  // -------------------------------------------------------------------------
  "clock-control": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      {
        kind: "helper",
        template: "support/clock.ts",
        path: `${specDir}/support/clock.ts`,
        why: "let a spec set and advance the browser clock (page.clock)",
      },
    ],
    remote: null,
  }),
  "unique-value": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      {
        kind: "helper",
        template: "support/unique.ts",
        path: `${specDir}/support/unique.ts`,
        why: "run-unique values for everything a spec creates",
      },
    ],
    remote: null,
  }),
  "cleanup-teardown": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      {
        kind: "helper",
        template: "support/cleanup.ts",
        path: `${specDir}/support/cleanup.ts`,
        why: "delete what a test created, through the contract-stated cleanup call",
      },
    ],
    remote: null,
  }),
  // Local, but no built-in action: the change is one line in the QALC config,
  // which the setup agent (qa-setup-agent) makes from this record's steps.
  "timezone-locale-pin": () => ({ scope: "local", localActions: [], remote: null }),
  "captcha-test-keys": () => ({
    scope: "remote",
    localActions: [],
    remote: {
      summary:
        "Configure the captcha provider's published TEST keys in the QA deployment, so automated flows pass the " +
        "captcha without defeating it.",
      where: "the QA deployment's captcha configuration (site key + secret) — a QA-only config change",
      changes: [
        "Set the captcha site key and secret in the QA environment to the provider's published test keys " +
          "(reCAPTCHA, hCaptcha and Turnstile each publish an always-pass pair).",
        "Leave every other environment on its real keys.",
      ],
      constraints: [
        "Config-driven and QA-only: it must be impossible to ship the test keys to production.",
        "No application code change: the widget still renders and is still verified server-side.",
      ],
      verify: "Complete one captcha-protected flow in QA by hand and confirm the captcha passes without a challenge.",
    },
  }),
  "sso-idp-sandbox": (cfg) => ({
    scope: "remote",
    localActions: [],
    remote: {
      summary: "Provide a test realm/tenant of the identity provider and one dedicated SSO test user for automation.",
      where: "the identity provider the QA deployment trusts (test realm/tenant) + the environment of whoever runs the suite",
      changes: [
        "Create (or designate) a TEST realm/tenant the QA deployment accepts sign-ins from.",
        "Create one dedicated test user in it, with the roles the tested flows need.",
        `Export its credentials as \`${str(cfg, "user-env", "E2E_SSO_USER")}\` / \`${str(cfg, "password-env", "E2E_SSO_PASSWORD")}\` where the suite runs.`,
      ],
      constraints: [
        "A dedicated test identity only — never a real person's account.",
        "Credentials in the environment only, never in the repo.",
      ],
      verify: "Sign in to QA through the SSO flow with the test user by hand.",
    },
  }),
  "account-lockout-reset": (cfg) => ({
    scope: "remote",
    localActions: [],
    remote: {
      summary: "Make lockout / negative-login tests repeatable without locking a shared account.",
      where: "the QA environment (account administration or a QA-only unlock endpoint)",
      changes: [
        "Either expose a QA-only way to create a disposable account per run (a provisioner, decision 29),",
        "or designate one lockout-test account and a QA-only unlock endpoint the suite may call in teardown.",
        `Publish the account as \`${str(cfg, "user-env", "E2E_LOCKOUT_USER")}\` where the suite runs.`,
      ],
      constraints: [
        "QA-only; the unlock path must not exist in production.",
        "Shared role accounts are never used for lockout tests.",
      ],
      verify: "Lock the test account on purpose, run the unlock / re-provision, and sign in again.",
    },
  }),
  "rate-limit-exemption": (cfg, specDir) => ({
    // The local half is a one-line config change the setup agent makes
    // (`workers: 1`); the remote half is an allowlist entry in QA.
    scope: "mixed",
    localActions: [],
    remote: {
      summary: "Exempt the E2E test runner from the QA login rate limiter (or accept serial login-heavy runs).",
      where: "the QA deployment's rate-limit / WAF configuration",
      changes: [
        "Allowlist the IP (or a test header) of the machine that runs the E2E suite from the login rate limiter in QA.",
        `Until then QALC runs login-heavy projects with \`workers: 1\` in \`${str(cfg, "config-file", `${specDir}/playwright.config.ts`)}\`.`,
      ],
      constraints: ["QA-only; the limiter stays enabled for every other caller."],
      verify: "Run the suite with its normal worker count and confirm no 429 responses on login.",
    },
  }),
  "fake-microphone": (cfg, specDir) => {
    const clip = str(cfg, "clip", `${specDir}/fixtures/media/sample.wav`);
    return {
      scope: "local",
      localActions: [
        { kind: "mkdir", path: path.posix.dirname(clip), why: "hold the fake-capture audio clip" },
        {
          kind: "fixtures",
          dir: path.posix.dirname(clip),
          types: ["wav"],
          why: "a generated PCM tone the fake microphone plays (writes sample.wav)",
        },
        {
          kind: "helper",
          template: "support/media.ts",
          path: `${specDir}/support/media.ts`,
          why: "launch switches + permission grant for fake media, per spec file",
        },
      ],
      remote: null,
    };
  },
  "clipboard-permission": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      {
        kind: "helper",
        template: "support/clipboard.ts",
        path: `${specDir}/support/clipboard.ts`,
        why: "grant clipboard permissions per test and read what a copy control wrote",
      },
    ],
    remote: null,
  }),
  "print-dialog": (_cfg, specDir) => ({
    scope: "local",
    localActions: [
      {
        kind: "helper",
        template: "support/print.ts",
        path: `${specDir}/support/print.ts`,
        why: "replace window.print with a counter so a Print control is testable",
      },
    ],
    remote: null,
  }),
  "document-image-fixtures": (_cfg, specDir) => {
    const dir = `${specDir}/fixtures/documents`;
    return {
      scope: "mixed",
      localActions: [
        { kind: "mkdir", path: `${dir}/valid`, why: "specimens the app must accept" },
        { kind: "mkdir", path: `${dir}/invalid`, why: "specimens the app must reject" },
      ],
      remote: {
        summary: "Supply a valid and an invalid identity-document SPECIMEN for the document-upload tests.",
        where: `the app repository, under \`${dir}/valid/\` and \`${dir}/invalid/\``,
        changes: [
          "Add at least one document image the app must ACCEPT to `valid/` (an issuer specimen or a synthetic document).",
          "Add at least one it must REJECT (expired, blurred, wrong document type) to `invalid/`.",
        ],
        constraints: [
          "Never a real person's identity document — specimens or synthetic images only.",
          "Small files; they are committed fixtures.",
        ],
        verify: "Upload each by hand in QA and confirm the app accepts the valid one and rejects the invalid one.",
      },
    };
  },
  // Local: env names and the automation login fixture. Remote: the app's Karma
  // config must route the API prefix to the broker — an app change, by handover.
  "component-session-broker": () => ({
    scope: "mixed",
    localActions: [],
    remote: {
      summary: "Route the QA API prefix in Karma to QALC's local session broker, for component live tests.",
      where: "the app repository's Karma config used by the `qalc-staged` test configuration",
      changes: [
        "Add the `proxies` entry `ui:preflight --suite component` prints under `karma-proxy` (API prefix → http://127.0.0.1:<port>).",
      ],
      constraints: [
        "Test configuration only — the app's build and serve configuration are untouched.",
        "The broker runs only during `ui:karma-component-run --live`; with it stopped the entry routes nowhere.",
      ],
      verify: "`ui:preflight --suite component` reports `karma-proxy` pass, and `ui:session-broker --probe` prints PASS.",
    },
  }),
};

/** The scope split a recipe produces with the given config, or null for a recipe with none. */
export function recipeSplit(
  id: string,
  cfg: Cfg = {},
  specDir = "e2e/qalc",
  ev: SetupEvidence[] = [],
): { scope: SetupScope; localActions: LocalAction[]; remote: RemoteWork | null } | null {
  return SCOPE[id]?.(cfg, specDir, ev) ?? null;
}

// ---------------------------------------------------------------------------
// Executing the local half — this is the agent doing the work itself
// ---------------------------------------------------------------------------

/** Smallest valid file per type, so an upload fixture is real, not a stub. */
const FIXTURE_BYTES: Record<string, () => Buffer> = {
  pdf: () =>
    Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 99 99]>>endobj\n" +
        "trailer<</Root 1 0 R>>\n%%EOF\n",
      "latin1",
    ),
  png: () =>
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  jpg: () =>
    Buffer.from(
      "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
      "base64",
    ),
  csv: () => Buffer.from("name,email\nQALC Sample,qalc-sample@example.com\n", "utf8"),
  txt: () => Buffer.from("QALC sample fixture — safe to commit, contains no real data.\n", "utf8"),
  json: () => Buffer.from(`{"sample":"qalc","note":"fixture file — no real data"}\n`, "utf8"),
};
FIXTURE_BYTES["jpeg"] = FIXTURE_BYTES["jpg"]!;
// A one-second 440 Hz tone, 16 kHz mono 16-bit PCM, at low amplitude — what
// Chromium's `--use-file-for-fake-audio-capture` plays. Generated, so no real
// voice is ever committed.
FIXTURE_BYTES["wav"] = () => {
  const rate = 16000;
  const samples = rate;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++)
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 3000), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16); // PCM chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); // byte rate
  h.writeUInt16LE(2, 32); // block align
  h.writeUInt16LE(16, 34); // bits per sample
  h.write("data", 36, "ascii");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
};

export function runLocalActions(
  root: string,
  kitDir: string,
  rec: SetupRecord,
  exec: (command: string, cwd: string) => { code: number; output: string },
): LocalActionResult[] {
  const out: LocalActionResult[] = [];
  for (const action of rec.localActions) {
    try {
      switch (action.kind) {
        case "mkdir": {
          fs.mkdirSync(path.resolve(root, action.path), { recursive: true });
          out.push({ action, ok: true, detail: `created ${action.path}` });
          break;
        }
        case "helper": {
          const dest = path.resolve(root, action.path);
          if (fs.existsSync(dest)) {
            out.push({ action, ok: true, detail: `${action.path} already present — left as it is` });
            break;
          }
          const src = path.join(kitDir, "templates", action.template);
          if (!fs.existsSync(src)) {
            out.push({ action, ok: false, detail: `template missing: ${src}` });
            break;
          }
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
          out.push({ action, ok: true, detail: `wrote ${action.path}` });
          break;
        }
        case "fixtures": {
          const dir = path.resolve(root, action.dir);
          fs.mkdirSync(dir, { recursive: true });
          const made: string[] = [];
          const unsupported: string[] = [];
          for (const ext of action.types) {
            const gen = FIXTURE_BYTES[ext];
            if (!gen) {
              unsupported.push(ext);
              continue;
            }
            const file = path.join(dir, `sample.${ext}`);
            if (!fs.existsSync(file)) fs.writeFileSync(file, gen());
            made.push(`sample.${ext}`);
          }
          out.push({
            action,
            ok: true,
            detail:
              `${made.length ? `wrote ${made.join(", ")}` : "nothing to write"}` +
              (unsupported.length
                ? ` — a human must supply a real file for: ${unsupported.join(", ")} (no safe generator)`
                : ""),
          });
          break;
        }
        case "gitignore": {
          const gi = path.resolve(root, ".gitignore");
          const line = action.entry;
          const current = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
          if (current.split(/\r?\n/).some((l) => l.trim() === line))
            out.push({ action, ok: true, detail: `${line} already ignored` });
          else {
            fs.writeFileSync(gi, `${current}${current.endsWith("\n") || !current ? "" : "\n"}${line}\n`, "utf8");
            out.push({ action, ok: true, detail: `added ${line} to .gitignore` });
          }
          break;
        }
        case "shell": {
          const res = exec(action.command, root);
          out.push({
            action,
            ok: res.code === 0,
            detail:
              res.code === 0
                ? `ran: ${action.command}`
                : `failed (exit ${res.code}): ${action.command} — ${res.output.trim().split(/\r?\n/).slice(-2).join(" | ")}`,
          });
          break;
        }
      }
    } catch (err) {
      out.push({ action, ok: false, detail: `${action.kind} failed — ${(err as Error).message}` });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The handover — a prompt a human runs in another session
// ---------------------------------------------------------------------------

export function renderHandover(rec: SetupRecord, app: string, blockedTargets: string[]): string {
  const r = rec.remote;
  if (!r) return "";
  const L: string[] = [];
  L.push(`# Handover — ${rec.title}`);
  L.push("");
  L.push(
    `Generated by QALC for **${app}**. Paste this whole file as the opening prompt of a session ` +
      `in the repository that owns the change described below, then follow it through.`,
  );
  L.push("");
  L.push(`## What is needed, and why`);
  L.push("");
  L.push(r.summary);
  L.push("");
  L.push(
    `QALC's E2E automation cannot proceed past this point on its own: ${rec.need}. ` +
      `Everything that could be done locally has already been done — this is the part that ` +
      `requires access QALC does not have.`,
  );
  if (blockedTargets.length) {
    L.push("");
    L.push(`Currently blocked by this (${blockedTargets.length} test target(s)):`);
    L.push("");
    for (const t of blockedTargets) L.push(`- \`${t}\``);
  }
  L.push("");
  L.push(`## Where the change lands`);
  L.push("");
  L.push(r.where);
  L.push("");
  L.push(`## The change`);
  L.push("");
  for (const c of r.changes) L.push(`1. ${c}`);
  L.push("");
  L.push(`## Constraints — these are requirements, not preferences`);
  L.push("");
  for (const c of r.constraints) L.push(`- ${c}`);
  L.push("");
  L.push(`## How to prove it works`);
  L.push("");
  L.push(r.verify);
  L.push("");
  if (Object.keys(rec.provides).length) {
    L.push(`## What to hand back`);
    L.push("");
    L.push(`The values QALC needs in the environment where the suite runs:`);
    L.push("");
    for (const [k, v] of Object.entries(rec.provides))
      L.push(`- \`${k}\`${v ? ` — currently configured as \`${v}\`; correct it if the change lands elsewhere` : ""}`);
    L.push("");
  }
  L.push(`## Telling QALC it is done`);
  L.push("");
  L.push("```");
  L.push(`npm run ui:test-setup -- --config D:\\tools\\qalc\\qa-pipeline.config.yaml \\`);
  L.push(`    --app ${app} --decide ${rec.id}=approved --verify`);
  L.push("```");
  L.push("");
  L.push(
    `That re-probes the setup and flips it to \`active\`; the next QALC run then unblocks the ` +
      `targets above automatically. Nothing else needs to be reported back.`,
  );
  L.push("");
  L.push(`---`);
  L.push(`*Scope note: do not change how the application behaves — only how the test environment ` +
    `observes it. If the change cannot be made under the constraints above, say so and QALC will ` +
    `record these flows as non-covered with this as the named unblocking condition.*`);
  return L.join("\n");
}

export function writeHandover(dir: string, rec: SetupRecord, app: string, blocked: string[]): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${rec.id}.handover.md`);
  fs.writeFileSync(file, renderHandover(rec, app, blocked), "utf8");
  return file;
}

// ===========================================================================
// The catalogue as data (G36)
// ===========================================================================

/**
 * `contracts/test-setup-catalogue.json` — the closed list of setup items,
 * transcribed from the catalogue contract's §4 tables. The evaluator walks
 * EVERY item: one with a `recipe` is detected and stood up by that CATALOG
 * entry; one without is reported `unknown` — a gate question, never a silent
 * skip, because "we could not tell" and "not needed" are different answers.
 */
export interface CatalogueItem {
  id: string;
  /** Family letter A–H. */
  family: string;
  title: string;
  appliesTo: SetupSuite[];
  /** The contract's "when it is needed" cell, verbatim. */
  when: string;
  /** Predicates, in the contract's vocabulary; prose where no predicate exists yet. */
  detect: string[];
  scope: SetupScope;
  provides: string;
  status: "SHIPPED" | "PARTIAL" | "NEW";
  statusNote?: string;
  /** The CATALOG recipe id that answers this item, or null (→ `unknown`). */
  recipe: string | null;
  /** The recipe's default probe kind, or null (never `active`). */
  probe: "url" | "files" | "env" | "file-contains" | "spec" | null;
  note?: string;
}

export interface CatalogueFamily {
  id: string;
  name: string;
  /** Family default, or null when it is marked per row (family G). */
  appliesTo: SetupSuite[] | null;
  intro: string;
  notes: string[];
}

export interface SetupCatalogue {
  contract: "test-setup-catalogue";
  version: string;
  note?: string;
  families: CatalogueFamily[];
  items: CatalogueItem[];
}

const CATALOGUE_FILE = "test-setup-catalogue.json";

/**
 * Where the catalogue lives. The kit repo keeps it at `<qalc>/contracts/`;
 * an installed copy (`<app>/scripts/ui-graph/`) finds it beside the scripts
 * under `contracts/` or `templates/` when the installer vendors it there.
 * `QALC_SETUP_CATALOGUE` and an explicit path win.
 */
export function findCatalogueFile(explicit?: string | null): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicit ?? null,
    process.env.QALC_SETUP_CATALOGUE ?? null,
    path.resolve(here, "..", "..", "contracts", CATALOGUE_FILE),
    path.resolve(here, "contracts", CATALOGUE_FILE),
    path.resolve(here, "templates", CATALOGUE_FILE),
    path.resolve(here, "..", "contracts", CATALOGUE_FILE),
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return null;
}

/** Parse and shape-check a catalogue. Throws on a malformed file — a bad catalogue must not evaluate quietly. */
export function parseCatalogue(text: string, file = "<catalogue>"): SetupCatalogue {
  const raw = JSON.parse(text) as Partial<SetupCatalogue>;
  if (!raw || !Array.isArray(raw.items) || !Array.isArray(raw.families))
    throw new Error(`${file}: not a test-setup catalogue (needs families[] and items[])`);
  const seen = new Set<string>();
  for (const it of raw.items) {
    if (!it || typeof it.id !== "string" || !it.id) throw new Error(`${file}: an item has no id`);
    if (seen.has(it.id)) throw new Error(`${file}: duplicate item id ${it.id}`);
    seen.add(it.id);
    if (!Array.isArray(it.appliesTo) || !it.appliesTo.length) throw new Error(`${file}: ${it.id} has no appliesTo`);
    if (!Array.isArray(it.detect)) throw new Error(`${file}: ${it.id} has no detect[]`);
    if (it.recipe !== null && typeof it.recipe !== "string") throw new Error(`${file}: ${it.id} recipe must be a string or null`);
  }
  return raw as SetupCatalogue;
}

export function loadCatalogue(file?: string | null): { catalogue: SetupCatalogue; file: string } | null {
  const f = findCatalogueFile(file);
  if (!f) return null;
  return { catalogue: parseCatalogue(fs.readFileSync(f, "utf8"), f), file: f };
}

const cell = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

/**
 * Render the catalogue contract's §4 from the JSON (G36). The orchestrator
 * splices this into `contracts/test-setup-catalogue.md` in place of the
 * hand-written tables, so the document and the evaluator can never disagree.
 */
export function renderCatalogueMarkdown(cat: SetupCatalogue): string {
  const L: string[] = [];
  const withRecipe = cat.items.filter((i) => i.recipe).length;
  const recipes = new Set(cat.items.map((i) => i.recipe).filter(Boolean));
  L.push(`<!-- generated from contracts/test-setup-catalogue.json by renderCatalogueMarkdown() — edit the JSON, not this section -->`);
  L.push("");
  L.push(`## 4. The catalogue`);
  L.push("");
  L.push(
    `${cat.items.length} items in ${cat.families.length} families · ${withRecipe} answered by a recipe ` +
      `(${recipes.size} recipes) · ${cat.items.length - withRecipe} with no detector yet, reported \`unknown\` ` +
      `(a gate question, never a silent skip).`,
  );
  for (const fam of cat.families) {
    const items = cat.items.filter((i) => i.family === fam.id);
    L.push("");
    L.push(`### Family ${fam.id} — ${fam.name}`);
    L.push("");
    if (fam.intro) {
      L.push(fam.intro);
      L.push("");
    }
    L.push(
      `Default \`applies-to\`: ${fam.appliesTo ? fam.appliesTo.map((s) => `\`${s}\``).join(", ") : "marked per row"}.`,
    );
    L.push("");
    L.push(`| id | when it is needed (\`detect\`) | scope | provides | applies-to | recipe | probe | status |`);
    L.push(`|---|---|---|---|---|---|---|---|`);
    for (const it of items)
      L.push(
        `| \`${it.id}\` | ${cell(it.when)} | ${it.scope} | ${cell(it.provides)} | ` +
          `${it.appliesTo.join(", ")} | ${it.recipe ? `\`${it.recipe}\`` : "—"} | ${it.probe ?? "—"} | ` +
          `${it.status}${it.statusNote ? ` (${cell(it.statusNote)})` : ""}${it.note ? ` — ${cell(it.note)}` : ""} |`,
      );
    for (const n of fam.notes) {
      L.push("");
      L.push(`> ${n}`);
    }
  }
  L.push("");
  return L.join("\n");
}

// ===========================================================================
// Detection
// ===========================================================================

function targetsForElements(backlog: unknown, elementIds: Set<string>): string[] {
  if (!backlog || typeof backlog !== "object") return [];
  const targets = (backlog as { targets?: unknown }).targets;
  if (!Array.isArray(targets)) return [];
  const out: string[] = [];
  for (const t of targets) {
    if (!t || typeof t !== "object") continue;
    const rec = t as { id?: unknown; elements?: unknown };
    if (typeof rec.id !== "string" || !Array.isArray(rec.elements)) continue;
    const hit = rec.elements.some(
      (e) => e && typeof e === "object" && elementIds.has(String((e as { id?: unknown }).id)),
    );
    if (hit) out.push(rec.id);
  }
  return out;
}

export const NO_DETECTOR = "no detector — confirm whether needed";

/**
 * For an item with no detector: resolve whatever of its `detect` list IS
 * machine-readable (`dep:`, `file:`, `config:`, `hook~`, `text~`, `api~`,
 * `route~`, `validation~`) as HINTS for the human answering the question.
 * A hint never changes the verdict — the item stays `unknown`.
 */
function catalogueHints(
  item: CatalogueItem,
  els: ElementNode[],
  ctx: DetectContext,
  routes: string[],
): SetupEvidence[] {
  const out: SetupEvidence[] = [];
  const hint = (pred: string, why: string) =>
    out.push({ elementId: `hint:${pred}`, label: pred, component: "(catalogue hint)", routes: [], why: `hint only — ${why}` });
  for (const raw of item.detect) {
    const p = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^dep:(\S+)/.exec(p))) {
      const hits = depMatches(ctx, m[1]!);
      hint(`dep:${m[1]}`, hits.length ? `present: ${hits.map((h) => `${h}@${ctx.deps[h]}`).join(", ")}` : "absent from the manifest");
    } else if ((m = /^file:(\S+)/.exec(p)) && !m[1]!.includes("<")) {
      hint(`file:${m[1]}`, fileExists(ctx, m[1]!) ? "exists" : "does not exist");
    } else if ((m = /^config:([A-Za-z]+)$/.exec(p))) {
      const hits = configMatches(ctx, m[1]!);
      if (hits.length || ctx.scan) hint(`config:${m[1]}`, hits.length ? hits.join(", ") : "none found");
    } else if ((m = /^(hook|text|api|route|validation)~\/(.+)\/(\s.*)?$/.exec(p))) {
      let re: RegExp;
      try {
        re = new RegExp(m[2]!, "i");
      } catch {
        continue;
      }
      const kind = m[1]!;
      const matched: string[] =
        kind === "hook"
          ? hookMatches(ctx, re)
          : kind === "text"
            ? els.filter((e) => re.test(haystack(e))).map((e) => evidence(e, "").label)
                .concat(ctx.content.filter((r) => re.test(r.text)).map((r) => r.text))
            : kind === "api"
              ? ctx.apis.filter((a) => re.test(`${a.method} ${a.path}`)).map((a) => a.id)
              : kind === "route"
                ? routes.filter((r) => re.test(r))
                : els.filter((e) => e.validation.some((v) => re.test(v))).map((e) => evidence(e, "").label);
      const uniq = [...new Set(matched)];
      hint(
        `${kind}~/${m[2]}/`,
        uniq.length
          ? `${uniq.length} match(es), e.g. ${uniq.slice(0, 3).map((x) => `"${x}"`).join(", ")}${m[3] ? ` (also needs:${m[3]})` : ""}`
          : "no match in the graph",
      );
    }
  }
  return out;
}

/** A catalogue item's record when nothing can detect it: an `unknown` gate question. */
function unknownRecord(item: CatalogueItem, hints: SetupEvidence[], prior: SetupRecord | null): SetupRecord {
  // A human answer to the question (`--decide <id>=…`) survives re-evaluation.
  const decided = !!prior?.decidedAt && prior.status !== "detected" && prior.status !== "unknown";
  return {
    id: item.id,
    title: item.title,
    status: decided ? prior!.status : "unknown",
    need: NO_DETECTOR,
    evidence: [
      { elementId: `catalogue:${item.id}`, label: item.id, component: "(catalogue)", routes: [], why: NO_DETECTOR },
      ...hints,
    ].slice(0, 25),
    affectedTargets: [],
    provides: {},
    isolation: "",
    steps: [`Needed when: ${item.when}`, `Provides: ${item.provides}`],
    command: null,
    verify: null,
    helper: null,
    capability: item.provides,
    scope: item.scope,
    localActions: [],
    remote: null,
    handoverFile: prior?.handoverFile ?? null,
    localRunAt: prior?.localRunAt ?? null,
    localRunDetail: prior?.localRunDetail ?? null,
    decidedAt: prior?.decidedAt ?? null,
    decidedBy: prior?.decidedBy ?? null,
    notes: prior?.notes ?? null,
    verifiedAt: prior?.verifiedAt ?? null,
    verifyDetail: prior?.verifyDetail ?? null,
    catalogueIds: [item.id],
    family: item.family,
  };
}

/** One unit of evaluation: a recipe (answering 0..n catalogue rows) or a detector-less row. */
type Unit =
  | { kind: "recipe"; recipe: Recipe; items: CatalogueItem[] }
  | { kind: "unknown"; item: CatalogueItem };

function evaluationUnits(catalogue: SetupCatalogue | null): Unit[] {
  const byRecipe = new Map(CATALOG.map((r) => [r.id, r]));
  const units: Unit[] = [];
  const placed = new Map<string, Extract<Unit, { kind: "recipe" }>>();
  for (const item of catalogue?.items ?? []) {
    const recipe = item.recipe ? byRecipe.get(item.recipe) : undefined;
    if (!recipe) {
      // A `recipe` naming nothing in CATALOG is a data error; treat the row
      // honestly as undetectable rather than dropping it.
      units.push({ kind: "unknown", item });
      continue;
    }
    const existing = placed.get(recipe.id);
    if (existing) existing.items.push(item);
    else {
      const u = { kind: "recipe" as const, recipe, items: [item] };
      placed.set(recipe.id, u);
      units.push(u);
    }
  }
  // Recipes no catalogue row names (or no catalogue at all): still evaluated.
  for (const r of CATALOG) if (!placed.has(r.id)) units.push({ kind: "recipe", recipe: r, items: [] });
  return units;
}

export function detectSetups(
  graph: UiGraph,
  opts: {
    config?: Cfg;
    backlog?: unknown;
    specDir?: string;
    prior?: TestSetupRegistry | null;
    graphHash?: string | null;
    /** App root — `dep:` reads its package.json, `file:` resolves against it (T2.3). */
    root?: string;
    /** Only items whose `applies-to` includes this suite are evaluated. Absent: all. */
    suite?: SetupSuite;
    /**
     * Output dir holding `project-scan.json` and `qa/api-contracts/`
     * (default `<root>/ui-graph-out`).
     */
    outDir?: string;
    /**
     * The catalogue to walk. Absent: found and loaded (`findCatalogueFile`).
     * `null`: coded recipes only — the pre-G36 behaviour.
     */
    catalogue?: SetupCatalogue | null;
    /** Recorded as `catalogueSource` when `catalogue` is passed in. */
    catalogueSource?: string | null;
    /** The app's `api-auth` block, from its config entry (`parseApiAuth`). */
    apiAuth?: ApiAuth | { error: string } | null;
  } = {},
): TestSetupRegistry {
  const els = graph.nodes.filter((n): n is ElementNode => n.type === "element");
  const app = graph.nodes.find((n) => n.type === "app")?.label ?? "app";
  const specDir = (opts.specDir ?? "e2e/qalc").replace(/\/+$/, "");
  const cfgAll = (opts.config ?? {}) as Cfg;
  const priorById = new Map((opts.prior?.setups ?? []).map((s) => [s.id, s]));

  let catalogue: SetupCatalogue | null;
  let catalogueSource: string | null;
  if (opts.catalogue === undefined) {
    const loaded = loadCatalogue();
    catalogue = loaded?.catalogue ?? null;
    catalogueSource = loaded?.file ?? null;
  } else {
    catalogue = opts.catalogue;
    catalogueSource = opts.catalogue ? (opts.catalogueSource ?? "(in memory)") : null;
  }

  // Non-graph facts, read once (T2.3, G37). `root` comes from the caller; the
  // app node's own `root` is the fallback so a library caller need not pass it.
  const graphRoot = (graph.nodes.find((n) => n.type === "app") as { root?: string } | undefined)?.root;
  const root = opts.root ?? graphRoot ?? process.cwd();
  const outDir = opts.outDir ?? path.join(root, "ui-graph-out");
  const base = buildPredicateContext(root, hooksFromGraph(graph.nodes as { type: string; hooks?: unknown }[]), { outDir });
  const ctx: DetectContext = {
    ...base,
    content: graph.nodes.flatMap((n) => {
      if (n.type !== "component") return [];
      const rows = (n as { content?: { name: string | null }[] }).content ?? [];
      return rows.filter((r) => r.name).map((r) => ({ component: (n as { name: string }).name, text: r.name as string }));
    }),
    apis: graph.nodes
      .filter((n) => n.type === "api")
      .map((n) => ({ id: n.id, method: (n as { method: string }).method, path: (n as { pathTemplate: string }).pathTemplate })),
    contracts: readContractFacts(outDir),
    apiAuth: opts.apiAuth ?? null,
  };
  const routes = graph.nodes
    .filter((n) => n.type === "route")
    .map((n) => (n as { urlPath?: string }).urlPath ?? "")
    .filter(Boolean);

  const setups: SetupRecord[] = [];
  const verdicts: CatalogueVerdict[] = [];
  const verdict = (items: CatalogueItem[], record: string | null, v: CatalogueVerdict["verdict"], why: string) => {
    for (const it of items) verdicts.push({ id: it.id, family: it.family, record, verdict: v, evidence: why });
  };

  for (const unit of evaluationUnits(catalogue)) {
    if (unit.kind === "unknown") {
      const item = unit.item;
      const prior = priorById.get(item.id) ?? null;
      if (opts.suite && !item.appliesTo.includes(opts.suite)) {
        if (prior) setups.push(prior);
        verdict([item], prior ? item.id : null, "not-applicable", `not-required — suite ${opts.suite}`);
        continue;
      }
      setups.push(unknownRecord(item, catalogueHints(item, els, ctx, routes), prior));
      verdict([item], item.id, "unknown", NO_DETECTOR);
      continue;
    }

    const { recipe, items } = unit;
    // The catalogue is the authority on applies-to; the recipe's own field is
    // the fallback when no row names it.
    const appliesTo = items.length
      ? [...new Set(items.flatMap((i) => i.appliesTo))]
      : (recipe.appliesTo ?? (["automation"] as SetupSuite[]));
    const catalogueIds = items.map((i) => i.id);
    const family = items[0]?.family ?? null;
    const prior = priorById.get(recipe.id) ?? null;

    if (opts.suite && !appliesTo.includes(opts.suite)) {
      // Not evaluated for this suite — but the registry is shared by every
      // suite, so a prior decision about it (approved, active, skipped) is
      // carried forward untouched rather than erased by a unit run.
      if (prior) setups.push(prior);
      verdict(items, prior ? recipe.id : null, "not-applicable", `not-required — suite ${opts.suite}`);
      continue;
    }
    const ev = recipe.detect(els, ctx);
    if (!ev.length) {
      // Keep a decided record so history survives, but say it is not needed.
      if (prior && prior.status !== "detected" && prior.status !== "unknown")
        setups.push({ ...prior, status: "not-needed", evidence: [], affectedTargets: [], catalogueIds, family });
      verdict(items, prior ? recipe.id : null, "not-required", `recipe \`${recipe.id}\` found no evidence`);
      continue;
    }
    const recipeCfg = (cfgAll[recipe.id] as Cfg) ?? {};
    const built = recipe.build(recipeCfg, specDir);
    const split = SCOPE[recipe.id]?.(recipeCfg, specDir, ev) ?? {
      scope: "remote" as SetupScope,
      localActions: [],
      remote: null,
    };
    const ids = new Set(ev.map((e) => e.elementId));
    const record: SetupRecord = {
      id: recipe.id,
      title: recipe.title,
      // A human decision survives re-detection; everything else is re-derived.
      status:
        prior && prior.status !== "detected" && prior.status !== "not-needed" && prior.status !== "unknown"
          ? prior.status
          : "detected",
      need: built.need(ev.length),
      evidence: ev.slice(0, 25),
      affectedTargets: targetsForElements(opts.backlog, ids),
      provides: built.provides,
      isolation: recipe.isolation,
      steps: built.steps,
      command: built.command,
      verify: built.verify,
      helper: built.helper,
      capability: recipe.capability,
      scope: split.scope,
      localActions: split.localActions,
      remote: split.remote,
      handoverFile: prior?.handoverFile ?? null,
      localRunAt: prior?.localRunAt ?? null,
      localRunDetail: prior?.localRunDetail ?? null,
      decidedAt: prior?.decidedAt ?? null,
      decidedBy: prior?.decidedBy ?? null,
      notes: prior?.notes ?? null,
      verifiedAt: prior?.verifiedAt ?? null,
      verifyDetail: prior?.verifyDetail ?? null,
      catalogueIds,
      family,
    };
    setups.push(record);
    verdict(items, recipe.id, "required", `${ev.length} signal(s), e.g. ${ev[0]!.label} — ${ev[0]!.why}`);
  }

  return {
    app,
    generatedAt: new Date().toISOString(),
    graphHash: opts.graphHash ?? null,
    setups,
    ...(catalogue ? { catalogue: verdicts } : {}),
    catalogueSource,
  };
}

/** Find a record by its own id or by any catalogue id it answers. */
export function findSetup(reg: TestSetupRegistry, id: string): SetupRecord | undefined {
  return reg.setups.find((s) => s.id === id) ?? reg.setups.find((s) => (s.catalogueIds ?? []).includes(id));
}

// ===========================================================================
// Verification — reachability only; this script installs nothing
// ===========================================================================

/**
 * Prove an approved setup usable. `ok: null` means there is no probe for it —
 * the setup stays `approved` and is never reported `active` (F1: this used to
 * answer `ok: true`, so every probe-less setup went `active` unproven).
 */
export async function verifySetup(
  rec: SetupRecord,
  timeoutMs = 8000,
  root: string = process.cwd(),
): Promise<{ ok: boolean | null; detail: string }> {
  const probe = rec.verify;
  if (!probe) return { ok: null, detail: "no probe defined — stays approved; nothing has shown it works" };

  if ("files" in probe) {
    for (const f of probe.files) {
      const abs = path.resolve(root, f);
      if (!fs.existsSync(abs)) return { ok: false, detail: `${f} does not exist — expected ${probe.expect}` };
      if (fs.statSync(abs).isDirectory() && !fs.readdirSync(abs).some((n) => !n.startsWith(".")) && /fixtures/.test(f))
        return { ok: false, detail: `${f} is empty — expected ${probe.expect}` };
    }
    return { ok: true, detail: `present: ${probe.files.join(", ")}` };
  }

  if ("fileContains" in probe) {
    const abs = path.resolve(root, probe.fileContains);
    if (!fs.existsSync(abs)) return { ok: false, detail: `${probe.fileContains} does not exist — expected ${probe.expect}` };
    let re: RegExp;
    try {
      re = new RegExp(probe.pattern, "m");
    } catch {
      return { ok: false, detail: `probe pattern /${probe.pattern}/ is not a valid regex` };
    }
    return re.test(fs.readFileSync(abs, "utf8"))
      ? { ok: true, detail: `${probe.fileContains} matches /${probe.pattern}/` }
      : { ok: false, detail: `${probe.fileContains} does not match /${probe.pattern}/ — expected ${probe.expect}` };
  }

  if ("env" in probe) {
    for (const name of probe.env) {
      const v = (process.env[name] ?? "").trim();
      if (!v) return { ok: false, detail: `${name} is not set — expected ${probe.expect}` };
      if (probe.base32 && !/^[A-Z2-7]+=*$/i.test(v.replace(/\s+/g, "")))
        return { ok: false, detail: `${name} is set but is not base32 — expected ${probe.expect}` };
    }
    // Names only — a probe detail must never carry a secret's value.
    return { ok: true, detail: `set: ${probe.env.join(", ")}` };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(probe.url, { signal: ctrl.signal, redirect: "follow" });
    return res.ok
      ? { ok: true, detail: `HTTP ${res.status} from ${probe.url}` }
      : { ok: false, detail: `HTTP ${res.status} from ${probe.url} — expected ${probe.expect}` };
  } catch (err) {
    return { ok: false, detail: `${probe.url} unreachable — ${(err as Error).message}` };
  } finally {
    clearTimeout(timer);
  }
}

/** Human-readable form of a probe, for the register. */
function describeProbe(p: SetupProbe): string {
  if ("files" in p) return `files present: ${p.files.map((f) => `\`${f}\``).join(", ")} → ${p.expect}`;
  if ("env" in p) return `env set: ${p.env.map((e) => `\`${e}\``).join(", ")} → ${p.expect}`;
  if ("fileContains" in p) return `\`${p.fileContains}\` matches \`/${p.pattern}/\` → ${p.expect}`;
  return `GET \`${p.url}\` → ${p.expect}`;
}

/** Env every `active` setup contributes to the test run (values, not secrets). */
export function activeEnv(reg: TestSetupRegistry): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of reg.setups)
    if (s.status === "active") for (const [k, v] of Object.entries(s.provides)) if (v) out[k] = v;
  return out;
}

// ===========================================================================
// Emission
// ===========================================================================

const STATUS_NOTE: Record<SetupStatus, string> = {
  detected: "awaiting your decision at the test-setup gate",
  approved: "approved — not yet proved reachable",
  active: "approved and verified — tests may rely on it",
  skipped: "declined for now — dependent targets are skipped, not silently failed",
  failed: "approved but the probe failed — dependent targets are skipped",
  "not-needed": "no longer detected in the graph",
  unknown: "no detector — a question for the gate: is it needed?",
};

export function writeRegistry(outDir: string, reg: TestSetupRegistry): { json: string; md: string } {
  const qaDir = path.join(outDir, "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  const jsonPath = path.join(qaDir, "test-setup.json");
  fs.writeFileSync(jsonPath, JSON.stringify(reg, null, 2), "utf8");

  const L: string[] = [];
  L.push(`# Test setup register — ${reg.app}\n`);
  L.push(
    `Generated ${reg.generatedAt}${reg.graphHash ? ` · graph \`${reg.graphHash.slice(0, 12)}\`` : ""}.\n`,
  );
  L.push(
    `Out-of-band infrastructure the E2E tests need, derived from the UI graph. **Nothing here is ` +
      `installed automatically** — each setup is approved individually at the pipeline's ` +
      `\`test-setup\` gate, and every recipe is designed to leave your existing environment ` +
      `untouched. A setup you skip is not a silent hole: the targets that needed it are skipped ` +
      `with that reason in the run report.\n`,
  );

  // Detector-less catalogue items still undecided are QUESTIONS, not setups:
  // they get their own compact table rather than a full section each.
  const questions = reg.setups.filter((s) => s.status === "unknown");
  const detected = reg.setups.filter((s) => s.status !== "unknown");
  const appendCatalogue = () => {
    if (questions.length) {
      L.push(`## Unknown — questions for the gate (${questions.length})\n`);
      L.push(
        `No detector exists for these catalogue items, so QALC cannot tell whether this app needs them. ` +
          `Answer each: \`--decide <id>=not-needed\` (with \`--notes\` saying why), or \`=approved\` / \`=skipped\`.\n`,
      );
      L.push(`| item | family | scope | needed when | hints |`);
      L.push(`|---|---|---|---|---|`);
      for (const s of questions) {
        const hints = s.evidence.filter((e) => e.elementId.startsWith("hint:")).map((e) => `${e.label}: ${e.why.replace(/^hint only — /, "")}`);
        L.push(
          `| **${s.title}** (\`${s.id}\`) | ${s.family ?? "—"} | ${s.scope} | ${(s.steps[0] ?? "").replace(/^Needed when: /, "").replace(/\|/g, "\\|")} | ` +
            `${hints.length ? hints.join("<br>").replace(/\|/g, "\\|") : "—"} |`,
        );
      }
      L.push("");
    }
    if (reg.catalogue?.length) {
      const n = (v: CatalogueVerdict["verdict"]) => reg.catalogue!.filter((c) => c.verdict === v).length;
      L.push(`## Catalogue — every item considered (${reg.catalogue.length})\n`);
      L.push(
        `required ${n("required")} · not-required ${n("not-required")} · unknown ${n("unknown")} · ` +
          `not applicable to this suite ${n("not-applicable")}${reg.catalogueSource ? ` — from \`${path.basename(reg.catalogueSource)}\`` : ""}.\n`,
      );
      L.push(`| item | family | verdict | record | evidence |`);
      L.push(`|---|---|---|---|---|`);
      for (const c of reg.catalogue)
        L.push(`| \`${c.id}\` | ${c.family} | ${c.verdict} | ${c.record ? `\`${c.record}\`` : "—"} | ${c.evidence.replace(/\|/g, "\\|")} |`);
      L.push("");
    } else if (reg.catalogueSource === null) {
      L.push(`> The catalogue JSON was not found — only the coded recipes were evaluated; detector-less items are not listed.\n`);
    }
  };

  if (!detected.length) {
    L.push(`## Nothing required\n`);
    L.push(
      questions.length
        ? `No out-of-band dependency was detected by any recipe. ${questions.length} catalogue item(s) have no ` +
            `detector and are listed below as questions — until each is answered, "nothing required" is not proven.\n`
        : `No out-of-band dependency was detected for this app. Tests need only the app itself.\n`,
    );
    appendCatalogue();
    const mdEmpty = path.join(qaDir, "TEST-SETUP.md");
    fs.writeFileSync(mdEmpty, L.join("\n"), "utf8");
    return { json: jsonPath, md: mdEmpty };
  }

  L.push(`## Summary\n`);
  L.push(`| setup | status | needed by | provides |`);
  L.push(`|---|---|---|---|`);
  for (const s of detected)
    L.push(
      `| **${s.title}** (\`${s.id}\`) | \`${s.status}\` — ${STATUS_NOTE[s.status]} | ` +
        `${s.evidence.length} control(s)${s.affectedTargets.length ? `, ${s.affectedTargets.length} target(s)` : ""} | ` +
        `${Object.keys(s.provides).length ? Object.keys(s.provides).map((k) => `\`${k}\``).join(", ") : "—"} |`,
    );
  L.push("");

  for (const s of detected) {
    if (s.status === "not-needed") continue;
    L.push(`## ${s.title}\n`);
    L.push(`- **id**: \`${s.id}\` · **status**: \`${s.status}\` — ${STATUS_NOTE[s.status]}`);
    L.push(`- **why**: ${s.need}`);
    L.push(`- **gives tests**: ${s.capability}`);
    L.push(`- **isolation**: ${s.isolation}`);
    if (s.decidedAt) L.push(`- **decided**: ${s.status} by ${s.decidedBy ?? "?"} at ${s.decidedAt}${s.notes ? ` — ${s.notes}` : ""}`);
    if (s.verifiedAt) L.push(`- **last probe**: ${s.verifyDetail ?? "?"} (${s.verifiedAt})`);
    if (s.affectedTargets.length)
      L.push(`- **targets that need it**: ${s.affectedTargets.map((t) => `\`${t}\``).join(", ")}`);
    L.push("");
    L.push(`**Set up**`);
    L.push("");
    for (const step of s.steps) L.push(step.startsWith("    ") ? `${step}` : `1. ${step}`);
    L.push("");
    if (Object.keys(s.provides).length) {
      L.push(`**Environment it contributes to the test run** (injected for the run only):`);
      L.push("");
      for (const [k, v] of Object.entries(s.provides)) L.push(`- \`${k}\`${v ? ` = \`${v}\`` : " — value not configured yet"}`);
      L.push("");
    }
    L.push(
      s.verify
        ? `**Verified by**: ${describeProbe(s.verify)}\n`
        : `**Verified by**: nothing — no probe exists, so this can reach \`approved\` but never \`active\`.\n`,
    );
    if (s.helper) L.push(`**Test helper**: \`${s.helper.path}\` (written on approval)\n`);
    L.push(`**Evidence** — the controls that make this necessary:`);
    L.push("");
    L.push(`| control | component | routes | why |`);
    L.push(`|---|---|---|---|`);
    for (const e of s.evidence.slice(0, 12))
      L.push(`| ${e.label} | ${e.component} | ${e.routes.join(", ") || "—"} | ${e.why} |`);
    if (s.evidence.length > 12) L.push(`| … +${s.evidence.length - 12} more | | | |`);
    L.push("");
  }

  appendCatalogue();
  const mdPath = path.join(qaDir, "TEST-SETUP.md");
  fs.writeFileSync(mdPath, L.join("\n"), "utf8");
  return { json: jsonPath, md: mdPath };
}

export function readRegistry(outDir: string): TestSetupRegistry | null {
  const p = path.join(outDir, "qa", "test-setup.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as TestSetupRegistry;
  } catch {
    return null;
  }
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function argAll(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1] as string);
  });
  return out;
}
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url.toLowerCase() === pathToFileURL(path.resolve(entry)).href.toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void (async () => {
    const root = path.resolve(arg("root", null) ?? process.cwd());
    const outDir = path.resolve(root, arg("out", null) ?? "ui-graph-out");
    const json = process.argv.includes("--json");
    const decisions = argAll("decide");
    const doVerify = process.argv.includes("--verify");
    const notes = arg("notes", null);

    const graphPath = path.join(outDir, "ui-graph.json");
    if (!fs.existsSync(graphPath)) {
      console.error(`[test-setup] no graph at ${graphPath} — run ui:graph first`);
      process.exit(1);
    }

    // Config: test-setup block + spec-dir, via preflight's single YAML parser.
    let cfgBlock: Cfg = {};
    let specDir = "e2e/qalc";
    let apiAuth: ApiAuth | { error: string } | null = null;
    const configPath = arg("config", null);
    if (configPath && fs.existsSync(configPath)) {
      const pf = await import("./preflight.js");
      const parsed = pf.parseYamlFile(configPath);
      const top = parsed as Record<string, unknown>;
      if (top && typeof top === "object" && top["test-setup"] && typeof top["test-setup"] === "object")
        cfgBlock = top["test-setup"] as Cfg;
      const appNode = pf.appNodeOf(parsed, arg("app", null)) as Record<string, unknown> | null;
      if (appNode && typeof appNode["spec-dir"] === "string") specDir = appNode["spec-dir"] as string;
      if (appNode) apiAuth = parseApiAuth(appNode);
    }

    const raw = fs.readFileSync(graphPath);
    const graph: UiGraph = JSON.parse(raw.toString("utf8"));
    const backlogPath = path.join(outDir, "qa", "qa-backlog.json");
    const backlog = fs.existsSync(backlogPath)
      ? (JSON.parse(fs.readFileSync(backlogPath, "utf8")) as unknown)
      : null;

    let reg = detectSetups(graph, {
      config: cfgBlock,
      apiAuth,
      backlog,
      specDir,
      root,
      outDir,
      prior: readRegistry(outDir),
      graphHash: graphContentHash(raw),
      ...((): { catalogue?: SetupCatalogue | null; catalogueSource?: string | null } => {
        const explicit = arg("catalogue", null);
        if (!explicit) return {};
        const loaded = loadCatalogue(path.resolve(explicit));
        if (!loaded) throw new Error(`--catalogue ${explicit}: file not found`);
        return { catalogue: loaded.catalogue, catalogueSource: loaded.file };
      })(),
      suite: ((): SetupSuite | undefined => {
        const s = arg("suite", null);
        if (s === null) return undefined;
        if (s === "unit" || s === "component" || s === "automation") return s;
        throw new Error(`--suite ${s} is not a suite (unit | component | automation)`);
      })(),
    });

    // --decide <id>=<status>
    for (const d of decisions) {
      const [id, status] = d.split("=");
      const rec = id ? findSetup(reg, id) : undefined;
      if (!rec) {
        console.error(`[test-setup] unknown setup id "${id}"`);
        process.exit(2);
      }
      rec.status = (status as SetupStatus) ?? "detected";
      rec.decidedAt = new Date().toISOString();
      rec.decidedBy = "human";
      if (notes) rec.notes = notes;
    }

    // --do <id>: the agent performs this setup's LOCAL half itself. Runs only
    // when asked — the pipeline asks only after a human approved it.
    const doIds = argAll("do");
    for (const id of doIds) {
      const rec = findSetup(reg, id);
      if (!rec) {
        console.error(`[test-setup] unknown setup id "${id}"`);
        process.exit(2);
      }
      if (!rec.localActions.length) {
        rec.localRunAt = new Date().toISOString();
        rec.localRunDetail =
          rec.scope === "remote"
            ? "nothing to do locally — this setup is remote work"
            : "no built-in local action — dispatch qa-setup-agent with this record's steps";
        continue;
      }
      // Templates sit beside src/ in the kit repo, and beside the script
      // itself in an installed copy (`<app>/scripts/ui-graph/templates/`).
      const here = path.dirname(fileURLToPath(import.meta.url));
      const kitDir = fs.existsSync(path.join(here, "templates"))
        ? here
        : path.resolve(here, "..");
      const results = runLocalActions(root, kitDir, rec, (command, cwd) => {
        const proc = spawnSync(command, { cwd, shell: true, encoding: "utf8", timeout: 180_000 });
        return { code: proc.status ?? 1, output: `${proc.stdout ?? ""}${proc.stderr ?? ""}` };
      });
      rec.localRunAt = new Date().toISOString();
      rec.localRunDetail = results.map((r) => `${r.ok ? "ok" : "FAILED"}: ${r.detail}`).join("; ");
      if (!json) for (const r of results) console.log(`[test-setup]   ${r.ok ? "ok " : "ERR"} ${r.detail}`);
    }

    // --handover <id>: write the prompt a human takes to another session.
    const handoverDir = arg("handover-dir", null);
    for (const id of argAll("handover")) {
      const rec = findSetup(reg, id);
      if (!rec?.remote) continue;
      const dir = handoverDir ? path.resolve(handoverDir) : path.join(outDir, "qa", "handover");
      rec.handoverFile = writeHandover(dir, rec, reg.app, rec.affectedTargets);
      if (!json) console.log(`[test-setup] handover written: ${rec.handoverFile}`);
    }

    if (doVerify)
      for (const rec of reg.setups) {
        if (rec.status !== "approved" && rec.status !== "active" && rec.status !== "failed") continue;
        const v = await verifySetup(rec, 8000, root);
        rec.verifiedAt = new Date().toISOString();
        rec.verifyDetail = v.detail;
        rec.status = v.ok === null ? "approved" : v.ok ? "active" : "failed";
      }

    const out = writeRegistry(outDir, reg);
    const pending = reg.setups.filter((s) => s.status === "detected");
    const unknown = reg.setups.filter((s) => s.status === "unknown");
    const failed = reg.setups.filter((s) => s.status === "failed");

    if (json) {
      console.log(
        JSON.stringify({
          registry: reg,
          env: activeEnv(reg),
          pending: pending.map((p) => p.id),
          unknown: unknown.map((u) => u.id),
          local: reg.setups.filter((s) => s.localActions.length && s.status !== "active").map((s) => s.id),
          remote: reg.setups.filter((s) => s.remote && s.status !== "active").map((s) => s.id),
        }),
      );
    } else {
      for (const s of reg.setups)
        if (s.status !== "not-needed" && s.status !== "unknown")
          console.log(`[test-setup] ${s.status.padEnd(10)} ${s.id} — ${s.need}`);
      if (unknown.length)
        console.log(`[test-setup] unknown    ${unknown.length} item(s) with no detector — gate questions: ${unknown.map((u) => u.id).join(", ")}`);
      if (reg.catalogueSource === null)
        console.log(`[test-setup] catalogue JSON not found — coded recipes only (pass --catalogue <path>)`);
      if (!reg.setups.some((s) => s.status !== "unknown" && s.status !== "not-needed"))
        console.log(`[test-setup] nothing required — tests need only the app itself`);
      console.log(`[test-setup] wrote ${path.relative(root, out.md)}`);
      if (pending.length)
        console.log(`[test-setup] ${pending.length} awaiting approval — decided at the pipeline's test-setup gate`);
    }
    process.exit(failed.length ? 1 : 0);
  })();
}
