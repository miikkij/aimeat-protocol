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
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import { describe, expect, it } from 'vitest';
import { APP_ITEMS, appErrorSummary, nodeAppErrorsOverview, ownerAppErrorsOverview } from '../../src/services/app/error-overview.js';
import { appErrorsKey } from '../../src/services/app/error-reports.js';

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
