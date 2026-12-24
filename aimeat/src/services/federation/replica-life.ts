/**
 * @file src/services/federation/replica-life.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a record copied from another node lives there, and how often the node it came from
 *   sends it again. The two numbers belong together, so they are in one file and the sender and the
 *   receiver of this version read the same ones (Jouni, 2026-12-24).
 *
 *   A copy lives REPLICA_LIFE_HOURS from the moment it ARRIVED. Until 2026-12-24 its age was counted from
 *   the record's last change with the four hours of the genesis read cache, so a record nobody had changed
 *   that day was public there for less than an hour and was not sent again.
 *
 *   THE RENEWAL FITS INTO THE LIFE WITH TWO DAYS TO SPARE. The sender sends a record again in the first
 *   round after REPLICA_RENEW_AFTER_MS. Rounds are at most RENEWAL_ROUND_MS apart (30 hours when the
 *   scheduled round, with its jitter, is the one that does it), so the copy is renewed at the latest 102
 *   hours after it arrived, and a sender or receiver that is down for two days before that is back at 150
 *   hours, before the 168 have passed. A sender that restarts sends every record in its first round.
 *
 *   THE CLOCK IS THE RECEIVER'S. A stored copy has the moment it last arrived as its `createdAt`, taken from
 *   the receiving node's clock, and the record's own time as its `updatedAt`. replicaTime() (replica-intake.ts)
 *   stores no time further ahead than the signed-message window, so a time in the sender's message moves the
 *   end of a copy by those minutes at most.
 *
 *   A COPY STORED BEFORE THIS CHANGE has the record's time as both. It lives as long, counted from the later
 *   of the two, until the sender sends it again.
 *
 *   THE HOURLY SWEEP REMOVES A COPY (cache-cleanup.ts); the row carries no `ttlHours`. With one, the
 *   store hides the row before this sweep sees it, so the sweep neither removes nor counts it; and on
 *   PostgreSQL a copy that arrives again before the TTL job has run is refused, because the read finds
 *   nothing and the create meets the hidden row.
 * @structure REPLICA_LIFE_HOURS · REPLICA_RENEW_AFTER_MS · RENEWAL_ROUND_MS · replicaLifeOver()
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */

/** How long a copy lives at the node that received it, from its arrival. */
export const REPLICA_LIFE_HOURS = 168;

/** After this long the sender sends an unchanged record again. */
export const REPLICA_RENEW_AFTER_MS = 72 * 3_600_000;

/** The longest a sender waits between two looks for records to renew, whatever its sync interval is. */
export const RENEWAL_ROUND_MS = 24 * 3_600_000;

/** Whether a stored copy's life is over at `now`. */
export function replicaLifeOver(row: { createdAt: string; updatedAt: string }, now: Date): boolean {
  return Math.max(Date.parse(row.createdAt), Date.parse(row.updatedAt)) + REPLICA_LIFE_HOURS * 3_600_000 <= now.getTime();
}
