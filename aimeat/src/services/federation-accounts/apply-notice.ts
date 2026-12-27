/**
 * @file src/services/federation-accounts/apply-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a node does with an account notice it took (notice.ts checked it): the member
 *   account of the person it names, if its home manages it here (`managedBy: federation:<node>`), is
 *   erased with the same eraseOwner every account here goes through, or deactivated and reactivated
 *   with the same lifecycle calls. A closing this node's own operator made is not lifted by the home.
 *   Kept apart from notice.ts, which the erasure and the lifecycle import to tell peers, so neither
 *   side imports the other (import cycles).
 * @structure applyAccountNotice()
 * @usage
 *   const applied = await applyAccountNotice(storage, config, checked.notice);   // routes/federation-sync/account-notice.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — A notice that names when the erased account was made touches the account of that person alone
 *     (security review portion 46, F-d21cb8b769).
 *   v1.0.0 — 2026-12-13 — Extracted from notice.ts (import cycles through the erasure and the lifecycle).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { eraseOwner } from '../owner/erasure.js';
import { deactivateOwner, reactivateOwner } from '../owner/lifecycle.js';
import { logger } from '../../utils/logger.js';
import type { AccountNoticeAction } from '../federation/member-account/notice.js';
import type { GHIIRecord } from '../../storage/types/identity.js';
import { FEDERATION_FORMER_KEY, FEDERATION_SINCE_KEY, findMemberAccount, sameTime } from '../member-account/lookup.js';

/**
 * The member account the notice is about: the one of the address it names. With `accountCreatedAt` the home
 * says the address has a new holder there, so the account is the one made for the home account of that time:
 * the one of the address, unless it was made for another time, or the one a newcomer's sign-in closed
 * (account.ts retireFormerAccount).
 */
async function accountOfNotice(storage: Storage, notice: { ghii: string; accountCreatedAt?: string }): Promise<GHIIRecord | null> {
  const found = await findMemberAccount(storage, notice.ghii);
  if (!notice.accountCreatedAt) return found;
  const madeFor = (r: GHIIRecord) => sameTime(r.externalIdentities?.[FEDERATION_SINCE_KEY], notice.accountCreatedAt);
  if (found && madeFor(found) !== false) return found;
  const former = await storage.getGHIIByExternalId(FEDERATION_FORMER_KEY, notice.ghii);
  return former && madeFor(former) !== false ? former : null;
}

/**
 * Do what the notice says to the member account of the person it names, if this node holds one that
 * its home manages. Answers what was done; `none` when there is no such account.
 */
export async function applyAccountNotice(
  storage: Storage, config: AimeatConfig, notice: { ghii: string; action: AccountNoticeAction; homeNode: string; accountCreatedAt?: string },
): Promise<{ done: AccountNoticeAction | 'none'; account?: string }> {
  const found = await accountOfNotice(storage, notice);
  if (!found) return { done: 'none' };
  const owner = await storage.getOwner(found.ownerName);
  if (!owner || owner.managedBy !== `federation:${notice.homeNode}`) return { done: 'none' };
  if (notice.action === 'erased') {
    await eraseOwner(storage, config.nodeId, owner.name, config);
  } else if (notice.action === 'deactivated') {
    if (!owner.disabledAt) await deactivateOwner(storage, owner.name, `federation:${notice.homeNode}`);
  } else {
    // Only a closing the home made is lifted by the home; one this node's operator made stays.
    if (owner.disabledBy === `federation:${notice.homeNode}`) await reactivateOwner(storage, owner.name);
    else return { done: 'none', account: owner.name };
  }
  logger.info('A member account followed its home\'s account notice', { home: notice.ghii, account: owner.name, action: notice.action });
  return { done: notice.action, account: owner.name };
}
