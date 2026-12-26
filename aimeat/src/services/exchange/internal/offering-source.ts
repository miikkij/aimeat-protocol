/**
 * @file src/services/exchange/internal/offering-source.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does an offering record sell something its provider holds?
 *
 *   An offering is a public memory record in the provider's own namespace, and the account holder can
 *   write that key through the memory routes too. So the record's own words (its kind, its coordinate,
 *   its surface) are a claim, and accepting the offering turns the claim into a contract that opens the
 *   product at that coordinate. A record that names another account's product opened it at the price the
 *   record's writer chose (security review portion 36, F-7e38adabc2). The October 2026 fix asked who
 *   holds the extension for the kind ext-action only, and the kind is a word in the record.
 *
 *   What is asked here needs no read: the four coordinates that name their seller must name this
 *   provider, the kind and the surface must be the coordinate's, and a coordinate that names no seller
 *   (an extension action) may be sold as an ext-action only. Who holds that extension is read where the
 *   price is read, from the extension's record (resolveOfferingPricing).
 * @structure offeringNamesItsSource(offering)
 * @usage if (!offeringNamesItsSource(o)) return null;   // services/exchange/market.ts offeringOf
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-7e38adabc2).
 */
import type { Offering } from '../market.js';
import { coordinateOf } from '../../metered/coordinate.js';
import { localAccountName } from '../../../utils/gaii.js';

/** What of an offering says whose product it is. */
type Claim = Pick<Offering, 'providerGhii' | 'ext' | 'action'> & Partial<Pick<Offering, 'kind' | 'surface'>>;

/** True when the kind, the coordinate and the surface of an offering agree, and name its own provider. */
export function offeringNamesItsSource(o: Claim): boolean {
  if (typeof o.ext !== 'string' || typeof o.action !== 'string' || typeof o.providerGhii !== 'string') return false;
  const named = coordinateOf(o.ext);
  // An extension's action: a listing from before the kinds existed carries none, and none has a surface.
  if (!named) return (o.kind ?? 'ext-action') === 'ext-action' && !o.surface;
  return o.kind === named.kind && o.surface?.kind === named.kind
    && named.owner === localAccountName(o.providerGhii) && o.surface.ownerName === named.owner;
}
