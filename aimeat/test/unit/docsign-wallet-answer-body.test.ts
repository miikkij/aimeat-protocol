/**
 * @file docsign-wallet-answer-body.test.ts
 * @description When the node reads the form a wallet answers with (src/routes/docsign-wallet.ts): not
 *   while wallet signing is switched off, not for a session that is not open, and not while no wallet
 *   session is open at all (security review portion 66, F-25a3943c5f). The form is up to 1.5 times the
 *   largest document, so it is read last. The requests of the refused cases carry a charset the form
 *   parser refuses with 415, so a 415 says that the body was read and a 404 that it was not. A real
 *   answer to an open session is taken on each of the three addresses, as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-wallet-answer-body.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeJwt } from 'jose';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createRequest, getRequest } from '../../src/services/docsign/records.js';
import { startWalletSignature } from '../../src/services/docsign/eudi.js';
import { docsignWalletRouter } from '../../src/routes/docsign-wallet.js';
import { plainPdf, appendSignature, makeCert, name, newRsa } from '../fixtures/docsign/pdf-sign.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'docsign');
const NODE = 'node-dw66';
const ALICE = `alice@${NODE}`;
const FORM = 'application/x-www-form-urlencoded';
const UNREADABLE = `${FORM}; charset=x-none`;
const NO_SESSION = '0'.repeat(32);

let storage: Storage;
let config: AimeatConfig;
let server: Server;
let base = '';
const ctx = () => ({ storage, config });
const alice = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, NODE, storage);

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = {
    ...loadConfig({}).config, nodeId: NODE, baseUrl: 'http://localhost:40251', docsignEnabled: true, docsignEudiEnabled: true, docsignOnlineChecks: false,
    docsignEudiRpCredentialPath: join(FIX, 'eudi-rp-test.txt'), docsignTrustAnchorsPath: join(FIX, 'wallet-ca-anchor.txt'), docsignAppUrl: '',
  };
  setThisNodeId(NODE);
  const nodeKey = await generateKeyPair();
  await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  const now = '2026-01-01T00:00:00.000Z';
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'Alice Example', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  const app = express();
  app.use(docsignWalletRouter(config, storage));
  app.use((_req, res) => { res.status(404).json({ error: { code: 'NO_ROUTE' } }); });
  // The error handler of the node answers the parser's own status; so does this one.
  app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(err.status ?? 500).json({ error: { code: 'BODY_READ' } }); });
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  setThisNodeId(null);
  await new Promise((done) => { server.close(done); });
});
beforeEach(() => { config.docsignEudiEnabled = true; });

const post = async (path: string, body: string, type = FORM) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': type }, body });
  const json = (await res.json()) as { error?: { code: string }; redirect_uri?: string };
  return { status: res.status, code: json.error?.code ?? null, redirect: json.redirect_uri ?? null };
};

describe('an answer the node does not read', () => {
  for (const path of [`/v1/docsign/wallet/${NO_SESSION}/response`, '/v1/docsign/wallet/response']) {
    it(`while wallet signing is switched off: ${path}`, async () => {
      config.docsignEudiEnabled = false;
      expect(await post(path, 'state=x', UNREADABLE)).toMatchObject({ status: 404, code: 'FEATURE_DISABLED' });
    });
    it(`while no session is open: ${path}`, async () => {
      expect(await post(path, 'state=x', UNREADABLE)).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    });
  }

  it('while no session is open, on the node address, which passes on to the next route', async () => {
    expect(await post('/', 'state=x', UNREADABLE)).toMatchObject({ status: 404, code: 'NO_ROUTE' });
  });
});

describe('a real answer to an open session', () => {
  const PDF = plainPdf('A contract');
  const text = readFileSync(join(FIX, 'wallet-ca-test.txt'), 'utf8');
  const at = text.indexOf('-----BEGIN CERTIFICATE-----');
  const caCert = Buffer.from(text.slice(at).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const key = newRsa();
  const cert = makeCert({
    subject: name('Alice Example', 'AIMEAT Test'), issuer: name('AIMEAT Test Wallet QTSP CA', 'AIMEAT Test'),
    publicKey: key.publicKey, signer: createPrivateKey(text.slice(0, at)), ca: false, serial: 660,
  });
  const signed = appendSignature(PDF, cert, key.privateKey, [caCert]);

  /** Start a signature, and learn the state from the request object as a wallet does. */
  async function open() {
    const r = await createRequest(ctx(), alice(), { title: 'Contract', document: { sha256: createHash('sha256').update(PDF).digest('hex'), name: 'contract.pdf', size: PDF.length }, parties: [ALICE] });
    const started = await startWalletSignature(ctx(), alice(), r.id, { bytes: PDF, name: 'contract.pdf' });
    const res = await fetch(`${base}/v1/docsign/wallet/${started.session_id}/request`);
    expect(res.status).toBe(200);
    const { state } = decodeJwt(await res.text()) as { state: string };
    return { requestId: r.id, session: started.session_id, form: (s = state) => new URLSearchParams({ state: s, documentWithSignature: JSON.stringify([signed.toString('base64')]) }).toString() };
  }

  for (const where of ['its own address', '/v1/docsign/wallet/response', '/'] as const) {
    it(`is taken at ${where}, and the request completes`, async () => {
      const s = await open();
      const out = await post(where === 'its own address' ? `/v1/docsign/wallet/${s.session}/response` : where, s.form());
      expect(out).toMatchObject({ status: 200, code: null });
      expect(out.redirect).toContain(s.requestId);
      expect((await getRequest(ctx(), alice(), s.requestId)).state).toBe('complete');
    });
  }

  it('keeps its refusals: a wrong state 400, a session already answered 409', async () => {
    const s = await open();
    const path = `/v1/docsign/wallet/${s.session}/response`;
    expect(await post(path, s.form('wrong'))).toMatchObject({ status: 400, code: 'INVALID_STATE' });
    expect((await post(path, s.form())).status).toBe(200);
    expect(await post(path, s.form())).toMatchObject({ status: 409, code: 'NOT_OPEN' });
  });
});
