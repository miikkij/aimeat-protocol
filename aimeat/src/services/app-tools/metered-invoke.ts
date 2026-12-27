/**
 * @file src/services/app-tools/metered-invoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app tool called under a right (a contract, a grant, or the app owner's own call), written
 *   once for POST /v1/apps/:owner/:filename/webmcp/tools/:tool and aimeat_app_tool_invoke: who the app
 *   serves, the metered decision with the session it was asked in, the tool's binding, the call, its
 *   timing, the caller's account events and the provider's beneficiary split.
 *
 *   The MCP tool had its own copy, which asked the decision without the session, so every metered call an
 *   agent made over MCP was recorded as the owner's own, and wrote none of the account events
 *   (`app_tool_paid`, `app_tool_first_use`) the REST route writes (security review portion 17, coherence C5).
 *   What a caller with no right gets (a checkout, a free paced call) stays with each surface.
 * @structure appToolBindingFor · invokeMeteredAppTool · BoundTool · MeteredAppToolOutcome
 * @usage
 *   const out = await invokeMeteredAppTool({ storage, config }, { ownerName, filename, tool, toolInput, ... });
 *   if (out.kind === 'no_right') → the surface's own unpriced or priced answer
 * @version-history
 *   2026-12-25 — A plain extension name in a binding is read for the app the tool belongs to
 *     (component-address/app-name-context.ts).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/webmcp.ts (the metered path) and mcp/exchange-run.ts (its
 *     copy) (security review portion 17, coherence C5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import type { AppTool } from '../../models/app-tool-schemas.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { authoriseMeteredCall, type ProductRefusal } from '../metered/access.js';
import type { MeteredEntitlement } from '../metered/entitlements.js';
import { getInterfaceVersion } from '../app-record/tool-interfaces.js';
import { findBackingCapability } from '../component-address/address.js';
import { appNameContext } from '../component-address/app-name-context.js';
import { appToolBindingRefusal } from '../capabilities/invoke.js';
import { membersOnlyRefusalForCapability, MEMBERS_ONLY_MESSAGE } from '../extension-access/members-only.js';
import { meteredRefusalText } from '../extension-access/metered-response.js';
import { mintInternalPass } from '../extension-access/internal-pass.js';
import { recordCallDuration } from '../telemetry/call-timing.js';
import { recordAccountEvent, recordFirstUse } from '../account/events.js';
import { takeDesignations } from '../../commerce/beneficiary-designation.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** An app tool's binding, resolved for one call: the capability it runs and the interface version it was pinned at. */
export interface BoundTool { cap: CapabilityRecord; pinnedVersion: number | undefined; providerGhii: string }

/** Which tool of which app. `filename` is the stored app file name. */
export interface AppToolRef { ownerName: string; filename: string; toolName: string; tool: AppTool }

/**
 * The binding of a call: from the PINNED interface snapshot of the contract (the freeze), else the tool's
 * current binding. A CONTRACT is pinned to the interface version it was signed at, so the provider can ship
 * a newer app without breaking a live integration. The owner's own call has nothing to pin. The manifest
 * NAMES a capability; it does not confer one (services/capabilities/invoke.ts appToolBindingRefusal).
 */
export function appToolBindingFor({ storage, config }: Deps, ref: AppToolRef) {
  return async (ent: MeteredEntitlement | null): Promise<BoundTool | ProductRefusal> => {
    const pinnedVersion = ent?.surface && ent.surface.kind === 'app-tool' ? ent.surface.ifaceVersion : undefined;
    const providerGhii = ent?.providerGhii ?? `${ref.ownerName}@${config.nodeId}`;
    const iface = pinnedVersion ? await getInterfaceVersion(storage, providerGhii, ref.filename, ref.toolName, pinnedVersion) : null;
    const binding = iface?.binding ?? ref.tool.action_id ?? null;
    if (!binding) return { statusCode: 422, code: 'TOOL_NOT_INVOKABLE', message: 'This tool is not wired to anything that can run, so there is nothing to call yet.' };
    // A bare binding names what it means in the app: the platform's, or the app owner's own (component-address/address.ts).
    const cap = await findBackingCapability(storage, binding, ref.ownerName, appNameContext({ storage, config }, `${ref.ownerName}/${ref.filename}`, null));
    if (!cap) return { statusCode: 404, code: 'CAPABILITY_NOT_FOUND', message: `Backing capability not found: ${binding}` };
    const misbound = appToolBindingRefusal(cap, ref.ownerName, `${ref.ownerName}/${ref.filename}`, ref.toolName);
    if (misbound) return misbound;
    return { cap, pinnedVersion, providerGhii };
  };
}

export type MeteredAppToolOutcome =
  /** Nothing authorises this call: the surface answers its checkout, or runs a free tool paced. */
  | { kind: 'no_right' }
  | { kind: 'refused'; status: number; code: string; message: string; details?: unknown; challenge?: boolean }
  | { kind: 'done'; body: { app: string; tool: string; iface_version: number | null; metered: boolean; result: unknown } };

/**
 * Ask the metered decision for one app-tool call and, under a right, run it. Asked BEFORE checking whether
 * a right exists, deliberately: an owner calling their own tool is free whether or not they ever bought a
 * contract against themselves, and pre-filtering on "do they hold something" is how that rule went
 * missing on one surface while the others had it.
 */
export async function invokeMeteredAppTool(deps: Deps, args: AppToolRef & {
  toolInput: Record<string, unknown>;
  /** The identity the capability runs as (the caller's resolved identity). */
  callerGaii: string;
  /** The principal the call is metered and recorded for (an app grant names the app). */
  meteredCaller: string;
  /** The session the call was asked in: who is calling decides the usage record and an app's spending. */
  session: { roles: string[]; scopes: string[]; appGrantId?: string | null };
  token: string;
  authority: { ownerInPerson?: boolean; scopes: string[] };
}): Promise<MeteredAppToolOutcome> {
  const { storage, config } = deps;
  const { ownerName, filename, toolName, tool } = args;
  const appRef = `${ownerName}/${filename}`;
  const coordExt = `apptool:${appRef}`;
  const label = `${filename}/${toolName}`;
  // Who the app serves, before anything is charged (services/extension-access/members-only.ts).
  if (await membersOnlyRefusalForCapability(storage, tool.action_id, args.callerGaii, ownerName, appNameContext(deps, appRef, null))) {
    return { kind: 'refused', status: 403, code: 'MEMBERS_ONLY', message: MEMBERS_ONLY_MESSAGE };
  }
  const bindingFor = appToolBindingFor(deps, args);
  // Under a contract or a grant the binding is resolved INSIDE the chokepoint, from the entitlement it
  // found and before it charges, so a tool that cannot run takes nothing it has to give back
  // (refused_product; secaudit 2026-10-31 inv-05).
  let bound = null as BoundTool | null;
  const outcome = await authoriseMeteredCall({
    config, storage, caller: args.meteredCaller, session: args.session,
    product: { ext: coordExt, action: toolName, label, providerOwner: ownerName },
    productRefusal: async (ent) => {
      const b = await bindingFor(ent);
      if ('code' in b) return b;
      bound = b;
      return null;
    },
  });
  if (outcome.kind === 'no_right') return { kind: 'no_right' };
  if (outcome.kind !== 'settled' && outcome.kind !== 'free_owner') {
    const r = meteredRefusalText(outcome, label, config);
    return { kind: 'refused', status: r.status, code: r.code, message: r.message, challenge: true };
  }
  // The owner's own call charges nothing, so its binding is resolved now.
  if (!bound) {
    const b = await bindingFor(outcome.kind === 'settled' ? outcome.entitlement : null);
    if ('code' in b) {
      if (outcome.kind === 'settled') await outcome.refund();
      return { kind: 'refused', status: b.statusCode, code: b.code, message: b.message };
    }
    bound = b;
  }
  const { cap, pinnedVersion, providerGhii } = bound;
  try {
    const { invokeCapability } = await import('../capabilities/invoke.js');
    const startedAt = Date.now();
    // The capability runs over this node's own HTTP surface and meets the raw-invoke paywall, which
    // cannot know which product was bought. The pass says this call was already ruled on: one call,
    // one settlement.
    const invoked = await invokeCapability(config, storage, cap, args.toolInput,
      args.callerGaii, args.token, 'normal', mintInternalPass(coordExt, toolName), args.authority);
    // Measured so the provider can propose a service commitment from evidence (call-timing.ts).
    recordCallDuration(storage, providerGhii, coordExt, toolName, Date.now() - startedAt);

    // The CALLER's own record. Two shapes, not one row per call: a tool can be invoked hundreds of
    // times an hour, and a row each would fill the window in minutes while the per-call record
    // already exists in UsageCall. The first time is news; a call that cost something is always news.
    const callerOwner = ownerGhiiOf(args.meteredCaller);
    const toolSubject = `${appRef}#${toolName}`;
    if (outcome.kind === 'settled' && outcome.charged > 0) {
      void recordAccountEvent(storage, {
        ownerGhii: callerOwner, kind: 'app_tool_paid', actorGaii: args.meteredCaller,
        subject: toolSubject, link: `/v1/profile?tab=usage`,
        data: {
          app: appRef, tool: toolName,
          // A money contract charged micro-units; a morsel-rail contract charged pacing, not a price.
          amount: outcome.entitlement.unit === 'money'
            ? `${outcome.charged} ${outcome.entitlement.currency ?? 'EUR'} micro-units`
            : `${outcome.charged} morsels of pacing`,
        },
      }, config);
    } else {
      void recordFirstUse(storage, {
        ownerGhii: callerOwner, kind: 'app_tool_first_use', actorGaii: args.meteredCaller,
        subject: toolSubject, link: `/v1/profile?tab=usage`,
        data: { app: appRef, tool: toolName },
      }, config);
    }
    // Delivered → book the provider's beneficiaries out of the provider's own cut.
    const shared = takeDesignations(invoked.result);
    if (outcome.kind === 'settled') await outcome.accrue(shared.designations);
    return { kind: 'done', body: { app: appRef, tool: toolName, iface_version: pinnedVersion ?? null, metered: outcome.kind === 'settled', result: shared.result } };
  } catch (err) {
    if (outcome.kind === 'settled') await outcome.refund();
    const e = err as { statusCode?: number; code?: string; message?: string; details?: unknown };
    return { kind: 'refused', status: e.statusCode || 502, code: e.code || 'TOOL_INVOKE_FAILED', message: e.message || 'Tool invocation failed', details: e.details };
  }
}
