/**
 * @file test/unit/ema-account-moved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The token an identity provider asks for an AI (services/sso/ema/grant.ts exchangeIdJag)
 *   follows the account rules of every other sign-in: an account whose home is another node gets no
 *   token here, answered access_denied as any other person the server does not let connect this way, and
 *   no agent is made or changed. An account whose home is here gets its token and its agent as before.
 *   Real in-memory SQLite; only the read of the identity provider's key set is replaced.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/ema-account-moved.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53, C2).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const keySet = vi.hoisted(() => ({ keys: [] as unknown[] }));
vi.mock('../../src/services/sso/ema/internal/jwks.js', () => ({ issuerKeys: async () => keySet.keys }));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair as nodeKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { exchangeIdJag, type EmaRequest } from '../../src/services/sso/ema/grant.js';
import { ID_JAG_TYP } from '../../src/services/sso/ema/internal/assertion.js';
import { samlKey } from '../../src/services/sso/identity-keys.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';

const NODE_ID = 'aimeat-ema-moved';
const AUDIENCE = 'https://node.example';
const ISSUER = 'https://idp.example/moved-issuer';

let storage: SqliteStorage;
let config: AimeatConfig;
let key: CryptoKey;
let jti = 0;

async function exchange(sub: string) {
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ iss: ISSUER, sub, aud: AUDIENCE, client_id: 'desk', jti: `j-${++jti}`, iat: now, exp: now + 60, groups: ['staff'] } as never)
    .setProtectedHeader({ alg: 'ES256', typ: ID_JAG_TYP, kid: 'k1' }).sign(key);
  const req: EmaRequest = {
    assertion, clientId: 'desk', clientSecret: 'x', addressKey: 'addr', clientAuthFails: () => false, isPublicClient: () => false,
    programRefusal: async () => null,
  };
  return exchangeIdJag({ config, storage: storage as never, namesResource: () => true }, req);
}
const managed = async (owner: string) => (await storage.getAgentsByOwner(owner)).filter(a => a.managedBy === 'litware');

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: AUDIENCE, ssoEnabled: true, mcpEnterpriseManagedAuth: true } as AimeatConfig;
  const k = await nodeKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
  const now = new Date().toISOString();
  await storage.createSsoConnection({
    id: 'litware', name: 'Litware Oy', organismId: null, domains: ['litware.example'], saml: null,
    allowIdpInitiated: false, loginVisibility: 'hidden', createdBy: 'op', createdAt: now, updatedAt: now,
    mcpAccess: { issuer: ISSUER, jwksUri: 'https://idp.example/jwks', groupsClaim: 'groups', groups: [{ group: 'staff', preset: 'read-only' }] },
  });
  await storage.createOAuthClient({ clientId: 'desk', clientSecret: 'x', clientName: 'Desk', redirectUris: [], createdAt: now });
  const pair = await generateKeyPair('ES256', { extractable: true });
  key = pair.privateKey as CryptoKey;
  keySet.keys = [{ ...(await exportJWK(pair.publicKey)), kid: 'k1' }];
  for (const name of ['operator', 'alice', 'bob']) {
    await provisionOwner(storage as never, config, { via: 'provisioning', username: name, displayName: name, noWelcomeBonus: true });
    await storage.updateGHII(`${name}@${NODE_ID}`, { externalIdentities: { [samlKey('litware')]: `sub-${name}` } } as never);
  }
}, 60_000);
afterAll(() => storage.close());

describe('the identity provider\'s token for an AI', () => {
  it('use kept: an account whose home is here gets a token and its agent', async () => {
    const r = await exchange('sub-alice');
    expect(r).toMatchObject({ ok: true });
    expect(await managed('alice')).toHaveLength(1);
  });

  it('an account whose home is another node gets none, and no agent is made', async () => {
    await storage.updateOwner('bob', { managedBy: 'federation:aimeat-new-home' });
    const r = await exchange('sub-bob');
    expect(r).toMatchObject({ ok: false, status: 400, error: 'access_denied' });
    expect(await managed('bob')).toEqual([]);
  });

  it('an account that moved after its agent was made gets no new token either', async () => {
    const before = await managed('alice');
    await storage.updateOwner('alice', { managedBy: 'federation:aimeat-new-home' });
    expect(await exchange('sub-alice')).toMatchObject({ ok: false, status: 400, error: 'access_denied' });
    expect(await managed('alice')).toEqual(before);
    await storage.updateOwner('alice', { managedBy: null });
    expect(await exchange('sub-alice')).toMatchObject({ ok: true });
  });
});
