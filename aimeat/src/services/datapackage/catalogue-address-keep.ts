/**
 * @file src/services/datapackage/catalogue-address-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only start step that gives every data package published before 2026-12-14 the
 *   catalogue address the service's own record holds (decision 5 of 2026-12-14, F-2dbd677541).
 *
 *   WHY. Since 2026-12-14 a publish writes the descriptor address and the tables of the version it
 *   points at onto the package's audience record (./audience-record.ts), and the catalogue listing
 *   (./catalogue-facts.ts allDatasetFacts) hands them out from there. A record written before that has
 *   neither, so the listing took them from the catalogue manifest, which any principal of the owner with
 *   memory:write rewrites: it checked the version and the path, and the host came from the manifest.
 *
 *   WHAT IT DOES. Once per node, before it serves and after the audience records are in place, it reads
 *   every service-written manifest as it is at the update and copies its descriptor address (host
 *   included) and its tables onto the package's record, only where the record has no address yet, still
 *   points at the version the manifest names, and the manifest names that version at the path the
 *   service writes for it, the test the listing made until now. An entry the listing left out before (a
 *   manifest naming another version or another path) is left as it is, and stays out. A package withdrawn
 *   has no manifest and keeps its record unchanged; its next publish writes the address. With every
 *   older record carried, the listing reads no address from a manifest any more.
 *
 *   Run twice, it writes nothing: a record that has an address is never written again. Throws when a
 *   read or a write fails, and then leaves no step record, so the next start tries again; until then the
 *   older entries are out of the listing.
 * @structure DATAPACKAGE_CATALOGUE_ADDRESS_STEP_KEY · recordCatalogueAddressesOnce
 * @usage await recordCatalogueAddressesOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (decision 5 of 2026-12-14).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { descriptorKey, publicUrl } from '../datapackage-record/contract.js';
import { audienceRecordsInPlace, recordVersionFactsOnce } from '../datapackage-record/audience-record.js';
import { manifestFactsOf, invalidateDatasetFacts, type DatasetFacts } from './catalogue-facts.js';

/** The record under `system@<nodeId>` that says the older catalogue entries carry their address on the record. */
export const DATAPACKAGE_CATALOGUE_ADDRESS_STEP_KEY = 'migrations.datapackage-catalogue-addresses';

/** True when the manifest names its version at the path the service writes the version's descriptor at. */
function atServiceAddress(f: DatasetFacts): boolean {
    const path = new URL(publicUrl('http://node.invalid', f.ownerGhii, descriptorKey(f.name, f.contentHash))).pathname;
    return f.descriptorUrl.endsWith(path);
}

/**
 * Once per node, before it serves and after the audience step: copy the address and the tables of each
 * service-written manifest onto its package's record where the record has none. Waits (answers ran:
 * false, claims nothing) while the audience records are not in place.
 */
export async function recordCatalogueAddressesOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; recorded?: number; left?: number }> {
    if (!(await audienceRecordsInPlace(storage, config.nodeId))) return { ran: false };
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, DATAPACKAGE_CATALOGUE_ADDRESS_STEP_KEY);
    if (!claim) return { ran: false };
    try {
        const at = new Date().toISOString();
        let recorded = 0, left = 0;
        for (const f of await manifestFactsOf(storage)) {
            if (!atServiceAddress(f)) { left++; continue; }
            const wrote = await recordVersionFactsOnce(storage, f.ownerGhii, f.name, f.contentHash, {
                descriptorUrl: f.descriptorUrl,
                resources: f.resources.map(r => ({
                    name: r.name, rowCount: r.rowCount, fields: r.fields,
                    ...(r.bytes !== undefined ? { bytes: r.bytes } : {}), ...(r.title ? { title: r.title } : {}),
                })),
            });
            if (wrote) recorded++;
        }
        await claim.finish({ at, recorded, left });
        if (recorded) {
            invalidateDatasetFacts();
            logger.info('Data packages: the catalogue address of every older package recorded', { recorded, left });
        }
        return { ran: true, recorded, left };
    } catch (err) {
        await claim.release();
        throw err;
    }
}
