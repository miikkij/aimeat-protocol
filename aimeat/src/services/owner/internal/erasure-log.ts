/**
 * @file src/services/owner/internal/erasure-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The line an erasure writes about itself. The erasure is a data subject request the node carried
 *   out (GDPR art. 17): it logs itself in the node's request list, so the operator can show it was done and when
 *   (plan doc-mvlftkh9zmc9, C4.3). The account name is kept there as the proof of the request, and nothing else
 *   about the person. A restore of a backup from before reads the same line, and erases the account again
 *   (storage/backup/erased-accounts.ts).
 * @structure logErasure(storage, nodeId, name)
 * @usage if (!pending) await logErasure(storage, nodeId, name);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Moved out of services/owner/erasure.ts, which had reached the 800-line limit.
 */
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { appendRequest } from '../../compliance-record/docs.js';

/** `at`: when the erasure was done (ISO), now without it. Never throws: the erasure is done, and a line that was not written is in the log of the server. */
export async function logErasure(storage: Storage, nodeId: string, name: string, at = new Date().toISOString()): Promise<void> {
  await appendRequest(storage, nodeId, { kind: 'node' }, {
    kind: 'erasure', subject: name, receivedAt: at, status: 'done', closedAt: at, channel: 'node', auto: true,
  }).catch(err => logger.warn('owner-erasure: the erasure was not logged as a data subject request', { name, error: String(err) }));
}
