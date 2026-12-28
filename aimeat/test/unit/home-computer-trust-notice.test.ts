/**
 * @file test/unit/home-computer-trust-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may put a signed trust notice on the operator's list (POST /v1/federation/trust-advisory,
 *   the real route on an HTTP server in this process over a real storage): a server the operator has as a
 *   peer, and not a person's home computer, which no operator admitted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-computer-trust-notice.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review, portion 88).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express, { Router } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerCatalogueTrustRoutes } from '../../src/routes/federation-sync/catalogue-trust.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { deriveTierFlags, type PeerTier } from '../../src/services/federation-record/tiers.js';
import { trustNoticeSignString } from '../../src/services/federation/trust-notice.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const HUB = 'aimeat-harbour';
let st: Storage;
let server: Server;
let base = '';
const peers = new Map<string, PeerInfo>();

beforeAll(async () => {
  st = new SqliteStorage(':memory:') as unknown as Storage;
  const app = express();
  app.use(express.json());
  const router = Router();
  registerCatalogueTrustRoutes(router, { ...loadConfig().config, nodeId: HUB } as AimeatConfig, st, peers);
  app.use(router);
  server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  await new Promise<void>(r => { server.close(() => r()); });
  (st as unknown as SqliteStorage).close();
});

/** A peer of the tier sends a signed notice about a server. */
async function noticeFrom(nodeId: string, tier: PeerTier) {
  const keys = await generateKeyPair();
  const at = new Date().toISOString();
  peers.set(nodeId, {
    nodeId, url: tier === 'home' ? 'https://hc-0123456789abcdef.home.invalid' : `https://${nodeId}.example`,
    publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags(tier), tier,
  } as PeerInfo);
  const fields = { source_node: nodeId, target_node: 'aimeat-quay', advisory_type: 'ban', reason: 'It is not to be trusted.', evidence_hash: '', timestamp: at };
  const signed = trustNoticeSignString(fields);
  const res = await fetch(`${base}/v1/federation/trust-advisory`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, signature: await sign(keys.privateKey, signed), ...await audienceProof(keys.privateKey, signed, HUB) }),
  });
  const stored = await st.listMemory(`system@${HUB}`, { prefix: `trust_advisory:recv:${nodeId}:` });
  return { status: res.status, code: (await res.json() as { error?: { code?: string } }).error?.code, stored: stored.length };
}

describe('a signed trust notice', () => {
  it('of a person\'s home computer is refused and nothing is stored', async () => {
    expect(await noticeFrom('carols-laptop', 'home')).toEqual({ status: 403, code: 'POLICY_DENIED', stored: 0 });
  });

  it('of a server the operator has as a peer is stored for the operator', async () => {
    expect(await noticeFrom('aimeat-pier', 'member')).toEqual({ status: 201, code: undefined, stored: 1 });
    expect(await noticeFrom('aimeat-buoy', 'visiting')).toEqual({ status: 201, code: undefined, stored: 1 });
  });
});
