/**
 * @file src/services/exchange/internal/projection-ai-function.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fifth EXCHANGE source: an owner's sold AI functions (payers buyer, `sale`
 *   { price, currency }; services/ai-functions-record/contract.ts). Each one projects one money listing,
 *   kind `ai-function`, coordinate `aifn:{owner}/{name}` + `run`, as services/exchange/projection.ts
 *   projects the other kinds. A buyer accepts it with aimeat_exchange_accept, and each run is settled
 *   by the function itself (services/ai-functions/internal/sale.ts) through the shared metered chokepoint.
 *
 *   SKIPPED, with the reason on the report: a function that is not shown to everyone on the node
 *   (NOT_PUBLIC: its row is private or waits for the operator's review), and one whose record is gone
 *   (NOT_FOUND). A function that stops being sold, or is removed, is delisted by the reconcile, since
 *   no source asks for its listing any more.
 *
 *   The listing's surface names the version that was current when it was listed. A contract keys on
 *   the coordinate, not the version: a run takes the function's current version, as a caller with no
 *   pin does.
 * @structure desiredFromAiFunctions · aiFunctionNamesOf
 * @usage const desired = await desiredFromAiFunctions(storage, ownerGhii, ownerName, only, changes);
 * @version-history
 *   2026-12-25 — functionCoordinate is imported from ai-functions-record/coordinate.ts, where it moved; no change in behaviour.
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, selling).
 */
import type { Storage } from '../../../storage/interface.js';
import type { ReconcileChange, DesiredListing } from './projection-types.js';
import { usageTermsOf, contentHash } from './source-terms.js';
import { readFunction } from '../../ai-functions-record/store.js';
import { functionCoordinate } from '../../ai-functions-record/coordinate.js';

/** The names of the owner's AI functions that have a row in the registry. */
export async function aiFunctionNamesOf(storage: Storage, ownerGhii: string): Promise<Array<{ name: string; shown: boolean }>> {
  const out: Array<{ name: string; shown: boolean }> = [];
  for (let page = 1; page < 50; page++) {
    const { capabilities } = await storage.listCapabilities({ sourceType: 'ai-function', ownerGhii, page, perPage: 200 });
    for (const c of capabilities) {
      const name = String(c.id).split('/').pop() ?? '';
      if (name) out.push({ name, shown: c.visibility === 'public' && c.status === 'active' });
    }
    if (capabilities.length < 200) break;
  }
  return out;
}

/** The listings the owner's sold AI functions ask for. `only` scopes the pass to one function. */
export async function desiredFromAiFunctions(
  storage: Storage, ownerGhii: string, ownerName: string, only: string | undefined, skips: ReconcileChange[],
): Promise<DesiredListing[]> {
  const out: DesiredListing[] = [];
  const all = await aiFunctionNamesOf(storage, ownerGhii);
  for (const { name, shown } of only ? all.filter(f => f.name === only) : all) {
    const rec = await readFunction(storage, ownerGhii, name);
    const def = rec?.versions.find(v => v.version === rec.current)?.def;
    if (!def?.sale || def.payers.default !== 'buyer') continue;
    const label = `aifn/${name}`;
    const skip = (reason: string) => skips.push({ action: 'skipped', offeringId: null, kind: 'ai-function', label, unit: null, currency: null, reason });
    if (!shown) { skip('NOT_PUBLIC'); continue; }
    const coord = functionCoordinate(ownerName, name);
    // The price is kept in major units on the definition; the exchange counts money in micro-units.
    const basePrice = Math.round(def.sale.price * 1_000_000);
    const base = {
      kind: 'ai-function' as const, ext: coord.ext, action: coord.action,
      surface: { kind: 'ai-function' as const, ownerName, name, version: def.version },
      title: def.title, description: def.summary,
      // A sold function's instructions are what the buyer pays for: no derivative and no resale of them.
      usageTerms: usageTermsOf({ derivatives: false, resale: false, ...(def.license ? { note: `Licence: ${def.license}` } : {}) }),
      tags: def.tags ?? [], provenance: null, odps: null, tollMorsels: null, plans: [],
      deliversData: true,
    };
    out.push({
      ...base, unit: 'money', basePrice, currency: def.sale.currency,
      key: `ai-function|${coord.ext}|${coord.action}|money|${def.sale.currency}`,
      sourceHash: contentHash([base.title, base.description, base.usageTerms, base.tags, def.version, basePrice, def.sale.currency]),
    });
  }
  return out;
}
