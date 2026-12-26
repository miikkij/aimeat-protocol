/**
 * @file src/services/evals/grade.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether one answer meets one eval case's expectations: the words the node reads
 *   itself, and the caller's verdict for a `judge` expectation. Moved out of eval-run.ts unchanged
 *   (pure extraction), so an AI function's update plan (ai-functions/internal/plan.ts) grades an answer
 *   without importing the eval runner, which runs functions and closed an import cycle through it.
 * @structure gradeAnswer(answer, expect, verdicts)
 * @usage import { gradeAnswer } from '../evals/grade.js';
 * @version-history
 *   v1.0.0 — 2026-12-12 — Moved from eval-run.ts (the import cycle plan → eval-run → run → … → plan).
 */
import type { EvalCase } from './eval-sets.js';

/**
 * Whether one answer meets one case's expectations. The node reads the words itself; a `judge`
 * expectation takes the caller's verdict, in the order the judges stand in the case. The failures
 * say which, and a judge's are marked as the caller's.
 */
export function gradeAnswer(answer: string, expect: EvalCase['expect'], verdicts: readonly boolean[]): string[] {
  const failures: string[] = [];
  const lower = answer.toLowerCase();
  let j = 0;
  for (const e of expect) {
    if (e.kind === 'contains' && !lower.includes(e.value.toLowerCase())) failures.push(`does not contain "${e.value.slice(0, 80)}"`);
    if (e.kind === 'not_contains' && lower.includes(e.value.toLowerCase())) failures.push(`contains "${e.value.slice(0, 80)}"`);
    if (e.kind === 'judge' && verdicts[j++] !== true) failures.push(`judge (the caller's verdict): ${e.value.slice(0, 80)}`);
  }
  return failures;
}
