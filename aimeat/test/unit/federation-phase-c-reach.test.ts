/**
 * @file test/unit/federation-phase-c-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two change-prover findings on federation phase C, kept with their fixes:
 *   1. A peer the operator suspended by hand stays suspended when it introduces itself to an open role
 *      (C.4, routes/federation-peer/introduce.ts; admission.ts mayRejoinNetwork). OPERATOR_PARKED
 *      (services/federation.ts): only an operator action leaves 'suspended'. It was lifted to active.
 *   2. aimeat_capabilities_list for a caller from the network keeps the status filter (C.2,
 *      mcp/capabilities.ts): another owner's public draft, pending or rejected entry stays unlisted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-phase-c-reach.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run, then kept with the fixes).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig() as object),
  validateOutboundUrl: async () => ({ valid: true }),
}));
vi.mock('../../src/services/federation/helpers.js', async (orig) => ({
  ...(await orig() as object),
  performKeyExchange: async () => ({ success: false }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, CapabilityRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { createNetwork, issueCredential } from '../../src/services/federation/network/store.js';
import type { NetworkRole } from '../../src/services/federation/network/documents.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import { registerCapabilitiesTools } from '../../src/mcp/capabilities.js';

const HUB = 'aimeat-unit-phasec-hub';
const { config: base } = loadConfig({});
const config = { ...base, nodeId: HUB, baseUrl: 'https://hub.test', federationAudienceRequired: false, federationOpenJoin: false } as AimeatConfig;
let storage: Storage;
let server: Server;
let url = '';
const peers = new Map<string, PeerInfo>();

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  server = app.listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

describe('candidate 1: an operator-suspended peer and an open role', () => {
  it('a peer the operator suspended stays suspended when it introduces itself to an open role', async () => {
    const open: NetworkRole = { id: 'julkinen', name: 'Public', tier: 'contact', flags: { shareCatalogue: true }, ttl_days: 30, connects_to: '*', join: 'open' };
    await createNetwork(storage, config, { id: 'avoin', name: 'Open', createdBy: 'alice', roles: [open] });
    const keys = await generateKeyPair();
    const nodeId = 'aimeat-unit-suspended-peer';
    const nodeUrl = 'https://suspended.example.test';
    const now = new Date().toISOString();
    // The operator suspended this peer by hand (PUT /v1/federation/peers/:nodeId { status: 'suspended' }).
    const parked = { nodeId, url: nodeUrl, publicKey: keys.publicKey, status: 'suspended', addedAt: now, lastSeen: now, tier: 'member' } as PeerInfo;
    peers.set(nodeId, parked);
    await storage.saveFederationPeer(parked);

    const timestamp = new Date().toISOString();
    const signature = await sign(keys.privateKey, `${nodeId}${nodeUrl}${timestamp}`);
    const proof = await audienceProof(keys.privateKey, `${nodeId}${nodeUrl}${timestamp}`, HUB);
    const res = await fetch(`${url}/v1/federation/peer/introduce`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ node_id: nodeId, node_url: nodeUrl, public_key: keys.publicKey, role: 'contributor', signature, timestamp, ...proof, open_network: 'avoin' }),
    });
    const body = await res.json() as { data?: { status?: string } };
    const stored = await storage.getFederationPeer(nodeId) as PeerInfo | null;
    expect({ http: res.status, stored: stored?.status, answered: body.data?.status ?? null }).toEqual({ http: 409, stored: 'suspended', answered: null });
  });
});

function cap(id: string, owner: string, status: CapabilityRecord['status'], visibility: CapabilityRecord['visibility'] = 'public'): CapabilityRecord {
  const now = new Date().toISOString();
  return {
    id, name: id, summary: 's', ownerGhii: owner, visibility, scope: 'local', status,
    rejectionReason: null, deprecationMessage: null, replacedBy: null,
    source: { type: 'manual', ref: id, version: '1' }, authRequired: 'registered', callable: true,
    inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [], createdAt: now, updatedAt: now,
  } as CapabilityRecord;
}

describe('candidate 2: aimeat_capabilities_list for a caller from the network', () => {
  it('lists another owner\'s public capability only when it is active, as it does for any other caller', async () => {
    // Node B is a live member of a network this node runs, in a role whose hub side shares the catalogue.
    await createNetwork(storage, config, { id: 'kauppa', name: 'Trade', createdBy: 'alice' });
    await issueCredential(storage, config, 'kauppa', { nodeId: 'aimeat-unit-node-b', nodeUrl: 'https://b.test', publicKey: 'kb', role: 'sisainen' });
    const owner = `carol@${HUB}`;
    await storage.createCapability(cap('cap-active', owner, 'active'));
    await storage.createCapability(cap('cap-draft', owner, 'draft'));
    await storage.createCapability(cap('cap-pending', owner, 'pending_review'));
    await storage.createCapability(cap('cap-rejected', owner, 'rejected'));

    const handlers = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
    const fakeMcp = { registerTool: (name: string, _def: unknown, h: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>) => { handlers.set(name, h); } };
    const listFor = async (gaii: string): Promise<string[]> => {
      handlers.clear();
      registerCapabilitiesTools(fakeMcp as never, storage, config, () => gaii, () => {}, () => {});
      const out = await handlers.get('aimeat_capabilities_list')!({ perPage: 100 });
      return (JSON.parse(out.content[0].text) as { capabilities: Array<{ id: string }> }).capabilities.map(c => c.id).filter(id => id.startsWith('cap-')).sort();
    };
    // A local agent of another owner: the baseline, active only.
    expect(await listFor(`claude#dave@${HUB}`)).toEqual(['cap-active']);
    // An agent whose home is node B, a member of the network.
    expect(await listFor('claude#bob@aimeat-unit-node-b')).toEqual(['cap-active']);
  });
});
