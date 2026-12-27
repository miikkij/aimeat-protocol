/**
 * @file src/services/connections/waiting-notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is told about a post that waits on a channel (TARGET-057): the owner of the channel
 *   when it starts to wait, and the one who made it when it was answered, sent or can no longer be sent.
 *
 *   The owner's notice names who asks and on which account, and opens the page where the whole post is
 *   read. It has no button that answers: the answer belongs to the post the person has read. It carries
 *   none of the post's words either, because those are someone else's.
 *   An agent is told as its agent message, a person in their own bell, an outside app in the bell of the
 *   account that runs it (the three ways services/permission/approval-standard.ts tells an asker). Never throws.
 * @structure WAITING_POSTS_LINK · waitingPostRef · makerName · tellPostWaits · closePostQuestion · tellMaker
 * @usage await tellPostWaits({ storage }, attempt, connection);
 * @version-history
 *   v1.0.1 — 2026-12-25 — tellMaker takes the node's config: the secrets of an agent's delivery targets are
 *     stored sealed (services/agent-messages/outbound-secrets.ts; security review portion 61b, F-7edfe092d0).
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ConnectionRecord, PublishAttempt } from '../../models/connection-schemas.js';
import { localAccountName, ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { askerKind, closeQuestion } from '../permission/approval-standard.js';
import type { AnswerOutcome } from '../notifications/answers.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { sendAgentV2Message } from '../agent-messages/v2-messaging.js';

/** The page that lists the posts that wait: Access, the part about accounts elsewhere. */
export const WAITING_POSTS_LINK = '/v1/profile?tab=access&section=ac-accounts';

/** With this many posts waiting the owner has had their notices; the page and the home still count them. */
const NOTICES_UP_TO = 20;

export const waitingPostRef = (attemptId: string): string => `waiting-post:${attemptId}`;

/** The name a person reads for whoever made the post: "helper (bob)" for an agent or an app, "bob" for a person. */
export function makerName(publisher: string): string {
  const account = localAccountName(ownerGhiiOf(publisher));
  const { agent } = parseGaiiLoose(publisher);
  return askerKind(publisher) !== 'person' && agent ? `${agent} (${account})` : account;
}

/** Tell the owner of the channel that a post waits for their answer. */
export async function tellPostWaits(
  deps: { storage: Storage }, attempt: PublishAttempt, connection: ConnectionRecord,
): Promise<void> {
  const { storage } = deps;
  const owner = ownerGhiiOf(connection.principal);
  try {
    if (await storage.countPublishAttempts({ channelOwner: owner, status: 'held' }) > NOTICES_UP_TO) return;
    const who = makerName(attempt.publisher);
    await notify(storage, owner, {
      type: 'connection_post_waiting',
      title: `A post waits for your answer: ${connection.accountLabel}`,
      body: `${who} made a post for your account ${connection.accountLabel}. Nothing goes out before you have read it and answered. Read it on the Access page, then send it or refuse it.`,
      link: WAITING_POSTS_LINK,
      ref: waitingPostRef(attempt.id),
      accountSince: attempt.createdAt,
      i18n: { key: 'connection_post_waiting', vars: { who, account: connection.accountLabel } },
    });
    emitChange('notifications', owner);
  } catch (err) {
    logger.warn('connections: the channel owner could not be told about a waiting post; it is on their list', { attemptId: attempt.id, error: String(err) });
  }
}

/** The owner's notice about this post shows how it ended and who answered. */
export async function closePostQuestion(
  deps: { storage: Storage }, attempt: PublishAttempt, connection: ConnectionRecord | null, outcome: AnswerOutcome, decidedBy: string | null,
): Promise<void> {
  if (!connection) return;
  const owner = ownerGhiiOf(connection.principal);
  await closeQuestion(deps, { recipients: [owner], ref: waitingPostRef(attempt.id), outcome, decidedBy })
    .catch((err: unknown) => { logger.warn('connections: the notice of an answered post still shows the question', { attemptId: attempt.id, error: String(err) }); });
}

export type PostEnd =
  | { outcome: 'sent'; url?: string }
  | { outcome: 'refused' }
  /** It left this node and the provider did not confirm it, so it may be public. */
  | { outcome: 'unconfirmed'; url?: string }
  | { outcome: 'not_sent'; reason: string };

function words(account: string, end: PostEnd): { title: string; body: string; vars: Record<string, string> } {
  if (end.outcome === 'sent') {
    return { title: `Your post is out: ${account}`, body: `The post that waited has now been sent to ${account}.`, vars: { account } };
  }
  if (end.outcome === 'refused') {
    return { title: `Your post was refused: ${account}`, body: `The owner of ${account} read your post and did not send it. Nothing was published.`, vars: { account } };
  }
  if (end.outcome === 'unconfirmed') {
    return { title: `Your post may be out: ${account}`, body: `The post that waited was sent to ${account}, and the service did not confirm it. Look at the account before you publish it again.`, vars: { account } };
  }
  return { title: `Your post was not sent: ${account}`, body: `The post that waited for ${account} was not sent. ${end.reason}`, vars: { account, reason: end.reason } };
}

/** Tell the one who made the post how its wait ended. A maker who answered it themselves is not told. */
export async function tellMaker(
  deps: { storage: Storage; config: AimeatConfig }, attempt: PublishAttempt, accountLabel: string, end: PostEnd, decidedBy: string | null = null,
): Promise<void> {
  const { publisher } = attempt;
  if (decidedBy === publisher) return;
  const { storage } = deps;
  const ownerGhii = ownerGhiiOf(publisher);
  const text = words(accountLabel, end);
  try {
    if (askerKind(publisher) === 'agent') {
      await sendAgentV2Message(storage, {
        owner: localAccountName(ownerGhii),
        from: decidedBy ?? ownerGhii,
        to: publisher,
        role: 'agent',
        contextId: attempt.id,
        parts: [
          { kind: 'text', text: `${text.title}. ${text.body}` },
          { kind: 'data', data: { attempt_id: attempt.id, ...end } },
        ],
        metadata: { kind: 'waiting-post-answer' },
      }, deps.config);
      return;
    }
    await notify(storage, ownerGhii, {
      type: `connection_post_${end.outcome}`, title: text.title, body: text.body,
      accountSince: attempt.createdAt,
      i18n: { key: `connection_post_${end.outcome}`, vars: text.vars },
    });
    emitChange('notifications', ownerGhii);
  } catch (err) {
    logger.warn('connections: the maker of a post could not be told how its wait ended; it is in their history', { attemptId: attempt.id, outcome: end.outcome, error: String(err) });
  }
}
