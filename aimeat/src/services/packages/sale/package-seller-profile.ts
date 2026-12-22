/**
 * @file services/packages/sale/package-seller-profile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a selling node sells as, shown to a buyer before the payment: the company's legal
 *   name, its business id, its address, a contact address, and where its terms and its refund terms
 *   are read. A place's Get apps shows these next to the Buy button (package-place-purchase.ts), and
 *   a place's purchase is refused until the name and the terms are set.
 *
 *   ONE RECORD PER SELLER OF RECORD, `seller-profile.<account>`, in the system namespace
 *   `package-sales` (package-sale-catalogue.ts): written only through the operator's endpoint, read
 *   by the sale. The node writes no terms of its own; the seller's company supplies them.
 * @structure SellerProfile · readSellerProfile() · setSellerProfile() · sellerProfileReady()
 * @version-history
 *   2026-12-22 — The contact address is checked by the shared isValidEmail (utils/email-validator.ts).
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import type { Storage } from '../../../storage/interface.js';
import { NS_PACKAGE_SALES } from './package-sale-catalogue.js';
import { isValidEmail } from '../../../utils/email-validator.js';

export interface SellerProfile {
    legal_name: string;
    business_id: string | null;
    address: string | null;
    contact_email: string | null;
    terms_url: string;
    refund_terms_url: string | null;
    updatedAt: string;
}

const keyOf = (account: string): string => `seller-profile.${account}`;
const TEXT_MAX = 300;

/** The profile of a seller of record, or null when none was set. */
export async function readSellerProfile(storage: Storage, account: string): Promise<SellerProfile | null> {
    const v = (await storage.getMemory(NS_PACKAGE_SALES, keyOf(account)))?.value as SellerProfile | undefined;
    return v && typeof v.legal_name === 'string' && typeof v.terms_url === 'string' ? v : null;
}

/** Whether a buyer can be shown who sells and on what terms: a name and the terms. */
export function sellerProfileReady(p: SellerProfile | null): p is SellerProfile {
    return !!p && !!p.legal_name.trim() && !!p.terms_url.trim();
}

function httpsUrl(v: unknown, field: string): string | null {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || v.length > 500) throw Object.assign(new Error(`${field} is an https address of at most 500 characters.`), { code: 'INVALID_INPUT' });
    let u: URL;
    try { u = new URL(v); } catch { throw Object.assign(new Error(`${field} is not an address.`), { code: 'INVALID_INPUT' }); }
    if (u.protocol !== 'https:') throw Object.assign(new Error(`${field} is an https address.`), { code: 'INVALID_INPUT' });
    return u.toString();
}

function text(v: unknown, field: string): string | null {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || v.length > TEXT_MAX) throw Object.assign(new Error(`${field} is a text of at most ${TEXT_MAX} characters.`), { code: 'INVALID_INPUT' });
    return v.trim() || null;
}

/** Set the whole profile of `account`. Throws an error with `code` INVALID_INPUT on a bad field. */
export async function setSellerProfile(storage: Storage, account: string, input: Record<string, unknown>): Promise<SellerProfile> {
    const legal = text(input.legal_name, 'legal_name');
    const terms = httpsUrl(input.terms_url, 'terms_url');
    if (!legal || !terms) throw Object.assign(new Error('legal_name and terms_url are required: a buyer sees who sells and on what terms before paying.'), { code: 'INVALID_INPUT' });
    const email = text(input.contact_email, 'contact_email');
    if (email && !isValidEmail(email)) throw Object.assign(new Error('contact_email is not an email address.'), { code: 'INVALID_INPUT' });
    const profile: SellerProfile = {
        legal_name: legal, business_id: text(input.business_id, 'business_id'), address: text(input.address, 'address'),
        contact_email: email, terms_url: terms, refund_terms_url: httpsUrl(input.refund_terms_url, 'refund_terms_url'),
        updatedAt: new Date().toISOString(),
    };
    const now = profile.updatedAt;
    await storage.setMemory({
        key: keyOf(account), ownerGaii: NS_PACKAGE_SALES, value: profile as unknown as Record<string, unknown>, visibility: 'private',
        tags: ['package-sale'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    return profile;
}
