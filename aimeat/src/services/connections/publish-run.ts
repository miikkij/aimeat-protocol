/**
 * @file publish-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Publishing to the caller's OWN connection, end to end, in ONE place (TARGET-057).
 *
 *   WHY THIS FILE EXISTS. There are two ways a post leaves this node — a person presses send, and a
 *   schedule comes due — and they must be the same code. A scheduler with its own copy of "open the
 *   gate, refresh the credential, call the recipe, record the outcome" is a scheduler that will
 *   eventually skip the gate, and skipping the gate is how the same video is published twice. On a
 *   provider that charges per post that is also a second bill.
 *
 *   THE GATE IS NOT OPTIONAL AND IT IS NOT HERE AS A COURTESY. openOwnPublish() writes the attempt
 *   BEFORE anything leaves, keyed deterministically on publisher + connection + file + caption. That
 *   ordering is what makes a retry safe, and it is the reason the sweeper needs no lock of its own: a
 *   sweep that dies mid-send leaves its row pending, the next tick re-enters, and the gate answers
 *   `replay` with the first attempt's outcome instead of publishing again.
 *
 *   HELD AND QUEUED ARE OUTCOMES, NOT ERRORS. `held` is moderation and `queued` is a spent provider
 *   allowance. A caller that reports either as a failure teaches the next layer to retry, which makes
 *   both worse. They come back as ok:true with a status. waiting-send.ts sends them later through
 *   finishPublish, the half every publish has.
 *
 *   ONE LAST HALF. finishPublish() is everything after the gate: the replay, the waiting states, the
 *   credential, the recipe and the record of what came of it. The delegated path
 *   (routes/connections.ts) has a gate of its own and calls the same function.
 * @structure PublishRunInput · PublishRunOutcome · FinishedPublish · finishPublish · runOwnPublish
 * @usage import { runOwnPublish, finishPublish } from './publish-run.js';
 * @version-history
 *   v1.5.0 — 2026-12-25 — A post that starts to wait for the channel owner tells them so, once
 *     (security review, decisions of portions 53 and 54).
 *   v1.4.0 — 2026-12-25 — finishPublish: the own and the delegated path share the half after the
 *     gate, so an answer has the same address on both. An outcome nobody confirmed is recorded as
 *     `unconfirmed` (PUBLISH_UNCONFIRMED) and `retryUnconfirmed` sends it again (security review
 *     portion 54).
 *   v1.3.1 — 2026-10-05 — The file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.3.0 — 2026-09-29 — The stored file passes the classification component's leave() before the
 *     gate opens an attempt (TARGET-082 V4): a file whose label may not leave its organism is
 *     refused with CLASSIFIED and nothing is published. `reader` is the caller's; the scheduler,
 *     which has no caller, gets the node's own reader for the publisher.
 *   v1.2.0 — 2026-09-08 — The first publish reports no `url` for an empty externalRef, as the replay
 *     had since v1.1.0; the two answers for one outcome had differed.
 *   v1.1.0 — 2026-08-08 — A replay reports no `url` for an empty externalRef. LinkedIn answers a
 *     successful share without a URN header, so `''` reached callers and every truthiness check
 *     downstream drew it as a link to nothing.
 *   v1.0.0 — 2026-08-02 — LÄHETIN phase 2: extracted from the publish route so the scheduler can
 *     take the identical path rather than a second copy of it.
 */

import type { ConnectionRecord, PublishAttempt } from '../../models/connection-schemas.js';
import { findProvider } from './providers.js';
import { openOwnPublish, type DailyLimit, type StoredFileRecord } from './publish-gate.js';
import { tellPostWaits } from './waiting-notices.js';
import { announceConnectionChange } from './live.js';
import { ensureFreshCredential } from './refresh.js';
import { publishToProvider } from './internal/publish.js';
import type { ConnectContext } from './oauth.js';
import { systemReader, type ContentReader } from '../classification/reader.js';
import { fileTarget } from '../classification/labels.js';

export interface PublishRunInput {
  /** Resolved identity. Never a client-supplied id. */
  publisher: string;
  connectionId: string;
  /** A key in the publisher's OWN storage. Empty string when the post carries no file. */
  storageKey: string;
  caption: string;
  params: Record<string, unknown>;
  /**
   * The classification reader of whoever asked (TARGET-082). Absent on the scheduled path, which has
   * no caller: the node's own reader for the publisher is used there.
   */
  reader?: ContentReader;
  /** Send an `unconfirmed` post again. The person's decision, so the scheduler never sets it. */
  retryUnconfirmed?: boolean;
}

/** What the gate opened, or found already standing. */
export interface OpenedPublish {
  replay: boolean;
  attempt: PublishAttempt;
  connection: ConnectionRecord;
  params: Record<string, unknown>;
}

/** What came of an opened post. `url` is absent when there is no address: never an empty string. */
export type FinishedPublish =
  | { ok: true; replay: boolean; attempt: PublishAttempt; url?: string }
  | {
    ok: false; code: string; reason: string; attemptId: string;
    /** `account`: the connection could not be used, so nothing was sent. `provider`: its answer. */
    stage: 'account' | 'provider';
    /** The part that is public, when a thread stopped half way. */
    url?: string;
  };

/** The provider's daily allowance by its name, for the gate (one lookup for both paths). */
export const dailyLimitOf = (ctx: ConnectContext): DailyLimit =>
  provider => findProvider(ctx.providers, provider)?.sharedDailyLimit ?? null;

/** What a caller does to send an unconfirmed post again, said in every answer that refuses one. */
const HOW_TO_RETRY = 'To send it again anyway, publish the same post with retry_unconfirmed: true';

export type PublishRunOutcome =
  | {
    ok: true;
    attempt: PublishAttempt;
    /** True when the gate recognised this exact work: nothing further was published. */
    replay: boolean;
    /** Where it landed, when it landed. Absent for held/queued/replay-of-unfinished. */
    url?: string;
  }
  | {
    ok: false;
    code: string;
    reason: string;
    /** 404 when the connection is not the caller's, 400 otherwise. The route maps it. */
    notFound: boolean;
    /** Set when the file's classification keeps it on this node (code CLASSIFIED): a 403. */
    classified?: boolean;
    /** Set when an attempt WAS opened and then failed — so a caller can record which one. */
    attemptId?: string;
    /** The part that is public, when a thread stopped half way. */
    url?: string;
  };

/**
 * Everything after the gate, for the own and the delegated path: answer a repeat with the first
 * attempt's outcome, leave a waiting one waiting, or send the post and record what came of it.
 */
export async function finishPublish(
  ctx: ConnectContext, opened: OpenedPublish,
  post: { caption: string; file: { bytes: Buffer; mimeType: string; name: string } | null },
): Promise<FinishedPublish> {
  const { storage } = ctx;
  const { attempt, connection } = opened;

  // A repeat of work already opened. The first attempt's outcome IS the answer; starting a second
  // publish here is the double post this whole mechanism exists to prevent.
  //
  // The caller must read `attempt.status`, never the absence of an error: a replay says "nothing was
  // published NOW", which is a different sentence from "it is out there". An empty externalRef is
  // reported as no url at all — LinkedIn answers a successful share without a URN header, so `''`
  // reaches here and `'' ?? undefined` stays `''`, which every truthiness check downstream reads as
  // a link and renders as nothing.
  if (opened.replay) {
    return { ok: true, replay: true, attempt, url: attempt.externalRef || undefined };
  }
  if (attempt.status === 'held' || attempt.status === 'queued') {
    if (attempt.status === 'held') await tellPostWaits(ctx, attempt, connection);
    announceConnectionChange(connection.principal);
    return { ok: true, replay: false, attempt };
  }

  const fresh = await ensureFreshCredential(ctx, connection.id);
  if (!fresh.ok) {
    await storage.updatePublishAttempt(attempt.id, { status: 'failed', error: fresh.reason });
    return { ok: false, stage: 'account', code: fresh.code, reason: fresh.reason, attemptId: attempt.id };
  }

  const provider = findProvider(ctx.providers, fresh.connection.provider);
  if (!provider) {
    const reason = 'that provider is no longer configured on this node';
    await storage.updatePublishAttempt(attempt.id, { status: 'failed', error: reason });
    return { ok: false, stage: 'account', code: 'PROVIDER_GONE', reason, attemptId: attempt.id };
  }

  const outcome = await publishToProvider({
    provider,
    connection: fresh.connection,
    credential: fresh.credential,
    caption: post.caption,
    params: opened.params,
    file: post.file,
    // Instagram fetches the file from an address; the node's own is where it serves it.
    publicBase: ctx.config.baseUrl,
  });

  if (outcome.ok) {
    await storage.updatePublishAttempt(attempt.id, { status: 'done', externalRef: outcome.externalRef });
    await storage.touchConnectionOk(connection.id);
    // The same guard as the replay branch: a share LinkedIn answered without a URN is a success
    // with no link, on the first call as much as on the retry (2026-09-08, e2e-publish-upstreams).
    return {
      ok: true, replay: false,
      attempt: (await storage.getPublishAttempt(attempt.id)) ?? attempt, url: outcome.externalRef || undefined,
    };
  }

  // `rejected` never retries; `failed` may. The distinction is the provider's, not ours. What may be
  // public is neither: it is `unconfirmed`, it names the public part when one is known, and it waits
  // for the caller's word before it is sent again (publish-gate.ts openAttempt).
  await storage.updatePublishAttempt(attempt.id, {
    status: outcome.unconfirmed ? 'unconfirmed' : outcome.permanent ? 'rejected' : 'failed',
    error: outcome.reason,
    ...(outcome.externalRef ? { externalRef: outcome.externalRef } : {}),
  });
  return {
    ok: false, stage: 'provider',
    code: outcome.permanent ? 'REJECTED' : outcome.unconfirmed ? 'PUBLISH_UNCONFIRMED' : 'PUBLISH_FAILED',
    reason: outcome.unconfirmed ? `${outcome.reason}. ${HOW_TO_RETRY}` : outcome.reason,
    attemptId: attempt.id,
    ...(outcome.externalRef ? { url: outcome.externalRef } : {}),
  };
}

/**
 * Run one publish to a connection the publisher owns.
 *
 * Ordering is the contract: the file is resolved BEFORE the gate opens an attempt, because a missing
 * file is the caller's mistake and should not leave a row in flight for something that was never
 * going to be uploaded.
 */
export async function runOwnPublish(
  ctx: ConnectContext, input: PublishRunInput,
): Promise<PublishRunOutcome> {
  const { storage } = ctx;

  let file: { bytes: Buffer; mimeType: string; name: string } | null = null;
  let record: StoredFileRecord | null = null;
  if (input.storageKey) {
    const stored = await storage.getStorageFile(input.publisher, input.storageKey);
    if (!stored) {
      return {
        ok: false, notFound: true, code: 'NO_SUCH_FILE',
        reason: `you have no stored file named '${input.storageKey}'`,
      };
    }
    // The bytes go to an outside service, so the file passes leave() before the gate writes an
    // attempt: a refused file leaves no row in flight (TARGET-082).
    const reader = input.reader ?? systemReader(ctx, input.publisher);
    const { left } = await reader.leave([input.storageKey], k => fileTarget(input.publisher, k, stored.workspaceRef),
      { kind: 'external', to: `connection:${input.connectionId}` });
    if (left.length) {
      return {
        ok: false, notFound: false, code: 'CLASSIFIED', classified: true,
        reason: `'${input.storageKey}' is ${left[0]!.reason}, so it is not published`,
      };
    }
    record = stored;
    file = {
      bytes: stored.data,
      mimeType: stored.mimeType,
      name: input.storageKey.split('/').pop() ?? input.storageKey,
    };
  }

  const gate = await openOwnPublish(
    storage,
    {
      publisher: input.publisher,
      connectionId: input.connectionId,
      storageKey: input.storageKey,
      caption: input.caption,
      params: input.params,
      retryUnconfirmed: input.retryUnconfirmed,
      file: record,
    },
    { sharedDailyLimit: dailyLimitOf(ctx) },
  );
  if (!gate.ok) {
    return { ok: false, notFound: gate.code === 'NOT_FOUND', code: gate.code, reason: gate.reason };
  }
  const out = await finishPublish(ctx, gate, { caption: input.caption, file });
  return out.ok ? out : { ...out, notFound: false };
}
