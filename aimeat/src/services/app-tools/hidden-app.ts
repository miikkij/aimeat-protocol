/**
 * @file src/services/app-tools/hidden-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the tools of an app the operator hid are closed to one caller. The listing, the
 *   catalogue and the manifest record answer for such an app as for one that publishes nothing
 *   (services/app-rights/tools-manifest-reach.ts); the two invoke surfaces ask this, so they answer the same.
 *
 *   THE RULE. A hidden app's tool runs for the app's own account, for the operator, for a caller with a
 *   live contract or grant for that tool, and for a member of the app: what a person bought or was given
 *   stays theirs when the operator takes the app off the public surfaces. Everybody else gets the answer
 *   of an app with no public tool manifest, before the tool's name, its fields or its price are read.
 * @structure appToolClosedByHide(deps, args)
 * @usage if (await appToolClosedByHide({ storage, config }, { ownerName, filename, toolName, caller })) return absent();
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62, F-6f5f7b3ddc).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appToolsKey } from '../../models/app-tool-schemas.js';
import { getMember } from '../app-members/members.js';
import { toolsManifestHiddenFrom } from '../app-rights/tools-manifest-reach.js';
import { readEntitlementForCall } from '../metered/entitlements.js';
import type { OperatorAuth } from '../operator/override.js';

/** Who calls: the resolved identity, the principal the call is metered for, and the session. */
export interface AppToolCaller {
  identity: string;
  meteredAs: string;
  auth: OperatorAuth;
}

/** True when the operator hid the app and this caller (null for nobody signed in) holds nothing for the tool. */
export async function appToolClosedByHide(
  deps: { storage: Storage; config: AimeatConfig },
  args: { ownerName: string; filename: string; toolName: string; caller: AppToolCaller | null },
): Promise<boolean> {
  const { storage, config } = deps;
  const { ownerName, filename, toolName, caller } = args;
  // One read that finds nothing for every app that is not hidden, so the rights are read only for a hidden one.
  const hidden = await toolsManifestHiddenFrom(storage, config, `${ownerName}@${config.nodeId}`, appToolsKey(filename),
    { owner: caller?.auth.owner, auth: caller?.auth });
  if (!hidden) return false;
  if (!caller) return true;
  const appRef = `${ownerName}/${filename}`;
  if (await readEntitlementForCall(storage, caller.meteredAs, `apptool:${appRef}`, toolName, ownerName)) return false;
  return !(await getMember(storage, appRef, caller.identity));
}
