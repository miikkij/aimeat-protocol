/**
 * @file src/storage/memory-totals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a principal's kept memory totals count (storage.getMemoryTotals; codebase
 *   analysis 2026-11-03, item C3), in one place for both providers and for services/memory/ceilings.ts.
 *
 *   The totals are kept by the database itself, by triggers on the memory table: PostgreSQL migration
 *   0125_memory_totals.sql and SQLite schema-memory-totals.ts. A trigger sees every statement that
 *   changes a row, the bin, the archive, the TTL sweep and the owner cascade included, in the same
 *   transaction, so the totals cannot drift from the rows the way a count kept by each caller would.
 *
 *   `keys` is what countMemory([owner], { excludePrefixes: MEMORY_COUNT_EXCLUDED_PREFIXES }) answers:
 *   rows not in the bin, not archived, outside the excluded prefixes. `bytes` is what sumMemoryBytes
 *   answers: the size of every row not archived, a row in the bin included. Archived memory takes no
 *   space of the memory quota; archivedMemoryBytes counts it for a limit of its own.
 *
 *   The PostgreSQL migration names these prefixes as literals, because a migration file never changes
 *   once it is on main; test/unit/memory-totals.test.ts holds the two lists equal. A new prefix is a new
 *   migration that replaces the key share function and counts again (0172 is the current one).
 * @structure MEMORY_COUNT_EXCLUDED_PREFIXES
 * @usage import { MEMORY_COUNT_EXCLUDED_PREFIXES } from '../storage/memory-totals.js';
 * @version-history
 *   2026-12-26 — SQLite counts no bytes for an archived row either (Jouni, 2026-12-26).
 *   2026-12-22 — `notif.` is left out of the key count (security review portion 32, F-a68aeef88b,
 *     F-fff3296da0, F-cb455e921e).
 *   2026-11-04 — Initial (codebase analysis 2026-11-03, item C3).
 */

/**
 * Key prefixes the node writes under an owner for parties with no account here, each record with its
 * own expiry (commerce/ucp-guest-checkout.ts, routes/ucp-checkout.ts). They are left out of the
 * owner's key count: an unsigned platform request must not fill the owner's own limit
 * (secaudit2026oct22).
 *
 * `notif.` is the same case: the node writes a notice under its recipient for events other accounts
 * cause, so a message from a stranger must not use up the recipient's keys. How many notices one
 * recipient keeps is bounded in services/notifications/retention.ts.
 */
export const MEMORY_COUNT_EXCLUDED_PREFIXES: readonly string[] = ['commerce.ucp.idem.', 'commerce.ucp.session.', 'notif.'];
