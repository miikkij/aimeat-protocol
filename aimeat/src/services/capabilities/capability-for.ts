/**
 * @file src/services/capabilities/capability-for.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may reach one capability by its id, and the read. GET /v1/capabilities/:id,
 *   POST /v1/capabilities/:id/invoke and the MCP tools aimeat_capabilities_get and
 *   aimeat_capabilities_invoke each read the record and asked capabilityHiddenFrom
 *   (services/capabilities-record/reach.ts), then admitted the operator. The routes asked operatorOverride,
 *   which writes the operator trail, as the operator ruling of 2026-10-05 says every pass into another
 *   person's account does (services/operator/override.ts); the tools asked resolveOperatorAgentName,
 *   which admits the same callers and writes nothing, so an operator reading or running a private
 *   capability over MCP left the person no line on their account feed (structure programme 2026-11,
 *   unit 2b, B10).
 *
 *   THE RULE. A private capability, an unknown visibility word and a capability never published
 *   reach the owner's side and the operator only, and answer everyone else as a missing id does. The
 *   operator's pass writes the trail with `action` (read, invoke).
 *
 *   A WRITE ON A CAPABILITY SOMEBODY MAY NOT READ (change, delete, vouch, a statistics report) answers as
 *   a missing id too, so the answer tells nobody that a private id is in use: capabilityUnknownTo() is the
 *   same rule without the operator's pass, for the service functions of record.ts.
 * @structure CapabilityReach · HoldsActionRight · capabilityFor(storage, config, reader, id, action, holdsRight) ·
 *   capabilityUnknownTo(storage, config, capability, identity)
 * @usage
 *   const found = await capabilityFor(storage, config, { identity: resolve(req), auth: req.auth }, id, 'read',
 *     withheldActionRight({ storage, config }));
 *   if (!found.ok) return notFound();
 * @version-history
 *   2026-12-28 — A buyer whose right is running goes on reaching an extension's capability the node withholds
 *     (security review portions 85 and 86, C-2).
 *   2026-12-24 — capabilityUnknownTo(): the writes on a capability the caller may not read answer as a
 *     missing id does (security review portion 33, F-d22a50e729).
 *   2026-12-23 — The reach takes the operator's list of other networks whose tags count here (portion 47).
 *   2026-12-16 — A capability for the network or a tag opens to a caller who reaches it from the network (federation phase C.2).
 *   v1.1.0 — 2026-12-12 — An AI function's row answers by its own rule (ai-functions/reach.ts): grants, a bound app
 *     (`reader.app`, the app grant's verified app), and BOUND_USE_ONLY for a closed function run outside its binding.
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, phase B, B10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord, ExtensionRecord } from '../../storage/interface.js';
import { capabilityHiddenFrom, capabilityOnlyWithheld } from '../capabilities-record/reach.js';
import { splitExtensionRef } from './extension-ref.js';
import { resolveExtensionForCall } from '../component-address/versions.js';
import { writtenInCapability } from '../component-address/name-context.js';
import { isNetworkVisibility, networkWordsFor, type ReachConfig } from '../federation/network/visibility-reach.js';
import { functionAdmits } from '../ai-functions/reach.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';

export type CapabilityReach = { ok: true; capability: CapabilityRecord } | { ok: false; reason?: 'BOUND_USE_ONLY' };

type Reader = { identity: string | null; app?: string | null };

/** How `reader` reaches the capability by its own rule, before any operator's pass; null when it does not. */
async function admits(
    storage: Storage, config: ReachConfig, capability: CapabilityRecord, reader: Reader, action: 'read' | 'invoke',
): Promise<'open' | 'bound-only' | null> {
    // An AI function's own rule (ai-functions/reach.ts): its grants, the app it is bound to, and a
    // closed function that runs only through its binding.
    if (capability.source.type === 'ai-function') {
        const admit = await functionAdmits(storage, capability, { identity: reader.identity, app: reader.app ?? null }, action);
        return admit === null || admit === 'bound-only' ? admit : 'open';
    }
    // A capability for the network opens to a caller whose home node shares a network with this one
    // (federation phase C.2); the lookup runs only for such a capability.
    const words = isNetworkVisibility(capability.visibility) ? await networkWordsFor(storage, config, reader.identity) : undefined;
    return capabilityHiddenFrom(capability, reader.identity, words) ? null : 'open';
}

/** Does this caller hold a right to the action of a withheld extension (withheldActionRight, services/extension/withheld.ts)? */
export type HoldsActionRight = (ext: ExtensionRecord, actionId: string, gaii: string) => Promise<boolean>;

/**
 * May the caller go on using an extension's capability that only the node's withholding closes, on a right
 * agreed before? An AI function's row answers that by its own rule (ai-functions/reach.ts).
 */
async function boughtBefore(
    storage: Storage, config: ReachConfig, capability: CapabilityRecord, identity: string | null, holdsRight: HoldsActionRight,
): Promise<boolean> {
    if (!identity || capability.source.type !== 'extension') return false;
    const words = isNetworkVisibility(capability.visibility) ? await networkWordsFor(storage, config, identity) : undefined;
    if (!capabilityOnlyWithheld(capability, words)) return false;
    // The record is read as invoke reads it (invoke.ts, the `extension` case).
    const segments = splitExtensionRef(capability.source.ref);
    const resolved = segments ? await resolveExtensionForCall(storage, segments.pinned, writtenInCapability(capability)) : null;
    return !!segments && !!resolved?.ok && holdsRight(resolved.ext, segments.action, identity);
}

/** True when `identity` may not read the capability, so a write on it answers as a missing id does. The operator is the caller's own check. */
export async function capabilityUnknownTo(
    storage: Storage, config: ReachConfig, capability: CapabilityRecord, identity: string | null,
): Promise<boolean> {
    return await admits(storage, config, capability, { identity }, 'read') === null;
}

/**
 * The capability `id` when `reader` may reach it: open to others, on the owner's side of
 * `reader.identity`, or the operator's pass (which writes the trail). `identity` is null and `auth`
 * absent for a request with no credential. A capability the node withholds (its owner's account closed, or
 * a moderator's decision) also opens to a buyer whose right is running, which `holdsRight` answers.
 */
export async function capabilityFor(
    storage: Storage, config: Pick<AimeatConfig, 'accountEventWindow'> & ReachConfig,
    reader: { identity: string | null; auth: OperatorAuth | null | undefined; app?: string | null },
    id: string, action: 'read' | 'invoke', holdsRight: HoldsActionRight,
): Promise<CapabilityReach> {
    const capability = await storage.getCapability(id);
    if (!capability) return { ok: false };
    const admit = await admits(storage, config, capability, reader, action);
    if (admit === 'open') return { ok: true, capability };
    if (admit === 'bound-only') return { ok: false, reason: 'BOUND_USE_ONLY' };
    if (await boughtBefore(storage, config, capability, reader.identity, holdsRight)) return { ok: true, capability };
    const admitted = !!reader.auth && await operatorOverride(storage, config, reader.auth,
        { ownerOf: capability.ownerGhii, area: 'capability', action, subject: capability.name });
    return admitted ? { ok: true, capability } : { ok: false };
}
