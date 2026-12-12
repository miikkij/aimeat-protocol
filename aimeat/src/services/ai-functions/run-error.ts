/**
 * @file src/services/ai-functions/run-error.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of an AI function run, with the status and code the doors answer with.
 *   Its own file so the chain and the bodies throw it without importing the run (run.ts re-exports it).
 * @structure FunctionRunError
 * @version-history
 *   v1.0.0 — 2026-12-12 — Moved out of run.ts (AI functions phase 2).
 */

/** A refusal with the status and code the doors answer with. */
export class FunctionRunError extends Error {
  constructor(readonly code: string, readonly statusCode: number, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'FunctionRunError';
  }
}
