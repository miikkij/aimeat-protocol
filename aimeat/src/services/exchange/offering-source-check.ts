/**
 * @file src/services/exchange/offering-source-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description At every start: does this node hold an EXCHANGE offering, or a contract made from one,
 *   that names another account's product? Until 2026-12-22 such a record could be accepted (security
 *   review portion 36, F-7e38adabc2). None of them opens anything any more (./offering-source.ts, and
 *   services/metered/access.ts asks who the contract's provider is), but the operator has to know that
 *   it happened: a buyer may have paid the wrong account, and the seller was not paid.
 *
 *   POSITIVE EVIDENCE ONLY. A record counts when its own coordinate names a seller that is not its
 *   provider, or when its kind and its coordinate disagree. A contract counts for the same reasons, and
 *   for an extension action also when the extension was installed by somebody else before the contract
 *   was made. A name that changed holder after the contract was made is an ordinary event and is not
 *   reported.
 *
 *   One incident on the Security page for one set of findings, whatever its status, so a resolved one
 *   does not come back at the next start. Nothing is changed or deleted, and a start is never stopped.
 * @structure OFFERING_SOURCE_INCIDENT_TYPE · reportForgedOfferingsAtStart(storage, config)
 * @usage await reportForgedOfferingsAtStart(storage, config);   // server-bootstrap/config-init.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-7e38adabc2).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { sellerIsProvider } from '../metered/coordinate.js';
import { listAllEntitlements, type MeteredEntitlement } from '../metered/entitlements.js';
import { recordSecurityIncident, securityIncidentsOfType, securityOwner } from '../security-incident.js';
import type { Offering } from './market.js';
import { offeringNamesItsSource } from './internal/offering-source.js';

export const OFFERING_SOURCE_INCIDENT_TYPE = 'exchange_offering_source';
/** How many findings the incident spells out; the rest are counted. */
const NAMED = 20;

/** The seller's record a listing names, when it is an extension: who installed it, and when. */
type Installed = (ext: string) => Promise<{ by: string; at: string } | null>;

/** The contract's provider did not hold the product when the contract was made. */
async function contractIsForged(e: MeteredEntitlement, installed: Installed): Promise<boolean> {
  // A contract carries its surface; a grant and an old contract may lack it, so only a surface that is there is read.
  if (e.surface && !offeringNamesItsSource({ providerGhii: e.providerGhii, ext: e.ext, action: e.action, kind: e.surface.kind, surface: e.surface })) return true;
  if (!sellerIsProvider(e.providerGhii, e.ext)) return true;
  const held = await installed(e.ext);
  return !!held && held.at < e.createdAt && !sellerIsProvider(e.providerGhii, e.ext, held.by);
}

async function findings(storage: Storage): Promise<string[]> {
  const extensions = new Map<string, { by: string; at: string } | null>();
  const installed: Installed = async ext => {
    if (!extensions.has(ext)) {
      const rec = await storage.getExtension(ext);
      extensions.set(ext, rec ? { by: rec.installedBy, at: rec.installedAt } : null);
    }
    return extensions.get(ext) ?? null;
  };
  const out: string[] = [];
  for (const r of (await listAllMemoryPages(storage, { prefix: 'exchange.offering.' })).items) {
    const o = r.value as Offering | null;
    // Only a record in the namespace of the provider it names was ever taken as an offering.
    if (!o || typeof o !== 'object' || !o.offeringId || o.providerGhii !== r.ownerGaii || offeringNamesItsSource(o)) continue;
    out.push(`the listing ${o.offeringId} of ${localAccountName(o.providerGhii)}, which names ${o.ext}/${o.action}`);
  }
  for (const e of await listAllEntitlements(storage)) {
    if (!e.providerGhii || !e.ext || !await contractIsForged(e, installed)) continue;
    out.push(`the ${e.grant ? 'grant' : 'contract'} of ${localAccountName(e.consumerGaii)} with ${localAccountName(e.providerGhii)} on ${e.ext}/${e.action}`
      + ` (${e.budget?.calls ?? 0} calls, ${e.budget?.spentUnits ?? 0} ${e.unit === 'money' ? `${e.currency ?? 'EUR'} micro-units` : 'morsels of pacing'})`);
  }
  return out.sort();
}

/** Open one incident when the node holds a forged offering or a contract made from one. Never throws. */
export async function reportForgedOfferingsAtStart(storage: Storage, config: AimeatConfig): Promise<void> {
  try {
    const found = await findings(storage);
    if (!found.length) return;
    const set = createHash('sha256').update(found.map(f => f.replace(/ \(\d+ calls.*$/, '')).join('\n')).digest('hex').slice(0, 16);
    const known = await securityIncidentsOfType(storage, config, OFFERING_SOURCE_INCIDENT_TYPE);
    if (known.some(r => (r.value as { params?: Record<string, string> }).params?.set === set)) return;
    await recordSecurityIncident(storage, config, {
      type: OFFERING_SOURCE_INCIDENT_TYPE, code: 'OFFERING_NOT_THE_PROVIDERS', actorGhii: securityOwner(config.nodeId), source: 'start',
      detail: `${found.length} EXCHANGE ${found.length === 1 ? 'record names' : 'records name'} a product that another account holds: ${found.slice(0, NAMED).join('; ')}`
        + `${found.length > NAMED ? `; and ${found.length - NAMED} more` : ''}. `
        + 'None of them opens anything now: the listing cannot be accepted, and a call under the contract is not charged and answers as if there were no contract. '
        + 'Before, the first account named in a contract could use the product, and the second one was named as the seller. '
        + 'Decide what to do about the account that wrote the listing, tell the buyer and the seller, and correct what was charged between them. '
        + 'An account holder removes a listing record with DELETE /v1/memory/exchange.offering.{id}.',
      params: { set, count: String(found.length) },
    });
    logger.warn('[exchange] records name another account\'s product; the Security page has the list', { count: found.length });
  } catch (err) {
    logger.warn('reportForgedOfferingsAtStart: the check is best-effort and runs again at the next start', { error: String(err) });
  }
}
