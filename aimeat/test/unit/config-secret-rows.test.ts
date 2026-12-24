/**
 * @file test/unit/config-secret-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings that hold a secret (`adminDisplay` on the row) and three questions about
 *   each. WHERE IT GOES: a host that seals the secret seals the settings that decide which address or
 *   program receives it, so every secret row has its destinations in SECRET_DESTINATIONS
 *   (services/config/sealing.ts) or a stated reason here for having none; a new secret row fails this
 *   test until it is answered. WHAT `aimeat config` PRINTS (utils/env-config.ts): the row decides that
 *   a value is masked. WHAT THE SEALED VIEW SHOWS: a sealed setting that is no secret is shown with its
 *   value, a site link one level down included. The usage cases: a node that seals nothing keeps every
 *   setting the operator's, and `aimeat config` prints the public settings as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-secret-rows.test.ts
 * @version-history
 *   2026-12-24 — The chat agent's key seals the program, its folder and its provider, and a refusal
 *     names the seal it follows (security review, item 50.1; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-73f2226d91 and C7).
 */
import { describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ALL_CONFIG_MAP, CONFIG_FIELDS, readConfigField, writeConfigField } from '../../src/services/config/schema.js';
import { isSecretField, sealedKeysFromEnv, sealedView, sealRefusal, SECRET_DESTINATIONS } from '../../src/services/config/sealing.js';
import { formatConfig } from '../../src/utils/env-config.js';

const PROVIDER_ADDRESS = 'sent only to the provider\'s own sign-in service, whose address is in the code';
const KEPT = 'used on this node and never sent';

/** Why a secret has no setting beside it that decides where it goes. */
const NO_DESTINATION: Readonly<Record<string, string>> = {
  'storage.database_url': 'it is the address itself, set outside the node only',
  'setup.admin_password': KEPT,
  'dataspace.static_tokens': 'participants send it to this node; the node compares it',
  'totp.encryption_key': KEPT,
  'app_domains.task_token': 'the certificate task sends it to this node; the node compares it',
  'push.vapid_private_key': 'signs a push message and is never sent',
  'connections.google_client_secret': PROVIDER_ADDRESS,
  'connections.microsoft_client_secret': PROVIDER_ADDRESS,
  'connections.linkedin_client_secret': PROVIDER_ADDRESS,
  'connections.x_client_secret': PROVIDER_ADDRESS,
  'connections.facebook_client_secret': PROVIDER_ADDRESS,
  'connections.instagram_client_secret': PROVIDER_ADDRESS,
  'connections.reddit_client_secret': PROVIDER_ADDRESS,
  'auth.google_client_secret': PROVIDER_ADDRESS,
  'auth.entra_client_secret': PROVIDER_ADDRESS,
  'indexing.indexnow_key': 'IndexNow reads the key from a public file on this node',
  'security.siem_webhook_secret': 'signs a batch and is never sent',
  'setup.allowed_ips': 'addresses the node compares, no credential',
  'realtime.turn_username': 'given to every signed-in client, the operator\'s own included',
  'realtime.turn_credential': 'given to every signed-in client, the operator\'s own included',
  'realtime.turn_secret': 'signs a client\'s credential and is never sent',
  'consul.token': 'goes to consul.url, which only the environment sets',
  'ai.instance_key': 'goes to OpenRouter; the addresses of the fixed providers are in the code or the environment',
  'decide.instance_key': 'goes to decide.base_url, which only the environment sets',
  'decide.jeff_key': 'goes to a built-in example on this machine, which only the environment switches on',
  'decide.laya_key': 'goes to a built-in example on this machine, which only the environment switches on',
  'decide.von_key': 'goes to a built-in example on this machine, which only the environment switches on',
  'node.key_passphrase': KEPT,
  'node.encryption_key': KEPT,
  'node.encryption_key_1': KEPT,
  'commerce.finvoice_operator_key': 'goes to the e-invoice service or commerce.finvoice_operator_url, which only the environment sets',
  'commerce.finvoice_maventa_vendor_key': 'goes to the e-invoice service or commerce.finvoice_operator_url, which only the environment sets',
};

const secretRows = CONFIG_FIELDS.filter(isSecretField);

describe('where a secret goes', () => {
  it('every secret row has its destinations or a stated reason, and never both', () => {
    const unanswered = secretRows.map(f => f.dotPath).filter(p => !(p in SECRET_DESTINATIONS) && !(p in NO_DESTINATION));
    expect(unanswered).toEqual([]);
    expect(Object.keys(NO_DESTINATION).filter(p => p in SECRET_DESTINATIONS || !secretRows.some(f => f.dotPath === p))).toEqual([]);
  });

  it('every destination is a setting an operator could change', () => {
    for (const [secret, destinations] of Object.entries(SECRET_DESTINATIONS)) {
      expect(isSecretField(ALL_CONFIG_MAP[secret]), secret).toBe(true);
      for (const d of destinations) expect(ALL_CONFIG_MAP[d]?.immutable, `${secret} -> ${d}`).toBe(false);
    }
  });

  it('the settings a reason calls environment-only are that', () => {
    for (const p of ['consul.url', 'decide.base_url', 'decide.builtin_providers', 'commerce.finvoice_operator_url', 'ai.fixed_baseurl_overrides', 'ai.providers']) {
      expect(ALL_CONFIG_MAP[p].immutable, p).toBe(true);
    }
  });

  it('the Azure credential seals the endpoint, the account and the container', () => {
    expect(sealedKeysFromEnv('file_store.azure_credential').sort())
      .toEqual(['file_store.azure_account', 'file_store.azure_container', 'file_store.azure_endpoint']);
  });

  it('either half of the S3 key seals the endpoint, the region, the bucket and the addressing', () => {
    const s3 = ['file_store.s3_addressing', 'file_store.s3_bucket', 'file_store.s3_endpoint', 'file_store.s3_region'];
    expect(sealedKeysFromEnv('file_store.s3_secret_access_key').sort()).toEqual(s3);
    expect(sealedKeysFromEnv('file_store.s3_access_key_id').sort()).toEqual(s3);
  });

  it('a one-time support invite is sealed together with the address it goes to', () => {
    expect(sealedKeysFromEnv('support.upstream_invite').sort()).toEqual(['support.upstream_invite', 'support.upstream_url']);
  });

  it('the chat agent\'s key seals the program that receives it, its folder and its provider, not the model', () => {
    expect(sealedKeysFromEnv('ai.chat_agent_key').sort())
      .toEqual(['ai.chat_agent_bin', 'ai.chat_agent_key', 'ai.chat_agent_path_root', 'ai.chat_agent_provider']);
  });

  it('a refusal names the seal it follows, and a setting the host sealed by name keeps the plain one', () => {
    const config = { sealedConfigKeys: sealedKeysFromEnv('ai.chat_agent_key,quota.memory_mb') };
    expect(sealRefusal('ai.chat_agent_bin', config).message).toContain('locked together with ai.chat_agent_key');
    expect(sealRefusal('ai.chat_agent_key', config).message).toBe(sealRefusal('ai.chat_agent_key').message);
    expect(sealRefusal('quota.memory_mb', config).message).not.toContain('together with');
  });

  it('a node that seals nothing, or another setting, keeps these the operator\'s', () => {
    expect(sealedKeysFromEnv(undefined)).toEqual([]);
    expect(sealedKeysFromEnv('file_store.kind,ai.chat_agent_model')).toEqual(['file_store.kind', 'ai.chat_agent_model']);
  });
});

/** The lines `aimeat config` prints for one variable: name, description, value. */
const printed = (text: string, envVar: string): string => {
  const lines = text.split('\n');
  const at = lines.findIndex(l => l.trim().split(' ')[0] === envVar);
  return at < 0 ? '' : lines[at + 2].trim();
};

describe('aimeat config', () => {
  const MARK = 'zq-secret-mark-zq';

  it('prints no secret setting in full, whichever section lists it', () => {
    const config = { ...loadConfig().config, storageProvider: 'postgres-kysely' } as AimeatConfig;
    for (const f of secretRows) {
      writeConfigField(config, f, Array.isArray(readConfigField(config, f)) ? [MARK] : f.dotPath === 'storage.database_url' ? `postgresql://alice:${MARK}@db.example.com/aimeat` : MARK);
    }
    const lines = formatConfig(config).split('\n');
    expect(lines.map((l, i) => (l.includes(MARK) ? lines[i - 2].trim() : '')).filter(Boolean)).toEqual([]);
  });

  it('says that an unset secret is not set, and keeps the masks it had', () => {
    const config = { ...loadConfig().config, storageProvider: 'postgres-kysely', smtpUser: null, smtpPass: 'pass-word-1', setupAllowedIps: [],
      vapidPrivateKey: 'ab123456yz', dbUrl: 'postgresql://alice:pw@db.example.com/aimeat' } as unknown as AimeatConfig;
    const text = formatConfig(config);
    expect(printed(text, 'AIMEAT_SMTP_USER')).toBe('Value: (not set)');
    expect(printed(text, 'AIMEAT_SMTP_PASS')).toBe('Value: ****');
    expect(printed(text, 'AIMEAT_SETUP_ALLOWED_IPS')).toBe('Value: (all)');
    expect(printed(text, 'AIMEAT_VAPID_PRIVATE_KEY')).toBe('Value: ab******yz');
    expect(printed(text, 'DATABASE_URL')).toBe('Value: postgresql://*****@db.example.com/aimeat');
  });

  it('prints a setting that is no secret as it is: the public half of the push key', () => {
    const config = { ...loadConfig().config, vapidPublicKey: 'BPublicKeyOfThisNode', smtpHost: 'mail.example.com' } as AimeatConfig;
    const text = formatConfig(config);
    expect(printed(text, 'AIMEAT_VAPID_PUBLIC_KEY')).toBe('Value: BPublicKeyOfThisNode');
    expect(printed(text, 'AIMEAT_SMTP_HOST')).toBe('Value: mail.example.com');
  });
});

describe('the sealed view', () => {
  it('shows the value of a sealed setting that is stored one level down', () => {
    const nested = CONFIG_FIELDS.find(f => f.dotPath.startsWith('site.') && f.key.startsWith('siteLinks.') && f.type === 'string' && !isSecretField(f))!;
    const config = { ...loadConfig().config, sealedConfigKeys: [nested.dotPath] } as AimeatConfig;
    writeConfigField(config, nested, 'https://help.example.com');
    expect(sealedView(config)).toEqual([{ path: nested.dotPath, value: 'https://help.example.com', description: nested.description }]);
  });

  it('shows a sealed secret as configured, without its value', () => {
    const config = { ...loadConfig().config, sealedConfigKeys: ['ai.chat_agent_key'], gooseProviderApiKey: 'sk-or-example' } as AimeatConfig;
    const [row] = sealedView(config);
    expect(row).toMatchObject({ path: 'ai.chat_agent_key', configured: true });
    expect(JSON.stringify(row)).not.toContain('sk-or-example');
  });
});
