/**
 * @file test/unit/federation-work-named-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Before a request for work, the provider's server is asked for the action's pacing amount. When
 *   its address comes from its membership credential, the operator of this node did not place it, so the
 *   request never arrives at a private address, also when the name answers one only after the check. A
 *   server with a direct link and a home computer are asked as before.
 *
 *   One listener on loopback stands for the server the name answers: the public one while `inside` is
 *   false, a host of the internal network after that. It has no such action, so a request that arrived
 *   ends in ACTION_NOT_FOUND.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-work-named-address.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, setGlobalDispatcher, getGlobalDispatcher, type Dispatcher } from 'undici';

const HOST = 'member.example';
/** `publicFor`: how many more lookups answer the public address before the name turns to an internal one. */
const name = vi.hoisted(() => ({ inside: false, publicFor: Infinity, credentialUrl: '' }));

type Cb = (e: Error | null, a: unknown, f?: number) => void;
const toListener = (o: { all?: boolean } | undefined, cb: Cb): void => {
  if (o?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4);
};

vi.mock('node:dns/promises', async (original) => {
  const real = await original<typeof import('node:dns/promises')>();
  const lookup = async (host: string, opts: never): Promise<unknown> => {
    if (host !== HOST) return real.lookup(host, opts);
    if (name.publicFor-- <= 0) name.inside = true;
    return [{ address: name.inside ? '10.0.0.5' : '93.184.216.34', family: 4 }];
  };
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
vi.mock('../../src/services/federation/network/relay-send.js', async (original) => ({
  ...await original<typeof import('../../src/services/federation/network/relay-send.js')>(),
  findMember: async () => (name.credentialUrl ? { credential: { node_url: name.credentialUrl } } : null),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { createRemoteWork } from '../../src/services/federation/work/requester.js';
import { homeUrlOf, setHomeTransport } from '../../src/utils/home-route.js';

const PROVIDER = 'aimeat-unit-na-provider';
const PATH = `/v1/actions/${encodeURIComponent(`bob@${PROVIDER}`)}/act`;
const config = { nodeId: 'aimeat-unit-na-own', baseUrl: 'https://own.example', federationTimeoutMs: 2_000, burnRate: 0 } as never;
const env = { egress: process.env.AIMEAT_ALLOW_PRIVATE_EGRESS, dev: process.env.AIMEAT_DEV_MODE };
let server: Server;
let port = 0;
let storage: Storage;
let before: Dispatcher;
/** The requests that arrived, each with where the name led at that moment. */
const arrived: string[] = [];

beforeAll(async () => {
  before = getGlobalDispatcher();
  // The unguarded connect reads the name through the system, which leads to the listener as well.
  setGlobalDispatcher(new Agent({ connect: { lookup: ((_h: string, o: { all?: boolean }, cb: Cb) => toListener(o, cb)) as never } }));
  server = createServer((req, res) => {
    arrived.push(`${name.inside ? 'inside' : 'public'} ${req.method} ${req.url}`);
    res.statusCode = 404;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'No such action.' } }));
  });
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', () => r()); });
  port = (server.address() as AddressInfo).port;
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
}, 60_000);
afterAll(async () => {
  setGlobalDispatcher(before);
  if (env.egress === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS; else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = env.egress;
  if (env.dev === undefined) delete process.env.AIMEAT_DEV_MODE; else process.env.AIMEAT_DEV_MODE = env.dev;
  await new Promise<void>(r => { server.close(() => r()); });
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});
beforeEach(() => {
  delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  delete process.env.AIMEAT_DEV_MODE;
  arrived.length = 0;
  Object.assign(name, { inside: false, publicFor: Infinity, credentialUrl: '' });
});

const ask = (link?: string) => createRemoteWork(
  { storage, config, peers: new Map(link ? [[PROVIDER, { nodeId: PROVIDER, url: link, status: 'active', allowRouting: true } as PeerInfo]] : []) },
  'alice@aimeat-unit-na-own', PROVIDER, { action_id: 'act', provider_gaii: `bob@${PROVIDER}`, input: {} },
);

describe('the pacing amount at an address a membership credential names', () => {
  it('is not asked at an internal address that the name answers after the check', async () => {
    name.credentialUrl = `http://${HOST}:${port}`;
    name.publicFor = 1;
    expect(await ask()).toMatchObject({ status: 502, code: 'REMOTE_UNREACHABLE' });
    expect(name.inside).toBe(true);
    expect(arrived).toEqual([]);
  });

  it('is asked at a public address', async () => {
    name.credentialUrl = `http://${HOST}:${port}`;
    expect(await ask()).toMatchObject({ status: 404, code: 'ACTION_NOT_FOUND' });
    expect(arrived).toEqual([`public GET ${PATH}`]);
  });
});

describe('a server with a direct link', () => {
  it('is asked at the address its operator placed, on this machine when the node allows that', async () => {
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
    expect(await ask(`http://127.0.0.1:${port}`)).toMatchObject({ status: 404, code: 'ACTION_NOT_FOUND' });
    expect(arrived).toEqual([`public GET ${PATH}`]);
  });

  it('that is a home computer is asked through the connection it holds open', async () => {
    const asked: string[] = [];
    const close = setHomeTransport('hc_00000000000000aa', async (request) => {
      asked.push(`${request.method} ${request.path}`);
      return new Response('{}', { status: 404 });
    });
    try {
      for (const way of ['link', 'credential'] as const) {
        if (way === 'credential') name.credentialUrl = homeUrlOf('hc_00000000000000aa');
        expect(await ask(way === 'link' ? homeUrlOf('hc_00000000000000aa') : undefined), way).toMatchObject({ code: 'ACTION_NOT_FOUND' });
      }
    } finally {
      close();
    }
    expect(asked).toEqual([`GET ${PATH}`, `GET ${PATH}`]);
    expect(arrived).toEqual([]);
  });
});
