/**
 * @file test/unit/layout-record-not-public.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored page layout holds what only the operator reads: the hidden blocks, who changed it
 *   and the message they left. It was a public memory record, so GET /v1/memory/:gaii/:key and
 *   aimeat_memory_read_public gave it to anyone. It is stored at visibility 'owner' now, by a save, a reset
 *   and a restore, and by a mirror that stores what the sync feed gives it. The start step
 *   (services/surface-layout/close-records-once.ts) closes the records stored before. The front page, a
 *   member page give the same blocks as before, and the sync feed gives them without the hidden ones. The
 *   text of a block that left the front page is private at its raw address too, also when the home of the
 *   members still shows it, and public again when a shown block of the front page names it (condition u008
 *   of portion 80). SQLite always, PostgreSQL for the stored records when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/layout-record-not-public.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-31 — The feed is read as a mirror that proves itself: the home layout goes to no one else.
 *   v1.1.0 — 2026-12-31 — The sync feed leaves out the hidden blocks (security review portion 98).
 *   v1.0.0 — 2026-12-26 — Initial (security review U9, F-843bbd433b).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerMemoryExtendedTools } from '../../src/mcp/memory-extended.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { siteRouter } from '../../src/routes/site.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { onceOnlyStepState } from '../../src/services/once-only-step.js';
import { SiteService } from '../../src/services/site/site.js';
import { SITE_OWNER_GAII } from '../../src/services/site-record/site-owner.js';
import { triggerSiteSync } from '../../src/services/site/site-sync.js';
import { CLOSED_LAYOUT_RECORDS_KEY, closeLayoutRecordsOnce } from '../../src/services/surface-layout/close-records-once.js';
import { freeformKey, layoutKey } from '../../src/services/surface-layout/keys.js';
import { SurfaceLayoutService, type LayoutSubmission } from '../../src/services/surface-layout/service.js';
import type { SurfaceId } from '../../src/services/surface-layout/types.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { NODE_ID, gaiiOf, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { siteMirror, type SiteMirror } from '../helpers/site-mirror.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('layout-record-not-public');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const SURFACES: SurfaceId[] = ['home', 'portal'];
const base = loadConfig({}).config;
/** A node id of its own per test: the step's record is kept per node, and the PostgreSQL database is shared. */
const freshNode = (): AimeatConfig => ({ ...base, nodeId: `layout-records-${randomUUID().slice(0, 8)}` });
const NOTE = 'Kept the new part back until Monday';
const HOME: LayoutSubmission = { v: 1, blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }, { id: 'home.feed', key: 'home.feed', titles: { en: 'Not yet for everyone' }, hidden: true }], meta: { note: NOTE } };
const PORTAL: LayoutSubmission = { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }], meta: { note: NOTE } };

/** The stored record as a version before 2026-12-26 left it. */
async function makePublic(s: Storage, surface: SurfaceId): Promise<MemoryRecord> {
  const rec = (await s.getMemory(SITE_OWNER_GAII, layoutKey(surface)))!;
  return s.setMemory({ ...rec, visibility: 'public', version: rec.version + 1 });
}

describe.each(names)('the stored page layouts: %s', which => {
  let s: Storage;
  let config: AimeatConfig;
  let svc: SurfaceLayoutService;
  const alice = `alice${randomUUID().slice(0, 8)}@node`;
  const plain = (ownerGaii: string, key: string): MemoryRecord => {
    const at = new Date().toISOString();
    return { key, ownerGaii, value: 'About us', visibility: 'public', tags: ['site'], ttlHours: null, version: 1, createdAt: at, updatedAt: at };
  };
  const visibilityOf = async (owner: string, key: string) => (await s.getMemory(owner, key))?.visibility;

  beforeEach(async () => {
    s = storageOf(which);
    config = freshNode();
    svc = new SurfaceLayoutService(config, s);
    await svc.write('home', HOME, 'alice', 'admin');
    await svc.write('portal', PORTAL, 'alice', 'admin');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const surface of SURFACES) await s.deleteMemory(SITE_OWNER_GAII, layoutKey(surface));
    await s.deleteMemory(SITE_OWNER_GAII, 'portal/about-this-test');
    await s.deleteMemory(alice, layoutKey('home'));
  });

  it('a save, a save over an older public record and a restore store no public record', async () => {
    for (const surface of SURFACES) expect(await visibilityOf(SITE_OWNER_GAII, layoutKey(surface))).toBe('owner');
    const old = await makePublic(s, 'home');
    await svc.write('home', { v: 1, blocks: [{ id: 'home.trust', key: 'home.trust' }] }, 'alice', 'admin');
    expect(await visibilityOf(SITE_OWNER_GAII, layoutKey('home'))).toBe('owner');
    await makePublic(s, 'home');
    await svc.restore('home', old.version, 'alice');
    expect(await visibilityOf(SITE_OWNER_GAII, layoutKey('home'))).toBe('owner');
    expect((await svc.resolve('home')).layout.blocks.map(b => b.id)).toEqual(['home.nameplate', 'home.feed']);
  });

  it('the start step closes the older public layouts and nothing else, and a second start changes nothing', async () => {
    for (const surface of SURFACES) await makePublic(s, surface);
    await s.setMemory(plain(SITE_OWNER_GAII, 'portal/about-this-test'));
    await s.setMemory(plain(alice, layoutKey('home')));
    const before = await Promise.all(SURFACES.map(async surface => (await svc.resolve(surface)).layout));

    expect(await closeLayoutRecordsOnce(s, config)).toEqual({ closed: 2 });
    for (const surface of SURFACES) expect(await visibilityOf(SITE_OWNER_GAII, layoutKey(surface))).toBe('owner');
    expect(await visibilityOf(SITE_OWNER_GAII, 'portal/about-this-test'), 'the operator\'s own published text').toBe('public');
    expect(await visibilityOf(alice, layoutKey('home')), 'a person\'s own record of the same name').toBe('public');
    expect(await Promise.all(SURFACES.map(async surface => (await svc.resolve(surface)).layout))).toEqual(before);

    const versionsNow = async () => Promise.all(SURFACES.map(async surface => (await s.getMemory(SITE_OWNER_GAII, layoutKey(surface)))!.version));
    const settled = await versionsNow();
    const reads = vi.spyOn(s, 'getMemory');
    const lists = vi.spyOn(s, 'listMemoryMeta');
    expect(await closeLayoutRecordsOnce(s, config)).toBeNull();
    expect([reads.mock.calls.length, lists.mock.calls.length], 'one read on a node that is done').toEqual([1, 0]);
    reads.mockRestore();
    expect(await versionsNow()).toEqual(settled);
  });

  it('a layout that is not public already is left at its version', async () => {
    const version = (await s.getMemory(SITE_OWNER_GAII, layoutKey('home')))!.version;
    expect(await closeLayoutRecordsOnce(s, config)).toEqual({ closed: 0 });
    expect((await s.getMemory(SITE_OWNER_GAII, layoutKey('home')))!.version).toBe(version);
  });

  it('a step that fails is open again, and the next start does it', async () => {
    await makePublic(s, 'home');
    const lists = vi.spyOn(s, 'listMemoryMeta').mockRejectedValueOnce(new Error('connection lost'));
    await expect(closeLayoutRecordsOnce(s, config)).rejects.toThrow('connection lost');
    expect(await onceOnlyStepState(s, `system@${config.nodeId}`, CLOSED_LAYOUT_RECORDS_KEY)).toBe('open');
    lists.mockRestore();
    expect(await closeLayoutRecordsOnce(s, config)).toEqual({ closed: 1 });
    expect(await visibilityOf(SITE_OWNER_GAII, layoutKey('home'))).toBe('owner');
  });
});

describe.each(names)('the text of a block that left the front page: %s', which => {
  let s: Storage;
  let config: AimeatConfig;
  let svc: SurfaceLayoutService;
  let block: string;
  let ref: string;
  const WORDS = 'Open on Saturday';
  const hero = { id: 'portal.hero', key: 'portal.hero' };
  const nameplate = { id: 'home.nameplate', key: 'home.nameplate' };
  const passage = () => ({ id: 'common.freeform', key: block });
  const named = () => ({ [block]: { ref, format: 'markdown' as const } });
  const record = () => s.getMemory(SITE_OWNER_GAII, freeformKey(ref));
  const withoutIt = () => svc.write('portal', { v: 1, blocks: [hero] }, 'alice', 'admin');

  beforeEach(async () => {
    s = storageOf(which);
    config = freshNode();
    svc = new SurfaceLayoutService(config, s);
    block = `freeform.t${randomUUID().slice(0, 8)}`;
    const { layout } = await svc.write('portal', { v: 1, blocks: [hero, { ...passage(), body: WORDS }] }, 'alice', 'admin');
    ref = layout.freeform![block]!.ref;
    expect((await record())?.visibility).toBe('public');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const surface of SURFACES) await s.deleteMemory(SITE_OWNER_GAII, layoutKey(surface));
    await s.deleteMemory(SITE_OWNER_GAII, freeformKey(ref));
  });

  it('is private when the block is removed, and public again when a shown block names it', async () => {
    const removed = await withoutIt();
    expect(await record()).toMatchObject({ visibility: 'owner', value: WORDS });
    await svc.restore('portal', removed.replacedVersion!, 'alice');
    expect(await record()).toMatchObject({ visibility: 'public', value: WORDS });
    // And an earlier version without the block, put back over a page that shows it.
    await withoutIt();
    const again = await svc.write('portal', { v: 1, blocks: [hero, passage()], freeform: named() }, 'alice', 'admin');
    expect((await record())?.visibility).toBe('public');
    await svc.restore('portal', again.replacedVersion!, 'alice');
    expect(await record()).toMatchObject({ visibility: 'owner', value: WORDS });
  });

  it('is private when the page goes back to the built-in one', async () => {
    await svc.remove('portal', 'alice');
    expect(await record()).toMatchObject({ visibility: 'owner', value: WORDS });
  });

  it('is private when only the home of the members shows it, and the home still gives the words', async () => {
    await svc.write('home', { v: 1, blocks: [nameplate, passage()], freeform: named() }, 'alice', 'admin');
    expect((await record())?.visibility, 'both pages show it').toBe('public');
    await withoutIt();
    expect(await record()).toMatchObject({ visibility: 'owner', value: WORDS });
    expect((await svc.readFreeform((await svc.resolve('home')).layout))[block]).toBe(WORDS);
    // A save of the home does not close what the front page shows.
    await svc.write('portal', { v: 1, blocks: [hero, passage()], freeform: named() }, 'alice', 'admin');
    await svc.write('home', { v: 1, blocks: [nameplate] }, 'alice', 'admin');
    expect(await record()).toMatchObject({ visibility: 'public', value: WORDS });
  });

  it('stays as it is while a text block of the front page shows it by the name of its record', async () => {
    await svc.write('portal', { v: 1, blocks: [hero, { id: 'portal.text', key: 'portal.text', props: { key: freeformKey(ref) } }] }, 'alice', 'admin');
    expect((await record())?.visibility).toBe('public');
    // That block reads the record itself, so putting it back makes the record public again.
    const gone = await withoutIt();
    expect((await record())?.visibility).toBe('owner');
    await svc.restore('portal', gone.replacedVersion!, 'alice');
    expect(await record()).toMatchObject({ visibility: 'public', value: WORDS });
  });

  it('is private when the block is removed while its words are saved', async () => {
    const real = s.setMemoryIfVersion.bind(s);
    let removed = false;
    vi.spyOn(s, 'setMemoryIfVersion').mockImplementation(async (rec, version) => {
      if (rec.key === freeformKey(ref) && !removed) { removed = true; await withoutIt(); }
      return real(rec, version);
    });
    await svc.writeFreeform(ref, 'Open on Sunday', 'alice');
    expect(removed).toBe(true);
    expect(await record()).toMatchObject({ visibility: 'owner', value: 'Open on Sunday' });
  });

  it('is public when the block is put back while its removal is being finished', async () => {
    const real = s.listMemoryMeta.bind(s);
    let back = false;
    vi.spyOn(s, 'listMemoryMeta').mockImplementation(async (owner, opts) => {
      const rows = await real(owner, opts);
      if (!back) {
        back = true;
        await svc.write('portal', { v: 1, blocks: [hero, passage()], freeform: named() }, 'alice', 'admin');
      }
      return rows;
    });
    await withoutIt();
    expect(back).toBe(true);
    expect((await record())?.visibility).toBe('public');
  });

  it('stays as it is while a stored page cannot be read', async () => {
    const real = s.getMemory.bind(s);
    vi.spyOn(s, 'getMemory').mockImplementation(async (owner, key) => {
      if (key === layoutKey('portal')) throw new Error('connection lost');
      return real(owner, key);
    });
    await svc.followPortalBlocks();
    vi.restoreAllMocks();
    expect((await record())?.visibility).toBe('public');
  });

  it('that was left public before is closed by the start step, and a shown one is not', async () => {
    await withoutIt();
    const old = (await record())!;
    await s.setMemory({ ...old, visibility: 'public', version: old.version + 1 });
    await closeLayoutRecordsOnce(s, config);
    expect(await record()).toMatchObject({ visibility: 'owner', value: WORDS });

    await svc.write('portal', { v: 1, blocks: [hero, passage()], freeform: named() }, 'alice', 'admin');
    await closeLayoutRecordsOnce(s, freshNode());
    expect((await record())?.visibility).toBe('public');
  });
});

describe('who reads a stored page layout', () => {
  let node: ProvenanceUnitNode;
  let operatorsAgent: string, member: string;
  /** The members' pages leave in the feed for a mirror that proves itself, so the feed is read as one. */
  let knownMirror: SiteMirror;
  const memoryPath = (key: string) => `/v1/memory/${SITE_OWNER_GAII}/${encodeURIComponent(key)}`;

  beforeAll(async () => {
    const peers = new Map<string, PeerInfo>();
    node = await provenanceUnitNode((config, storage) => [siteRouter(config, storage, undefined, peers), memoryRouter(config, storage)]);
    knownMirror = await siteMirror(node, peers);
    const svc = new SurfaceLayoutService(node.config, node.storage);
    await node.owner('alice');
    await node.storage.updateOwner('alice', { roles: ['owner', 'operator'] });
    operatorsAgent = await node.agent('helper', 'alice', ['site:layout-write', 'operator:admin', 'memory:read']);
    member = await node.owner('bob');
    await svc.write('home', HOME, 'alice', 'admin');
    await svc.write('portal', PORTAL, 'alice', 'admin');
    const at = new Date().toISOString();
    await node.storage.setMemory({ key: 'portal/about', ownerGaii: SITE_OWNER_GAII, value: 'About us', visibility: 'public', tags: ['site'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  }, 60_000);
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => { await node.close(); });

  it('the plain memory read answers a visitor and a member as for a record that does not exist', async () => {
    const absent = layoutKey('home-onboarding');
    for (const token of [undefined, member]) {
      const none = await node.call(memoryPath(absent), { token });
      expect(none.status).toBe(404);
      for (const surface of SURFACES) {
        const r = await node.call(memoryPath(layoutKey(surface)), { token });
        expect(r.status).toBe(404);
        expect(r.body.error.code).toBe(none.body.error.code);
        expect(r.body.error.message).toBe(none.body.error.message.replace(absent, layoutKey(surface)));
      }
    }
    // The operator's own published text is read by anyone, as a portal.text block does.
    const about = await node.call(memoryPath('portal/about'));
    expect(about.status).toBe(200);
    expect(about.body.data.value).toBe('About us');
  });

  it('aimeat_memory_read_public answers a member\'s agent the same way', async () => {
    type Call = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
    const tools = new Map<string, Call>();
    const bobsAgent = gaiiOf('helper', 'bob');
    registerMemoryExtendedTools({ registerTool: (name: string, _def: unknown, fn: Call) => { tools.set(name, fn); } } as never,
      node.storage, node.config, () => bobsAgent, () => undefined, () => undefined,
      () => agentSessionCaller(bobsAgent, 'bob', ['memory:read'], NODE_ID, node.storage));
    const read = tools.get('aimeat_memory_read_public')!;
    const none = await read({ gaii: SITE_OWNER_GAII, key: layoutKey('home-onboarding') });
    expect(none.isError).toBe(true);
    for (const surface of SURFACES) expect(await read({ gaii: SITE_OWNER_GAII, key: layoutKey(surface) })).toEqual(none);
    expect(JSON.parse((await read({ gaii: SITE_OWNER_GAII, key: 'portal/about' })).content[0].text).value).toBe('About us');
  });

  it('the operator reads all of it, on the layout read and among the portal records', async () => {
    const layout = await node.call('/v1/site/layout/home', { token: operatorsAgent });
    expect(layout.body.data.layout.blocks).toHaveLength(2);
    expect(layout.body.data.layout.meta).toMatchObject({ updatedBy: 'alice', note: NOTE });
    const keys = await node.call('/v1/site/memory-keys', { token: operatorsAgent });
    expect(keys.status).toBe(200);
    const kept = keys.body.data.keys.find((k: { key: string }) => k.key === layoutKey('home'));
    expect(kept.value).toContain(NOTE);
  });

  it('the front page and a member page give the same blocks as before', async () => {
    const portal = await node.call('/v1/site/layout/portal');
    expect(portal.body.data).toMatchObject({ source: 'stored', degraded: false });
    expect(portal.body.data.layout.blocks.map((b: { id: string }) => b.id)).toEqual(['portal.hero']);
    const home = await node.call('/v1/site/layout/home', { token: member });
    expect(home.body.data).toMatchObject({ source: 'stored', degraded: false });
    expect(home.body.data.layout.blocks.map((b: { id: string }) => b.id)).toEqual(['home.nameplate']);
  });

  it('the raw address of a text answers a visitor while the front page shows it, and 404 when its block is gone', async () => {
    const svc = new SurfaceLayoutService(node.config, node.storage);
    const block = 'freeform.hours';
    const shown: LayoutSubmission = { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }, { id: 'common.freeform', key: block, body: 'Open on Saturday' }] };
    const { layout } = await svc.write('portal', shown, 'alice', 'admin');
    const path = memoryPath(freeformKey(layout.freeform![block]!.ref));
    const open = await node.call(path);
    expect([open.status, open.body.data?.value]).toEqual([200, 'Open on Saturday']);
    await svc.write('portal', PORTAL, 'alice', 'admin');
    for (const token of [undefined, member]) expect((await node.call(path, { token })).status).toBe(404);
  });

  it('a text that only the home of the members shows is on their home, and 404 at its raw address', async () => {
    const svc = new SurfaceLayoutService(node.config, node.storage);
    const block = 'freeform.lunch';
    const words = { id: 'common.freeform', key: block };
    const { layout } = await svc.write('portal', { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }, { ...words, body: 'Lunch at noon' }] }, 'alice', 'admin');
    await svc.write('home', { v: 1, blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }, words], freeform: layout.freeform }, 'alice', 'admin');
    const path = memoryPath(freeformKey(layout.freeform![block]!.ref));
    expect((await node.call(path)).status).toBe(200);
    try {
      await svc.write('portal', PORTAL, 'alice', 'admin');
      for (const token of [undefined, member]) expect((await node.call(path, { token })).status).toBe(404);
      const home = await node.call('/v1/site/layout/home', { token: member });
      expect(home.status).toBe(200);
      expect(home.body.data?.freeform).toMatchObject({ [block]: 'Lunch at noon' });
      expect((await node.call('/v1/site/layout/home')).status).toBe(401);
    } finally {
      await svc.write('home', HOME, 'alice', 'admin');
    }
  });

  it('a mirror gets the layouts from the sync feed, draws them, and stores no public record of them', async () => {
    const feed = await knownMirror.feed();
    expect(feed.status).toBe(200);
    const mirror = new SqliteStorage(':memory:') as unknown as Storage;
    const config = { ...node.config, nodeId: 'layout-mirror', siteKv: {}, siteLbEnabled: true, siteLbOriginUrl: 'https://origin.test' } as AimeatConfig;
    vi.stubGlobal('fetch', async () => Response.json(feed.body));
    await triggerSiteSync(config, mirror, new SiteService(config, mirror));
    for (const surface of SURFACES) {
      expect((await mirror.getMemory(SITE_OWNER_GAII, layoutKey(surface)))?.visibility).toBe('owner');
      const drawn = await new SurfaceLayoutService(config, mirror).resolve(surface);
      const origin = await new SurfaceLayoutService(node.config, node.storage).resolve(surface);
      expect(drawn).toMatchObject({ source: 'stored', degraded: false });
      // A hidden block is on no page, so it stays on the origin.
      expect(drawn.layout.blocks).toEqual(SurfaceLayoutService.withoutHidden(origin.layout).blocks);
    }
    expect((await mirror.getMemory(SITE_OWNER_GAII, 'portal/about'))?.visibility).toBe('public');
  });

  it('the sync feed holds no hidden block: not its heading, not one inside a shown block, not where its text is', async () => {
    const svc = new SurfaceLayoutService(node.config, node.storage);
    const layoutInFeed = async () => {
      const feed = await knownMirror.feed();
      const row = feed.body.data.memory_keys.find((k: { key: string }) => k.key === layoutKey('home'));
      return { text: row.value as string, layout: JSON.parse(row.value as string) };
    };
    try {
      const { layout } = await svc.write('home', { v: 1, blocks: [
        { id: 'home.nameplate', key: 'home.nameplate' },
        { id: 'common.band', key: 'made', children: [{ id: 'home.agents', key: 'home.agents', titles: { en: 'Unfinished agents' }, hidden: true }] },
        { id: 'common.freeform', key: 'freeform.later', titles: { en: 'Coming in spring' }, hidden: true, body: 'The new office' },
        { id: 'common.freeform', key: 'freeform.now', body: 'Lunch at noon' },
      ] }, 'alice', 'admin');
      const sent = await layoutInFeed();
      expect(sent.layout.blocks.map((b: { key: string }) => b.key)).toEqual(['home.nameplate', 'made', 'freeform.now']);
      expect(sent.layout.blocks[1].children).toEqual([]);
      expect(sent.layout.freeform).toEqual({ 'freeform.now': layout.freeform!['freeform.now'] });
      for (const kept of ['Unfinished agents', 'Coming in spring', 'freeform.later', layout.freeform!['freeform.later']!.ref]) expect(sent.text).not.toContain(kept);

      // A page whose every block is hidden is empty on the mirror too, not the built-in page.
      await svc.write('home', { v: 1, blocks: [{ id: 'home.feed', key: 'home.feed', titles: { en: 'Not yet for everyone' }, hidden: true }] }, 'alice', 'admin');
      const empty = await layoutInFeed();
      expect(empty.layout.blocks).toEqual([{ id: 'common.band', key: 'hidden', hidden: true }]);
      const mirror = new SqliteStorage(':memory:') as unknown as Storage;
      await mirror.setMemory({ ...(await node.storage.getMemory(SITE_OWNER_GAII, layoutKey('home')))!, value: empty.text });
      const drawn = await new SurfaceLayoutService(node.config, mirror).resolve('home');
      expect(drawn).toMatchObject({ source: 'stored', degraded: false });
      expect(SurfaceLayoutService.withoutHidden(drawn.layout).blocks).toEqual([]);
    } finally {
      await svc.write('home', HOME, 'alice', 'admin');
    }
  });
});
