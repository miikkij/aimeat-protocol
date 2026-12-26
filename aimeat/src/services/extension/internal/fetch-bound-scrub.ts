/**
 * @file src/services/extension/internal/fetch-bound-scrub.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The secret values a ctx.fetch answer is scrubbed of beyond the ones the same call put
 *   into its request: every vault secret bound to the host that answers, and every value the run
 *   inserted into an earlier call.
 *
 *   WHY. ctx.fetch fills `{{secret:NAME}}` on the host side, so a script can send a credential and
 *   never learn it, and the answer is scrubbed of what the node put into that request
 *   (fetch-scrub.ts). The scrub covered only that one call. A host the secret is bound to that stores
 *   a request header (object metadata, a share link, a request log) and serves it back on a later
 *   request without the secret handed the value to the script, which could then write it to its
 *   world-readable `ext:` namespace (F-a36137db71). The value can come back in the same run or in a
 *   later one, so both are covered: the run's own inserted values, and the vault secrets the caller
 *   (and the installer's shared names) bound to the host that answered, read once per run.
 * @structure boundSecretScrub(deps) → { remember(values), formsFor(hosts) }
 * @usage
 *   const bound = boundSecretScrub({ storage, config, vaultOwner, installerShared });
 *   bound.remember(outbound.inserted);
 *   const forms = scrubFormsOf([...outbound.inserted, ...await bound.formsFor([host])]);
 * @version-history
 *   2026-12-17 — Initial (security review portion 26, F-a36137db71).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { SecretRecord } from '../../../storage/types/secrets.js';
import { decrypt, getEncryptionKey } from '../../encryption.js';
import { logger } from '../../../utils/logger.js';

/** Whether a vault secret may go to `host`: bound to it, or an approval the owner gave names it. */
function goesTo(record: SecretRecord, host: string): boolean {
    return (record.hosts ?? []).includes(host) || (record.approvals ?? []).some(a => !!a.approvedAt && a.host === host);
}

/**
 * The scrub of one run. `remember` keeps every value the run's calls inserted; `formsFor` answers
 * those values and the plain values of the vault secrets bound to any of `hosts` (host:port, lower
 * case, as a binding stores it). A vault that cannot be read leaves the answer with the run's own
 * values, and says so in the log.
 */
export function boundSecretScrub(deps: {
    storage: Storage;
    config: AimeatConfig;
    /** The caller's vault (vaultOwnerForCall). */
    vaultOwner: string | null;
    /** The installer's secrets this extension shares with every caller (installerSharedFor). */
    installerShared?: { ownerGhii: string; names: ReadonlySet<string> };
}): { remember(values: readonly string[]): void; formsFor(hosts: readonly string[]): Promise<string[]> } {
    const inserted = new Set<string>();
    let vaults: Promise<SecretRecord[]> | null = null;
    const readVaults = async (): Promise<SecretRecord[]> => {
        const out: SecretRecord[] = [];
        try {
            if (deps.vaultOwner) out.push(...await deps.storage.listSecrets(deps.vaultOwner));
            const shared = deps.installerShared;
            if (shared && shared.ownerGhii !== deps.vaultOwner) {
                out.push(...(await deps.storage.listSecrets(shared.ownerGhii)).filter(r => shared.names.has(r.name)));
            }
        } catch (err) {
            logger.warn('ctx.fetch: the vault could not be read for the answer scrub; the call\'s own values are scrubbed', { error: String(err) });
        }
        return out;
    };
    return {
        remember(values) {
            for (const v of values) if (typeof v === 'string' && v) inserted.add(v);
        },
        async formsFor(hosts) {
            const wanted = hosts.filter(Boolean);
            const values = [...inserted];
            if (!wanted.length) return values;
            vaults ??= readVaults();
            const key = getEncryptionKey(deps.config);
            if (!key) return values;
            for (const record of await vaults) {
                if (!wanted.some(h => goesTo(record, h))) continue;
                try {
                    const plain = decrypt(record.ciphertext, key);
                    if (plain) values.push(plain);
                } catch (err) {
                    // A row this node's key cannot open is never sent either (owner/secrets.ts).
                    logger.warn('ctx.fetch: a vault value could not be opened for the answer scrub', { name: record.name, error: String(err) });
                }
            }
            return values;
        },
    };
}
