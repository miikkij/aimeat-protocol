/**
 * @file src/services/capabilities/capability-for.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may reach one capability by its id, and the read. GET /v1/capabilities/:id,
 *   POST /v1/capabilities/:id/invoke and the MCP tools aimeat_capabilities_get and
 *   aimeat_capabilities_invoke each read the record and asked capabilityHiddenFrom
 *   (services/capabilities/reach.ts), then admitted the operator. The routes asked operatorOverride,
 *   which writes the operator trail, as the operator ruling of 2026-10-05 says every pass into another
 *   person's account does (services/operator/override.ts); the tools asked resolveOperatorAgentName,
 *   which admits the same callers and writes nothing, so an operator reading or running a private
 *   capability over MCP left the person no line on their account feed (structure programme 2026-11,
 *   unit 2b, B10).
 *
 *   THE RULE. A private capability, an unknown visibility word and a capability never published
 *   reach the owner's side and the operator only, and answer everyone else as a missing id does. The
 *   operator's pass writes the trail with `action` (read, invoke).
 * @structure CapabilityReach · capabilityFor(storage, config, reader, id, action)
 * @usage
 *   const found = await capabilityFor(storage, config, { identity: resolve(req), auth: req.auth }, id, 'read');
 *   if (!found.ok) return notFound();
 * @version-history
 *   2026-12-23 — The reach takes the operator's list of other networks whose tags count here (portion 47).
 *   2026-12-16 — A capability for the network or a tag opens to a caller who reaches it from the network (federation phase C.2).
 *   v1.1.0 — 2026-12-12 — An AI function's row answers by its own rule (ai-functions/reach.ts): grants, a bound app
 *     (`reader.app`, the app grant's verified app), and BOUND_USE_ONLY for a closed function run outside its binding.
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, phase B, B10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { capabilityHiddenFrom } from './reach.js';
import { isNetworkVisibility, networkWordsFor, type ReachConfig } from '../federation/network/visibility-reach.js';
import { functionAdmits } from '../ai-functions/reach.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';

export type CapabilityReach = { ok: true; capability: CapabilityRecord } | { ok: false; reason?: 'BOUND_USE_ONLY' };

/**
 * The capability `id` when `reader` may reach it: open to others, on the owner's side of
 * `reader.identity`, or the operator's pass (which writes the trail). `identity` is null and `auth`
 * absent for a request with no credential.
 */
export async function capabilityFor(
    storage: Storage, config: Pick<AimeatConfig, 'accountEventWindow'> & ReachConfig,
    reader: { identity: string | null; auth: OperatorAuth | null | undefined; app?: string | null },
    id: string, action: 'read' | 'invoke',
): Promise<CapabilityReach> {
    const capability = await storage.getCapability(id);
    if (!capability) return { ok: false };
    // An AI function's own rule (ai-functions/reach.ts): its grants, the app it is bound to, and a
    // closed function that runs only through its binding. The operator's pass still applies below.
    if (capability.source.type === 'ai-function') {
        const admit = await functionAdmits(storage, capability, { identity: reader.identity, app: reader.app ?? null }, action);
        if (admit === 'owner' || admit === 'binding' || admit === 'open' || admit === 'grant') return { ok: true, capability };
        if (admit === 'bound-only') return { ok: false, reason: 'BOUND_USE_ONLY' };
    } else {
        // A capability for the network opens to a caller whose home node shares a network with this one
        // (federation phase C.2); the lookup runs only for such a capability.
        const words = isNetworkVisibility(capability.visibility) ? await networkWordsFor(storage, config, reader.identity) : undefined;
        if (!capabilityHiddenFrom(capability, reader.identity, words)) return { ok: true, capability };
    }
    const admitted = !!reader.auth && await operatorOverride(storage, config, reader.auth,
        { ownerOf: capability.ownerGhii, area: 'capability', action, subject: capability.name });
    return admitted ? { ok: true, capability } : { ok: false };
}
