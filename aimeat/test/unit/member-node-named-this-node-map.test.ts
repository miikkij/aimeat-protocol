/**
 * @file test/unit/member-node-named-this-node-map.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A forwarded call whose `node` names this node runs here even when the person's
 *   membership map places the call's organism on another node. The node MCP (mcp/member-node-forward.ts)
 *   runs it here; POST /v1/federation/forward must answer `forwarded: false` too (commit 85322fa37,
 *   openapi.yaml: "A `node` that names this node is not refused; the answer is `forwarded: false`").
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-node-named-this-node-map.test.ts
 * @version-history
 *   2026-12-15 — Initial (change-prover run on 85322fa37).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { registerMemberActRoutes } from '../../src/routes/federation-sync/member-act.js';
import { registerForwarding } from '../../src/services/federation/member-act/forward.js';
import { recordMemberships } from '../../src/services/federation/member-act/memberships.js';
import { withMemberNodeForward } from '../../src/mcp/member-node-forward.js';

const NODE_ID = 'aimeat-named-map-test';
const OTHER = 'aimeat-other-node-test';
const OWNER = 'alice';
const AGENT = `claude#${OWNER}@${NODE_ID}`;
const TOOL = 'aimeat_workspace_read';
// An organism this node does not hold, which alice's membership map places on OTHER.
const INPUT = { organism_id: 'org-far', ws: 'ws-1' };

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let token = '';

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  const now = new Date();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: keys.publicKey, roles: ['owner'], createdAt: now.toISOString() } as never);
  await storage.createSession({ sessionId: 'sess-owner', gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  token = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 3600, 'sess-owner');
  await recordMemberships(storage, `${OWNER}@${NODE_ID}`, OTHER, [{ id: 'org-far', name: 'Far', role: 'member' }]);
  registerForwarding({ storage, config, peers: new Map() }, NODE_ID);

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const router = express.Router();
  registerMemberActRoutes(router, config, storage, new Map());
  app.use(router);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('`node` naming this node, the organism mapped to another node', () => {
  it('the node MCP runs the tool here', async () => {
    let handler: (...a: unknown[]) => Promise<unknown> = async () => undefined;
    const run = vi.fn(async () => ({ content: [{ type: 'text', text: 'read here' }] }));
    withMemberNodeForward((...args: unknown[]) => { handler = args[args.length - 1] as never; return {}; },
      { principal: () => AGENT, scopes: () => ['*'], config })(TOOL, { description: TOOL }, run);
    const out = await handler({ ...INPUT, node: NODE_ID }, {}) as { content: Array<{ text: string }> };
    expect(out.content[0].text).toBe('read here');
    expect(run).toHaveBeenCalledWith(INPUT, {});
  });

  it('POST /v1/federation/forward answers forwarded: false, as the node MCP runs it here', async () => {
    const res = await fetch(`${base}/v1/federation/forward`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ node: NODE_ID, tool: TOOL, input: INPUT }),
    });
    const body = await res.json() as { data?: { forwarded?: boolean; node?: string }; error?: { code?: string; message?: string } };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.data?.forwarded).toBe(false);
    expect(body.data?.node).toBe(NODE_ID);
  });
});
