/**
 * @file src/services/compliance/internal/agreements-error.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of a step on a data processing agreement: a status, a code and a sentence,
 *   which the REST routes and the MCP tool answer as they are. In a file of its own, so the record's
 *   own checks (agreements.ts) and the access check (agreements-access.ts) both throw it.
 * @structure AgreementError
 * @usage throw new AgreementError(409, 'ENDED', 'This agreement has ended.');
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved from agreements-access.ts, which exports it as before (security review portion 52).
 */
export class AgreementError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'AgreementError'; }
}
