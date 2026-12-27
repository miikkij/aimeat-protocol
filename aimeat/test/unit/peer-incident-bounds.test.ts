/**
 * @file test/unit/peer-incident-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two ways another node's act could go unseen here:
 *     - F-177500586e: a process that could not read a registry again counted it as read, so a removed
 *       peer or a closed opening stayed in force there until the next change;
 *     - F-4896695e35: events about one node id past the bound were dropped with no word on the Security
 *       page, so whoever filled the places hid the one that mattered.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peer-incident-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createBusRelay, storedRegistryVersions } from '../../src/services/process/bus-relay.js';
import { refreshOpenings } from '../../src/services/internet-opening/opening-registry.js';
import { refreshAppDomains } from '../../src/services/app-domains-record/registry.js';
import { reportPeerIncident, type PeerIncident } from '../../src/services/peer/incidents.js';
import { listSecurityIncidents, resolveSecurityIncident } from '../../src/services/security-incident.js';
import { NS_PEER_ORIGIN } from '../../src/services/peer/origin.js';

const NODE = 'aimeat-unit-incidents';
const config = { nodeId: NODE } as AimeatConfig;
const fresh = (): Storage => new SqliteStorage(':memory:') as unknown as Storage;
afterEach(() => { vi.useRealTimers(); });

describe('F-177500586e: a registry whose read failed is read again', () => {
  function process(run: () => Promise<void | boolean>) {
    const rows = new Map<string, MemoryRecord>();
    const marks = storedRegistryVersions({
      getMemory: async (o: string, k: string) => rows.get(`${o}::${k}`) ?? null,
      setMemory: async (r: MemoryRecord) => { rows.set(`${r.ownerGaii}::${r.key}`, r); return r; },
    } as never, NODE);
    const relay = createBusRelay({
      wire: { send: async () => undefined }, nodeId: NODE, processId: 'B', versions: marks,
      reloads: [{ name: 'federation peers', domains: ['federation'], run }],
    });
    return { relay, marks };
  }

  for (const [how, fail] of [
    ['throws', () => { throw new Error('the database is away'); }],
    ['answers false', () => false],
  ] as const) {
    it(`when the read ${how}, the next resync reads it again, and then no more`, async () => {
      let reads = 0;
      let down = false;
      const { relay, marks } = process(async () => { reads++; if (down) return fail(); });
      await relay.resync();
      await marks.bump('federation');      // another process changed the peers, and its event was lost
      down = true;
      const before = reads;
      await relay.resync().catch(() => undefined);
      expect(reads).toBe(before + 1);
      down = false;
      await relay.resync();
      expect(reads).toBe(before + 2);
      await relay.resync();
      expect(reads).toBe(before + 2);
    });
  }

  it('the openings and the served addresses say whether they were read, and never throw', async () => {
    const storage = fresh();
    expect(await refreshOpenings({ storage, config } as never)).toBe(true);
    expect(await refreshAppDomains({ storage, config })).toBe(true);
    const away = new Proxy(storage, { get: (t, p) => (p === 'transaction' ? Reflect.get(t, p, t) : async () => { throw new Error('the database is away'); }) });
    expect(await refreshOpenings({ storage: away, config } as never)).toBe(false);
    expect(await refreshAppDomains({ storage: away, config })).toBe(false);
  });
});

describe('F-4896695e35: events past the bound are counted where the operator looks', () => {
  const held = (nodeId: string, key: string): PeerIncident => ({
    kind: 'id-held', nodeId, presented: { key, url: `https://${key}.example` }, other: { key: 'the-held-key' }, via: 'introduce', actor: nodeId,
  });
  const items = async (s: Storage) => (await listSecurityIncidents(s, config)).items;
  const more = async (s: Storage) => (await items(s)).filter(i => i.code === 'PEER_EVENTS_MORE');

  it('a burst about one node id gives a few entries one by one and one that counts the rest', async () => {
    const storage = fresh();
    for (let i = 0; i < 40; i++) await reportPeerIncident(storage, NODE, held('aimeat-bob', `key-${i}`));
    const all = await items(storage);
    expect(all.filter(i => i.code === 'PEER_ID_HELD')).toHaveLength(4);
    const counted = await more(storage);
    expect(counted).toHaveLength(1);
    expect(counted[0].detail).toMatch(/At least 32 more events about aimeat-bob/);
  });

  it('a burst about one id leaves the place of another id free', async () => {
    const storage = fresh();
    for (let i = 0; i < 12; i++) await reportPeerIncident(storage, NODE, held('aimeat-bob', `key-${i}`));
    await reportPeerIncident(storage, NODE, held('aimeat-carol', 'key-c'));
    expect((await items(storage)).some(i => i.code === 'PEER_ID_HELD' && i.detail.includes('aimeat-carol'))).toBe(true);
  });

  it('an entry the operator resolved comes back when the count doubles', async () => {
    const storage = fresh();
    for (let i = 0; i < 6; i++) await reportPeerIncident(storage, NODE, held('aimeat-bob', `key-${i}`));
    const [entry] = await more(storage);
    expect(await resolveSecurityIncident(storage, config, entry.id)).toMatchObject({ ok: true });
    for (let i = 6; i < 14; i++) await reportPeerIncident(storage, NODE, held('aimeat-bob', `key-${i}`));
    const again = await more(storage);
    expect(again).toHaveLength(1);
    expect(again[0].status).toBe('open');
  });

  it('after a week the places are free again, and the same event does not open a second entry while its first is open', async () => {
    const storage = fresh();
    for (let i = 0; i < 6; i++) await reportPeerIncident(storage, NODE, held('aimeat-bob', `key-${i}`));
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    for (const r of await storage.listMemory(NS_PEER_ORIGIN, { prefix: 'incident.' })) {
      const rec = (await storage.getMemory(NS_PEER_ORIGIN, r.key))!;
      await storage.setMemory({ ...rec, value: { ...(rec.value as object), at: old }, version: rec.version + 1 });
    }
    await reportPeerIncident(storage, NODE, held('aimeat-bob', 'key-0'));     // told already, still open
    expect((await items(storage)).filter(i => i.code === 'PEER_ID_HELD')).toHaveLength(4);
    await reportPeerIncident(storage, NODE, held('aimeat-bob', 'key-new'));
    expect((await items(storage)).filter(i => i.code === 'PEER_ID_HELD')).toHaveLength(5);
  });

  it('one event is one entry, however often it comes', async () => {
    const storage = fresh();
    for (let i = 0; i < 5; i++) await reportPeerIncident(storage, NODE, held('aimeat-bob', 'key-1'));
    expect(await items(storage)).toHaveLength(1);
  });
});
