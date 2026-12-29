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
 *
 *   A RECORD WHOSE MARKS MAY MISS A FIELD. A package install gave values without a mark until 2026-12-29,
 *   and a PATCH before 2026-12-01 made none. Such a value is found by comparing the record with what the
 *   manifest gave: the package's own manifest for a package part, the snapshot of the deploy for a direct
 *   install. Where neither can be read, or the snapshot is one a start of the node made of the installed
 *   record, nobody can tell the two apart, and a plain field without a mark is left out.
 * @structure publicConfig(config, secretKeys, kept, unsure) · shownConfig(storage, config, ext, auth)
 * @usage config: await shownConfig(storage, config, ext, req.auth)
 * @version-history
 *   2026-12-29 -- A value typed at a package install, and any other value with no mark, is not shown
 *     (security review portion 92, H-1).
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
import { OWNER_SET_COMPLETE_KEY, OWNER_SET_KEY, ownerMarksComplete, ownerSetFields } from './owner-config.js';
import { getExtSecretKeys, maskSecretFields } from '../extension-record/secrets.js';
import { keptByBackfill } from '../component-address/versions.js';
import { packagePartConfig } from './package-part-config.js';

type Config = Record<string, unknown>;

/**
 * `config` without what the installing account set. `kept` is the config the manifest gave: the kept
 * version's snapshot, or a package's own manifest. `unsure`: a value with no mark may be the owner's, so a
 * field `kept` does not answer for is left out.
 */
export function publicConfig(config: Config | undefined, secretKeys: string[], kept?: Config, unsure = false): Config {
    const out = maskSecretFields(config, secretKeys);
    const complete = ownerMarksComplete(config);
    const set = new Set(ownerSetFields(config));
    const inKept = new Set(ownerSetFields(kept));
    const left = new Set([...secretKeys, ...hostFieldsOf(config).map(f => f.field), ...NODE_OWNED_CONFIG_KEYS,
        OWNER_SET_KEY, OWNER_SET_COMPLETE_KEY, HOST_FIELDS_UNVETTED_KEY]);
    for (const field of Object.keys(out)) {
        if (left.has(field)) { delete out[field]; continue; }
        if (field.startsWith('__') || field.startsWith('$')) continue;
        // A field without a mark is compared with the snapshot, as an update compares it (owner-config.ts).
        const hasKept = !!kept && field in kept && !inKept.has(field);
        const ownerSet = set.has(field)
            || (!complete && (hasKept ? stableStringify(out[field]) !== stableStringify(kept[field]) : unsure));
        if (!ownerSet) continue;
        if (hasKept) out[field] = kept[field];
        else delete out[field];
    }
    return out;
}

/** What the manifest gave `ext`, as far as the node can tell, and whether a value with no mark may be the owner's. */
async function manifestValues(storage: Storage, config: AimeatConfig, ext: ExtensionRecord): Promise<{ kept?: Config; unsure: boolean }> {
    if (ownerMarksComplete(ext.config) && ownerSetFields(ext.config).length === 0) return { unsure: false };
    try {
        const part = await packagePartConfig(storage, config, ext);
        if (part) return { kept: part, unsure: true };
        const kept = await storage.getComponentVersion('extension', ext.name, ext.version);
        if (!kept || await keptByBackfill(storage, ext, kept)) return { unsure: true };
        return { kept: (kept.snapshot as { config?: Config }).config, unsure: false };
    } catch (err) {
        logger.warn('shownConfig: what the manifest gave was not read, fields the owner may have set are left out', { name: ext.name, error: String(err) });
        return { unsure: true };
    }
}

/** The config of `ext` as this caller reads it. An operator's read of another account's values is recorded. */
export async function shownConfig(
    storage: Storage, config: AimeatConfig, ext: ExtensionRecord, auth: OperatorAuth | null | undefined,
): Promise<Config> {
    const secretKeys = getExtSecretKeys(ext);
    const stored = maskSecretFields(ext.config, secretKeys);
    const person = auth?.sub && !auth.anonymous && !isAnonymousPrincipal(auth) && !isForeignPrincipal(auth) ? auth : null;
    if (person && person.owner === ext.installedBy) return stored;
    const { kept, unsure } = await manifestValues(storage, config, ext);
    const shown = publicConfig(ext.config, secretKeys, kept, unsure);
    if (!person || stableStringify(shown) === stableStringify(stored)) return shown;
    const operator = await operatorOverride(storage, config, person,
        { ownerOf: ext.installedBy, area: 'extension', action: 'read-config', subject: ext.name });
    return operator ? stored : shown;
}
