/**
 * @file test/unit/publication-holder-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover run on federation phase E (publications): the holder gate and the
 *   publisher operations on a real storage, both backends when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publication-holder-prover.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-17 — The answers read through `unknown`, so the file type-checks (check:test-types).
 *     A holder id or a serial named like an inherited key is refused before it is written (CodeQL #1894).
 *   v1.0.0 — 2026-12-17 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { signDocument, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { signRequestWithKey } from '../../src/services/signed-node-request.js';
import { holderIdOf, type UseRight } from '../../src/services/federation/publications/documents.js';
import { createPublication, issueCredential, feedbackUpdate, postChange, safetyAcks } from '../../src/services/federation/publications/publisher.js';
import {
  holderGate, publicationRequestFields, revokeNarrowedOp, sendFeedbackOp, statusOp, ackOp, notifyOp, changesOp, type HolderCtx,
} from '../../src/services/federation/publications/holder-ops.js';
import { erasePublicationsOf } from '../../src/services/federation/publications/store.js';

requirePostgresWhenAsked('publication-holder-prover');

const SQLITE_PATH = `./test/.publication-prover-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'pubnode-prover';
type Key = { publicKey: string; privateKey: string };
const signer = (k: Key) => ({ getNodeKey: async () => k }) as never;

const provs: Array<{ name: string; storage: Storage }> = [];
beforeAll(async () => {
  const nodeKey = await generateKeyPair();
  const s = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  await s.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  provs.push({ name: 'sqlite', storage: s });
  if (PG_URL) {
    const p = await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL });
    await p.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
    provs.push({ name: 'postgres-kysely', storage: p });
  }
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) rmSync(p); }
});

const deps = (storage: Storage) => ({ storage, config: { nodeId: NODE, federationTimeoutMs: 500 } });
const owner = () => `alice${randomBytes(4).toString('hex')}`;

/** The holder gate exactly as the route runs it: a request signed with `key` naming itself `source`. */
async function gate(storage: Storage, o: string, id: string, chain: SignedDocument[], key: Key, source: string) {
  const path = `/v1/federation/publications/${o}/${id}/query`;
  const body = { credential: chain, what: 'status' };
  const headers = await signRequestWithKey(key.privateKey, source, NODE, publicationRequestFields('POST', path, body));
  return holderGate(deps(storage), { owner: o, id, headers, method: 'POST', path, body });
}

async function narrow(parentSigned: SignedDocument, parentKey: Key, over: Partial<UseRight> & Pick<UseRight, 'serial' | 'holder'>): Promise<SignedDocument> {
  const parent = JSON.parse(parentSigned.text) as UseRight;
  const child: UseRight = { ...parent, parent: parent.serial, may_narrow: false, issued_at: new Date().toISOString(), ...over };
  return (await signDocument(signer(parentKey), child))!;
}

for (const name of ['sqlite', 'postgres-kysely']) {
  describe(`publication holders on ${name}`, () => {
    const st = () => provs.find(p => p.name === name)?.storage;

    it('a narrowed holder cannot revoke the credential of the one who narrowed it', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = owner();
      const A = await generateKeyPair(); const R = await generateKeyPair();
      await createPublication(deps(storage), o, { id: 'manual', title: 'M', narrowing: true });
      const issued = await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: A.publicKey, holder_node: 'anode', may_narrow: true, days: 30 });
      const root = (issued as unknown as { credential: SignedDocument[] }).credential[0];
      const rootSerial = (JSON.parse(root.text) as UseRight).serial;
      const child = await narrow(root, A, { serial: 'r-serial', holder: { key: R.publicKey, node: 'rnode' } });
      const rCtx = await gate(storage, o, 'manual', [root, child], R, holderIdOf({ key: R.publicKey }, true));
      expect(rCtx.ok).toBe(true);
      // R signs a "narrowed" document whose serial is its own parent's, and names itself as the parent.
      const evil = (await signDocument(signer(R), { ...(JSON.parse(child.text) as UseRight), serial: rootSerial, parent: 'r-serial' } as unknown as { kind: string }))!;
      await revokeNarrowedOp(deps(storage), rCtx as HolderCtx, evil);
      const aCtx = await gate(storage, o, 'manual', [root], A, 'anode');
      expect(aCtx.ok ? 'ok' : (aCtx as { code: string }).code).toBe('ok');
    });

    it('a narrowed holder naming another partner\'s node does not read that partner\'s feedback status', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = owner();
      const P = await generateKeyPair(); const A = await generateKeyPair(); const X = await generateKeyPair();
      await createPublication(deps(storage), o, { id: 'manual', title: 'M', narrowing: true });
      const pCred = (await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: P.publicKey, holder_node: 'pnode', days: 30 }) as unknown as { credential: SignedDocument[] }).credential;
      const aRoot = (await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: A.publicKey, holder_node: 'anode', may_narrow: true, days: 30 }) as unknown as { credential: SignedDocument[] }).credential[0];
      const pCtx = await gate(storage, o, 'manual', pCred, P, 'pnode');
      expect(pCtx.ok).toBe(true);
      const sent = await sendFeedbackOp(deps(storage), pCtx as HolderCtx, { kind: 'bug', text: 'P private issue' });
      const itemId = (sent as unknown as { feedback: { id: string } }).feedback.id;
      await feedbackUpdate(deps(storage), o, 'manual', itemId, { reply: 'private reply to P' });
      // A narrows its credential for X and writes P's node id into the holder.
      const xLink = await narrow(aRoot, A, { serial: 'x-serial', holder: { key: X.publicKey, node: 'pnode' } });
      expect((await gate(storage, o, 'manual', [aRoot, xLink], X, 'pnode')).ok).toBe(false);
      const xCtx = await gate(storage, o, 'manual', [aRoot, xLink], X, holderIdOf({ key: X.publicKey }, true));
      expect(xCtx.ok).toBe(true);
      const status = await statusOp(deps(storage), xCtx as HolderCtx) as unknown as { items: Array<{ reply?: string }> };
      expect(status.items).toEqual([]);
    });

    it('a narrowed holder naming another partner\'s node does not acknowledge a safety notice for it', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = owner();
      const P = await generateKeyPair(); const A = await generateKeyPair(); const X = await generateKeyPair();
      await createPublication(deps(storage), o, { id: 'manual', title: 'M', narrowing: true });
      await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: P.publicKey, holder_node: 'pnode', days: 30 });
      const aRoot = (await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: A.publicKey, holder_node: 'anode', may_narrow: true, days: 30 }) as unknown as { credential: SignedDocument[] }).credential[0];
      const posted = await postChange(deps(storage), o, 'manual', { kind: 'safety', title: 'Do not use valve 3' }) as unknown as { change: { seq: number } };
      const xLink = await narrow(aRoot, A, { serial: 'x-serial', holder: { key: X.publicKey, node: 'pnode' } });
      expect((await gate(storage, o, 'manual', [aRoot, xLink], X, 'pnode')).ok).toBe(false);
      const xCtx = await gate(storage, o, 'manual', [aRoot, xLink], X, holderIdOf({ key: X.publicKey }, true));
      expect(xCtx.ok).toBe(true);
      await ackOp(deps(storage), xCtx as HolderCtx, posted.change.seq);
      const acks = await safetyAcks(deps(storage), o, 'manual', posted.change.seq) as unknown as { waiting: Array<{ holder: string }> };
      expect(acks.waiting.map(w => w.holder)).toContain('pnode');
    });

    it('a holder id or a serial named like an inherited key is refused before it is written (CodeQL #1894)', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = owner();
      const P = await generateKeyPair();
      await createPublication(deps(storage), o, { id: 'manual', title: 'M' });
      const pCred = (await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: P.publicKey, holder_node: 'pnode', days: 30 }) as unknown as { credential: SignedDocument[] }).credential;
      const posted = await postChange(deps(storage), o, 'manual', { kind: 'safety', title: 'Check the seal' }) as unknown as { change: { seq: number } };
      const pCtx = await gate(storage, o, 'manual', pCred, P, 'pnode');
      expect(pCtx.ok).toBe(true);
      const ctx = pCtx as HolderCtx;
      const ack = await ackOp(deps(storage), { ...ctx, holder: '__proto__' }, posted.change.seq) as unknown as { ok: boolean; code?: string };
      const notify = await notifyOp(deps(storage), { ...ctx, leaf: { ...ctx.leaf, serial: '__proto__' } }, null) as unknown as { ok: boolean; code?: string };
      expect({ ack: ack.code, notify: notify.code }).toEqual({ ack: 'INVALID_HOLDER', notify: 'INVALID_CREDENTIAL' });
      // Nothing reached Object.prototype, and the real holder still acknowledges.
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, String(posted.change.seq))).toBe(false);
      expect(({} as Record<string, unknown>)['pnode']).toBeUndefined();
      expect((await ackOp(deps(storage), ctx, posted.change.seq) as unknown as { ok: boolean }).ok).toBe(true);
    });

    it('a credential of an erased person\'s publication does not open a new publication of the same name and id', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = owner();
      const K = await generateKeyPair();
      await createPublication(deps(storage), o, { id: 'manual', title: 'Old' });
      const kCred = (await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: K.publicKey, days: 30 }) as unknown as { credential: SignedDocument[] }).credential;
      await erasePublicationsOf(storage, o);
      // A new person registers the freed name and makes a publication with the same id.
      await createPublication(deps(storage), o, { id: 'manual', title: 'New person' });
      await postChange(deps(storage), o, 'manual', { title: 'The new person\'s change' });
      const holder = (JSON.parse(kCred[0].text) as UseRight).holder;
      const source = `key:${(await import('node:crypto')).createHash('sha256').update(holder.key).digest('hex').slice(0, 16)}`;
      const kCtx = await gate(storage, o, 'manual', kCred, K, source);
      const seen = kCtx.ok ? ((await changesOp(deps(storage), kCtx, 0)) as unknown as { changes: SignedDocument }).changes.text : '';
      expect({ ok: kCtx.ok, seen: seen.includes('new person') }).toEqual({ ok: false, seen: false });
    });

    it('two creates of the same publication at once: one is made, the other is told it exists', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = owner();
      const [a, b] = await Promise.all([
        createPublication(deps(storage), o, { id: 'manual', title: 'First' }),
        createPublication(deps(storage), o, { id: 'manual', title: 'Second' }),
      ]);
      expect([a.ok, b.ok].filter(Boolean).length).toBe(1);
    });
  });
}
