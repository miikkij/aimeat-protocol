/**
 * @file src/utils/operator-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does this ACCOUNT run the node? A question about a stored owner record, never about a
 *   caller: which accounts are operators (to list them, mail them, find the first one), and which
 *   roles a sign-in mints from the record.
 *
 *   WHY ITS OWN NAME. "Is this caller the operator" is askOperator (services/operator/principal.ts),
 *   which asks the principal and the operator:admin word. Both questions were written
 *   `roles.includes('operator')`, so a reader could not tell a record read from a caller check, and
 *   the October 2026 audit found caller checks among them that refused the operator's agent on REST
 *   (secaudit 2026-10, C2). A record read says so by calling this.
 * @structure MODERATOR_ROLE · isOperatorAccount(record) · oldestOperatorAccount(owners)
 * @usage const operators = (await storage.listOwners()).filter(isOperatorAccount);
 * @version-history
 *   2026-12-27 — MODERATOR_ROLE (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-16 — oldestOperatorAccount(): "the first operator" is the oldest one, not the
 *     row the store happened to return first.
 *   v1.0.0 — 2026-10-05 — Initial (secaudit 2026-10, C2).
 */

/** The role of an account that moderates content for the operator (services/moderation/staff.ts). */
export const MODERATOR_ROLE = 'moderator';

/** True when the stored account record holds the operator role. */
export function isOperatorAccount(record: { roles?: readonly string[] | null } | null | undefined): boolean {
  return !!record?.roles?.includes('operator');
}

/**
 * The node's first operator: the OLDEST operator account, by when it was made, then by name. The
 * list a store returns has no order (`listOwners` has no ORDER BY on either backend), and "the first
 * operator in it" was whichever row the engine returned first: on a node with several operators the
 * pacing pack's seller and the fee account could differ between SQLite and PostgreSQL and change
 * after a vacuum. A SQLite run with reverse_unordered_selects found it (2026-12-16). App custody had
 * the same rule already (ruling 2026-12-08, item 1). Null when there is no operator account.
 */
export function oldestOperatorAccount<T extends { name: string; createdAt?: string | null; roles?: readonly string[] | null }>(owners: readonly T[]): T | null {
  return owners.filter(isOperatorAccount)
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.name.localeCompare(b.name))[0] ?? null;
}
