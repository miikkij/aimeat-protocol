/**
 * @file services/packages/catalogue/catalogue-buy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Buying a paid package of the default repository's catalogue for this AIMEAT, as the
 *   REST routes (POST /v1/package-catalogue/buy, …/buy/complete) and the MCP tool aimeat_package_buy
 *   (actions catalogue_buy, catalogue_renew, catalogue_complete, catalogue_auto_renew) both do it: find the entry in the
 *   repository's catalogue, ask its selling node (place-buy.ts), and once paid, read the repository
 *   again so Get apps offers the install. App catalogue task B5.
 *
 *   WHO MAY BUY. Any account of this node, for an install of its own (plan decision 2); its agents with
 *   commerce:buy, which the routes ask. The person always pays on the seller's card page: an agent
 *   opens the purchase and gives the person the page. The licence is the node's, so one purchase
 *   serves everybody here.
 *   AUTOMATIC RENEWAL. A purchase or a renewal with `autoRenew` has the seller keep the payer's card;
 *   autoRenewFromCatalogue (POST /v1/package-catalogue/auto-renew) stops it or turns it on again, for the
 *   payer or the operator only (place-buy.ts setAutoRenewAt).
 * @structure buyFromCatalogue · finishCatalogueBuy · autoRenewFromCatalogue
 * @version-history
 *   2026-12-27 — Automatic renewal is stopped while the operator has packages turned off, and not turned on
 *     (security review portion U8).
 *   2026-12-26 — No purchase opens while the operator has packages turned off; one that is paid is finished
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   v1.1.0 — 2026-12-12 — autoRenewFromCatalogue: stop the automatic renewal, or turn it on again.
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import type { AimeatConfig } from '../../../config.js';
import { featureOff } from '../../feature-switch/switch.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { fetchCatalogue, forgetCatalogue } from './default-repository.js';
import { openBuy, completeBuy, setAutoRenewAt } from './internal/place-buy.js';

type Deps = { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> };
type Fail = { ok: false; status: number; code: string; message: string; details?: unknown };

/** Where the seller's card page sends the person back: the entry's own page in Get apps. */
export const returnUrlFor = (config: Pick<AimeatConfig, 'baseUrl'>, groupId: string): string =>
    `${stripTrailingSlashes(config.baseUrl)}/v1/appcat?view=get&entry=${encodeURIComponent(groupId)}`;

/** Open a purchase (or a renewal) of `groupId` at the node that sells it to this AIMEAT. */
export async function buyFromCatalogue(
    deps: Deps, by: string, a: { groupId: string; act: 'buy' | 'renew'; autoRenew?: boolean },
): Promise<{ ok: true; purchase: string; url: string | null; test_money: boolean; seller: string; return_url: string } | Fail> {
    const off = featureOff(deps.config, 'packages');
    if (off) return off;
    if (!a.groupId) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'group_id names the package to buy.' };
    const read = await fetchCatalogue(deps);
    if (!read.ok) return read;
    const entry = read.entries.find(e => e.group_id === a.groupId);
    if (!entry) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Get apps lists no package ${a.groupId}.` };
    if (!entry.sellers?.length) return { ok: false, status: 409, code: 'NOT_SOLD_HERE', message: `${a.groupId} is not sold to this AIMEAT.` };
    const returnUrl = returnUrlFor(deps.config, a.groupId);
    const out = await openBuy(deps, read.repository.nodeId, entry, { by, act: a.act, returnUrl, autoRenew: a.autoRenew });
    return out.ok ? { ...out, return_url: returnUrl } : out;
}

/** Finish a purchase: the person came back from the card page, or the seller runs test money. */
export async function finishCatalogueBuy(
    deps: Deps, by: string, a: { groupId: string; purchase: string; stripeSession?: string; testMoney?: boolean },
): Promise<{ ok: true; already: boolean; updates_until: string | null } | Fail> {
    if (!a.groupId || !a.purchase) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'group_id and purchase are required.' };
    if (!a.testMoney && !a.stripeSession) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'stripe_session is the card page\'s session id, from the address the person came back to.' };
    const out = await completeBuy(deps, a.groupId, a.purchase, a.testMoney ? { testInstrument: 'card-ok' } : { stripeSession: a.stripeSession }, by);
    // The repository serves this AIMEAT the package now: the next read of Get apps asks it again.
    if (out.ok) forgetCatalogue();
    return out;
}

/** Stop the automatic renewal of a bought package, or turn it on again (`by` is the caller's GHII). */
export async function autoRenewFromCatalogue(
    deps: Deps, who: { by: string; operator: boolean }, a: { groupId: string; autoRenew: boolean },
): Promise<{ ok: true; auto_renew: boolean; updates_until: string | null } | Fail> {
    const off = a.autoRenew ? featureOff(deps.config, 'packages') : null;
    if (off) return off;
    if (!a.groupId) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'group_id names the package.' };
    const read = await fetchCatalogue(deps);
    if (!read.ok) return read;
    const entry = read.entries.find(e => e.group_id === a.groupId);
    if (!entry) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Get apps lists no package ${a.groupId}.` };
    const out = await setAutoRenewAt(deps, read.repository.nodeId, entry, a.autoRenew, who);
    // The seller's answer about the renewal shows on the next read of Get apps.
    if (out.ok) forgetCatalogue();
    return out;
}
