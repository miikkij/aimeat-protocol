/**
 * @file src/services/connections/waiting-send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer to a post that waits on a person's account, and the round that sends what
 *   waited for the provider's daily allowance (TARGET-057). REST, the MCP tool, the CLI and the Access
 *   page all answer here.
 *
 *   THE ANSWER NAMES THE POST AS IT WAS READ. It carries the fingerprint of the post the person had on
 *   the screen. When the post is another one by now (the file was replaced, the permission's fixed
 *   parameters were changed), nothing happens and the answer is the post as it is now (POST_CHANGED).
 *
 *   SENT ONCE. One conditional UPDATE takes the attempt out of its wait (publish-gate.ts
 *   claimWaitingAttempt), so of two answers at the same moment one sends and the other hears that it
 *   was answered. What is sent goes through finishPublish, the last half of every publish.
 *
 *   NEVER FOR ITSELF. An agent of the account may answer as the person can, except a post it made.
 *
 *   THE ROUND (services/core-jobs/core-jobs.ts, every ten minutes) sends a queued post when there is room again,
 *   oldest first; it puts one back to the owner when the owner has to read it (first); and it closes a
 *   post whose account, permission or maker is gone.
 * @structure answerWaitingPost(deps, caller, id, answer) · answerFields(out) · sendDuePosts(deps) ·
 *   endWaitsOfMaker(deps, publisher, before)
 * @usage const out = await answerWaitingPost({ storage, config }, caller, id, { decision: 'approve', fingerprint });
 * @version-history
 *   2026-12-25 — endWaitsOfMaker, for the removal of an agent and of an outside app (security review
 *     portion 55, change-prover).
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { ConnectionRecord, PublishAttempt, WaitingPost } from '../../models/connection-schemas.js';
import { logger } from '../../utils/logger.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import type { CallerContext } from '../caller-context.js';
import { requireEncryptionKey } from './credential.js';
import { announceConnectionChange } from './live.js';
import type { ConnectContext } from './oauth.js';
import { withOutsideRisk } from './outside-content.js';
import { buildOutboundProviders } from './providers.js';
import { claimWaitingAttempt } from './publish-gate.js';
import { dailyLimitOf, finishPublish, type FinishedPublish } from './publish-run.js';
import { closePostQuestion, tellMaker, tellPostWaits, WAITING_POSTS_LINK, type PostEnd } from './waiting-notices.js';
import {
  answersFor, endedStop, isWaiting, loadWaitingPost, MAKER_GONE, NO_SUCH_POST, postOnOwnAccount, viewOf, wordsOf,
  type LoadedPost, type PostStop, type Refusal, type WaitingDeps,
} from './waiting-posts.js';

export interface PostAnswer { decision: 'approve' | 'refuse'; fingerprint: string }

export type AnswerResult =
  | Refusal
  | {
    ok: true;
    /** `sent`; `queued`: approved, and it goes out when the daily allowance has room; `refused`. */
    result: 'sent' | 'queued' | 'refused';
    attempt_id: string;
    /** The post's address at the provider, when it gives one. */
    url?: string;
  };

/** An answer as REST and MCP give it. */
export function answerFields(out: Extract<AnswerResult, { ok: true }>): { result: string; attempt_id: string; url?: string } {
  return { result: out.result, attempt_id: out.attempt_id, ...(out.url ? { url: out.url } : {}) };
}

const ANSWERED: Refusal = { ok: false, status: 409, code: 'ALREADY_ANSWERED', reason: 'This post was answered already. Read the list again to see what still waits.' };

/** The service context every send needs, or why there is none. */
function sendingContext(deps: WaitingDeps): ConnectContext | Refusal {
  const { storage, config } = deps;
  if (!config.connectionsEnabled) {
    return { ok: false, status: 503, code: 'CONNECTIONS_DISABLED', reason: 'Outbound connections are not enabled on this node (AIMEAT_CONNECTIONS_ENABLED), so nothing can be sent. The post keeps waiting, and you can refuse it.' };
  }
  const key = requireEncryptionKey(config);
  if (!key) {
    return { ok: false, status: 503, code: 'NO_ENCRYPTION_KEY', reason: 'This node has no encryption key configured, so it cannot read the credential to send with. Set AIMEAT_ENCRYPTION_KEY.' };
  }
  return { storage, config, providers: buildOutboundProviders(config), key };
}

/** The account and the maker's pages read the list and the history again. */
function announce(attempt: PublishAttempt, connection: ConnectionRecord | null): void {
  if (connection) announceConnectionChange(connection.principal);
  announceConnectionChange(attempt.publisher);
}

/** Send a post that this caller has just claimed, and tell its maker what came of it. */
async function sendClaimed(ctx: ConnectContext, p: LoadedPost, claimed: PublishAttempt, decidedBy: string | null): Promise<FinishedPublish> {
  const { file, connection, params } = p;
  const out = await finishPublish(ctx, { replay: false, attempt: claimed, connection: connection!, params }, {
    caption: p.attempt.post!.caption,
    file: file ? { bytes: file.bytes!, mimeType: file.mimeType, name: file.name } : null,
  });
  const url = out.url ? { url: out.url } : {};
  const end: PostEnd = out.ok ? { outcome: 'sent', ...url }
    : out.code === 'PUBLISH_UNCONFIRMED' ? { outcome: 'unconfirmed', ...url }
      : { outcome: 'not_sent', reason: out.reason };
  await tellMaker(ctx, p.attempt, connection!.accountLabel, end, decidedBy);
  announce(p.attempt, connection);
  return out;
}

/** Close a post that can never be sent, and tell its maker, unless the maker is what is gone. */
async function endWait(deps: WaitingDeps, attempt: PublishAttempt, connection: ConnectionRecord | null, stop: PostStop): Promise<boolean> {
  if (!await deps.storage.endWaitingAttempt(attempt.id, 'failed', stop.reason)) return false;
  await closePostQuestion(deps, attempt, connection, 'expired', null);
  if (stop.code !== 'MAKER_GONE') {
    await tellMaker(deps, attempt, connection?.accountLabel ?? 'a disconnected account', { outcome: 'not_sent', reason: stop.reason });
  }
  announce(attempt, connection);
  return true;
}

/**
 * Close every waiting post of a removed agent or outside app. Its identity is built from its name, so a post
 * left waiting would go out as the next one of that name. A post made after `before` is that next one's.
 */
export async function endWaitsOfMaker(deps: WaitingDeps, publisher: string, before?: string): Promise<void> {
  for (const attempt of await deps.storage.listPublishAttempts({ publisher, status: ['held', 'queued'] })) {
    if (before !== undefined && attempt.createdAt > before) continue;
    await endWait(deps, attempt, (await deps.storage.getConnection(attempt.connectionId)) ?? null, MAKER_GONE);
  }
}

/** Send or refuse one waiting post, as the person or an agent of theirs answers. */
export async function answerWaitingPost(deps: WaitingDeps, caller: CallerContext, id: string, answer: PostAnswer): Promise<AnswerResult> {
  const { storage } = deps;
  const refused = answersFor(caller);
  if (refused) return refused;
  const own = await postOnOwnAccount(deps, caller, id);
  if (!own) return NO_SUCH_POST;
  const { attempt, connection } = own;
  if (!isWaiting(attempt)) return ANSWERED;
  if (!caller.inPerson && caller.principal === attempt.publisher) {
    return { ok: false, status: 403, code: 'OWN_POST', reason: 'You made this post, so the person or another agent of theirs answers it.' };
  }

  const approve = answer.decision === 'approve';
  const post = await loadWaitingPost(deps, attempt, { bytes: approve });
  const changed = post.fingerprint !== answer.fingerprint;
  // One that can never be sent is closed; there is nothing left to read again.
  if (post.stop?.ended && (approve || changed)) {
    await endWait(deps, attempt, connection, post.stop);
    return { ok: false, status: 409, code: post.stop.code, reason: post.stop.reason };
  }
  if (changed) {
    const now = await viewOf(deps, post);
    return {
      ok: false, status: 409, code: 'POST_CHANGED',
      reason: 'This post is not the one you read: it, its file or the permission it was made under changed after that. Nothing was done. Read it as it is now, and answer again.',
      details: await withOutsideRisk(deps, caller, { ref: `waiting-post:${id}`, content: wordsOf(now) }, { post: now }),
    };
  }

  if (!approve) {
    if (!await storage.endWaitingAttempt(id, 'refused', 'the owner of the account read this post and did not send it')) return ANSWERED;
    await closePostQuestion(deps, attempt, connection, 'declined', caller.principal);
    await tellMaker(deps, attempt, connection.accountLabel, { outcome: 'refused' }, caller.principal);
    await recordAgentAct(deps, caller, { act: 'post_refused', what: connection.accountLabel, link: WAITING_POSTS_LINK, subject: id });
    announce(attempt, connection);
    return { ok: true, result: 'refused', attempt_id: id };
  }

  const ctx = sendingContext(deps);
  if ('ok' in ctx) return ctx;
  if (post.stop) return { ok: false, status: 409, code: post.stop.code, reason: post.stop.reason };
  const kept = attempt.post!;
  const claim = await claimWaitingAttempt(storage, { ...attempt, post: kept }, connection, {
    from: attempt.status as 'held' | 'queued', delegation: post.delegation, sharedDailyLimit: dailyLimitOf(ctx),
    approved: { by: caller.principal, at: new Date().toISOString(), fingerprint: post.fingerprint },
  });
  if (!claim.ok) return { ok: false, status: claim.code === 'PUBLISH_BUSY' ? 503 : 409, code: claim.code, reason: claim.reason };
  await closePostQuestion(deps, attempt, connection, 'allowed', caller.principal);
  await recordAgentAct(deps, caller, { act: 'post_approved', what: connection.accountLabel, link: WAITING_POSTS_LINK, subject: id });
  if (claim.attempt.status === 'queued') {
    announce(attempt, connection);
    return { ok: true, result: 'queued', attempt_id: id };
  }
  const out = await sendClaimed(ctx, post, claim.attempt, caller.principal);
  if (!out.ok) {
    return {
      ok: false, status: out.stage === 'account' ? 409 : 502, code: out.code, reason: out.reason,
      details: { attempt_id: id, ...(out.url ? { url: out.url } : {}) },
    };
  }
  return { ok: true, result: 'sent', attempt_id: id, ...(out.url ? { url: out.url } : {}) };
}

/** A round sends this many at most, one at a time; the rest go in the next one. */
const SENT_IN_A_ROUND = 50;

/** Send what waited for a daily allowance that has room again, and close what can never be sent. */
export async function sendDuePosts(deps: WaitingDeps): Promise<{ sent: number; ended: number; toOwner: number }> {
  const { storage } = deps;
  const done = { sent: 0, ended: 0, toOwner: 0 };
  const ctx = sendingContext(deps);
  /** The allowances found spent in this round, by the provider and the app the connection was made with. */
  const spent = new Set<string>();
  let tried = 0;
  for (const attempt of (await storage.listPublishAttempts({ status: ['held', 'queued'] })).reverse()) {
    try {
      const over = await endedStop(deps, attempt);
      if (over) {
        if (await endWait(deps, attempt, over.connection, over.stop)) done.ended++;
        continue;
      }
      // One without its post began to wait before this server kept them: the same request brings it.
      if (attempt.status !== 'queued' || !attempt.post || 'ok' in ctx || tried >= SENT_IN_A_ROUND) continue;
      const connection = await storage.getConnection(attempt.connectionId);
      const allowance = connection ? `${connection.provider}:${connection.providerClientId ?? 'node'}` : '';
      if (!connection || spent.has(allowance)) continue;
      const post = await loadWaitingPost(deps, attempt, { bytes: true });
      if (post.stop) continue;
      const { approved, ...unread } = attempt.post;
      if (post.delegation?.moderation === 'hold' && approved?.fingerprint !== post.fingerprint) {
        const held = await storage.reopenPublishAttempt(attempt.id, 'held', ['queued'], unread satisfies WaitingPost);
        if (held) {
          done.toOwner++;
          await tellPostWaits(deps, held, connection);
          announce(attempt, connection);
        }
        continue;
      }
      const claim = await claimWaitingAttempt(storage, { ...attempt, post: attempt.post }, connection, {
        from: 'queued', delegation: post.delegation, sharedDailyLimit: dailyLimitOf(ctx),
      });
      if (!claim.ok) {
        if (claim.code === 'NO_ROOM') spent.add(allowance);
        continue;
      }
      tried++;
      if ((await sendClaimed(ctx, post, claim.attempt, null)).ok) done.sent++;
    } catch (err) {
      // One post that cannot be read must not keep the others from going out.
      logger.warn('connections: a waiting post was left for the next round', { attemptId: attempt.id, error: String(err) });
    }
  }
  return done;
}
