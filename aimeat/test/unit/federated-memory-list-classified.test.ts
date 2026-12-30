/**
 * @file test/unit/federated-memory-list-classified.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory list a partner node asks for (POST /v1/federation/memory/list) leaves out a
 *   record whose classification keeps it on this node, as the replication and the genesis read do: the
 *   answer says how many stayed and why, never which. The list keeps every other record, and it is the
 *   whole list on a node where classification is off. The routes that ask a partner node for the list
 *   (POST /v1/memory/list-home and /v1/memory/list-remote) pass the count on to the person.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federated-memory-list-classified.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What the partner node answers, for the routes that ask one. */
let partnerAnswer: unknown = {};
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: async () => ({ ok: true, status: 200, headers: new Headers(), text: JSON.stringify(partnerAnswer), json: partnerAnswer }),
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { registerTemplatesRoutes } from '../../src/routes/federation-sync/templates.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { WITHHELD_REASON } from '../../src/services/classification-answer/exits.js';

const NODE = 'unit-list-home';
const PEER = 'unit-list-peer';
const alice = `alice@${NODE}`;
/** A person of the partner node with records here. */
const bob = `bob@${PEER}`;
/** The record the classification keeps on this node. */
const KEPT = 'organism.o1.w.ws1.notes.merger';

let storage: Storage;
let config: AimeatConfig;
let keys: { publicKey: string; privateKey: string };
let server: http.Server;
let base: string;
let auth: Record<string, unknown> | undefined;

interface Answer { entries: Array<{ key: string; visibility: string; tags: string[]; version: number }>; total: number; withheld?: unknown }

async function listFor(gaii: string): Promise<{ status: number; data: Answer }> {
  const timestamp = new Date().toISOString();
  const signed = JSON.stringify({ requesting_node: PEER, gaii, timestamp });
  const res = await fetch(`${base}/v1/federation/memory/list`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requesting_node: PEER, gaii, timestamp, signature: await sign(keys.privateKey, signed), ...await audienceProof(keys.privateKey, signed, NODE),
    }),
  });
  return { status: res.status, data: (await res.json() as { data: Answer }).data };
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, classificationMode: 'all' } as AimeatConfig;
  keys = await generateKeyPair();
  auth = undefined;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: alice, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now } as never);
  await storage.createConsent({ id: randomUUID(), ownerGaii: alice, dataPattern: '**', recipient: `node:${PEER}`, purpose: 'sign-in', scope: 'auth', expires: null, status: 'active', grantedAt: now } as never);
  for (const owner of [alice, bob]) {
    // Content of an organism carries a label that keeps it in the organism; a person's own notes may leave.
    for (const key of ['notes.plain', KEPT]) {
      await storage.setMemory({ key, ownerGaii: owner, value: 'x', visibility: 'private', tags: ['work'], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    }
  }
  const peers = new Map<string, PeerInfo>([[PEER, {
    nodeId: PEER, url: `https://${PEER}.example.test`, publicKey: keys.publicKey, status: 'active', addedAt: now,
    replicateMemory: true, peerMode: 'federation', tier: 'member', allowFederatedAuth: true,
  } as unknown as PeerInfo]]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth?: unknown }).auth = auth; next(); });
  const router = Router();
  registerTemplatesRoutes(router, config, storage, peers);
  app.use(router);
  app.use(memoryRouter(config, storage, undefined, undefined, peers));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(r => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); });

describe('the memory list a partner node gets', () => {
  it.each([['a person of this node who signs in there', alice], ['a person of the partner node', bob]])('FAILURE: a record that may not leave is not named in the list of %s', async (_who, gaii) => {
    const { status, data } = await listFor(gaii);
    expect(status).toBe(200);
    expect(data.entries.map(e => e.key)).toEqual(['notes.plain']);
    expect(data.total).toBe(1);
    expect(data.withheld).toEqual({ count: 1, reason: WITHHELD_REASON });
    expect(JSON.stringify(data)).not.toContain('merger');
  });

  it('USE KEPT: a list with nothing to leave out is answered in full, with the fields it had', async () => {
    config.classificationMode = 'off';
    const { data } = await listFor(alice);
    expect(data.entries.map(e => e.key).sort()).toEqual(['notes.plain', KEPT]);
    expect(data.entries[0]).toMatchObject({ visibility: 'private', tags: ['work'], version: 1 });
    expect(data.total).toBe(2);
    expect('withheld' in data).toBe(false);
  });
});

describe('the person who asks a partner node for a list', () => {
  const ask = async (): Promise<Answer> => {
    auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] };
    const res = await fetch(`${base}/v1/memory/list-remote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ peer_node_id: PEER }) });
    expect(res.status).toBe(200);
    return (await res.json() as { data: Answer }).data;
  };

  it('hears how many records stayed on the partner node', async () => {
    partnerAnswer = { data: { entries: [{ key: 'notes.plain' }], total: 1, withheld: { count: 2, reason: 'kept there' } } };
    expect(await ask()).toEqual({ entries: [{ key: 'notes.plain' }], total: 1, source_node: PEER, withheld: { count: 2, reason: 'kept there' } });
  });

  it('USE KEPT: an answer that withholds nothing has the fields it had', async () => {
    partnerAnswer = { data: { entries: [{ key: 'notes.plain' }], total: 1 } };
    expect(await ask()).toEqual({ entries: [{ key: 'notes.plain' }], total: 1, source_node: PEER });
  });
});
