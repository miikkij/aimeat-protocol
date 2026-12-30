/**
 * @file src/services/agent-tasks/commission-dedupe.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The request-free half of the one-live-commission guard for POST
 *   /v1/agents/:name/tasks: the commission fingerprint, and the test for the unique-index violation
 *   that a genuine race produces. The "you already have this one running" response stays in
 *   routes/agent-tasks/dedupe.ts, because it writes an HTTP response.
 * @structure commissionFingerprint() · isUniqueViolation()
 * @usage const fp = commissionFingerprint(agentGaii, creatorGaii, idempotencyKey, title, description);
 * @version-history
 *   2026-12-30 — A caller's `idempotency_key` counts for that caller only: the fingerprint of a keyed
 *     commission names its creator. The one made from title and description is as before.
 *   v1.0.0 — 2026-11-13 — Moved unchanged from routes/agent-tasks/dedupe.ts (its v1.0.0 of 2026-07-31
 *     holds the history), so services/agent-task-write.ts no longer imports a route file (structure
 *     programme 2026-11, unit 4).
 */

import { createHash } from 'node:crypto';

/**
 * What makes two commissions THE SAME job. A caller-supplied `idempotency_key` wins outright (it
 * knows better: a form submit id, a row id, a schedule occurrence), and it is that caller's own word:
 * `creator` is the principal that sent it, so `daily-1` from two agents names two jobs. A person and
 * the apps that act in their name are one principal. Without a key it is the agent plus the normalised
 * title and description, whoever sends them — the same fields the SDK hashes client-side, so the two
 * halves of the guard agree on what "identical" means.
 */
export function commissionFingerprint(
  agentGaii: string, creator: string, callerKey: string | undefined, title: string, description: string,
): string {
  const basis = callerKey && callerKey.trim()
    ? 'k:' + creator + '\0' + callerKey.trim()
    : 'f:' + norm(title) + '\0' + norm(description);
  return createHash('sha256').update(agentGaii + '\0' + basis).digest('hex').slice(0, 32);
}

/** Whitespace and case are not what distinguishes two jobs. */
function norm(s: string): string {
  return (s || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * True for the unique-index violation the partial index raises when two identical commissions land
 * at the same instant and both pass the pre-check. Postgres reports SQLSTATE 23505; better-sqlite3
 * reports SQLITE_CONSTRAINT_UNIQUE. Anything else is a real failure and must keep propagating.
 */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === '23505') return true;                                  // Postgres
  if (typeof e.code === 'string' && e.code.startsWith('SQLITE_CONSTRAINT')) return true;
  return /unique constraint|UNIQUE constraint failed/i.test(e.message || '');
}
