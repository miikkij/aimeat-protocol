/**
 * @file services/packages/catalogue/catalogue-listing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public catalogue a package repository offers every node: each public, published
 *   package once, at its newest version, with what the Apps view shows about it (aimeat-apps
 *   catalogue/sovelluskatalogi-suunnitelma.md, B2). Read by GET /v1/packages/catalogue with no
 *   sign-in, because the same packages are already served to anyone by GET /v1/packages/:g/export.
 *
 *   WHAT AN ENTRY HOLDS. The catalogue fields (package-catalog.ts), the version, its date and its
 *   changelog, what the package holds (each part with its kind, and for an app its name, version and
 *   public data map, which says what it stores), and the price when the package is on sale. A package
 *   without catalogue fields is listed with its name and description, so nothing published goes
 *   missing; the Apps view shows such an entry plainly.
 *
 *   NOTHING PRIVATE. Only `visibility: 'public'` and `status: 'published'` rows are read. A private
 *   package sold to some nodes is listed to them by GET /v1/federation/packages, signed, as before.
 * @structure CatalogueEntry · catalogueListing(storage)
 * @usage const entries = await catalogueListing(storage);
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B2).
 */
import type { Storage, PackageRecord } from '../../../storage/interface.js';
import { catalogOf, type PackageCatalog } from './package-catalog.js';
import { readOffer, currentTerms, type Money } from '../sale/package-offer.js';

export interface CataloguePart {
    id: string;
    type: string;
    label: string;
    /** For an app: its own name and version, and the public data map it carries (what it stores). */
    app?: { name?: string; version?: string; datamap?: unknown };
}

export interface CataloguePrice {
    /** A one-time price, or null when only the updates are paid for. */
    once: Money | null;
    /** How many days of updates come with the purchase. */
    updates_days: number;
    /** What keeps the updates coming after that, per period, or null. */
    renewal: (Money & { period_days: number }) | null;
}

export interface CatalogueEntry {
    group_id: string;
    name: string;
    version: string;
    published_at: string;
    changelog: string;
    description: string;
    category: string;
    catalog: PackageCatalog | null;
    parts: CataloguePart[];
    /** null: free to install. */
    price: CataloguePrice | null;
}

const LIMIT = 500;

function partsOf(p: PackageRecord): CataloguePart[] {
    return p.components.map(c => {
        const meta = (c.meta ?? {}) as { app?: { name?: unknown; version?: unknown; datamap?: unknown } };
        const app = c.type === 'app' && meta.app && typeof meta.app === 'object'
            ? {
                ...(typeof meta.app.name === 'string' ? { name: meta.app.name } : {}),
                ...(typeof meta.app.version === 'string' ? { version: meta.app.version } : {}),
                ...(meta.app.datamap !== undefined ? { datamap: meta.app.datamap } : {}),
            }
            : undefined;
        return { id: c.id, type: c.type, label: c.label ?? '', ...(app ? { app } : {}) };
    });
}

/** The price of a package on sale, or null when it is free to install. */
async function priceOf(storage: Storage, groupId: string): Promise<CataloguePrice | null> {
    const offer = await readOffer(storage, groupId);
    if (!offer || offer.state !== 'on_sale') return null;
    const terms = currentTerms(offer);
    if (!terms || terms.grant !== 'payment') return null;
    return { once: terms.price, updates_days: terms.updates.included_days, renewal: terms.updates.renewal };
}

/** Every public, published package once, newest version first as the storage lists them. */
export async function catalogueListing(storage: Storage): Promise<CatalogueEntry[]> {
    const { packages } = await storage.listPackages({ status: 'published', visibility: 'public', limit: LIMIT });
    const seen = new Set<string>();
    const out: CatalogueEntry[] = [];
    for (const p of packages) {
        if (seen.has(p.packageGroupId)) continue;
        seen.add(p.packageGroupId);
        out.push({
            group_id: p.packageGroupId, name: p.name, version: p.version, published_at: p.createdAt,
            changelog: p.changelog ?? '', description: p.description ?? '', category: p.category ?? 'other',
            catalog: catalogOf(p.manifest), parts: partsOf(p), price: await priceOf(storage, p.packageGroupId),
        });
    }
    return out;
}
