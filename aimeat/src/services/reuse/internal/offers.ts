/**
 * @file src/services/reuse/internal/offers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What is on sale on this node, as items of a reuse search: a data package whose reads are
 *   sold, and a service that answers with data. The price is the cheapest way in (one call, one block or
 *   one period), and the terms are the seller's usage terms before the package's licence.
 *
 *   A free offering has a pacing amount and no price (ruling: a morsel paces, it buys nothing), so its
 *   `price` is null like any free item's.
 * @structure offerPrice · offerItem · offersForData · READ_TOOLS · howToRead
 * @usage const items = (await offersForData(storage)).map(o => offerItem(config, o));
 * @version-history
 *   2026-12-29 — READ_TOOLS names the tools howToRead answers with (security review portion 90).
 *   2026-12-27 — offersForData holds only what EXCHANGE shows the public (exchange/shown.ts; consumer accounts phase 5).
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { termsOfLicence, termsWithSale } from '../../datapackage/reuse-terms.js';
import type { Offering } from '../../exchange/market.js';
import { shownListings } from '../../exchange/shown.js';
import { cut, REUSE_LIMITS, type ReuseItem, type ReusePrice } from '../contract.js';

/** The least one charge of this offering, and the plan it belongs to. Null when it is free. */
export function offerPrice(o: Pick<Offering, 'unit' | 'basePrice' | 'currency' | 'plans'>): ReusePrice | null {
    if (o.unit !== 'money') return null;
    const currency = o.currency ?? 'EUR';
    const ways: ReusePrice[] = (o.plans ?? []).flatMap((p): ReusePrice[] => {
        if (p.model === 'bundle') return [{ amount: p.blockPrice, currency, per: `${p.blockSize} calls`, plan_id: p.id }];
        if (p.model === 'subscription') return [{ amount: p.periodPrice, currency, per: `${Math.max(1, Math.round(p.periodSeconds / 86_400))} days`, plan_id: p.id }];
        return [];
    });
    // A package sold by the month states the month's price as its base too; a call at that price is no way in.
    if (!ways.length || (o as Offering).kind !== 'datapackage') ways.push({ amount: o.basePrice, currency, per: 'call' });
    const least = ways.reduce((a, b) => (b.amount < a.amount ? b : a));
    return least.amount > 0 ? least : null;
}

/** The listed offerings that give data: packages, and services whose seller says so. */
export async function offersForData(storage: Storage): Promise<Offering[]> {
    return (await shownListings(storage)).filter(o => o.kind === 'datapackage' || (o.deliversData === true && o.kind !== 'agent-work'));
}

export function offerItem(config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, o: Offering, licence?: string | null): ReuseItem {
    return {
        id: `offer:${o.offeringId}`, title: cut(o.title, 300), description: cut(o.description, REUSE_LIMITS.description),
        kind: o.kind === 'datapackage' ? 'data' : 'service', where: config.nodeId, maker: localAccountName(o.providerGhii),
        terms: termsWithSale(termsOfLicence(licence), o.usageTerms), price: offerPrice(o), updated: o.updatedAt,
        address: `${config.baseUrl.replace(/\/+$/, '')}/v1/exchange/offerings/${encodeURIComponent(o.offeringId)}`,
    };
}

/** The tools material is read with. Another server's word for how its material is read is held to these too (../take.ts). */
export const READ_TOOLS = ['aimeat_datapackage_export', 'aimeat_app_tool_invoke', 'aimeat_capabilities_invoke', 'aimeat_extension_invoke'] as const;

/** How the holder of a contract on this offering gets the data, as tool calls. */
export function howToRead(o: Offering, resource?: string): { tool: typeof READ_TOOLS[number]; input: Record<string, unknown> } {
    const s = o.surface as { kind?: string; ownerName?: string; packageName?: string; appId?: string; tool?: string } | null;
    if (o.kind === 'datapackage' && s?.packageName) {
        return { tool: 'aimeat_datapackage_export', input: { ref: `pkg:${s.ownerName}/${s.packageName}`, ...(resource ? { resource } : {}), format: 'json' } };
    }
    if (o.kind === 'app-tool') return { tool: 'aimeat_app_tool_invoke', input: { owner: s?.ownerName, app: s?.appId, tool: s?.tool } };
    if (o.kind === 'ai-function') return { tool: 'aimeat_capabilities_invoke', input: { id: o.ext } };
    return { tool: 'aimeat_extension_invoke', input: { extension_name: o.ext, action_id: o.action } };
}
