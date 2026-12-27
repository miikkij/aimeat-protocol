/**
 * @file test/unit/public-activity-now.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the public activity feed keeps and shows (security review portion 64), on a real
 *   storage and through GET /v1/public/activity-feed:
 *   - an event is shown while anyone may read what it names: a hidden app, a private organism, a closed
 *     workspace share, a record that is no longer public leave the answer and come back when they open
 *     again, once (CB2);
 *   - the texts of an event have a length, and an event stored before is shown (F-ddbb6d2082);
 *   - an erased account's name is in no link of the feed (F-9fbe342d38).
 * @usage cd aimeat && pnpm exec vitest run test/unit/public-activity-now.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { publicEventsRouter } from '../../src/routes/public-events.js';
import { erasePublicActivityOf, readPublicActivity, recordPublicActivity } from '../../src/services/activity/public-activity.js';
import { announceAppBecamePublic } from '../../src/services/app/announce.js';
import { publicViewerPath } from '../../src/services/workspace/share.js';
import { clearCache } from '../../src/services/cache.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PublicActivityEvent } from '../../src/services/event-bus.js';

const NODE = 'aimeat-test-activity';
const ALICE = `alice@${NODE}`;
let storage: Storage & { close(): void | Promise<void> };
let config: AimeatConfig;
let http: Server;
let base: string;
const now = () => new Date().toISOString();

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE } as AimeatConfig;
  const app = express();
  app.use(publicEventsRouter(config, storage));
  http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await storage.close();
  setThisNodeId(null);
});
beforeEach(async () => {
  for (const m of (await storage.listAllMemory({ prefix: 'activity/', limit: 1000 })).items) await storage.deleteMemory(m.ownerGaii, m.key);
  clearCache();
});

/** The feed as an anonymous reader gets it, past its ten seconds. */
async function feed(): Promise<PublicActivityEvent[]> {
  clearCache();
  const res = await fetch(`${base}/v1/public/activity-feed?limit=200`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { items: PublicActivityEvent[] } }).data.items;
}
const summaries = async () => (await feed()).map(e => e.summary);

const APP = { ownerGaii: ALICE, ownerName: 'alice', filename: 'my game.html' };
const announceApp = async (filename = APP.filename) => {
  if (!await storage.getApp(ALICE, filename)) {
    await storage.createApp({ ...APP, filename, versionNumber: 1, mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now(),
      manifest: { name: 'My game', version: '1', category: 'game', tags: [], authorDisplay: 'alice', usesCortex: [], description: 'About bob' } });
  }
  await recordPublicActivity(storage, config, { category: 'apps', actor: ALICE, summary: `App ${filename} published (v1)`, detail: 'About bob',
    link: `/v1/apps/alice/${encodeURIComponent(filename)}?mode=inline` });
};
const organism = async (id: string) => {
  await storage.createOrganism({ id, name: `Garden ${id}`, description: 'x', type: 'community', creatorGhii: 'alice', admins: ['alice'], members: ['alice'], agentGaiis: [],
    boardId: `board-${id}`, maxMembers: 50, moderationConfig: {}, memoryNamespace: `organism.${id}`, joinPolicy: 'open', visibility: 'public', interests: [], createdAt: now(), updatedAt: now() } as never);
  await recordPublicActivity(storage, config, { category: 'organisms', actor: 'alice', summary: `Organism "Garden ${id}" created`, detail: 'x', link: `/v1/organisms/${id}` });
};
const record = (key: string, value: unknown, visibility: string, ownerGaii = ALICE) =>
  storage.setMemory({ key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as never);

describe('the feed shows what anyone may read now', () => {
  it('leaves out an app the operator hid, and names it once when it is shown again', async () => {
    await announceApp();
    const named = 'App my game.html published (v1)';
    expect(await summaries()).toEqual([named]);
    await storage.setAppOperatorHidden(ALICE, APP.filename, true, { by: 'carol' } as never);
    expect(await feed()).toEqual([]);
    await storage.setAppOperatorHidden(ALICE, APP.filename, false);
    expect(await summaries()).toEqual([named]);
  });

  it('leaves out an app with a code, an app off the list and a deleted app', async () => {
    for (const f of ['code.html', 'off.html', 'gone.html', 'open.html']) await announceApp(f);
    await storage.updateAppAccessCode(ALICE, 'code.html', 'AB12');
    await storage.setAppListing(ALICE, 'off.html', 'unlisted');
    await storage.deleteApp(ALICE, 'gone.html');
    expect(await summaries()).toEqual(['App open.html published (v1)']);
  });

  it('keeps the stored event, so an app that is public again is not announced a second time', async () => {
    await announceApp();
    await storage.setAppListing(ALICE, APP.filename, 'unlisted');
    const before = (await storage.listApps({ ownerGaii: ALICE, limit: 100 })).apps.find(a => a.filename === APP.filename)!;
    expect(await feed()).toEqual([]);
    expect(await readPublicActivity(storage, config, { category: 'apps' })).toHaveLength(1);
    await storage.setAppListing(ALICE, APP.filename, 'listed');
    const after = (await storage.listApps({ ownerGaii: ALICE, limit: 100 })).apps.find(a => a.filename === APP.filename)!;
    await announceAppBecamePublic(storage, config, before, after, ALICE);
    await new Promise(r => setTimeout(r, 50));
    expect(await feed()).toHaveLength(1);
  });

  it('leaves out an organism made private and one that is gone, and shows it when it is public again', async () => {
    await organism('org-a');
    await organism('org-b');
    await storage.updateOrganism('org-a', { visibility: 'private' });
    expect(await summaries()).toEqual(['Organism "Garden org-b" created']);
    await storage.updateOrganism('org-a', { visibility: 'public' });
    await storage.deleteOrganism('org-b');
    expect(await summaries()).toEqual(['Organism "Garden org-a" created']);
  });

  it('leaves out a record that is no longer public, and a workspace whose share is closed', async () => {
    const agent = `claude#${ALICE}`;
    await record('report/one', { a: 1 }, 'public', agent);
    await record('report/two', { a: 1 }, 'public', agent);
    for (const key of ['report/one', 'report/two']) {
      await recordPublicActivity(storage, config, { category: 'agents', actor: agent, summary: `Agent claude published "${key}"`, detail: '',
        link: `/v1/memory/${encodeURIComponent(agent)}/${encodeURIComponent(key)}` });
    }
    await recordPublicActivity(storage, config, { category: 'organisms', actor: 'alice', summary: 'Workspace "Plans" published publicly', detail: '', link: publicViewerPath('org-none', 'ws-1') });
    await recordPublicActivity(storage, config, { category: 'agents', actor: 'alice', summary: 'Knowledge package "Gone" published', detail: '', link: '/v1/knowledge/kp-gone' });
    expect((await summaries()).sort()).toEqual(['Agent claude published "report/one"', 'Agent claude published "report/two"']);
    await record('report/two', { a: 1 }, 'owner', agent);
    expect(await summaries()).toEqual(['Agent claude published "report/one"']);
  });

  it('shows a listed knowledge package while its manifest is public', async () => {
    const manifest = { type: 'knowledge-package', name: 'Birds', sharing: { catalog_listed: true } };
    await record('packages/kp-birds/manifest', manifest, 'public');
    await recordPublicActivity(storage, config, { category: 'agents', actor: ALICE, summary: 'Knowledge package "Birds" published', detail: '', link: '/v1/knowledge/kp-birds' });
    expect(await summaries()).toEqual(['Knowledge package "Birds" published']);
    await record('packages/kp-birds/manifest', manifest, 'private');
    expect(await feed()).toEqual([]);
  });

  it('answers the number asked after the closed ones are left out', async () => {
    for (let i = 0; i < 5; i++) await announceApp(`n${i}.html`);
    for (let i = 0; i < 3; i++) await storage.setAppOperatorHidden(ALICE, `n${i}.html`, true, { by: 'carol' } as never);
    expect(await feed()).toHaveLength(2);
  });
});

describe('the length of an event\'s texts', () => {
  it('is cut where the event is made', async () => {
    await recordPublicActivity(storage, config, { category: 'agents', actor: 'a'.repeat(9000), summary: `Start ${'x'.repeat(3_000_000)}`, detail: 'ö'.repeat(3_000_000), link: '/' });
    const [m] = (await storage.listAllMemory({ prefix: 'activity/', limit: 10 })).items;
    expect(JSON.stringify(m.value).length).toBeLessThan(4000);
    const [shown] = await feed();
    expect(shown.summary.startsWith('Start xxx')).toBe(true);
    expect(shown.detail.endsWith('…')).toBe(true);
  });

  it('leaves an ordinary description whole, and makes no event of a link nobody could use', async () => {
    const detail = 'A board for the club. '.repeat(60);
    await recordPublicActivity(storage, config, { category: 'agents', actor: 'alice', summary: 'Agent claude published "x"', detail, link: '/' });
    await recordPublicActivity(storage, config, { category: 'agents', actor: 'alice', summary: 'long link', detail: '', link: `/${'x'.repeat(100_000)}` });
    expect((await feed()).map(e => [e.summary, e.detail])).toEqual([['Agent claude published "x"', detail]]);
  });

  it('is held in the answer for an event stored before the limit', async () => {
    const at = now();
    await record(`activity/agents/${at}-old`, { category: 'agents', at, actor: 'alice', summary: 'Old', detail: 'y'.repeat(500_000), link: '/' }, 'public', `system@${NODE}`);
    const [shown] = await feed();
    expect(shown.summary).toBe('Old');
    expect(shown.detail.length).toBeLessThan(3000);
  });
});

describe('an account erasure', () => {
  it('leaves the name of the erased account in no link of the feed, and keeps the others', async () => {
    const memoryLink = (gaii: string) => `/v1/memory/${encodeURIComponent(gaii)}/${encodeURIComponent('report/one')}`;
    for (const [who, gaii] of [['alice', `claude#${ALICE}`], ['alice herself', ALICE], ['alicia', `claude#alicia@${NODE}`], ['bob', `alice#bob@${NODE}`]] as const) {
      await recordPublicActivity(storage, config, { category: 'agents', actor: gaii, summary: `Of ${who}`, detail: '', link: memoryLink(gaii) });
    }
    const r = await erasePublicActivityOf(storage, config, 'alice', 'erased:1');
    const left = await readPublicActivity(storage, config, { limit: 200 });
    expect(left.map(e => e.summary).sort()).toEqual(['Of alicia', 'Of bob']);
    expect(left.every(e => !decodeURIComponent(e.link).includes(ALICE))).toBe(true);
    expect(r.removed).toBe(2);
  });
});
