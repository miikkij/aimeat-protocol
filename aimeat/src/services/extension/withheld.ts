/**
 * @file src/services/extension/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension whose installing account is closed, or one a moderator decided against, on a
 *   node that withholds both from the public (services/moderation/withheld.ts). Its page and its actions
 *   answer as for a name nobody has, also to another account's app.
 *
 *   Two callers still meet it. The installing account and an operator read and manage it as before. A
 *   buyer whose right to the action was agreed or paid before goes on calling it: a contract, a grant, a
 *   running subscription, a paid checkout, a paid purchase, or a call that the app tool route settled.
 *   What such a call may then cost is the metered access rule's own question.
 *
 *   The name resolver (services/component-address/address.ts) does not ask this. An owner's own name check, a
 *   scheduled run and an erasure read the record by the same resolver.
 * @structure extensionWithheld(ext) · extensionKnownTo(storage, ext, auth) · mayCallWithheld(deps, ext, actionId, call) ·
 *   withheldActionRight(deps) · visitorMayCall(deps, ext, actionId, purchases) · withheldMemoryOpenTo(deps, memoryOwner, gaii, auth)
 * @usage
 *   const ext = await extensionKnownTo(storage, await findExtension(storage, address, req.auth?.owner), req.auth);
 * @version-history
 *   v1.0.1 — 2026-12-28 — withheldActionRight(), the same right for a call by a capability's id (security review portions 85 and 86, C-2).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import type { AimeatConfig } from '../../config.js';
import type { ExtensionRecord, Storage } from '../../storage/interface.js';
import { activeSubscriptions } from '../../commerce/subscriptions.js';
import { purchasesForCall } from '../../commerce/product-sale.js';
import { localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { checkExtPayToken } from '../extension-access/ext-pay-token.js';
import { settledPassFor } from '../extension-access/internal-pass.js';
import { pricedAppToolsFor } from '../extension-access/priced-binding.js';
import { resolveGatedAppRef } from '../extension-access/members-only.js';
import { readEntitlementForCall } from '../metered/entitlements.js';
import { contentWithheld } from '../../storage/withheld.js';
import { isOperatorCaller, type OperatorAuth } from '../operator/override.js';

/** Is this extension kept from the public: its account is closed, or a moderator decided against it? */
export const extensionWithheld = (ext: Pick<ExtensionRecord, 'name' | 'installedBy'>): boolean =>
  contentWithheld(ext.installedBy, 'extension', ext.name);

/** The record, or null when this caller is told it does not exist. */
export async function extensionKnownTo<E extends Pick<ExtensionRecord, 'name' | 'installedBy'>>(
  storage: Storage, ext: E | null, auth: (AudienceAuth & OperatorAuth) | null | undefined,
): Promise<E | null> {
  if (!ext || !extensionWithheld(ext)) return ext;
  if (isNodeAccount(auth) && auth!.owner === localAccountOf(ext.installedBy)) return ext;
  return await isOperatorCaller(storage, auth) ? ext : null;
}

/** May a visitor's call of this action run at all? Not one of a closed account's extension, unless it brings a paid purchase. */
export async function visitorMayCall(
  deps: { storage: Storage; config: AimeatConfig }, ext: ExtensionRecord, actionId: string, purchases: string[],
): Promise<boolean> {
  return !extensionWithheld(ext) || mayCallWithheld(deps, ext, actionId, { gaii: '', bare: true, purchases });
}

/** Who calls an action, and what the call brought to show its right. */
export interface WithheldCall {
  gaii: string;
  /** Nobody signed in, or a person registered to an app: neither holds a contract or a wallet. */
  bare: boolean;
  payToken?: string;
  internalPass?: string;
  purchases?: string[];
}

/** May this caller go on calling an action of a closed account's extension: its own account, or a buyer with a right. */
export async function mayCallWithheld(
  deps: { storage: Storage; config: AimeatConfig }, ext: ExtensionRecord, actionId: string, call: WithheldCall,
): Promise<boolean> {
  const { storage, config } = deps;
  const seller = ext.installedBy;
  if (call.purchases?.length) {
    // A buyer needs no account: the purchase id is what they hold.
    const app = await resolveGatedAppRef(storage, ext);
    if (app && (await purchasesForCall(storage, config, app, call.purchases)).length) return true;
  }
  if (call.bare) return false;
  if (settledPassFor(call.internalPass, seller)) return true;
  if (await holdsWhole(storage, ext, call.gaii) || await holdsAction(deps, ext, actionId, call.gaii)) return true;
  return (await checkExtPayToken(storage, call.payToken, { buyerOwner: localAccountName(call.gaii), ext: ext.name, action: actionId })).ok;
}

/**
 * The question services/capabilities/capability-for.ts asks for a capability the node withholds: does this
 * caller hold a right to the withheld extension's action that the capability runs? The route and the MCP tool
 * pass it in, because the capability services do not import the extension services.
 */
export const withheldActionRight = (deps: { storage: Storage; config: AimeatConfig }) =>
  async (ext: ExtensionRecord, actionId: string, gaii: string): Promise<boolean> =>
    extensionWithheld(ext) && mayCallWithheld(deps, ext, actionId, { gaii, bare: false });

/** A right to every action of the extension: its own account, or a running subscription. */
async function holdsWhole(storage: Storage, ext: ExtensionRecord, gaii: string): Promise<boolean> {
  const seller = ext.installedBy;
  return localAccountOf(gaii) === localAccountOf(seller)
    || (await activeSubscriptions(storage, ownerGhiiOf(gaii), ext.name, Date.now(), seller)).length > 0;
}

/** A right to this one action: a contract or a grant on it, or on an app tool that sells it. */
async function holdsAction(deps: { storage: Storage; config: AimeatConfig }, ext: ExtensionRecord, actionId: string, gaii: string): Promise<boolean> {
  const { storage, config } = deps;
  const seller = ext.installedBy;
  if (await readEntitlementForCall(storage, gaii, ext.name, actionId, seller)) return true;
  for (const sold of await pricedAppToolsFor(storage, `${seller}@${config.nodeId}`, ext.name, actionId)) {
    if (await readEntitlementForCall(storage, gaii, `apptool:${seller}/${sold.appId}`, sold.tool)) return true;
  }
  return false;
}

/**
 * May this reader go on reading the public memory (`ext:<name>`, or an instance's) of an extension that is
 * kept from the public? The account that installed it, and a buyer with a right to any of its actions, as
 * their calls run. An operator only after a decision: a closed account's memory has no operator pass.
 * Asked only for a record already found to be withheld, so an ordinary read costs nothing here.
 */
export async function withheldMemoryOpenTo(
  deps: { storage: Storage; config: AimeatConfig }, memoryOwner: string, gaii: string, auth: OperatorAuth | null | undefined,
): Promise<boolean> {
  // The name of an extension holds no dot, so what follows the first one is the instance.
  const name = /^ext:([^.]+)/.exec(memoryOwner)?.[1];
  if (!name || !auth || localAccountOf(gaii) === null) return false;
  const ext = await deps.storage.getExtension(name);
  if (!ext) return false;
  if (await holdsWhole(deps.storage, ext, gaii)) return true;
  if (!contentWithheld(ext.installedBy) && await isOperatorCaller(deps.storage, auth)) return true;
  for (const action of ext.actions) if (await holdsAction(deps, ext, action.id, gaii)) return true;
  return false;
}
