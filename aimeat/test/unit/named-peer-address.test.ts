/**
 * @file test/unit/named-peer-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An address another party names (a hub to join, a partner hub) is checked, its card is read,
 *   and then a request goes to it. When its name answers a private address by then, the request never
 *   arrives there. Until 2026-12-24 peerFetch read that answer as "a peer the operator placed on a private
 *   network" and connected without the guard (code scanning 1936).
 *
 *   One listener on loopback stands for the server the name answers: the public one while `inside` is
 *   false, a host of the internal network after that. The guard and the system's own lookup both lead to it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/named-peer-address.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (code scanning 1936).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, setGlobalDispatcher, getGlobalDispatcher, type Dispatcher } from 'undici';

const HOST = 'hub.example';
/** Does the name answer an address of the internal network now? */
const name = vi.hoisted(() => ({ inside: false }));

type Cb = (e: Error | null, a: unknown, f?: number) => void;
const toListener = (o: { all?: boolean } | undefined, cb: Cb): void => {
  if (o?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4);
};

vi.mock('node:dns/promises', async (original) => {
  const real = await original<typeof import('node:dns/promises')>();
  const lookup = async (host: string, opts: never): Promise<unknown> => (host === HOST
    ? [{ address: name.inside ? '10.0.0.5' : '93.184.216.34', family: 4 }] : real.lookup(host, opts));
  return { ...real, lookup, default: { ...real, lookup } };
});
vi.mock('../../src/utils/outbound-connect-guard.js', async (original) => {
  const real = await original<typeof import('../../src/utils/outbound-connect-guard.js')>();
  const agent = new Agent({ connect: { lookup: ((host: string, o: { all?: boolean }, cb: Cb) => {
    if (name.inside) cb(Object.assign(new Error(`Fetch blocked: ${host} resolved to a private address when the connection was opened`), { code: real.CONNECT_BLOCKED }), []);
    else toListener(o, cb);
  }) as never } });
  return { ...real, guardedDispatcher: () => agent };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { peerFetch } from '../../src/utils/peer-fetch.js';
import { forgetPublic } from '../../src/utils/public-origin.js';
import { readNodeCard } from '../../src/services/node/card.js';
import { joinNetwork } from '../../src/services/federation/network/member.js';
import { sendToHub } from '../../src/services/federation/network/internal/agreement-send.js';

let server: Server;
let url = '';
let storage: Storage;
let before: Dispatcher;
/** The requests that arrived, each with where the name led at that moment. */
const arrived: string[] = [];
/** Set: the name answers an internal address from the moment the card was served. */
let turnsAfterCard = false;
const env = { egress: process.env.AIMEAT_ALLOW_PRIVATE_EGRESS, dev: process.env.AIMEAT_DEV_MODE };
const config = { nodeId: 'aimeat-unit-own', baseUrl: 'https://own.example', federationTimeoutMs: 2_000 } as never;

beforeAll(async () => {
  delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  delete process.env.AIMEAT_DEV_MODE;
  before = getGlobalDispatcher();
  // The unguarded connect reads the name through the system, which leads to the listener as well.
  setGlobalDispatcher(new Agent({ connect: { lookup: ((_h: string, o: { all?: boolean }, cb: Cb) => toListener(o, cb)) as never } }));
  server = createServer((req, res) => {
    arrived.push(`${name.inside ? 'inside' : 'public'} ${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/.well-known/aimeat') {
      if (turnsAfterCard) name.inside = true;
      res.end(JSON.stringify({ data: { node_id: 'aimeat-unit-hub', public_key: 'hub-key' } }));
      return;
    }
    if (req.url === '/v1/federation/peer/introduce') { res.statusCode = 409; res.end(JSON.stringify({ error: { code: 'HUB_SAYS_NO', message: 'The hub answered.' } })); return; }
    res.end(JSON.stringify({ data: { taken: true } }));
  });
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', () => r()); });
  url = `http://${HOST}:${(server.address() as AddressInfo).port}`;
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const keys = await generateKeyPair();
  await storage.setNodeKey(keys.publicKey, keys.privateKey);
}, 60_000);
afterAll(async () => {
  setGlobalDispatcher(before);
  if (env.egress !== undefined) process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = env.egress;
  if (env.dev !== undefined) process.env.AIMEAT_DEV_MODE = env.dev;
  await new Promise<void>(r => { server.close(() => r()); });
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});
beforeEach(() => { arrived.length = 0; name.inside = false; turnsAfterCard = false; forgetPublic(url); });

const propose = () => sendToHub({ storage, config }, url, 'aimeat-unit-hub', '/v1/federation/agreements/proposal', { agreement_id: 'agr-12345678' });
const join = () => joinNetwork({ storage, config, peers: new Map() }, { hubUrl: url, network: 'avoin' });

describe('a request to an address another party named', () => {
  it('a join does not follow the hub\'s name to an internal address after its card was read', async () => {
    turnsAfterCard = true;
    expect(await join()).toMatchObject({ ok: false, status: 502, code: 'HUB_UNREACHABLE' });
    expect(arrived).toEqual(['public GET /.well-known/aimeat']);
  });

  it('an agreement message does not reach a partner hub whose name answers an internal address', async () => {
    name.inside = true;
    expect(await propose()).toMatchObject({ ok: false, status: 502, code: 'HUB_UNREACHABLE' });
    expect(arrived).toEqual([]);
  });

  it('a node whose card was read at a public address is not reached at an internal one after it', async () => {
    expect(await readNodeCard(url, 2_000)).toMatchObject({ ok: true, nodeId: 'aimeat-unit-hub' });
    name.inside = true;
    expect(await peerFetch(`${url}/v1/federation/ping`, { method: 'POST', body: '{}' })).toMatchObject({ ok: false, reason: 'unreachable', notSent: true });
    expect(arrived).toEqual(['public GET /.well-known/aimeat']);
  });
});

describe('the designed use stays', () => {
  it('a join reaches a hub at a public address, and the hub\'s own refusal comes back', async () => {
    expect(await join()).toMatchObject({ ok: false, message: 'The hub answered.' });
    expect(arrived).toEqual(['public GET /.well-known/aimeat', 'public POST /v1/federation/peer/introduce']);
  });

  it('an agreement message reaches the partner hub and brings its answer', async () => {
    expect(await propose()).toEqual({ ok: true, data: { taken: true } });
  });

  it('a peer the operator placed on a private network, never seen at a public address, is reached', async () => {
    name.inside = true;
    expect(await peerFetch(`${url}/v1/federation/ping`)).toMatchObject({ ok: true, status: 200 });
    expect(arrived).toEqual(['inside GET /v1/federation/ping']);
  });
});
