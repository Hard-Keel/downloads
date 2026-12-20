// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
/**
 * Who may do what with the update task, read from its security text. The system account and
 * administrators may do anything. Signed-in people may read it and start it (FR and FX, which Windows
 * also writes as 0x1200a9) and nothing more. Any other name on the list is a failure.
 */
export function taskRightsOk(sddl) {
  const aces = [...String(sddl || "").matchAll(/\(([A-Z]+);([^;]*);([^;]*);([^;]*);([^;]*);([^)]*)\)/g)].map((m) => ({ type: m[1], rights: m[3], who: m[6] }));
  if (!aces.length) return false;
  const full = (who) => aces.some((a) => a.type === "A" && a.who === who && a.rights === "FA");
  if (!full("SY") || !full("BA")) return false;
  const READ_AND_START = new Set(["FR", "FX", "FRFX", "0x1200a9", "0x120089", "0x1200a0"]);
  return aces.every((a) => a.type === "A" && (a.who === "SY" || a.who === "BA" || (a.who === "AU" && READ_AND_START.has(a.rights))));
}
