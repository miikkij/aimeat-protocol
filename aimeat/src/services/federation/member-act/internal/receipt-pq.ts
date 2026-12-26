/**
 * @file src/services/federation/member-act/internal/receipt-pq.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum half of a receipt (wire.ts), which decides what a forwarded call used
 *   of the person's morsels and money. Asked after the receipt's Ed25519 signature verified.
 *
 *   - This node holds no ML-DSA-65 key of the peer: nothing to check with, the receipt passes.
 *   - The receipt carries the signature: it must verify under the pinned key. The first one that does
 *     is remembered, with the key.
 *   - It carries none: refused once this peer has sent one under the key pinned now. A server of a
 *     version before 2026-12-23 signs its requests but not its receipts, so the pinned request key
 *     alone does not say that its receipts carry one.
 *
 *   Record: namespace `federation-outbox`, `receipt-pq.<node id>`: the key and the time. No person in it.
 * @structure receiptPqValid()
 * @usage if (!await receiptValid(…) || !await receiptPqValid(storage, peer, receipt)) refuse('BAD_RECEIPT');
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import type { Storage } from '../../../../storage/interface.js';
import type { PeerInfo } from '../../../federation.js';
import { mlDsaVerify } from '../../../../auth/node-pq-key.js';
import { updateRecord } from '../../../record-cas.js';
import { OUTBOX_NS } from '../../work/outbox.js';
import { receiptMessage, type ActReceipt } from '../wire.js';

interface Shown { key: string; at: string }
const recordKey = (nodeId: string) => `receipt-pq.${nodeId}`;
const parse = (v: unknown): Shown | null => (v && typeof v === 'object' && typeof (v as Shown).key === 'string' ? v as Shown : null);

/** Does the receipt carry the ML-DSA-65 signature it must? True when this peer owes none. */
export async function receiptPqValid(storage: Storage, peer: Pick<PeerInfo, 'nodeId' | 'pqPublicKey'>, receipt: ActReceipt): Promise<boolean> {
  const key = peer.pqPublicKey;
  if (!key) return true;
  const shown = parse((await storage.getMemory(OUTBOX_NS, recordKey(peer.nodeId)))?.value)?.key === key;
  if (!receipt.pq_signature) return !shown;
  if (!mlDsaVerify(key, receiptMessage(receipt), receipt.pq_signature)) return false;
  if (!shown) await updateRecord<Shown | null>(storage, OUTBOX_NS, recordKey(peer.nodeId), parse, () => ({ key, at: new Date().toISOString() }), { tag: 'federation-outbox' });
  return true;
}
