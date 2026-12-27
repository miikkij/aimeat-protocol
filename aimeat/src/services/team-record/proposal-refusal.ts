/**
 * @file proposal-refusal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal a proposal to a team can answer.
 * @structure ProposalRefusal
 * @usage import { ProposalRefusal } from '../team-record/proposal-refusal.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from team/proposals.ts unchanged (folder boundaries, phase 4).
 */

/** Thrown inside a conditional write, where it stops the write, and turned into an answer outside it. */
export class ProposalRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
