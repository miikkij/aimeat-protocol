/**
 * @file test/unit/compliance-app-maps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance reads of the apps' data maps: a map of an unexpected shape stays its own
 *   app's matter, a word is known only when the node lists it, a long map takes a bounded time, every
 *   app is read, and an entry of the register names one app by one rule.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-app-maps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { complianceStore, ghii, NODE, personalRow, type ComplianceStore } from './compliance-apps-fixture.js';
import { buildComplianceReport } from '../../src/services/compliance-report/report.js';
import { appsOverview } from '../../src/services/compliance-report/internal/apps-overview.js';
import { appAiGaps } from '../../src/services/compliance-report/internal/app-ai-gaps.js';
import { unansweredApps } from '../../src/services/compliance/ask-makers.js';
import { appReach } from '../../src/services/compliance/app-reach.js';
import { appAiSignals } from '../../src/services/data-map-record/app-signals.js';
import { inEea, transfersOf } from '../../src/services/compliance/derived.js';
import { draftRegisterFromActivity } from '../../src/services/compliance/draft.js';
import { USECASES_KEY } from '../../src/services/compliance-record/register.js';
import { liaFacts } from '../../src/services/compliance/internal/lia-draft.js';
import type { DataMap } from '../../src/services/data-map-record/data-map-types.js';
import type { Storage } from '../../src/storage/interface.js';

const mapOf = (over: Record<string, unknown>): DataMap => ({
  spec: 'aimeat.datamap/2', what: 'an app', usedFor: 'things', form: 'one-person', arrangement: '', machinery: [], leaves: [],
  held: [], elsewhere: [], source: 'declared', at: '2026-01-01T00:00:00Z', ...over,
} as unknown as DataMap);

let s: ComplianceStore;
beforeAll(async () => {
  s = await complianceStore();
  await s.person('alice', { roles: ['owner', 'operator'] });
  await s.person('bob');
  await s.app('alice', 'good.html', { map: { held: [personalRow('good.v1')] } });
  await s.app('bob', 'odd.html', { map: { held: [null, 7, personalRow('odd.v1')], what: 7, usedFor: undefined, leaves: 'none' } });
  await s.app('bob', 'helper.html', { posture: { usesAi: true }, map: {} });
});

describe('a data map of an unexpected shape', () => {
  it('does not stop the node report, and the other apps keep their answers (F-69c6e23fb5)', async () => {
    const report = await buildComplianceReport(s.storage, s.config);
    const apps = report.processing!.apps.map(a => a.app);
    expect(apps).toEqual(expect.arrayContaining(['alice/good.html', 'bob/odd.html']));
    expect(report.processing!.apps.find(a => a.app === 'alice/good.html')!.personal).toBe(true);
  });

  it('does not stop the drafted use cases, and an app that cannot be read is named in the notes', async () => {
    const drafted = (d: { usecases: Array<{ apps?: string[] }> }) => d.usecases.flatMap(u => u.apps ?? []);
    await s.app('bob', 'ai-odd.html', { posture: { usesAi: true }, map: { held: [null, personalRow('x.v1')], what: 7, usedFor: ['a'], aiAct: 'yes' } });
    try {
      expect(drafted(await draftRegisterFromActivity(s.storage, s.config))).toEqual(expect.arrayContaining(['bob/ai-odd.html', 'bob/helper.html']));
      const broken = new Proxy(s.storage, { get(t, k) {
        const v = Reflect.get(t, k) as unknown;
        if (typeof v !== 'function') return v;
        // A function is no stored value: the reader that copies the record throws.
        if (k === 'getMemoryByKeysAnyOwner') return async (keys: string[]) => (await t.getMemoryByKeysAnyOwner(keys)).map(r => (r.key.includes('ai-odd') ? { ...r, value: () => 0 } : r));
        return (v as (...a: unknown[]) => unknown).bind(t);
      } }) as Storage;
      const draft = await draftRegisterFromActivity(broken, s.config);
      expect(drafted(draft)).toEqual(['bob/helper.html']);
      expect(draft.notes.join(' ')).toContain('bob/ai-odd.html');
      // The report names it once, and the other apps keep their gaps.
      const { gaps } = (await buildComplianceReport(broken, s.config)).processing!;
      expect(gaps.filter(g => g.kind === 'app-data-map-not-read').map(g => g.evidence)).toEqual([expect.objectContaining({ owner: 'bob', app: 'ai-odd.html' })]);
      expect(gaps.some(g => g.kind === 'app-personal-data-without-register' && g.evidence?.app === 'good.html')).toBe(true);
    } finally {
      await s.storage.deleteApp(ghii('bob'), 'ai-odd.html');
    }
  });

  it('an app whose record cannot be read is a gap of its own', async () => {
    const broken = new Proxy(s.storage, { get(t, k) {
      const v = Reflect.get(t, k) as unknown;
      if (typeof v !== 'function') return v;
      if (k === 'getMemory') return async (o: string, key: string) => { if (key.includes('helper')) throw new Error('the record cannot be read'); return t.getMemory(o, key); };
      return (v as (...a: unknown[]) => unknown).bind(t);
    } }) as Storage;
    const { apps } = await appsOverview({ storage: broken, config: s.config });
    expect(apps.map(a => a.app).sort()).toEqual(['alice/good.html', 'bob/helper.html', 'bob/odd.html']);
    expect(apps.find(a => a.app === 'bob/helper.html')).toMatchObject({ reach: 'unknown', unread: true });
    const gaps = await appAiGaps(broken, s.config, []);
    expect(gaps).toEqual([expect.objectContaining({ kind: 'app-data-map-not-read', evidence: expect.objectContaining({ owner: 'bob', app: 'helper.html' }) })]);
  });
});

describe('a word of a data map', () => {
  it.each(['constructor', 'toString', '__proto__'])('that no list holds cannot be read: %s (F-aae18d10f1)', (word) => {
    expect(appReach(mapOf({ held: [personalRow('a.v1', { where: word, readers: 'owner-only' })] })).unreadable).toHaveLength(1);
    expect(appReach(mapOf({ held: [personalRow('a.v1', { where: 'owner-memory-private', readers: word })] })).unreadable).toHaveLength(1);
    const ai = appAiSignals(mapOf({ held: [personalRow('a.v1', { domains: [word, 'employment'] })] }), { usesAi: true });
    expect(ai.annex3?.basis?.domain).toBe('employment');
  });

  it('that a list holds reads as before', () => {
    const r = appReach(mapOf({ held: [personalRow('a.v1')] }));
    expect(r.unreadable).toEqual([]);
    expect(r.reach).toBe('exposed');
  });
});

describe('the balancing test\'s facts (C2)', () => {
  it('take a row marked true as personal data, and pass over an entry that is no row', () => {
    const map = mapOf({ usedFor: 7, held: [null, personalRow('a.v1', { personalData: true, usedFor: 'speed-only' }), personalRow('b.v1', { personalData: false })] });
    const reading = { map, app: null, needs: [], mapDomains: [], reach: { reach: 'team' }, signals: { usesAi: false, aiEvidence: [] } };
    const facts = liaFacts(s.config, reading as never, { id: 'r', title: 'R', type: 'personal' } as never, 'en');
    expect(facts.dataCategories).toEqual(['a.v1: a.v1']);
    expect(facts.minimisation).toHaveLength(1);
  });
});

describe('the country of a processor (F-3499dd1bb4)', () => {
  it.each([['United States, Ireland', false], ['Finland and India', false], ['Sweden Central (EU/EEA)', true], ['FI', true], ['Finland, Sweden', true]])(
    '%s: inside the EEA is %s', (country, inside) => {
      expect(inEea(country)).toBe(inside);
      const listed = transfersOf([{ id: 'p', name: 'P', country }] as never);
      expect(listed).toHaveLength(inside ? 0 : 1);
    });
});

describe('a very long data map (F-0a4967408f)', () => {
  it('matches the text of the app once, whatever the number of rows', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => personalRow(`k${i}.v1`));
    const text = 'plain words about a garden '.repeat(1_500);
    const cost = (n: number): number => {
      const map = mapOf({ what: text, held: rows(n) });
      // The quickest of five: what else the machine does then changes little.
      return Math.min(...Array.from({ length: 5 }, () => {
        const from = performance.now();
        appAiSignals(map, { usesAi: true });
        return performance.now() - from;
      }));
    };
    cost(1);
    // The old search ran every pattern on the whole text again for every row.
    expect(cost(400)).toBeLessThan(40 * Math.max(cost(1), 2));
  });

  it('says that a part of the map was not read', () => {
    expect(appAiSignals(mapOf({ what: 'x '.repeat(30_000), held: [personalRow('a.v1')] }), { usesAi: true })).toMatchObject({ partlyRead: true });
    expect(appAiSignals(mapOf({ held: [personalRow('a.v1', { holds: 'salary and work shifts of employees' })] }), { usesAi: true }))
      .not.toHaveProperty('partlyRead');
  });

  it('still finds the domain the text of the app names', () => {
    const ai = appAiSignals(mapOf({ what: 'Ratings of employees', held: [personalRow('a.v1')] }), { usesAi: true });
    expect(ai.domains.map(d => d.domain)).toContain('employment');
  });
});

describe('the apps a compliance read covers', () => {
  it('are all of them, not the first 1000 (F-1b810a1210)', async () => {
    const many = 1_003;
    const { apps } = await s.storage.listApps({ adminView: true, limit: 1000 });
    const one = apps.find(a => a.filename === 'helper.html')!;
    const all = Array.from({ length: many }, (_, i) => ({ ...one, filename: `app-${i}.html` }));
    const big = new Proxy(s.storage, { get(t, k) {
      const v = Reflect.get(t, k) as unknown;
      if (k === 'listApps') return async (o: { limit?: number; offset?: number } = {}) => ({ apps: all.slice(o.offset ?? 0, (o.offset ?? 0) + (o.limit ?? 100)), total: many });
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    } }) as Storage;
    expect((await appsOverview({ storage: big, config: s.config })).apps).toHaveLength(many);
    expect((await appAiGaps(big, s.config, [])).length).toBe(many);
  });

  it('are named by one rule in the gap and in the message to the maker (C6)', async () => {
    // A name without its extension, or in other letter case, stands for the app; it was missing in one list only.
    for (const ref of ['bob/helper', 'bob/Helper.html', 'bob/helper.html']) {
      const usecase = { id: 'uc-1', title: 'Helper', apps: [ref] };
      expect((await appAiGaps(s.storage, s.config, [usecase])).map(g => g.kind), ref).toEqual([]);
    }
    const other = { id: 'uc-1', title: 'Helper', apps: ['alice/helper.html'] };
    expect((await appAiGaps(s.storage, s.config, [other]))).toHaveLength(1);
    expect((await unansweredApps(s.storage, s.config)).map(a => a.ref)).toContain('bob/helper.html');
  });

  it('are named by the same rule in the drafted use cases (C6)', async () => {
    for (const ref of ['bob/helper', 'bob/Helper.html', 'bob/helper.html']) {
      await s.system(USECASES_KEY, { usecases: [{ id: 'uc-1', title: 'Helper', apps: [ref] }] });
      expect((await draftRegisterFromActivity(s.storage, s.config)).usecases.flatMap(u => u.apps ?? []), ref).toEqual([]);
    }
    // Two apps whose names differ in letter case only are two apps: an entry covers the one it names.
    await s.app('bob', 'HELPER.html', { posture: { usesAi: true } });
    await s.system(USECASES_KEY, { usecases: [{ id: 'uc-1', title: 'Helper', apps: ['bob/helper.html'] }] });
    expect((await draftRegisterFromActivity(s.storage, s.config)).usecases.flatMap(u => u.apps ?? [])).toEqual(['bob/HELPER.html']);
    await s.storage.deleteApp(ghii('bob'), 'HELPER.html');
    await s.system(USECASES_KEY, { usecases: [] });
  });

  it('of one owner are that owner\'s only', async () => {
    const report = await buildComplianceReport(s.storage, s.config, { ownerGhii: ghii('alice') });
    expect(JSON.stringify(report.gaps)).not.toContain('bob');
    expect(report.scope).toMatchObject({ ring: 'owner', node_id: NODE });
  });
});
