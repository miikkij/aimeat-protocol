/**
 * @file src/mcp/others-text-writers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A tool states who wrote the text in its answer, beside the answer and never in it, for the
 *   others' text notice (mcp/others-text-notice.ts). For a tool whose answer does not name the writers: the
 *   answer stays as it was, and the caller's own text is not marked. The statement is under a symbol, which
 *   JSON leaves out and an object spread keeps.
 * @structure WRITERS · withWriters(result, writers) · writersOf(result) · taskWriter(task)
 * @usage return withWriters({ content: [...] }, tasks.map(taskWriter));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AgentTaskRecord } from '../storage/interface.js';

const WRITERS = Symbol('aimeat.othersTextWriters');

/** `writers`: account names or identities; null for text whose writer is not known. */
export function withWriters<T extends object>(result: T, writers: ReadonlyArray<string | null>): T {
  return Object.assign(result, { [WRITERS]: writers });
}

export function writersOf(result: object): ReadonlyArray<string | null> | undefined {
  return (result as { [WRITERS]?: ReadonlyArray<string | null> })[WRITERS];
}

/**
 * Who a task's words come from: the one who ordered it. A task the node made has no `createdBy`: one for
 * a purchase carries the buyer's note, one for a work request the requester's input, and the rest
 * (a workflow step, a schedule, the onboarding test) are the account's own.
 */
export function taskWriter(task: Pick<AgentTaskRecord, 'createdBy' | 'ownerGaii' | 'scope' | 'workTrackingCode'>): string | null {
  if (task.createdBy) return task.createdBy;
  if (task.workTrackingCode) return null;
  const buyer = task.scope?.find(s => s.name === 'buyer')?.value;
  if (buyer !== undefined) return typeof buyer === 'string' ? buyer : null;
  return task.ownerGaii;
}
