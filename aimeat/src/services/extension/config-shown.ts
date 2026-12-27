/**
 * @file src/services/extension/config-shown.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config of an installed extension as one caller reads it. The page of an extension is
 *   public (GET /v1/extensions/:name, aimeat_extension_get), and what its author wrote in the manifest is
 *   part of that page. What the installing account set afterwards is not: a value given with PATCH
 *   /v1/extensions/:name/config, the host of a host field, and whether a secret is set.
 *
 *   The installing account and the operator read the stored config, secrets masked. Everybody else reads
 *   the manifest's own values: a field the owner set shows the value of the kept version (a snapshot of
 *   the config as that version was deployed), or is left out when the snapshot holds the owner's value
 *   too. Host fields, a set secret, the email policy and the marks of what the owner set are left out.
 * @structure publicConfig(config, secretKeys, kept) · shownConfig(storage, config, ext, auth)
 * @usage config: await shownConfig(storage, config, ext, req.auth)
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { ExtensionRecord, Storage } from '../../storage/interface.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { isForeignPrincipal } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { stableStringify } from '../../utils/stable-json.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';
import { NODE_OWNED_CONFIG_KEYS } from './manifest.js';
import { HOST_FIELDS_UNVETTED_KEY,hostFieldsOf } from '../extension-record/network-hosts.js';
import { OWNER_SET_KEY, ownerSetFields } from './owner-config.js';
import { getExtSecretKeys, maskSecretFields } from '../extension-record/secrets.js';

type Config = Record<string, unknown>;

/** `config` without what the installing account set. `kept` is the config of the kept version's snapshot. */
export function publicConfig(config: Config | undefined, secretKeys: string[], kept?: Config): Config {
    const out = maskSecretFields(config, secretKeys);
    const marked = Array.isArray(config?.[OWNER_SET_KEY]);
    const set = new Set(ownerSetFields(config));
    const inKept = new Set(ownerSetFields(kept));
    const left = new Set([...secretKeys, ...hostFieldsOf(config).map(f => f.field), ...NODE_OWNED_CONFIG_KEYS, OWNER_SET_KEY, HOST_FIELDS_UNVETTED_KEY]);
    for (const field of Object.keys(out)) {
        if (left.has(field)) { delete out[field]; continue; }
        if (field.startsWith('__') || field.startsWith('$')) continue;
        // A record without the mark is compared with the snapshot, as an update compares it (owner-config.ts).
        const hasKept = !!kept && field in kept && !inKept.has(field);
        const ownerSet = marked ? set.has(field) : hasKept && stableStringify(out[field]) !== stableStringify(kept[field]);
        if (!ownerSet) continue;
        if (hasKept) out[field] = kept[field];
        else delete out[field];
    }
    return out;
}

/** The config of `ext` as this caller reads it. An operator's read of another account's values is recorded. */
export async function shownConfig(
    storage: Storage, config: AimeatConfig, ext: ExtensionRecord, auth: OperatorAuth | null | undefined,
): Promise<Config> {
    const secretKeys = getExtSecretKeys(ext);
    const stored = maskSecretFields(ext.config, secretKeys);
    const person = auth?.sub && !auth.anonymous && !isAnonymousPrincipal(auth) && !isForeignPrincipal(auth) ? auth : null;
    if (person && person.owner === ext.installedBy) return stored;
    const kept = await storage.getComponentVersion('extension', ext.name, ext.version).catch((err) => {
        logger.warn('shownConfig: kept version not read, fields the owner set are left out', { name: ext.name, error: String(err) });
        return null;
    });
    const shown = publicConfig(ext.config, secretKeys, (kept?.snapshot as { config?: Config } | undefined)?.config);
    if (!person || stableStringify(shown) === stableStringify(stored)) return shown;
    const operator = await operatorOverride(storage, config, person,
        { ownerOf: ext.installedBy, area: 'extension', action: 'read-config', subject: ext.name });
    return operator ? stored : shown;
}
