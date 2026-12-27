/**
 * @file src/services/exchange-read/internal/offering-action.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The extension action behind an ext-action offering, read live from the provider's
 *   extension. GET /v1/exchange/offerings/:id and aimeat_exchange_offering_get both read it here
 *   (CLAUDE.md, Backend: one capability, one implementation); each surface builds its own capability
 *   block and call recipe from the action.
 * @structure offeringExtAction
 * @usage const act = await offeringExtAction(storage, offering);
 * @version-history
 *   2026-12-22 — The action is read only from the extension the offering's own provider installed; a listing
 *     that named another account's extension showed its schemas and pacing under the wrong provider
 *     (security review portion 36, F-ab634cce07).
 *   v1.0.0 — 2026-11-13 — Initial (structure programme unit 2).
 */
import type { Storage, ExtensionRecord } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';

export type OfferingExtAction = ExtensionRecord['actions'][number];

/**
 * The action an offering names on its extension, or undefined when the extension or the action is gone, or
 * when the extension belongs to another account than the offering's provider (the pricing path refuses
 * that as well, ./market.ts resolveOfferingPricing).
 */
export async function offeringExtAction(
    storage: Storage, offering: { ext: string; action: string; providerGhii: string },
): Promise<OfferingExtAction | undefined> {
    const extRec = await storage.getExtension(offering.ext);
    if (!extRec || localAccountName(extRec.installedBy) !== localAccountName(offering.providerGhii)) return undefined;
    return extRec.actions.find(a => a.id === offering.action);
}
