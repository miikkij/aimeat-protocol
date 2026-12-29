/**
 * @file test/unit/saved-search-new-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description New files of a shared folder against the saved searches and open requests of a node, at the
 *   size the limits allow: a folder of a hundred thousand files, and searches with many alternatives.
 *   The event loop gets its turns while the names are matched; one new file among all of them gives its
 *   person exactly one notice; a search with several alternatives is met by any of them; and the answer
 *   is the same as the rule written out word by word (`byTheRule`) gives. Counted, never timed.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/saved-search-new-files.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { termsOfLicence } from '../../src/services/datapackage/reuse-terms.js';
import type { FolderRow } from '../../src/services/folder-share/lists.js';
import { matchNews, type News } from '../../src/services/reuse/internal/match-news.js';
import { tellAboutFolder } from '../../src/services/reuse/internal/notices.js';
import { reuseWatch } from '../../src/services/reuse/service.js';
import { serviceRecords } from '../../src/services/service-records.js';
import { purposeQuery, rankByPurpose } from '../../src/services/text-match/purpose-match.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const HUB = 'folder-hub';
const at = '2026-12-24T12:00:00.000Z';
const photos = (n: number): string[] => Array.from({ length: n }, (_, i) => `photos/2024/trip ${i % 97}/IMG_${String(i).padStart(6, '0')}.jpg`);

/** How many turns the event loop got while the work ran. */
async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
  const state = { turns: 0, on: true };
  const tick = (): void => { state.turns++; if (state.on) setImmediate(tick); };
  setImmediate(tick);
  await work();
  state.on = false;
  return state.turns;
}

describe('the notices of a shared folder', () => {
  let st: SqliteStorage;
  let deps: { config: AimeatConfig; storage: SqliteStorage };
  const row = (over: Partial<FolderRow['card']> = {}): FolderRow => ({
    ownerGhii: `alice@${HUB}`, computer: 'hc_00112233445566bb', node_id: 'laptop', computer_name: 'Laptop', pages: 0, taken_at: at, kept: {},
    card: { id: 'abcdef123456', title: 'Photographs', description: 'Trips by the sea', licence: 'CC-BY-4.0', audience: { kind: 'members' }, files: 1, bytes: 1, version: 'a'.repeat(64), shared_at: at, ...over },
  } as FolderRow);
  /** The folder is shared on this node, as its computer's list says. */
  const shared = ({ ownerGhii, ...kept }: FolderRow) => serviceRecords(st, 'home.shared.').put(ownerGhii, `${kept.computer}.${kept.card.id}`, kept as never);
  const watch = async (name: string, q: string) => {
    const said = await reuseWatch(deps, callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, HUB, st), { q, where: ['here'] });
    if (!said.ok) throw new Error(said.code);
  };
  const notices = async (name: string) => (await st.listMemory(`${name}@${HUB}`, { prefix: 'notif.' })).map(r => r.value as { type: string; title: string }).filter(n => n.type === 'reuse_watch');

  beforeEach(async () => {
    st = new SqliteStorage(':memory:');
    for (const n of ['alice', 'bob', 'carol', 'dave']) await st.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: at });
    deps = { storage: st, config: { ...loadConfig().config, nodeId: HUB, baseUrl: 'http://localhost:40050', reuseCatalogues: [], homeComputersEnabled: true, homeComputersFolders: true } };
    await shared(row());
  });
  afterEach(() => { st.close(); });

  it('leave the event loop its turns while a large list is matched against searches with many alternatives', async () => {
    for (const name of ['bob', 'carol']) {
      for (let i = 0; i < 3; i++) await watch(name, Array.from({ length: 25 }, (_, k) => `zebra${i}${k} quokka${k}`).join(','));
    }
    expect(await turnsDuring(() => tellAboutFolder(deps, row(), photos(10_000)))).toBeGreaterThan(5);
    expect(await notices('bob')).toEqual([]);
  });

  it('one new file among a hundred thousand that meets the search gives exactly one notice', async () => {
    await watch('bob', 'harbour prices');
    await watch('carol', 'ferry timetable, harbour prices');
    await watch('dave', 'tractor manual');
    const fresh = photos(100_000);
    fresh.splice(87_654, 0, 'notes/harbour prices 2025.csv');
    await tellAboutFolder(deps, row(), fresh);
    expect((await notices('bob')).map(n => n.title)).toEqual(['Found: Photographs: notes/harbour prices 2025.csv']);
    expect(await notices('carol')).toHaveLength(1);
    expect(await notices('dave')).toEqual([]);
    await tellAboutFolder(deps, row(), fresh);
    expect(await notices('bob')).toHaveLength(1);
  }, 60_000);

  it('are not sent for a folder whose share ended while its names were matched', async () => {
    await watch('bob', 'harbour prices');
    const telling = tellAboutFolder(deps, row(), [...photos(20_000), 'harbour prices.csv']);
    await serviceRecords(st, 'home.shared.').delete(`alice@${HUB}`, `${row().computer}.${row().card.id}`);
    await telling;
    expect(await notices('bob')).toEqual([]);
  });
});

describe('what of the new material meets a search', () => {
  /** The rule, one search and one file at a time. */
  const byTheRule = (parts: readonly string[], news: News): string | null => {
    const any = (text: News['text']): boolean => parts.some((p) => {
      const query = purposeQuery(p);
      if (!query) return false;
      const [hit] = rankByPurpose([text], query, t => ({ name: t.title, tags: t.keywords, lead: t.description, body: t.body }));
      const n = query.words.length;
      return hit!.met >= Math.max(Math.min(2, n), Math.ceil(n * 0.3));
    });
    if (any(news.text)) return news.text.title;
    const file = news.fresh?.find(p => any({ ...news.text, body: p }));
    return file === undefined ? null : `${news.text.title}: ${file}`;
  };

  it('is the same as the rule says, on many texts of words that nearly meet', async () => {
    let seed = 7;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const starts = ['harb', 'harbo', 'price', 'pri', 'laske', 'laskent', 'sched', 'ab', 'x', 'pyörä', 'cycl', 'sata'];
    const ends = ['', 'our', 's', 'ing', 'es', 'ed', 'y', 'nta', 'ule', 'uling', 'laskenta', 'i', 'mama', 'ma'];
    const word = (): string => (next(5) === 0 ? starts[next(starts.length)]! : '') + starts[next(starts.length)]! + ends[next(ends.length)]!;
    const words = (n: number): string => Array.from({ length: n }, word).join(' ');
    let met = 0;
    for (let round = 0; round < 120; round++) {
      const asks = Array.from({ length: 6 }, () => Array.from({ length: 1 + next(4) }, () => words(1 + next(7))));
      const news = {
        owner: 'alice', material: 'folder:alice/x', terms: termsOfLicence('CC-BY-4.0'), mayHave: async () => true,
        text: { title: words(next(3)), description: words(next(3)), keywords: next(2) ? [word()] : [], body: '' },
        fresh: Array.from({ length: next(12) }, () => `${words(1 + next(3)).replace(/ /g, '/')}_${word()}.csv`),
      } as News;
      const got = await matchNews(asks, news);
      const want = asks.map(a => byTheRule(a, news));
      expect(got.map(h => h?.title ?? null)).toEqual(want);
      met += want.filter(Boolean).length;
    }
    // Both answers came often enough for the comparison to mean something.
    expect(met).toBeGreaterThan(100);
    expect(met).toBeLessThan(620);
  });

  it('counts the new files that meet it, and names the first of them', async () => {
    const news = {
      owner: 'alice', material: 'folder:alice/x', terms: termsOfLicence('CC-BY-4.0'), mayHave: async () => true,
      text: { title: 'Photographs', description: '', keywords: [], body: '' },
      fresh: ['a.jpg', 'harbour prices 2.csv', 'harbour prices 1.csv', 'prices/harbour.csv'],
    } as News;
    expect(await matchNews([['harbour prices'], ['photographs'], ['']], news)).toMatchObject([
      { title: 'Photographs: harbour prices 2.csv', files: 3 }, { title: 'Photographs', files: 0 }, null,
    ].map(h => (h ? expect.objectContaining(h) : null)));
  });
});
