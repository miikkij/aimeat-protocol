/**
 * @file src/services/extension/shared-vault-secrets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The installer's own vault secrets that an extension uses for EVERY caller: one
 *   company key, stored once by the person who installed the extension, used when a colleague on
 *   another account calls it through the installer's app.
 *
 *   WHY (wish-laajennus-k-ytt-asentajan-holvin-avainta-kaikkien-kutsujien-, 2026-12-10). A
 *   `{{secret:NAME}}` reads the CALLER's own vault (bring your own key), and an extension's own
 *   secret config has no page field, so a key every caller shares reached the node through the AI
 *   chat or a hand-made REST call. Here the installer stores the key once on the Access page (or
 *   through a sealed secret request), bound to the host it is for, and names it as shared for one
 *   extension. The value never passes through a chat, a script or an answer: ctx.fetch fills it in
 *   after the script has let go of the request, as for every vault secret.
 *
 *   THE RULES.
 *   - Only the installer decides, in person or through a principal holding secrets:manage
 *     (mayChooseSecretHost), and only for an extension their own account installed. An operator who
 *     may manage the extension may not share the installer's secrets: managing code is not owning
 *     the vault.
 *   - A shared secret must already have a host. It goes to that host only and is never bound by a
 *     caller's first use: the installer chose the address when storing it. Storing the value again
 *     clears the host, and the shared use then stops until the installer sets the host again.
 *   - The caller's own vault entry of the same name wins: a person's own credential is never
 *     shadowed by somebody else's.
 *   - The list is public with the extension, names only, so a caller sees whose key a call uses.
 *   - It goes stale with the secret: a deleted or re-stored secret stops the shared use, and an
 *     empty list stops all of it. An update of the extension keeps the list.
 *
 *   Stored on the record's config under a __-prefixed key, so no `config:` block and no
 *   aimeat_extension_config_set `config` value can write it.
 * @structure SHARED_VAULT_SECRETS_KEY · SharedVaultEntry · sharedVaultSecretsOf · sharedVaultNames ·
 *   setSharedVaultSecrets · installerSharedFor · installerSharedHostMessage
 * @usage
 *   const out = await setSharedVaultSecrets({ storage, config }, ext, ['MOUSER_KEY'], { principal, accountGhii, mayChooseSecretHosts });
 *   resolveSecretForHeaders({ ..., installerShared: installerSharedFor(config, extension, extConfig, callerVault) });
 * @version-history
 *   2026-12-17 — The list is written through writeExtensionConfig, on the config's version: a
 *     concurrent config write brought a stopped share back (F-e76610d3d9).
 *   v1.0.0 — 2026-12-10 — Initial (wish-laajennus-k-ytt-asentajan-holvin-avainta-kaikkien-kutsujien-).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionRecord } from '../../storage/interface.js';
import { SECRET_NAME_RE } from '../secret-record/names.js';
import { emitChange } from '../event-bus.js';
import { writeExtensionConfig } from './config-write.js';

/** Where the list is stored on the record's config. __-prefixed, so `config:` cannot set it. */
export const SHARED_VAULT_SECRETS_KEY = '__sharedVaultSecrets';

/** One shared secret: its name, who shared it and when. Never the value, never the host. */
export interface SharedVaultEntry { name: string; by: string; at: string }

/** The installer a node-provided extension is recorded under: it has no vault to share from. */
const NODE_INSTALLER = 'system';
const MAX_SHARED = 20;

/** An account name or a GHII, as a GHII on this node. */
function asGhii(config: AimeatConfig, account: string): string {
    return account.includes('@') ? account : `${account}@${config.nodeId}`;
}

/** The shared entries stored on a record's config, or none. */
export function sharedVaultSecretsOf(config: Record<string, unknown> | undefined): SharedVaultEntry[] {
    const raw = config?.[SHARED_VAULT_SECRETS_KEY];
    return Array.isArray(raw) ? raw.filter((e): e is SharedVaultEntry =>
        !!e && typeof e === 'object' && typeof (e as SharedVaultEntry).name === 'string' && SECRET_NAME_RE.test((e as SharedVaultEntry).name)) : [];
}

/** A new build's config with the installed copy's shared list, so an update or a package update keeps it. */
export function carrySharedVaultSecrets(next: Record<string, unknown> | undefined, previous: Record<string, unknown> | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = { ...(next ?? {}) };
    const kept = sharedVaultSecretsOf(previous);
    if (kept.length) out[SHARED_VAULT_SECRETS_KEY] = kept;
    else delete out[SHARED_VAULT_SECRETS_KEY];
    return out;
}

/** The shared names alone, as the extension's public read shows them. */
export function sharedVaultNames(config: Record<string, unknown> | undefined): string[] {
    return sharedVaultSecretsOf(config).map(e => e.name);
}

export type SharedVaultOutcome =
    | { ok: true; record: ExtensionRecord; shared: string[] }
    | { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): SharedVaultOutcome => ({ ok: false, status, code, message });

/**
 * Replace the list of the installer's vault secrets this extension uses for every caller. An empty
 * list stops all of it. The route has already decided the caller may manage the extension; this
 * asks the narrower question of whose vault it is.
 */
export async function setSharedVaultSecrets(
    deps: { storage: Storage; config: AimeatConfig },
    ext: ExtensionRecord,
    names: unknown,
    who: {
        /** The principal setting it, recorded as `by`. */
        principal: string;
        /** The account behind the caller, as a GHII. */
        accountGhii: string;
        /** mayChooseSecretHost: the account holder in person, or a principal holding secrets:manage. */
        mayChooseSecretHosts: boolean;
    },
): Promise<SharedVaultOutcome> {
    if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) {
        return refuse(400, 'INVALID_INPUT', 'shared_vault_secrets must be a list of secret names, e.g. ["MOUSER_KEY"]. An empty list stops sharing.');
    }
    const list = [...new Set(names as string[])];
    if (list.length > MAX_SHARED) return refuse(400, 'INVALID_INPUT', `An extension may share at most ${MAX_SHARED} of your secrets.`);
    const badName = list.find(n => !SECRET_NAME_RE.test(n));
    if (badName !== undefined) {
        return refuse(400, 'INVALID_INPUT', `"${badName}" is not a secret name: letters, digits, underscore and hyphen, 1 to 64 characters.`);
    }
    // Whose vault: the installer's, and only the installer decides. An operator who may manage
    // another account's extension does not own that account's vault.
    if (ext.installedBy === NODE_INSTALLER || asGhii(deps.config, ext.installedBy) !== who.accountGhii) {
        return refuse(403, 'NOT_THE_INSTALLER', `Only the account that installed ${ext.name} can share its own secrets through it.`);
    }
    if (!who.mayChooseSecretHosts) {
        return refuse(403, 'SECRETS_MANAGE_REQUIRED', 'Sharing a secret with every caller of an extension is the account holder\'s decision: '
            + 'make it signed in on the Extensions page, or through an agent that holds secrets:manage.');
    }
    // Every name must be in the installer's vault with a host. Refused as a whole, naming each.
    const problems: string[] = [];
    for (const name of list) {
        const record = await deps.storage.getSecret(who.accountGhii, name);
        if (!record) problems.push(`${name} is not in your secrets: store it on the Access page under Secrets, for the host it is used with`);
        else if (!(record.hosts ?? []).length) problems.push(`${name} has no host: set the host it is for on the Access page under Secrets, and it goes only there`);
    }
    if (problems.length) return refuse(400, 'SECRET_NOT_READY', `${problems.join('. ')}. Nothing was changed.`);

    const at = new Date().toISOString();
    const previous = sharedVaultSecretsOf(ext.config);
    const entries: SharedVaultEntry[] = list.sort().map(name => previous.find(e => e.name === name) ?? { name, by: who.principal, at });
    const nextConfig: Record<string, unknown> = { ...(ext.config ?? {}) };
    if (entries.length) nextConfig[SHARED_VAULT_SECRETS_KEY] = entries;
    else delete nextConfig[SHARED_VAULT_SECRETS_KEY];
    // Laid over the config stored now, on its version, so a concurrent config write neither loses this
    // list nor brings a stopped one back (config-write.ts; F-e76610d3d9).
    const updated = await writeExtensionConfig(deps.storage, ext.name, { base: ext.config, next: nextConfig });
    if (!updated) return refuse(500, 'WRITE_NOT_APPLIED', `The shared secrets of "${ext.name}" were NOT changed: the storage write did not apply.`);
    emitChange('extensions');
    return { ok: true, record: updated, shared: entries.map(e => e.name) };
}

/**
 * Which installer vault ctx.fetch may read for this call, and which names in it: what
 * resolveSecretForHeaders takes as `installerShared`. That function stays the one reader of a
 * vault value on the node; this only says whose vault and which names. Undefined for a
 * node-provided extension, for one that shares nothing, and when the caller IS the installer
 * (their own vault is read first anyway).
 */
export function installerSharedFor(
    config: AimeatConfig,
    extension: { name: string; owner: string } | undefined,
    extConfig: Record<string, unknown> | undefined,
    callerVaultGhii: string | null,
): { ownerGhii: string; extension: string; names: ReadonlySet<string> } | undefined {
    if (!extension || extension.owner === NODE_INSTALLER) return undefined;
    const names = new Set(sharedVaultNames(extConfig));
    if (!names.size) return undefined;
    const ownerGhii = asGhii(config, extension.owner);
    if (ownerGhii === callerVaultGhii) return undefined;
    return { ownerGhii, extension: extension.name, names };
}

/** The refusal of a call that would send the installer's shared secret to another host. */
export function installerSharedHostMessage(headerName: string, secretName: string, boundTo: string[], host: string, extName: string, installer: string): string {
    return `The header "${headerName}" asks for the secret ${secretName}, which ${installer}, who installed ${extName}, `
        + `shares with every caller for ${boundTo.join(', ') || 'no host yet'} only, and this call goes to ${host || 'an address that does not parse'}. `
        + `Nothing was sent. ${installer} sets the secret's host on the Access page under Secrets.`;
}
