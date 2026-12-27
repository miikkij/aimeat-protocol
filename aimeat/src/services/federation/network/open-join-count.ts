/**
 * @file src/services/federation/network/open-join-count.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One count per UTC day with a ceiling, for the admissions that nobody approves: a network's
 *   open role (network/admission.ts) and a node's open join (services/federation/introduction.ts).
 * @structure countWithinDay(storage, namespace, name, max)
 * @usage if (!await countWithinDay(storage, NETWORK_GAII, `openjoin.${network.id}`, 200)) refuse();
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of admission.ts openJoinInvite for the node's open join (security review portion 47).
 */
import type { Storage } from '../../../storage/interface.js';
import { UNCHANGED, updateRecord } from '../../record-cas.js';

/** Add one to today's count under `<name>.<day>`; false, and nothing added, when it is at `max`. */
export async function countWithinDay(storage: Storage, namespace: string, name: string, max: number): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  let counted = false;
  await updateRecord(storage, namespace, `${name}.${day}`, v => (typeof v === 'number' ? v : 0), n => {
    counted = n < max;
    return counted ? n + 1 : UNCHANGED;
  }, { tag: 'federation-open-join', ttlHours: 48 });
  return counted;
}
