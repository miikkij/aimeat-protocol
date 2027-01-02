/**
 * @file src/services/exchange/pacing-form-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that moves the pacing amounts of stored listings, contracts and grants
 *   out of their price fields (Core PACE-05; Jouni, 2027-01-02).
 *
 *   WHY. Since 2027-01-02 a record on the morsel rail is written with its price field at 0 and the pacing
 *   amount in a field of its own (services/metered/per-call-amount.ts). A record from before is read in
 *   either form and takes the new one at its next write. A listing that nobody changes has no next write,
 *   and its record is public memory, so it would go on stating morsels as a price.
 *
 *   WHAT IT DOES. Each stored listing, contract, grant and past contract on the morsel rail whose price
 *   field holds an amount is written again in the new form, on the version that was read. Its time of
 *   change stays. A money record is not touched, and what anything is charged does not change: the readers
 *   give the services the same amount from both forms.
 *
 *   A record that changes while the step runs is read again. One that cannot be written does not keep the
 *   others: the step goes on, stays unfinished, and the next start tries again.
 * @structure PACING_FORM_KEY · storePacingApartOnce(storage, config)
 * @usage queueAfterListen('pacing amounts', () => storePacingApartOnce(storage, config));   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { eachMemoryMetaPage } from '../../storage/memory-pages.js';
import { logger } from '../../utils/logger.js';
import { NS_ENTITLEMENT, NS_ENTITLEMENT_HISTORY, NS_GRANT_PUBLIC } from '../metered/entitlements.js';
import { offeringFields, readStoredContract, storedContract, storedOffering } from '../metered/per-call-amount.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { CAS_ATTEMPTS, casPause } from '../record-cas.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const PACING_FORM_KEY = 'migrations.2027-01-02.pacing-apart-from-price';

type Fields = Record<string, unknown>;

const fieldsOf = (raw: unknown): Fields | null => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Fields : null);
const holdsAmount = (raw: unknown): boolean => typeof raw === 'number' && raw > 0;

/** The listing in the new form, or null when it is in it already or is sold for money. */
function listingApart(raw: unknown): unknown {
  const v = fieldsOf(raw);
  if (v?.unit !== 'morsels' || !holdsAmount(v.basePrice)) return null;
  return storedOffering(offeringFields(v) as { unit: string; basePrice: number });
}

/** The same for a contract, a grant or a past contract. */
function contractApart(raw: unknown): unknown {
  const v = fieldsOf(raw);
  if (v?.unit !== 'morsels') return null;
  if (!holdsAmount(v.pricePerCall) && !holdsAmount(fieldsOf(v.grant)?.listPricePerCall)) return null;
  const contract = readStoredContract(v);
  return contract ? storedContract(contract) : null;
}

/** Every kind of record with a per-call amount. A listing is in its seller's own memory, the rest in the service's namespaces. */
const KINDS: readonly { prefix: string; owner?: string; apart: (raw: unknown) => unknown }[] = [
  { prefix: 'exchange.offering.', apart: listingApart },
  { prefix: 'entitlement.', owner: NS_ENTITLEMENT, apart: contractApart },
  { prefix: 'entgrant.', owner: NS_GRANT_PUBLIC, apart: contractApart },
  { prefix: 'me-hist.', owner: NS_ENTITLEMENT_HISTORY, apart: contractApart },
];

/** Write one record in the new form. Answers whether it was written; throws when it changed at every try. */
async function storeApart(storage: Storage, at: Pick<MemoryRecord, 'ownerGaii' | 'key'>, apart: (raw: unknown) => unknown): Promise<boolean> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const rec = await storage.getMemory(at.ownerGaii, at.key);
    const value = rec && apart(rec.value);
    if (!rec || !value) return false;
    if (await storage.setMemoryIfVersion({ ...rec, value, version: rec.version + 1 }, rec.version)) return true;
    await casPause(attempt);
  }
  throw new Error('the record changed at every try');
}

/**
 * Move the pacing amounts out of the price fields, once on this node.
 * @returns how many records changed, or null on a node that ran the step before
 */
export async function storePacingApartOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<{ moved: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, PACING_FORM_KEY);
  if (!claim) return null;
  let moved = 0;
  let failed = 0;
  try {
    for (const { prefix, owner, apart } of KINDS) {
      for await (const page of eachMemoryMetaPage(storage, { prefix, archived: 'include', ...(owner ? { ownerPrefix: owner } : {}) })) {
        for (const at of page) {
          // ownerPrefix also matches a namespace that only starts with the same letters.
          if (owner && at.ownerGaii !== owner) continue;
          try {
            if (await storeApart(storage, at, apart)) moved++;
          } catch (err) {
            failed++;
            logger.warn('exchange: a pacing amount is still in a price field', { owner: at.ownerGaii, key: at.key, error: String(err) });
          }
        }
      }
    }
    if (failed) throw new Error(`${failed} record(s) could not be written; ${moved} were`);
    await claim.finish({ at: new Date().toISOString(), moved });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (moved) logger.info(`exchange: the pacing amounts of ${moved} stored record(s) are apart from their price fields now`);
  return { moved };
}
