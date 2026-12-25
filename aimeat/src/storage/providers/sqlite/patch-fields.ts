/**
 * @file src/storage/providers/sqlite/patch-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fields an update names. An update method here reads the row, merges the patch and
 *   writes every column, so a field sent as undefined emptied its column, and the PostgreSQL provider
 *   keeps it. Undefined keeps the stored value on both; null clears it.
 * @structure namedFields(updates)
 * @usage const updated = { ...existing, ...namedFields(updates) };
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58, coherence remark 4).
 */

/** The patch without the fields that are undefined. */
export function namedFields<T extends object>(updates: T): T {
  return Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined)) as T;
}
