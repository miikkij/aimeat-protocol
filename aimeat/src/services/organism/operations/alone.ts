/**
 * @file src/services/organism/operations/alone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an organism has only ever had one account in it, so that its content is that
 *   account's own text. The others' text notice on an MCP answer asks (mcp/others-text-notice.ts).
 * @structure aloneInOrganism(storage, owner, organismId)
 * @usage alone: (id, owner) => aloneInOrganism(storage, owner, id)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

/**
 * Whether the organism has only ever had this account (`owner@node`): no other member now, and no
 * other membership kept from before. A failed read answers no, so the answer is marked.
 */
export async function aloneInOrganism(storage: Pick<Storage, 'getOrganism' | 'listMembers'>, owner: string, organismId: string): Promise<boolean> {
  // The record lists its members by bare account name, its owners by GHII.
  const isOwn = (who: string): boolean => (who.includes('@') ? ownerGhiiOf(who) : `${who}${owner.slice(owner.indexOf('@'))}`) === owner;
  try {
    const organism = await storage.getOrganism(organismId);
    if (!organism || ![organism.createdBy, ...organism.owners, ...organism.members].every(isOwn)) return false;
    return (await storage.listMembers(organismId)).every(m => m.status === 'invited' || isOwn(m.ghii));
  } catch (err) {
    logger.warn('others-text: the members of an organism could not be read; its answer is marked', { organism: organismId, error: String(err) });
    return false;
  }
}
