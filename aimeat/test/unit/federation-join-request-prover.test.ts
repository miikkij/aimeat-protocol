/**
 * @file test/unit/federation-join-request-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description joinNode (services/federation/join.ts) and the local approved peering request it keeps,
 *   on both storage backends, against a fake target behind safeFetch.
 *   1. A join asked again at another tier keeps the request at the tier asked last.
 *   2. The target's answer names a request id this node already holds for ANOTHER node: that request is
 *      not approved by the join.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-join-request-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover run). Both cases failed on the first join service: the
 *     PostgreSQL update wrote only the status, and the join approved the row under whatever id the target
 *     answered; the second case now also holds that the join refuses.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('federation-join-request-prover');

let answerRequestId = 'r1';
let cardNodeId = 'peer-node';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return {
    ...real,
    validateOutboundUrl: async () => ({ valid: true }),
    safeFetch: async (url: string) => {
      const u = String(url);
      if (u.endsWith('/.well-known/aimeat')) return reply(200, { ok: true, data: { node_id: cardNodeId, protocol: 'aimeat' } });
      if (u.endsWith('/v1/federation/peer/introduce')) return reply(201, { ok: true, data: { request_id: answerRequestId, status: 'pending' } });
      return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: u } });
    },
  };
});

const { joinNode } = await import('../../src/services/federation/join.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { createStorage } = await import('../../src/storage/storage-factory.js');

const SQLITE_PATH = `./test/.fed-join-prover-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = {
  nodeId: 'aimeat-join-prover', baseUrl: 'https://join-prover.example.test', nodeType: 'full',
  federationRole: 'standalone', genesisUrl: null, federationTimeoutMs: 5000,
} as unknown as Parameters<typeof joinNode>[0]['config'];

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
let nodeKey: { publicKey: string; privateKey: string };

/** The storage with a node key the test chose; every other method is the backend's own. */
function withKey(s: Storage): Storage {
  return new Proxy(s, {
    get(target, prop, recv) {
      if (prop === 'getNodeKey') return async () => ({ ...nodeKey, sealed: false });
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

beforeAll(async () => {
  nodeKey = await generateKeyPair();
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

describe('joinNode keeps one local request per target, at the tier asked last', () => {
  it.each(['sqlite', 'postgres-kysely'])('%s: a second join at tier contact leaves the request at contact', async (name) => {
    const p = provs.find(x => x.name === name);
    if (!p) return;
    const storage = withKey(p.storage);
    answerRequestId = `peer-req-${randomUUID()}`;
    cardNodeId = `peer-${randomUUID()}`;
    const first = await joinNode({ config, storage }, { url: 'https://peer.example.test', tier: 'member', background: false });
    expect(first.ok).toBe(true);
    const second = await joinNode({ config, storage }, { url: 'https://peer.example.test', tier: 'contact', background: false });
    expect(second.ok).toBe(true);
    expect((await p.storage.getPeeringRequest(answerRequestId))?.tier).toBe('contact');
    await p.storage.deletePeeringRequest(answerRequestId);
  });
});

describe('joinNode does not approve another node\'s request', () => {
  it.each(['sqlite', 'postgres-kysely'])('%s: a target answering with the id of another node\'s pending request leaves it pending', async (name) => {
    const p = provs.find(x => x.name === name);
    if (!p) return;
    const storage = withKey(p.storage);
    const otherId = `peer-req-${randomUUID()}`;
    const now = new Date().toISOString();
    await p.storage.createPeeringRequest({
      id: otherId, fromNodeId: 'other-node', fromNodeUrl: 'https://other.example.test', toNodeId: config.nodeId,
      publicKey: (await generateKeyPair()).publicKey, status: 'pending', tier: 'contact', createdAt: now, updatedAt: now,
    } as Parameters<Storage['createPeeringRequest']>[0]);
    answerRequestId = otherId;
    cardNodeId = `peer-${randomUUID()}`;
    const out = await joinNode({ config, storage }, { url: 'https://peer.example.test', tier: 'member', background: false });
    expect(out.ok).toBe(false);
    expect(out.ok ? '' : out.code).toBe('INTRODUCTION_REFUSED');
    const after = await p.storage.getPeeringRequest(otherId);
    expect(after?.fromNodeId).toBe('other-node');
    expect(after?.status).toBe('pending');
    await p.storage.deletePeeringRequest(otherId);
  });
});
