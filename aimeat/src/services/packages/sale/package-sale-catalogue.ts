/**
 * @file src/services/packages/sale/package-sale-catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The selling node's own records of a package sale (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e,
 *   section 3): what it sells at which price, the subscriptions its buyers hold, and the requests
 *   that wait for the seller's approval.
 *
 *   THE CATALOGUE. One record, `catalogue`, in the system namespace `package-sales`: per repository
 *   and package group, the seller's own price to the buyer, its renewal price, the seller of record
 *   (the account whose payment account takes the money; the selling node's operator by default) and a
 *   state. The author's terms are what the seller pays its supplier; how the seller's price relates to
 *   them is the seller's business, and the platform does not compute it. A server-trusted record (the
 *   checkout reads the price from it), so it lives where no principal can address it and is written
 *   only through the operator's endpoint.
 *
 *   THE SUBSCRIPTIONS. One record per buyer account, `subscriptions.<buyer>`, keyed by repository,
 *   group and node: the terms the buyer accepted (the seller's renewal price and the author's terms
 *   id), the update date, and whether it renews by itself. A renewal charges what was accepted.
 *
 *   THE REQUESTS. One record, `requests`, of the sales an offer grants on approval: each waits 30 days
 *   for the seller of record.
 * @structure NS_PACKAGE_SALES · CatalogueEntry · readCatalogue() · catalogueEntry() · setCatalogueEntry()
 *   · Subscription · subscriptionsOf() · subscriptionFor() · putSubscription() · changeSubscription() ·
 *   dropSubscription() · holdNodeUpdates() · changeAutoRenew() · setAutoRenew() · allSubscriptions() · nodeHolder() ·
 *   claimNodeHolder() · releaseNodeHolder() · SaleRequest · readRequests() · putRequest() · claimRequest()
 * @version-history
 *   2026-12-27 — changeAutoRenew: while the operator has packages turned off a buyer still stops an automatic
 *     renewal, and it is not turned on (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-23 — holdNodeUpdates: a renewal and a refund of one node's updates hold one lock, and the
 *     renewal's claim says what is being charged (security review portion 36).
 *   2026-12-22 — changeSubscription writes on the stored subscription, and setAutoRenew uses it: a renewal
 *     that failed or ended while the buyer turned automatic renewal off no longer wrote the other back. A
 *     subscription keeps the claim, the wait and the unanswered charge of its renewal; allSubscriptions
 *     reads every page (security review portion 34, F-902f326320, F-16fa8c1f54, coherence C10).
 *   2026-12-12 — dropSubscription: a place's subscription ends when its payment is refunded in full
 *     (package-place-refund.ts).
 *   2026-12-12 — A subscription keeps the key of the node it was bought for (`node_key`), so a place
 *     changes its own automatic renewal only with a request signed by that key (package-place-purchase.ts),
 *     and on a place's subscription the person whose card is kept (`renews_by`).
 *   v1.5.0 — 2026-10-18 — setCatalogueEntry, recordReview (updateCatalogue) and putSubscription write
 *     on the record's version too, so an edit of one package or one subscription keeps the others
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.4.0 — 2026-10-18 — The holders and requests records are written on their version
 *     (services/record-cas.ts). claimNodeHolder replaces putNodeHolder and is taken before the grant,
 *     so two sales naming one node at the same moment grant it once; claimRequest decides a waiting
 *     request once, so two approvals at the same moment grant once (wish-rahapolkujen-kilpatilanteet).
 *   v1.3.0 — 2026-10-06 — A subscription names the agent that turned automatic renewal on
 *     (`auto_renew_by`), so each renewal is held to that agent's daily purchase limit (secaudit
 *     2026-10 follow-up, A6). The owner turning it on in person removes the name.
 *   v1.2.0 — 2026-10-05 — nodeHolder and putNodeHolder: which buyer holds a node's grant, so a sale
 *     naming another buyer's node is refused (secaudit 2026-10, PKG-2).
 *   v1.1.0 — 2026-10-02 — A catalogue entry keeps the operator's review (`reviewed`, recordReview());
 *     a price change keeps it (package sale design, phase 5).
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 3).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { featureOff } from '../../feature-switch/switch.js';
import { MONEY_CURRENCIES, integerMicros } from '../../../commerce/money.js';
import type { PendingRenewal, RenewalClaim, RenewalWait } from '../../../commerce/renewal-charge.js';
import { takeLock } from '../../ephemeral-claims.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { listAllMemoryPages } from '../../../storage/memory-pages.js';

export const NS_PACKAGE_SALES = 'package-sales';

export interface Money { amount: number; currency: string }

export interface CatalogueEntry {
    repository: string;
    group_id: string;
    /** The account on this node whose payment account takes the money and whose terms the buyer accepts. */
    seller_of_record: string;
    /** The seller's one-time price; null when the author's offer grants without money. */
    price: Money | null;
    renewal: (Money & { period_days: number }) | null;
    title?: string;
    state: 'on_sale' | 'paused' | 'ended';
    /**
     * The operator's review of what the version on sale can do (package-offer.ts offerCapabilities):
     * a new sale opens only while the repository's capability hash is the one reviewed.
     */
    reviewed?: { version: string; capabilities_hash: string; at: string; by: string };
    updatedAt: string;
}

type Fail = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

const entryKey = (repository: string, groupId: string): string => `${repository}|${groupId}`;

async function getRecord<T>(storage: Storage, key: string): Promise<{ value: T | null; prev: Awaited<ReturnType<Storage['getMemory']>> }> {
    const prev = await storage.getMemory(NS_PACKAGE_SALES, key);
    return { value: (prev?.value as T | undefined) ?? null, prev };
}

export async function readCatalogue(storage: Storage): Promise<CatalogueEntry[]> {
    const { value } = await getRecord<{ entries: Record<string, CatalogueEntry> }>(storage, 'catalogue');
    return Object.values(value?.entries ?? {});
}

export async function catalogueEntry(storage: Storage, repository: string, groupId: string): Promise<CatalogueEntry | null> {
    const { value } = await getRecord<{ entries: Record<string, CatalogueEntry> }>(storage, 'catalogue');
    return value?.entries?.[entryKey(repository, groupId)] ?? null;
}

function money(raw: unknown, field: string): Money | Fail {
    const o = raw as { amount?: unknown; currency?: unknown } | null;
    const currency = typeof o?.currency === 'string' ? o.currency.toUpperCase() : '';
    if (!o || !(MONEY_CURRENCIES as readonly string[]).includes(currency)) return fail(400, 'INVALID_INPUT', `${field} is { amount, currency } with currency ${MONEY_CURRENCIES.join(' or ')}.`);
    if (typeof o.amount !== 'number' || !Number.isFinite(o.amount) || o.amount <= 0) return fail(400, 'INVALID_INPUT', `${field}.amount is a positive number of micro-units.`);
    return { amount: integerMicros(o.amount), currency };
}

/** Put a package on this node's catalogue, or change its price or state. The operator's act. */
export async function setCatalogueEntry(
    storage: Storage, caller: { owner: string },
    input: { repository?: unknown; group_id?: unknown; price?: unknown; renewal?: unknown; title?: unknown; state?: unknown; seller_of_record?: unknown },
): Promise<{ ok: true; entry: CatalogueEntry } | Fail> {
    const repository = typeof input.repository === 'string' ? input.repository : '';
    const groupId = typeof input.group_id === 'string' ? input.group_id : '';
    if (!repository || !groupId.includes('::')) return fail(400, 'INVALID_INPUT', 'repository (a node id) and group_id ("name::author") are required.');
    if (input.state !== undefined && input.state !== 'on_sale' && input.state !== 'paused' && input.state !== 'ended') {
        return fail(400, 'INVALID_INPUT', 'state is "on_sale", "paused" or "ended".');
    }
    // The input is checked first, from the input alone; the entry is then made from the stored one.
    let price: Money | null | undefined;
    if (input.price !== undefined) {
        if (input.price === null) price = null;
        else { const p = money(input.price, 'price'); if ('ok' in p) return p; price = p; }
    }
    let renewal: CatalogueEntry['renewal'] | undefined;
    if (input.renewal !== undefined) {
        if (input.renewal === null) renewal = null;
        else {
            const m = money(input.renewal, 'renewal');
            if ('ok' in m) return m;
            const period = (input.renewal as { period_days?: unknown }).period_days;
            if (typeof period !== 'number' || !Number.isInteger(period) || period < 1 || period > 3650) return fail(400, 'INVALID_INPUT', 'renewal.period_days is a whole number of days from 1 to 3650.');
            renewal = { ...m, period_days: period };
        }
    }
    let entry!: CatalogueEntry;
    await updateCatalogue(storage, entries => {
        const before = entries[entryKey(repository, groupId)];
        entry = {
            repository, group_id: groupId,
            seller_of_record: typeof input.seller_of_record === 'string' && input.seller_of_record ? input.seller_of_record : before?.seller_of_record ?? caller.owner,
            price: price === undefined ? before?.price ?? null : price,
            renewal: renewal === undefined ? before?.renewal ?? null : renewal,
            ...(typeof input.title === 'string' && input.title ? { title: input.title.slice(0, 200) } : before?.title ? { title: before.title } : {}),
            state: (input.state as CatalogueEntry['state'] | undefined) ?? before?.state ?? 'on_sale',
            ...(before?.reviewed ? { reviewed: before.reviewed } : {}),
            updatedAt: new Date().toISOString(),
        };
        return { ...entries, [entryKey(repository, groupId)]: entry };
    });
    return { ok: true, entry };
}

type Catalogue = { entries: Record<string, CatalogueEntry> };
const parseCatalogue = (v: unknown): Catalogue => ({ entries: { ...((v as Partial<Catalogue> | null | undefined)?.entries ?? {}) } });

/**
 * Change the catalogue's entries on the record's version (services/record-cas.ts): `change` gets
 * the stored entries and runs again on the fresh record when another edit wrote it in between, so
 * an edit of one package keeps every other package's entry. UNCHANGED writes nothing.
 */
async function updateCatalogue(
    storage: Storage, change: (entries: Record<string, CatalogueEntry>) => Record<string, CatalogueEntry> | typeof UNCHANGED,
): Promise<void> {
    await updateRecord(storage, NS_PACKAGE_SALES, 'catalogue', parseCatalogue, cur => {
        const entries = change(cur.entries);
        return entries === UNCHANGED ? UNCHANGED : { ...cur, entries };
    }, { tag: 'package-sales-catalogue' });
}

/** Record the operator's review of the version on sale. The entry must exist: price it first. */
export async function recordReview(
    storage: Storage, repository: string, groupId: string, reviewed: NonNullable<CatalogueEntry['reviewed']>,
): Promise<{ ok: true; entry: CatalogueEntry } | Fail> {
    const out: { entry: CatalogueEntry | null } = { entry: null };
    await updateCatalogue(storage, entries => {
        const before = entries[entryKey(repository, groupId)];
        out.entry = before ? { ...before, reviewed, updatedAt: new Date().toISOString() } : null;
        return out.entry ? { ...entries, [entryKey(repository, groupId)]: out.entry } : UNCHANGED;
    });
    if (!out.entry) return fail(404, 'NOT_FOR_SALE', `This node has not priced ${groupId}. Price it first (action price), then review it.`);
    return { ok: true, entry: out.entry };
}

// ── Subscriptions ────────────────────────────────────────────────────────────────────────────

export interface Subscription {
    repository: string;
    group_id: string;
    node_id: string;
    buyer: string;
    /** The author's terms the sale was made on, and the seller's renewal price the buyer accepted. */
    terms_id: string | null;
    renewal: (Money & { period_days: number }) | null;
    updates_until: string | null;
    auto_renew: boolean;
    /** The agent (GAII) that turned automatic renewal on. Each renewal is then that agent's purchase
     *  and is held to its daily purchase limit (package-renewals.ts). Absent when the owner turned it on. */
    auto_renew_by?: string;
    /** When that agent turned it on. Absent on one from before 2026-12-23, where `createdAt` is asked. */
    auto_renew_at?: string;
    /** Stripe's reference ids for a saved card, never the card: the seller of record's own account. */
    payment?: { handler: string; customer?: string; payment_method?: string };
    /** The public key of the node the package was granted to, as the repository's card check accepted it. */
    node_key?: string;
    /** On a place's subscription: the person whose card is kept, as the place named them. Only they or the
     *  place's operator change the automatic renewal (package-place-purchase.ts, place-buy.ts). */
    renews_by?: string;
    last_order: string;
    /** Set when an automatic charge failed: the owner is told, and it is tried again each day. */
    last_failure?: { at: string; reason: string };
    /** The renewal that charges this period now: its reference and when it began (package-renewals.ts). */
    renewing?: RenewalClaim;
    /** The renewal waits for a deactivated account, or the provider did not say whether it charged (commerce/renewal-charge.ts). */
    renewal_waits?: RenewalWait;
    pending_renewal?: PendingRenewal;
    createdAt: string;
    updatedAt: string;
}

const subKey = (buyer: string): string => `subscriptions.${buyer}`;
const subId = (s: { repository: string; group_id: string; node_id: string }): string => `${s.repository}|${s.group_id}|${s.node_id}`;

export async function subscriptionsOf(storage: Storage, buyer: string): Promise<Subscription[]> {
    const { value } = await getRecord<{ subs: Record<string, Subscription> }>(storage, subKey(buyer));
    return Object.values(value?.subs ?? {});
}

export async function subscriptionFor(storage: Storage, buyer: string, repository: string, groupId: string, nodeId: string): Promise<Subscription | null> {
    return (await subscriptionsOf(storage, buyer)).find(s => s.repository === repository && s.group_id === groupId && s.node_id === nodeId) ?? null;
}

/**
 * The lock on one node's updates of one package: a renewal reads the date, asks the repository and writes
 * the date, and a refund ends the purchase. Each holds this lock around its whole act, so a refund never
 * revokes a grant that a renewal at the same moment makes again. False when it was not given in 20 seconds.
 */
export function holdNodeUpdates(s: { buyer: string; repository: string; group_id: string; node_id: string }): ReturnType<typeof takeLock> {
    return takeLock('package-renewal', `${s.buyer}|${subId(s)}`, { standMs: 60_000, waitMs: 20_000 });
}

type Subs = { subs: Record<string, Subscription> };
const parseSubs = (v: unknown): Subs => ({ subs: { ...((v as Partial<Subs> | null | undefined)?.subs ?? {}) } });

/** Write one subscription into the buyer's record, on its version, keeping every other one as stored. */
export async function putSubscription(storage: Storage, sub: Subscription): Promise<void> {
    await updateRecord(storage, NS_PACKAGE_SALES, subKey(sub.buyer), parseSubs,
        cur => ({ ...cur, subs: { ...cur.subs, [subId(sub)]: sub } }), { tag: 'package-sales-subscriptions' });
}

/**
 * Change one stored subscription on the record's version: `change` gets it as it is stored now, so what
 * another write did to it meanwhile stays (a renewal's failure never turns automatic renewal on again
 * for a buyer who turned it off). Null when it is not there; UNCHANGED writes nothing.
 */
export async function changeSubscription(
    storage: Storage, of: Pick<Subscription, 'buyer' | 'repository' | 'group_id' | 'node_id'>,
    change: (cur: Subscription) => Subscription | typeof UNCHANGED,
): Promise<Subscription | null> {
    const after = await updateRecord(storage, NS_PACKAGE_SALES, subKey(of.buyer), parseSubs, cur => {
        const stored = cur.subs[subId(of)];
        const next = stored ? change(stored) : UNCHANGED;
        return next === UNCHANGED ? UNCHANGED : { ...cur, subs: { ...cur.subs, [subId(of)]: { ...next, updatedAt: new Date().toISOString() } } };
    }, { tag: 'package-sales-subscriptions' });
    return after.subs[subId(of)] ?? null;
}

/** Remove one subscription from the buyer's record, keeping every other one; false when it was not there. */
export async function dropSubscription(storage: Storage, sub: Pick<Subscription, 'buyer' | 'repository' | 'group_id' | 'node_id'>): Promise<boolean> {
    const out = { dropped: false };
    await updateRecord(storage, NS_PACKAGE_SALES, subKey(sub.buyer), parseSubs, cur => {
        if (!cur.subs[subId(sub)]) return UNCHANGED;
        const subs = { ...cur.subs };
        delete subs[subId(sub)];
        out.dropped = true;
        return { ...cur, subs };
    }, { tag: 'package-sales-subscriptions' });
    return out.dropped;
}

/**
 * What a request to change automatic renewal calls (REST, MCP and a buyer on another node): stopping it
 * works while the operator has packages turned off, and turning it on is refused as a purchase is.
 */
export async function changeAutoRenew(
    deps: { storage: Storage; config: AimeatConfig }, buyer: string, input: Parameters<typeof setAutoRenew>[2], agent: string | null = null,
): ReturnType<typeof setAutoRenew> {
    const off = input.auto_renew === true ? featureOff(deps.config, 'packages') : null;
    return off ?? setAutoRenew(deps.storage, buyer, input, agent);
}

/**
 * A buyer turns automatic renewal on or off. On needs a card kept at an earlier payment; off applies
 * from the next period, because the date already paid for stays. `agent` is the agent's GAII when an
 * agent of the buyer turns it on: every renewal is then held to that agent's daily purchase limit.
 */
export async function setAutoRenew(
    storage: Storage, buyer: string, input: { repository?: unknown; group_id?: unknown; node_id?: unknown; auto_renew?: unknown },
    agent: string | null = null,
): Promise<{ ok: true; auto_renew: boolean; updates_until: string | null } | Fail> {
    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const sub = await subscriptionFor(storage, buyer, str(input.repository), str(input.group_id), str(input.node_id));
    if (!sub) return fail(404, 'NOT_FOUND', 'No subscription of yours names that package and node.');
    if (typeof input.auto_renew !== 'boolean') return fail(400, 'INVALID_INPUT', 'auto_renew is true or false.');
    if (input.auto_renew && !sub.payment?.payment_method) {
        return fail(409, 'NO_SAVED_PAYMENT', 'No card is kept for this subscription. Renew by hand once with automatic renewal turned on, and the card is kept then.');
    }
    const on = input.auto_renew;
    // On the stored subscription: a renewal that moved the update date since the read above keeps it.
    const stored = await changeSubscription(storage, sub, cur => {
        const next: Subscription = { ...cur, auto_renew: on };
        if (on && agent) { next.auto_renew_by = agent; next.auto_renew_at = new Date().toISOString(); } else { delete next.auto_renew_by; delete next.auto_renew_at; }
        return next;
    });
    if (!stored) return fail(404, 'NOT_FOUND', 'No subscription of yours names that package and node.');
    return { ok: true, auto_renew: on, updates_until: stored.updates_until };
}

// ── Node holders ─────────────────────────────────────────────────────────────────────────────

/**
 * Which buyer on this node holds a node's grant of a package, one record for every sale that named a
 * node. A sale naming a node another buyer holds is refused (secaudit 2026-10, PKG-2): the repository
 * cannot tell this node's buyers apart, so the selling node is the one that can. A subscription
 * exists only for a sale with a renewal, which is why the holder is a record of its own.
 */
const holderId = (repository: string, groupId: string, nodeId: string): string => `${repository}|${groupId}|${nodeId}`;

export async function nodeHolder(storage: Storage, repository: string, groupId: string, nodeId: string): Promise<string | null> {
    const { value } = await getRecord<{ nodes: Record<string, string> }>(storage, 'holders');
    return value?.nodes?.[holderId(repository, groupId, nodeId)] ?? null;
}

type Holders = { nodes: Record<string, string> };
const parseHolders = (v: unknown): Holders => ({ nodes: { ...((v as Partial<Holders> | null | undefined)?.nodes ?? {}) } });

/**
 * Claim a node's grant for `buyer` before the sale asks the repository for it, on the record's
 * version (services/record-cas.ts): of two sales naming one node at the same moment, one holds it,
 * and the other reads the holder it lost to. A claim of a node held by nobody keeps every other
 * node's holder, which a whole-record write from a stale copy used to lose. Answers who holds the
 * node now, and whether this call made the claim (so a refused grant can take it back).
 */
export async function claimNodeHolder(storage: Storage, repository: string, groupId: string, nodeId: string, buyer: string): Promise<{ holder: string; claimed: boolean }> {
    const id = holderId(repository, groupId, nodeId);
    const out = { holder: buyer, claimed: false };
    await updateRecord(storage, NS_PACKAGE_SALES, 'holders', parseHolders, cur => {
        out.holder = cur.nodes[id] ?? buyer;
        out.claimed = !cur.nodes[id];
        return out.claimed ? { nodes: { ...cur.nodes, [id]: buyer } } : UNCHANGED;
    }, { tag: 'package-sales-holders' });
    return out;
}

/** Take back a claim this sale made, when the repository refused the grant it was for. */
export async function releaseNodeHolder(storage: Storage, repository: string, groupId: string, nodeId: string, buyer: string): Promise<void> {
    const id = holderId(repository, groupId, nodeId);
    await updateRecord(storage, NS_PACKAGE_SALES, 'holders', parseHolders, cur => {
        if (cur.nodes[id] !== buyer) return UNCHANGED;
        const nodes = { ...cur.nodes };
        delete nodes[id];
        return { nodes };
    }, { tag: 'package-sales-holders' });
}

/** Every buyer's subscriptions, for the daily renewal job. */
export async function allSubscriptions(storage: Storage): Promise<Subscription[]> {
    const { items } = await listAllMemoryPages(storage, { ownerPrefix: NS_PACKAGE_SALES, prefix: 'subscriptions.' });
    return items.filter(r => r.ownerGaii === NS_PACKAGE_SALES).flatMap(r => Object.values(((r.value as { subs?: Record<string, Subscription> } | undefined)?.subs) ?? {}));
}

// ── Requests (offers granted on approval) ───────────────────────────────────────────────────

export interface SaleRequest {
    id: string;
    buyer: string;
    repository: string;
    group_id: string;
    node?: { node_id: string; url: string; public_key: string };
    order: string;
    state: 'waiting' | 'approved' | 'refused';
    outcome?: Record<string, unknown>;
    createdAt: string;
    expiresAt: string;
}

export async function readRequests(storage: Storage): Promise<SaleRequest[]> {
    const { value } = await getRecord<{ requests: Record<string, SaleRequest> }>(storage, 'requests');
    const now = Date.now();
    return Object.values(value?.requests ?? {}).filter(r => r.state !== 'waiting' || Date.parse(r.expiresAt) > now);
}

type Requests = { requests: Record<string, SaleRequest> };
const parseRequests = (v: unknown): Requests => ({ requests: { ...((v as Partial<Requests> | null | undefined)?.requests ?? {}) } });

export async function putRequest(storage: Storage, req: Omit<SaleRequest, 'id' | 'createdAt' | 'expiresAt'> & Partial<Pick<SaleRequest, 'id' | 'createdAt' | 'expiresAt'>>): Promise<SaleRequest> {
    const now = Date.now();
    const full: SaleRequest = {
        ...req, id: req.id ?? `psr_${randomUUID()}`,
        createdAt: req.createdAt ?? new Date(now).toISOString(),
        expiresAt: req.expiresAt ?? new Date(now + 30 * 86_400_000).toISOString(),
    };
    // Settled and expired requests older than 90 days leave the record, so it does not grow forever.
    // Written on the record's version, so a request filed while another is decided is kept.
    await updateRecord(storage, NS_PACKAGE_SALES, 'requests', parseRequests, cur => {
        const keep = Object.fromEntries(Object.entries(cur.requests).filter(([, r]) => Date.parse(r.createdAt) > now - 90 * 86_400_000));
        return { requests: { ...keep, [full.id]: full } };
    }, { tag: 'package-sales-requests' });
    return full;
}

/**
 * Decide a waiting request on the record's version: of two decisions at the same moment, one moves
 * it from `waiting` to `state` and gets it back, the other gets null (ALREADY_DECIDED), before
 * anything is granted. An approval that then fails puts the request back with putRequest.
 */
export async function claimRequest(storage: Storage, id: string, state: 'approved' | 'refused'): Promise<SaleRequest | null> {
    const out: { claimed: SaleRequest | null } = { claimed: null };
    await updateRecord(storage, NS_PACKAGE_SALES, 'requests', parseRequests, cur => {
        const r = cur.requests[id];
        out.claimed = r && r.state === 'waiting' && Date.parse(r.expiresAt) > Date.now() ? { ...r, state } : null;
        return out.claimed ? { requests: { ...cur.requests, [id]: out.claimed } } : UNCHANGED;
    }, { tag: 'package-sales-requests' });
    return out.claimed;
}
