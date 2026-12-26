/**
 * QALC test-support: read an emailed OTP / verification code from MailHog.
 *
 * Written into the app's QALC spec dir when the `email-capture` setup is
 * approved. Tests import it instead of guessing a code or hardcoding a bypass:
 *
 *   import { waitForCode } from "../support/mailbox";
 *   const code = await waitForCode({ to: email });
 *
 * Requires `E2E_MAILHOG_API` in the environment — the pipeline injects it for
 * the run when the setup is `active`. It is a test-only inbox: nothing here
 * touches a real mail path.
 */

const API = (process.env.E2E_MAILHOG_API ?? "http://localhost:8025").replace(/\/$/, "");

export interface MailMessage {
  id: string;
  to: string[];
  from: string;
  subject: string;
  body: string;
  createdAt: string;
}

interface MailHogItem {
  ID: string;
  Created: string;
  Content?: { Headers?: Record<string, string[]>; Body?: string };
  Raw?: { From?: string; To?: string[] };
}

function decodeQuotedPrintable(s: string): string {
  return s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function toMessage(item: MailHogItem): MailMessage {
  const headers = item.Content?.Headers ?? {};
  return {
    id: item.ID,
    to: item.Raw?.To ?? headers["To"] ?? [],
    from: item.Raw?.From ?? headers["From"]?.[0] ?? "",
    subject: headers["Subject"]?.[0] ?? "",
    body: decodeQuotedPrintable(item.Content?.Body ?? ""),
    createdAt: item.Created,
  };
}

/** Every message currently in the test inbox, newest first. */
export async function listMessages(): Promise<MailMessage[]> {
  const res = await fetch(`${API}/api/v2/messages?limit=100`);
  if (!res.ok) throw new Error(`MailHog API ${res.status} at ${API} — is the email-capture setup running?`);
  const data = (await res.json()) as { items?: MailHogItem[] };
  return (data.items ?? []).map(toMessage);
}

/** Delete everything. Call in `beforeEach` so a run never reads a stale code. */
export async function clearInbox(): Promise<void> {
  const res = await fetch(`${API}/api/v1/messages`, { method: "DELETE" });
  if (!res.ok) throw new Error(`MailHog clear failed: HTTP ${res.status}`);
}

export interface WaitOptions {
  /** recipient to match (substring, case-insensitive) */
  to?: string;
  /** subject to match (substring, case-insensitive) */
  subject?: string;
  /** the code shape to extract — default: 4-8 consecutive digits */
  pattern?: RegExp;
  timeoutMs?: number;
  pollMs?: number;
}

/** Wait for a matching message and return it. */
export async function waitForMessage(opts: WaitOptions = {}): Promise<MailMessage> {
  const { to, subject, timeoutMs = 30_000, pollMs = 1000 } = opts;
  const deadline = Date.now() + timeoutMs;
  let lastCount = -1;
  for (;;) {
    const messages = await listMessages();
    lastCount = messages.length;
    const hit = messages.find(
      (m) =>
        (!to || m.to.some((addr) => addr.toLowerCase().includes(to.toLowerCase()))) &&
        (!subject || m.subject.toLowerCase().includes(subject.toLowerCase())),
    );
    if (hit) return hit;
    if (Date.now() > deadline)
      throw new Error(
        `no email matching ${JSON.stringify({ to, subject })} within ${timeoutMs}ms ` +
          `(${lastCount} message(s) in the test inbox) — the app may not be pointed at MailHog`,
      );
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** Wait for a matching message and return the code inside it. */
export async function waitForCode(opts: WaitOptions = {}): Promise<string> {
  const pattern = opts.pattern ?? /\b(\d{4,8})\b/;
  const message = await waitForMessage(opts);
  const m = pattern.exec(message.body) ?? pattern.exec(message.subject);
  if (!m?.[1])
    throw new Error(
      `email "${message.subject}" contained no code matching ${pattern} — ` +
        `pass a custom \`pattern\` if this app formats codes differently`,
    );
  return m[1];
}
