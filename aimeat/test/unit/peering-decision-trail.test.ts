/**
 * @file test/unit/peering-decision-trail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's answer to a peering request leaves one line on the operator trail, on REST
 *   (both forms) and over MCP, with who answered, the server and the answer. A refused decision changes
 *   nothing and leaves no line.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peering-decision-trail.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Router } from 'express';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerAdminFederationTools } from '../../src/mcp/admin-federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

const peers = new Map();
let node: AdminNode;

beforeAll(async () => {
  node = await startAdminNode('peering-trail', (config, storage) => {
    const r = Router();
    registerPeersRoutes(r, config, storage, peers);
    return [r];
  }, (mcp, config, storage, gaii) => registerAdminFederationTools(mcp, storage, config, peers, () => gaii, ['operator:admin']));
}, 60_000);
afterAll(async () => { await node.stop(); });

async function request(id: string, from: string): Promise<void> {
  const at = new Date().toISOString();
  await node.storage.createPeeringRequest({
    id, fromNodeId: from, fromNodeUrl: `https://${from}`, toNodeId: node.nodeId, targetUrl: `https://${from}`, status: 'pending', message: '',
    publicKey: (await generateKeyPair()).publicKey, createdAt: at, updatedAt: at,
  } as never);
}
const lines = async () => (await node.nodeActs('federation.request-decide')).map(r => r.meta);

it('one line for each answer on REST and MCP, none for a refused one', async () => {
  for (const [id, from] of [['r1', 'one.example'], ['r2', 'two.example'], ['r3', 'three.example']] as const) await request(id, from);
  expect((await node.call('PUT', '/v1/admin/peering/requests/r1', node.agentToken, { decision: 'approve' })).status).toBe(200);
  expect((await node.call('POST', '/v1/admin/peering/requests/r2/decision', node.agentToken, { decision: 'reject' })).status).toBe(200);
  expect((await node.tool('aimeat_admin_federation_request_decide', { request_id: 'r3', decision: 'reject' })).isError).toBe(false);
  const rows = await node.nodeActs('federation.request-decide');
  expect(rows.map(r => r.actorGaii)).toEqual([node.agentGaii, node.agentGaii, node.agentGaii]);
  expect((await lines()).sort((a, b) => String(a!.request).localeCompare(String(b!.request)))).toEqual([
    { node: 'one.example', request: 'r1', decision: 'approve', status: 'approved' },
    { node: 'two.example', request: 'r2', decision: 'reject', status: 'rejected' },
    { node: 'three.example', request: 'r3', decision: 'reject', status: 'rejected' },
  ]);
  expect((await node.call('PUT', '/v1/admin/peering/requests/none', node.agentToken, { decision: 'approve' })).status).toBe(404);
  expect(await lines()).toHaveLength(3);
});
