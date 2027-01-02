/**
 * @file test/unit/home-computer-relay.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's home computer may relay through the AIMEAT it joined (the relay gate and
 *   POST /v1/federation/route, real ones on an HTTP server in this process over a real storage):
 *   1. Its claim names an account of the computer itself or the account that joined it, nobody else.
 *   2. A call that goes on to another server goes in the name of the account that joined the computer, and
 *      takes the routing morsel from it, as that person's own call of the route does.
 *   3. Kept: a read of the joined AIMEAT itself, a member server's relay, and a call of the joined
 *      AIMEAT's person to their home computer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-computer-relay.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review, portion 88).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { Router } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { generateSessionId, initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { relayGate } from '../../src/middleware/relay-gate.js';
import { registerRoutingRoutes } from '../../src/routes/federation-sync/routing.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { buildRelayClaim, RELAY_HEADERS } from '../../src/services/federation/relay-claim.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { approveHomeComputer } from '../../src/services/home-link/ops.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { homeIdOf, setHomeTransport } from '../../src/utils/home-route.js';

const HUB = 'aimeat-harbour';
const HOME = 'carols-laptop';
const MEMBER = 'aimeat-pier';
const FAR = 'aimeat-quay';
const ROUTE = '/v1/federation/route';
type Keys = { publicKey: string; privateKey: string };

let st: Storage;
let config: AimeatConfig;
const peers = new Map<string, PeerInfo>();
const servers: Server[] = [];
let base = ''; let farUrl = '';
let home: Keys; let member: Keys;
let egress: string | undefined;
/** The callers named in the claims that reached the far server. */
let reached: string[] = [];

const listen = async (app: express.Express): Promise<string> => {
  const s = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
const row = (nodeId: string, url: string, publicKey: string): PeerInfo => {
  const at = new Date().toISOString();
  return { nodeId, url, publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('member'), tier: 'member' } as PeerInfo;
};

beforeAll(async () => {
  egress = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  config = { ...loadConfig().config, nodeId: HUB, baseUrl: 'https://harbour.example', homeComputersEnabled: true, homeComputersMaxPerAccount: 0 } as AimeatConfig;
  // The far server of these tests is on this machine.
  process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
  st = new SqliteStorage(':memory:') as unknown as Storage;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  initSessionAuth(st, config);
  [home, member] = [await generateKeyPair(), await generateKeyPair()];

  const far = express();
  far.use((req, res) => {
    reached.push((JSON.parse(Buffer.from(String(req.headers[RELAY_HEADERS.claim]), 'base64url').toString()) as { caller: string }).caller);
    res.json({ ok: true, data: { here: req.path } });
  });
  farUrl = await listen(far);

  const app = express();
  app.use(express.json({ verify: (r, _res, buf) => { (r as { rawBody?: Buffer }).rawBody = Buffer.from(buf); } }));
  app.use(relayGate(config, st, peers));
  const router = Router();
  registerRoutingRoutes(router, config, st, peers);
  app.use(router);
  app.get('/v1/catalogue', (_req, res) => { res.json({ ok: true, data: { offered: [] } }); });
  base = await listen(app);
}, 60_000);

afterAll(async () => {
  if (egress === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS; else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = egress;
  for (const s of servers) await new Promise<void>(r => { s.close(() => r()); });
  (st as unknown as SqliteStorage | undefined)?.close?.();
});

beforeEach(async () => {
  reached = [];
  peers.clear();
  for (const name of ['carol', 'bob']) {
    const at = new Date(Date.now() - 60_000).toISOString();
    if (!await st.getOwner(name)) {
      await st.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
      await st.createGHII({ ghii: `${name}@${HUB}`, username: name, nodeId: HUB, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    }
    await st.updateOwner(name, { disabledAt: null } as never);
    const has = await balance(name);
    if (has > 0) await st.debitBalance(`${name}@${HUB}`, has);
    await st.creditBalance(`${name}@${HUB}`, 5);
  }
  if (!await st.getFederationPeer(HOME)) {
    const carol = { isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner: 'carol', ownerGhii: `carol@${HUB}` } as unknown as CallerContext;
    const rq = { to: HUB, node_id: HOME, public_key: home.publicKey, name: 'Laptop', at: new Date().toISOString() };
    const joined = await approveHomeComputer({ config, storage: st, peers }, carol, encodeJoinRequest({ ...rq, signature: await sign(home.privateKey, joinRequestText(rq)) }));
    expect(joined).toMatchObject({ ok: true, status: 201 });
  }
  peers.set(HOME, { ...(await st.getFederationPeer(HOME))!, status: 'active' } as PeerInfo);
  peers.set(MEMBER, row(MEMBER, 'http://127.0.0.1:9', member.publicKey));
  peers.set(FAR, row(FAR, farUrl, (await generateKeyPair()).publicKey));
});

const balance = async (name: string): Promise<number> => (await st.getGHII(`${name}@${HUB}`))?.morselBalance ?? 0;

/** A relayed request as the peer `from` sends it, over plain HTTP, with the code that peer runs. */
async function relayed(from: string, keys: Keys, caller: string, method: string, path: string, body?: unknown) {
  const text = body === undefined ? null : JSON.stringify(body);
  const claim = await buildRelayClaim({ getNodeKey: async () => keys } as unknown as Storage, { nodeId: from } as AimeatConfig,
    { audience: HUB, method, path, caller, body: text, hops: 3 });
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-From': from, 'X-Relay-Hops': '3', ...claim }, ...(text === null ? {} : { body: text }),
  });
  return { status: res.status, body: await res.json() as { data?: Record<string, unknown>; error?: { code?: string } } };
}
const onward = { target_node: FAR, method: 'GET', path: '/v1/catalogue' };

describe('whom a home computer\'s relay may name', () => {
  it('nobody but its own accounts and the account that joined it: the far server gets no request', async () => {
    for (const caller of [`bob@${HUB}`, `claude#bob@${HUB}`, `dave@${MEMBER}`, `erin@${FAR}`, 'bob']) {
      const out = await relayed(HOME, home, caller, 'POST', ROUTE, onward);
      expect({ caller, status: out.status, code: out.body.error?.code }).toEqual({ caller, status: 403, code: 'RELAY_NOT_PERMITTED' });
    }
    expect((await relayed(HOME, home, `bob@${HUB}`, 'GET', '/v1/catalogue')).body.error?.code).toBe('RELAY_NOT_PERMITTED');
    expect(reached).toEqual([]);
    expect([await balance('carol'), await balance('bob')]).toEqual([5, 5]);
  });

  it('kept: a read of the joined AIMEAT itself, and it takes no morsel', async () => {
    for (const caller of [`alice@${HOME}`, `carol@${HUB}`]) {
      expect((await relayed(HOME, home, caller, 'GET', '/v1/catalogue')).status, caller).toBe(200);
    }
    expect(await balance('carol')).toBe(5);
  });
});

describe('a call that goes on from the joined AIMEAT', () => {
  it('goes in the name of the account that joined the computer and is paced on it', async () => {
    const out = await relayed(HOME, home, `alice@${HOME}`, 'POST', ROUTE, onward);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(reached).toEqual([`carol@${HUB}`]);
    expect([await balance('carol'), await balance('bob')]).toEqual([4, 5]);
  });

  it('stops when that account has no morsel left, as the person\'s own call does', async () => {
    await st.debitBalance(`carol@${HUB}`, 5);
    const out = await relayed(HOME, home, `alice@${HOME}`, 'POST', ROUTE, onward);
    expect({ status: out.status, code: out.body.error?.code }).toEqual({ status: 402, code: 'INSUFFICIENT_MORSELS' });
    expect((out.body.error as { message?: string }).message).toContain('POST /v1/wallet/request');
    expect(reached).toEqual([]);
  });

  it('stops when that account is not active, or the record of the computer is gone', async () => {
    await st.updateOwner('carol', { disabledAt: new Date().toISOString() } as never);
    expect((await relayed(HOME, home, `alice@${HOME}`, 'POST', ROUTE, onward)).body.error?.code).toBe('RELAY_NOT_PERMITTED');
    await st.updateOwner('carol', { disabledAt: null } as never);
    const records = homeComputers(st);
    const [held] = await records.list(`carol@${HUB}`);
    await records.delete(`carol@${HUB}`, held.value.id);
    expect((await relayed(HOME, home, `alice@${HOME}`, 'POST', ROUTE, onward)).body.error?.code).toBe('RELAY_NOT_PERMITTED');
    await records.create(`carol@${HUB}`, held.value.id, held.value);
    expect(reached).toEqual([]);
    expect((await relayed(HOME, home, `alice@${HOME}`, 'POST', ROUTE, onward)).status).toBe(200);
  });
});

describe('the other relays stay as they were', () => {
  it('a member server\'s relay is forwarded in the name it carries and takes no morsel here', async () => {
    const out = await relayed(MEMBER, member, `dave@${MEMBER}`, 'POST', ROUTE, onward);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(reached).toEqual([`dave@${MEMBER}`]);
    expect([await balance('carol'), await balance('bob')]).toEqual([5, 5]);
  });

  it('a person of the joined AIMEAT reads their home computer through the route', async () => {
    const asked: string[] = [];
    const off = setHomeTransport(homeIdOf(peers.get(HOME)!.url)!, async (r) => {
      asked.push(`${r.method} ${r.path}`);
      return new Response(JSON.stringify({ ok: true, data: { name: 'claude' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const token = await issueJWT({ sub: 'carol', owner: 'carol', node: HUB, roles: ['owner'], scopes: ['*'] }, 3600, generateSessionId());
    const res = await fetch(`${base}${ROUTE}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ target_node: HOME, method: 'GET', path: '/v1/agents/claude' }),
    });
    off();
    expect(res.status).toBe(200);
    expect(asked).toEqual(['GET /v1/agents/claude']);
    expect(await balance('carol')).toBe(4);
  });
});
