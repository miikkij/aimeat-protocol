/**
 * @file test/unit/docsign-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure does with signing requests (security review portion 51, C1;
 *   services/docsign/erasure.ts), on both storage providers:
 *   - a request the account or its agent made and nobody signed goes, with the names and addresses in
 *     it, from every index;
 *   - a request that carries a signature stays whole, and its other signer still reads and finds it;
 *   - a request somebody else made stays, whether or not the erased person was asked to sign it;
 *   - the data export carries, in `signing_requests`, what the erasure would remove;
 *   - both find the requests of an agent deleted before, whatever the lists hold, and never those of an
 *     account whose name ends with the erased one; nothing waits in the deleted-memory bin;
 *   - a request, a signature or a wallet's PDF written beside the erasure or after it does not stay.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-erasure.test.ts
 * @version-history
 *   v1.3.1 — 2026-12-26 — A company's owner names the next holder of a name before that person signs for it.
 *   v1.3.0 — 2026-12-24 — A party erased and the name registered again while the request is made.
 *   v1.2.0 — 2026-12-23 — The erasure between the check of the caller and its first read; an ecosystem
 *     app; a party erased meanwhile; the labels; the kinds of account mark.
 *   v1.1.0 — 2026-12-23 — The requests of deleted agents, the bin, and writes beside the erasure.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { ContentLabelRow } from '../../src/storage/types/content-labels.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { sha256Hex } from '../../src/services/docsign/statement.js';
import { createRequest, signRequest, cancelRequest, deleteRequest, getRequest, listRequests, lookupWithNodeKey } from '../../src/services/docsign/records.js';
import type { DocSignRecord } from '../../src/services/docsign/records.js';
import { createAcceptanceRequest, openSigningLink, signByLink } from '../../src/services/docsign/email-link.js';
import { recordSections } from '../../src/services/owner-export/internal/erased-store-records.js';
import { listKeysOf } from '../../src/services/docsign/internal/request-store.js';
import { accountMark, isSameAccount, requireAccount } from '../../src/services/docsign/internal/account-mark.js';
import { emailIdentity } from '../../src/services/docsign/email-party.js';

requirePostgresWhenAsked('docsign-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, docsignEnabled: true };
beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
});

const as = (s: Storage, name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] }, NODE, s);
const asAgent = (s: Storage, gaii: string, owner: string): CallerContext => callerFromAuth({ sub: gaii, owner, roles: ['agent'], scopes: ['*'] }, NODE, s);
const raw = (s: Storage, id: string) => s.getMemory('sys:docsign', `docsign.req.${id}`);
const doc = (text: string) => ({ sha256: sha256Hex(text), name: 'contract.pdf', size: 10 });

describe.each(names)('%s', (backend) => {
  it('the requests nobody signed go, and a signed one stays for whoever signed it', async () => {
    const s = storageOf(backend);
    const ctx = { storage: s, config };
    const p = await people(s);
    const text = `${backend} ${p.alice}`;
    const mailed = (await createAcceptanceRequest(ctx, p.aliceGhii, {
      title: 'Offer', document: doc(`${text} offer`), email: 'carol@example.com', name: 'Carol Customer',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), subject: { kind: 'quote', id: 'q1' },
    })).request;
    const byAgent = await createRequest(ctx, asAgent(s, p.star, p.alice), { title: 'draft', document: doc(`${text} draft`), parties: [p.star, p.bobGhii] });
    const signed = await createRequest(ctx, as(s, p.alice), { title: 'agreement', document: doc(text), parties: [p.aliceGhii, p.bobGhii] });
    await signRequest(ctx, as(s, p.alice), signed.id, { method: 'session' });
    await signRequest(ctx, as(s, p.bob), signed.id, { method: 'session' });
    const bobs = await createRequest(ctx, as(s, p.bob), { title: 'for alice', document: doc(`${text} bobs`), parties: [p.aliceGhii, p.bobGhii] });
    const before = (await raw(s, signed.id))!.value;

    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor, 'no step failed').toBeUndefined();
    expect(out.deletionLog).toContain('signing_requests:2,signed_requests_kept:1');

    expect(await raw(s, mailed.id), 'the offer with the customer\'s name and address').toBeNull();
    expect(await raw(s, byAgent.id), 'the request the agent made').toBeNull();
    expect((await raw(s, signed.id))!.value, 'the signed request, unchanged').toEqual(before);
    expect((await lookupWithNodeKey(ctx, sha256Hex(text))).requests.map((r) => r.id)).toEqual([signed.id]);
    expect((await getRequest(ctx, as(s, p.bob), bobs.id)).state).toBe('open');
    expect((await listRequests(ctx, as(s, p.bob))).map((r) => r.id).sort()).toEqual([signed.id, bobs.id].sort());
  });

  it('a request made by an agent that was deleted before the account goes too', async () => {
    const s = storageOf(backend);
    const ctx = { storage: s, config };
    const p = await people(s);
    const rec = await createRequest(ctx, asAgent(s, p.star, p.alice), { title: 'old draft', document: doc(`${backend} ${p.alice} old`), parties: [p.star, p.bobGhii] });
    await s.deleteAgent(p.star);
    await eraseOwner(s, NODE, p.alice, config);
    expect(await raw(s, rec.id)).toBeNull();
  });

  it('the data export carries what the account made whole and what it was asked to sign, and no link token hash', async () => {
    const s = storageOf(backend);
    const ctx = { storage: s, config };
    const p = await people(s);
    const text = `${backend} ${p.alice} export`;
    const mailed = (await createAcceptanceRequest(ctx, p.aliceGhii, {
      title: 'Offer', document: doc(`${text} offer`), email: 'carol@example.com', name: 'Carol Customer',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), subject: { kind: 'quote', id: 'q1' },
    })).request;
    const byAgent = await createRequest(ctx, asAgent(s, p.star, p.alice), { title: 'draft', document: doc(`${text} draft`), parties: [p.star, p.bobGhii] });
    const bobs = await createRequest(ctx, as(s, p.bob), { title: 'for alice', document: doc(`${text} bobs`), parties: [p.aliceGhii, p.bobGhii] });
    await signRequest(ctx, as(s, p.alice), bobs.id, { method: 'session' });
    await signRequest(ctx, as(s, p.bob), bobs.id, { method: 'session' });
    const unrelated = await createRequest(ctx, as(s, p.bob), { title: 'bob alone', document: doc(`${text} alone`), parties: [p.bobGhii] });

    const sectionOf = async (ghii: string, name: string, agents: string[]) => {
      for await (const [k, v] of recordSections({ storage: s, config }, { ghii, name, agents })) {
        if (k === 'signing_requests') return v as { made: { id: string; parties: unknown[] }[]; asked_to_sign: { id: string; signatures: Record<string, unknown> }[] };
      }
      return null;
    };
    const out = (await sectionOf(p.aliceGhii, p.alice, [p.star]))!;
    expect(out.made.map((r) => r.id).sort()).toEqual([mailed.id, byAgent.id].sort());
    expect(JSON.stringify(out.made)).toContain('carol@example.com');
    expect(out.asked_to_sign.map((r) => r.id)).toEqual([bobs.id]);
    expect(Object.keys(out.asked_to_sign[0].signatures), 'only the person\'s own signature').toEqual([p.aliceGhii]);
    expect(JSON.stringify(out)).not.toContain(unrelated.id);
    const hash = Object.values(((await raw(s, mailed.id))!.value as DocSignRecord).links!)[0].hash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(out)).not.toContain(hash);
  });

  describe('the requests are found from the requests, not from the lists', () => {
    const exported = async (s: Storage, cfg: AimeatConfig, p: { aliceGhii: string; alice: string }) => {
      for await (const [k, v] of recordSections({ storage: s, config: cfg }, { ghii: p.aliceGhii, name: p.alice, agents: [] })) {
        if (k === 'signing_requests') return v as { made: { id: string }[]; asked_to_sign: { id: string; signatures: Record<string, unknown> }[] };
      }
      return null;
    };

    it('with no limit of open requests, what a deleted agent made is in the export and goes with the account', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config: { ...config, docsignMaxOpenRequests: 0 } };
      const text = `${backend} ${p.alice} nolimit`;
      const rec = await createRequest(ctx, asAgent(s, p.star, p.alice), { title: 'draft', document: doc(text), parties: [p.star, p.bobGhii] });
      const bobs = await createRequest(ctx, as(s, p.bob), { title: 'for the agent', document: doc(`${text} bobs`), parties: [p.star, p.bobGhii] });
      await signRequest(ctx, asAgent(s, p.star, p.alice), bobs.id, { method: 'session' });
      await s.deleteAgent(p.star);
      const out = (await exported(s, ctx.config, p))!;
      expect(out.made.map((r) => r.id)).toEqual([rec.id]);
      expect(out.asked_to_sign.map((r) => [r.id, Object.keys(r.signatures)])).toEqual([[bobs.id, [p.star]]]);
      expect((await eraseOwner(s, NODE, p.alice, ctx.config)).nameReservedFor).toBeUndefined();
      expect(await raw(s, rec.id)).toBeNull();
      expect(await raw(s, bobs.id), 'the request bob made').not.toBeNull();
    });

    it('a request made before the open places were listed goes', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const rec = await createRequest({ storage: s, config }, asAgent(s, p.star, p.alice), { title: 'draft', document: doc(`${backend} ${p.alice} old`), parties: [p.star, p.bobGhii] });
      await s.deleteMemory('sys:docsign', `docsign.open.${sha256Hex(p.aliceGhii).slice(0, 40)}`);
      await s.deleteAgent(p.star);
      await eraseOwner(s, NODE, p.alice, config);
      expect(await raw(s, rec.id)).toBeNull();
    });

    it('a cancelled request of a deleted agent that gave its open place back goes', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config: { ...config, docsignMaxOpenRequests: 1 } };
      const rec = await createRequest(ctx, asAgent(s, p.star, p.alice), { title: 'draft', document: doc(`${backend} ${p.alice} c1`), parties: [p.star, p.bobGhii] });
      await cancelRequest(ctx, asAgent(s, p.star, p.alice), rec.id);
      await createRequest(ctx, as(s, p.alice), { title: 'next', document: doc(`${backend} ${p.alice} c2`), parties: [p.aliceGhii] });
      await s.deleteAgent(p.star);
      await eraseOwner(s, NODE, p.alice, ctx.config);
      expect(await raw(s, rec.id)).toBeNull();
    });

    it('nothing of them waits in the deleted-memory bin, a request the person deleted before included', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const own = await createRequest(ctx, as(s, p.alice), { title: 'deleted earlier', document: doc(`${backend} ${p.alice} b1`), parties: [p.aliceGhii] });
      await deleteRequest(ctx, as(s, p.alice), own.id);
      const open = await createRequest(ctx, as(s, p.alice), { title: 'open', document: doc(`${backend} ${p.alice} b2`), parties: [p.aliceGhii] });
      const bobs = await createRequest(ctx, as(s, p.bob), { title: 'bob deleted', document: doc(`${backend} ${p.alice} b3`), parties: [p.bobGhii, p.aliceGhii] });
      await deleteRequest(ctx, as(s, p.bob), bobs.id);
      const inBin = async () => (await s.listAllDeletedMemory({ prefix: 'docsign.req.', ownerPrefix: 'sys:docsign' })).items.map((r) => (r.value as DocSignRecord).id);
      expect(await inBin()).toContain(own.id);
      await eraseOwner(s, NODE, p.alice, config);
      const left = await inBin();
      expect(left).not.toContain(own.id);
      expect(left).not.toContain(open.id);
      expect(left, 'what bob deleted waits for its own time').toContain(bobs.id);
    });

    it('use kept: an account whose name ends with the erased one keeps its requests, and so does its export', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const longer = `m${p.alice}`;
      const at = new Date().toISOString();
      await s.createOwner({ name: longer, displayName: longer, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
      await s.createGHII({ ghii: `${longer}@${NODE}`, username: longer, nodeId: NODE, ownerName: longer, displayName: longer, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
      const theirs = await createRequest(ctx, as(s, longer), { title: `about ${p.aliceGhii}`, document: doc(`${backend} ${longer}`), parties: [`${longer}@${NODE}`] });
      expect(await exported(s, config, p)).toEqual({ made: [], asked_to_sign: [] });
      await eraseOwner(s, NODE, p.alice, config);
      expect((await getRequest(ctx, as(s, longer), theirs.id)).state).toBe('open');
      expect((await listRequests(ctx, as(s, longer))).map((r) => r.id)).toEqual([theirs.id]);
    });
  });

  describe('a write that arrives beside the erasure or after it', () => {
    /** Run `act` once, right after the storage cascade inside the erasure's transaction and before its sweep. */
    const besideCascade = (s: Storage, act: () => Promise<void>) => {
      const cascade = s.deleteOwner.bind(s);
      s.deleteOwner = async (name: string) => { const out = await cascade(name); await act(); return out; };
      return () => { delete (s as { deleteOwner?: unknown }).deleteOwner; };
    };

    it('a request stored and a wallet PDF kept beside the cascade go in the sweep after it', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const model = await createRequest(ctx, as(s, p.alice), { title: 'model', document: doc(`${backend} ${p.alice} s1`), parties: [p.aliceGhii] });
      const late = { ...model, id: `ds-${randomUUID()}`, title: 'late' };
      const undo = besideCascade(s, async () => {
        const at = new Date().toISOString();
        await s.setMemory({ ...(await s.getMemory('sys:docsign', `docsign.hash.${model.document.sha256}`) ?? { visibility: 'private', tags: [], ttlHours: null }), ownerGaii: 'sys:docsign', key: `docsign.req.${late.id}`, value: late, version: 1, createdAt: at, updatedAt: at } as never);
        await s.createStorageFile({ ownerGaii: p.aliceGhii, key: `docsign/${late.id}/contract-signed.pdf`, data: Buffer.from('%PDF-'), mimeType: 'application/pdf', size: 5, visibility: 'private', tags: [], createdAt: at } as never);
      });
      try {
        const out = await eraseOwner(s, NODE, p.alice, config);
        expect(out.nameReservedFor).toBeUndefined();
        expect(out.deletionLog).toContain('signing_after_commit:2');
      } finally { undo(); }
      expect(await raw(s, late.id)).toBeNull();
      expect(await s.listStorageFiles(p.aliceGhii)).toEqual([]);
    });

    it('a request that is written after the erasure takes itself back', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const create = s.createMemoryIfAbsent.bind(s);
      let id = '';
      s.createMemoryIfAbsent = async (rec) => {
        if (rec.key.startsWith('docsign.req.') && !id) { id = (rec.value as DocSignRecord).id; await eraseOwner(s, NODE, p.alice, config); }
        return create(rec);
      };
      try {
        await expect(createRequest(ctx, as(s, p.alice), { title: 'late', document: doc(`${backend} ${p.alice} l1`), parties: [p.aliceGhii, p.bobGhii] })).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
      } finally { delete (s as { createMemoryIfAbsent?: unknown }).createMemoryIfAbsent; }
      expect(id).toMatch(/^ds-/);
      expect(await raw(s, id)).toBeNull();
      expect(await listRequests(ctx, as(s, p.bob)), 'bob is not asked by nobody').toEqual([]);
    });

    it.each(['person', 'agent'] as const)('the signature of the %s that arrives after the erasure is refused', async (who) => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const signer = who === 'agent' ? p.star : p.aliceGhii;
      const caller = who === 'agent' ? asAgent(s, p.star, p.alice) : as(s, p.alice);
      const bobs = await createRequest(ctx, as(s, p.bob), { title: 'for alice', document: doc(`${backend} ${p.alice} ${who}`), parties: [signer, p.bobGhii] });
      // The last read before the signature is written.
      const nodeKey = s.getNodeKey.bind(s);
      const read = s.getMemory.bind(s);
      let reads = 0;
      s.getMemory = async (o: string, k: string) => {
        if (k === `docsign.req.${bobs.id}` && ++reads === 2) await eraseOwner(s, NODE, p.alice, config);
        return read(o, k);
      };
      try {
        await expect(signRequest(ctx, caller, bobs.id, { method: 'session' })).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
      } finally { delete (s as { getMemory?: unknown }).getMemory; }
      expect(await nodeKey()).not.toBeNull();
      expect((await getRequest(ctx, as(s, p.bob), bobs.id)).signatures).toEqual({});
      await signRequest(ctx, as(s, p.bob), bobs.id, { method: 'session' });
      expect(Object.keys((await getRequest(ctx, as(s, p.bob), bobs.id)).signatures), 'use kept: bob signs').toEqual([p.bobGhii]);
    });

    /** Run `act` once, just before the first call of `method` that `match` accepts. `undo` puts the method back. */
    const onceBefore = (s: Storage, method: string, match: (args: unknown[]) => boolean, act: () => Promise<void>) => {
      const o = s as unknown as Record<string, unknown>;
      const real = (o[method] as (...a: unknown[]) => Promise<unknown>).bind(s);
      const state = { ran: false, undo: () => { delete o[method]; } };
      o[method] = async (...a: unknown[]) => { if (!state.ran && match(a)) { state.ran = true; await act(); } return real(...a); };
      return state;
    };
    const asEco = (s: Storage, ghii: string, owner: string): CallerContext =>
      callerFromAuth({ sub: `eco:drum-news#${ghii}`, owner, roles: ['ecosystem'], scopes: ['memory:read', 'memory:write'] }, NODE, s);
    type P = Awaited<ReturnType<typeof people>>;
    const callers = {
      person: (s: Storage, p: P) => as(s, p.alice),
      agent: (s: Storage, p: P) => asAgent(s, p.star, p.alice),
      'ecosystem app': (s: Storage, p: P) => asEco(s, p.aliceGhii, p.alice),
    };
    const kinds = Object.keys(callers) as (keyof typeof callers)[];
    /** The lists that name the person's requests. */
    const listsLeft = async (s: Storage, p: P) => {
      const keys = listKeysOf(p.aliceGhii, [p.aliceGhii, p.star, `eco:drum-news#${p.aliceGhii}`]);
      return (await Promise.all(keys.map((k) => s.getMemory('sys:docsign', k)))).filter(Boolean).map((r) => r!.key);
    };

    it.each(kinds)('the %s was checked and the account is erased before its first read: no request, no list', async (kind) => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config: { ...config, docsignMaxOpenRequests: 5 } };
      const beside = onceBefore(s, 'getGHII', (a) => a[0] === p.aliceGhii, async () => { await eraseOwner(s, NODE, p.alice, config); });
      try {
        await expect(createRequest(ctx, callers[kind](s, p), { title: 'late', document: doc(`${backend} ${p.alice} n1`), parties: [p.aliceGhii, p.star, p.bobGhii] }))
          .rejects.toMatchObject({ code: 'ACCOUNT_GONE', status: 410 });
      } finally { beside.undo(); }
      expect(beside.ran).toBe(true);
      expect(await listRequests(ctx, as(s, p.bob))).toEqual([]);
      expect(await listsLeft(s, p)).toEqual([]);
    });

    it.each(kinds)('the request of the %s that is written after the erasure takes itself and its lists back', async (kind) => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config: { ...config, docsignMaxOpenRequests: 5 } };
      let id = '';
      const beside = onceBefore(s, 'createMemoryIfAbsent', ([rec]) => {
        const { key, value } = rec as { key: string; value: DocSignRecord };
        if (key.startsWith('docsign.req.')) id = value.id;
        return id !== '';
      }, async () => { await eraseOwner(s, NODE, p.alice, config); });
      try {
        await expect(createRequest(ctx, callers[kind](s, p), { title: 'late', document: doc(`${backend} ${p.alice} n2`), parties: [p.aliceGhii, p.star, p.bobGhii] }))
          .rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
      } finally { beside.undo(); }
      expect(await raw(s, id)).toBeNull();
      expect(await listRequests(ctx, as(s, p.bob))).toEqual([]);
      expect(await listsLeft(s, p)).toEqual([]);
    });

    it.each(['person', 'agent'] as const)('the %s was checked and the account is erased before its first read: no signature', async (kind) => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const signer = kind === 'agent' ? p.star : p.aliceGhii;
      const bobs = await createRequest(ctx, as(s, p.bob), { title: 'for alice', document: doc(`${backend} ${p.alice} n3 ${kind}`), parties: [signer, p.bobGhii] });
      const beside = onceBefore(s, 'getGHII', (a) => a[0] === p.aliceGhii, async () => { await eraseOwner(s, NODE, p.alice, config); });
      try {
        await expect(signRequest(ctx, callers[kind](s, p), bobs.id, { method: 'session' })).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
      } finally { beside.undo(); }
      expect(beside.ran).toBe(true);
      expect((await getRequest(ctx, as(s, p.bob), bobs.id)).signatures).toEqual({});
    });

    it('a party erased while the request is stored gets no list and no notice, and the request stays its maker\'s', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const beside = onceBefore(s, 'createMemoryIfAbsent', ([rec]) => (rec as { key: string }).key.startsWith('docsign.req.'), async () => { await eraseOwner(s, NODE, p.alice, config); });
      let made: DocSignRecord;
      try {
        made = await createRequest(ctx, as(s, p.bob), { title: 'for alice', document: doc(`${backend} ${p.alice} n4`), parties: [p.bobGhii, p.aliceGhii, p.star] });
      } finally { beside.undo(); }
      expect((await getRequest(ctx, as(s, p.bob), made.id)).state).toBe('open');
      expect(await listsLeft(s, p)).toEqual([]);
      expect((await s.listMemory(p.aliceGhii)).map((r) => r.key)).toEqual([]);
    });

    it.each(['person', 'agent', 'signer for a company'] as const)('a party (%s) erased, and the name registered again, while the request is made: the next holder is not asked, reads nothing and signs nothing', async (kind) => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config: { ...config, docsignMaxOpenRequests: 5 } };
      const asked = kind === 'agent' ? p.star : p.aliceGhii;
      const company = kind === 'signer for a company' ? { id: randomUUID(), signers: [p.aliceGhii] } : undefined;
      if (company) {
        const at = new Date().toISOString();
        await s.createCompany({
          id: company.id, slug: `co-${company.id.slice(0, 12)}`, ownerGhii: p.bobGhii, name: 'Bob Bakery', description: null, descriptionProvenanceId: null, organismId: null,
          frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId: null, vatId: null, streetAddress: null, postalCode: null, city: null,
          country: null, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
          status: 'active', createdAt: at, updatedAt: at,
        } as never);
        await s.setCompanyVerification(company.id, { signatories: { list: [{ name: 'Alice', account: p.aliceGhii, rule: 'alone' }] } } as never);
      }
      const make = () => createRequest(ctx, as(s, p.bob), { title: 'for alice', document: doc(`${backend} ${p.alice} h1 ${kind}`), parties: [p.bobGhii, asked], ...(company ? { company } : {}) });
      const before = await make();
      expect((await getRequest(ctx, kind === 'agent' ? asAgent(s, p.star, p.alice) : as(s, p.alice), before.id)).id, 'use kept: the party that was named reads it').toBe(before.id);

      // Every party was looked up; the next read is of the maker's open requests.
      const beside = onceBefore(s, 'getMemory', (a) => String(a[1]).startsWith('docsign.open.'), async () => {
        await eraseOwner(s, NODE, p.alice, config);
        const at = new Date().toISOString();
        await s.createOwner({ name: p.alice, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
        await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
        await s.createAgent({ name: 'star', owner: p.alice, gaii: p.star, publicKey: 'pk2', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: at, lastSeen: at } as never);
      });
      let made: DocSignRecord;
      try { made = await make(); } finally { beside.undo(); }
      expect(beside.ran).toBe(true);
      expect((await s.listMemory(p.aliceGhii)).filter((r) => r.key.startsWith('notif.')).map((r) => r.value)).toEqual([]);
      expect(await listsLeft(s, p)).toEqual([]);
      for (const holder of [as(s, p.alice), asAgent(s, p.star, p.alice)]) {
        expect(await listRequests(ctx, holder)).toEqual([]);
        await expect(getRequest(ctx, holder, made.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(signRequest(ctx, holder, made.id, { method: 'session' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      // The next holder is a party of what is made for them from now on. The erasure took the account off
      // the company's list, so the company's owner names the next holder as a signatory first.
      if (company) await s.setCompanyVerification(company.id, { signatories: { list: [{ name: 'Dave', account: p.aliceGhii, rule: 'alone' }] } } as never);
      const after = await make();
      expect((await getRequest(ctx, as(s, p.alice), after.id)).id).toBe(after.id);
    });

    it('the notice of a party erased right before it is written does not stay', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const beside = onceBefore(s, 'setMemory', ([rec]) => (rec as { ownerGaii: string; key: string }).ownerGaii === p.aliceGhii && (rec as { key: string }).key.startsWith('notif.'),
        async () => { await eraseOwner(s, NODE, p.alice, config); });
      try {
        await createRequest({ storage: s, config }, as(s, p.bob), { title: 'for alice', document: doc(`${backend} ${p.alice} n5`), parties: [p.bobGhii, p.aliceGhii] });
      } finally { beside.undo(); }
      expect(beside.ran).toBe(true);
      expect((await s.listMemory(p.aliceGhii)).map((r) => r.key)).toEqual([]);
    });

    it('the notice of a request an ecosystem app made names the person and the app, and stays without the erased identity', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      await createRequest({ storage: s, config }, asEco(s, p.aliceGhii, p.alice), { title: 'Offer', document: doc(`${backend} ${p.alice} n6`), parties: [p.aliceGhii, p.bobGhii] });
      const notices = async () => (await s.listMemory(p.bobGhii)).filter((r) => r.key.startsWith('notif.')).map((r) => r.value as { title: string });
      expect((await notices()).map((n) => n.title)).toEqual([`${p.alice} (drum-news) asks you to sign: Offer`]);
      await eraseOwner(s, NODE, p.alice, config);
      expect(JSON.stringify(await notices())).not.toContain(p.aliceGhii);
    });

    it('a label written beside the cascade goes in the sweep, and the label of the next holder stays', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const label = (key: string, updatedAt: string): ContentLabelRow => ({
        id: randomUUID(), kind: 'file', ownerGaii: p.aliceGhii, scope: p.aliceGhii, key, label: 'luottamuksellinen', source: 'rule',
        locked: false, suggestion: null, justification: null, humanSaid: null, history: [], setBy: 'rule', updatedAt,
      });
      const undo = besideCascade(s, async () => {
        await s.putContentLabel(label('docsign/a.pdf', new Date().toISOString()));
        await s.putContentLabel(label('docsign/next.pdf', new Date(Date.now() + 3_600_000).toISOString()));
      });
      try { expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toBeUndefined(); } finally { undo(); }
      expect((await s.listContentLabels({ scope: p.aliceGhii, kind: 'file', limit: 10 })).map((r) => r.key)).toEqual(['docsign/next.pdf']);
    });

    it('a sweep that failed holds the name, and the next run finishes it', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const undo = besideCascade(s, async () => {
        await s.createStorageFile({ ownerGaii: p.aliceGhii, key: 'docsign/late.pdf', data: Buffer.from('%PDF-'), mimeType: 'application/pdf', size: 5, visibility: 'private', tags: [], createdAt: new Date().toISOString() } as never);
      });
      const page = s.listStorageFilesPage.bind(s);
      s.listStorageFilesPage = async (o, q) => { if (o === p.aliceGhii && q?.prefix === 'docsign/') throw new Error('storage error'); return page(o, q); };
      try {
        expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toEqual(['signing_after_commit']);
      } finally { undo(); delete (s as { listStorageFilesPage?: unknown }).listStorageFilesPage; }
      expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toBeUndefined();
      expect(await s.listStorageFiles(p.aliceGhii)).toEqual([]);
    });

    it('use kept: a person, an agent and an ecosystem app make a request, the agent signs, and the erasure of bob touches none of it', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const made: string[] = [];
      for (const kind of kinds) {
        const r = await createRequest(ctx, callers[kind](s, p), { title: kind, document: doc(`${backend} ${p.alice} u ${kind}`), parties: [p.aliceGhii, p.star] });
        expect(r.createdBy).toBe(callers[kind](s, p).principal);
        await signRequest(ctx, asAgent(s, p.star, p.alice), r.id, { method: 'session' });
        made.push(r.id);
      }
      await eraseOwner(s, NODE, p.bob, config);
      const seen = await listRequests(ctx, as(s, p.alice));
      expect(seen.map((r) => r.id).sort()).toEqual([...made].sort());
      expect(seen.every((r) => Object.keys(r.signatures).join() === p.star)).toBe(true);
    });

    it('use kept: an email party has a mark of its own and accepts by its link', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const { request, token } = await createAcceptanceRequest(ctx, p.aliceGhii, {
        title: 'Offer', document: doc(`${backend} ${p.alice} mail`), email: 'carol@example.com', name: 'Carol Customer',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), subject: { kind: 'quote', id: 'q1' },
      });
      const opened = await openSigningLink(ctx, request.id, token, '192.0.2.1');
      if (!opened.ok) throw new Error('the link opens');
      await signByLink(ctx, opened.link);
      expect((await raw(s, request.id))!.value).toMatchObject({ state: 'complete' });
    });

    it('the mark of each kind of principal, and an absent account that never passes', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const eco = `eco:drum-news#${p.aliceGhii}`;
      const mail = emailIdentity('carol@example.com');
      const marks = await Promise.all([p.aliceGhii, p.star, eco, mail].map((i) => requireAccount(s, i)));
      expect(new Set(marks).size, 'four kinds, four marks').toBe(4);
      expect(await isSameAccount(s, eco, marks[2]!)).toBe(true);
      await s.deleteAgent(p.star);
      expect(await isSameAccount(s, p.star, marks[1]!), 'an agent removed meanwhile').toBe(false);
      await eraseOwner(s, NODE, p.alice, config);
      for (const gone of [p.aliceGhii, p.star, eco]) {
        expect(await accountMark(s, gone)).toBeNull();
        expect(await isSameAccount(s, gone, null), `null is no answer for ${gone}`).toBe(false);
      }
      expect(await isSameAccount(s, mail, marks[3]!)).toBe(true);
    });

    it('use kept: an access token with chosen scopes, which has no agent record, makes, cancels and deletes a request', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      // The identity routes/access-tokens.ts gives such a token.
      const token = callerFromAuth({ sub: `apptester-${randomUUID().slice(0, 8)}#${p.aliceGhii}`, owner: p.alice, roles: ['agent'], scopes: ['memory:read', 'memory:write'] }, NODE, s);
      const made = await createRequest(ctx, token, { title: 'Lease', document: doc(`${backend} ${p.alice} token`), parties: [p.aliceGhii] });
      expect((await cancelRequest(ctx, token, made.id)).state).toBe('cancelled');
      await deleteRequest(ctx, token, made.id);
      expect(await raw(s, made.id)).toBeNull();
    });

    it('a mailed link opened after the erasure of the person who sent it signs nothing and brings nothing back', async () => {
      const s = storageOf(backend);
      const p = await people(s);
      const ctx = { storage: s, config };
      const { request, token } = await createAcceptanceRequest(ctx, p.aliceGhii, {
        title: 'Offer', document: doc(`${backend} ${p.alice} link`), email: 'carol@example.com', name: 'Carol Customer',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), subject: { kind: 'quote', id: 'q1' },
      });
      const opened = await openSigningLink(ctx, request.id, token, '192.0.2.1');
      if (!opened.ok) throw new Error('the link opens before the erasure');
      await eraseOwner(s, NODE, p.alice, config);
      await expect(signByLink(ctx, opened.link)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await openSigningLink(ctx, request.id, token, '192.0.2.1')).toMatchObject({ ok: false, code: 'LINK_NOT_VALID' });
      expect(await raw(s, request.id)).toBeNull();
    });
  });

  it('use kept: an account with no signing request is erased as before', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor).toBeUndefined();
    expect(out.deletionLog.filter((l) => l.startsWith('signing_requests'))).toEqual([]);
    expect(await s.getOwner(p.alice)).toBeNull();
  });
});
