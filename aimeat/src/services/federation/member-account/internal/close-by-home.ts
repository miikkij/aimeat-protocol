/**
 * @file src/services/federation/member-account/internal/close-by-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The member accounts of one home node, counted and closed together. When the operator
 *   removes that node, its people can no longer sign in here, and their accounts, agents and access
 *   tokens stay as they are. So the removal says how many there are and closes them in the same step when
 *   the operator asks for it (peer-remove-networks.ts; Jouni, 2026-12-23).
 *
 *   Each one is closed with the operator's own closing of an account (services/owner/operator-close.ts):
 *   nothing is deleted, what its buyers have paid for runs to its end, the operator trail has a line per
 *   account, and the operator opens one again on the Accounts and operators page. An account that is closed already is left
 *   as it is, and so is the account of the operator who asks.
 * @structure MEMBER_ACCOUNT_MANAGER · openMemberAccountsByHome() · openMemberAccountsOf() · closeMemberAccountsOf()
 * @usage const { closed, failed } = await closeMemberAccountsOf(storage, config, 'aimeat-bob', { by: 'alice', actorGaii });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { logger } from '../../../../utils/logger.js';
import { emitChange } from '../../../event-bus.js';
import { closeOwnerByOperator } from '../../../owner/operator-close.js';

/** What `managedBy` of a member account starts with; the home node's id follows (account.ts). */
const MEMBER_ACCOUNT_MANAGER = 'federation:';
const PAGE = 500;

/** How many open member accounts each home node has here. A node with none is not in the map. */
export async function openMemberAccountsByHome(storage: Pick<Storage, 'countOpenOwnersByManager'>): Promise<Map<string, number>> {
  const rows = await storage.countOpenOwnersByManager(MEMBER_ACCOUNT_MANAGER);
  return new Map(rows.map(r => [r.managedBy.slice(MEMBER_ACCOUNT_MANAGER.length), r.open]));
}

/** How many open member accounts of `nodeId` this node has. */
export async function openMemberAccountsOf(storage: Pick<Storage, 'countOpenOwnersByManager'>, nodeId: string): Promise<number> {
  return (await openMemberAccountsByHome(storage)).get(nodeId) ?? 0;
}

/** The operator who closes them: the account name, and the exact principal (in person, or their agent). */
export interface ClosingOperator { by: string; actorGaii: string }

/**
 * Close every open member account of `nodeId`. One account that cannot be closed does not stop the
 * others: it is counted in `failed`, and the same call again tries it again.
 */
export async function closeMemberAccountsOf(
  storage: Storage, config: AimeatConfig, nodeId: string, operator: ClosingOperator,
): Promise<{ closed: number; failed: number }> {
  let closed = 0;
  let failed = 0;
  let after: string | undefined;
  for (;;) {
    const page = await storage.listOwnersManagedBy(MEMBER_ACCOUNT_MANAGER + nodeId, { after, limit: PAGE });
    for (const owner of page) {
      if (owner.disabledAt || owner.name === operator.by) continue;
      try {
        const out = await closeOwnerByOperator(storage, config, { target: owner.name, by: operator.by, actorGaii: operator.actorGaii });
        if (out.ok) closed++; else failed++;
      } catch (err) {
        failed++;
        logger.warn('A member account of a removed server could not be closed', { account: owner.name, home: nodeId, error: String(err) });
      }
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1]!.name;
  }
  if (closed) emitChange('ghii');
  return { closed, failed };
}
