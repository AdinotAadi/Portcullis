/**
 * Promotion rule for an existing destination (module-packet §6).
 *
 * A promoted QALC test may be replaced only by a maintenance amendment of the
 * SAME packet. Anything else — a foreign or human file, the same revision, a
 * downgrade — still needs `--force`.
 *
 *   - unit (and automation) headers carry `spec-version`: the staged file must
 *     carry a higher one.
 *   - component headers name the packet as `spec:` and carry no
 *     `spec-version`: the staged file must name a different `packet-hash`, the
 *     packet revision it was redesigned against.
 *
 * Reads only the provenance headers of the two files. Library use — importing
 * this module has no side effects.
 */

import { parseProvenance } from "./spec-guard.js";

export function maintenanceReplaceAllowed(
  stagedSource: string,
  destSource: string,
): { ok: boolean; reason: string } {
  const s = parseProvenance(stagedSource);
  const d = parseProvenance(destSource);
  if (!s.hasProvenance || !s.packet) return { ok: false, reason: "the staged file has no qalc-provenance header" };
  if (!d.hasProvenance || !d.packet)
    return { ok: false, reason: "the existing file has no qalc-provenance header — not a QALC test" };
  if (s.packet !== d.packet)
    return { ok: false, reason: `packet mismatch: staged \`${s.packet}\` vs existing \`${d.packet}\`` };
  if (s.specVersion === null || d.specVersion === null) {
    if (!s.packetHash) return { ok: false, reason: "the staged file's provenance names no packet-hash" };
    // Two hashes are comparable only under one definition: a header that
    // differs only by `packet-hash-version` is a re-stamp, not an amendment.
    if ((s.packetHashVersion ?? 1) !== (d.packetHashVersion ?? 1))
      return {
        ok: false,
        reason:
          `staged and existing headers use different packet-hash-version (${s.packetHashVersion ?? 1} vs ${d.packetHashVersion ?? 1}) — ` +
          `migrate the existing file with ui:rehash first, so the two hashes can be compared`,
      };
    if (s.packetHash === d.packetHash)
      return {
        ok: false,
        reason: `staged and existing name the same packet-hash ${s.packetHash.slice(0, 12)}… — not a maintenance amendment`,
      };
    return {
      ok: true,
      reason: `maintenance amendment: packet-hash ${(d.packetHash ?? "none").slice(0, 12)}… → ${s.packetHash.slice(0, 12)}…`,
    };
  }
  if (s.specVersion <= d.specVersion)
    return { ok: false, reason: `staged spec-version ${s.specVersion} is not higher than the existing ${d.specVersion}` };
  return { ok: true, reason: `maintenance amendment: spec-version ${d.specVersion} → ${s.specVersion}` };
}
