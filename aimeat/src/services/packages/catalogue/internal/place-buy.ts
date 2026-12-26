/**
 * @file services/packages/catalogue/internal/place-buy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person on this AIMEAT buys a paid package of the default repository from Get apps
 *   (app catalogue task B5): this node asks the selling node the repository names (`sellers` on the
 *   entry, catalogue-listing.ts) with requests signed by its own key, the person pays on the seller's
 *   card page, and when the payment is in, the seller has the repository grant this node, so the
 *   package is pulled and installed as a free one is. The seller's side is
 *   services/packages/sale/package-place-purchase.ts.
 *
 *   THE PURCHASE IS THE PLACE'S. The licence is this node's: anybody here may buy a package for their
 *   own install (plan decision 2), and once one has, every person here installs it. Who bought it and
 *   when is kept in one record per package, `buys.<group id>` in the system namespace
 *   `package-place-buys`, so Get apps says it; the update date comes from the repository's signed
 *   listing (default-repository.ts `distribution`) and the seller's answer.
 *
 *   SIGNED, NEVER A TOKEN. Each request is saleRequest() (package-sale-client.ts) to the seller as the
 *   node it is: the seller is linked as a packages-only peer the first time, by the same card check
 *   every package path uses, and the body names this node's id, address and key.
 *   AUTOMATIC RENEWAL. A purchase with automatic renewal has the seller keep the card of the person who
 *   paid; the seller charges it before each period ends and names the payer in its offer (`held.renews_by`).
 *   Because the card is theirs, only they or the operator stop it or turn it on again (setAutoRenewAt);
 *   anybody else here renews by hand. The seller's record decides, never one kept here: the seller's
 *   webhook finishes a payment nobody came back from, and an old purchase finished again is no new payment.
 * @structure NS_PLACE_BUYS · PlaceBuy · sellerOf · placeOffers · openBuy · completeBuy · setAutoRenewAt ·
 *   placeBuyOf · forgetPlaceOffers
 * @version-history
 *   2026-12-21 — A seller's offers answer is kept only for the group ids this node asked that seller
 *     about: a row for a package another seller sells set that package's price and `held` in Get apps
 *     (F-1ca0da9140). The open purchases of a package are bounded: the newest OPEN_PER_OPENER of each
 *     person and the newest OPEN_MAX in all, so pressing Buy all day no longer grows the one shared
 *     record (F-0f6d442735). Both security review portion 29.
 *   v1.2.0 — 2026-12-12 — A seller that refuses or does not answer gives its rows `state: 'unanswered'` and
 *     its refusal, where they were left out, so Get apps says why the package cannot be bought.
 *   v1.1.0 — 2026-12-12 — Automatic renewal: setAutoRenewAt stops it or turns it on again at the seller,
 *     for the payer the seller names or the operator. A renewal no longer names its payer as the buyer
 *     (`bought_by`).
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import type { PeerInfo } from '../../../federation.js';
import { stripTrailingSlashes } from '../../../../utils/url-validator.js';
import { saleRequest } from '../../sale/package-sale-client.js';
import type { CatalogueEntry, CatalogueSeller } from '../catalogue-listing.js';
import { updateRecord } from '../../../record-cas.js';
import { TEST_MONEY_HANDLER_ID } from '../../../../commerce/test-money-handler.js';

export const NS_PLACE_BUYS = 'package-place-buys';
/** The purpose the seller checks (package-place-purchase.ts PLACE_PURCHASE_PURPOSE). */
const PURPOSE = 'package-place-purchase';
const OFFERS_TTL_MS = 5 * 60_000;

type Deps = { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> };
type Fail = { ok: false; status: number; code: string; message: string };

/** One purchase this node opened at the seller and has not finished yet. */
export interface OpenPurchase { by: string; at: string; act: 'buy' | 'renew' }

export interface PlaceBuy {
    group_id: string;
    seller: string;
    /** The person here who pressed Buy last, and when, and that purchase. */
    opened_by: string; opened_at: string; purchase: string; act: 'buy' | 'renew';
    /**
     * Every purchase opened and not finished, by its id: two people (or two tabs) may open one before
     * either pays, and each must be able to finish its own. A day old, it is dropped (a card page lives
     * less than a day).
     */
    open?: Record<string, OpenPurchase>;
    /** The person whose payment was carried out, and when. */
    bought_by?: string; bought_at?: string;
    updates_until?: string | null;
}

const OPEN_KEEP_MS = 24 * 3_600_000;
/**
 * How many open purchases one person keeps (two tabs, a retry or two) and how many the record keeps in
 * all. The record is one per package and every account's Get apps reads it, so one person pressing Buy
 * pushes out only their own oldest; a purchase dropped here is still finished by the seller's own
 * payment notice (the file header).
 */
export const OPEN_PER_OPENER = 5;
export const OPEN_MAX = 50;
/** The open purchases still within their day, with `add` among them, newest kept within the bounds above. */
export function openWith(cur: PlaceBuy | null, add?: [string, OpenPurchase], now = Date.now()): Record<string, OpenPurchase> {
    const fresh = Object.entries(cur?.open ?? {}).filter(([, o]) => now - Date.parse(o.at) < OPEN_KEEP_MS);
    const all = (add ? [...fresh.filter(([id]) => id !== add[0]), add] : fresh)
        .sort(([, a], [, b]) => Date.parse(b.at) - Date.parse(a.at));
    const perOpener = new Map<string, number>();
    const kept: Array<[string, OpenPurchase]> = [];
    for (const entry of all) {
        const n = perOpener.get(entry[1].by) ?? 0;
        if (n >= OPEN_PER_OPENER || kept.length >= OPEN_MAX) continue;
        perOpener.set(entry[1].by, n + 1);
        kept.push(entry);
    }
    // Oldest first, as the record listed them before.
    return Object.fromEntries(kept.reverse());
}

/** The node a place buys this entry from: the first seller the repository names. */
export const sellerOf = (e: Pick<CatalogueEntry, 'sellers'>): CatalogueSeller | null => e.sellers?.[0] ?? null;

// process-local: a second process asks the seller once more within five minutes; the same prices come back.
const offers = new Map<string, { at: number; rows: Record<string, Record<string, unknown>> }>();
/** Forget the prices asked, so the next read asks again (after a purchase). */
export function forgetPlaceOffers(): void { offers.clear(); }

async function whoAmI(deps: Deps): Promise<{ node_id: string; url: string; public_key: string } | Fail> {
    const key = await deps.storage.getNodeKey();
    if (!key?.publicKey) return { ok: false, status: 503, code: 'NODE_KEY_MISSING', message: 'This AIMEAT has no key yet, so it cannot buy a package.' };
    return { node_id: deps.config.nodeId, url: stripTrailingSlashes(deps.config.baseUrl), public_key: key.publicKey };
}

/** One signed request to the seller; the seller's own refusal reaches the caller as it said it. */
async function ask(deps: Deps, seller: string | CatalogueSeller, path: string, fields: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | Fail> {
    const me = await whoAmI(deps);
    if ('ok' in me) return me;
    const out = await saleRequest(deps, { repository: seller, method: 'POST', path, body: { ...me, ...fields }, purpose: PURPOSE });
    if (!out.ok) return out;
    const body = out.body as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
    if (out.status >= 300 || !body?.data) {
        return { ok: false, status: out.status >= 400 ? out.status : 502, code: body?.error?.code ?? 'SELLER_REFUSED', message: body?.error?.message ?? `${typeof seller === 'string' ? seller : seller.node_id} did not answer.` };
    }
    return { ok: true, data: body.data };
}

/**
 * What the sellers sell this node, per group id: the seller's price, renewal and details, and the
 * node's own update date when it holds the package. A seller that refuses or does not answer gives
 * each of its rows `state: 'unanswered'` with its refusal (`seller_error`), kept for no read, so the
 * entry says why it cannot be bought and the next read asks again.
 */
export async function placeOffers(deps: Deps, repository: string, entries: Array<Pick<CatalogueEntry, 'group_id' | 'sellers'>>, opts: { fresh?: boolean } = {}): Promise<Record<string, Record<string, unknown>>> {
    const bySeller = new Map<string, { seller: CatalogueSeller; groups: string[] }>();
    for (const e of entries) {
        const s = sellerOf(e);
        if (!s) continue;
        const slot = bySeller.get(s.node_id) ?? { seller: s, groups: [] };
        slot.groups.push(e.group_id);
        bySeller.set(s.node_id, slot);
    }
    const out: Record<string, Record<string, unknown>> = {};
    for (const { seller, groups } of bySeller.values()) {
        const key = `${repository}|${seller.node_id}|${groups.sort().join(',')}`;
        const hit = offers.get(key);
        if (hit && !opts.fresh && Date.now() - hit.at < OFFERS_TTL_MS) { Object.assign(out, hit.rows); continue; }
        const asked = groups.slice(0, 20);
        const answer = await ask(deps, seller, '/v1/federation/package-place/offers', { repository, group_ids: asked });
        if (!answer.ok) {
            for (const g of groups) out[g] = { group_id: g, state: 'unanswered', seller_node: seller.node_id, seller_error: { code: answer.code, message: answer.message.slice(0, 300) } };
            continue;
        }
        // A seller answers for the packages it was asked about, which the repository names it the
        // seller of; a row for any other group would set another seller's price (F-1ca0da9140).
        const rows: Record<string, Record<string, unknown>> = {};
        for (const r of (answer.data.offers as Array<Record<string, unknown>> | undefined) ?? []) {
            if (typeof r.group_id === 'string' && asked.includes(r.group_id)) rows[r.group_id] = { ...r, seller_node: seller.node_id };
        }
        offers.set(key, { at: Date.now(), rows });
        Object.assign(out, rows);
    }
    return out;
}

/** The record of this node's purchase of `groupId`, or null. */
export async function placeBuyOf(storage: Storage, groupId: string): Promise<PlaceBuy | null> {
    const v = (await storage.getMemory(NS_PLACE_BUYS, `buys.${groupId}`))?.value as PlaceBuy | undefined;
    return v && typeof v.group_id === 'string' ? v : null;
}

async function keep(storage: Storage, groupId: string, change: (cur: PlaceBuy | null) => PlaceBuy): Promise<void> {
    const parse = (v: unknown): PlaceBuy | null => (v && typeof (v as PlaceBuy).group_id === 'string' ? v as PlaceBuy : null);
    await updateRecord(storage, NS_PLACE_BUYS, `buys.${groupId}`, parse, cur => change(cur), { tag: 'package-place-buy' });
}

/**
 * Open a purchase of `entry` for this node at its seller. The answer is the card page to send the
 * person to, or, on a seller running the test money rail, `test_money` and no page.
 */
export async function openBuy(
    deps: Deps, repository: string, entry: Pick<CatalogueEntry, 'group_id' | 'sellers'>,
    a: { by: string; act: 'buy' | 'renew'; returnUrl: string; autoRenew?: boolean },
): Promise<{ ok: true; purchase: string; url: string | null; test_money: boolean; seller: string } | Fail> {
    const seller = sellerOf(entry);
    if (!seller) return { ok: false, status: 409, code: 'NOT_SOLD_HERE', message: 'No node sells this package to this AIMEAT.' };
    const out = await ask(deps, seller, '/v1/federation/package-place/purchases', {
        repository, group_id: entry.group_id, act: a.act, by: a.by, return_url: a.returnUrl, auto_renew: a.autoRenew === true,
    });
    if (!out.ok) return out;
    const purchase = String(out.data.purchase ?? '');
    const at = new Date().toISOString();
    await keep(deps.storage, entry.group_id, cur => ({
        ...(cur ?? {}), group_id: entry.group_id, seller: seller.node_id, opened_by: a.by, opened_at: at, purchase, act: a.act,
        open: openWith(cur, [purchase, { by: a.by, at, act: a.act }]),
    }));
    return { ok: true, purchase, url: typeof out.data.url === 'string' ? out.data.url : null, test_money: out.data.test_money === true, seller: seller.node_id };
}

/**
 * Finish a purchase at the seller when the person came back from the card page (`stripe_session`),
 * or with the seller's test money (`test`). The grant is the seller's to make; this node then reads
 * the repository again.
 */
export async function completeBuy(
    deps: Deps, groupId: string, purchase: string, payment: { stripeSession?: string; testInstrument?: string }, by: string,
): Promise<{ ok: true; already: boolean; updates_until: string | null } | Fail> {
    const rec = await placeBuyOf(deps.storage, groupId);
    const opened = rec?.open?.[purchase] ?? (rec && rec.purchase === purchase ? { by: rec.opened_by, at: rec.opened_at, act: rec.act } : null);
    if (!rec || !opened) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'This AIMEAT opened no such purchase of this package.' };
    // The seller was linked as a peer when the purchase was opened, so it is named by its node id.
    const out = await ask(deps, rec.seller, `/v1/federation/package-place/purchases/${encodeURIComponent(purchase)}/complete`,
        payment.testInstrument ? { handler: TEST_MONEY_HANDLER_ID, instrument: payment.testInstrument } : { stripe_session: payment.stripeSession ?? '' });
    if (!out.ok) return out;
    const result = (out.data.result ?? {}) as { updates_until?: string | null };
    // The person who paid is the one who opened this purchase; whoever finishes it (the page they came
    // back to, or their AI) is named only when the purchase was opened before this record kept openers.
    // Written on the record's version, so a purchase opened meanwhile stays open. A finished one stays
    // listed for its day too, so finishing it again (a second tab, a reload) answers `already` at the seller.
    await keep(deps.storage, groupId, cur => ({
        ...(cur ?? rec), updates_until: result.updates_until ?? null, open: openWith(cur),
        // A purchase names its buyer; a renewal keeps who bought it.
        ...(opened.act === 'buy' || !(cur ?? rec).bought_by ? { bought_by: opened.by || by, bought_at: new Date().toISOString() } : {}),
    }));
    // The seller's prices are asked again; the caller forgets the repository's listing too
    // (default-repository.ts forgetCatalogue), which imports this file.
    forgetPlaceOffers();
    return { ok: true, already: out.data.already === true, updates_until: result.updates_until ?? null };
}

/**
 * Stop the automatic renewal of `entry` at its seller, or turn it on again. The kept card is the payer's,
 * whom the seller names (`held.renews_by`, read fresh), so only they or the operator change it. Turning it
 * on needs a kept card; the seller refuses with NO_SAVED_PAYMENT when there is none, and a renewal by hand
 * with automatic renewal on keeps one.
 */
export async function setAutoRenewAt(
    deps: Deps, repository: string, entry: Pick<CatalogueEntry, 'group_id' | 'sellers'>, autoRenew: boolean, who: { by: string; operator: boolean },
): Promise<{ ok: true; auto_renew: boolean; updates_until: string | null } | Fail> {
    const seller = sellerOf(entry);
    if (!seller) return { ok: false, status: 409, code: 'NOT_SOLD_HERE', message: 'No node sells this package to this AIMEAT.' };
    const offer = (await placeOffers(deps, repository, [entry], { fresh: true }))[entry.group_id];
    const silent = offer?.seller_error as { code?: string; message?: string } | undefined;
    if (silent) return { ok: false, status: 502, code: silent.code ?? 'SELLER_REFUSED', message: silent.message ?? `${seller.node_id} did not answer.` };
    const held = offer?.held as { renews_by?: string | null } | undefined;
    if (!held) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'This AIMEAT has not bought this package.' };
    if (!who.operator && (!held.renews_by || held.renews_by !== who.by)) {
        return { ok: false, status: 403, code: 'NOT_YOUR_CARD', message: 'The automatic renewal charges the card of the person who paid it, so only they or the operator change it. Renew it by hand instead.' };
    }
    const out = await ask(deps, seller, '/v1/federation/package-place/auto-renew', { repository, group_id: entry.group_id, auto_renew: autoRenew });
    if (!out.ok) return out;
    forgetPlaceOffers();
    return { ok: true, auto_renew: out.data.auto_renew === true, updates_until: typeof out.data.updates_until === 'string' ? out.data.updates_until : null };
}
