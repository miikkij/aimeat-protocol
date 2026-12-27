/**
 * @file test/unit/identity-proof.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose bank or wallet identity an account gets (security review portion 44).
 *
 *   F-ec85c03218: a round was written to the account that opened it, whoever finished it at the bank or in
 *   a wallet. F-4952abbb62: every answer of the bank counted as a substantial identification.
 *   F-6f5e6dafa4: the plain hash of the identity code was stored and returned. Coherence C12: an identity
 *   the operator took away was still given to a firm. The credential lead: it did not say what was verified.
 *
 *   The router is the real one on a real SQLite storage; the bank's token exchange and the wallet's
 *   presentation check are stubbed, because neither can be completed without an outside party.
 * @usage cd aimeat && pnpm exec vitest run test/unit/identity-proof.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { verificationRouter } from '../../src/routes/verification.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { GHIIRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createVcIssuerService } from '../../src/services/credentials/vc-issuer.js';
import { latestStrongVerification, readVerificationHistory, recordVerification } from '../../src/services/account/verification-history.js';
import { readVerifiedName, recordVerifiedName } from '../../src/services/account-facts/verified-name.js';
import { kycMine } from '../../src/services/kyc/overview.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { memoryPages } from '../../src/services/owner-export/account-sections.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';

const NODE = 'node-id';
const PID = '131052-308T';
const CAROL = { given_name: 'Carol Maria', family_name: 'Laine', birthdate: '1952-10-13', pid: PID };

let storage: Storage;
let server: Server;
let base = '';
let claims: Record<string, unknown> = {};
let wallet: Record<string, unknown> = {};
let round = 0;
const config = {
  nodeId: NODE, baseUrl: 'http://node.example', ftnEnabled: true, eudiwEnabled: true, nonceTtlSeconds: 600, nationalEidPidClaim: 'pid',
  ftnProviderUrl: 'https://bank.example', eudiwClientId: 'v', vcIssuerDid: '',
} as unknown as AimeatConfig;

async function account(name: string, createdAt = '2026-01-01T00:00:00.000Z'): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt } as never);
  await storage.createGHII({
    ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0,
    totpEnabled: false, createdAt, updatedAt: createdAt,
  } as unknown as GHIIRecord);
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  claims = { ...CAROL };
  wallet = { given_name: 'Carol', family_name: 'Laine', age_over_18: true };
  await account('carol');
  await account('dave');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-user'];
    if (typeof who === 'string') req.auth = { sub: who, owner: who, roles: ['owner'], scopes: [] } as never;
    next();
  });
  app.use(verificationRouter(
    config, storage,
    {
      generateAuthorizationRequest: () => ({ nonce: 'wn' }),
      verifyPresentation: async () => ({ valid: true, issuer: 'https://pid.example', attributes: wallet }),
    } as never,
    createVcIssuerService(config), {} as never,
    {
      initialized: true,
      createAuthRequest: () => ({ authorizationUrl: 'https://bank.example/auth', state: `st-${++round}`, nonce: 'n' }),
      exchangeCode: async () => ({ valid: true, claims }),
    } as never,
  ));
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterEach(async () => { await new Promise<void>((r) => server.close(() => r())); });

type Body = { ok?: boolean; data?: Record<string, any>; error?: { code?: string }; redirect_uri?: string };

/** The account holder opens a round: on a page of this node, or from a program without a browser. */
async function open(who: string, opts: { page?: boolean; returnTo?: string } = {}): Promise<{ state: string; cookie: string }> {
  const res = await fetch(`${base}/v1/ghii/verify/ftn/authorize${opts.returnTo ? `?return_to=${encodeURIComponent(opts.returnTo)}` : ''}`, {
    headers: { 'x-test-user': who, ...(opts.page === false ? {} : { 'sec-fetch-site': 'same-origin' }) },
  });
  const body = await res.json() as Body;
  expect(res.status).toBe(200);
  return { state: String(body.data!.state), cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
}

/** The bank sends a browser back; `cookie` is what that browser holds. */
async function back(state: string, cookie = '', accept = 'text/html'): Promise<{ status: number; to: string; body: Body | null }> {
  const res = await fetch(`${base}/v1/ghii/verify/ftn/callback?code=c&state=${state}`, {
    redirect: 'manual', headers: { accept, ...(cookie ? { cookie } : {}) },
  });
  return { status: res.status, to: res.headers.get('location') ?? '', body: res.status === 302 ? null : await res.json() as Body };
}

async function finish(who: string, code: string): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}/v1/ghii/verify/finish`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': who }, body: JSON.stringify({ code }),
  });
  return { status: res.status, body: await res.json() as Body };
}

const level = async (who: string): Promise<number> => (await storage.getGHII(`${who}@${NODE}`))!.verificationLevel;
const codeIn = (url: string): string => new URL(url).searchParams.get('finish') ?? '';

describe('a bank round belongs to the browser and the account that opened it', () => {
  it('writes nothing to the account that sent the address when somebody else signs in at the bank', async () => {
    const { state } = await open('dave');
    // Carol got the bank's address from dave and signs in with her own bank identity.
    const at = await back(state);
    expect(await level('dave')).toBe(0);
    expect(await readVerifiedName(storage, `dave@${NODE}`)).toBeNull();
    expect(at.status).toBe(302);
    const code = codeIn(at.to);
    expect(code).not.toBe('');
    // Her page sends the code signed in as herself: another account's check, and nothing is saved anywhere.
    const hers = await finish('carol', code);
    expect(hers.status).toBe(403);
    expect(hers.body.error?.code).toBe('IDENTITY_CHECK_OTHER_ACCOUNT');
    expect([await level('dave'), await level('carol')]).toEqual([0, 0]);
    expect(await readVerificationHistory(storage, `dave@${NODE}`)).toEqual([]);
  });

  it('writes at once in the browser that opened it, and goes back to the identify link', async () => {
    const returnTo = `/v1/profile?tab=identify&token=${'t'.repeat(32)}`;
    const { state, cookie } = await open('carol', { returnTo });
    expect(cookie).not.toBe('');
    const at = await back(state, cookie);
    expect(at.to).toBe(`http://node.example${returnTo}`);
    expect(await level('carol')).toBe(3);
    expect((await readVerifiedName(storage, `carol@${NODE}`))?.name).toBe('Carol Maria Laine');
    expect((await back(state, cookie)).body?.error?.code).toBe('INVALID_STATE');
  });

  it('still works for the same person on another device: the account saves it once', async () => {
    const returnTo = `/v1/profile?tab=identify&token=${'t'.repeat(32)}`;
    const { state } = await open('carol', { returnTo });
    const at = await back(state);
    expect(at.to.startsWith(`http://node.example${returnTo}&finish=`)).toBe(true);
    const done = await finish('carol', codeIn(at.to));
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ verificationLevel: 3, verificationMethod: 'ftn', name: 'Carol Maria Laine', returnTo });
    expect(await level('carol')).toBe(3);
    expect((await finish('carol', codeIn(at.to))).body.error?.code).toBe('IDENTITY_CHECK_NOT_FOUND');
    expect(await readVerificationHistory(storage, `carol@${NODE}`)).toHaveLength(1);
  });

  it('is finished with a code when a program opened it', async () => {
    const { state, cookie } = await open('carol', { page: false });
    expect(cookie).toBe('');
    const at = await back(state, '', 'application/json');
    expect(at.body?.data).toMatchObject({ status: 'pending', verificationMethod: 'ftn' });
    expect(await level('carol')).toBe(0);
    expect((await finish('carol', at.body!.data!.code)).status).toBe(200);
    expect(await level('carol')).toBe(3);
  });

  it('goes to no new account that took the name of the one that opened it', async () => {
    const { state, cookie } = await open('carol');
    await storage.updateGHII(`carol@${NODE}`, { createdAt: new Date(Date.now() + 5000).toISOString() });
    const at = await back(state, cookie);
    expect(at.body?.error?.code).toBe('NOT_FOUND');
    expect(await level('carol')).toBe(0);
  });
});

describe('a wallet that answers without a session of this node', () => {
  async function present(): Promise<Body> {
    await storage.createVerificationNonce({
      id: 'w', owner: 'dave', type: 'eudiw', state: 'wst', nonce: 'wn', redirectUri: '',
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const res = await fetch(`${base}/v1/ghii/verify/eudiw/callback`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vp_token: 'vp', state: 'wst' }),
    });
    expect(res.status).toBe(200);
    return await res.json() as Body;
  }

  it('gives nobody\'s identity to the account that opened the round', async () => {
    const answer = await present();
    expect(await level('dave')).toBe(0);
    const code = codeIn(answer.redirect_uri!);
    expect((await finish('carol', code)).status).toBe(403);
    expect(await level('dave')).toBe(0);
  });

  it('is saved when the account that opened the round sends the code', async () => {
    const answer = await present();
    const done = await finish('dave', codeIn(answer.redirect_uri!));
    expect(done.body.data).toMatchObject({ verificationMethod: 'eudiw', assurance: 'high' });
    expect(await level('dave')).toBe(3);
  });
});

describe('the level is what the bank said', () => {
  const verified = async (over: Record<string, unknown>) => {
    claims = over;
    const { state, cookie } = await open('carol');
    return back(state, cookie, 'application/json');
  };

  it('refuses a low one and writes nothing', async () => {
    const at = await verified({ ...CAROL, acr: 'http://eidas.europa.eu/LoA/low' });
    expect(at.body?.error?.code).toBe('IDENTITY_LEVEL_TOO_LOW');
    expect(await level('carol')).toBe(0);
  });

  it('refuses an answer that names nobody', async () => {
    const at = await verified({ birthdate: '1952-10-13' });
    expect(at.body?.error?.code).toBe('IDENTITY_NOT_STATED');
    expect(await level('carol')).toBe(0);
  });

  it('records a high one as high, and one that is not stated as the floor of a bank sign-in', async () => {
    await verified({ ...CAROL, acr: 'http://ftn.ficora.fi/2017/loa3' });
    expect((await verified({ ...CAROL })).body?.data).toMatchObject({ verificationLevel: 3, ftnVerified: true, assurance: 'substantial' });
    const mine = await kycMine({ storage, config }, callerFromAuth({ sub: 'carol', owner: 'carol', roles: ['owner'], scopes: [] }, NODE, storage));
    expect(mine.verifications.map(v => v.eidasLevel)).toEqual(['high', 'substantial']);
    expect((mine.verifications[0] as { acr?: string }).acr).toBe('http://ftn.ficora.fi/2017/loa3');
  });
});

describe('the identity code cannot be read from what is stored', () => {
  const plain = createHash('sha256').update(PID).digest('hex');

  it('stores a keyed value, the same for the same person, and no answer gives it', async () => {
    for (let i = 0; i < 2; i++) { const { state, cookie } = await open('carol'); await back(state, cookie); }
    const history = await readVerificationHistory(storage, `carol@${NODE}`);
    expect(history).toHaveLength(2);
    expect(history[0].credentialHash).toBeTruthy();
    expect(history[0].credentialHash).not.toContain(plain);
    expect(history[1].credentialHash).toBe(history[0].credentialHash);
    expect((await storage.getGHII(`carol@${NODE}`))!.verificationCredentialHash).toBe(history[0].credentialHash);

    const mine = await kycMine({ storage, config }, callerFromAuth({ sub: 'carol', owner: 'carol', roles: ['owner'], scopes: [] }, NODE, storage));
    expect(mine.verifications).toHaveLength(2);
    expect(JSON.stringify(mine)).not.toContain('credentialHash');
    const reader = { show: async (records: unknown[]) => records } as never;
    const out = [];
    for await (const r of memoryPages(storage, reader, serviceNamespaceOf(`carol@${NODE}`), () => {})) out.push(r);
    expect(JSON.stringify(out)).toContain('https://bank.example');
    expect(JSON.stringify(out)).not.toContain('credentialHash');
  });

  it('turns the old plain values into the same keyed ones at start, once', async () => {
    const { rekeyIdentityHashesOnce } = await import('../../src/services/account/identity-proof.js');
    await storage.updateGHII(`carol@${NODE}`, { verificationCredentialHash: plain });
    await recordVerification(storage, `carol@${NODE}`, { level: 3, method: 'ftn', credentialHash: plain, attributes: ['pid'] });
    await recordVerification(storage, `carol@${NODE}`, { level: 1, method: 'email' });
    expect(await rekeyIdentityHashesOnce(storage, config)).toBe(2);
    expect(await rekeyIdentityHashesOnce(storage, config)).toBeNull();
    const { state, cookie } = await open('carol');
    await back(state, cookie);
    const history = await readVerificationHistory(storage, `carol@${NODE}`);
    expect(history.map(h => h.method)).toEqual(['ftn', 'email', 'ftn']);
    expect(history[0].credentialHash).toBe(history[2].credentialHash);
    expect(history[0].attributes).toEqual(['pid']);
  });
});

describe('what an operator took back', () => {
  it('is no identity any more, until the person verifies again', async () => {
    const ghii = `carol@${NODE}`;
    await recordVerification(storage, ghii, { level: 3, method: 'ftn' });
    await recordVerifiedName(storage, ghii, 'Eve Other', 'ftn');
    await recordVerification(storage, ghii, { level: 0, method: 'operator', by: `op@${NODE}` });
    expect(await latestStrongVerification(storage, ghii)).toBeNull();
    expect(await readVerifiedName(storage, ghii)).toBeNull();
    const { state, cookie } = await open('carol');
    await back(state, cookie);
    expect((await latestStrongVerification(storage, ghii))?.method).toBe('ftn');
    expect((await readVerifiedName(storage, ghii))?.name).toBe('Carol Maria Laine');
    expect(await readVerificationHistory(storage, ghii)).toHaveLength(3);
  });

  it('keeps both of two verifications recorded at the same moment', async () => {
    const ghii = `carol@${NODE}`;
    await Promise.all([recordVerification(storage, ghii, { level: 3, method: 'ftn' }), recordVerification(storage, ghii, { level: 3, method: 'eudiw' })]);
    expect((await readVerificationHistory(storage, ghii)).map(e => e.method).sort()).toEqual(['eudiw', 'ftn']);
  });
});

describe('the credential says what was verified', () => {
  const subject = async (): Promise<Record<string, unknown>> => {
    const res = await fetch(`${base}/v1/ghii/carol@${NODE}/credential`, { headers: { 'x-test-user': 'carol' } });
    return (await res.json() as Body).data!.credential.credentialSubject;
  };

  it('tells a proven display name from one the person wrote', async () => {
    const { state, cookie } = await open('carol');
    await back(state, cookie);
    const free = await subject();
    expect(free).toMatchObject({ displayName: 'carol', verificationLevel: 3, displayNameVerified: false, identityCheckMethod: 'ftn', identityAssurance: 'substantial' });
    // The credential never tells the person's real name when they show another one.
    expect(JSON.stringify(free)).not.toContain('Laine');
    await storage.updateGHII(`carol@${NODE}`, { displayName: 'Carol Laine' });
    expect(await subject()).toMatchObject({ displayName: 'Carol Laine', displayNameVerified: true });
  });

  it('claims no identification for an account without one', async () => {
    const s = await subject();
    expect(s).toMatchObject({ verificationLevel: 0, displayNameVerified: false });
    expect(s).not.toHaveProperty('identityCheckMethod');
  });
});
