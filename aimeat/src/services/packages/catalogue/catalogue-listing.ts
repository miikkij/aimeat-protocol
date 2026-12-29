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
 *   public data map, which says what it stores), the price when the package is on sale, and for a
 *   package that carries an install bundle the group ids of the packages it installs (`includes`),
 *   so an app's page can name the packages it is part of. An app's part
 *   carries its icon and its description too, so a package's page names each of its apps.
 *
 *   ONLY WHAT IS PRESENTED. A package without catalogue fields is not listed: a node's reference
 *   packages are public so other nodes can pull them, and they are not something a person picks from a
 *   catalogue (Jouni's review of the Apps view, 4.12.2026).
 *
 *   PUBLIC, AND WHAT IS ON SALE. Every `visibility: 'public'`, `status: 'published'` row, and a private
 *   published package whose author's offer is on sale for money and whose author named a selling node:
 *   its listing is public while it is on sale (as aimeat_package_price_set makes a package's listing
 *   public on one node), with `sellers`, the nodes a place buys it from (app catalogue task B5). Its
 *   content stays private: only a node the repository granted is served it. A private package sold to
 *   some nodes is also listed to them by GET /v1/federation/packages, signed, as before.
 * @structure CatalogueEntry · CatalogueSeller · catalogueListing(storage, peers, config) · catalogueEntryOf(storage, p)
 * @usage const entries = await catalogueListing(storage, peers, config);
 * @version-history
 *   2026-12-29 — An app part's data map names the data packages it reads only while they are public, as
 *     every other reader of the map is told (security review portion 90, A-2).
 *   2026-12-27 — A closed account's package on sale is not listed; its public ones the storage read leaves
 *     out (consumer accounts phase 5).
 *   2026-12-26 — catalogueListing reads the packages without component content (security review portion
 *     63, F-a0f1331112): anybody may ask for it, and it read up to 500 packages whole.
 *   v1.4.0 — 2026-12-11 — A private package on sale for money with a selling node is listed, with its
 *     `sellers` ({ node_id, url, public_key }), so a place buys it from Get apps
 *     (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.3.0 — 2026-12-05 — An entry names the packages it uses a part of (`uses`, manifest
 *     expects.packages), so Get apps says what it needs.
 *   v1.2.1 — 2026-12-05 — catalogueListing reads one row per package (latestPerGroup), at the version an
 *     install takes, so its limit counts packages.
 *   v1.2.0 — 2026-12-04 — catalogueEntryOf: one version as an entry, for the signed listing's private
 *     rows too (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 *   v1.1.0 — 2026-12-04 — `includes`: the packages an install bundle installs (Get apps' entry page).
 *     Only packages with catalogue fields are listed. An app part carries its icon and descriptions.
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, PackageRecord } from '../../../storage/interface.js';
import type { DataMap } from '../../data-map-record/data-map-types.js';
import { mapToldTo } from '../../compliance/data-map-access.js';
import type { PeerInfo } from '../../federation.js';
import { catalogOf, type PackageCatalog } from './package-catalog.js';
import { readOffer, currentTerms, type Money } from '../sale/package-offer.js';
import { bundleOfPackage } from '../../install-set/set-spec.js';
import { expectsOf } from '../compose/package-expects.js';
import { listSellers } from '../sale/package-sellers.js';
import { ownerWithheld } from '../../../storage/withheld.js';

/** A node that sells a package to places, as a place reaches it. */
export interface CatalogueSeller { node_id: string; url: string; public_key: string }

export interface CataloguePart {
    id: string;
    type: string;
    label: string;
    /**
     * For an app: its own name, version, icon (the sign its maker chose) and description (with the ones
     * per language its maker wrote), and the public data map it carries (what it stores).
     */
    app?: { name?: string; version?: string; icon?: string; description?: string; descriptions?: Record<string, string>; datamap?: unknown };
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
    /** For a package that carries an install bundle: the group ids of the packages it installs. */
    includes?: string[];
    /** The packages it uses a part of (manifest expects.packages), which its install brings first. */
    uses?: string[];
    /** For a package on sale: the nodes a place buys it from (package-place-purchase.ts). */
    sellers?: CatalogueSeller[];
}

const LIMIT = 500;

/** An app's descriptions per language, the string ones only, each at most 600 characters; null when none. */
function textsOf(v: unknown): Record<string, string> | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, string> = {};
    for (const [lang, text] of Object.entries(v as Record<string, unknown>)) {
        if (/^[a-z]{2}$/.test(lang) && typeof text === 'string' && text.trim()) out[lang] = text.slice(0, 600);
    }
    return Object.keys(out).length ? out : null;
}

/**
 * A part's data map as anyone is told it: the data packages it reads by name only while they are public
 * (compliance/data-map-access.ts mapToldTo). A package composed before 2026-12-29 can name others. Without
 * the node's config none is named. A package pulled from another node keeps what that node gave.
 */
async function toldMap(storage: Storage, config: AimeatConfig | undefined, p: PackageRecord, map: unknown): Promise<unknown> {
    if (p.upstream || !map || typeof map !== 'object' || !Array.isArray((map as Partial<DataMap>).reads)) return map;
    if (config) return (await mapToldTo({ storage, config }, p.authorGhii, null, map as DataMap)).dataMap;
    const { reads, ...rest } = map as DataMap;
    void reads;
    return rest;
}

async function partsOf(storage: Storage, p: PackageRecord, config: AimeatConfig | undefined): Promise<CataloguePart[]> {
    return Promise.all(p.components.map(async c => {
        const meta = (c.meta ?? {}) as { app?: { name?: unknown; version?: unknown; icon?: unknown; description?: unknown; descriptions?: unknown; datamap?: unknown } };
        const app = c.type === 'app' && meta.app && typeof meta.app === 'object'
            ? {
                ...(typeof meta.app.name === 'string' ? { name: meta.app.name } : {}),
                ...(typeof meta.app.version === 'string' ? { version: meta.app.version } : {}),
                ...(typeof meta.app.icon === 'string' && meta.app.icon.length <= 16 ? { icon: meta.app.icon } : {}),
                ...(typeof meta.app.description === 'string' ? { description: meta.app.description.slice(0, 600) } : {}),
                ...(textsOf(meta.app.descriptions) ? { descriptions: textsOf(meta.app.descriptions)! } : {}),
                ...(meta.app.datamap !== undefined ? { datamap: await toldMap(storage, config, p, meta.app.datamap) } : {}),
            }
            : undefined;
        return { id: c.id, type: c.type, label: c.label ?? '', ...(app ? { app } : {}) };
    }));
}

/** The price of a package on sale, or null when it is free to install. */
async function priceOf(storage: Storage, groupId: string): Promise<CataloguePrice | null> {
    const offer = await readOffer(storage, groupId);
    if (!offer || offer.state !== 'on_sale') return null;
    const terms = currentTerms(offer);
    if (!terms || terms.grant !== 'payment') return null;
    return { once: terms.price, updates_days: terms.updates.included_days, renewal: terms.updates.renewal };
}

/**
 * Every public, published package once, at the version an install takes (latestPerGroup), so
 * LIMIT counts packages and not versions. With `config` a part's data map names the public data packages it reads.
 */
export async function catalogueListing(storage: Storage, peers: Map<string, PeerInfo> = new Map(), config?: AimeatConfig): Promise<CatalogueEntry[]> {
    // Without component content: an entry shows the parts, and the install bundle stays readable.
    const { packages } = await storage.listPackages({ status: 'published', visibility: 'public', latestPerGroup: true, withoutContent: true, limit: LIMIT });
    const out: CatalogueEntry[] = [];
    for (const p of packages) {
        // Only a package its author presented for the catalogue (B2): the reference packages a node seeds
        // are public for other reasons and are not something a person installs from a catalogue.
        if (!catalogOf(p.manifest)) continue;
        out.push(await catalogueEntryOf(storage, p, { config }));
    }
    // A private package on sale for money, with a node that sells it: its listing, never its content.
    const { packages: own } = await storage.listPackages({ status: 'published', visibility: 'private', latestPerGroup: true, withoutContent: true, limit: LIMIT });
    for (const p of own) {
        if (ownerWithheld(p.author) || !catalogOf(p.manifest) || !(await priceOf(storage, p.packageGroupId))) continue;
        const sellers = await sellersOf(storage, peers, p.author);
        if (!sellers.length) continue;
        out.push({ ...await catalogueEntryOf(storage, p, { config }), sellers });
    }
    return out;
}

/** The author's selling nodes this repository holds as active peers with a key and an address. */
async function sellersOf(storage: Storage, peers: Map<string, PeerInfo>, author: string): Promise<CatalogueSeller[]> {
    const out: CatalogueSeller[] = [];
    for (const s of await listSellers(storage, author)) {
        const peer = peers.get(s.nodeId);
        if (peer && peer.status === 'active' && peer.url && peer.publicKey) out.push({ node_id: peer.nodeId, url: peer.url, public_key: peer.publicKey });
    }
    return out;
}

/**
 * One package version as a catalogue entry: the public catalogue's entries, and the private rows of the
 * signed listing a node gets of what was distributed to it (package-entitlements.ts repositoryListing),
 * so Get apps shows both with the same page. `catalog` is null for a package its author presented with
 * no catalogue fields; `price` is left out for a private package the node holds already.
 */
export async function catalogueEntryOf(storage: Storage, p: PackageRecord, opts: { price?: boolean; config?: AimeatConfig } = {}): Promise<CatalogueEntry> {
    const bundle = bundleOfPackage(p);
    const uses = expectsOf(p.manifest).packages ?? [];
    return {
        group_id: p.packageGroupId, name: p.name, version: p.version, published_at: p.createdAt,
        changelog: p.changelog ?? '', description: p.description ?? '', category: p.category ?? 'other',
        catalog: catalogOf(p.manifest), parts: await partsOf(storage, p, opts.config), price: opts.price === false ? null : await priceOf(storage, p.packageGroupId),
        ...(bundle?.ok ? { includes: bundle.value.packages.map(b => b.groupId) } : {}),
        ...(uses.length ? { uses } : {}),
    };
}
