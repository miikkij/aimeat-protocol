/**
 * @file extension-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the settings of an extension that a package brings are joined with the settings
 *     already there.
 * @structure mergeExtensionConfig
 * @usage import { mergeExtensionConfig } from '../component/extension-config.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from packages/compose/package-config.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import { prepareSecretConfigForWrite, stripClientEncryptedValues } from '../extension-record/secrets.js';
import { getEncryptionKey } from '../encryption.js';
import { carrySharedVaultSecrets } from '../extension/shared-vault-secrets.js';

/**
 * An extension component's config as it is stored: the manifest's own values, then what the owner
 * had before (an update keeps the owner's config), then what this install was given. Secret fields
 * are encrypted, and a stored secret the new config does not repeat is carried forward. Null when a
 * secret must be stored and the node has no encryption key.
 */
export function mergeExtensionConfig(
    extensionName: string,
    built: Record<string, unknown>, given: Record<string, unknown> | undefined,
    previous: Record<string, unknown> | undefined, nodeConfig: AimeatConfig,
): Record<string, unknown> | null {
    const carried = Object.fromEntries(Object.entries(previous ?? {})
        .filter(([k]) => !EXTENSION_RESERVED_KEY.test(k) && k in built));
    // What the installer typed is a value, never a ciphertext: only this node mints those.
    const { config: cleanGiven } = stripClientEncryptedValues(given);
    // The installer's shared vault secrets are their decision, kept across a package update
    // (services/extension/shared-vault-secrets.ts); a package's values cannot set them.
    const merged = carrySharedVaultSecrets({ ...built, ...carried, ...(cleanGiven ?? {}) }, previous);
    return prepareSecretConfigForWrite(merged, previous, getEncryptionKey(nodeConfig), { extension: extensionName });
}

/** Config keys the extension builder keeps beside the declared fields; never a caller's to set. */
export const EXTENSION_RESERVED_KEY = /^__|^\$/;
