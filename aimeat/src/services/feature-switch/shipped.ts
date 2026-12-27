/**
 * @file src/services/feature-switch/shipped.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which installed extension is one the node ships and holds, and whether an extension is
 *   stopped by the operator's switch (extensions.enabled).
 *
 *   The switch turns off what people install. The extensions the node ships are parts of the node's own
 *   features (a living document asks `living-hooks`, the vocabulary library asks `vocab-finto`), so they
 *   run while the switch is off. A shipped name another account holds is that account's code, not the
 *   node's, so the holder is asked too, by the rule the seeder installs by.
 *
 *   Here, beside the switch, and not in services/extension: schedule and publish-requests ask it too, and
 *   services/extension imports both of those folders (pnpm check:service-folder-pairs).
 * @structure BUILTIN_EXTENSION_OWNER · heldByNode(storage, config, installedBy) · isShippedName(name) ·
 *   extensionOff(storage, config, ext)
 * @usage
 *   const off = await extensionOff(storage, config, ext);
 *   if (off) return { kind: 'refused', status: off.status, code: off.code, message: off.message };
 * @version-history
 *   2026-12-27 — Moved here from services/extension/shipped.ts, unchanged.
 *   v1.0.0 — 2026-12-26 — Initial: heldByNode() and BUILTIN_EXTENSION_OWNER moved here from
 *     services/extension/builtin-extension-seeder.ts, and extensionOff() (security review portion U8, F-869a10c7e8).
 */
import type { AimeatConfig } from '../../config.js';
import type { ExtensionRecord, Storage } from '../../storage/interface.js';
import { BUILTIN_EXTENSIONS } from '../../data/builtin-extensions/index.js';
import { localAccountName } from '../../utils/gaii.js';
import { isOperatorCaller } from '../operator/override.js';
import { featureOff, type FeatureRefusal } from './switch.js';

/** The owner a shipped extension is recorded under. Not a sign-in account. */
export const BUILTIN_EXTENSION_OWNER = 'system';

/**
 * Is a record under a shipped name the node's own? `system` (or a `system@` seeder identity), or an
 * operator's account: an operator who installed or redeployed a built-in by hand keeps it.
 */
export async function heldByNode(storage: Storage, config: AimeatConfig, installedBy: string): Promise<boolean> {
    if (installedBy === BUILTIN_EXTENSION_OWNER || installedBy.startsWith(`${BUILTIN_EXTENSION_OWNER}@`)) return true;
    const owner = localAccountName(installedBy);
    return isOperatorCaller(storage, { sub: `${owner}@${config.nodeId}`, owner, roles: ['owner'], scopes: [] });
}

/** Is this the name of an extension the build ships? The name alone does not say who holds it. */
export function isShippedName(name: string): boolean {
    return BUILTIN_EXTENSIONS.some(b => b.name === name);
}

/** The refusal while the operator has extensions turned off and this one is not the node's own, or null. */
export async function extensionOff(
    storage: Storage, config: AimeatConfig, ext: Pick<ExtensionRecord, 'name' | 'installedBy'>,
): Promise<FeatureRefusal | null> {
    const off = featureOff(config, 'extensions');
    if (!off) return null;
    return isShippedName(ext.name) && await heldByNode(storage, config, ext.installedBy) ? null : off;
}
