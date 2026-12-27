/**
 * @file test/unit/home-link-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a joined AIMEAT holds and reads for one home computer: requests that wait for a
 *   computer that reads nothing have a limit, one signed request does not read the record of every
 *   computer, and a computer hears of the account's organisms only while the permission may be used.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-link-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import type { AimeatConfig } from '../../src/config.js';
import { answerAccountAsk } from '../../src/services/home-link/account-access.js';
import { HomeConnection } from '../../src/services/home-link/internal/connection.js';
import { homeComputerOfPeer, homeComputers } from '../../src/services/home-link-record/store.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { homeUrlOf } from '../../src/utils/home-route.js';

const MB = 1024 * 1024;

/** A socket whose far end reads only what the test takes with `read`. */
class SlowSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  most = 0;
  terminated = false;
  send(b: Buffer) { this.bufferedAmount += b.byteLength; this.most = Math.max(this.most, this.bufferedAmount); }
  ping() { this.emit('pong'); }
  close() { /* the far end does not answer */ }
  terminate() { this.terminated = true; this.readyState = 3; }
  read(bytes: number) { this.bufferedAmount = Math.max(0, this.bufferedAmount - bytes); }
}

const open = () => {
  const ws = new SlowSocket();
  return { ws, c: new HomeConnection(ws as unknown as WebSocket, { leave: vi.fn(), close: vi.fn() }) };
};
const body = new Uint8Array(4 * MB);
const ask = (c: HomeConnection, signal?: AbortSignal) => c.send({ method: 'POST', path: '/v1/federation/message', headers: [], body, signal });

describe('requests that wait for a home computer', () => {
  it('have a limit in bytes: past it a request is refused and the memory does not grow', async () => {
    const { ws, c } = open();
    // Each caller gives up, which frees its place among the requests under way and none of the bytes.
    for (let n = 0; n < 40; n++) {
      const ctl = new AbortController();
      const p = ask(c, ctl.signal).catch(() => 'ended');
      ctl.abort();
      await p;
    }
    expect(ws.most).toBeLessThan(40 * MB);
    await expect(ask(c)).rejects.toThrow('fetch failed');
  });

  it('go again when the computer has read, and a slow computer keeps its connection', async () => {
    const { ws, c } = open();
    const sent = Array.from({ length: 12 }, () => ask(c).catch(() => 'refused'));
    void sent;
    const full = ws.bufferedAmount;
    c.beat();
    ws.read(2 * MB);
    c.beat();
    ws.read(2 * MB);
    c.beat();
    expect(ws.terminated).toBe(false);
    ws.read(full);
    void ask(c).catch(() => undefined);
    expect(ws.bufferedAmount).toBeGreaterThan(4 * MB - 1);
  });

  it('that arrive as fast as the computer reads do not end its connection, and stopping to read does', () => {
    const { ws, c } = open();
    const more = (n: number) => { for (let i = 0; i < n; i++) void ask(c).catch(() => undefined); };
    more(12);
    for (let round = 0; round < 6; round++) {
      c.beat();
      expect(ws.terminated).toBe(false);
      // It takes 12 MB, and new requests fill the room again and are refused past it.
      ws.read(12 * MB);
      more(5);
    }
    c.beat();
    more(2);
    c.beat();
    expect(ws.terminated).toBe(true);
  });

  it('end the connection of a computer that took nothing between two rounds', () => {
    const { ws, c } = open();
    for (let n = 0; n < 12; n++) void ask(c).catch(() => undefined);
    c.beat();
    expect(ws.terminated).toBe(false);
    c.beat();
    expect(ws.terminated).toBe(true);
  });
});

const HUB = 'aimeat-harbour';
const at = new Date().toISOString();

async function joined(st: Storage, n: number): Promise<PeerInfo> {
  const id = `hc_${String(n).padStart(16, '0')}`;
  const nodeId = `laptop-${n}`;
  const url = homeUrlOf(id);
  await homeComputers(st).create(`carol@${HUB}`, id, {
    id, name: 'Laptop', node_id: nodeId, approved_at: at,
    access: { ghii: `carol@${nodeId}`, created_at: at, rights: { write: true, notes: true, messages: true }, allowed_at: at },
  });
  await recordPeerOrigin(st, { nodeId, source: 'home-computer', by: `carol@${HUB}`, url, publicKey: 'k', proof: 'signed-request', requestedAt: at, provenAt: at });
  return { nodeId, url, publicKey: 'k', status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('home'), tier: 'home' } as PeerInfo;
}

async function withCarol(): Promise<Storage> {
  const st = new SqliteStorage(':memory:') as unknown as Storage;
  await st.createOwner({ name: 'carol', displayName: 'carol', publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  return st;
}

describe('one home computer\'s record', () => {
  it('is found without reading the record of every joined computer', async () => {
    const st = await withCarol();
    let peer!: PeerInfo;
    for (let n = 1; n <= 30; n++) peer = await joined(st, n);
    const lists = vi.spyOn(st, 'listMemory');
    expect(await homeComputerOfPeer(st, peer)).toMatchObject({ ownerGhii: `carol@${HUB}`, record: { node_id: 'laptop-30' } });
    const read = (await Promise.all(lists.mock.results.map(r => r.value as Promise<unknown[]>))).reduce((n, rows) => n + rows.length, 0);
    expect(read).toBe(0);
    expect(await homeComputerOfPeer(st, { ...peer, nodeId: 'another' })).toBeNull();
  });
});

describe('the organisms a home computer hears of', () => {
  const config = (over = {}) => ({ nodeId: HUB, homeComputersEnabled: true, homeComputersAccountAccess: true, ...over }) as unknown as AimeatConfig;
  it('are named while the permission may be used, and not when it is turned off or the account is closed', async () => {
    const st = await withCarol();
    const peer = await joined(st, 1);
    vi.spyOn(st, 'listMembershipsByGhii').mockResolvedValue([{ organismId: 'org-1', status: 'active', role: 'member' }] as never);
    vi.spyOn(st, 'organismNames').mockResolvedValue({ 'org-1': 'Harbour crew' });
    const asked = { body: { ask: 'status', ghii: 'carol@laptop-1', created_at: at }, peer } as never;
    const deps = (over = {}) => ({ config: config(over), storage: st, peers: new Map() }) as never;
    expect(await answerAccountAsk(deps(), asked)).toMatchObject({ enabled: true, organisms: [{ id: 'org-1', name: 'Harbour crew' }] });
    expect(await answerAccountAsk(deps({ homeComputersAccountAccess: false }), asked)).toMatchObject({ enabled: false, account: { ghii: `carol@${HUB}` }, organisms: [] });
    await st.updateOwner('carol', { disabledAt: new Date().toISOString() } as never);
    expect(await answerAccountAsk(deps(), asked)).toMatchObject({ account: { ghii: `carol@${HUB}` }, organisms: [] });
  });
});
