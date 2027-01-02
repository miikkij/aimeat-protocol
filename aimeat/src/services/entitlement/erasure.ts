/**
 * @file src/services/entitlement/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The exchange part of erasing an account: one step of eraseOwner
 *   (services/owner/erasure.ts). Revokes the paid contracts and the free-access grants of
 *   services/metered/entitlements.ts that the erased account is a party to.
 *
 *   WHY IT EXISTS. Contracts (namespace `metered-entitlement`, keys `entitlement.<hash>`) and grants
 *   (namespace `metered-grant`, keys `entgrant.<hash>`) live in platform-owned namespaces, keyed by a
 *   hash of the consumer's owner GHII and the (ext, action) coordinate. The storage cascade deletes
 *   by owner identity and never sees them, and an erased account name is released for reuse. A person
 *   who registers the name later has the same GHII, so the hash resolves to the same key and
 *   readEntitlementForCall authorised them on the previous holder's contract or grant. On the
 *   provider side, a new holder who installs an extension of the same name would be paid for, or
 *   would carry, the previous holder's customers.
 *
 *   WHAT CHANGES. Every record in the two namespaces whose consumerGaii names the account (the person,
 *   any agent `name#account@node`, any ecosystem app `eco:app#account@node`), and every record whose
 *   providerGhii names it, goes to state 'revoked' with a new updatedAt. A record that is already
 *   'revoked' is not written. An identity of another node (`bob@other-node`) is a different person and
 *   is not touched: the account is read with localAccountOf, run as the erasing node.
 *
 *   REVOKED, NOT DELETED. The records are the other party's ledger: a customer's spend history with
 *   the erased provider, a provider's earnings from the erased customer, the carried cost of a grant.
 *   'revoked' stops authorisation on every read path (authorizeAndCharge, budgetAllows, the grant
 *   precedence in readEntitlementForCall) and keeps the numbers. The history namespace
 *   (`metered-entitlement-history`) is append-only and is not changed.
 *
 *   WRITTEN BACK UNDER THE ROW'S OWN KEY. persistEntitlement derives the key from the value, and rows
 *   minted before v1.7.0 of metered-entitlements.ts are keyed on the exact caller rather than the
 *   owner (services/entitlement/merge.ts: "a record does not know where it lives; the scan does").
 *   Through persistEntitlement such a row would stay active and a revoked copy would be written to the
 *   owner's key, over a contract that may be someone's live one. So the scan's key and namespace are
 *   used, with the record shape persistEntitlement writes.
 *
 *   NOT HERE: rows in the bin (storage.deleteMemory). entitlement-merge deletes caller-keyed sources
 *   that it folded into an owner-keyed survivor; such a row is keyed on a hash nothing computes any
 *   more, so it authorises nothing even if restored.
 * @structure revokeEntitlementsOfAccount(storage, account, nodeId?) → EntitlementErasure ·
 *   tellOtherParties(storage, erased, account, nodeId), after the commit
 * @usage const { asConsumer, asProvider } = await revokeEntitlementsOfAccount(storage, 'bob', config.nodeId);
 * @version-history
 *   2027-01-02 — A pacing amount is stored in a field of its own, never in the price (Core PACE-05;
 *     services/metered/per-call-amount.ts); the account export gives a contract as it is stored.
 *   2026-12-27 — The other party's event is recorded after the erasure is committed (tellOtherParties). It holds
 *     that party's account, so two parties erased at once on two processes each waited for the other, and a
 *     step of one was lost.
 *   2026-12-25 — A record another writer removes while the pages are read leaves no contract out
 *     (security review portion 59, F-bc9dc1a667).
 *   2026-12-22 — The other party of a contract that ends with the account gets the event (coherence C5).
 *   2026-12-22 — The erasure ends what was paid for and marks the contract (endedByErasure), one ended before
 *     included, so the next holder of the name gets nothing of it (change-prover, portion 36).
 *   2026-12-22 — A right is revoked on its stored version (services/record-cas.ts; security review portion 36,
 *     F-8158e52bc6).
 *   2026-12-13 — entitlementsOfAccount: the same records read by the same rule, for the account's
 *     data export.
 *   v1.0.0 — 2026-10-01 — Initial: account erasure left exchange contracts and grants active for a
 *     reused account name.
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountOf, runAsNode } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { NS_ENTITLEMENT, NS_GRANT_PUBLIC, noteContractEnded, type MeteredEntitlement } from '../metered/entitlements.js';
import { heldSince } from '../metered/holder.js';
import { endPaidTerm } from '../metered/meter.js';
import { readStoredContract, storedContract } from '../metered/per-call-amount.js';

/** How many records the step revoked. A record where the account is both parties counts once, as consumer. */
export interface EntitlementErasure {
  /** Contracts and grants the account (or one of its agents or apps) held as the consumer. */
  asConsumer: number;
  /** Contracts customers held with the account, and grants it issued, as the provider. */
  asProvider: number;
  /** The contracts this erasure ended, whose other party is still to be told. */
  ended: MeteredEntitlement[];
}

/** The two live key spaces: bought contracts and provider-carried grants. History is left out on purpose. */
const SPACES: ReadonlyArray<readonly [string, string]> = [
  [NS_ENTITLEMENT, 'entitlement.'],
  [NS_GRANT_PUBLIC, 'entgrant.'],
];

/**
 * Every live record of one namespace under one key prefix, all pages. Pinned to the exact namespace,
 * because `ownerPrefix: 'metered-entitlement'` also matches `metered-entitlement-history`. Collected
 * in full before anything is written, and each page begins after the last row of the one before it, so
 * neither this erasure's writes nor another writer's move a row across a page boundary.
 */
async function scan(storage: Storage, ns: string, prefix: string): Promise<MemoryRecord[]> {
  return (await listAllMemoryPages(storage, { ownerPrefix: ns, prefix })).items.filter(r => r.ownerGaii === ns);
}

/** The local account a principal names, lowercased (owner names are lowercase), or null for another node's. */
function accountOfPrincipal(principal: unknown): string | null {
  if (typeof principal !== 'string' || !principal) return null;
  const name = localAccountOf(principal);
  return name ? name.toLowerCase() : null;
}

/** One contract or grant an account is a party to, as its data export gives it. */
export interface AccountEntitlement {
  /** `contract` (bought) or `grant` (free access a provider carries). */
  kind: 'contract' | 'grant';
  /** The account's side: it consumes, or it provides. */
  side: 'consumer' | 'provider';
  /** As it is stored: a pacing amount is in its own field, never in the price (metered/per-call-amount.ts). */
  record: unknown;
}

async function listAll(storage: Storage, account: string): Promise<AccountEntitlement[]> {
  const who = accountOfPrincipal(account);
  if (!who) return [];
  const out: AccountEntitlement[] = [];
  // What an earlier holder of the name was a party to is not this account's to export.
  const since = await heldSince(storage, account);
  for (const [ns, prefix] of SPACES) {
    for (const row of await scan(storage, ns, prefix)) {
      const ent = readStoredContract(row.value);
      if (!ent || new Date(ent.createdAt).getTime() < since) continue;
      const side = accountOfPrincipal(ent.consumerGaii) === who ? 'consumer'
        : accountOfPrincipal(ent.providerGhii) === who ? 'provider' : null;
      if (side) out.push({ kind: ns === NS_ENTITLEMENT ? 'contract' : 'grant', side, record: storedContract(ent) });
    }
  }
  return out;
}

/**
 * Every exchange contract and grant the account is a party to, revoked ones included: what
 * revokeEntitlementsOfAccount changes, read by the same rule, for the account's data export.
 */
export async function entitlementsOfAccount(storage: Storage, account: string, nodeId?: string): Promise<AccountEntitlement[]> {
  return nodeId ? runAsNode(nodeId, () => listAll(storage, account)) : listAll(storage, account);
}

async function revokeAll(storage: Storage, account: string): Promise<EntitlementErasure> {
  const result: EntitlementErasure = { asConsumer: 0, asProvider: 0, ended: [] };
  const who = accountOfPrincipal(account);
  if (!who) return result;

  for (const [ns, prefix] of SPACES) {
    for (const row of await scan(storage, ns, prefix)) {
      const ent = row.value as MeteredEntitlement | null;
      if (!ent || typeof ent !== 'object' || ent.endedByErasure) continue;
      const asConsumer = accountOfPrincipal(ent.consumerGaii) === who;
      const asProvider = !asConsumer && accountOfPrincipal(ent.providerGhii) === who;
      if (!asConsumer && !asProvider) continue;

      // On the stored version, under the key the row was found at: a call that runs now keeps its count, and
      // none of its writes brings the contract back. What was paid for ends with the account, and the mark
      // keeps the contract from the next holder of the name (services/metered/holder.ts). One the parties
      // had ended before gets the same, and keeps the time it ended.
      const nowMs = Date.now();
      await updateRecord<MeteredEntitlement | null>(storage, ns, row.key, v => (v ?? null) as MeteredEntitlement | null,
        live => (!live || live.endedByErasure ? UNCHANGED : {
          ...endPaidTerm(live, nowMs), state: 'revoked', endedByErasure: true,
          updatedAt: live.state === 'revoked' ? live.updatedAt : new Date(nowMs).toISOString(),
        }), { tag: 'metered-entitlement' });
      if (ent.state === 'revoked') continue;
      // The other party of a contract hears that it ended, after the commit. A grant is a gift and began without an event.
      if (ns === NS_ENTITLEMENT) result.ended.push(ent);
      if (asConsumer) result.asConsumer++;
      else result.asProvider++;
    }
  }
  return result;
}

/**
 * Revoke every exchange contract and grant an erased account is a party to, as consumer or as
 * provider. Uses only Storage interface calls, so both providers run the same code.
 *
 * @param storage the node storage; inside eraseOwner this runs in its transaction
 * @param account the erased account name (`bob`, or its GHII `bob@node`)
 * @param nodeId the erasing node. When given, identities are read as this node, so `bob@other-node`
 *   is not the local `bob`. Without it, the node the code runs as applies (runAsNode, setThisNodeId);
 *   with neither, localAccountOf treats every identity as local.
 */
export async function revokeEntitlementsOfAccount(
  storage: Storage, account: string, nodeId?: string,
): Promise<EntitlementErasure> {
  return nodeId ? runAsNode(nodeId, () => revokeAll(storage, account)) : revokeAll(storage, account);
}

/**
 * Tell the other party of each contract the erasure ended. Called after the erasure is committed: the
 * event holds the other party's account (services/account/late-write.ts), and inside the erasure's
 * transaction two parties that are erased at once would each hold their own and wait for the other's.
 */
export async function tellOtherParties(storage: Storage, ended: readonly MeteredEntitlement[], account: string, nodeId: string): Promise<void> {
  await runAsNode(nodeId, async () => {
    const who = accountOfPrincipal(account);
    if (who) for (const ent of ended) await noteContractEnded(storage, ent, who);
  });
}
