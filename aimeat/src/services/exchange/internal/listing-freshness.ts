/**
 * @file src/services/exchange/internal/listing-freshness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The freshness a data package listing states (plan doc-mvwxcas3dom3, D6), read from the
 *   package when the listing is shown. The listing kept a copy that the hourly freshness check brought up
 *   to date, so a changed schedule, and a package that went late, showed on the market up to an hour after
 *   the package's own page said it. Nothing is stored now.
 *
 *   Read on the version the service recorded (trustedPackageOf); the pointer gives only its display fields
 *   (the last success, a failed run), as every other freshness read takes them. A withdrawn package, and one
 *   that is gone, has none. The browse asks for the rows of one page only.
 * @structure withListingFreshness
 * @usage const rows = await withListingFreshness({ storage, config }, page.map(o => presentOffering(config, o)));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { trustedPackageOf } from '../../datapackage/audience-record.js';
import { packageFreshness } from '../../datapackage/freshness-read.js';
import { freshnessBrief, type FreshnessBrief } from '../../datapackage/freshness.js';
import type { PresentedOffering } from '../market.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Listings read at the same time. */
const READ_CHUNK = 20;

async function freshnessOfListing({ storage, config }: Deps, providerGhii: string, name: string): Promise<FreshnessBrief | null> {
    const ownerGhii = ownerGhiiOf(providerGhii);
    const pkg = await trustedPackageOf(storage, config.nodeId, ownerGhii, name);
    if (!pkg?.trusted.current || pkg.trusted.withdrawnAt) return null;
    const fresh = await packageFreshness({ storage, config }, ownerGhii, name, { pointer: { ...pkg.pointer, contentHash: pkg.trusted.current } });
    return fresh ? freshnessBrief(fresh) : null;
}

/** The listings with the freshness of the package each one sells; a listing of another kind is returned as it is. */
export async function withListingFreshness(deps: Deps, rows: PresentedOffering[]): Promise<PresentedOffering[]> {
    // Two listings of one package (one per currency) share its read.
    const reads = new Map<string, Promise<FreshnessBrief | null>>();
    const shown = async (o: PresentedOffering): Promise<PresentedOffering> => {
        if (o.surface?.kind !== 'datapackage') return o;
        const { packageName } = o.surface;
        const key = `${o.providerGhii}|${packageName}`;
        const read = reads.get(key) ?? freshnessOfListing(deps, o.providerGhii, packageName).catch(err => {
            // The rest of the market is still answered when one package cannot be read.
            logger.warn('exchange: the freshness of a listed data package could not be read', { offering: o.offeringId, package: packageName, error: String(err) });
            return null;
        });
        reads.set(key, read);
        return { ...o, freshness: await read };
    };
    const out: PresentedOffering[] = [];
    for (let i = 0; i < rows.length; i += READ_CHUNK) out.push(...await Promise.all(rows.slice(i, i + READ_CHUNK).map(shown)));
    return out;
}
