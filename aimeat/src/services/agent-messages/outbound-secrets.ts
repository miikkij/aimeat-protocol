/**
 * @file src/services/agent-messages/outbound-secrets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The secrets the node sends to an agent's own receivers, sealed at rest with the node's
 *   data key: the signing secret of the agent's webhook (`Agent.webhookSecret`) and the token and the
 *   credentials of an Agent v2 delivery target (`AgentV2PushConfig.token`, `.authCredentials`). They were
 *   stored in clear until 2026-12-25, so a database dump or a backup carried them.
 *
 *   EACH VALUE IS SEALED TO ITS ROW (encryptBound), so a value copied to another agent or another target
 *   does not open. The re-encrypt job of a data key change reseals them with the same contexts
 *   (services/key-reencrypt/internal/sources.ts).
 *
 *   WHERE THEY OPEN. The webhook secret where a delivery is signed (webhook-dispatcher.ts, and the test
 *   route in routes/agent-webhook.ts). The credentials and the token where a delivery is sent
 *   (v2-messaging.ts); the token also where a target is read, because a read has always answered it
 *   (storage/types/agent-v2-messaging.ts).
 *
 *   A VALUE STORED IN CLEAR is used as it is. sealStoredAgentSecrets seals such rows at every start, in
 *   the background, comparing the stored value first, so a secret set meanwhile is never overwritten.
 *
 *   A NODE WITH NO DATA KEY keeps storing in clear, as it does with a secret Config row
 *   (config/at-rest.ts): webhooks and delivery targets work there today, and a refusal would end that.
 *   The start step says in the log how many it found.
 *
 *   A SEALED VALUE THAT DOES NOT OPEN (the key was lost, or a backup came from another node) reads as null.
 *   The caller sends nothing then and counts no failure against the receiver. The log names the row,
 *   never the value.
 *
 *   THE CREDENTIALS AN APPROVED AGENT COLLECTS (DeviceAuth.agentCredentials) are sealed the same way from
 *   the approval to the poll: the private key and the token, each to its own device code. The row lives at
 *   most two hours (DEVICE_AUTH_EXPIRY_MS), so neither the start step nor the re-encrypt job reads it.
 *   The token of an approved ecosystem app (EcoAuth.appCredentials) waits the same way, at most 30 minutes.
 * @structure SecretKeyConfig · webhookSecretContext · pushSecretContext · sealWebhookSecret · openWebhookSecret ·
 *   WEBHOOK_SECRET_UNREADABLE · sealPushSecret · openPushSecret · withOpenToken · sealDeviceCredentials ·
 *   openDeviceCredentials · sealAppCredentials · openAppCredentials · sealStoredAgentSecrets
 * @usage
 *   await storage.updateAgent(gaii, { webhookSecret: sealWebhookSecret(config, gaii, secret) });
 *   const secret = openWebhookSecret(config, gaii, agent.webhookSecret);
 * @version-history
 *   v1.1.0 — 2026-12-26 — sealDeviceCredentials and openDeviceCredentials: the private key and the token
 *     that wait for an approved agent are sealed (security review, decision U3-6). sealAppCredentials and
 *     openAppCredentials: so is the token that waits for an approved ecosystem app.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b, F-7edfe092d0).
 */
import type { Storage, AgentV2PushConfigRecord, DeviceAuthorizationRecord, EcoAuthorizationRecord } from '../../storage/interface.js';
import type { SealedColumn, SealedColumnRow } from '../../storage/repositories/sealed-column.repository.js';
import { encryptBound, decryptBound, getEncryptionKey, type DataKeyConfig } from '../encryption.js';
import { logger } from '../../utils/logger.js';

export type SecretKeyConfig = DataKeyConfig;

/** The forms encryptBound writes: `v2:` under key 0, `v3:<kid>:` under a later key; hex parts. */
const SEALED_RE = /^(?:v2|v3:\d{1,6}):[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]*$/;

export type PushSecretField = 'token' | 'credentials';

/** The context a webhook secret is bound to. */
export const webhookSecretContext = (gaii: string): string => `agent-webhook:${gaii}`;
/** The context a delivery target's token or credentials are bound to. */
export const pushSecretContext = (id: string, field: PushSecretField): string => `agent-v2-push:${id}:${field}`;

function seal(config: SecretKeyConfig, plain: string, context: string): string {
  const key = getEncryptionKey(config);
  return key ? encryptBound(plain, key, context) : plain;
}

/** `at` is the name the log gives the row; a context that holds a credential of its own is not logged. */
function open(config: SecretKeyConfig, stored: string, context: string, at = context): string | null {
  if (!SEALED_RE.test(stored)) return stored;
  const key = getEncryptionKey(config);
  try {
    if (!key) throw new Error('no key');
    return decryptBound(stored, key, context);
  } catch {
    // The fact is logged, not the error, whose text could carry part of the sealed value.
    logger.warn('agent secrets: a sealed value could not be opened with this node\'s data key, so nothing is sent with it', { at });
    return null;
  }
}

// ── The webhook's signing secret ──

export const sealWebhookSecret = (config: SecretKeyConfig, gaii: string, plain: string): string =>
  seal(config, plain, webhookSecretContext(gaii));

/** The signing secret, or null when it is sealed and does not open here. */
export const openWebhookSecret = (config: SecretKeyConfig, gaii: string, stored: string): string | null =>
  open(config, stored, webhookSecretContext(gaii));

/** What the delivery log and the test answer when the signing secret does not open. */
export const WEBHOOK_SECRET_UNREADABLE = 'This node cannot read the signing secret of this webhook any more, so nothing was sent. Set the webhook again.';

// ── A delivery target's token and credentials ──

/** The value to store, null when none was given. */
export const sealPushSecret = (config: SecretKeyConfig, id: string, field: PushSecretField, plain: string | null): string | null =>
  (plain ? seal(config, plain, pushSecretContext(id, field)) : plain);

/** `value` is the plain secret (null when the target has none); `ok` is false when it does not open here. */
export function openPushSecret(config: SecretKeyConfig, id: string, field: PushSecretField, stored: string | null): { ok: boolean; value: string | null } {
  if (!stored) return { ok: true, value: stored };
  const value = open(config, stored, pushSecretContext(id, field));
  return { ok: value !== null, value };
}

/** The target as a read answers it: the token opened. The credentials stay sealed; no read answers them. */
export const withOpenToken = (config: SecretKeyConfig, c: AgentV2PushConfigRecord): AgentV2PushConfigRecord =>
  ({ ...c, token: openPushSecret(config, c.id, 'token', c.token).value });

// ── The credentials an approved agent collects ──

type DeviceCredentials = NonNullable<DeviceAuthorizationRecord['agentCredentials']>;
const deviceContext = (deviceCode: string, field: 'privateKey' | 'token'): string => `agent-sign-in:${deviceCode}:${field}`;

/** The credentials as the device-auth row stores them. */
export const sealDeviceCredentials = (config: SecretKeyConfig, deviceCode: string, c: DeviceCredentials): DeviceCredentials => ({
  ...c,
  privateKey: seal(config, c.privateKey, deviceContext(deviceCode, 'privateKey')),
  ...(c.token ? { token: seal(config, c.token, deviceContext(deviceCode, 'token')) } : {}),
});

/** The credentials as the poll answers them, or null when one of the two is sealed and does not open here.
 *  The log names the agent and not the device code, which is what collects the credentials. */
export function openDeviceCredentials(config: SecretKeyConfig, deviceCode: string, stored: DeviceCredentials): DeviceCredentials | null {
  const at = `agent-sign-in:${stored.gaii}`;
  const privateKey = open(config, stored.privateKey, deviceContext(deviceCode, 'privateKey'), at);
  const token = stored.token ? open(config, stored.token, deviceContext(deviceCode, 'token'), at) : undefined;
  return privateKey === null || token === null ? null : { ...stored, privateKey, token };
}

type AppCredentials = NonNullable<EcoAuthorizationRecord['appCredentials']>;
const appContext = (deviceCode: string): string => `app-sign-in:${deviceCode}:token`;

/** The same for an approved ecosystem app, whose private key the node never has: the token alone. */
export const sealAppCredentials = (config: SecretKeyConfig, deviceCode: string, c: AppCredentials): AppCredentials =>
  (c.token ? { ...c, token: seal(config, c.token, appContext(deviceCode)) } : c);

/** The app's credentials as the poll answers them, or null when the token is sealed and does not open here. */
export function openAppCredentials(config: SecretKeyConfig, deviceCode: string, stored: AppCredentials): AppCredentials | null {
  if (!stored.token) return stored;
  const token = open(config, stored.token, appContext(deviceCode), `app-sign-in:${stored.geai}`);
  return token === null ? null : { ...stored, token };
}

// ── The start step ──

const COLUMNS: ReadonlyArray<{ column: SealedColumn; contextOf: (id: string) => string }> = [
  { column: 'agent.webhook-secret', contextOf: webhookSecretContext },
  { column: 'agent-v2-push.token', contextOf: id => pushSecretContext(id, 'token') },
  { column: 'agent-v2-push.credentials', contextOf: id => pushSecretContext(id, 'credentials') },
];
const PAGE = 200;

/** Seal every value still stored in clear, and answer how many were sealed. Safe to run at every start. */
export async function sealStoredAgentSecrets(storage: Storage, config: SecretKeyConfig): Promise<number> {
  const key = getEncryptionKey(config);
  let sealed = 0;
  let inClear = 0;
  for (const { column, contextOf } of COLUMNS) {
    let after: string[] | null = null;
    for (;;) {
      const rows: SealedColumnRow[] = await storage.listSealedColumn(column, { after, limit: PAGE });
      for (const row of rows) {
        if (typeof row.value !== 'string' || !row.value || SEALED_RE.test(row.value)) continue;
        inClear++;
        if (key && await storage.swapSealedColumn(column, row.id, row.value, encryptBound(row.value, key, contextOf(row.id[0])))) sealed++;
      }
      if (rows.length < PAGE) break;
      after = rows[rows.length - 1].id;
    }
  }
  if (!key && inClear > 0) {
    logger.warn(`agent secrets: ${inClear} secret(s) of agent webhooks and delivery targets are stored in clear, because this node has no encryption key (AIMEAT_ENCRYPTION_KEY)`);
  }
  if (sealed > 0) logger.info(`Encrypted ${sealed} stored secret(s) of agent webhooks and delivery targets`);
  return sealed;
}
