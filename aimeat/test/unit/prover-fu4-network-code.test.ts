/**
 * @file test/unit/prover-fu4-network-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run 4 on portion 47, unit FU: a network code shown by a server whose id a private peer
 *   holds makes the server a member with the rights of its role once the operator allows it
 *   (federation/replace-ask.ts, federation/network/admission.ts), and says nothing of a private peer that is leaving
 *   (routes/federation-peer/introduce.ts).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu4-network-code.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { createNetwork, getHubNetwork, isLiveMember } from '../../src/services/federation/network/store.js';
import { decidePeeringRequest } from '../../src/services/federation/decide-request.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { audienceProof } from '../../src/services/signed-node-request.js';

const NODE_ID = 'aimeat-local-001-dev';
type Keys = { publicKey: string; privateKey: string };
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server; let base = ''; let stubUrl = '';
const peers = new Map<string, PeerInfo>();
const listen = async (app: express.Express): Promise<http.Server> => {
  const s = http.createServer(app);
  await new Promise<void>(resolve => { s.listen(0, '127.0.0.1', () => resolve()); });
  return s;
};
const urlOf = (s: http.Server): string => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const kp = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationIntroductionsPerHour: 0 } as AimeatConfig;
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await createNetwork(storage, config, { id: 'gardeners', name: 'Gardeners', createdBy: 'alice', roles: [
    { id: 'reader', name: 'Reader', tier: 'member', flags: { allowMessaging: true }, ttl_days: 7, connects_to: [] } as never,
  ] });
  const far = express();
  far.use((_req, res) => { res.status(404).json({}); });
  stub = await listen(far);
  stubUrl = urlOf(stub);
  const app = express();
  app.use(express.json());
  const router = Router();
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  server = await listen(app);
  base = urlOf(server);
});
afterAll(async () => {
  for (const s of [server, stub]) if (s) await new Promise<void>(resolve => { s.close(() => resolve()); });
  storage?.close?.();
});
beforeEach(() => { peers.clear(); config.federationOpenJoin = false; });

async function introduce(id: string, as: Keys, extra: Record<string, unknown> = {}): Promise<{ brief: string; message: string }> {
  const timestamp = new Date().toISOString();
  const text = `${id}${stubUrl}${timestamp}`;
  const res = await fetch(`${base}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      node_id: id, node_url: stubUrl, public_key: as.publicKey, role: 'operator', timestamp,
      signature: await sign(as.privateKey, text), ...await audienceProof(as.privateKey, text, NODE_ID), ...extra,
    }),
  });
  const body = await res.json() as { data?: { status?: string }; error?: { code?: string; message?: string } };
  return { brief: `${res.status} ${body.error?.code ?? body.data?.status}`, message: body.error?.message ?? '' };
}

async function privatePeer(id: string, status: string, publicKey: string): Promise<void> {
  const at = new Date().toISOString();
  const row = { nodeId: id, url: stubUrl, publicKey, status, addedAt: at, lastSeen: at, ...deriveTierFlags('contact'), tier: 'contact' } as PeerInfo;
  peers.set(id, row);
  await storage.saveFederationPeer(row);
}

describe('a network code, and an id a private peer holds under another key', () => {
  for (const [status, named] of [['active', true], ['active', false], ['offline', true], ['offline', false]] as const) {
    it(`makes the server a member with the rights of its role once it is let in (link ${status}, code ${named ? 'names it' : 'names no server'})`, async () => {
      const id = `member-${status}-${named}`;
      const old = await generateKeyPair(); const fresh = await generateKeyPair();
      await privatePeer(id, status, old.publicKey);
      const { token } = await mintLinkInvite(storage, { tier: 'member', createdBy: 'alice', network: 'gardeners', role: 'reader', ...(named ? { nodeId: id } : {}) });
      const answer = await introduce(id, fresh, { invite_token: token });
      if (answer.brief === '202 pending') {
        const req = (await storage.listPeeringRequests('pending')).find(r => r.fromNodeId === id)!;
        expect(await decidePeeringRequest({ storage, config, peers }, req.id, { decision: 'approve', replace_key: old.publicKey }, 'alice')).toMatchObject({ ok: true });
        expect((await storage.getFederationPeer(id))!.publicKey, 'the held peer stays until the server shows the code again').toBe(old.publicKey);
        const stranger = await generateKeyPair();
        expect((await introduce(id, stranger, { invite_token: token })).brief, 'the code is bound to the allowed key').not.toBe('200 active');
        expect((await introduce(id, fresh, { invite_token: token })).brief).toBe('200 active');
      }
      const row = (await storage.getFederationPeer(id))!;
      expect(row.publicKey).toBe(fresh.publicKey);
      const member = (await getHubNetwork(storage, 'gardeners'))!.members.some(m => m.nodeId === id && isLiveMember(m));
      expect({ member, allowMessaging: row.allowMessaging, allowSettlement: row.allowSettlement, replicateMemory: row.replicateMemory, allowRouting: row.allowRouting }, 'the role gives messages only')
        .toEqual({ member: true, allowMessaging: true, allowSettlement: false, replicateMemory: false, allowRouting: false });
    });
  }

  it('a code a person made for their own server does not say that a private peer is leaving', async () => {
    const old = await generateKeyPair(); const stranger = await generateKeyPair();
    await privatePeer('leaving-friend', 'depeering', old.publicKey);
    const { token } = await mintLinkInvite(storage, { tier: 'member', createdBy: 'bob', network: 'gardeners', role: 'reader', owner: `bob@${NODE_ID}`, ownKind: 'personal' });
    const answer = await introduce('leaving-friend', stranger, { invite_token: token });
    expect(answer.message, 'a stranger learns nothing of the private peer').not.toMatch(/stopped the peering/);
  });
});
