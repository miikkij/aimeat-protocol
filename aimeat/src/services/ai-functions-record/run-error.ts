/**
 * @file src/services/ai-functions-record/run-error.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of an AI function run, with the status and code the doors answer with.
 *   Its own file so the chain and the bodies throw it without importing the run (run.ts re-exports it).
 * @structure FunctionRunError · closedError(ref, err)
 * @version-history
 *   2026-12-29 — payersMoneyError: a caller who is not the payer learns no amount and no date.
 *   v1.1.0 — 2026-12-22 — closedError: what a caller outside the owner's side is told of a failure inside a
 *     closed function (security review portion 33, F-21358b9461).
 *   v1.0.0 — 2026-12-12 — Moved out of run.ts (AI functions phase 2).
 */

/** A refusal with the status and code the doors answer with. */
export class FunctionRunError extends Error {
  constructor(readonly code: string, readonly statusCode: number, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'FunctionRunError';
  }
}

/**
 * The payer's money does not allow the run now, for a caller who is not the payer: the code and the status,
 * and neither an amount nor the day it is full again. Those are in the refusal the payer's own call gets.
 */
export function payersMoneyError(ref: string, err: { code: string; status: number }): FunctionRunError {
  return new FunctionRunError(err.code, err.status, `${ref} did not run: the AI budget of the one who pays for it does not allow the call now. Try again later, or tell its author.`);
}

/**
 * A failure inside a closed function, for a caller outside its owner's side: the code, the status and
 * one sentence that names the function. The reason can name the model, the provider, the author's budget
 * or a step, which a closed function keeps to its owner. An answer that missed the output schema still
 * says how, because the schema is public, and a provider's wait time stays, because a caller acts on it.
 */
export function closedError(ref: string, err: { code: string; status: number; details?: Record<string, unknown> | undefined }): FunctionRunError {
  const errors = Array.isArray(err.details?.errors) ? err.details.errors.filter((e): e is string => typeof e === 'string') : [];
  if (err.code === 'OUTPUT_SHAPE') {
    return new FunctionRunError(err.code, err.status, `The answer of ${ref} did not match its output schema${errors.length ? `: ${errors.slice(0, 5).join('; ')}` : '.'}`, errors.length ? { errors } : undefined);
  }
  const wait = err.details?.retry_after_sec;
  return new FunctionRunError(err.code, err.status,
    `${ref} did not finish (${err.code}). It is a closed function, so what stopped it inside is not shown here; its author can run it and read the reason.`,
    typeof wait === 'number' ? { retry_after_sec: wait } : undefined);
}
