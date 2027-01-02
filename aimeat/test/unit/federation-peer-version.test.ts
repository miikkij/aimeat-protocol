/**
 * @file test/unit/federation-peer-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The minimum protocol version of the network policy is compared with the version the peer
 *   states (Core 2027-01 FED-12). The peer states it in its discovery card, so a policy that asks for
 *   2026-11 admits a node whose card says 2027-01 and finds it eligible for promotion, and a card that
 *   says less, says nothing, cannot be read or is another node's card leaves the peer at v1. A version
 *   in a format this node cannot read is not ranked below the minimum. With the default minimum no card
 *   is read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-peer-version.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. On the source before the change the open join and the promotion never
 *     read a version, so a minimum above v1 refused every peer.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { coercePolicy, storeActivePolicy } from '../../src/services/federation/network-policy.js';

const NODE_ID = 'aimeat-local-001-dev';
type Keys = { publicKey: string; privateKey: string };
type Body = { data?: Record<string, unknown>; error?: { code?: string; details?: Record<string, unknown> } };
/** What the peer's server answers as its card: the fields of `data`, or null for a server with no card. */
type Card = Record<string, unknown> | null;

let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let far: http.Server;
let base = ''; let farUrl = ''; let opToken = '';
let PEER = ''; let n = 0; let keys: Keys;
let card: Card = null; let cardReads = 0;
const peers = new Map<string, PeerInfo>();

const listen = async (app: express.Express): Promise<http.Server> => {
  const s = http.createServer(app);
  await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
  return s;
};
const urlOf = (s: http.Server): string => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const kp = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationOpenJoin: true } as AimeatConfig;
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  opToken = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());
  const peerApp = express();
  peerApp.get('/.well-known/aimeat', (_req, res) => {
    cardReads++;
    if (card) res.json({ data: card }); else res.status(404).json({});
  });
  peerApp.use((_req, res) => { res.status(404).json({}); });
  far = await listen(peerApp);
  farUrl = urlOf(far);
  const app = express();
  app.use(express.json());
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  server = await listen(app);
  base = urlOf(server);
});

afterAll(async () => {
  for (const s of [server, far]) if (s) await new Promise<void>(resolve => s.close(() => resolve()));
  storage?.close?.();
});

beforeEach(async () => {
  PEER = `aimeat-version-${++n}`;
  peers.clear();
  keys = await generateKeyPair();
  config.federationOpenJoin = true;
  config.federationIntroductionsPerHour = 0;
  card = null;
  cardReads = 0;
});

const minimum = (min: string) => storeActivePolicy(storage, coercePolicy({
  auto_admit: { min_protocol_version: min },
  promotion_criteria: { min_protocol_version: min, min_availability_pct: 0, min_days_active: 0, min_successful_work: 0 },
}));
const cardOf = (protocol_version?: unknown, extra: Record<string, unknown> = {}): Card =>
  ({ node_id: PEER, public_key: keys.publicKey, ...(protocol_version === undefined ? {} : { protocol_version }), ...extra });

async function call(method: string, path: string, body?: unknown, token: string | null = opToken): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() as Body };
}

async function introduce(): Promise<[number, unknown]> {
  const timestamp = new Date().toISOString();
  const text = `${PEER}${farUrl}${timestamp}`;
  const r = await call('POST', '/v1/federation/peer/introduce', {
    node_id: PEER, node_url: farUrl, public_key: keys.publicKey, role: 'operator', timestamp,
    signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID),
  }, null);
  return [r.status, r.body.error?.code ?? r.body.data?.status];
}
const ADMITTED = [200, 'active'];
const WAITS = [202, 'pending'];

describe('an open join under a policy that asks for 2026-11', () => {
  beforeEach(() => minimum('2026-11'));

  it('admits a node whose card states 2026-11 or a later version', async () => {
    for (const stated of ['2026-11', '2027-01', '2031-06-01']) {
      PEER = `${PEER}x`;
      card = cardOf(stated);
      expect(await introduce(), stated).toEqual(ADMITTED);
      expect(peers.get(PEER)?.tier).toBe('visiting');
    }
  });

  it('does not rank a version it cannot read below the minimum', async () => {
    card = cardOf('spring-edition');
    expect(await introduce()).toEqual(ADMITTED);
  });

  it('leaves a node that states less, states nothing or has no card to the operator', async () => {
    const cards: Array<[string, () => Card]> = [
      ['an older version', () => cardOf('v1')],
      ['no version', () => cardOf()],
      ['a version that is not a text', () => cardOf(202701)],
      ['no card', () => null],
    ];
    for (const [what, make] of cards) {
      PEER = `${PEER}x`;
      card = make();
      expect(await introduce(), what).toEqual(WAITS);
      expect(peers.has(PEER), what).toBe(false);
    }
  });

  it('takes no version from a card of another node or under another key', async () => {
    const other = (await generateKeyPair()).publicKey;
    for (const extra of [{ node_id: 'aimeat-somebody-else' }, { public_key: other }]) {
      PEER = `${PEER}x`;
      card = cardOf('2027-01', extra);
      expect(await introduce()).toEqual(WAITS);
    }
  });

  it('counts an introduction once against the address, also when its card is read', async () => {
    config.federationIntroductionsPerHour = 2;
    const out: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      PEER = `${PEER}x`;
      card = i === 0 ? cardOf() : cardOf('2027-01');
      out.push(await introduce());
    }
    expect(out).toEqual([WAITS, ADMITTED, [429, 'TOO_MANY_INTRODUCTIONS']]);
    // The refused one made this node send nothing.
    expect(cardReads).toBe(2);
  });
});

it('no card is read when the minimum is v1, when the open join is off, or for a domain the policy refuses', async () => {
  await minimum('v1');
  expect(await introduce()).toEqual(ADMITTED);
  await minimum('2026-11');
  PEER = `${PEER}x`;
  card = cardOf('2027-01');
  config.federationOpenJoin = false;
  expect(await introduce()).toEqual(WAITS);
  config.federationOpenJoin = true;
  PEER = `${PEER}x`;
  await storeActivePolicy(storage, coercePolicy({ auto_admit: { min_protocol_version: '2026-11', domain_block: ['127.0.0.1'] } }));
  expect(await introduce()).toEqual(WAITS);
  expect(cardReads).toBe(0);
});

describe('the promotion of a visiting peer', () => {
  async function visiting(): Promise<void> {
    const now = new Date().toISOString();
    const row = { nodeId: PEER, url: farUrl, publicKey: keys.publicKey, status: 'active', addedAt: now, lastSeen: now, ...deriveTierFlags('visiting'), tier: 'visiting' } as PeerInfo;
    peers.set(PEER, row);
    await storage.saveFederationPeer(row);
  }
  const listed = async () => {
    const r = await call('GET', '/v1/federation/peers');
    const p = (r.body.data!.peers as Array<Record<string, unknown>>).find(x => x.node_id === PEER)!;
    return [p.promotion_eligible, p.promotion_failing];
  };
  const promote = () => call('POST', `/v1/federation/peers/${PEER}/promote`, {});

  it('measures the version the card states: the list and the promotion agree', async () => {
    await minimum('2026-11');
    await visiting();
    card = cardOf('2027-01');
    expect(await listed()).toEqual([true, []]);
    expect((await promote()).status).toBe(200);
    expect(peers.get(PEER)?.tier).toBe('member');
  });

  it('is refused for a card that states less, and passes at once when the peer was updated', async () => {
    await minimum('2026-11');
    await visiting();
    card = cardOf('v1');
    expect(await listed()).toEqual([false, ['protocol_version']]);
    const refused = await promote();
    expect([refused.status, refused.body.error?.details?.failing]).toEqual([409, ['protocol_version']]);
    card = cardOf('2027-01');
    expect((await promote()).status).toBe(200);
  });

  it('reads the card of a peer the operator placed on a private network', async () => {
    await minimum('2026-11');
    await visiting();
    card = cardOf('2027-01');
    const before = [process.env.AIMEAT_ALLOW_PRIVATE_EGRESS, process.env.AIMEAT_DEV_MODE];
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'false';
    process.env.AIMEAT_DEV_MODE = 'false';
    try {
      // The address of the peer is a private one to this node now, as a peer on an internal network is.
      expect(await listed()).toEqual([true, []]);
      expect((await promote()).status).toBe(200);
    } finally {
      for (const [i, name] of ['AIMEAT_ALLOW_PRIVATE_EGRESS', 'AIMEAT_DEV_MODE'].entries()) {
        if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i];
      }
    }
  });

  it('reads the card of a peer once for lists that follow each other, and never for the minimum v1', async () => {
    await minimum('v1');
    await visiting();
    expect(await listed()).toEqual([true, []]);
    expect(cardReads).toBe(0);
    await minimum('2026-11');
    card = cardOf('2027-01');
    await Promise.all([listed(), listed()]);
    await listed();
    expect(cardReads).toBe(1);
  });
});
