/**
 * @file test/unit/appdev-part-need.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one search over what an app can be composed of (src/services/appdev/internal/part-need.ts): a
 *   sentence in English, Finnish or Spanish finds the component that does it, a source that cannot be read
 *   does not silence the others, and a caller nobody named reads no Cultivar parts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-part-need.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — table() is not offered as a component that takes the data model.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { kitForNeed, partsForNeed, PARTS_MAX } from '../../src/services/appdev/internal/part-need.js';
import { KIT_DOES, KIT_NEED_WORDS } from '../../src/data/kit-need-words.js';
import { KIT_REFERENCE } from '../../src/services/builder/atelier-kit-reference.generated.js';
import { buildAppdevOverview } from '../../src/services/appdev/overview.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const config = { nodeId: 'n', baseUrl: 'https://node.example' } as unknown as AimeatConfig;
const best = (need: string) => kitForNeed(need).sort((a, b) => b.score - a.score).slice(0, 4).map((p) => p.id);

describe('a sentence finds the component that does it', () => {
  const cases: Array<[string, string]> = [
    ['show the places on a map and open one', 'map'],
    ['kuukauden kulut kaaviona', 'chart'],
    ['varaa huone tunniksi', 'schedule'],
    ['filter by status and search', 'filters'],
    ['kanban board of tasks', 'kanban'],
    ['kuitin kuvasta tekoäly ehdottaa kulut ja minä hyväksyn', 'proposals'],
    ['lista de tareas con fechas', 'records'],
    ['huoneiden varaukset viikolla', 'schedule'],
    ['kuka on lomalla milloinkin', 'plan'],
    ['projektin tehtävät sarakkeissa', 'kanban'],
    ['invoices about to fall due', 'queue'],
  ];
  for (const [need, id] of cases) it(`${need} → ${id}`, () => expect(best(need)).toContain(id));

  it('has words only for components the kit has', () => {
    expect(Object.keys(KIT_NEED_WORDS).filter((id) => !KIT_REFERENCE[id])).toEqual([]);
  });
});

describe('the one list', () => {
  it('has every source it could read, and names the ones it could not', async () => {
    const answer = await partsForNeed({ storage: {} as Storage, config }, 'print the week of bookings on paper as a PDF');
    expect(answer.unread).toEqual(['design-book']);
    expect(new Set(answer.items.map((i) => i.source))).toEqual(new Set(['component', 'library']));
    expect(answer.items.length).toBeLessThanOrEqual(PARTS_MAX);
    expect(answer.items.every((i) => i.guide && !('score' in i))).toBe(true);
  });
  it('says what each component does when the words name only the subject', async () => {
    const answer = await partsForNeed({ storage: new SqliteStorage(':memory:'), config }, 'koiran rokotukset ja eläinlääkärikäynnit');
    expect(answer.choose_from).toBe(KIT_DOES);
    expect(answer.note).toContain('choose_from');
    expect((await partsForNeed({ storage: new SqliteStorage(':memory:'), config }, 'places on a map')).choose_from).toBeUndefined();
    expect(Object.keys(KIT_DOES).sort()).toEqual(Object.entries(KIT_NEED_WORDS).filter(([, e]) => e.model).map(([id]) => id).sort());
  });
  it('marks as taking the data model only what does', () => {
    expect(KIT_NEED_WORDS.table!.model).toBeUndefined();
    expect(KIT_NEED_WORDS.records!.model).toBe(true);
  });
  it('says what to try when nothing matches', async () => {
    const answer = await partsForNeed({ storage: new SqliteStorage(':memory:'), config }, 'xyzzy frobnicate quux');
    expect([answer.items, answer.unread]).toEqual([[], undefined]);
    expect(answer.note).toContain('build-app-atelier/kit');
  });
  it('is answered alone when only the parts are asked for', async () => {
    const reader = { kind: 'ai', identity: 'alice@n', principal: 'alice@n', auth: { sub: 'alice', owner: 'alice', roles: ['owner'] }, warnings: [], show: async () => [], useForAi: async () => {} };
    const out = await buildAppdevOverview(new SqliteStorage(':memory:') as never, config, reader as never, { sections: ['parts'], needs: 'places on a map' });
    expect(Object.keys(out)).toEqual(['part_matches']);
  });
});
