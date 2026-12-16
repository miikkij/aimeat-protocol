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
 *   v1.1.0 — 2026-12-16 — A mark the round closed is passed after that, so an account the operator opens
 *     again stays open (change-prover run on federation phase D).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase D.1).
 */
import type { Storage } from '../../storage/interface.js';
import { deactivateOwner } from '../owner/lifecycle.js';
import { logger } from '../../utils/logger.js';
import { EXTERNAL_GAII, markExternalClosed, type ExternalMark } from './external.js';

/** The hourly round: close each outsider account whose day has come. Never throws; answers how many. */
export async function closeEndedExternals(storage: Storage): Promise<number> {
  let n = 0;
  const now = new Date().toISOString();
  for (const rec of await storage.listMemory(EXTERNAL_GAII, { prefix: 'external.', limit: 5000 })) {
    const mark = rec.value as ExternalMark | null;
    if (!mark || mark.until > now || mark.closedAt) continue;
    const owner = rec.key.slice('external.'.length);
    try {
      const acct = await storage.getOwner(owner);
      if (acct && !acct.disabledAt) { await deactivateOwner(storage, owner, 'external-ended'); n++; }
      await markExternalClosed(storage, owner);
    } catch (err) {
      logger.warn('An outsider account could not be closed', { owner, error: (err as Error).message });
    }
  }
  return n;
}
