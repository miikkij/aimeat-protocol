/**
 * @file src/services/quota/overage-units.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a write past a byte quota pays for, for every quota that is billed: a person's
 *   memory (a unit is 1 MB), a person's files and an app's own space (a unit is 1 GB).
 *
 *   A WRITE PAYS FOR WHAT IT ADDS PAST THE QUOTA, AND FOR NOTHING THAT IS THERE ALREADY (Jouni,
 *   2026-12-22). The price is per unit started, so a write pays for the units it starts: the first
 *   write past the quota starts one, the next ones cost nothing until that unit is full, and all the
 *   writes together never pay more than the price of what lies past the quota. A write that adds
 *   nothing pays nothing. Until 2026-12-22 every write past the quota paid the whole excess again.
 *
 *   Room that a deletion makes is not paid back, and what is written into it later starts its unit again.
 * @structure startedUnits(excessBefore, excessAfter, unitBytes)
 * @usage const units = startedUnits(currentBytes - quotaBytes, projectedBytes - quotaBytes, MB);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, FY2 item 3).
 */

/** The billing units a write starts. Each excess is the bytes past the quota; one at or under the quota is 0 or less. */
export function startedUnits(excessBefore: number, excessAfter: number, unitBytes: number): number {
  const units = (excess: number): number => Math.ceil(Math.max(0, excess) / unitBytes);
  return Math.max(0, units(excessAfter) - units(excessBefore));
}
