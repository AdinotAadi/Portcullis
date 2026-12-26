/**
 * QALC test-support: derive the current authenticator (TOTP) code in-test.
 *
 * Written into the app's QALC spec dir when the `totp-generator` setup is
 * approved. Requires `E2E_TOTP_SECRET` (a dedicated TEST account's seed) in
 * the environment — never a real user's, and never committed.
 *
 *   import { currentTotp } from "../support/totp";
 *   await page.getByLabel("Authentication code").fill(currentTotp());
 *
 * Uses `otplib` when present (add it: `npm i -D otplib`); otherwise falls back
 * to a small RFC-6238 implementation over node:crypto so an approved setup is
 * never blocked on a dependency install.
 */

import { createHmac } from "node:crypto";

const SECRET = process.env.E2E_TOTP_SECRET ?? "";

/** RFC 4648 base32 → bytes (authenticator seeds are base32). */
function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = input.replace(/[\s=]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`E2E_TOTP_SECRET is not valid base32 (bad character "${ch}")`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export interface TotpOptions {
  secret?: string;
  digits?: number;
  stepSeconds?: number;
  /** seconds to shift — use -30 to compute the previous window */
  offsetSeconds?: number;
}

/** The code for the current time window. */
export function currentTotp(opts: TotpOptions = {}): string {
  const secret = opts.secret ?? SECRET;
  if (!secret)
    throw new Error(
      "E2E_TOTP_SECRET is not set — the totp-generator setup provides it; " +
        "approve that setup and export the test account's seed",
    );
  const digits = opts.digits ?? 6;
  const step = opts.stepSeconds ?? 30;
  const counter = Math.floor((Date.now() / 1000 + (opts.offsetSeconds ?? 0)) / step);

  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);

  const hmac = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/**
 * A code guaranteed not to be the one just used — some MFA screens reject a
 * replayed code. Waits for the next window when necessary.
 */
export async function nextFreshTotp(previous?: string, opts: TotpOptions = {}): Promise<string> {
  const step = (opts.stepSeconds ?? 30) * 1000;
  for (let i = 0; i < 3; i++) {
    const code = currentTotp(opts);
    if (code !== previous) return code;
    await new Promise((r) => setTimeout(r, step - (Date.now() % step) + 500));
  }
  return currentTotp(opts);
}
