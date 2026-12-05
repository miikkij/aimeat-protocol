/**
 * @file publish-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Everything that must be true before a publish leaves the node (TARGET-057), in one
 *   place so a caller cannot satisfy three of the four checks.
 *
 *   THE ORDER IS THE POINT. The attempt is recorded BEFORE it is tried. A retry that races a slow
 *   success publishes the video twice, and this repository has produced that family of bug three
 *   times. The idempotency key is deterministic, so a retry recomputes it without having to remember
 *   anything, and the store's unique index arbitrates.
 *
 *   AN APP CALLS A DELEGATION, NEVER A CONNECTION. What the app sends is merged UNDER the
 *   delegation's fixed parameters, so it cannot retarget the channel, the visibility or the
 *   playlist. Merging the other way round would turn a narrow errand into a power of attorney, and
 *   it is one character of difference in the spread.
 *
 *   A FULL QUOTA IS NOT A FAILURE. It queues, with a reason. So does moderation. Reporting either as
 *   an error teaches an app to retry, which is the one response that makes both worse.
 *
 *   AND NEITHER IS A FAILURE PERMANENT. The guard prevents a double post; a row that published
 *   nothing cannot become one. Without claimDeadAttempt() the key — derived from the message —
 *   makes one failure final: every retry of that caption collides with its own dead row and is
 *   answered "already sent", pointing at an attempt nobody ever received.
 * @structure buildIdempotencyKey · claimDeadAttempt · openPublish · openOwnPublish · quotaStatus
 * @usage import { openPublish } from './publish-gate.js';
 * @version-history
 *   v1.1.0 — 2026-08-08 — A failed, rejected or long-abandoned attempt no longer locks its own
 *     message out of ever being sent again (found in production: LÄHETIN answered "already sent"
 *     and showed an empty result for a post that had never left the node).
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1d.
 */

import { randomUUID, createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type {
  ConnectionRecord, DelegationRecord, PublishAttempt,
} from '../../models/connection-schemas.js';

/** Window the shared ceiling is measured over. Providers publish daily allowances. */
const SHARED_WINDOW_HOURS = 24;

export interface PublishRequest {
  /** WHO is publishing. In shared mode the app's user, not the connection's principal. */
  publisher: string;
  appId: string;
  action: string;
  storageKey: string;
  /** Free text the app chose. Part of the idempotency key: a different caption is a different post. */
  caption: string;
  /** What the app asked for. Merged UNDER the delegation's fixed parameters. */
  params?: Record<string, unknown>;
}

export type OpenPublishResult =
  | {
    ok: true;
    /** True when this call did NOT open new work — the key already existed. */
    replay: boolean;
    attempt: PublishAttempt;
    connection: ConnectionRecord;
    delegation: DelegationRecord;
    /** The app's params with the delegation's fixed ones layered on top. */
    params: Record<string, unknown>;
  }
  | { ok: false; code: string; reason: string };

/**
 * Deterministic over the things that make one publish a DIFFERENT publish. A retry of the same
 * request recomputes the same key with nothing carried between attempts, which is what lets an
 * interrupted caller be honest about not knowing whether the first try landed.
 */
export function buildIdempotencyKey(
  publisher: string, connectionId: string, storageKey: string, caption: string,
): string {
  return createHash('sha256')
    .update([publisher, connectionId, storageKey, caption].join('\0'))
    .digest('hex');
}

/**
 * How long an attempt may sit `in_flight` before the process that opened it is presumed gone.
 *
 * Generous on purpose. The longest real publish on this node is a video upload, and the honest
 * failure mode of guessing too low is a DOUBLE post — the one thing this whole file exists to
 * prevent. Too high only costs a person the ability to resend for an hour.
 */
const STALE_IN_FLIGHT_MS = 60 * 60 * 1000;

/**
 * Take over an attempt that ended without reaching the platform, so the same message can be sent
 * again. Returns the reclaimed row, or null when the existing attempt must stand as a replay.
 *
 * WHY THIS IS NOT A HOLE IN THE GUARD. The guard prevents a DOUBLE post. `failed` and `rejected`
 * are written only after the provider (or the credential refresh in front of it) gave a definite
 * no, so there is no first post for a second one to duplicate. Without this the idempotency key —
 * derived from the message itself — makes one failure permanent: every retry of that exact caption
 * collides with its own dead row and is answered "already sent", pointing at an attempt that
 * reached nobody. That is what a production user hit, and there was no way out of it from the app.
 *
 * `in_flight` is the uncertain case and is treated as such: only claimed after STALE_IN_FLIGHT_MS,
 * because a row still in flight may be a publish that is about to succeed.
 *
 * The race is settled in SQL. Two callers retrying at once both see the dead row, both ask, and the
 * conditional UPDATE matches for exactly one of them; the other is told `replay` as before.
 */
export async function claimDeadAttempt(
  storage: Storage, existing: PublishAttempt, status: PublishAttempt['status'],
): Promise<PublishAttempt | null> {
  if (existing.status === 'failed' || existing.status === 'rejected') {
    return (await storage.reopenPublishAttempt(existing.id, status, ['failed', 'rejected'])) ?? null;
  }
  if (existing.status === 'in_flight') {
    const staleBefore = new Date(Date.now() - STALE_IN_FLIGHT_MS).toISOString();
    return (await storage.reopenPublishAttempt(existing.id, status, ['in_flight'], staleBefore)) ?? null;
  }
  // `done`, `held` and `queued` all stand: one landed, and the other two are waiting rather than
  // finished. Reopening a waiting attempt would publish it twice the moment its wait ended.
  return null;
}

/**
 * Run every gate and open the attempt.
 *
 * The caller performs no check of its own afterwards: if this returns ok it has already decided the
 * publisher is allowed, the delegation is live, the connection is usable, the caps are not spent and
 * the attempt is recorded. Splitting these across caller and service is how one of them gets skipped.
 */
export async function openPublish(
  storage: Storage,
  req: PublishRequest,
  opts: { sharedDailyLimit: number | null },
): Promise<OpenPublishResult> {
  // A shared publish requires an identified publisher; without one the per-user cap has nothing to
  // key on and attribution is a guess. The route authenticates, and this refuses to proceed on the
  // absence rather than trusting that it did.
  if (!req.publisher) {
    return { ok: false, code: 'ANONYMOUS_PUBLISHER', reason: 'publishing requires a signed-in user' };
  }

  const delegation = await storage.findDelegation(req.appId, req.action);
  if (!delegation) {
    return { ok: false, code: 'NO_DELEGATION', reason: 'this app has no permission to perform that action' };
  }
  if (!delegation.enabled) {
    // The one-gesture stop, seen from the other side.
    return { ok: false, code: 'DELEGATION_DISABLED', reason: 'the channel owner has turned this off' };
  }

  const connection = await storage.getConnection(delegation.connectionId);
  if (!connection) {
    return { ok: false, code: 'NO_CONNECTION', reason: 'the account behind this channel is gone' };
  }
  if (connection.status !== 'active') {
    // needs_reauth is the owner's problem and the publisher cannot fix it, so the message points at
    // the owner rather than suggesting the publisher try again.
    return {
      ok: false, code: 'CONNECTION_UNAVAILABLE',
      reason: 'the channel owner needs to reconnect this account before anything can be published',
    };
  }

  // ── Per-publisher cap ──
  // Keyed on the publisher's GHII, which only works because a shared publish is never anonymous.
  // Without it one publisher drains an allowance everyone shares.
  if (delegation.perUserLimit) {
    const since = new Date(Date.now() - delegation.perUserLimit.windowHours * 3600_000).toISOString();
    const used = await storage.countPublishAttempts({
      publisher: req.publisher,
      delegationId: delegation.id,
      // A rejected attempt did not consume the provider's allowance, so it must not consume the
      // user's either. Counting it would punish someone for the provider's decision.
      status: ['in_flight', 'held', 'queued', 'done'],
      since,
    });
    if (used >= delegation.perUserLimit.count) {
      return {
        ok: false, code: 'USER_LIMIT_REACHED',
        reason: `you have used your ${delegation.perUserLimit.count} for the last ${delegation.perUserLimit.windowHours} hours`,
      };
    }
  }

  // ── Shared ceiling ──
  // A provider whose allowance is per PROJECT rather than per user: ten publishers close the channel
  // before lunch unless somebody counts. Queued rather than refused, because tomorrow it will work.
  let queued = false;
  if (opts.sharedDailyLimit !== null) {
    const since = new Date(Date.now() - SHARED_WINDOW_HOURS * 3600_000).toISOString();
    const usedShared = await storage.countPublishAttempts({
      delegationId: delegation.id,
      status: ['in_flight', 'held', 'queued', 'done'],
      since,
    });
    if (usedShared >= opts.sharedDailyLimit) queued = true;
  }

  const idempotencyKey = buildIdempotencyKey(
    req.publisher, connection.id, req.storageKey, req.caption,
  );
  const myId = randomUUID();
  const status = queued ? 'queued' : delegation.moderation === 'hold' ? 'held' : 'in_flight';

  const attempt = await storage.openPublishAttempt({
    id: myId,
    idempotencyKey,
    publisher: req.publisher,
    connectionId: connection.id,
    delegationId: delegation.id,
    storageKey: req.storageKey,
    status,
  });

  // The store returned a row that is not the one offered: the key already existed, so this is a
  // repeat of work that has already been opened. The caller must NOT start a second publish; it
  // reports whatever the first one has become — unless that row published nothing, in which case
  // it is not something a second publish could duplicate.
  const claimed = attempt.id === myId ? null : await claimDeadAttempt(storage, attempt, status);

  return {
    ok: true,
    replay: attempt.id !== myId && !claimed,
    attempt: claimed ?? attempt,
    connection,
    delegation,
    // fixed LAST. Reversing these two is how an app gets to choose the channel.
    params: { ...(req.params ?? {}), ...delegation.fixed },
  };
}

/**
 * Open a publish to the caller's OWN connection — no delegation involved.
 *
 * The gate above is built around a delegation because that is where the interesting constraints
 * live, and it left the ordinary case with no path at all: publishing to an account you connected
 * yourself. There is nobody to delegate to and no per-publisher cap to apply, because the publisher
 * and the account holder are the same person.
 *
 * What still applies, and is the reason this is not just a direct call to the recipe:
 *   - the connection must be usable, and `needs_reauth` must say so before anything is uploaded
 *   - the provider's SHARED ceiling is per project, so a personal publish spends the same allowance
 *     a shared channel does and has to be counted against it
 *   - the attempt is recorded BEFORE it is tried, for exactly the same reason
 */
export async function openOwnPublish(
  storage: Storage,
  req: Omit<PublishRequest, 'appId' | 'action'> & { connectionId: string },
  opts: { sharedDailyLimit: number | null },
): Promise<OpenPublishResult | { ok: false; code: string; reason: string }> {
  if (!req.publisher) {
    return { ok: false, code: 'ANONYMOUS_PUBLISHER', reason: 'publishing requires a signed-in user' };
  }
  const connection = await storage.getConnection(req.connectionId);
  // Absent and not-yours answer identically, as everywhere else on this surface.
  if (!connection || connection.principal !== req.publisher) {
    return { ok: false, code: 'NOT_FOUND', reason: 'no such connection' };
  }
  if (connection.status !== 'active') {
    return {
      ok: false, code: 'CONNECTION_UNAVAILABLE',
      reason: 'this account needs to be reconnected before anything can be published',
    };
  }

  let queued = false;
  if (opts.sharedDailyLimit !== null) {
    // Counted per CONNECTION here rather than per delegation. It is the same allowance either way:
    // the provider's ceiling is per project, and a personal upload spends it too.
    const since = new Date(Date.now() - SHARED_WINDOW_HOURS * 3600_000).toISOString();
    const used = await storage.countPublishAttempts({
      connectionId: connection.id,
      status: ['in_flight', 'held', 'queued', 'done'],
      since,
    });
    if (used >= opts.sharedDailyLimit) queued = true;
  }

  const idempotencyKey = buildIdempotencyKey(req.publisher, connection.id, req.storageKey, req.caption);
  const myId = randomUUID();
  const status = queued ? 'queued' : 'in_flight';
  const attempt = await storage.openPublishAttempt({
    id: myId,
    idempotencyKey,
    publisher: req.publisher,
    connectionId: connection.id,
    // No delegation: this is the account holder using their own account.
    delegationId: null,
    storageKey: req.storageKey,
    status,
  });
  // A message that failed must not be locked out by its own dead row — see claimDeadAttempt.
  const claimed = attempt.id === myId ? null : await claimDeadAttempt(storage, attempt, status);

  return {
    ok: true,
    replay: attempt.id !== myId && !claimed,
    attempt: claimed ?? attempt,
    connection,
    // A synthetic delegation would be a lie in the store. The caller sees null and knows this was
    // nobody's errand but the owner's own.
    delegation: null as unknown as DelegationRecord,
    params: req.params ?? {},
  };
}

/** What the owner's panel shows about a shared channel's allowance. */
export interface QuotaStatus {
  limit: number | null;
  usedInWindow: number;
  remaining: number | null;
  windowHours: number;
}

/**
 * How much of the shared allowance is left.
 *
 * Read separately from the gate so the owner can see it BEFORE anything is refused. A ceiling a
 * person only meets by hitting it is indistinguishable from a broken feature.
 */
export async function quotaStatus(
  storage: Storage, delegationId: string, sharedDailyLimit: number | null,
): Promise<QuotaStatus> {
  const since = new Date(Date.now() - SHARED_WINDOW_HOURS * 3600_000).toISOString();
  const usedInWindow = await storage.countPublishAttempts({
    delegationId,
    status: ['in_flight', 'held', 'queued', 'done'],
    since,
  });
  return {
    limit: sharedDailyLimit,
    usedInWindow,
    remaining: sharedDailyLimit === null ? null : Math.max(0, sharedDailyLimit - usedInWindow),
    windowHours: SHARED_WINDOW_HOURS,
  };
}
