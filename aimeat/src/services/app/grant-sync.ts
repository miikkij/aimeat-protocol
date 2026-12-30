/**
 * @file app/grant-sync.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Make the free access a member holds match the role they hold, in one call.
 *
 *   Approving somebody is the owner saying they may use this. Without the grants underneath it is a
 *   sentence with nothing behind it: the role opens the tabs and then the first data call answers
 *   402. So every app that sells anything ended up writing the same loop — resolve the role to a set
 *   of listings, issue a grant per listing, and try to remember all of them again on a demotion. One
 *   did it from the BROWSER and reported partial failure as a sentence; another did it inside its
 *   extension and reported which offerings were still uncarried. Both had to be right twice, on the
 *   way up and on the way down, and a demotion that forgets keeps billing the provider for somebody
 *   they removed.
 *
 *   This is declarative instead. The caller states the end state — these offerings, for this member,
 *   under this app — and the node reconciles: issue what is missing, withdraw what is no longer
 *   covered, leave the rest alone. Demotion and promotion are the same call with a different list,
 *   and removal is the same call with an empty one.
 * @structure syncGrantsForMember() → { granted, revoked, unchanged, failed }
 * @usage await syncGrantsForMember(storage, { providerOwner, consumer, appId, role, offeringIds });
 * @version-history
 *   2026-12-30 — A grant that names the app without `.html` is the app's too (metered/grant-sources.ts sourcesOfApp).
 *   v1.1.0 — 2026-12-23 — A capability two apps give the same member stays when one of them lowers the member
 *     (security review portion 43, coherence m47). The grants are written in one fixed order.
 *   v1.0.0 — 2026-07-30 — Initial (TARGET-055 phase 2): role change and access change in one act.
 *   v1.0.2 — 2026-10-01 — A member's grants are found by the same app-id comparison the roster uses (owner case
 *     normalised), so a removal spelled with different owner case no longer misses them.
 *   v1.0.1 — 2026-09-26 — accountOf takes the account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */
import type { Storage } from '../../storage/interface.js';
import { issueGrant, revokeGrant, listGrantsByProvider, type MeteredEntitlement } from '../metered/entitlements.js';
import { getOffering, resolveOfferingPricing } from '../exchange/market.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { grantIsUnder, sourcesOfApp } from '../metered/grant-sources.js';
import { inSavepoint } from '../record/tolerant-step.js';

export interface GrantSyncResult {
  /** Offering ids newly carried. */
  granted: string[];
  /** Coordinates withdrawn, as `ext/action`. */
  revoked: string[];
  /** Offering ids that were already carried and stayed. */
  unchanged: string[];
  /** Offerings that could not be carried, with why — never silent. */
  failed: Array<{ offeringId: string; reason: string }>;
  /** The provider's grants for this member AFTER the sync, for the notification decision. */
  remaining: MeteredEntitlement[];
  /** The provider's grants for this member BEFORE it, same purpose. */
  before: MeteredEntitlement[];
}

/** The bare account behind any principal. */
function accountOf(principal: string): string {
  return localAccountName(String(principal || '')).toLowerCase();
}

/**
 * Reconcile one member's carried access to exactly `offeringIds`.
 *
 * Scoped to `appId` on purpose: a provider may carry the same person under two different apps, and
 * a demotion in one must not silently withdraw the other. When both apps give the SAME capability,
 * one grant holds it with both as its sources, and it ends when the last of them withdraws it
 * (metered/grant-sources.ts). An empty `offeringIds` is a legitimate end state — it is what removal
 * and demotion-to-nothing look like.
 */
export async function syncGrantsForMember(
  storage: Storage,
  input: {
    providerOwner: string; providerGhii: string;
    /** The member, as the exact principal a call will present. Their agents inherit via the roster. */
    consumer: string;
    appId: string; role: string;
    offeringIds: string[];
    capCarriedUnits?: number | null;
    note?: string;
  },
): Promise<GrantSyncResult> {
  const consumerAccount = accountOf(input.consumer);
  const all = await listGrantsByProvider(storage, input.providerGhii);
  const under = await sourcesOfApp(storage, input.appId);
  const before = all.filter(g => accountOf(g.consumerGaii) === consumerAccount && grantIsUnder(g, under));
  const active = before.filter(g => g.state === 'active');

  const result: GrantSyncResult = { granted: [], revoked: [], unchanged: [], failed: [], remaining: [], before };

  // One order for every writer, by extension and action: two apps that carry the same capabilities, each in its
  // own transaction, would else hold one grant each and wait for the other's, and one of them would fail.
  const writes: Array<{ at: string; run: () => Promise<void> }> = [];

  // ── issue what is missing ──
  const wanted = new Set<string>();
  for (const offeringId of input.offeringIds) {
    const o = await getOffering(storage, offeringId);
    if (!o || o.state !== 'listed') {
      result.failed.push({ offeringId, reason: 'no such listed offering' });
      continue;
    }
    if (o.providerOwner !== input.providerOwner) {
      // Not theirs to give away. Reported rather than skipped: an approval that silently carries
      // less than it says is the failure this whole call exists to remove.
      result.failed.push({ offeringId, reason: 'not your offering' });
      continue;
    }
    const priced = await resolveOfferingPricing(storage, o, null);
    if (!priced.ok) {
      result.failed.push({ offeringId, reason: priced.message });
      continue;
    }
    wanted.add(`${priced.ext}\0${priced.action}`);
    if (active.some(g => g.ext === priced.ext && g.action === priced.action)) {
      result.unchanged.push(offeringId);
      continue;
    }
    writes.push({ at: `${priced.ext}\0${priced.action}`, run: async () => {
      try {
        // A caller's transaction (a purchase, a refund) goes on after a grant that could not be written.
        await inSavepoint(storage, () => issueGrant(storage, {
          consumerGaii: input.consumer, appId: input.appId,
          providerGhii: priced.providerGhii, ext: priced.ext, action: priced.action,
          capabilityLabel: priced.capabilityLabel, unit: priced.unit, currency: priced.currency,
          surface: priced.surface, tollMorsels: priced.tollMorsels,
          listPricePerCall: priced.pricePerCall,
          capCarriedUnits: input.capCarriedUnits ?? null,
          note: input.note ?? '', reason: { appId: input.appId, role: input.role },
          grantedBy: input.providerOwner,
        }));
        result.granted.push(offeringId);
      } catch (err) {
        result.failed.push({ offeringId, reason: String(err) });
      }
    } });
  }

  // ── withdraw what the new role no longer covers ──
  for (const g of active) {
    if (wanted.has(`${g.ext}\0${g.action}`)) continue;
    writes.push({ at: `${g.ext}\0${g.action}`, run: async () => {
      // This app's decision only: another app, or the provider's own grant, may still give the same right.
      if (await revokeGrant(storage, g.consumerGaii, g.ext, g.action, under)) {
        result.revoked.push(`${g.ext}/${g.action}`);
      }
    } });
  }
  for (const w of writes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) await w.run();
  // The answer keeps the order the caller named the offerings in.
  result.granted.sort((a, b) => input.offeringIds.indexOf(a) - input.offeringIds.indexOf(b));

  const after = await listGrantsByProvider(storage, input.providerGhii);
  result.remaining = after.filter(g =>
    g.state === 'active' && accountOf(g.consumerGaii) === consumerAccount && grantIsUnder(g, under));

  logger.info('grant sync: a member\'s carried access now matches their role', {
    provider: input.providerOwner, consumer: consumerAccount, appId: input.appId, role: input.role,
    granted: result.granted.length, revoked: result.revoked.length, failed: result.failed.length,
  });
  return result;
}
