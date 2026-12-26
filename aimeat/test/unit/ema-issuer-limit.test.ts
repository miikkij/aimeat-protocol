/**
 * @file ema-issuer-limit.test.ts
 * @description The MCP token exchange (services/sso/ema/grant.ts exchangeIdJag) against real in-memory
 *   SQLite storage, for F-fbf30a75a0: the per-issuer limit counts only statements whose signature
 *   verified against the issuer's own keys, so registered clients sending statements they could not
 *   sign do not use up an organisation's exchanges. The per-address and per-client limits in front
 *   still count every request. The issuer's key address is one this node does not fetch (a private
 *   address), so every statement here fails its signature check, as an attacker's would.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ema-issuer-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (F-fbf30a75a0).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SignJWT, generateKeyPair } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { exchangeIdJag, type EmaRequest } from '../../src/services/sso/ema/grant.js';
import { ID_JAG_TYP, verifyIdJag } from '../../src/services/sso/ema/internal/assertion.js';

const NODE_ID = 'aimeat-local-001-dev';
const AUDIENCE = 'https://node.example';
const ISSUER = 'https://idp.example/limit-issuer';

describe('the per-issuer limit of the MCP token exchange', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let key: CryptoKey;

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: AUDIENCE, ssoEnabled: true, mcpEnterpriseManagedAuth: true } as AimeatConfig;
    const now = new Date().toISOString();
    await storage.createSsoConnection({
      id: 'litware', name: 'Litware Oy', organismId: null, domains: ['litware.example'], saml: null,
      allowIdpInitiated: false, loginVisibility: 'hidden', createdBy: 'op', createdAt: now, updatedAt: now,
      mcpAccess: { issuer: ISSUER, jwksUri: 'https://127.0.0.1:1/jwks', groupsClaim: 'groups', groups: [{ group: 'staff', preset: 'read-only' }] },
    });
    for (let c = 0; c < 12; c++) {
      await storage.createOAuthClient({ clientId: `client-${c}`, clientSecret: 'x', clientName: `Client ${c}`, redirectUris: [], createdAt: now });
    }
    key = (await generateKeyPair('ES256', { extractable: true })).privateKey as CryptoKey;
  });

  afterAll(() => storage.close());

  const statement = (clientId: string, n: number) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ iss: ISSUER, sub: 'u-1', aud: AUDIENCE, client_id: clientId, jti: `j-${clientId}-${n}`, iat: now, exp: now + 60 } as never)
      .setProtectedHeader({ alg: 'ES256', typ: ID_JAG_TYP, kid: 'k1' }).sign(key);
  };

  const exchange = async (clientId: string, address: string, n: number) => {
    const req: EmaRequest = {
      assertion: await statement(clientId, n), clientId, clientSecret: 'x', addressKey: address,
      clientAuthFails: () => false, isPublicClient: () => false, programRefusal: async () => null,
    };
    return exchangeIdJag({ config, storage, namesResource: () => true }, req);
  };

  it('statements nobody could sign for the issuer do not use up its limit', async () => {
    // Eleven clients from eleven addresses, 55 statements each: under their own limits (60), past the
    // issuer's (600) together.
    const statuses = new Map<number, number>();
    for (let c = 0; c < 11; c++) {
      for (let n = 0; n < 55; n++) {
        const r = await exchange(`client-${c}`, `addr-${c}`, n);
        const status = r.ok ? 200 : r.status;
        statuses.set(status, (statuses.get(status) ?? 0) + 1);
      }
    }
    // Every one is refused for its signature, none for the issuer's limit.
    expect(statuses.get(429) ?? 0).toBe(0);
    expect(statuses.get(400)).toBe(605);
    // The organisation's next exchange is judged on its statement, not refused for the limit.
    const next = await exchange('client-11', 'addr-11', 0);
    expect(next.ok).toBe(false);
    if (!next.ok) expect(next.status).toBe(400);
  });

  it('use kept: a statement the issuer signed is counted after its signature, and refused when the issuer\'s limit is used up', async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await (await import('jose')).exportJWK(pair.publicKey)), kid: 'k1' };
    const conn = (await storage.getSsoConnection('litware'))!;
    const now = Math.floor(Date.now() / 1000);
    const signed = await new SignJWT({ iss: ISSUER, sub: 'u-1', aud: AUDIENCE, client_id: 'client-0', jti: 'good-1', iat: now, exp: now + 60 } as never)
      .setProtectedHeader({ alg: 'ES256', typ: ID_JAG_TYP, kid: 'k1' }).sign(pair.privateKey);
    const counted: string[] = [];
    const run = (room: boolean) => verifyIdJag({
      assertion: signed, audience: AUDIENCE, clientId: 'client-0',
      findTrust: async () => ({ connection: conn, access: conn.mcpAccess! }),
      keysFor: async () => [jwk as never], namesResource: () => true,
      admitIssuer: () => true,
      countIssuer: (issuer) => { counted.push(issuer); return room; },
    });
    expect((await run(true)).ok).toBe(true);
    const refused = await run(false);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe('issuer rate limit');
    expect(counted).toEqual([ISSUER, ISSUER]);
  });

  it('use kept: the per-client limit still counts every request in front of the signature check', async () => {
    let limited = 0;
    for (let n = 0; n < 61; n++) {
      const r = await exchange('client-0', `spread-${n}`, 1000 + n);
      if (!r.ok && r.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });
});
