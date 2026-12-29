/**
 * @file extension-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the settings of an extension that a package brings are joined with the settings
 *     already there.
 *
 *     The stored config names the fields the owner set (extension/owner-config.ts), which another account
 *     does not read (extension/config-shown.ts) and a later direct deploy keeps.
 * @structure mergeExtensionConfig · withOwnerMarks(previous, installed)
 * @usage import { mergeExtensionConfig } from '../component/extension-config.js';
 * @version-history
 *   2026-12-29 — The fields the install was given are marked as the owner's, a mark is carried across a
 *     package update, and withOwnerMarks completes the mark of a part installed before (security review
 *     portion 92, H-1).
 *   v1.0.0 — 2026-12-27 — Moved from packages/compose/package-config.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { ExtensionRecord } from '../../storage/interface.js';
import { prepareSecretConfigForWrite, stripClientEncryptedValues } from '../extension-record/secrets.js';
import { getEncryptionKey } from '../encryption.js';
import { markOwnerSet, OWNER_SET_COMPLETE_KEY, ownerMarksComplete, ownerSetFields } from '../extension/owner-config.js';
import { installedDefault, manifestConfigOf, type InstalledApps } from '../extension/package-part-config.js';
import { carrySharedVaultSecrets } from '../extension/shared-vault-secrets.js';
import { stableStringify } from '../../utils/stable-json.js';

const same = (a: unknown, b: unknown): boolean => stableStringify(a ?? null) === stableStringify(b ?? null);

/**
 * An extension component's config as it is stored: the manifest's own values, then what the owner
 * had before (an update keeps the owner's config), then what this install was given. Secret fields
 * are encrypted, and a stored secret the new config does not repeat is carried forward. Null when a
 * secret must be stored and the node has no encryption key.
 */
export function mergeExtensionConfig(
    extensionName: string,
    built: Record<string, unknown>, given: Record<string, unknown> | undefined,
    previous: Record<string, unknown> | undefined, nodeConfig: AimeatConfig, apps: InstalledApps,
): Record<string, unknown> | null {
    const carried = Object.fromEntries(Object.entries(previous ?? {})
        .filter(([k]) => !EXTENSION_RESERVED_KEY.test(k) && k in built));
    // What the installer typed is a value, never a ciphertext: only this node mints those.
    const { config: cleanGiven } = stripClientEncryptedValues(given);
    // The installer's shared vault secrets are their decision, kept across a package update
    // (services/extension/shared-vault-secrets.ts); a package's values cannot set them.
    const merged = carrySharedVaultSecrets({ ...built, ...carried, ...(cleanGiven ?? {}) }, previous);
    // A given value that is the manifest's own default under its installed name is not the owner's.
    const typed = Object.entries(cleanGiven ?? {}).filter(([k, v]) => !(k in built) || !same(v, installedDefault(built[k], apps))).map(([k]) => k);
    const marked = markOwnerSet(merged, [...ownerSetFields(previous).filter(f => f in carried), ...typed]);
    if (!previous || ownerMarksComplete(previous)) marked[OWNER_SET_COMPLETE_KEY] = true;
    return prepareSecretConfigForWrite(marked, previous, getEncryptionKey(nodeConfig), { extension: extensionName });
}

/**
 * The config of an installed package part with a complete mark of what its owner set. A part stored before
 * the mark is compared with `content`, the part as the installed package version has it. Unchanged when
 * the mark is complete already, or when `content` is not what the part runs, so nothing can be told.
 */
export function withOwnerMarks(
    ext: Pick<ExtensionRecord, 'version' | 'config'>, content: string | undefined, who: InstalledApps & { config: AimeatConfig },
): Record<string, unknown> {
    if (ownerMarksComplete(ext.config) || content === undefined) return ext.config;
    const installed = manifestConfigOf(content, who);
    if (installed?.version !== ext.version) return ext.config;
    const differs = Object.keys(ext.config).filter(k => !same(ext.config[k], installed.config[k]));
    return { ...markOwnerSet(ext.config, differs), [OWNER_SET_COMPLETE_KEY]: true };
}

/** Config keys the extension builder keeps beside the declared fields; never a caller's to set. */
export const EXTENSION_RESERVED_KEY = /^__|^\$/;
