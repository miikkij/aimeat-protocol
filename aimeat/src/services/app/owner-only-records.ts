/**
 * @file src/services/app/owner-only-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app has written about itself outside its own row, brought in line when its owner
 *   closes it to everyone but themselves (access 'owner') or opens it again.
 *
 *   Selling an app's tool leaves public records in the owner's memory: the listing
 *   (`exchange.offering.<id>`, which stays after the listing is taken down), the interface versions a
 *   buyer integrates against (`apptool.iface.<hash>.v<n>`) and the owner's bids on other people's needs
 *   (`exchange.bid.<need>.<id>`). Each one names the app, and the public search and the public memory
 *   reads give it to anybody. The capability registry has a row per tool as well. All of them follow the
 *   app: the listings are taken down, the rows removed and the records readable by the owner's side only,
 *   and they are public again when the app opens for more people.
 *
 *   Nothing is deleted from a contract: a contract is held to the kept copy of its interface version
 *   (./frozen-interfaces.ts), and the market reads its records by key and not by visibility.
 * @structure settleOwnerOnlyRecords(storage, ownerGaii, app, closed)
 * @usage await settleOwnerOnlyRecords(storage, ownerGaii, { ownerName, filename }, true);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, with the access value 'owner'.
 */
import type { AppRecord, Storage } from '../../storage/interface.js';
import { appToolsKey } from '../../models/app-tool-schemas.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { removeAppToolCapabilities } from './internal/tool-capabilities.js';
import { appToolCoordinate } from '../exchange/market.js';
import { reconcileAfterSourceWrite } from '../exchange/projection.js';
import { UNCHANGED, updateMemoryRecord } from '../record-cas.js';

/** The public records the sale of an app's tools writes in the owner's memory. */
const SALE_PREFIXES = ['exchange.offering.', 'exchange.bid.', 'apptool.iface.'] as const;

/** The fields of those records that name an app: the coordinate, the listing's surface, the interface's app. */
interface SaleRecord { ext?: unknown; surface?: { appId?: unknown } | null; appId?: unknown }

/**
 * Take what names the app out of public reach (`closed`), or give it back. Safe to run again. Throws when a
 * record could not be written, so the caller's answer does not say that the app is closed everywhere.
 */
export async function settleOwnerOnlyRecords(
    storage: Storage, ownerGaii: string, app: Pick<AppRecord, 'ownerName' | 'filename'>, closed: boolean,
): Promise<void> {
    // First, because it takes a listing down (or lists it again) by writing the record.
    await reconcileAfterSourceWrite(storage, ownerGaii, appToolsKey(app.filename));
    if (closed) await removeAppToolCapabilities(storage, app.ownerName, app.filename);

    const holder = ownerGhiiOf(ownerGaii);
    const { ext } = appToolCoordinate(app.ownerName, app.filename, '');
    const [from, to] = closed ? ['public', 'owner'] as const : ['owner', 'public'] as const;
    for (const prefix of SALE_PREFIXES) {
        for (const row of await storage.listMemory(holder, { prefix })) {
            const v = row.value as SaleRecord | null;
            if (row.visibility !== from || !v || typeof v !== 'object') continue;
            if (v.ext !== ext && v.surface?.appId !== app.filename && v.appId !== app.filename) continue;
            await updateMemoryRecord(storage, holder, row.key, rec => (rec?.visibility === from ? { visibility: to } : UNCHANGED));
        }
    }
}
