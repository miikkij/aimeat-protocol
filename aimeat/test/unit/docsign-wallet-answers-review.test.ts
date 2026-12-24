/**
 * @file docsign-wallet-answers-review.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node does with a wallet's answer (security review portion 51), the test
 *   playing the wallet over a real SQLite storage in memory: a returned PDF that holds more than the
 *   signature (F-cd140caf91), the same answer posted twice at once (F-ea11a48833), one person's many
 *   open sessions (F-8bda002788), the names in a refusal (F-2cf221dc9d), the label of the document on
 *   the PDFs the node keeps (C2), a revoked issuing authority, and an answer that arrives after the
 *   erasure of the signer's account. Each has the ordinary signature beside it.
 * @version-history
 *   v1.2.0 — 2026-12-23 — The erasure before the start's first read, and the label of a PDF not kept.
 *   v1.1.0 — 2026-12-23 — The account of the signer is erased while the person is in the wallet.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { createHash, createPrivateKey, type KeyObject } from 'node:crypto';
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
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { fileTarget, setLabel } from '../../src/services/classification/labels.js';
import { createRequest, getRequest, cancelRequest } from '../../src/services/docsign/records.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import {
  startWalletSignature, walletSessionStatus, walletRequestObject, walletSessionFor, answerWalletResponse, walletSealRefusal, walletCaveats,
} from '../../src/services/docsign/eudi.js';
import type { SignatureReport } from '../../src/services/docsign/validate.js';
import { plainPdf, appendSignature, makeCert, name, newRsa } from '../fixtures/docsign/pdf-sign.js';
import { withUpdate, stream } from '../fixtures/docsign/pdf-update.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'docsign');
const NODE = 'node-dw51';
const id = (n: string) => `${n}@${NODE}`;
const ALICE = id('alice');

let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });
const as = (n: string) => callerFromAuth({ sub: n, owner: n, roles: ['owner'], scopes: ['*'] }, NODE, storage);

let ca: { key: KeyObject; cert: Buffer; name: ReturnType<typeof name> };
let serial = 100;
beforeAll(() => {
  const text = readFileSync(join(FIX, 'wallet-ca-test.txt'), 'utf8');
  const at = text.indexOf('-----BEGIN CERTIFICATE-----');
  ca = {
    key: createPrivateKey(text.slice(0, at)), cert: Buffer.from(text.slice(at).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64'),
    name: name('AIMEAT Test Wallet QTSP CA', 'AIMEAT Test'),
  };
});
/** A wallet whose certificate names `who`. */
function walletOf(who: string) {
  const key = newRsa();
  const cert = makeCert({ subject: name(who, 'AIMEAT Test'), issuer: ca.name, publicKey: key.publicKey, signer: ca.key, ca: false, serial: serial++ });
  return (pdf: Buffer) => appendSignature(pdf, cert, key.privateKey, [ca.cert]);
}

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = {
    ...loadConfig({}).config, nodeId: NODE, baseUrl: 'http://localhost:40251', docsignEnabled: true, docsignEudiEnabled: true, docsignOnlineChecks: false,
    docsignEudiRpCredentialPath: join(FIX, 'eudi-rp-test.txt'), docsignTrustAnchorsPath: join(FIX, 'wallet-ca-anchor.txt'), docsignAppUrl: '',
  };
  setThisNodeId(NODE);
  const nodeKey = await generateKeyPair();
  await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  const now = '2026-01-01T00:00:00.000Z';
  for (const [n, shown] of [['alice', 'Alice Example'], ['bob', 'Bob Example'], ['erin', 'Erin Example']] as const) {
    await storage.createGHII({ username: n, nodeId: NODE, ghii: id(n), displayName: shown, ownerName: n, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  }
});

const PDF = plainPdf('A contract');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function request(who = 'alice', extra: string[] = []) {
  return createRequest(ctx(), as(who), { title: 'Contract', document: { sha256: sha(PDF), name: 'contract.pdf', size: PDF.length }, parties: [id(who), ...extra.map(id)] });
}
/** Start a wallet signature and read what a wallet learns from the request object. */
async function open(rid: string, who = 'alice') {
  const started = await startWalletSignature(ctx(), as(who), rid, { bytes: PDF, name: 'contract.pdf' });
  const session = walletSessionFor(started.session_id, { kind: 'open' });
  const { state } = decodeJwt(await walletRequestObject(ctx(), session)) as { state: string };
  const post = async (pdf: Buffer) => {
    const form = { state, documentWithSignature: JSON.stringify([pdf.toString('base64')]) };
    return answerWalletResponse(ctx(), walletSessionFor(started.session_id, { kind: 'state', form }), form);
  };
  return { sessionId: started.session_id, post, status: () => walletSessionStatus(as(who), rid, started.session_id) };
}
const files = async (who = 'alice') => (await storage.listStorageFiles(id(who))).map((f) => f.key).sort();

describe('the PDF a wallet returns', () => {
  it('is sealed when it is the document plus the signature', async () => {
    const r = await request();
    const s = await open(r.id);
    const signed = walletOf('Alice Example')(PDF);
    await s.post(signed);
    expect(s.status()).toMatchObject({ status: 'signed', error: null });
    const rec = await getRequest(ctx(), as('alice'), r.id);
    expect(rec).toMatchObject({ state: 'complete', walletDocument: { sha256: sha(signed) } });
    expect(rec.signatures[ALICE]!.wallet!.validation.test).toBe(false);
    expect(await storage.getStorageFile(ALICE, rec.walletDocument!.key)).toBeTruthy();
  });

  it('is refused when its page shows something else, although it starts with the document (F-cd140caf91)', async () => {
    const r = await request();
    const s = await open(r.id);
    const changed = withUpdate(PDF, [[4, stream('', 'BT /F1 14 Tf 72 760 Td (Another contract) Tj ET')]]);
    await expect(s.post(walletOf('Alice Example')(changed))).rejects.toMatchObject({ code: 'DOCUMENT_CHANGED', status: 422 });
    expect(s.status().status).toBe('failed');
    const rec = await getRequest(ctx(), as('alice'), r.id);
    expect(rec).toMatchObject({ state: 'open', signatures: {}, walletLastAttempt: { code: 'DOCUMENT_CHANGED' } });
  });
});

describe('the same answer posted twice at once (F-ea11a48833)', () => {
  it('answers both, seals once and keeps the signed PDF', async () => {
    const r = await request();
    const s = await open(r.id);
    const signed = walletOf('Alice Example')(PDF);
    const [a, b] = await Promise.all([s.post(signed), s.post(signed)]);
    expect(b).toEqual(a);
    expect(s.status()).toMatchObject({ status: 'signed', error: null });
    const rec = await getRequest(ctx(), as('alice'), r.id);
    expect(rec.walletLastAttempt).toBeUndefined();
    expect((await storage.getStorageFile(ALICE, rec.walletDocument!.key))?.data.equals(signed)).toBe(true);
  });

  it('a session that is closed refuses a later answer, as before', async () => {
    const r = await request();
    const s = await open(r.id);
    await s.post(walletOf('Alice Example')(PDF));
    await expect(s.post(walletOf('Alice Example')(PDF))).rejects.toMatchObject({ code: 'NOT_OPEN', status: 409 });
  });
});

describe('an answer the node could not process', () => {
  it('closes the session, and the request holds no internal text', async () => {
    const r = await request();
    const s = await open(r.id);
    const real = storage.getNodeKey.bind(storage);
    storage.getNodeKey = async () => { throw new Error('connect ECONNREFUSED db.internal:5432'); };
    await expect(s.post(walletOf('Alice Example')(PDF))).rejects.toThrow();
    storage.getNodeKey = real;
    expect(s.status().status).toBe('failed');
    const rec = await getRequest(ctx(), as('alice'), r.id);
    expect(rec.walletLastAttempt).toMatchObject({ code: 'DOCSIGN_ERROR' });
    expect(JSON.stringify(rec) + JSON.stringify(s.status())).not.toContain('db.internal');
    expect((await files()).filter((k) => k.includes('-signed-'))).toEqual([]);
  });
});

describe('open wallet sessions (F-8bda002788)', () => {
  it('one person who starts again and again leaves room for everybody else', async () => {
    const mine = await request('erin');
    let first = '';
    for (let i = 0; i < 110; i++) {
      const s = await startWalletSignature(ctx(), as('erin'), mine.id, { bytes: PDF });
      first ||= s.session_id;
    }
    const other = await request('bob');
    const s = await open(other.id, 'bob');
    await s.post(walletOf('Bob Example')(PDF));
    expect(s.status().status).toBe('signed');
    // The person's oldest session was closed for their newer ones, and a wallet that opens it is told.
    expect(() => walletSessionFor(first, { kind: 'open' })).toThrow();
  });

  it('a person keeps a few open at once', async () => {
    const r = await request();
    const three = [await open(r.id), await open(r.id), await open(r.id)];
    expect(three.map((s) => s.status().status)).toEqual(['waiting', 'waiting', 'waiting']);
  });
});

describe('a certificate that names somebody else (F-2cf221dc9d)', () => {
  it('is refused without the names for the other parties; the signer reads the whole reason', async () => {
    const r = await request('alice', ['bob']);
    const s = await open(r.id);
    const now = new Date().toISOString();
    await storage.setMemory({
      key: 'identity.verified-name.current', ownerGaii: ALICE, value: { name: 'Alicia Private', method: 'eudiw', verifiedAt: now },
      visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    await expect(s.post(walletOf('Someone Else')(PDF))).rejects.toMatchObject({ code: 'NAME_MISMATCH' });
    const seen = await getRequest(ctx(), as('bob'), r.id);
    expect(seen.walletLastAttempt).toMatchObject({ code: 'NAME_MISMATCH', signer: ALICE });
    expect(JSON.stringify(seen)).not.toMatch(/Alicia Private|Someone Else/);
    expect(s.status().error!.message).toContain('Alicia Private');
    expect(s.status().error!.message).toContain('Someone Else');
  });
});

describe('the label of the document (C2)', () => {
  it('is on the signed PDF and on a refused one the node keeps', async () => {
    config = { ...config, classificationMode: 'all' };
    expect((await writeStorageFile({ storage, config }, ALICE, { key: 'contract.pdf', data: PDF, mimeType: 'application/pdf', visibility: 'private' })).ok).toBe(true);
    await setLabel(ctx(), { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' }, fileTarget(ALICE, 'contract.pdf'), { label: 'luottamuksellinen' });
    const r = await createRequest(ctx(), as('alice'), {
      title: 'C', parties: [ALICE], document: { sha256: sha(PDF), name: 'contract.pdf', size: PDF.length, source: { owner: ALICE, key: 'contract.pdf' } },
    });
    const refused = await open(r.id);
    await expect(refused.post(walletOf('Someone Else')(PDF))).rejects.toMatchObject({ code: 'NAME_MISMATCH' });
    const s = await open(r.id);
    await s.post(walletOf('Alice Example')(PDF));
    const kept = (await files()).filter((k) => k.startsWith('docsign/'));
    expect(kept.length).toBe(2);
    for (const key of kept) {
      const t = fileTarget(ALICE, key);
      expect((await storage.getContentLabels('file', t.scope, [t.key]))[0]?.label, key).toBe('luottamuksellinen');
    }
  });
});

describe('a revoked issuing authority', () => {
  const report = (reasons: string[]) => ({
    index: 0, kind: 'signature', verdict: 'indeterminate', reasons, summary: 's', integrity: { contentIntact: true, signatureValid: true, algorithm: 'x' },
    coverage: { wholeFile: true }, trust: { source: 'operator-anchor' }, issuer: null, revocation: { status: 'good', revokedAt: null },
  }) as unknown as SignatureReport;

  it('is refused; an authority whose status is not known is sealed with the caveat', () => {
    expect(walletSealRefusal(report(['ISSUER_REVOKED']), 1)?.code).toBe('CERTIFICATE_REVOKED');
    expect(walletSealRefusal(report(['ISSUER_REVOCATION_UNKNOWN']), 1)).toBeNull();
    expect(walletCaveats(report(['ISSUER_REVOCATION_UNKNOWN'])).map((c) => c.code)).toEqual(['ISSUER_REVOCATION_UNKNOWN']);
    expect(walletCaveats(report([]))).toEqual([]);
  });
});

describe('a request cancelled while the person is in the wallet', () => {
  it('stores nothing', async () => {
    const r = await request();
    const s = await open(r.id);
    const before = await files();
    await cancelRequest(ctx(), as('alice'), r.id);
    await expect(s.post(walletOf('Alice Example')(PDF))).rejects.toMatchObject({ code: 'NOT_OPEN' });
    expect(await files()).toEqual(before);
  });
});

describe('the account of the signer is erased while the person is in the wallet', () => {
  /** Bob's request to alice, and alice's wallet session on it. */
  const asked = async () => {
    const at = '2026-01-01T00:00:00.000Z';
    for (const n of ['alice', 'bob']) await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    const r = await request('bob', ['alice']);
    return { r, s: await open(r.id, 'alice') };
  };
  const erase = async () => { expect((await eraseOwner(storage, NODE, 'alice', config)).nameReservedFor).toBeUndefined(); };
  /** Somebody else registers the freed name. */
  const nextAlice = async () => {
    const now = new Date(Date.now() + 5).toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'Alice Example', publicKey: 'pk2', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'Alice Example', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  };
  const signatures = async (rid: string) => Object.keys((await getRequest(ctx(), as('bob'), rid)).signatures);
  /** The answer in a process the erasure did not run in: it holds a session of its own, with the PDF. */
  const answerElsewhere = (sessionId: string) => {
    const session = { ...walletSessionFor(sessionId, { kind: 'open' }) };
    return (pdf: Buffer) => answerWalletResponse(ctx(), session, { state: session.state, documentWithSignature: JSON.stringify([pdf.toString('base64')]) });
  };

  it.each([['the signed document', () => walletOf('Alice Example')(PDF)], ['another PDF', () => walletOf('Alice Example')(plainPdf('Something else'))]])(
    'the wallet returns %s: the session is closed and nothing is stored', async (_what, pdf) => {
      const { r, s } = await asked();
      await erase();
      expect(await files()).toEqual([]);
      await expect(s.post(pdf())).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await files()).toEqual([]);
      expect(await signatures(r.id)).toEqual([]);
    });

  it('a session of another process is refused by the account it started with, and the request has no note', async () => {
    const { r, s } = await asked();
    const post = answerElsewhere(s.sessionId);
    await erase();
    await expect(post(walletOf('Alice Example')(plainPdf('Something else')))).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(await files()).toEqual([]);
    expect((await getRequest(ctx(), as('bob'), r.id)).walletLastAttempt).toBeUndefined();
  });

  it('the next holder of the name gets neither the file nor the signature', async () => {
    const { r, s } = await asked();
    const post = answerElsewhere(s.sessionId);
    await erase();
    await nextAlice();
    await expect(post(walletOf('Alice Example')(PDF))).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(await files()).toEqual([]);
    expect(await signatures(r.id)).toEqual([]);
  });

  it.each(['before the PDF is written', 'after the PDF is written'])('an erasure %s leaves no file and no signature', async (when) => {
    const { r, s } = await asked();
    const post = answerElsewhere(s.sessionId);
    const write = storage.createStorageFile.bind(storage);
    let written = 0;
    storage.createStorageFile = async (file) => {
      written++;
      if (when.startsWith('before')) await erase();
      const out = await write(file);
      if (when.startsWith('after')) await erase();
      return out;
    };
    await expect(post(walletOf('Alice Example')(PDF))).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(written, 'the answer got as far as the write').toBe(1);
    expect(await files()).toEqual([]);
    expect(await signatures(r.id)).toEqual([]);
  });

  it('a wallet start whose caller was checked before the erasure keeps no file and opens no session', async () => {
    for (const n of ['alice', 'bob']) await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    const r = await request('bob', ['alice']);
    const read = storage.getGHII.bind(storage);
    let ran = false;
    storage.getGHII = async (g) => { if (!ran && g === ALICE) { ran = true; await erase(); } return read(g); };
    await expect(startWalletSignature(ctx(), as('alice'), r.id, { bytes: PDF, name: 'contract.pdf' })).rejects.toMatchObject({ code: 'ACCOUNT_GONE', status: 410 });
    expect(ran).toBe(true);
    expect(await files()).toEqual([]);
    expect(await signatures(r.id)).toEqual([]);
  });

  it.each(['during the check of the PDF', 'as the PDF is written', 'after the PDF is written'])('an erasure %s leaves no classification label either', async (when) => {
    config = { ...config, classificationMode: 'all' };
    for (const n of ['alice', 'bob']) await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    const BOB = id('bob');
    expect((await writeStorageFile({ storage, config }, BOB, { key: 'contract.pdf', data: PDF, mimeType: 'application/pdf', visibility: 'private' })).ok).toBe(true);
    await setLabel(ctx(), { principal: BOB, ownerGhii: BOB, ownerName: 'bob', kind: 'human' }, fileTarget(BOB, 'contract.pdf'), { label: 'luottamuksellinen' });
    const r = await createRequest(ctx(), as('bob'), {
      title: 'C', parties: [ALICE, BOB], document: { sha256: sha(PDF), name: 'contract.pdf', size: PDF.length, source: { owner: BOB, key: 'contract.pdf' } },
    });
    const s = await open(r.id, 'alice');
    const post = answerElsewhere(s.sessionId);
    const labels = async () => (await storage.listContentLabels({ scope: ALICE, kind: 'file', limit: 100 })).map((l) => l.key);
    let ran = false;
    if (when.startsWith('during')) {
      const read = storage.getMemory.bind(storage);
      let reads = 0;
      storage.getMemory = async (o, k) => { if (k === `docsign.req.${r.id}` && ++reads === 2) { ran = true; await erase(); } return read(o, k); };
    } else {
      const write = storage.createStorageFile.bind(storage);
      storage.createStorageFile = async (file) => {
        ran = true;
        if (when.startsWith('as')) await erase();
        const out = await write(file);
        if (when.startsWith('after')) await erase();
        return out;
      };
    }
    await expect(post(walletOf('Alice Example')(PDF))).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(ran).toBe(true);
    expect(await files()).toEqual([]);
    expect(await labels()).toEqual([]);
  });

  it('use kept: the erasure of one person leaves the wallet sessions of the others open, and the next holder signs in their own session', async () => {
    const { r } = await asked();
    const bobs = await open(r.id, 'bob');
    await erase();
    await bobs.post(walletOf('Bob Example')(PDF));
    expect(await signatures(r.id)).toEqual([id('bob')]);
    expect((await files('bob')).some((k) => k.includes('-signed-'))).toBe(true);
    await nextAlice();
    vi.setSystemTime(Date.now() + 1000);
    try {
      const own = await request('alice');
      const mine = await open(own.id, 'alice');
      await mine.post(walletOf('Alice Example')(PDF));
      expect(Object.keys((await getRequest(ctx(), as('alice'), own.id)).signatures)).toEqual([ALICE]);
    } finally { vi.useRealTimers(); }
  });
});
