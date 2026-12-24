/**
 * @file test/unit/peer-public-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer this node reached at a public address is not reached at a private one when its name
 *   answers one later, and a peer the operator placed on a private network keeps working (utils/peer-fetch.ts,
 *   utils/public-origin.ts, services/federation/peer-address.ts; security review portion 46, F-e9993a9110).
 *   A real HTTP server on loopback stands for the internal host; the name resolution is this file's own.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peer-public-address.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const HOST = 'peer.example';
type Found = { address: string; family: number };
/** What the peer's name answers: the internal host. */
const found: Found[] = [{ address: '127.0.0.1', family: 4 }];
vi.mock('node:dns/promises', async original => {
  const real = await original<typeof import('node:dns/promises')>();
  const lookup = async (host: string, opts: never): Promise<unknown> => (host === HOST ? found : real.lookup(host, opts));
  return { ...real, lookup, default: { ...real, lookup } };
});
vi.mock('node:dns', async original => {
  const real = await original<typeof import('node:dns')>();
  const lookup = (host: string, opts: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void): void => {
    if (host === HOST) { if (opts?.all) cb(null, found); else cb(null, found[0]!.address, 4); } else (real.lookup as (...a: unknown[]) => void)(host, opts, cb);
  };
  return { ...real, lookup, default: { ...real, lookup } };
});
// The unguarded connect reads the name through the system, so the test's own dispatcher answers it.
import { Agent, setGlobalDispatcher, getGlobalDispatcher, type Dispatcher } from 'undici';

import { peerFetch } from '../../src/utils/peer-fetch.js';
import { forgetPublic, isPublicOrigin, reachedPublic } from '../../src/utils/public-origin.js';
import { keepPublicAddresses } from '../../src/services/federation/peer-address.js';
import type { PeerInfo } from '../../src/services/federation.js';

let server: Server;
let url = '';
let hits = 0;
let before: Dispatcher;
const env = { egress: process.env.AIMEAT_ALLOW_PRIVATE_EGRESS, dev: process.env.AIMEAT_DEV_MODE };

beforeAll(async () => {
  delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  delete process.env.AIMEAT_DEV_MODE;
  before = getGlobalDispatcher();
  setGlobalDispatcher(new Agent({ connect: { lookup: ((_h: string, o: { all?: boolean }, cb: (e: null, a: unknown, f?: number) => void) => { if (o?.all) cb(null, found); else cb(null, found[0]!.address, 4); }) as never } }));
  server = createServer((_req, res) => { hits++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', () => r()); });
  url = `http://${HOST}:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  setGlobalDispatcher(before);
  if (env.egress !== undefined) process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = env.egress;
  if (env.dev !== undefined) process.env.AIMEAT_DEV_MODE = env.dev;
  await new Promise<void>(r => { server.close(() => r()); });
});
beforeEach(() => { hits = 0; forgetPublic(url); });

const row = (extra: Partial<PeerInfo> = {}): PeerInfo => ({ nodeId: 'aimeat-named', url, publicKey: 'k', status: 'active', ...extra } as PeerInfo);
const saves: Array<{ at: unknown; patch: unknown }> = [];
const storage = { saveFederationPeer: async (p: PeerInfo, patch: unknown) => { saves.push({ at: p.reachedPublicAt, patch }); return true; } };

describe('a peer whose name answers a private address', () => {
  it('is not reached when its row says it was reached at a public one before', async () => {
    const stop = keepPublicAddresses(storage as never, new Map([['aimeat-named', row({ reachedPublicAt: '2026-12-01T00:00:00.000Z' })]]));
    const out = await peerFetch(`${url}/v1/federation/ping`, { method: 'POST', body: '{}' });
    stop();
    expect(out).toMatchObject({ ok: false, reason: 'unreachable', notSent: true });
    expect((out as { message: string }).message).toContain('had a public address before');
    expect(hits).toBe(0);
  });

  it('designed use: is reached when it never had a public one (a federation on a private network)', async () => {
    const stop = keepPublicAddresses(storage as never, new Map([['aimeat-named', row()]]));
    expect(await peerFetch(`${url}/v1/federation/ping`)).toMatchObject({ ok: true, status: 200 });
    stop();
    expect({ hits, noted: isPublicOrigin(url) }).toEqual({ hits: 1, noted: false });
  });

  it('designed use: is reached again once the operator gives its address again', async () => {
    const stop = keepPublicAddresses(storage as never, new Map([['aimeat-named', row({ reachedPublicAt: '2026-12-01T00:00:00.000Z' })]]));
    expect((await peerFetch(url)).ok).toBe(false);
    forgetPublic(url);   // PUT /v1/federation/peers/:nodeId { url }
    expect((await peerFetch(url)).ok).toBe(true);
    stop();
  });
});

describe('a peer reached at a public address', () => {
  it('gets the time on its row, once, and only that field is written', async () => {
    saves.length = 0;
    const peer = row();
    const stop = keepPublicAddresses(storage as never, new Map([['aimeat-named', peer], ['other', row({ nodeId: 'other', url: 'https://other.example' })]]));
    reachedPublic(`${url}/v1/federation/ping`);
    reachedPublic(`${url}/v1/federation/ping`);
    stop();
    expect(saves).toEqual([{ at: peer.reachedPublicAt, patch: { fields: ['reachedPublicAt'] } }]);
    expect(isPublicOrigin(url)).toBe(true);
  });

  it('an address that is a literal IP or this machine is never noted: it cannot change its answer', () => {
    for (const u of ['http://127.0.0.1:8080', 'http://[::1]:8080', 'http://localhost:8080', 'http://10.1.2.3']) {
      reachedPublic(u);
      expect(isPublicOrigin(u), u).toBe(false);
    }
  });
});
