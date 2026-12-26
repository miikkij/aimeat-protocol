/**
 * @file src/services/federation/network/internal/agreement-usable.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agreements of a membership that hold now, checked each time they are used: both hubs
 *   signed, one side is this member's network under the hub key it holds, not ended, inside the term.
 *   A file of its own, because a hub lookup (hub-lookup.ts) reads it and member.ts asks for one.
 * @structure UsableAgreement · usableAgreements()
 * @usage
 *   const a = (await usableAgreements(m)).find(x => x.id === id);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of agreement-member.ts, unchanged (security review portion 47).
 */
import { readAgreement, readAgreementEnd, type AgreementSide, type NetworkAgreement } from '../agreement.js';
import type { Membership } from '../store.js';

export interface UsableAgreement { id: string; document: NetworkAgreement; mine: AgreementSide; theirs: AgreementSide }

/** The agreements of membership `m` that hold now: doubly signed, not ended, inside their term. */
export async function usableAgreements(m: Membership, now = Date.now()): Promise<UsableAgreement[]> {
  const out: UsableAgreement[] = [];
  for (const a of m.agreements ?? []) {
    const read = await readAgreement(a.signed, { network: m.network, hub: m.hub, hubKey: m.hubPublicKey });
    if (!read.ok || read.document.id !== a.id) continue;
    if (a.end && (await readAgreementEnd(a.end, read.document)).ok) continue;
    if (Date.parse(read.document.valid_until) <= now) continue;
    out.push({ id: a.id, document: read.document, mine: read.mine, theirs: read.theirs });
  }
  return out;
}
