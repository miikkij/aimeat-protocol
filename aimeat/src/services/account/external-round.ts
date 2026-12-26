/**
 * @file src/services/account/external-round.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's hourly round that closes an outsider's account on its last day (federation
 *   phase D.1; external.ts says what an outsider is). The ordinary deactivation closes it, so what the
 *   person wrote stays where they wrote it.
 * @structure closeEndedExternals()
 * @usage await closeEndedExternals(storage);   // server-bootstrap/service-init.ts, hourly
 * @version-history
 *   v1.2.0 — 2026-12-26 — An account that its home node or a directory had closed is closed by this node on
 *     the last day, so that party does not open it afterwards; every mark is read, not the first 5000
 *     (security review portion 72, F-b9ec1b34de, F-24c036aba8).
 *   v1.1.0 — 2026-12-16 — A mark the round closed is passed after that, so an account the operator opens
 *     again stays open (change-prover run on federation phase D).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase D.1).
 */
import type { Storage, OwnerRecord } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { deactivateOwner } from '../owner/lifecycle.js';
import { logger } from '../../utils/logger.js';
import { EXTERNAL_GAII, markExternalClosed, type ExternalMark } from './external.js';

/**
 * True when the closing of the account can be lifted without this node: the person's home node lifts its
 * own (`federation:`), and an organisation's directory lifts its own (`sso:`).
 */
function closedByAnotherParty(acct: OwnerRecord): boolean {
  return /^(?:federation|sso):/.test(acct.disabledBy ?? '');
}

/** The hourly round: close each outsider account whose day has come. Never throws; answers how many. */
export async function closeEndedExternals(storage: Storage): Promise<number> {
  let n = 0;
  const now = new Date().toISOString();
  let marks: Awaited<ReturnType<typeof listAllMemoryPages>>['items'];
  try {
    marks = (await listAllMemoryPages(storage, { prefix: 'external.', ownerPrefix: EXTERNAL_GAII })).items;
  } catch (err) {
    logger.warn('The outsider accounts were not read; the next round tries again', { error: (err as Error).message });
    return 0;
  }
  for (const rec of marks) {
    const mark = rec.value as ExternalMark | null;
    if (rec.ownerGaii !== EXTERNAL_GAII || !mark || mark.until > now || mark.closedAt) continue;
    const owner = rec.key.slice('external.'.length);
    try {
      const acct = await storage.getOwner(owner);
      // deactivateOwner makes the closing of another party this node's, so that party does not lift it.
      if (acct && (!acct.disabledAt || closedByAnotherParty(acct))) { await deactivateOwner(storage, owner, 'external-ended'); n++; }
      await markExternalClosed(storage, owner);
    } catch (err) {
      logger.warn('An outsider account could not be closed', { owner, error: (err as Error).message });
    }
  }
  return n;
}
