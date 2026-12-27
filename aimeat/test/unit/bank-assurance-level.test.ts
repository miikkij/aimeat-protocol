/**
 * @file test/unit/bank-assurance-level.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The level of assurance of a bank identification that states none is the operator's setting for
 *   that provider (eudiw.ftn_provider_levels), with today's "substantial" as the default (Jouni, 2026-12-24,
 *   item 21). The level a bank states always decides, and a level of the bank's test service is refused
 *   unless the operator allows it (eudiw.ftn_test_provider). The verification router and the storage are the real
 *   ones; only the bank is a stub.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/bank-assurance-level.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import express from 'express';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { verificationRouter } from '../../src/routes/verification.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';
import { readVerificationHistory } from '../../src/services/account/verification-history.js';
import { createVcIssuerService } from '../../src/services/credentials/vc-issuer.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const NODE = 'node-id';
const BANK = 'https://bank.example';
const CAROL = { given_name: 'Carol Maria', family_name: 'Laine', birthdate: '1952-10-13' };

let storage: Storage;
let server: Server;
let base = '';
let claims: Record<string, unknown> = {};
let round = 0;
const config = {
  nodeId: NODE, baseUrl: 'http://node.example', ftnEnabled: true, eudiwEnabled: true, nonceTtlSeconds: 600, nationalEidPidClaim: 'pid',
  ftnProviderUrl: BANK, ftnProviderLevels: '', eudiwClientId: 'v', vcIssuerDid: '',
} as unknown as AimeatConfig & { ftnProviderLevels: string };

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config.ftnProviderLevels = '';
  config.ftnTestProvider = false;
  const createdAt = '2026-01-01T00:00:00.000Z';
  await storage.createOwner({ name: 'carol', displayName: 'carol', publicKey: 'pk', roles: ['owner'], createdAt } as never);
  await storage.createGHII({
    ghii: `carol@${NODE}`, username: 'carol', nodeId: NODE, ownerName: 'carol', displayName: 'carol', verificationLevel: 0,
    totpEnabled: false, createdAt, updatedAt: createdAt,
  } as never);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: 'carol', owner: 'carol', roles: ['owner'], scopes: [] } as never; next(); });
  app.use(verificationRouter(config, storage, {} as never, createVcIssuerService(config), {} as never, {
    initialized: true,
    createAuthRequest: () => ({ authorizationUrl: `${BANK}/auth`, state: `st-${++round}`, nonce: 'n' }),
    exchangeCode: async () => ({ valid: true, claims }),
  } as never));
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterEach(async () => { await new Promise<void>((r) => server.close(() => r())); });

/** One bank sign-in of carol in the browser that opened it, with what the bank answers. */
async function signIn(over: Record<string, unknown> = {}): Promise<{ status: number; data?: Record<string, unknown>; code?: string }> {
  claims = { ...CAROL, ...over };
  const opened = await fetch(`${base}/v1/ghii/verify/ftn/authorize`, { headers: { 'sec-fetch-site': 'same-origin' } });
  const { data } = await opened.json() as { data: { state: string } };
  const cookie = (opened.headers.get('set-cookie') ?? '').split(';')[0]!;
  const res = await fetch(`${base}/v1/ghii/verify/ftn/callback?code=c&state=${data.state}`, { headers: { accept: 'application/json', cookie } });
  const body = await res.json() as { data?: Record<string, unknown>; error?: { code: string } };
  return { status: res.status, data: body.data, code: body.error?.code };
}
const last = async () => (await readVerificationHistory(storage, `carol@${NODE}`)).at(-1);
const field = () => CONFIG_FIELDS.find(f => f.dotPath === 'eudiw.ftn_provider_levels')!;

describe('a bank that states no level of assurance', () => {
  it('gets the level the operator set for it, and the history says where the level came from', async () => {
    config.ftnProviderLevels = `https://other.example=low, ${BANK}/=high`;
    expect((await signIn()).data).toMatchObject({ verificationLevel: 3, assurance: 'high' });
    expect(await last()).toMatchObject({ assurance: 'high', assuranceFrom: 'setting' });
    // A word that names no level is no statement of one.
    await signIn({ acr: 'urn:bank:sign-in' });
    expect(await last()).toMatchObject({ assurance: 'high', assuranceFrom: 'setting', acr: 'urn:bank:sign-in' });
  });

  it('set to low, is refused as a stated low one is, and nothing is saved', async () => {
    config.ftnProviderLevels = `${BANK}=low`;
    expect(await signIn()).toMatchObject({ status: 400, code: 'IDENTITY_LEVEL_TOO_LOW' });
    expect(await last()).toBeUndefined();
  });

  it('use kept: with no setting, or one for another provider, it is substantial as before', async () => {
    expect((await signIn()).data).toMatchObject({ verificationLevel: 3, assurance: 'substantial' });
    expect(await last()).not.toHaveProperty('assurance');
    config.ftnProviderLevels = 'https://other.example=high';
    expect((await signIn()).data).toMatchObject({ assurance: 'substantial' });
  });

  it('a later change of the setting changes no verification from before', async () => {
    config.ftnProviderLevels = `${BANK}=high`;
    await signIn();
    config.ftnProviderLevels = '';
    expect(await last()).toMatchObject({ assurance: 'high' });
  });
});

describe('a bank that states its level', () => {
  it('decides it, whatever the setting says', async () => {
    config.ftnProviderLevels = `${BANK}=high`;
    expect((await signIn({ acr: 'http://ftn.ficora.fi/2017/loa2' })).data).toMatchObject({ assurance: 'substantial' });
    expect(await last()).not.toHaveProperty('assuranceFrom');
    config.ftnProviderLevels = `${BANK}=low`;
    expect((await signIn({ acr: 'http://ftn.ficora.fi/2017/loa3' })).data).toMatchObject({ assurance: 'high' });
    config.ftnProviderLevels = `${BANK}=high`;
    expect(await signIn({ acr: 'http://eidas.europa.eu/LoA/low' })).toMatchObject({ status: 400, code: 'IDENTITY_LEVEL_TOO_LOW' });
  });
});

describe('a bank that answers with a level of its test service', () => {
  const TEST2 = 'http://ftn.ficora.fi/2017/loatest2';
  const TEST3 = 'http://ftn.ficora.fi/2017/loatest3';

  it('is refused with a code of its own, and nothing is saved, whatever level the operator set for it', async () => {
    for (const levels of ['', `${BANK}=high`]) {
      config.ftnProviderLevels = levels;
      for (const acr of [TEST2, TEST3, 'http://ftn.ficora.fi/2017/loatest1', ` ${TEST2.toUpperCase()} `]) {
        expect(await signIn({ acr }), acr).toMatchObject({ status: 400, code: 'IDENTITY_TEST_SERVICE' });
      }
    }
    expect(await last()).toBeUndefined();
    const ghii = await storage.getGHIIByOwner('carol');
    expect(ghii?.verificationLevel).toBe(0);
    expect(ghii?.ftnVerified ?? false).toBe(false);
  });

  it('counts as before when the operator allows the test service', async () => {
    config.ftnTestProvider = true;
    expect((await signIn({ acr: TEST2 })).data).toMatchObject({ verificationLevel: 3, assurance: 'substantial' });
    expect((await signIn({ acr: TEST3 })).data).toMatchObject({ assurance: 'high' });
    expect(await last()).toMatchObject({ acr: TEST3 });
    expect(await signIn({ acr: 'http://ftn.ficora.fi/2017/loatest1' })).toMatchObject({ status: 400, code: 'IDENTITY_LEVEL_TOO_LOW' });
  });

  it('use kept: a real level and an answer without one never need the setting', async () => {
    expect((await signIn({ acr: 'http://ftn.ficora.fi/2017/loa3' })).data).toMatchObject({ assurance: 'high' });
    expect((await signIn()).data).toMatchObject({ assurance: 'substantial' });
  });

  it('the setting is off by default and takes true or false', () => {
    expect(loadConfig().config.ftnTestProvider).toBe(false);
    const row = CONFIG_FIELDS.find(f => f.dotPath === 'eudiw.ftn_test_provider')!;
    expect(row.validate(true)).toBe(true);
    expect(row.validate('yes')).toBe(false);
  });
});

describe('the setting', () => {
  it('is empty by default and takes provider addresses with one of the three levels', () => {
    expect(loadConfig().config.ftnProviderLevels).toBe('');
    for (const ok of ['', `${BANK}=substantial`, `${BANK}/oidc=high, https://other.example=low`]) expect(field().validate(ok)).toBe(true);
    for (const wrong of [BANK, `${BANK}=strong`, 'bank=high', `${BANK}=high,,`, `${BANK}=high, ${BANK}/=low`, 3]) expect(field().validate(wrong)).toBe(false);
  });
});
