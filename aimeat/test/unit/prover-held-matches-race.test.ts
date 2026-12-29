/**
 * @file test/unit/prover-held-matches-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A match in another folder of the same person that comes while the daily round tells what
 *   waited keeps waiting: it is told by the next round (services/reuse/watches.ts tellHeld).
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/prover-held-matches-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (change-prover, security review portion 90, G-5).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import type { FolderRow } from '../../src/services/folder-share/lists.js';
import { tellAboutFolder } from '../../src/services/reuse/internal/notices.js';
import { reuseWatch } from '../../src/services/reuse/service.js';
import { runReuseDaily } from '../../src/services/reuse/watches.js';
import { serviceRecords } from '../../src/services/service-records.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const HUB = 'folder-hub';
const at = '2026-12-24T12:00:00.000Z';
let st: SqliteStorage;
let deps: { config: AimeatConfig; storage: SqliteStorage };
const row = (id: string): FolderRow => ({
  ownerGhii: `alice@${HUB}`, computer: 'hc_alice', node_id: 'laptop-alice', computer_name: 'Laptop', pages: 0, taken_at: at, kept: {},
  card: { id, title: `Folder ${id.slice(-2)}`, description: '', licence: 'CC-BY-4.0', audience: { kind: 'members' }, files: 1, bytes: 1, version: 'a'.repeat(64), shared_at: at },
} as FolderRow);
const news = async (r: FolderRow, ...fresh: string[]) => {
  const { ownerGhii, ...kept } = r;
  await serviceRecords(st, 'home.shared.').put(ownerGhii, `${kept.computer}.${kept.card.id}`, kept as never);
  await tellAboutFolder(deps, r, fresh);
};
const notices = async () => (await st.listMemory(`bob@${HUB}`, { prefix: 'notif.' }))
  .map(r => r.value as { type: string; title: string; body: string }).filter(n => n.type === 'reuse_watch');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  st = new SqliteStorage(':memory:');
  for (const n of ['alice', 'bob']) await st.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await st.saveFederationPeer({ nodeId: 'laptop-alice', url: 'http://alice.invalid', publicKey: 'k', status: 'active', addedAt: at, lastSeen: new Date().toISOString() } as never);
  deps = { storage: st, config: { ...loadConfig().config, nodeId: HUB, baseUrl: 'http://localhost:40050', reuseCatalogues: [], homeComputersEnabled: true, homeComputersFolders: true } };
  const said = await reuseWatch(deps, callerFromAuth({ sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] }, HUB, st), { q: 'harbour prices', where: ['here'] });
  if (!said.ok) throw new Error(said.code);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); st.close(); });

for (const during of [false, true]) {
  it(`a match in a second folder that comes ${during ? 'during' : 'before'} the daily round is told by a round`, async () => {
    // Five folders were told today, so each later match waits.
    for (let i = 1; i <= 5; i++) await news(row(`abcdef12340${i}`), 'harbour prices.csv');
    await news(row('abcdef123401'), 'harbour prices 2.csv');
    expect(await notices()).toHaveLength(5);
    if (during) {
      const getOwner = st.getOwner.bind(st);
      let once = true;
      // The round asks whether bob may still have the first folder; the sixth folder arrives at that moment.
      let round = false;
      vi.spyOn(st, 'getOwner').mockImplementation(async (name: string) => {
        if (round && once && name === 'alice') { once = false; await news(row('abcdef123406'), 'harbour prices six.csv'); }
        return getOwner(name);
      });
      round = true;
    } else await news(row('abcdef123406'), 'harbour prices six.csv');
    await runReuseDaily(deps);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    await runReuseDaily(deps);
    const more = (await notices()).filter(n => n.title.startsWith('More found'));
    expect(more.map(n => Number(/alice: (\d+)\./.exec(n.body)?.[1])).reduce((a, b) => a + b, 0)).toBe(2);
  });
}
