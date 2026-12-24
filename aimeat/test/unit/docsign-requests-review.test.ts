/**
 * @file docsign-requests-review.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Signing requests under other people's acts (security review portion 51), over a real
 *   SQLite storage in memory: who signed a document stays findable whatever other accounts create
 *   (F-0da93daa62) and without the signer's personal number (F-94bd29670d); a signature and a
 *   cancellation written by two processes at once (F-1d7874b712); a company's rule when it is signed
 *   (F-355c2a178c); a mailed link that works whatever wrong links were tried (F-a574ef2cdb); the
 *   number of open requests (F-a04381efb3); and what a deleted request takes with it (C6).
 * @version-history
 *   v1.1.0 — 2026-12-23 — A request cancelled while its signature was being listed.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { sha256Hex } from '../../src/services/docsign/statement.js';
import {
  createRequest, signRequest, cancelRequest, deleteRequest, getRequest, listRequests, lookupWithNodeKey, publicView,
  recordWalletSignature, noteWalletAttempt, type DocSignRecord, type WalletEvidence,
} from '../../src/services/docsign/records.js';
import { createAcceptanceRequest, openSigningLink, signByLink } from '../../src/services/docsign/email-link.js';

const NODE = 'node-ds51';
const NS = 'sys:docsign';
const id = (name: string) => `${name}@${NODE}`;
const [ALICE, BOB, ERIN] = [id('alice'), id('bob'), id('erin')];
const SHA = sha256Hex('a public contract');

let storage: Storage;
let config: AimeatConfig;
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] }, NODE, storage);
const ctx = () => ({ storage, config });
const doc = (sha = SHA) => ({ sha256: sha, name: 'contract.pdf', size: 10 });
const signed = async (who: string, sha = SHA): Promise<DocSignRecord> => {
  const r = await createRequest(ctx(), as(who), { title: `by ${who}`, document: doc(sha), parties: [id(who)] });
  return signRequest(ctx(), as(who), r.id, { method: 'session' });
};
const stored = async (rid: string) => (await storage.getMemory(NS, `docsign.req.${rid}`))?.value as DocSignRecord | undefined;

/** The storage as one process sees it when another process writes `key` just before this one's write. */
function besideAnother(key: string, other: () => Promise<void>): Storage {
  let pending = true;
  const first = async () => { if (pending) { pending = false; await other(); } };
  return new Proxy(storage, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== 'function') return value;
      if (prop !== 'setMemory' && prop !== 'setMemoryIfVersion') return value.bind(target);
      return async (rec: MemoryRecord, ...rest: unknown[]) => {
        if (rec.key === key) await first();
        return (value as (...a: unknown[]) => unknown).call(target, rec, ...rest);
      };
    },
  });
}

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig({}).config, nodeId: NODE, docsignEnabled: true };
  setThisNodeId(NODE);
  const nodeKey = await generateKeyPair();
  await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  const now = '2026-01-01T00:00:00.000Z';
  for (const n of ['alice', 'bob', 'erin']) {
    await storage.createGHII({ username: n, nodeId: NODE, ghii: id(n), displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  }
});
afterEach(() => { vi.restoreAllMocks(); });

describe('who signed a document, by its hash (F-0da93daa62, F-94bd29670d)', () => {
  it('stays findable when another account signs many requests for the same document, and the answer counts them', async () => {
    const genuine = await signed('alice');
    for (let i = 0; i < 60; i++) await signed('erin');
    const found = await lookupWithNodeKey(ctx(), SHA) as Awaited<ReturnType<typeof lookupWithNodeKey>> & { total: number };
    expect(found.requests.some((r) => r.id === genuine.id)).toBe(true);
    expect(found.requests.length).toBe(50);
    expect(found.total).toBe(61);
  });

  it('stays findable when another account only creates requests for it', async () => {
    const genuine = await signed('alice');
    for (let i = 0; i < 60; i++) await createRequest(ctx(), as('erin'), { title: 'x', document: doc(), parties: [ERIN] });
    const found = await lookupWithNodeKey(ctx(), SHA) as Awaited<ReturnType<typeof lookupWithNodeKey>> & { total: number };
    expect(found.requests.map((r) => r.id)).toEqual([genuine.id]);
    expect(found.total).toBe(1);
  });

  it('a request signed before the signed index existed is found through the old index', async () => {
    const genuine = await signed('alice');
    const others: string[] = [];
    for (let i = 0; i < 55; i++) others.push((await createRequest(ctx(), as('erin'), { title: 'x', document: doc(), parties: [ERIN] })).id);
    const now = new Date().toISOString();
    await storage.setMemory({ key: `docsign.hash.${SHA}`, ownerGaii: NS, value: { ids: [...others.reverse(), genuine.id] }, visibility: 'private', tags: [], ttlHours: null, version: 99, createdAt: now, updatedAt: now });
    await storage.deleteMemory(NS, `docsign.signed.${SHA}`);
    expect((await lookupWithNodeKey(ctx(), SHA)).requests.map((r) => r.id)).toEqual([genuine.id]);
  });

  it('leaves out unsigned and cancelled requests, and a cancelled one is no longer counted', async () => {
    const r = await createRequest(ctx(), as('alice'), { title: 'two', document: doc(), parties: [ALICE, BOB] });
    expect((await lookupWithNodeKey(ctx(), SHA)).requests).toEqual([]);
    await signRequest(ctx(), as('alice'), r.id, { method: 'session' });
    expect((await lookupWithNodeKey(ctx(), SHA)).requests.map((x) => x.signatures.map((s) => s.signer))).toEqual([[ALICE]]);
    await cancelRequest(ctx(), as('alice'), r.id);
    expect(await lookupWithNodeKey(ctx(), SHA)).toMatchObject({ requests: [], total: 0 });
  });

  it('a request cancelled while its signature was being listed is neither shown nor counted, and the signed one beside it is', async () => {
    const other = await signed('bob');
    const r = await createRequest(ctx(), as('alice'), { title: 'x', document: doc(), parties: [ALICE, BOB] });
    // The other process cancels between the signature and the write that lists it.
    const beside = { storage: besideAnother(`docsign.signed.${SHA}`, async () => { await cancelRequest(ctx(), as('alice'), r.id); }), config };
    await signRequest(beside, as('alice'), r.id, { method: 'session' });
    expect((await stored(r.id))?.state).toBe('cancelled');
    const index = (await storage.getMemory(NS, `docsign.signed.${SHA}`))!.value as { ids: string[] };
    expect(index.ids, 'the list holds the signed request only').toEqual([other.id]);
    const found = await lookupWithNodeKey(ctx(), SHA);
    expect(found.requests.map((x) => x.id)).toEqual([other.id]);
    expect(found.total).toBe(1);
  });

  it('an entry left from before of a request that is not signed any more is not counted, and goes from the list', async () => {
    const kept = await signed('bob');
    const r = await signed('alice');
    const key = `docsign.signed.${SHA}`;
    await storage.setMemory({ ...(await storage.getMemory(NS, `docsign.req.${r.id}`))!, value: { ...r, state: 'cancelled' } });
    expect(await lookupWithNodeKey(ctx(), SHA)).toMatchObject({ requests: [{ id: kept.id }], total: 1 });
    expect(((await storage.getMemory(NS, key))!.value as { ids: string[] }).ids).toEqual([kept.id]);
  });

  it('gives the certificate\'s holder name and issuer without the personal number; the parties keep the whole subject', async () => {
    const r = await createRequest(ctx(), as('alice'), { title: 't', document: doc(), parties: [ALICE] });
    const subject = 'C=FI, serialNumber=PNOFI-010190-123A, SN=EXAMPLE, G=ALICE, CN=EXAMPLE ALICE 010190-123A';
    const wallet = {
      protocol: 'eudi-rqes-document-retrieval/1', clientId: 'n', signatureQualifier: 'eu_eidas_qes',
      input: { sha256: SHA, size: 10 }, signed: { sha256: 'b'.repeat(64), size: 20, owner: ALICE, key: 'docsign/x/s.pdf' },
      certificate: { subject, issuer: 'Trusted CA', serialNumber: '01', sha256: null },
      validation: { verdict: 'valid', level: 'qualified', reasons: [], trustSource: 'eu-trusted-list', test: false }, nameMatches: true,
    } as WalletEvidence;
    const rec = await recordWalletSignature(ctx(), r.id, ALICE, SHA, wallet, 's.pdf');
    const shown = (await publicView(ctx(), rec)).signatures[0]!.certificate!;
    expect(shown.subject).toContain('EXAMPLE ALICE');
    expect(shown.issuer).toBe('Trusted CA');
    expect(JSON.stringify(shown)).not.toContain('123A');
    expect(shown.subject).not.toContain('serialNumber');
    expect((await getRequest(ctx(), as('alice'), r.id)).signatures[ALICE]!.statement.certificate!.subject).toBe(subject);
    // The signed PDF's own hash finds the request too.
    expect((await lookupWithNodeKey(ctx(), 'b'.repeat(64))).requests.map((x) => x.id)).toEqual([r.id]);
  });
});

describe('a person\'s own list of requests (F-0da93daa62)', () => {
  it('keeps their requests when another account names them as a party of many', async () => {
    const mine = await createRequest(ctx(), as('alice'), { title: 'mine', document: doc(), parties: [ALICE] });
    const tag = (ghii: string) => sha256Hex(ghii).slice(0, 16);
    const key = `docsign.party.${sha256Hex(ALICE).slice(0, 40)}`;
    const others = Array.from({ length: 1999 }, () => `ds-${randomUUID()}`);
    const now = new Date().toISOString();
    await storage.setMemory({
      key, ownerGaii: NS, value: { ids: [...others, mine.id], by: { ...Object.fromEntries(others.map((x) => [x, tag(ERIN)])), [mine.id]: tag(ALICE) } },
      visibility: 'private', tags: [], ttlHours: null, version: 50, createdAt: now, updatedAt: now,
    });
    const newest = await createRequest(ctx(), as('erin'), { title: 'one more', document: doc(), parties: [ERIN, ALICE] });
    const ids = (await listRequests(ctx(), as('alice'))).map((r) => r.id);
    expect(ids).toContain(mine.id);
    expect(ids).toContain(newest.id);
  });
});

describe('two processes writing one request (F-1d7874b712)', () => {
  it('a signature written beside a cancellation is refused, and the cancellation stays', async () => {
    const r = await createRequest(ctx(), as('alice'), { title: 't', document: doc(), parties: [ALICE, BOB] });
    const key = `docsign.req.${r.id}`;
    const beside = besideAnother(key, async () => {
      const rec = (await storage.getMemory(NS, key))!;
      await storage.setMemory({ ...rec, value: { ...(rec.value as DocSignRecord), state: 'cancelled', cancelledAt: new Date().toISOString() }, version: rec.version + 1 });
    });
    await expect(signRequest({ storage: beside, config }, as('alice'), r.id, { method: 'session' })).rejects.toMatchObject({ code: 'NOT_OPEN' });
    expect(await stored(r.id)).toMatchObject({ state: 'cancelled', signatures: {} });
  });

  it('two parties signing at the same moment are both in the request, and it is complete', async () => {
    const r = await createRequest(ctx(), as('alice'), { title: 't', document: doc(), parties: [ALICE, BOB] });
    const beside = besideAnother(`docsign.req.${r.id}`, async () => { await signRequest(ctx(), as('bob'), r.id, { method: 'session' }); });
    // Bob signs in the other process between alice's read and her write.
    const done = await Promise.race([
      signRequest({ storage: beside, config }, as('alice'), r.id, { method: 'session' }),
      new Promise<never>((_, no) => setTimeout(() => no(new Error('the second signature waits for the first')), 5000)),
    ]);
    expect(done.state).toBe('complete');
    expect(Object.keys((await stored(r.id))!.signatures).sort()).toEqual([ALICE, BOB]);
  });

  it('a request someone signs while its creator deletes it stays', async () => {
    const r = await createRequest(ctx(), as('alice'), { title: 't', document: doc(), parties: [ALICE, BOB] });
    const key = `docsign.req.${r.id}`;
    const withBob = await (async () => {
      const copy = await createRequest(ctx(), as('alice'), { title: 't', document: doc(), parties: [ALICE, BOB] });
      return (await signRequest(ctx(), as('bob'), copy.id, { method: 'session' })).signatures;
    })();
    let wrote = false;
    const beside = new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        if (prop !== 'getMemory') return value.bind(target);
        return async (ns: string, k: string) => {
          const rec = await target.getMemory(ns, k);
          if (k === key && rec && !wrote) {
            wrote = true;
            await target.setMemory({ ...rec, value: { ...(rec.value as DocSignRecord), signatures: withBob }, version: rec.version + 1 });
          }
          return rec;
        };
      },
    });
    await expect(deleteRequest({ storage: beside, config }, as('alice'), r.id)).rejects.toMatchObject({ code: 'HAS_SIGNATURES' });
    expect(Object.keys((await stored(r.id))!.signatures)).toEqual([BOB]);
  });
});

describe('a company\'s rule at the signature (F-355c2a178c)', () => {
  let list: { account: string; rule: 'alone' | 'together' }[];
  beforeEach(() => {
    vi.spyOn(storage, 'getCompany').mockImplementation(async () => ({ id: 'co-1', name: 'Example Ltd', businessId: null, ownerGhii: ALICE }) as never);
    vi.spyOn(storage, 'getCompanyVerification').mockImplementation(async () => ({ verification: null, signatories: { list } }) as never);
  });
  const forCompany = (signers: string[]) => createRequest(ctx(), as('alice'), { title: 'c', document: doc(), parties: [ALICE, BOB], company: { id: 'co-1', signers } });

  it('refuses the signature of a person who no longer signs alone and has no second signatory', async () => {
    list = [{ account: ALICE, rule: 'alone' }];
    const r = await forCompany([ALICE]);
    list = [{ account: ALICE, rule: 'together' }, { account: ERIN, rule: 'together' }];
    await expect(signRequest(ctx(), as('alice'), r.id, { method: 'session' })).rejects.toMatchObject({ code: 'TWO_SIGNATORIES_NEEDED', status: 409 });
    expect((await stored(r.id))!.signatures).toEqual({});
    // Bob signs for himself in the same request, so the company's rule is not asked of him.
    await expect(signRequest(ctx(), as('bob'), r.id, { method: 'session' })).resolves.toMatchObject({ state: 'open' });
  });

  it('two who sign together both sign, also when the first leaves the list after signing', async () => {
    list = [{ account: ALICE, rule: 'together' }, { account: BOB, rule: 'together' }];
    const r = await forCompany([ALICE, BOB]);
    await signRequest(ctx(), as('alice'), r.id, { method: 'session' });
    list = [{ account: BOB, rule: 'together' }];
    const done = await signRequest(ctx(), as('bob'), r.id, { method: 'session' });
    expect(done.state).toBe('complete');
    expect(done.signatures[BOB]!.statement.forCompany?.name).toBe('Example Ltd');
  });
});

describe('a mailed signing link (F-a574ef2cdb)', () => {
  it('opens for the person who has it, whatever wrong links others tried on the same request', async () => {
    const { request, token } = await createAcceptanceRequest(ctx(), ALICE, {
      title: 'Offer', document: doc(), email: 'carol@example.com', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), subject: { kind: 'quote', id: 'q1' },
    });
    for (let i = 0; i < 12; i++) await openSigningLink(ctx(), request.id, `wrong-${i}`, `10.0.0.${i % 3}`);
    const wrong = await openSigningLink(ctx(), request.id, 'wrong-again', '10.0.0.9');
    expect(wrong).toMatchObject({ ok: false, status: 429, code: 'TOO_MANY_TRIES' });
    const right = await openSigningLink(ctx(), request.id, token, '10.0.0.1');
    expect(right.ok).toBe(true);
    if (right.ok) expect((await signByLink(ctx(), right.link)).state).toBe('complete');
    expect(await openSigningLink(ctx(), request.id, token, '10.0.0.77')).toMatchObject({ ok: false, status: 404, code: 'LINK_NOT_VALID' });
  });
});

describe('open requests per person (F-a04381efb3)', () => {
  const make = (who = 'alice') => createRequest(ctx(), as(who), { title: 't', document: doc(), parties: [id(who)] });

  it('stops at the operator\'s number and says so; a closed request gives its place back, another person is not affected', async () => {
    (config as AimeatConfig & { docsignMaxOpenRequests: number }).docsignMaxOpenRequests = 3;
    const made = [await make(), await make(), await make()];
    await expect(make()).rejects.toMatchObject({ code: 'TOO_MANY_OPEN_REQUESTS', status: 429 });
    expect((await listRequests(ctx(), as('alice'))).length).toBe(3);
    await make('bob');
    await signRequest(ctx(), as('alice'), made[0]!.id, { method: 'session' });
    await cancelRequest(ctx(), as('alice'), made[1]!.id);
    await deleteRequest(ctx(), as('alice'), made[2]!.id);
    for (let i = 0; i < 3; i++) await make();
    await expect(make()).rejects.toMatchObject({ code: 'TOO_MANY_OPEN_REQUESTS' });
  });

  it('0 is no limit', async () => {
    (config as AimeatConfig & { docsignMaxOpenRequests: number }).docsignMaxOpenRequests = 0;
    for (let i = 0; i < 5; i++) await make();
    expect((await listRequests(ctx(), as('alice'))).length).toBe(5);
  });
});

describe('a deleted request (C6)', () => {
  it('takes every refused PDF the node kept for it, and no other file', async () => {
    const r = await createRequest(ctx(), as('alice'), { title: 't', document: doc(), parties: [ALICE] });
    const put = (key: string) => writeStorageFile({ storage, config }, ALICE, { key, data: Buffer.from('%PDF-1.4 x'), mimeType: 'application/pdf', visibility: 'private' });
    for (const n of ['aaaaaaaa', 'bbbbbbbb']) {
      const key = `docsign/${r.id}/rejected-${n}.pdf`;
      expect((await put(key)).ok).toBe(true);
      await noteWalletAttempt(ctx(), r.id, { at: new Date().toISOString(), signer: ALICE, code: 'SIGNER_NOT_TRUSTED', message: 'm', rejectedKey: key });
    }
    await put('docsign/own-file.pdf');
    expect(await deleteRequest(ctx(), as('alice'), r.id)).toEqual({ id: r.id, files_removed: 2 });
    expect((await storage.listStorageFiles(ALICE)).map((f) => f.key)).toEqual(['docsign/own-file.pdf']);
    await expect(getRequest(ctx(), as('alice'), r.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
