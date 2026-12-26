/**
 * @file src/services/live/task-streams.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The places of the streams that watch a task: the AG-UI run (routes/agui.ts) and the two
 *   A2A task streams (services/a2a/handler.ts). One account's principals share them, because each open
 *   stream reads the storage again and again until its task settles.
 *
 *   THE BOUND IS FAR ABOVE USE. A person watches the tasks on their screen and an agent the tasks it
 *   gave out; TASK_STREAMS_PER_ACCOUNT at one moment is every task of a large fleet. A refused stream
 *   loses nothing: the task is unaffected and is read with GET /v1/agents/v2/tasks/{taskId} or GetTask.
 * @structure TASK_STREAMS_PER_ACCOUNT · TASK_STREAMS_FULL · takeTaskStream(owner)
 * @usage const release = takeTaskStream(owner); if (!release) …; try { … } finally { release(); }
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62, F-9be137c296 and its A2A twin).
 */
import { streamPlaces } from './stream-places.js';

/** The task streams one account holds open together, over AG-UI and A2A. */
export const TASK_STREAMS_PER_ACCOUNT = 200;

/** What a stream past the bound is told. */
export const TASK_STREAMS_FULL = `This account watches ${TASK_STREAMS_PER_ACCOUNT} tasks as a stream already, which is the most one account holds open. `
  + 'Close some of them, or read the task on its own instead of as a stream. Nothing was created or changed.';

// process-local: the streams this process holds open; a second process counts its own.
const places = streamPlaces({ perHolder: TASK_STREAMS_PER_ACCOUNT });

/** One place for `owner`, or null when the account has all of its places. The answer gives it back, once. */
export function takeTaskStream(owner: string): (() => void) | null {
  return places.take(owner);
}
