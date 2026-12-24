/**
 * @file src/services/config/sealing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one home for sealed configuration: settings the party who STARTED this node
 *   nominated as read-only, for a node that one party runs on behalf of another.
 *
 *   WHY IT EXISTS. A node has exactly one authority over its settings, the `operator` role, and that
 *   is correct whenever the person who runs the machine and the person who operates the node are the
 *   same person. Whenever they are not (a hosting provider, a university running one node per
 *   department, a company running one per team) there is a set of settings the second party must be
 *   able to READ and must not be able to CHANGE: quotas, rate limits, whether metrics are collected,
 *   how far a federated request may relay. Every one of those fields is `immutable: false`, so
 *   `PUT /v1/admin/config` moves it, persists it, and `applyConfigOverrides()` re-applies the
 *   persisted value at the next boot. The change therefore survives a restart and an image swap: an
 *   operator can raise the ceilings their host set, permanently, and switch off the metrics that
 *   would show it. Marking those fields immutable upstream is not the fix, because on an ordinary
 *   self-hosted node the operator legitimately owns all of them.
 *
 *   WHY THE ENVIRONMENT AND NOT A ROLE. The alternative was a `fleet-owner` role above `operator`,
 *   which adds a principal type, an authentication path and a credential that has to reach every
 *   node. This encodes the trust boundary the deployment already has: whoever starts the process
 *   decides, and nothing inside the process can argue, because the decision was never stored
 *   anywhere the process can write. There is no door to escalate through, sealed or otherwise.
 *
 *   ONLY THE NAMES come from AIMEAT_SEALED_CONFIG_KEYS. The values come from the ordinary AIMEAT_*
 *   variables they already had. A seal says "this path holds what boot decided", and boot decides
 *   from env, file and CLI as it always has.
 *
 *   AN UNKNOWN PATH REFUSES THE BOOT. The alternative is a node that boots looking sealed and is
 *   not, which no log line and no test would ever report. A deploy-time failure is loud, cheap, and
 *   lands in front of the party that made the typo.
 *
 *   ITS OWN FILE, and the config FIELD lives here too rather than in config-types.ts, which was one
 *   change away from the 800-line ceiling. Same reason config/security.ts exists, and it has a
 *   second benefit: taking `SealedConfig` rather than the whole `AimeatConfig` means nothing here
 *   imports the config types, so there is no cycle between the rule and the object it reads.
 * @structure
 *   - SealedConfig: the one field, mixed into AimeatConfig
 *   - sealedKeysFromEnv(raw): parse + validate the boot variable, throwing on an unknown path
 *   - isSealed(config, dotPath): the predicate every door asks
 *   - sealRefusal(dotPath, config?): the single refusal sentence, so no caller writes its own
 *   - sealFollowedBy(config, dotPath): the sealed secrets a setting is sealed together with
 *   - isSecretField(field): true for a field no door may show the value of
 *   - sealedView(config): the sealed paths with their values (a secret: only `configured`)
 * @usage
 *   import { isSealed, sealRefusal } from './sealing.js';
 *   if (isSealed(config, path)) { const r = sealRefusal(path); ... }
 * @version-history
 *   2026-12-24 — security review, item 50.1: ai.chat_agent_key seals the chat agent's program, its
 *     folder and its provider, and a refusal names the sealed secret the setting follows (Jouni, 2026-12-24).
 *   2026-12-23 — security review portion 50: the file store keys and the support invite
 *     seal their destinations (F-73f2226d91), and the unit test config-secret-rows asks every
 *     secret row for an entry or a stated reason. sealedView reads a nested setting through
 *     readConfigField, so a sealed site.* setting shows its value (C7).
 *   2026-12-09 — The Graph mail credential (email.entra_client_secret, email.entra_certificate_path)
 *     seals the tenant, the client id and the mailbox, as the SMTP password seals the SMTP server.
 *   2026-10-27 — secaudit2026oct26: sealing a secret seals the settings that decide where it is sent
 *     (SECRET_DESTINATIONS): the SMTP user or password seals the SMTP server rows, the FTN client secret
 *     the FTN provider address, the Casdoor client secret its endpoint.
 *   v1.1.0 — 2026-09-16 — isSecretField, and sealedView shows a sealed secret as `configured` only.
 *     A host could seal ai.chat_agent_key to lock it, and the view then gave the key to the
 *     operator it was locked against.
 *   v1.0.0 — 2026-08-18 — Initial. https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 */
import { ALL_CONFIG_MAP, readConfigField } from './schema.js';

export interface SealedConfig {
  /**
   * Config dot-paths the party who STARTED this node nominated as read-only, from
   * AIMEAT_SEALED_CONFIG_KEYS at boot. Readable by the operator on every read door, refused on
   * every write door, and ignored by anything persisted inside the node. Empty on an ordinary
   * self-hosted node, where the operator legitimately owns all of these settings and behaviour is
   * byte-identical to a node that never heard of the mechanism.
   */
  sealedConfigKeys: string[];
}

/** The dot-path the seal list itself occupies, so it can never seal or unseal itself. */
export const SEALED_KEYS_PATH = 'node.sealed_config_keys';

/**
 * Parse AIMEAT_SEALED_CONFIG_KEYS into the list a node runs with.
 *
 * Throws on a name that is not a known dot-path: see the header. A path that is ALREADY immutable is
 * a redundant no-op rather than a mistake, so it is kept and left to the caller to mention.
 */
export function sealedKeysFromEnv(raw: string | undefined): string[] {
    const keys = (raw ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const unknown = keys.filter(k => !(k in ALL_CONFIG_MAP));
    if (unknown.length > 0) {
        throw new Error(
            `AIMEAT_SEALED_CONFIG_KEYS names ${unknown.length} setting(s) this node does not have: ${unknown.join(', ')}. `
            + 'Every entry must be a config dot-path (for example quota.memory_mb or rate_limits.global). '
            + 'Refusing to start, because a node that boots with a mistyped seal looks sealed and is not.',
        );
    }
    // A sealed secret seals where it is sent: an immutable secret could not be sealed at all, and the
    // operator could point it at a server of their own (secaudit2026oct26).
    const withDestinations = keys.flatMap(k => [k, ...(SECRET_DESTINATIONS[k] ?? [])]);
    // Sealing the seal list would be circular and sealing an already-immutable path does nothing;
    // both are dropped rather than refused, so a host can pass one list to every node it runs.
    return [...new Set(withDestinations)].filter(k => k !== SEALED_KEYS_PATH && !ALL_CONFIG_MAP[k].immutable);
}

/**
 * The settings that decide where a secret is sent. The host that seals the secret seals these with
 * it, so a secret the operator may not read cannot be sent to an address the operator chose.
 * A new secret row gets an entry here, or a reason in test/unit/config-secret-rows.test.ts.
 */
export const SECRET_DESTINATIONS: Readonly<Record<string, readonly string[]>> = {
    'email.smtp_user': ['email.smtp_host', 'email.smtp_port', 'email.smtp_secure', 'email.smtp_reject_unauthorized'],
    'email.smtp_pass': ['email.smtp_host', 'email.smtp_port', 'email.smtp_secure', 'email.smtp_reject_unauthorized'],
    // The Graph credential: the tenant decides where it is sent (the authority itself is environment
    // only), and the app and the mailbox decide whose mail it sends.
    'email.entra_client_secret': ['email.entra_tenant_id', 'email.entra_client_id', 'email.graph_mailbox'],
    'email.entra_certificate_path': ['email.entra_tenant_id', 'email.entra_client_id', 'email.graph_mailbox'],
    'eudiw.ftn_client_secret': ['eudiw.ftn_provider_url'],
    'auth.casdoor_client_secret': ['auth.casdoor_endpoint'],
    // The file store: each key signs requests to the address its own rows name.
    'file_store.azure_credential': ['file_store.azure_endpoint', 'file_store.azure_account', 'file_store.azure_container'],
    'file_store.s3_access_key_id': ['file_store.s3_endpoint', 'file_store.s3_region', 'file_store.s3_bucket', 'file_store.s3_addressing'],
    'file_store.s3_secret_access_key': ['file_store.s3_endpoint', 'file_store.s3_region', 'file_store.s3_bucket', 'file_store.s3_addressing'],
    'support.upstream_invite': ['support.upstream_url'],
    // The chat agent's key: the program is started with it, the folder holds that program's own
    // configuration, and the provider names the service it calls (services/goose/env.ts). The model is
    // spent on the same provider and stays the operator's (Jouni, 2026-12-24).
    'ai.chat_agent_key': ['ai.chat_agent_bin', 'ai.chat_agent_path_root', 'ai.chat_agent_provider'],
};

/** The sealed secrets this setting is sealed together with, because it decides where they are sent. */
export function sealFollowedBy(config: SealedConfig, dotPath: string): string[] {
    return config.sealedConfigKeys.filter(secret => SECRET_DESTINATIONS[secret]?.includes(dotPath));
}

/** Is this setting one the node's host nominated as read-only? */
export function isSealed(config: SealedConfig, dotPath: string): boolean {
    return config.sealedConfigKeys.includes(dotPath);
}

/** True when this node seals anything at all. Unset means every door behaves exactly as before. */
export function hasSealedKeys(config: SealedConfig): boolean {
    return config.sealedConfigKeys.length > 0;
}

/**
 * The refusal, written once.
 *
 * The person reading it is a customer looking at their own admin screen, so it says who set the
 * value and that they can still see it. "403" on its own reads as a bug in our software. With the
 * running config it also names the sealed secret this setting follows, when it follows one.
 */
export function sealRefusal(dotPath: string, config?: SealedConfig): { code: string; message: string } {
    const secrets = config ? sealFollowedBy(config, dotPath) : [];
    return {
        code: 'SEALED_CONFIG',
        message: `${dotPath} is set by whoever runs this node and cannot be changed here. `
            + 'The value is shown so you can see what it is.'
            + (secrets.length > 0 ? ` It is locked together with ${secrets.join(' and ')}, because it decides where that secret is sent.` : ''),
    };
}

/**
 * Is this a field whose value no door may show? GET shows these only as a `_configured` flag, so
 * every other door that would carry the value (a PUT's old_value, the sealed view) follows the
 * same rule. Several are mutable, and a host can seal one: sealing locks it, and this hides it.
 */
export function isSecretField(field: { adminDisplay?: 'visible' | 'configured' | 'hidden' }): boolean {
    return field.adminDisplay === 'configured' || field.adminDisplay === 'hidden';
}

/** The sealed settings with their values, for a read door that shows a subset of the config. A
 *  secret carries `configured` in place of its value. */
export function sealedView(config: SealedConfig): Array<{ path: string; value?: unknown; configured?: boolean; description: string }> {
    return config.sealedConfigKeys.map(path => {
        const field = ALL_CONFIG_MAP[path];
        const value = readConfigField(config as unknown as Parameters<typeof readConfigField>[0], field);
        return isSecretField(field)
            ? { path, configured: !!value, description: field.description }
            : { path, value, description: field.description };
    });
}
