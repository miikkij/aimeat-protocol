/**
 * @file test/unit/app-sources.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the people of each app came from (services/visibility/app-sources.ts): what a
 *   link's author may name and what is never kept, the caps that hold a month record under the value
 *   ceiling when the links are made up, and the counter end to end on SQLite and, when DATABASE_URL is
 *   set, on PostgreSQL: two processes' counts add up, the opt-out and the owner's switch hold, the
 *   month past the retention goes, and an erased account leaves no record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-sources.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, people, twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { classifyChannel, sourceNameOf } from '../../src/services/visibility/channel.js';
import { cleanLabel, countSource, labelOf, mergeSources, readAppSources, type AppSourcesDelta } from '../../src/services/visibility/app-sources.js';
import { countVisit, flushVisibility } from '../../src/services/visibility/visibility-counter.js';
import { setVisibilitySettings } from '../../src/services/visibility/visibility-settings.js';
import {
  APP_SOURCES_PREFIX, MAX_LABELS_PER_APP, MAX_LABELS_PER_MONTH, MAX_SOURCE_APPS_PER_MONTH, appSourcesMonthKey, emptyAppSourcesMonth,
} from '../../src/models/app-source-schemas.js';
import { dayOf, monthOf } from '../../src/models/signal-schemas.js';

requirePostgresWhenAsked('app-sources');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = {} as AimeatConfig;
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const today = (): string => dayOf(new Date().toISOString());
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

describe('the name of a source', () => {
  const nameOf = (referer: string | null, utmSource: string | null = null): string | null => {
    const args = { referer, utmSource, selfHosts: ['node.example'] };
    return sourceNameOf(args, classifyChannel(args));
  };

  it('names an AI, a network and a search engine whichever way they show', () => {
    expect(nameOf('https://chatgpt.com/c/1')).toBe('chatgpt');
    expect(nameOf('https://lnkd.in/x')).toBe('linkedin');
    expect(nameOf('https://www.linkedin.com/feed/')).toBe('linkedin');
    expect(nameOf(null, 'LinkedIn')).toBe('linkedin');
    expect(nameOf(null, 'fb')).toBe('facebook');
    expect(nameOf('https://www.google.fi/')).toBe('google');
    expect(nameOf('https://search.brave.com/')).toBe('brave');
    expect(nameOf(null, 'spring-newsletter')).toBe('spring-newsletter');
  });

  it('never gives the host of another site, or of this one', () => {
    expect(nameOf('https://mail.private-company.example/inbox/42')).toBeNull();
    expect(nameOf('https://app.node.example/other')).toBeNull();
    expect(nameOf(null)).toBeNull();
  });
});

describe('what may be kept of a link', () => {
  it('keeps a name in one spelling', () => {
    expect(cleanLabel('  Spring Launch 2026 ')).toBe('spring-launch-2026');
    expect(cleanLabel('Kevään_kampanja')).toBe('kevaan_kampanja');
    expect(labelOf('linkedin', 'launch')).toBe('linkedin|launch');
    expect(labelOf(null, 'launch')).toBe('|launch');
    expect(labelOf(null, null)).toBeNull();
    expect(labelOf('a|b', 'c|d')).toBe('a-b|c-d');
  });

  it('keeps `other` for a value that could name one person, and for a key no record may hold', () => {
    for (const bad of ['alice@example.com', 'alice%40example.com', '0401234567', '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      'deadbeefdeadbeefdeadbeef', '__proto__', 'constructor', '***', 'x'.repeat(61)]) expect(cleanLabel(bad), bad).toBe('other');
  });
});

describe('the caps', () => {
  it('holds a month of made-up links under the value ceiling, and counts every person', () => {
    const rec = emptyAppSourcesMonth('2026-12', '2026-12-01T00:00:00.000Z');
    let put = 0;
    for (let day = 1; day <= 31; day++) {
      const delta: AppSourcesDelta = new Map();
      for (let a = 0; a < MAX_SOURCE_APPS_PER_MONTH + 20; a++) {
        for (let l = 0; l < 4; l++) {
          countSource(delta, `an-app-with-a-rather-long-name-${a}.html`, 'referral', `source-${day}-${a}-${l}|campaign-${day}`);
          put++;
        }
      }
      mergeSources(rec, `2026-12-${String(day).padStart(2, '0')}`, delta);
    }
    expect(Object.keys(rec.apps)).toHaveLength(MAX_SOURCE_APPS_PER_MONTH);
    const labels = Object.values(rec.apps).map((a) => Object.keys(a.s ?? {}));
    expect(Math.max(...labels.map((l) => l.length))).toBeLessThanOrEqual(MAX_LABELS_PER_APP + 1);
    // Every app may hold the one shared name `other` past the cap.
    expect(labels.flat().filter((l) => l !== 'other|').length).toBeLessThanOrEqual(MAX_LABELS_PER_MONTH);
    const counted = Object.values(rec.apps).flatMap((a) => Object.values(a.d)).reduce((n, d) => n + (d.referral ?? 0), 0);
    const labelled = Object.values(rec.apps).flatMap((a) => Object.values(a.s ?? {})).flatMap((d) => Object.values(d)).reduce((n, v) => n + v, 0);
    expect(counted + rec.appsOther).toBe(put);
    expect(labelled).toBe(counted);
    expect(JSON.stringify(rec).length).toBeLessThan(900 * 1024);
  });

  it('keeps the waiting counts of one app under its cap', () => {
    const delta: AppSourcesDelta = new Map();
    for (let i = 0; i < 1000; i++) countSource(delta, 'app.html', 'referral', `s${i}|`);
    expect(Object.keys(delta.get('app.html')!.labels).length).toBeLessThanOrEqual(MAX_LABELS_PER_APP + 1);
    expect(Object.values(delta.get('app.html')!.labels).reduce((a, b) => a + b, 0)).toBe(1000);
  });
});

describe.each(names)('%s: the sources of an owner\'s apps', (provider) => {
  const st = (): Storage => storageOf(provider) as Storage;
  const keys = async (ghii: string): Promise<string[]> => (await st().listMemory(ghii, { prefix: APP_SOURCES_PREFIX })).map((r) => r.key);
  const visit = (ownerGaii: string, over: Partial<Parameters<typeof countVisit>[2]> = {}): void =>
    countVisit(st(), config, { ownerGaii, target: 'app.html', app: true, userAgent: CHROME, ...over });

  it('counts people by channel, source and campaign, and keeps nothing else of the address', async () => {
    const p = await people(st());
    visit(p.aliceGhii, { utmSource: 'linkedin', utmCampaign: 'Launch' });
    visit(p.aliceGhii, { utmSource: 'linkedin', utmCampaign: 'Launch' });
    visit(p.aliceGhii, { referer: 'https://www.google.com/search?q=private+words' });
    visit(p.aliceGhii, { referer: 'https://intranet.private-company.example/page' });
    visit(p.aliceGhii, { userAgent: 'GPTBot/1.2', utmSource: 'linkedin' });            // a machine comes from nowhere
    visit(p.aliceGhii, { utmSource: 'linkedin', optedOut: true });                      // counted in the total only
    visit(p.aliceGhii, { target: 'portfolio', app: false, utmSource: 'linkedin' });    // no app
    await settle();
    await flushVisibility(st());
    const r = await readAppSources(st(), p.aliceGhii, today(), today());
    expect(r.since).toBe(today());
    expect([...r.apps.keys()]).toEqual(['app.html']);
    expect(r.apps.get('app.html')!.channels).toEqual({ ai: 0, search: 1, social: 2, referral: 1, direct: 0, internal: 0 });
    expect(r.apps.get('app.html')!.labels).toEqual([
      { source: 'linkedin', campaign: 'launch', people: 2, days: { [today()]: 2 } },
      { source: 'google', campaign: '', people: 1, days: { [today()]: 1 } },
    ]);
    expect(JSON.stringify((await st().getMemory(p.aliceGhii, appSourcesMonthKey(monthOf(today()))))?.value)).not.toMatch(/private|intranet|search\?/);
    expect((await readAppSources(st(), p.bobGhii, today(), today())).since).toBeNull();
  });

  it('adds the counts of two processes, and says when counting began outside the window', async () => {
    const p = await people(st());
    vi.resetModules();
    const other = await import('../../src/services/visibility/visibility-counter.js');
    for (let i = 0; i < 5; i++) {
      visit(p.aliceGhii, { utmSource: 'x' });
      other.countVisit(st(), config, { ownerGaii: p.aliceGhii, target: 'app.html', app: true, userAgent: CHROME, utmSource: 'x' });
    }
    await settle();
    await Promise.all([flushVisibility(st()), other.flushVisibility(st())]);
    expect((await readAppSources(st(), p.aliceGhii, today(), today())).apps.get('app.html')!.labels[0]).toMatchObject({ source: 'x', people: 10 });

    const old = { ...emptyAppSourcesMonth('2026-01', '2026-01-05T00:00:00.000Z'), apps: { 'app.html': { d: { '05': { direct: 3 } } } } };
    const at = '2026-01-05T00:00:00.000Z';
    await st().setMemory({ key: appSourcesMonthKey('2026-01'), ownerGaii: p.aliceGhii, value: old as never, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    const r = await readAppSources(st(), p.aliceGhii, today(), today());
    expect(r.since).toBe('2026-01-05');
    expect(r.apps.get('app.html')!.channels.direct).toBe(0);
  });

  it('counts nothing for an owner who switched counting off', async () => {
    const p = await people(st());
    await setVisibilitySettings(st(), p.bobGhii, { enabled: false });
    visit(p.bobGhii, { utmSource: 'linkedin' });
    await settle();
    await flushVisibility(st());
    expect(await keys(p.bobGhii)).toEqual([]);
  });

  it('drops the months past the thirteen it keeps when a new month begins', async () => {
    const p = await people(st());
    const at = '2024-01-01T00:00:00.000Z';
    const months = ['2024-01', ...Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}`)];
    for (const m of months) {
      await st().setMemory({ key: appSourcesMonthKey(m), ownerGaii: p.aliceGhii, value: emptyAppSourcesMonth(m, at) as never, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    }
    visit(p.aliceGhii);
    await settle();
    await flushVisibility(st());
    const left = await keys(p.aliceGhii);
    expect(left).toHaveLength(13);
    expect(left).not.toContain(appSourcesMonthKey('2024-01'));
  });

  it('leaves no record when an erasure on another process runs between the read of the owner and the write', async () => {
    const s = st();
    const p = await people(s);
    vi.resetModules();
    const other = await import('../../src/services/visibility/visibility-counter.js');
    other.countVisit(s, config, { ownerGaii: p.aliceGhii, target: 'app.html', app: true, userAgent: CHROME, utmSource: 'x' });
    await settle();
    const held = holdFirst(s, 'createMemoryIfAbsent', 'before', (a) => String((a[0] as { key: string }).key).startsWith(APP_SOURCES_PREFIX));
    try {
      const merge = other.flushVisibility(s);
      await held.began;
      await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
      held.release();
      await merge;
    } finally { held.restore(); }
    expect(await keys(p.aliceGhii)).toEqual([]);
  });
});
