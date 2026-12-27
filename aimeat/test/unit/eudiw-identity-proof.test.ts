/**
 * @file eudiw-identity-proof.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a wallet credential must prove before the account reaches verification level 3
 *   (security review portion 51, F-64acf4a30d): both names, and one of the credential types the operator
 *   listed for the issuer, when a list is there. Through the public callback with real SD-JWTs, on a
 *   SQLite storage in memory; the account is read back after every answer.
 * @version-history
 *   v1.0.1 — 2026-12-24 — The account that opened the round saves the finished check, as the node asks since
 *     security review portion 44; the assertions are the same.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import * as jose from 'jose';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { createSdJwtVerifier } from '../../src/services/credentials/sd-jwt.js';
import { createEudiwService } from '../../src/services/credentials/eudiw.js';
import { readVerifiedName } from '../../src/services/account-facts/verified-name.js';
import { verificationRouter } from '../../src/routes/verification.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const ISSUER = 'https://pid-issuer.example';
const CLIENT_ID = 'aimeat-verifier-001';
const PID = 'urn:eudi:pid:1';
const LIBRARY = 'https://issuer.example/library-card';
const NODE = 'node-eu51';
const ALICE = `alice@${NODE}`;
const BOTH = { given_name: 'Alice', family_name: 'Smith' };
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40050', eudiwEnabled: true,
  eudiwClientId: CLIENT_ID, eudiwRedirectUri: '', nonceTtlSeconds: 600,
} as unknown as AimeatConfig;

let issuer: jose.GenerateKeyPairResult;
let holder: jose.GenerateKeyPairResult;
let storage: Storage;
let server: Server;
let base = '';

beforeAll(async () => {
  issuer = await jose.generateKeyPair('ES256');
  holder = await jose.generateKeyPair('ES256');
});

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  setThisNodeId(NODE);
  const now = new Date().toISOString();
  await storage.createGHII({
    username: 'alice', nodeId: NODE,ghii: ALICE, displayName: 'Alice', verificationLevel: 1, ownerName: 'alice', createdAt: now, updatedAt: now,
  } as never);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-user'];
    if (typeof who === 'string') req.auth = { sub: who, owner: who, roles: ['owner'], scopes: [] } as never;
    next();
  });
  app.use(verificationRouter(config, storage, createEudiwService(config, storage, createSdJwtVerifier()), {} as never, {} as never, null));
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterEach(() => new Promise<void>((r) => { server.close(() => r()); }));

let added = 0;
async function trust(credentialTypes?: string[]): Promise<void> {
  await storage.createTrustedIssuer({
    id: randomUUID(), name: 'PID issuer', url: ISSUER, publicKey: JSON.stringify(await jose.exportJWK(issuer.publicKey)),
    type: 'eudiw', trusted: true, addedBy: 'operator', createdAt: new Date(Date.UTC(2026, 0, 1) + (added++) * 1000).toISOString(),
    ...(credentialTypes ? { credentialTypes } : {}),
  });
}

/** Show a credential of the trusted issuer in a fresh round, as a wallet does. */
async function show(claims: Record<string, unknown>, kind: Record<string, unknown> = { vct: PID }) {
  const disclosures = Object.entries(claims).map(([key, value]) => jose.base64url.encode(JSON.stringify([randomUUID(), key, value])));
  const hash = (s: string) => createHash('sha256').update(s, 'ascii').digest('base64url');
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new jose.SignJWT({
    iss: ISSUER, iat: now, exp: now + 3600, _sd_alg: 'sha-256', cnf: { jwk: await jose.exportJWK(holder.publicKey) }, _sd: disclosures.map(hash), ...kind,
  }).setProtectedHeader({ alg: 'ES256', typ: 'vc+sd-jwt' }).sign(issuer.privateKey);
  const credential = `${[jwt, ...disclosures].join('~')}~`;
  const state = randomUUID();
  const nonce = randomUUID();
  await storage.createVerificationNonce({
    id: randomUUID(), owner: 'alice', type: 'eudiw', state, nonce, redirectUri: '', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });
  const kb = await new jose.SignJWT({ nonce, aud: CLIENT_ID, iat: now, sd_hash: hash(credential) })
    .setProtectedHeader({ alg: 'ES256', typ: 'kb+jwt' }).sign(holder.privateKey);
  const res = await fetch(`${base}/v1/ghii/verify/eudiw/callback`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vp_token: credential + kb, state }),
  });
  const body = await res.json() as { error?: { code: string; message: string }; redirect_uri?: string };
  if (body.redirect_uri) {
    // What the wallet proved waits until the account that opened the round saves it.
    const saved = await fetch(`${base}/v1/ghii/verify/finish`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': 'alice' },
      body: JSON.stringify({ code: new URL(body.redirect_uri).searchParams.get('finish') }),
    });
    expect(saved.status).toBe(200);
  }
  return { status: res.status, code: body.error?.code, message: body.error?.message ?? '' };
}
const level = async () => (await storage.getGHII(ALICE))?.verificationLevel;

describe('the names', () => {
  it('a credential with both names raises the account to level 3 and keeps the name', async () => {
    await trust();
    expect(await show(BOTH)).toEqual({ status: 200, code: undefined, message: '' });
    expect(await level()).toBe(3);
    expect((await readVerifiedName(storage, ALICE))?.name).toBe('Alice Smith');
  });

  it('a credential without one of them is refused, the answer names what is missing, and the account stays as it was', async () => {
    await trust();
    for (const [claims, missing] of [[{ given_name: 'Alice' }, 'family_name'], [{ family_name: 'Smith' }, 'given_name'], [{ member: '123' }, 'given_name'], [{ ...BOTH, family_name: ' ' }, 'family_name']] as const) {
      const r = await show(claims);
      expect(r, missing).toMatchObject({ status: 400, code: 'EUDIW_NAME_MISSING' });
      expect(r.message).toContain(missing);
    }
    expect(await level()).toBe(1);
    expect(await readVerifiedName(storage, ALICE)).toBeNull();
  });
});

describe('the credential type', () => {
  it('an issuer with no list accepts any of its credentials, as before', async () => {
    await trust();
    expect((await show(BOTH, { vct: LIBRARY })).status).toBe(200);
    expect(await level()).toBe(3);
  });

  it('an issuer with a list accepts a listed type, in either form a credential names it, and refuses the others', async () => {
    await trust([PID]);
    const other = await show(BOTH, { vct: LIBRARY });
    expect(other).toMatchObject({ status: 400, code: 'EUDIW_CREDENTIAL_TYPE' });
    expect(other.message).toContain(PID);
    expect(await show(BOTH, {})).toMatchObject({ status: 400, code: 'EUDIW_CREDENTIAL_TYPE' });
    expect(await level()).toBe(1);
    expect((await show(BOTH, { vct: PID })).status).toBe(200);
    expect(await level()).toBe(3);
    expect((await show(BOTH, { vc: { type: ['VerifiableCredential', PID] } })).status).toBe(200);
  });

  it('adding the issuer again with a list sets it, and the newest list counts', async () => {
    await trust();
    await trust([LIBRARY]);
    await trust([PID]);
    expect(await show(BOTH, { vct: LIBRARY })).toMatchObject({ status: 400, code: 'EUDIW_CREDENTIAL_TYPE' });
    expect((await show(BOTH, { vct: PID })).status).toBe(200);
  });
});
