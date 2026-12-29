/**
 * @file src/services/notifications/retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many notices there may be: what one sender may write to one person in a minute, and
 *   how many notices one person keeps. notify() asks both, so POST /v1/notifications, aimeat_notify and
 *   an extension's ctx.notify share one count.
 *
 *   Notices do not count in the recipient's memory keys (storage/memory-totals.ts), because other
 *   accounts cause them, so this is their own bound. Past it the oldest read or answered ones go
 *   first, then the oldest unread ones. A question that still waits for its answer never goes.
 * @structure
 *   - SENDER_NOTICE_LIMIT, takeSenderTurn(recipientGhii, source, sentFor): the per-sender limit
 *   - MAX_KEPT_NOTICES, trimNotices(storage, recipientGhii, prefix): the kept number
 *   - isOpenQuestion(notice)
 * @usage const turn = await takeSenderTurn(ghii, source); await trimNotices(storage, ghii, NOTIF_PREFIX);
 * @version-history
 *   v1.1.1 -- 2026-12-29 -- The notice of a followed document is no open question, whatever button it has.
 *   v1.1.0 -- 2026-12-26 -- A notice the node writes for a person who sends it to others counts for that person
 *     (F-fab6846dd5).
 *   v1.0.0 -- 2026-12-22 -- Initial (security review portion 32, F-a68aeef88b, F-fff3296da0, F-cb455e921e).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { accountLimiter, type AccountTurn } from '../account/limits.js';
import { senderKey, type NotifSource } from './settings.js';
import { FOLLOW_NOTICE_TYPE } from './withheld.js';

/** Notices one app, agent, outside app or extension may write to one person: as many as messages in a minute. */
export const SENDER_NOTICE_LIMIT = { windowMs: 60_000, max: 30 };

const senderLimiter = accountLimiter('limit:notice-sender', SENDER_NOTICE_LIMIT, (max, s) =>
  `This sender has written ${max} notifications to this person in the last minute, which is the most one sender may write. `
  + `Try again in ${s} seconds, or put several things in one notification.`, key => key);

/**
 * One notice of this sender counted, or the refusal. The node's own notices and the owner's own are not
 * counted, except one the node writes for a person who sends it to somebody else (`sentFor`, their GHII).
 */
export async function takeSenderTurn(recipientGhii: string, source: NotifSource, sentFor?: string): Promise<AccountTurn> {
  if (sentFor && sentFor !== recipientGhii) return senderLimiter(`${recipientGhii} person:${sentFor}`);
  if (source.kind === 'aimeat' || source.kind === 'owner') return { ok: true, account: recipientGhii };
  return senderLimiter(`${recipientGhii} ${senderKey(source)}`);
}

/** The most notices one person keeps. They live 90 days, so this is over fifty a day. */
export const MAX_KEPT_NOTICES = 5000;
/** What a trim leaves, so that a full inbox is not trimmed again at every notice. */
const KEPT_AFTER_TRIM = 4500;

type Kept = { type?: string; read?: boolean; answered?: unknown; ref?: string; actions?: Array<{ kind?: string }> } | null;

/**
 * Whether the notice asks something that nobody has answered: a question of a flow, or a button that decides
 * one. The button of a followed document's notice stops the follow and answers nothing, so that notice ages as others do.
 */
export function isOpenQuestion(notice: Kept): boolean {
  if (!notice || notice.answered || notice.type === FOLLOW_NOTICE_TYPE) return false;
  return !!notice.ref || (notice.actions ?? []).some(a => a?.kind === 'api');
}

/** Remove the oldest notices past the kept number. Best-effort: the notice just written stays either way. */
export async function trimNotices(storage: Storage, recipientGhii: string, prefix: string): Promise<number> {
  try {
    if (await storage.countMemory([recipientGhii], { prefix }) <= MAX_KEPT_NOTICES) return 0;
    const rows = (await storage.listMemory(recipientGhii, { prefix })).sort((a, b) => a.key.localeCompare(b.key));
    const excess = rows.length - KEPT_AFTER_TRIM;
    const settled = (r: MemoryRecord): boolean => !!(r.value as Kept)?.read || !!(r.value as Kept)?.answered;
    const free = rows.filter(r => !isOpenQuestion(r.value as Kept));
    const going = [...free.filter(settled), ...free.filter(r => !settled(r))].slice(0, Math.max(0, excess));
    if (!going.length) return 0;
    const removed = await storage.bulkDeleteMemory(going.map(r => ({ ownerGaii: recipientGhii, key: r.key })));
    logger.info('notifications: the oldest notices removed at the kept limit', { recipient: recipientGhii, kept: MAX_KEPT_NOTICES, removed });
    return removed;
  } catch (err) {
    logger.warn('notifications: the kept limit was not applied this time', { recipient: recipientGhii, error: String(err) });
    return 0;
  }
}
