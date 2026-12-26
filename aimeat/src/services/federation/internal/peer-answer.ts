/**
 * @file src/services/federation/internal/peer-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the HTTP status of another server's answer means for something this server sends
 *   again later: taken, try again, or refused for good. One reading for every queue between two
 *   servers: the moves of work (work/outbox.ts, work/cancel.ts, work/dispute-refund.ts,
 *   work/requester.ts, work/settlement.ts) and a member account's copy (member-account/copy-home.ts).
 *   Each had its own, and each ended a queued item at a 429, which only says that the other server
 *   takes no more this minute.
 *
 *   'done'  — a 2xx answer.
 *   'again' — a server error (5xx), or a 4xx that names the moment and not the request: 408 (the other
 *             server waited too long), 425 (too early) and 429 (a limit).
 *   'final' — every other answer: the same request would meet the same refusal.
 *
 *   The status is not signed. A caller whose request went through a hub, or whose decision ends work,
 *   also needs the other server's signed text (work/wire.ts refusalFor, work/send.ts stepOutcome).
 * @structure PeerVerdict · readPeerStatus()
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */

/** What another server's answer means for a request this server can send again. */
export type PeerVerdict = 'done' | 'again' | 'final';

const NOT_NOW: ReadonlySet<number> = new Set([408, 425, 429]);

/** Read the HTTP status of another server's answer. */
export function readPeerStatus(status: number): PeerVerdict {
  if (status >= 200 && status < 300) return 'done';
  return status >= 500 || NOT_NOW.has(status) ? 'again' : 'final';
}
