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
 *
 *   AN UNCONFIRMED POST IS NOT SENT AGAIN BY ITSELF. Its request left this node and nobody knows
 *   what came of it. The repeat is answered with that row, and a second send is a decision of the
 *   caller (`retryUnconfirmed`); the first row stays in the history and in the counters.
 *
 *   A CAP IS COUNTED AND TAKEN IN ONE STEP. The count and the row that uses the place run under one
 *   lock, so posts sent at the same moment cannot all see the last free place.
 * @structure buildIdempotencyKey · claimDeadAttempt · openAttempt · openPublish · openOwnPublish · claimWaitingAttempt · quotaStatus
 * @usage import { openPublish } from './publish-gate.js';
 * @version-history
 *   v1.5.0 — 2026-12-25 — A post through the person's own account keeps its text with the attempt.
 *   v1.4.0 — 2026-12-25 — A waiting attempt holds its post, claimWaitingAttempt takes one to be sent, and
 *     a post on a channel its owner reads first waits for the owner before it waits for the allowance
 *     (security review, decisions of portions 53 and 54).
 *   v1.3.0 — 2026-12-25 — An attempt that stayed in flight for an hour is `unconfirmed` and is sent again
 *     only when asked; it was sent again by the next request (security review, decisions of portions 53 and 54).
 *   v1.2.0 — 2026-12-25 — Security review portion 54: the caps are counted and taken under one lock;
 *     a delegated cap counts the person with their agents; a provider's daily allowance is one number
 *     for every connection made with the same app; an unconfirmed attempt is sent again only when
 *     asked; a delegation for one post gives one post, and a thread or an article has its own action.
 *     A post that waited for a spent allowance is sent when it is asked again and there is room: until
 *     then it answered `queued` for good (change-prover).
 *   v1.1.0 — 2026-08-08 — A failed, rejected or long-abandoned attempt no longer locks its own
 *     message out of ever being sent again (found in production: LÄHETIN answered "already sent"
 *     and showed an empty result for a post that had never left the node).
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1d.
 */

import { randomUUID, createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type {
  ConnectionRecord, DelegationRecord, NewPublishAttempt, PublishAttempt, PublishStatus, WaitingPost,
} from '../../models/connection-schemas.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { takeLock } from '../ephemeral-claims.js';
import { settleAbandonedAttempts } from './internal/abandoned-attempts.js';

/** Window the shared ceiling is measured over. Providers publish daily allowances. */
const SHARED_WINDOW_HOURS = 24;
/** How much of an own post's text is kept with the attempt. A longer article keeps its beginning. */
const CAPTION_KEPT = 5000;

/**
 * What uses a person's place in a delegation's cap. A failed or rejected attempt published nothing
 * and gives its place back; counting it would punish someone for the provider's decision.
 */
const USES_A_PLACE: PublishStatus[] = ['in_flight', 'held', 'queued', 'done', 'unconfirmed'];

/**
 * What uses the provider's daily allowance, and what a waiting post's own turn is counted against (see
 * claimWaitingAttempt): the posts that were sent or are being sent. A waiting
 * one has used nothing, and counting it would let one person's queue hold the allowance of all.
 */
const USES_THE_ALLOWANCE: PublishStatus[] = ['in_flight', 'done', 'unconfirmed'];

/** The count and the insert take milliseconds; the lock of a process that died ends after this. */
const CAP_LOCK = { standMs: 30_000, waitMs: 10_000 };

/** The provider's daily allowance: a number, null for none, or the way to look it up. */
export type DailyLimit = number | null | ((provider: string) => number | null);
const limitOf = (limit: DailyLimit, provider: string): number | null =>
  (typeof limit === 'function' ? limit(provider) : limit);

/**
 * The long forms of X (publish-x-long.ts), the one recipe that reads `params.format`: each makes
 * several posts, or a post of another kind, so each is an action of its own.
 */
const LONG_FORMS = [
  { format: 'thread', action: 'publish-thread', called: 'a thread' },
  { format: 'article', action: 'publish-article', called: 'an article' },
] as const;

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
  /** The caller looked at the account and asks for an `unconfirmed` post to be sent again. */
  retryUnconfirmed?: boolean;
  /** The stored file, for a post that comes to wait: its digest is kept with the post. */
  file?: StoredFileRecord | null;
}

/** What the digest of a post's file is taken from (StorageFileRecord). */
export interface StoredFileRecord { data: Buffer; createdAt: string; size: number; rowVersion?: string }

/** The version of a stored file: a token every write of the row replaces, or its time for an older row. */
export const fileVersion = (f: Omit<StoredFileRecord, 'data'>): string => f.rowVersion ?? `${f.createdAt}:${f.size}`;
export const fileDigest = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

/** What a waiting attempt is sent from later. */
function waitingPost(req: Pick<PublishRequest, 'caption' | 'params' | 'file'>): WaitingPost {
  return {
    caption: req.caption, params: req.params ?? {},
    ...(req.file ? { file: { sha256: fileDigest(req.file.data), version: fileVersion(req.file) } } : {}),
  };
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
 * `in_flight` is never claimed: it may be a publish that is about to succeed, and one that nobody
 * finished in an hour is `unconfirmed` by the time this is asked (abandoned-attempts.ts).
 *
 * The race is settled in SQL. Two callers retrying at once both see the dead row, both ask, and the
 * conditional UPDATE matches for exactly one of them; the other is told `replay` as before.
 */
export async function claimDeadAttempt(
  storage: Storage, existing: PublishAttempt, status: PublishAttempt['status'], post?: WaitingPost,
): Promise<PublishAttempt | null> {
  if (existing.status === 'failed' || existing.status === 'rejected') {
    return (await storage.reopenPublishAttempt(existing.id, status, ['failed', 'rejected'], post)) ?? null;
  }
  if (existing.status === 'queued' && status !== 'queued' && !existing.post?.approved) {
    // It waited for the provider's allowance and was never sent, and there is room now. The job sends it
    // within minutes (waiting-send.ts); a request for it before that sends it at once. One the channel
    // owner has approved stays with the job: asked again it would only wait for the same yes.
    return (await storage.reopenPublishAttempt(existing.id, status, ['queued'], post)) ?? null;
  }
  // `done` and `held` stand: one landed, and the other waits for the channel owner, whose approval
  // would publish it twice. `refused` stands: the channel owner said no to this post. `unconfirmed`
  // stands too: it may be public. openAttempt sends it again when the caller says so.
  return null;
}

/**
 * Record one piece of work, or find the attempt that already stands for it. The one way an attempt
 * is opened, for a post and for a recorded write (write-history.ts).
 *
 * `replay` true: this call opened nothing, and `attempt` is what the first one has become.
 */
export async function openAttempt(
  storage: Storage, row: NewPublishAttempt, retryUnconfirmed = false,
): Promise<{ attempt: PublishAttempt; replay: boolean }> {
  let attempt = await storage.openPublishAttempt(row);
  if (attempt.id === row.id) return { attempt, replay: false };
  // The key already existed, so this repeats work that was opened before. The caller must NOT start
  // a second publish; it reports whatever the first one has become, unless that row published
  // nothing, in which case it is not something a second publish could duplicate.
  if (attempt.status === 'in_flight' && await settleAbandonedAttempts(storage, attempt.id)) {
    attempt = (await storage.getPublishAttempt(attempt.id)) ?? attempt;
  }
  if (attempt.status === 'unconfirmed' && retryUnconfirmed) {
    // Its key is freed and a new row opened. Two callers at once: one frees the key, and the
    // other finds the row the first one opened.
    await storage.setAsideUnconfirmedAttempt(attempt.id);
    attempt = await storage.openPublishAttempt(row);
    if (attempt.id === row.id) return { attempt, replay: false };
  }
  const claimed = await claimDeadAttempt(storage, attempt, row.status, row.post);
  if (!claimed && row.post && !attempt.post && (attempt.status === 'held' || attempt.status === 'queued')) {
    // It began to wait before a waiting attempt held its post. The same request says it again, so the
    // channel owner can read it now.
    attempt = (await storage.reopenPublishAttempt(attempt.id, attempt.status, [attempt.status], row.post)) ?? attempt;
  }
  return { attempt: claimed ?? attempt, replay: !claimed };
}

const BUSY = {
  ok: false as const, code: 'PUBLISH_BUSY',
  reason: 'other posts to this channel are being counted right now; nothing was sent, so try again in a moment',
};

/** Run `work` while no other post counts against the same number, or answer null. */
async function underCapLock<T>(key: string | null, work: () => Promise<T>): Promise<T | null> {
  if (key === null) return work();
  const lock = await takeLock('publish-cap', key, CAP_LOCK);
  if (!lock) return null;
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

/** The one name of the allowance a connection draws on: its provider and the app it was made with. */
const allowanceKey = (c: ConnectionRecord): string => `allowance:${c.provider}:${c.providerClientId ?? 'node'}`;

/**
 * How much of the provider's daily allowance is used, over EVERY connection made with the same app
 * registration. The provider counts the app, not the account: three channels connected through the
 * node's own app share one number, whoever holds them and whether or not a delegation is between.
 */
async function usedOfAllowance(storage: Storage, connection: ConnectionRecord): Promise<number> {
  const app = connection.providerClientId ?? null;
  const siblings = (await storage.listConnections({ provider: connection.provider }))
    .filter(c => (c.providerClientId ?? null) === app).map(c => c.id);
  return storage.countPublishAttempts({
    connectionId: siblings, status: USES_THE_ALLOWANCE,
    since: new Date(Date.now() - SHARED_WINDOW_HOURS * 3600_000).toISOString(),
  });
}

/**
 * The format a delegated post is sent in, or the refusal. A delegation names ONE action, and a
 * thread is up to 25 posts on the owner's account under a cap that counts one: an app gets it by
 * the action for it, or because the channel owner fixed the format themselves.
 */
export function delegatedParams(
  delegation: DelegationRecord, provider: string, asked: Record<string, unknown>,
): { ok: true; params: Record<string, unknown> } | { ok: false; code: string; reason: string } {
  if (!delegation.action.startsWith('publish-')) {
    return {
      ok: false, code: 'NOT_A_PUBLISH_ACTION',
      reason: `the channel owner gave this app the action "${delegation.action}", which publishes nothing. Ask the channel owner for a publish action`,
    };
  }
  const given = LONG_FORMS.find(f => f.action === delegation.action);
  // fixed LAST. Reversing these two is how an app gets to choose the channel.
  const params: Record<string, unknown> = { ...asked, ...(given ? { format: given.format } : {}), ...delegation.fixed };
  const wanted = provider === 'x' ? LONG_FORMS.find(f => f.format === params.format) : undefined;
  if (wanted && wanted !== given && delegation.fixed.format === undefined) {
    return {
      ok: false, code: 'FORMAT_NOT_DELEGATED',
      reason: `the channel owner gave this app the action "${delegation.action}", which is one post. For ${wanted.called}, ask the channel owner to give it the action "${wanted.action}"`,
    };
  }
  return { ok: true, params };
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
  opts: { sharedDailyLimit: DailyLimit },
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

  const merged = delegatedParams(delegation, connection.provider, req.params ?? {});
  if (!merged.ok) return merged;

  const allowance = limitOf(opts.sharedDailyLimit, connection.provider);
  const cap = delegation.perUserLimit;
  // The person, not the principal that sent it: a person's agents publish on their owner's place.
  const person = ownerGhiiOf(req.publisher);
  // One lock covers both numbers. Every post against an allowance waits on the allowance's own, and
  // a delegation has one connection, so its cap is under that same lock.
  const lockKey = allowance !== null ? allowanceKey(connection)
    : cap ? `person:${delegation.id}:${person}` : null;

  const opened = await underCapLock(lockKey, async (): Promise<OpenPublishResult> => {
    // ── Per-person cap ──
    // Without it one publisher drains an allowance everyone shares.
    if (cap) {
      const used = await storage.countPublishAttempts({
        publisherOwner: person, delegationId: delegation.id, status: USES_A_PLACE,
        since: new Date(Date.now() - cap.windowHours * 3600_000).toISOString(),
      });
      if (used >= cap.count) {
        return {
          ok: false, code: 'USER_LIMIT_REACHED',
          reason: `you have used your ${cap.count} for the last ${cap.windowHours} hours`,
        };
      }
    }
    // ── The provider's allowance ──
    // It is per PROJECT rather than per user: ten publishers close the channel before lunch unless
    // somebody counts. Queued rather than refused, because tomorrow it will work.
    // The channel owner's answer comes first: a post they have not seen never waits for the allowance.
    const status: PublishStatus = delegation.moderation === 'hold' ? 'held'
      : allowance !== null && await usedOfAllowance(storage, connection) >= allowance ? 'queued' : 'in_flight';

    const { attempt, replay } = await openAttempt(storage, {
      id: randomUUID(),
      idempotencyKey: buildIdempotencyKey(req.publisher, connection.id, req.storageKey, req.caption),
      publisher: req.publisher,
      connectionId: connection.id,
      delegationId: delegation.id,
      storageKey: req.storageKey,
      // The holder's own post through an app keeps its text; another person's text is not kept here.
      ...(req.publisher === connection.principal ? { caption: req.caption.slice(0, CAPTION_KEPT) || null } : {}),
      status,
      ...(status === 'in_flight' ? {} : { post: waitingPost(req) }),
    }, req.retryUnconfirmed);
    return { ok: true, replay, attempt, connection, delegation, params: merged.params };
  });
  return opened ?? BUSY;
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
  opts: { sharedDailyLimit: DailyLimit },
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

  // The same number the delegated path counts: the provider's ceiling is per project, and a personal
  // upload spends it too.
  const allowance = limitOf(opts.sharedDailyLimit, connection.provider);
  const opened = await underCapLock(allowance !== null ? allowanceKey(connection) : null, async (): Promise<OpenPublishResult> => {
    const queued = allowance !== null && await usedOfAllowance(storage, connection) >= allowance;
    const { attempt, replay } = await openAttempt(storage, {
      id: randomUUID(),
      idempotencyKey: buildIdempotencyKey(req.publisher, connection.id, req.storageKey, req.caption),
      publisher: req.publisher,
      connectionId: connection.id,
      // No delegation: this is the account holder using their own account.
      delegationId: null,
      storageKey: req.storageKey,
      caption: req.caption.slice(0, CAPTION_KEPT) || null,
      ...(queued ? { status: 'queued', post: waitingPost(req) } : { status: 'in_flight' }),
    }, req.retryUnconfirmed);
    return {
      ok: true, replay, attempt, connection,
      // A synthetic delegation would be a lie in the store. The caller sees null and knows this was
      // nobody's errand but the owner's own.
      delegation: null as unknown as DelegationRecord,
      params: req.params ?? {},
    };
  });
  return opened ?? BUSY;
}

export type ClaimWaitingResult =
  /** `in_flight`: this caller sends it now. `queued`: approved, and the allowance is spent. */
  | { ok: true; attempt: PublishAttempt }
  | { ok: false; code: 'USER_LIMIT_REACHED' | 'PUBLISH_BUSY' | 'NO_ROOM' | 'ALREADY_ANSWERED'; reason: string };

/**
 * Take a waiting attempt to be sent now, under the same two numbers and the same lock a new post is
 * counted by. `from` is the state it waits in, and one conditional UPDATE decides who takes it, so
 * two answers at the same moment send it once. With `approved` a post the allowance has no room for
 * keeps the owner's yes and waits; without it (the job, on a post that already waits) it stays as it is.
 */
export async function claimWaitingAttempt(
  storage: Storage, attempt: PublishAttempt & { post: WaitingPost }, connection: ConnectionRecord,
  opts: { from: 'held' | 'queued'; delegation: DelegationRecord | null; sharedDailyLimit: DailyLimit; approved?: WaitingPost['approved'] },
): Promise<ClaimWaitingResult> {
  const { delegation } = opts;
  const allowance = limitOf(opts.sharedDailyLimit, connection.provider);
  const cap = delegation?.perUserLimit;
  const person = ownerGhiiOf(attempt.publisher);
  const lockKey = allowance !== null ? allowanceKey(connection) : cap && delegation ? `person:${delegation.id}:${person}` : null;
  const taken = await underCapLock(lockKey, async (): Promise<ClaimWaitingResult> => {
    if (cap && delegation) {
      const since = new Date(Date.now() - cap.windowHours * 3600_000).toISOString();
      // Counted against what was sent. The posts that wait got their places when they were asked for, and
      // after the owner lowered the limit they would otherwise all keep each other waiting.
      const used = await storage.countPublishAttempts({
        publisherOwner: person, delegationId: delegation.id, status: USES_THE_ALLOWANCE, since,
      });
      if (used >= cap.count) {
        return {
          ok: false, code: 'USER_LIMIT_REACHED',
          reason: `this person has used their ${cap.count} for the last ${cap.windowHours} hours on this channel, so the post waits`,
        };
      }
    }
    const room = allowance === null || await usedOfAllowance(storage, connection) < allowance;
    if (!room && !opts.approved) return { ok: false, code: 'NO_ROOM', reason: 'the daily allowance at the provider is spent' };
    const claimed = room
      ? await storage.reopenPublishAttempt(attempt.id, 'in_flight', [opts.from])
      : await storage.reopenPublishAttempt(attempt.id, 'queued', [opts.from], { ...attempt.post, approved: opts.approved });
    return claimed ? { ok: true, attempt: claimed } : { ok: false, code: 'ALREADY_ANSWERED', reason: 'this post was answered already' };
  });
  return taken ?? { ok: false, code: 'PUBLISH_BUSY', reason: BUSY.reason };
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
 *
 * With a limit, `usedInWindow` is the number the gate compares: every post made with the same app
 * registration. Without one it is what went over this delegation.
 */
export async function quotaStatus(
  storage: Storage, delegationId: string, sharedDailyLimit: number | null, connection: ConnectionRecord,
): Promise<QuotaStatus> {
  const usedInWindow = sharedDailyLimit !== null
    ? await usedOfAllowance(storage, connection)
    : await storage.countPublishAttempts({
      delegationId, status: USES_A_PLACE,
      since: new Date(Date.now() - SHARED_WINDOW_HOURS * 3600_000).toISOString(),
    });
  return {
    limit: sharedDailyLimit,
    usedInWindow,
    remaining: sharedDailyLimit === null ? null : Math.max(0, sharedDailyLimit - usedInWindow),
    windowHours: SHARED_WINDOW_HOURS,
  };
}
