/**
 * @file src/services/handover/staff-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a memory record of somebody else's is shown to an operator or a moderator. One answer for
 *   the operator's memory page (routes/admin/memory.ts) and the content review of a report
 *   (services/content-review/kinds.ts):
 *     - another person's handover topic is not shown at all: it is theirs alone until they hand it over;
 *     - a customer due diligence record of an organism where the reader does none is not shown: the operator gets
 *       the numbers alone (services/kyc/staff-view.ts);
 *     - every other value goes through the one presentation of a memory value (classification reader,
 *       credential mask, a notice without the message it quotes; services/classification/present-memory.ts).
 *   Whether the caller may read other people's records is the caller's own check.
 * @structure othersTopic() · memoryForStaff()
 * @usage
 *   const shown = await memoryForStaff({ storage, config }, req.auth!, stored);
 *   if (shown === 'topic') return refuse(403); if (!shown) return notFound();
 * @version-history
 *   v1.1.0 — 2026-12-30 — A customer due diligence record is shown only to who does it (security review portion 98).
 *   v1.0.0 — 2026-12-28 — Initial: moved from routes/admin/memory.ts (security review portion 85, A-2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { presentMemory, type PresentableMemory } from '../classification/present-memory.js';
import { readerFor, type ReaderAuth } from '../classification/reader.js';
import { callerFromAuth } from '../caller-context.js';
import { kycForStaff } from '../kyc/staff-view.js';
import { isKycKey } from '../kyc/store.js';
import { isTopicRecord } from './contract.js';

/** Is this record a handover topic of somebody other than the reader (`mine`, the resolved identity)? */
export function othersTopic(mine: string, record: PresentableMemory): boolean {
  return record.ownerGaii !== mine && isTopicRecord(record.key, record.value);
}

/** The record as this reader may see it, null when they may not see it, or 'topic' for another person's handover topic. */
export async function memoryForStaff<T extends PresentableMemory>(
  deps: { storage: Storage; config: AimeatConfig }, auth: ReaderAuth, record: T,
): Promise<T | null | 'topic'> {
  const { storage, config: { nodeId } } = deps;
  if (othersTopic(resolveIdentity(auth, nodeId), record)) return 'topic';
  if (isKycKey(record.key) && !(await kycForStaff(deps, callerFromAuth({ ...auth, scopes: auth.scopes ?? [] }, nodeId, storage))).shows(record.ownerGaii, record.key)) return null;
  return presentMemory(readerFor(deps, auth), record);
}
