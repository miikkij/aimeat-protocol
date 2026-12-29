/**
 * @file test/unit/saved-search-notice-pace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How often a saved search tells about shared folders. The first match is told at once, and
 *   so is another person's folder and another folder of the same person; a file renamed ten times in a
 *   row is one notice, and the rest comes in one more with the daily round, when it can be had still. A
 *   new file on a later day is told that day. A data package is told as before.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/saved-search-notice-pace.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { termsOfLicence } from '../../src/services/datapackage/reuse-terms.js';
import type { FolderRow } from '../../src/services/folder-share/lists.js';
import { tellAboutFolder } from '../../src/services/reuse/internal/notices.js';
import { heldIn, paced, released, type Paces } from '../../src/services/reuse/internal/watch-pace.js';
import { reuseWatch, reuseWatches } from '../../src/services/reuse/service.js';
import { runReuseDaily, tellWatchers } from '../../src/services/reuse/watches.js';
import { serviceRecords } from '../../src/services/service-records.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const HUB = 'folder-hub';
const at = '2026-12-24T12:00:00.000Z';
const HOUR = 3_600_000;

let st: SqliteStorage;
let deps: { config: AimeatConfig; storage: SqliteStorage };
const row = (owner: string, id: string, over: Partial<FolderRow['card']> = {}): FolderRow => ({
  ownerGhii: `${owner}@${HUB}`, computer: `hc_${owner}`, node_id: `laptop-${owner}`, computer_name: 'Laptop', pages: 0, taken_at: at, kept: {},
  card: { id, title: `Folder ${id.slice(-2)}`, description: '', licence: 'CC-BY-4.0', audience: { kind: 'members' }, files: 1, bytes: 1, version: 'a'.repeat(64), shared_at: at, ...over },
} as FolderRow);
/** The folder is shared, and these files are new in it. */
const news = async (r: FolderRow, ...fresh: string[]) => {
  const { ownerGhii, ...kept } = r;
  await serviceRecords(st, 'home.shared.').put(ownerGhii, `${kept.computer}.${kept.card.id}`, kept as never);
  await tellAboutFolder(deps, r, fresh);
};
const notices = async () => (await st.listMemory(`bob@${HUB}`, { prefix: 'notif.' })).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  .map(r => r.value as { type: string; title: string; body: string }).filter(n => n.type === 'reuse_watch');
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  st = new SqliteStorage(':memory:');
  for (const n of ['alice', 'bob', 'carol']) {
    await st.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await st.saveFederationPeer({ nodeId: `laptop-${n}`, url: `http://${n}.invalid`, publicKey: 'k', status: 'active', addedAt: at, lastSeen: new Date().toISOString() } as never);
  }
  deps = { storage: st, config: { ...loadConfig().config, nodeId: HUB, baseUrl: 'http://localhost:40050', reuseCatalogues: [], homeComputersEnabled: true, homeComputersFolders: true } };
  const said = await reuseWatch(deps, callerFromAuth({ sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] }, HUB, st), { q: 'harbour prices', where: ['here'] });
  if (!said.ok) throw new Error(said.code);
});
afterEach(() => { vi.useRealTimers(); st.close(); });

describe('a saved search and the folders of one person', () => {
  it('ten names of one file in a row are one notice, and the daily round tells the rest together', async () => {
    const r = row('alice', 'abcdef123401');
    for (let i = 0; i < 10; i++) { await news(r, `harbour prices ${i}.csv`); later(60_000); }
    expect((await notices()).map(n => n.title)).toEqual(['Found: Folder 01: harbour prices 0.csv']);
    await runReuseDaily(deps);
    const both = await notices();
    expect(both).toHaveLength(2);
    expect(both[1]).toMatchObject({ title: 'More found: Folder 01', body: expect.stringContaining('shared by alice: 9.') });
    later(HOUR);
    await runReuseDaily(deps);
    expect(await notices()).toHaveLength(2);
  });

  it('another person\'s folder, and another folder of the same person, are told at once', async () => {
    await news(row('alice', 'abcdef123401'), 'harbour prices 1.csv');
    await news(row('alice', 'abcdef123401'), 'harbour prices 2.csv');
    await news(row('carol', 'abcdef123402'), 'harbour prices.csv');
    await news(row('alice', 'abcdef123403'), 'harbour prices.csv');
    expect((await notices()).map(n => n.title).sort()).toEqual(['Found: Folder 01: harbour prices 1.csv', 'Found: Folder 02: harbour prices.csv', 'Found: Folder 03: harbour prices.csv']);
  });

  it('a new file on a later day is told that day, with the number that waited', async () => {
    const r = row('alice', 'abcdef123401');
    await news(r, 'harbour prices 1.csv');
    later(25 * HOUR);
    await news(r, 'harbour prices 2.csv');
    expect((await notices())[1]!.title).toBe('Found: Folder 01: harbour prices 2.csv');
    await news(r, 'harbour prices 3.csv', 'old harbour prices.csv');
    later(25 * HOUR);
    await news(r, 'harbour prices 4.csv');
    const all = await notices();
    expect(all).toHaveLength(3);
    expect(all[2]).toMatchObject({ title: 'More found: Folder 01: harbour prices 4.csv', body: expect.stringContaining('shared by alice: 3.') });
  });

  it('a folder shared again and again under a new id is told five times a day', async () => {
    for (let i = 10; i < 30; i++) await news(row('alice', `abcdef1234${i}`), 'harbour prices.csv');
    expect(await notices()).toHaveLength(5);
  });

  it('what waited is not told when the folder is gone, or its audience no longer has the person', async () => {
    const r = row('alice', 'abcdef123401');
    await news(r, 'harbour prices 1.csv');
    await news(r, 'harbour prices 2.csv');
    await news({ ...r, card: { ...r.card, audience: { kind: 'organisms', ids: ['org-club'] } } } as FolderRow, 'readme.txt');
    await runReuseDaily(deps);
    expect(await notices()).toHaveLength(1);
  });

  it('the person does not see how the search keeps count', async () => {
    await news(row('alice', 'abcdef123401'), 'harbour prices 1.csv');
    const o = await reuseWatches(deps, callerFromAuth({ sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] }, HUB, st));
    expect(o.ok && Object.keys(o.data.watches[0]!).sort()).toEqual(['asked_at', 'country', 'created_at', 'elsewhere', 'free', 'id', 'q', 'told', 'until', 'uses']);
    expect(o.ok && o.data.watches[0]!.told).toBe(1);
  });

  it('data packages of one person are each told at once, as before', async () => {
    for (let i = 0; i < 8; i++) {
      await tellWatchers(deps, {
        owner: 'alice', material: `pkg:alice/prices-${i}`, terms: termsOfLicence('CC-BY-4.0'), mayHave: async () => true,
        text: { title: `Harbour prices ${i}`, description: '', keywords: [], body: '' },
      });
    }
    expect(await notices()).toHaveLength(8);
  });
});

describe('the count a search keeps', () => {
  it('has an end in persons and in folders, and what is told is counted no more', () => {
    let p: Paces = {};
    for (let m = 0; m < 300; m++) p = paced(p, `maker${m}`, 'f', 1, 1_000_000 + m).paces;
    expect(Object.keys(p).length).toBeLessThanOrEqual(100);
    expect(p.maker299).toBeDefined();
    p = {};
    for (let f = 0; f < 300; f++) p = paced(p, 'alice', `folder${f}`, 2, 1_000_000).paces;
    expect(heldIn(p)).toHaveLength(1);
    expect(heldIn(p)[0]!.held.length).toBeLessThanOrEqual(20);
    const looked = heldIn(p)[0]!.held.map(([m]) => m);
    // A folder the round did not look at waits on.
    expect(heldIn(released(p, 'alice', looked.slice(1), ['folder7'], 2_000_000))[0]!.held).toEqual([[looked[0], 2]]);
    p = released(p, 'alice', looked, ['folder7'], 2_000_000);
    expect(heldIn(p)).toEqual([]);
    expect(paced(p, 'alice', 'folder7', 1, 2_000_000).tell).toBe(0);
    expect(paced(p, 'alice', 'folder7', 1, 2_000_000 + 25 * HOUR)).toMatchObject({ tell: 1 });
  });
});
