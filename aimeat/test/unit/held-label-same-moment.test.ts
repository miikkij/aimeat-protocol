/**
 * @file test/unit/held-label-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily sweep of held app addresses beside an app that comes back
 *   (services/subdomain/held-app-labels.ts, services/subdomain/names.ts; security review portion 60). The sweep
 *   reads the labels, and deletes those held too long or over the owner's limit later. An owner who
 *   publishes the same app again between the two takes the held mark off, and the address must stay the
 *   app's: a deleted label is free for the next app of any owner, on the same browser origin. On SQLite
 *   and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/held-label-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, NODE } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { sweepHeldAppLabels, holdAppLabels } from '../../src/services/subdomain/held-app-labels.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('held-label-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const DAY = 86_400_000;
const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString();
let config: AimeatConfig;
beforeAll(() => {
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.label.test', appHost: 'apps.node.label.test', appHeldLabelDays: 90, appHeldLabelsPerOwner: 2 } as AimeatConfig;
});

/** The storage, showing only the labels of this test's owner: the PostgreSQL test database is shared. */
function only(s: Storage, owner: string): Storage {
  const mine = (t: { target: string }) => t.target.startsWith(`${owner}/`);
  return new Proxy(s, {
    get(target, key) {
      const v = Reflect.get(target, key, target) as unknown;
      if (key === 'listSubdomainSites') return async () => (await target.listSubdomainSites()).filter(mine);
      if (key === 'listSubdomainSitesPage') return async (q: { after?: string }) => (q.after ? [] : (await target.listSubdomainSites()).filter(mine));
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

const made: { s: Storage; label: string }[] = [];
async function heldLabel(s: Storage, owner: string, filename: string, days: number): Promise<string> {
  const label = `l${randomUUID().slice(0, 12)}`;
  await s.createSubdomainSite({
    subdomain: label, kind: 'app', target: `${owner}/${filename}`, enabled: true, createdBy: `${owner}@${NODE}`,
    createdAt: daysAgo(200), updatedAt: daysAgo(200), origin: 'publisher', heldSince: daysAgo(days),
  });
  made.push({ s, label });
  return label;
}
afterAll(async () => { for (const m of made) await m.s.deleteSubdomainSite(m.label).catch(() => false); });

describe.each(names)('the sweep of held addresses beside an app that comes back: %s', which => {
  const who = () => `alice${randomUUID().slice(0, 8)}`;

  it('an address held too long whose app comes back before the delete stays the app\'s', async () => {
    const s = storageOf(which);
    const alice = who();
    const label = await heldLabel(s, alice, 'notes.html', 100);
    const old = await heldLabel(s, alice, 'old.html', 100);
    const held = holdFirst(s, 'deleteSubdomainSite', 'before', a => a[0] === label);
    try {
      const sweep = sweepHeldAppLabels(only(s, alice), config);
      await held.began;
      expect(await ensureAppSubdomain(only(s, alice), config, alice, 'notes.html')).toBe(label);
      held.release();
      const out = await sweep;
      expect((await s.getSubdomainSite(label))?.heldSince ?? null).toBeNull();
      expect((await s.getSubdomainSite(label))?.target).toBe(`${alice}/notes.html`);
      expect(out.released).toEqual([old]);
      expect(await s.getSubdomainSite(old)).toBeNull();
    } finally { held.restore(); }
  });

  it('an address over the owner\'s limit whose app comes back before the delete stays the app\'s', async () => {
    const s = storageOf(which);
    const alice = who();
    const label = await heldLabel(s, alice, 'notes.html', 30);
    const second = await heldLabel(s, alice, 'second.html', 20);
    const third = await heldLabel(s, alice, 'third.html', 10);
    const held = holdFirst(s, 'deleteSubdomainSite', 'before', a => a[0] === label);
    try {
      const sweep = sweepHeldAppLabels(only(s, alice), config);
      await held.began;
      expect(await ensureAppSubdomain(only(s, alice), config, alice, 'notes.html')).toBe(label);
      held.release();
      expect((await sweep).released).toEqual([]);
      expect((await s.getSubdomainSite(label))?.heldSince ?? null).toBeNull();
      expect((await s.getSubdomainSite(second))?.heldSince).toBeTruthy();
      expect((await s.getSubdomainSite(third))?.heldSince).toBeTruthy();
    } finally { held.restore(); }
  });

  it('an app that comes back as its address is released answers an address that exists', async () => {
    const s = storageOf(which);
    const alice = who();
    const label = await heldLabel(s, alice, `notes-${alice}.html`, 100);
    const held = holdFirst(s, 'updateSubdomainSite', 'before', a => a[0] === label);
    try {
      const back = ensureAppSubdomain(only(s, alice), config, alice, `notes-${alice}.html`);
      await held.began;
      expect((await sweepHeldAppLabels(only(s, alice), config)).released).toEqual([label]);
      held.release();
      const now = await back;
      expect(now).toBeTruthy();
      made.push({ s, label: now! });
      const site = await s.getSubdomainSite(now!);
      expect(site?.target).toBe(`${alice}/notes-${alice}.html`);
      expect(site?.heldSince ?? null).toBeNull();
    } finally { held.restore(); }
  });

  it('the release by age and by limit, the hold at a delete and the operator\'s delete work as before', async () => {
    const s = storageOf(which);
    const alice = who();
    const old = await heldLabel(s, alice, 'old.html', 91);
    const first = await heldLabel(s, alice, 'first.html', 30);
    const second = await heldLabel(s, alice, 'second.html', 20);
    const third = await heldLabel(s, alice, 'third.html', 10);
    expect((await sweepHeldAppLabels(only(s, alice), config)).released.sort()).toEqual([old, first].sort());
    expect(await s.getSubdomainSite(first)).toBeNull();
    // Deleting one more app holds its address and releases the one held longest.
    const live = await heldLabel(s, alice, 'live.html', 1);
    await s.updateSubdomainSite(live, { heldSince: null });
    expect(await holdAppLabels(only(s, alice), alice, 'live.html', config)).toEqual([second]);
    expect((await s.getSubdomainSite(live))?.heldSince).toBeTruthy();
    // The operator's own delete needs no mark: held or live, the row goes.
    expect(await s.deleteSubdomainSite(third)).toBe(true);
    await s.updateSubdomainSite(live, { heldSince: null });
    expect(await s.deleteSubdomainSite(live)).toBe(true);
    expect(await s.deleteSubdomainSite(live)).toBe(false);
  });
});
