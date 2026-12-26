/**
 * @file src/services/connections/internal/abandoned-attempts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What becomes of a publish attempt nobody finished. The row is written before the
 *   request leaves the node, so a node that stops in the middle leaves it `in_flight`. After an hour
 *   nobody is working on it any more, and nobody knows whether the provider took the request: that is
 *   `unconfirmed`, the state of every other request whose answer was lost. It keeps its place in the
 *   history and in the counters, and it goes out again only when the caller asks for that
 *   (publish-gate.ts openAttempt; Jouni, 2026-12-25).
 *
 *   Two callers: the next request for the same thing, for its own row, and the round that runs by
 *   itself (waiting-job.ts), for all of them, so the history says it without anybody asking.
 * @structure STALE_IN_FLIGHT_MS · settleAbandonedAttempts
 * @usage await settleAbandonedAttempts(storage); // or (storage, attempt.id) for one row
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54). The hour was in
 *     publish-gate.ts, where such a row was sent again without a word.
 */
import type { Storage } from '../../../storage/interface.js';
import { announceConnectionChange } from '../live.js';

/**
 * How long an attempt may sit `in_flight` before the process that opened it is presumed gone.
 * Generous on purpose: the longest real publish on this node is a video upload.
 */
const STALE_IN_FLIGHT_MS = 60 * 60 * 1000;

const NOBODY_KNOWS = 'the node stopped while it was sending this, so nobody knows whether it arrived. It may have arrived';

/** Turn what stayed in flight for an hour into `unconfirmed`, one row or every one. Answers how many. */
export async function settleAbandonedAttempts(storage: Storage, attemptId?: string): Promise<number> {
  const before = new Date(Date.now() - STALE_IN_FLIGHT_MS).toISOString();
  const settled = await storage.unconfirmStaleAttempts(before, NOBODY_KNOWS, attemptId);
  // The publisher's open pages read the history again.
  for (const publisher of new Set(settled.map(a => a.publisher))) announceConnectionChange(publisher);
  return settled.length;
}
