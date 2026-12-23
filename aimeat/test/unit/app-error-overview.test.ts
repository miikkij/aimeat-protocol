/**
 * @file test/unit/app-error-overview.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The uncaught page errors of many apps in one read (services/app/error-overview.ts).
 *   Proved here: apps come the one that broke last first, each with its counts and at most APP_ITEMS
 *   newest errors without their stacks; a record with no error is left out; the node's read leaves an
 *   agent's namespace out and says when it read fewer records than the node holds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-error-overview.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The operator's mark, robots' errors apart, and the 30 days; the clock is fixed.
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { APP_ITEMS, appErrorSummary, nodeAppErrorsOverview, ownerAppErrorsOverview } from '../../src/services/app/error-overview.js';
import { appErrorsKey } from '../../src/services/app/error-reports.js';
import { reviewAppErrors, sweepOldAppErrors } from '../../src/services/app/error-review.js';

// The records carry fixed dates, and an error older than 30 days is not shown.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T00:00:00Z') }); });
afterAll(() => { vi.useRealTimers(); });

const config = { baseUrl: 'https://node.example/' } as any;
const item = (message: string, last: string) => ({ kind: 'error', message, source: '', line: 1, col: 1, stack: 'secret stack', sig: message, count: 2, first_seen: last, last_seen: last, versions: { 1: 2 } });
const rec = (owner: string, app: string, items: unknown[]) => ({ ownerGaii: owner, key: appErrorsKey(app), value: { v: 1, app, total: items.length * 2, items, notified_at: null } });

const records = [
  rec('alice@node-1', 'old.html', [item('Old', '2026-12-01T00:00:00Z')]),
  rec('alice@node-1', 'new.html', Array.from({ length: 8 }, (_, i) => item(`E${i}`, `2026-12-2${i % 2}T0${i}:00:00Z`))),
  rec('alice@node-1', 'cleared.html', []),
  rec('bob@node-1', 'bobs.html', [item('Bob', '2026-12-15T00:00:00Z')]),
  rec('claude#alice@node-1', 'agent.html', [item('Agent', '2026-12-30T00:00:00Z')]),
];

const storage = {
  async listMemory(owner: string, opts: { prefix?: string }) { return records.filter(r => r.ownerGaii === owner && r.key.startsWith(opts.prefix ?? '')); },
  async listAllMemory(opts: { prefix?: string; limit?: number }) {
    const all = records.filter(r => r.key.startsWith(opts.prefix ?? ''));
    return { items: all.slice(0, opts.limit ?? all.length), total: all.length };
  },
} as any;

describe('one app as a summary', () => {
  it('carries the counts, the newest APP_ITEMS errors without their stacks and the app\'s errors page', () => {
    const s = appErrorSummary(records[1], config)!;
    expect(s).toMatchObject({ owner: 'alice', app: 'new.html', total: 16, distinct: 8, last_seen: '2026-12-21T07:00:00Z' });
    expect(s.items).toHaveLength(APP_ITEMS);
    expect(s.items.every(i => !('stack' in i))).toBe(true);
    expect(s.url).toBe('https://node.example/v1/appcat?app=alice%2Fnew.html&section=errors');
  });
  it('leaves out a record with no error and a key that is not an error record', () => {
    expect(appErrorSummary(records[2], config)).toBeNull();
    expect(appErrorSummary({ ownerGaii: 'alice@node-1', key: 'other.key', value: {} }, config)).toBeNull();
  });
});

describe('the owner\'s apps and the node\'s', () => {
  it('lists only the owner\'s own apps with errors, the one that broke last first', async () => {
    const out = await ownerAppErrorsOverview(storage, config, 'alice@node-1');
    expect(out.apps.map(a => a.app)).toEqual(['new.html', 'old.html']);
    expect(out.total_apps).toBe(2);
  });
  it('lists every owner\'s apps for the operator, leaves an agent\'s namespace out, and says when it read fewer records', async () => {
    const all = await nodeAppErrorsOverview(storage, config);
    expect(all.apps.map(a => `${a.owner}/${a.app}`)).toEqual(['alice/new.html', 'bob/bobs.html', 'alice/old.html']);
    expect(all.truncated).toBe(false);
    const few = await nodeAppErrorsOverview(storage, config, 2);
    expect(few).toMatchObject({ records: 5, truncated: true });
  });
});

/** A storage of versioned records, with the calls the review and the daily job make. */
function versioned(rows: any[]) {
  const mem = new Map<string, any>(rows.map(r => [`${r.ownerGaii}|${r.key}`, { version: 1, createdAt: '', updatedAt: '', visibility: 'owner', tags: [], ...r }]));
  return {
    mem,
    async getMemory(o: string, k: string) { return mem.get(`${o}|${k}`) ?? null; },
    async setMemoryIfVersion(r: any, v: number) { const c = mem.get(`${r.ownerGaii}|${r.key}`); if (c?.version !== v) return false; mem.set(`${r.ownerGaii}|${r.key}`, r); return true; },
    async createMemoryIfAbsent() { throw new Error('the review and the daily job make no record'); },
    async appFilenamesAmong(_o: string, names: string[]) { return names.filter(n => n === 'shop.html'); },
    async listMemory(o: string, q: any) { return [...mem.values()].filter(r => r.ownerGaii === o && r.key.startsWith(q.prefix)); },
    async listAllMemory(q: any) { const all = [...mem.values()].filter(r => r.key.startsWith(q.prefix)); return { items: all.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? all.length)), total: all.length }; },
  } as any;
}
const NODE = { ...config, nodeId: 'node-1' } as any;
const robot = (message: string, last: string) => ({ ...item(message, last), browsers: { 'bot: googlebot': 2 } });

describe('the operator\'s mark', () => {
  it('hides the app from the operator only, and the app returns with the errors seen after the mark', async () => {
    const s = versioned([rec('alice@node-1', 'shop.html', [item('First', '2026-12-20T10:00:00.000Z')])]);
    expect(await reviewAppErrors(s, NODE, { owner: 'alice', app: 'shop.html', until: '2026-12-20T10:00:00.000Z' })).toEqual({ answer: { owner: 'alice', app: 'shop.html', reviewed_at: '2026-12-20T10:00:00.000Z' } });
    expect(await nodeAppErrorsOverview(s, NODE)).toMatchObject({ apps: [], total_apps: 0, reviewed_apps: 1 });
    expect((await ownerAppErrorsOverview(s, NODE, 'alice@node-1')).apps[0]!.items.map(i => i.message)).toEqual(['First']);
    const r = [...s.mem.values()][0];
    r.value.items.push(item('Second', '2026-12-20T10:00:01.000Z'));
    const after = await nodeAppErrorsOverview(s, NODE);
    expect(after.apps[0]!.items.map(i => i.message)).toEqual(['Second']);
    expect(after.reviewed_apps).toBe(0);
  });
  it('keeps the later mark, holds a future time to now, and refuses a time it cannot read and an app with no errors', async () => {
    const s = versioned([rec('alice@node-1', 'shop.html', [item('First', '2026-12-20T10:00:00.000Z')])]);
    expect(await reviewAppErrors(s, NODE, { owner: 'alice', app: 'shop.html', until: '2099-01-01T00:00:00Z' })).toMatchObject({ answer: { reviewed_at: '2026-12-31T00:00:00.000Z' } });
    expect(await reviewAppErrors(s, NODE, { owner: 'alice', app: 'shop.html', until: '2026-12-01T00:00:00Z' })).toMatchObject({ answer: { reviewed_at: '2026-12-31T00:00:00.000Z' } });
    expect(await reviewAppErrors(s, NODE, { owner: 'alice', app: 'shop.html', until: 'yesterday' })).toMatchObject({ refusal: { status: 400 } });
    expect(await reviewAppErrors(s, NODE, { owner: 'bob', app: 'shop.html' })).toMatchObject({ refusal: { status: 404 } });
    expect(s.mem.size).toBe(1);
  });
});

describe('the mark and the list size', () => {
  it('takes no mark from the future, which the app\'s owner could write into their own record', async () => {
    const r = rec('alice@node-1', 'shop.html', [item('Hidden', '2026-12-20T10:00:00.000Z')]);
    (r.value as any).reviewed_at = '9999-01-01T00:00:00.000Z';
    const s = versioned([r]);
    expect((await nodeAppErrorsOverview(s, NODE)).apps.map(a => a.app)).toEqual(['shop.html']);
    expect(await reviewAppErrors(s, NODE, { owner: 'alice', app: 'shop.html', until: '2026-12-20T10:00:00.000Z' })).toMatchObject({ answer: { reviewed_at: '2026-12-20T10:00:00.000Z' } });
    expect((await nodeAppErrorsOverview(s, NODE)).reviewed_apps).toBe(1);
  });
  it('counts the limit in apps that are shown, so a marked app takes no place', async () => {
    const marked = rec('alice@node-1', 'shop.html', [item('Seen', '2026-12-20T10:00:00.000Z')]);
    (marked.value as any).reviewed_at = '2026-12-21T00:00:00.000Z';
    const s = versioned([marked, rec('bob@node-1', 'b.html', [item('Open', '2026-12-19T00:00:00Z')])]);
    expect(await nodeAppErrorsOverview(s, NODE, 1)).toMatchObject({ apps: [{ app: 'b.html' }], total_apps: 1, reviewed_apps: 1, truncated: false });
  });
});

describe('robots and age', () => {
  it('puts errors only robots met apart from people\'s', async () => {
    const mixed = { ...item('Both', '2026-12-20T00:00:00Z'), browsers: { 'bot: googlebot': 1, 'Chrome 131 · Windows · desktop': 1 } };
    const s = versioned([rec('alice@node-1', 'shop.html', [robot('Robot', '2026-12-21T00:00:00Z'), mixed]), rec('bob@node-1', 'b.html', [robot('Only', '2026-12-19T00:00:00Z')])]);
    const { apps } = await nodeAppErrorsOverview(s, NODE);
    expect(apps[0]).toMatchObject({ app: 'shop.html', distinct: 1, total: 2, last_seen: '2026-12-21T00:00:00Z', robots: { distinct: 1, total: 2 } });
    expect(apps[0]!.items.map(i => i.message)).toEqual(['Both']);
    expect(apps[1]).toMatchObject({ app: 'b.html', distinct: 0, items: [], robots: { distinct: 1, last_seen: '2026-12-19T00:00:00Z' } });
  });
  it('shows no error older than 30 days, and the daily job takes it out of the record with its count', async () => {
    const s = versioned([rec('alice@node-1', 'shop.html', [item('Old', '2026-11-30T00:00:00Z'), item('New', '2026-12-02T00:00:00Z')]), rec('bob@node-1', 'b.html', [item('Fresh', '2026-12-30T00:00:00Z')])]);
    expect((await ownerAppErrorsOverview(s, NODE, 'alice@node-1')).apps[0]).toMatchObject({ total: 2, distinct: 1 });
    expect(await sweepOldAppErrors(s)).toEqual({ apps: 1, removed: 1 });
    const kept = await s.getMemory('alice@node-1', appErrorsKey('shop.html'));
    expect(kept.value).toMatchObject({ total: 2, items: [{ message: 'New' }] });
    expect((await s.getMemory('bob@node-1', appErrorsKey('b.html'))).version).toBe(1);
  });
});
