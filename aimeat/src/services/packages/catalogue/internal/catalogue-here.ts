/**
 * @file services/packages/catalogue/internal/catalogue-here.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The packages a person gets from this AIMEAT itself, as Get apps entries beside the
 *   repository's: every public published package of another account here (the node's own seeded
 *   packages among them), and every package its author sells to accounts here. The Packages page of
 *   Settings & Controls shows what is installed and the person's own packages; new ones are got only
 *   from Get apps (Jouni, 2026-12-05).
 *
 *   AN ENTRY is the catalogue entry of the version an install takes (catalogueEntryOf), with `source`
 *   "here", its author, and for a package on sale its `account_sale`: the price, whether this account
 *   owns it, and the checkout line that buys it. A pulled copy (upstream) is not listed: it is
 *   somebody's own copy of a package from elsewhere.
 *
 *   ITS STATE is the reader's own, in the repository entries' shape: the local group is the package's
 *   own group, the install is the reader's newest install of it, and an update is available when that
 *   install runs another version than the entry's.
 * @structure HereEntry · hereEntries(deps, owner)
 * @usage const here = await hereEntries({ storage, config }, owner);   // default-repository.ts catalogueFor
 * @version-history
 *   2026-12-29 — Hands the config on, so an entry's data map names the public data packages (security review portion 90, A-2).
 *   2026-12-26 — The public packages are read without component content (security review portion 63,
 *     F-a0f1331112); an install bundle stays readable, so places and the installed state are as before.
 *   v1.2.0 — 2026-12-23 — `places` are named in the language of the reader's account, as the install
 *     writes them (services/install-set/set-texts.ts).
 *   v1.1.0 — 2026-12-05 — `places` on an entry whose install makes shared places and workspaces
 *     (services/install-set/set-examples.ts placesOfComponents), the same list GET /v1/packages/tab gives,
 *     so Get apps says before the install what it makes.
 *   v1.0.0 — 2026-12-05 — Initial (the Packages page redesign: new packages from Get apps only).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { catalogueEntryOf, type CatalogueEntry } from '../catalogue-listing.js';
import { listForSale, purchasesOf } from '../../sale/package-account-sale.js';
import { bundleOfPackage } from '../../../install-set/set-spec.js';
import { placesOfComponents, type BundlePlace } from '../../../install-set/set-examples.js';
import { ownerLanguage } from '../../../install-set/set-texts.js';
import { appliedRecordKey,RECORD_SPEC } from '../../../install-set/set-record-key.js';
import { NS_INSTALL_SETS } from '../../../install-set/set-trust.js';

/** How many packages of this node one read lists. */
const LIMIT = 500;

export interface HereEntry extends CatalogueEntry {
    source: 'here';
    /** The account that published it; "system" for a package the node seeds. */
    author: string;
    /** A package its author sells to accounts here. */
    account_sale?: { state: string; price: { amount: number; currency: string } | null; buyable: boolean; owned: boolean; buy: Record<string, unknown> | null };
    /** The shared places and workspaces its install makes for the reader; absent for any other package. */
    places?: BundlePlace[];
    state: {
        local_group_id: string; local_source_version: null; instance_id: string | null;
        set_installed: boolean; auto_update: boolean | null; update_available: boolean;
    };
}

/** This node's packages a person can get, with `owner`'s own state of each. */
export async function hereEntries(deps: { storage: Storage; config: AimeatConfig }, owner: string): Promise<HereEntry[]> {
    const { storage, config } = deps;
    const { packages } = await storage.listPackages({ status: 'published', visibility: 'public', latestPerGroup: true, withoutContent: true, limit: LIMIT });
    const rows: Array<{ pkg: typeof packages[number]; sale?: HereEntry['account_sale'] }> = packages
        .filter(p => p.author !== owner && !p.upstream)
        .map(pkg => ({ pkg }));

    // A package on sale to accounts here is private; it is listed with its price until this account owns it.
    const owned = new Set((await purchasesOf(storage, owner)).filter(p => p.entitled).map(p => String(p.group_id)));
    const forSale = (await listForSale(storage, { limit: 200 })).packages as Array<Record<string, unknown>>;
    for (const listing of forSale) {
        const groupId = String(listing.packageGroupId ?? '');
        if (!groupId || listing.author === owner || rows.some(r => r.pkg.packageGroupId === groupId)) continue;
        const pkg = await storage.getLatestPublished(groupId);
        if (!pkg) continue;
        const sale = (listing.sale ?? {}) as { state?: string; price?: { amount: number; currency: string } | null; buyable?: boolean };
        rows.push({ pkg, sale: {
            state: String(sale.state ?? ''), price: sale.price ?? null, buyable: sale.buyable === true,
            owned: owned.has(groupId), buy: (listing.buy as Record<string, unknown> | null) ?? null,
        } });
    }

    const lang = await ownerLanguage(storage, owner);
    const out: HereEntry[] = [];
    for (const { pkg, sale } of rows) {
        const entry = await catalogueEntryOf(storage, pkg, { price: false, config });
        const { instances } = await storage.listInstances({ owner, packageGroupId: pkg.packageGroupId, status: 'installed', limit: 1, offset: 0 });
        const inst = instances[0] ?? null;
        // A set makes no instance of its own: it is installed when its install record names a package.
        const setRecord = !inst && bundleOfPackage(pkg)
            ? (await storage.getMemory(NS_INSTALL_SETS, appliedRecordKey(owner, pkg.packageGroupId)))?.value as { spec?: string; packages?: Record<string, unknown> } | undefined
            : undefined;
        const setInstalled = setRecord?.spec === RECORD_SPEC && Object.keys(setRecord.packages ?? {}).length > 0;
        const places = placesOfComponents(pkg.components, lang);
        out.push({
            ...entry, source: 'here', author: pkg.author,
            ...(sale ? { account_sale: sale } : {}),
            ...(places.length ? { places } : {}),
            state: {
                local_group_id: pkg.packageGroupId, local_source_version: null, instance_id: inst?.id ?? null,
                set_installed: setInstalled, auto_update: inst ? inst.autoUpdate === true : null,
                update_available: !!inst && inst.packageVersion !== pkg.version,
            },
        });
    }
    return out;
}
