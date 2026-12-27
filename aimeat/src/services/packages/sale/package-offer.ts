/**
 * @file src/services/packages/sale/package-offer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package offer: the terms on which a package's author lets seller nodes sell a package
 *   group (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e, section 2).
 *
 *   ONE RECORD PER GROUP, `offer.<groupId>`, in the system namespace of the entitlements
 *   (`package-entitlements`), beside `entitlements.<groupId>` and `sellers.<author>`. No principal can
 *   address it, so it is written only here, by the package's author or an operator.
 *
 *   TERMS ARE APPENDED, NEVER REWRITTEN. A price change is a new terms entry; the last one is current.
 *   A seller and a buyer who accepted terms keep them (the entitlement and the selling node's order
 *   record the terms id and its amounts), so a new price reaches only new sales. A new package version
 *   changes nothing here: a version carries no price.
 *
 *   WHAT THE TERMS SAY. How access is granted (`payment`, `approval` or `automatic`), a one-time price
 *   (required for payment, null otherwise; money only, EUR or USD micro-units: a morsel is pacing,
 *   never a price, per ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa),
 *   how many days of updates come with it and the renewal price and period, the release channel, the
 *   licence (one subject per purchase; `node` is the only subject today), how tax is to be read (the
 *   platform does not decide tax), and a support and a security contact, both required for a paid
 *   offer. Nothing about content or permissions: those come from the package.
 *
 *   STATE. `on_sale` sells; `paused` stops new sales and keeps renewals; `ended` stops both, and every
 *   entitlement runs to its own date.
 *
 *   ONLY A PRIVATE PACKAGE has an offer: a public one is served to anyone, so there is nothing to sell.
 * @structure OfferTerms · PackageOffer · readOffer() · isOfferAuthor() · currentTerms() · setOffer()
 * @usage
 *   const offer = await readOffer(storage, groupId);
 *   const out = await setOffer(storage, { owner, isOperator }, groupId, { terms, state });
 * @version-history
 *   2026-12-27 — publicOffer reads as paused while the author's account is closed: no new sale, and
 *     renewals go on (consumer accounts phase 5).
 *   2026-12-25 — A package the caller has no relation to answers as a missing one (package-read.ts
 *     knowsPackage; consumer accounts phase 1, row 7).
 *   2026-12-22 — A support address is checked by the shared isValidEmail (utils/email-validator.ts).
 *   2026-12-17 — setOffer writes on the record's version and counts the terms id inside the write
 *     (F-7bf701ec34); isOfferAuthor asks the package's author column too, so an offer an earlier erasure
 *     left under a released name is nobody's (F-88fbe66a7a) (secaudit portion 28).
 *   v1.2.0 — 2026-12-12 — offerCapabilities() names the package (`name`), so a seller's card page shows it.
 *   v1.1.1 — 2026-10-11 — The currency refusal and the header say a morsel is pacing, never a price.
 *   v1.1.0 — 2026-10-02 — offerCapabilities(): what the version on sale can do, for a seller's review
 *     (package sale design, phase 5).
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 3).
 */
import type { Storage, PackageComponent } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { NS_PACKAGE_ENTITLEMENTS } from './package-entitlements.js';
import { packageCapabilities } from '../install/package-capabilities.js';
import { knowsPackage } from '../compose/package-read.js';
import { bundleOfComponents } from '../../install-set/set-spec.js';
import { MONEY_CURRENCIES, integerMicros } from '../../../commerce/money.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { isValidEmail } from '../../../utils/email-validator.js';
import { ownerWithheld } from '../../../storage/withheld.js';

export type OfferGrant = 'payment' | 'approval' | 'automatic';
export type OfferState = 'on_sale' | 'paused' | 'ended';

export interface Money { amount: number; currency: string }

export interface OfferTerms {
    id: string;
    createdAt: string;
    grant: OfferGrant;
    /** One-time price in micro-units; required for `payment`, null otherwise. */
    price: Money | null;
    updates: { included_days: number; renewal: (Money & { period_days: number }) | null };
    channel: 'stable' | 'beta';
    licence: { subject: 'node'; per: 'purchase'; spdx?: string; terms_url?: string; text_sha256?: string };
    tax: { prices_include_tax: boolean; category?: string };
    support: { email?: string; security_email?: string };
}

export interface PackageOffer {
    groupId: string;
    author: string;
    state: OfferState;
    terms: OfferTerms[];
    updatedAt: string;
}

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

const key = (groupId: string): string => `offer.${groupId}`;

const parseOffer = (raw: unknown): PackageOffer | null => {
    const v = raw as PackageOffer | undefined;
    return v && Array.isArray(v.terms) ? v : null;
};

export async function readOffer(storage: Storage, groupId: string): Promise<PackageOffer | null> {
    return parseOffer((await storage.getMemory(NS_PACKAGE_ENTITLEMENTS, key(groupId)))?.value);
}

/**
 * Whether `owner` is the offer's author: the offer names them and so does the package's author column,
 * as setOffer asks. An erased author's name is released for reuse and the column takes the erasure's
 * pseudonym, so an offer an earlier erasure left under the name is nobody's (secaudit portion 28,
 * F-88fbe66a7a). The author's read on REST and MCP asks this.
 */
export async function isOfferAuthor(storage: Storage, offer: PackageOffer, owner: string): Promise<boolean> {
    if (offer.author !== owner) return false;
    return (await storage.listVersions(offer.groupId, 1, 0)).versions[0]?.author === owner;
}

/** The terms a new sale is made on, or null when there are none. */
export function currentTerms(offer: PackageOffer | null): OfferTerms | null {
    return offer && offer.terms.length ? offer.terms[offer.terms.length - 1]! : null;
}

/** Terms by id, for a renewal on what was accepted. */
export function termsById(offer: PackageOffer | null, id: string): OfferTerms | null {
    return offer?.terms.find(t => t.id === id) ?? null;
}

function money(raw: unknown, field: string): Money | Fail {
    const o = raw as { amount?: unknown; currency?: unknown } | null;
    if (!o || typeof o !== 'object') return fail(400, 'INVALID_INPUT', `${field} is { amount, currency }.`);
    const currency = typeof o.currency === 'string' ? o.currency.toUpperCase() : '';
    if (!(MONEY_CURRENCIES as readonly string[]).includes(currency)) {
        return fail(400, 'INVALID_INPUT', `${field}.currency is one of ${MONEY_CURRENCIES.join(', ')}: an offer is priced in money. A morsel is pacing, never a price.`);
    }
    if (typeof o.amount !== 'number' || !Number.isFinite(o.amount) || o.amount <= 0) {
        return fail(400, 'INVALID_INPUT', `${field}.amount is a positive number of micro-units (1 EUR = 1000000).`);
    }
    return { amount: integerMicros(o.amount), currency };
}

/** Check new terms as the author gave them. */
export function validateTerms(raw: unknown, now: string, id: string): OfferTerms | Fail {
    const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const grant = t.grant ?? 'payment';
    if (grant !== 'payment' && grant !== 'approval' && grant !== 'automatic') {
        return fail(400, 'INVALID_INPUT', 'grant is "payment", "approval" or "automatic".');
    }
    let price: Money | null = null;
    if (grant === 'payment') {
        const p = money(t.price, 'price');
        if ('ok' in p) return p;
        price = p;
    } else if (t.price !== undefined && t.price !== null) {
        return fail(400, 'INVALID_INPUT', `An offer granted on ${grant === 'approval' ? 'approval' : 'request'} has no price; leave price out or null.`);
    }
    const u = (t.updates && typeof t.updates === 'object' ? t.updates : {}) as Record<string, unknown>;
    const included = u.included_days ?? 30;
    if (typeof included !== 'number' || !Number.isInteger(included) || included < 0 || included > 3650) {
        return fail(400, 'INVALID_INPUT', 'updates.included_days is a whole number of days from 0 to 3650.');
    }
    let renewal: OfferTerms['updates']['renewal'] = null;
    if (u.renewal !== undefined && u.renewal !== null) {
        const r = u.renewal as Record<string, unknown>;
        const m = money(r, 'updates.renewal');
        if ('ok' in m) return m;
        const period = r.period_days;
        if (typeof period !== 'number' || !Number.isInteger(period) || period < 1 || period > 3650) {
            return fail(400, 'INVALID_INPUT', 'updates.renewal.period_days is a whole number of days from 1 to 3650.');
        }
        renewal = { ...m, period_days: period };
    }
    const channel = t.channel ?? 'stable';
    if (channel !== 'stable' && channel !== 'beta') return fail(400, 'INVALID_INPUT', 'channel is "stable" or "beta".');
    const l = (t.licence && typeof t.licence === 'object' ? t.licence : {}) as Record<string, unknown>;
    const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const licence: OfferTerms['licence'] = {
        subject: 'node', per: 'purchase',
        ...(str(l.spdx, 64) ? { spdx: str(l.spdx, 64)! } : {}),
        ...(str(l.terms_url, 500) ? { terms_url: str(l.terms_url, 500)! } : {}),
        ...(str(l.text_sha256, 64) && /^[0-9a-f]{64}$/.test(String(l.text_sha256)) ? { text_sha256: String(l.text_sha256) } : {}),
    };
    const x = (t.tax && typeof t.tax === 'object' ? t.tax : {}) as Record<string, unknown>;
    const tax: OfferTerms['tax'] = { prices_include_tax: x.prices_include_tax === true, ...(str(x.category, 64) ? { category: str(x.category, 64)! } : {}) };
    const s = (t.support && typeof t.support === 'object' ? t.support : {}) as Record<string, unknown>;
    const support: OfferTerms['support'] = {};
    for (const f of ['email', 'security_email'] as const) {
        const v = str(s[f], 254);
        if (v && !isValidEmail(v)) return fail(400, 'INVALID_INPUT', `support.${f} is an email address.`);
        if (v) support[f] = v;
    }
    // The one field a buyer who finds a problem needs, and it costs the author nothing.
    if (grant === 'payment' && !support.security_email) {
        return fail(400, 'INVALID_INPUT', 'A paid offer names support.security_email: where a buyer reports a security problem.');
    }
    return { id, createdAt: now, grant, price, updates: { included_days: included, renewal }, channel, licence, tax, support };
}

/**
 * Set the offer of a package group: append new terms, change the state, or both. Only the package's
 * author or an operator; only for a private package.
 */
export async function setOffer(
    storage: Storage, caller: { owner: string; isOperator: boolean }, groupId: string,
    input: { terms?: unknown; state?: unknown },
): Promise<{ ok: true; offer: PackageOffer } | Fail> {
    const latest = (await storage.listVersions(groupId, 1, 0)).versions[0];
    if (!latest || !(await knowsPackage(storage, latest, caller))) return fail(404, 'NOT_FOUND', `Package not found: ${groupId}`);
    if (latest.author !== caller.owner && !caller.isOperator) {
        return fail(403, 'FORBIDDEN', 'Only the package\'s author or an operator sets the terms it is sold on.');
    }
    if (latest.visibility !== 'private') {
        return fail(409, 'OFFER_NEEDS_PRIVATE', 'A public package is served to anyone, so there is nothing to sell. Make it private first.');
    }
    if (input.state !== undefined && input.state !== 'on_sale' && input.state !== 'paused' && input.state !== 'ended') {
        return fail(400, 'INVALID_INPUT', 'state is "on_sale", "paused" or "ended".');
    }
    // Written on the record's version, the terms id counted inside the change (record-cas.ts): two
    // writers at the same moment each append their terms under an id of their own, where a write from
    // a stale copy dropped the other's terms and both issued the same id (secaudit portion 28, F-7bf701ec34).
    let refusal: Fail | null = null;
    let offer: PackageOffer | null = null;
    await updateRecord<PackageOffer | null>(storage, NS_PACKAGE_ENTITLEMENTS, key(groupId), parseOffer, prev => {
        refusal = null;
        if (input.terms === undefined && !prev) { refusal = fail(400, 'INVALID_INPUT', 'A new offer needs its terms.'); return UNCHANGED; }
        const now = new Date().toISOString();
        const terms = [...(prev?.terms ?? [])];
        if (input.terms !== undefined) {
            const t = validateTerms(input.terms, now, `t${terms.length + 1}`);
            if ('ok' in t) { refusal = t; return UNCHANGED; }
            terms.push(t);
        }
        offer = {
            groupId, author: latest.author, terms, updatedAt: now,
            state: (input.state as OfferState | undefined) ?? prev?.state ?? 'on_sale',
        };
        return offer;
    }, { tag: 'package-offer' });
    const refused = refusal as Fail | null;
    if (refused) return refused;
    return { ok: true, offer: offer as unknown as PackageOffer };
}

/**
 * What the version on sale can do, for a seller's review (phase 5, review on a selling node): the
 * newest published version and the capability summary of its parts. For an install bundle, the
 * parts of the newest published version of every package it lists. The hash changes when a new
 * version can do more or less, and only then. `name` is the package's own name, which a seller's
 * card page shows when its operator gave the sale no title; it is not part of the hash.
 */
export async function offerCapabilities(
    storage: Storage, config: AimeatConfig, groupId: string,
): Promise<{ version: string; name: string; items: string[]; hash: string } | null> {
    const pkg = await storage.getLatestPublished(groupId);
    if (!pkg) return null;
    const components: PackageComponent[] = [...pkg.components];
    const bundle = bundleOfComponents(pkg.components);
    if (bundle?.ok) {
        for (const p of bundle.value.packages) {
            const listed = await storage.getLatestPublished(p.groupId);
            if (listed) components.push(...listed.components.map(c => ({ ...c, id: `${p.groupId}/${c.id}` })));
        }
    }
    const summary = packageCapabilities(components, config, pkg.author);
    return { version: pkg.version, name: pkg.name, items: summary.items, hash: summary.hash };
}

/**
 * The offer as anyone may read it: the state and the current terms, with the earlier ones' ids. A closed
 * author's offer on sale reads as paused, which every selling node takes as no new sale.
 */
export function publicOffer(offer: PackageOffer): Record<string, unknown> {
    const state = offer.state === 'on_sale' && ownerWithheld(offer.author) ? 'paused' : offer.state;
    return { group_id: offer.groupId, author: offer.author, state, terms: currentTerms(offer), earlier_terms: offer.terms.slice(0, -1).map(t => t.id), updated_at: offer.updatedAt };
}
