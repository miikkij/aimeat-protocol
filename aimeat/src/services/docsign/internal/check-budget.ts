/**
 * @file src/services/docsign/internal/check-budget.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The processing one signature check may cost. The file decides how many certificates,
 *   signer records, OCSP responses and signature fields there are, and each of them is read, compared
 *   or verified, so everything whose count the file decides draws on one budget per document. A
 *   document past it gets no verdict: it is refused as TOO_COMPLEX, as pdf-budget.ts refuses a PDF
 *   structure that costs too much to read.
 *
 *   Carried with AsyncLocalStorage, as online-budget.ts carries the outbound requests, so the helpers
 *   between validatePdf and a certificate keep their signatures. Outside a check there is no budget.
 *
 *   A SPENT BUDGET STAYS SPENT. The readers treat an unreadable certificate or response as absent, and
 *   a refusal thrown inside one of them would become "not there". Every later spend throws again, and
 *   withCheckBudget throws once more at the end, so no such answer leaves the check.
 *
 *   BREATHE. The work runs on the event loop. The loops that await call breathe(), which lets other
 *   requests run after each block of work.
 * @structure ValidationInputError · withCheckBudget · withoutCheckBudget · spendWork · grantWork ·
 *   checkMemo · breathe · tooComplex
 * @usage return withCheckBudget(() => check()); … spendWork(500);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial; ValidationInputError moved here from validate.ts unchanged (security
 *     review portion 51, F-da814b2482).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** The file is not one the check can answer about; `code` is what the route answers. */
export class ValidationInputError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/**
 * A step is about a microsecond of processing on an ordinary server. This part does not depend on how
 * many signatures the file has; validate.ts adds what each of them may cost (grantSignatures). Measured
 * on files made to cost the most (2026-12-23): 4 to 7 seconds with 50 signatures, 15 with 200, with
 * pauses for other requests between the signatures and the certificates.
 */
const BASE_STEPS = 3_000_000;
/** The work between two pauses. */
const BLOCK_STEPS = 50_000;

interface Budget { left: number; sincePause: number; spent: boolean; memo: Map<string, unknown> }
const budget = new AsyncLocalStorage<Budget | null>();

/** Refuse the document. Outside a check too, where a caller reads one CMS by itself. */
export function tooComplex(): never {
  const b = budget.getStore();
  if (b) b.spent = true;
  throw new ValidationInputError('TOO_COMPLEX',
    'The document is too complex to check: its signatures carry so many certificates, signers or revocation answers that the check stopped. None of its signatures got a verdict.');
}

/** Run `fn` with a budget of its own. */
export function withCheckBudget<T>(fn: () => Promise<T>): Promise<T> {
  const b: Budget = { left: BASE_STEPS, sincePause: 0, spent: false, memo: new Map() };
  return budget.run(b, async () => {
    let answer: T;
    // A reader that failed because the budget was spent may surface as any other error.
    try { answer = await fn(); } catch (err) { if (b.spent) tooComplex(); throw err; }
    if (b.spent) tooComplex();
    return answer;
  });
}

/** Run `fn` outside the check's budget: for what belongs to the node (the operator's anchors), read once and kept. */
export function withoutCheckBudget<T>(fn: () => T): T {
  return budget.run(null, fn);
}

/** Count `steps` of work; refuses the document when its budget is spent. */
export function spendWork(steps: number): void {
  const b = budget.getStore();
  if (!b) return;
  b.left -= steps;
  b.sincePause += steps;
  if (b.spent || b.left < 0) tooComplex();
}

/** Add to the budget: for work that grows with something already bounded (the fields, the file's size). */
export function grantWork(steps: number): void {
  const b = budget.getStore();
  if (b) b.left += steps;
}

/** `make()` once per key within one check: the same certificate stands in many signatures of a file. */
export function checkMemo<T>(key: string, make: () => T): T {
  const b = budget.getStore();
  if (!b) return make();
  if (b.memo.has(key)) return b.memo.get(key) as T;
  const made = make();
  b.memo.set(key, made);
  return made;
}

/** Let other requests run when this check has worked for a block since the last pause. */
export async function breathe(): Promise<void> {
  const b = budget.getStore();
  if (!b || b.sincePause < BLOCK_STEPS) return;
  b.sincePause = 0;
  await new Promise<void>((resolve) => { setImmediate(resolve); });
}
