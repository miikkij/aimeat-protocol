/**
 * @file test/unit/design-book-part-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a stored Design Book part changes (services/design-book/service.ts, bench.ts,
 *   lifecycle.ts). A new proposal keeps the part's place on the shelf only when the whole node read the
 *   part already; every write goes on the version that was read, so a part retired, claimed or changed
 *   meanwhile stays as the other write left it; and a bench stores the part with the visibility its
 *   reach and status give, which the nightly run also gives a part stored before that.
 * @usage cd aimeat && pnpm exec vitest run test/unit/design-book-part-writes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/headless/screenshot-capture.js', async (original) => ({
  ...await original<object>(),
  // What the browser measures on a page where everything is in order.
  withHeadlessContext: async () => ({
    overflow: 0, units: 1, smallControls: 0, clippedContent: 0, smallText: 0,
    ambientLayers: 0, ambientPainted: 0, fxApplied: 0, fxRunning: 0, ornamentsDrawn: 0,
  }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { DesignBookService, partKey, type DesignBookPart } from '../../src/services/design-book/service.js';
import { benchAndStamp } from '../../src/services/design-book/bench.js';
import { runDesignBookAgingJob } from '../../src/services/design-book/lifecycle.js';

const config = { nodeId: 'aimeat-unit-parts-001', baseUrl: 'http://localhost', aiProvenance: false } as unknown as AimeatConfig;
const SYSTEM = `system@${config.nodeId}`;
const ALICE = `alice@${config.nodeId}`;
const BOB = `bob@${config.nodeId}`;
const LAYOUT = { v: 1, look: 'terminal', blocks: [] };
const KIT = (reach: string) => ({ reach, name: 'A brand', judgement: { reach: 'general', why: 'x' } });
const AT = '2026-01-01T00:00:00.000Z';

const fresh = () => new SqliteStorage(':memory:') as unknown as Storage;
const stored = async (storage: Storage, id: string) => {
  const rec = (await storage.getMemory(SYSTEM, partKey(id)))!;
  return { rec, part: JSON.parse(rec.value as string) as DesignBookPart };
};

/** Write a part as the store holds it: a new one, or the stored one with `over` on it. */
async function plant(storage: Storage, id: string, over: Record<string, unknown> = {}, visibility: MemoryRecord['visibility'] = 'public'): Promise<void> {
  const rec = await storage.getMemory(SYSTEM, partKey(id));
  const part = {
    spec: 'aimeat.designbook.part/v1', id, kind: 'layout', title: `Part ${id}`, summary: 'A page of text.', body: LAYOUT, tags: [],
    status: 'published', proposed_by: ALICE, proposed_by_owner: ALICE, bench: { checks: [], passed_at: AT }, created_at: AT, updated_at: AT, published_at: AT,
    ...(rec ? JSON.parse(rec.value as string) as object : {}), ...over,
  };
  await storage.setMemory({
    key: partKey(id), ownerGaii: SYSTEM, value: JSON.stringify(part), visibility, tags: ['designbook', `kind:${part.kind}`, `status:${part.status}`], ttlHours: null,
    version: (rec?.version ?? 0) + 1, createdAt: AT, updatedAt: AT, trackable: true, aiProvenanceId: 'prov-1',
  });
}

/** Run `other` once, right after the first read of `key`: the moment between a read and its write. */
function afterFirstRead(storage: Storage, key: string, other: () => Promise<void>): void {
  const read = storage.getMemory.bind(storage);
  let done = false;
  storage.getMemory = async (owner: string, k: string) => {
    const rec = await read(owner, k);
    if (k === key && !done) { done = true; await other(); }
    return rec;
  };
}

const proposal = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'layout', title: 'A page', summary: 'A page that says hello to its reader.', body: LAYOUT, ...over });
const propose = (storage: Storage, as: string, id: string) => new DesignBookService(storage, config).propose(as, proposal(id), { principal: as });
const refusal = (p: Promise<unknown>) => p.then(() => { throw new Error('it was not refused'); }, (e: unknown) => e as { code: string; status: number });

describe('the status a new proposal of a part keeps', () => {
  it.each(['own', 'organism'])('a kit of reach %s that becomes a layout starts as any new part does', async (reach) => {
    const storage = fresh();
    await plant(storage, 'my-brand', { kind: 'kit', body: { ...KIT(reach), ...(reach === 'organism' ? { organism: 'org-1' } : {}) } }, 'private');
    const out = await propose(storage, ALICE, 'my-brand');
    expect(out).toMatchObject({ status: 'proposed', version: 2, replaced_version: 1 });
    const { rec, part } = await stored(storage, 'my-brand');
    expect(rec.visibility).toBe('members');
    expect(part.status).toBe('proposed');
    expect(part.published_at).toBeUndefined();
    expect(part.created_at).toBe(AT);
  });

  it.each(['published', 'aging'])('a %s part everybody read keeps its place, also when a node kit becomes a layout', async (status) => {
    const storage = fresh();
    await plant(storage, 'shared-page', { status });
    await plant(storage, 'node-kit', { status, kind: 'kit', body: KIT('node') });
    for (const id of ['shared-page', 'node-kit']) {
      expect((await propose(storage, ALICE, id)).status).toBe(status);
      expect((await stored(storage, id)).part.published_at).toBe(AT);
    }
  });

  it.each([['owner', 'proposed'], ['public', 'published']] as const)('a genre grown out of an app with access %s is %s as a layout', async (access, status) => {
    const storage = fresh();
    await storage.createApp({
      ownerGaii: ALICE, ownerName: 'alice', filename: 'notes.html', versionNumber: 1, manifest: { name: 'Notes', description: 'An app.' } as never,
      mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: AT, access,
    } as never);
    await plant(storage, 'genre-mine', { kind: 'genre', body: { app: { owner: 'alice', filename: 'notes.html' }, judgement: { reach: 'general', why: 'x' } } });
    expect((await propose(storage, ALICE, 'genre-mine')).status).toBe(status);
  });
});

describe('a write beside another write', () => {
  it('a part retired while its new text is proposed stays retired', async () => {
    const storage = fresh();
    await plant(storage, 'old-page');
    afterFirstRead(storage, partKey('old-page'), () => plant(storage, 'old-page', { status: 'retired' }));
    expect(await refusal(propose(storage, ALICE, 'old-page'))).toMatchObject({ code: 'PART_RETIRED', status: 409 });
    const { rec, part } = await stored(storage, 'old-page');
    expect(part.status).toBe('retired');
    expect(rec.version).toBe(2);
  });

  it('a new id two people propose at once belongs to the first one stored', async () => {
    const storage = fresh();
    afterFirstRead(storage, partKey('new-page'), () => plant(storage, 'new-page', { proposed_by_owner: BOB }));
    expect(await refusal(propose(storage, ALICE, 'new-page'))).toMatchObject({ code: 'ID_TAKEN', status: 409 });
    expect((await stored(storage, 'new-page')).part.proposed_by_owner).toBe(BOB);
  });

  it('a status is set on the text stored meanwhile, and keeps how the part was made', async () => {
    const storage = fresh();
    await plant(storage, 'a-page', { status: 'proposed' }, 'members');
    afterFirstRead(storage, partKey('a-page'), () => plant(storage, 'a-page', { title: 'The newer title' }, 'members'));
    const out = await new DesignBookService(storage, config).setStatus(SYSTEM, true, 'a-page', 'published');
    expect(out).toEqual({ id: 'a-page', status: 'published', previous: 'proposed' });
    const { rec, part } = await stored(storage, 'a-page');
    expect(part).toMatchObject({ title: 'The newer title', status: 'published' });
    expect(rec).toMatchObject({ version: 3, visibility: 'public', aiProvenanceId: 'prov-1', trackable: true });
    expect(rec.tags).toEqual(['designbook', 'kind:layout', 'status:published']);
  });

  it('a part retired meanwhile is not published again by an adoption', async () => {
    const storage = fresh();
    await plant(storage, 'node-kit', { status: 'aging', kind: 'kit', body: KIT('node') });
    afterFirstRead(storage, partKey('node-kit'), () => plant(storage, 'node-kit', { status: 'retired' }));
    await new DesignBookService(storage, config).adopt(BOB, 'node-kit', 'notes.html', { principal: BOB });
    expect((await stored(storage, 'node-kit')).part.status).toBe('retired');
  });

  it('an adoption still lifts an aging part back to published', async () => {
    const storage = fresh();
    await plant(storage, 'node-kit', { status: 'aging', kind: 'kit', body: KIT('node') });
    await new DesignBookService(storage, config).adopt(BOB, 'node-kit', 'notes.html', { principal: BOB });
    expect((await stored(storage, 'node-kit')).part.status).toBe('published');
  });

  it('the nightly run ages what nobody took, and leaves a part retired meanwhile alone', async () => {
    const storage = fresh();
    await plant(storage, 'quiet-page');
    await plant(storage, 'gone-page');
    afterFirstRead(storage, partKey('gone-page'), () => plant(storage, 'gone-page', { status: 'retired' }));
    await runDesignBookAgingJob(storage, config);
    expect((await stored(storage, 'quiet-page')).part.status).toBe('aging');
    expect((await stored(storage, 'gone-page')).part.status).toBe('retired');
  });
});

describe('the visibility a part was stored with before the bench gave the right one', () => {
  it.each([
    ['a kit of the owner\'s own', { kind: 'kit', body: KIT('own') }, 'private'],
    ['a part in proposal', { status: 'proposed' }, 'members'],
    ['a retired part', { status: 'retired' }, 'members'],
  ] as const)('is corrected by the nightly run for %s, and nothing else changes', async (_what, over, visibility) => {
    const storage = fresh();
    await plant(storage, 'old-part', { ...over, published_at: new Date().toISOString() });
    const before = await stored(storage, 'old-part');
    await runDesignBookAgingJob(storage, config);
    const { rec, part } = await stored(storage, 'old-part');
    expect(rec).toMatchObject({ visibility, version: 2, tags: before.rec.tags, createdAt: AT, aiProvenanceId: 'prov-1', trackable: true });
    expect(part).toEqual(before.part);
    // The next night finds it right and leaves it.
    await runDesignBookAgingJob(storage, config);
    expect((await stored(storage, 'old-part')).rec.version).toBe(2);
  });

  it('a part that has the right one is not written', async () => {
    const storage = fresh();
    const published_at = new Date().toISOString();
    await plant(storage, 'own-kit', { kind: 'kit', body: KIT('own'), published_at }, 'private');
    await plant(storage, 'new-page', { status: 'proposed' }, 'members');
    await plant(storage, 'open-page', { published_at }, 'public');
    await runDesignBookAgingJob(storage, config);
    for (const [id, visibility] of [['own-kit', 'private'], ['new-page', 'members'], ['open-page', 'public']] as const) {
      expect((await stored(storage, id)).rec).toMatchObject({ visibility, version: 1, updatedAt: AT });
    }
  });

  it('follows the status the part has when it is written', async () => {
    const storage = fresh();
    await plant(storage, 'a-page', { status: 'proposed' });
    afterFirstRead(storage, partKey('a-page'), () => plant(storage, 'a-page', { status: 'retired' }, 'members'));
    await runDesignBookAgingJob(storage, config);
    const { rec, part } = await stored(storage, 'a-page');
    expect(part.status).toBe('retired');
    expect(rec).toMatchObject({ visibility: 'members', version: 2 });
  });
});

describe('the bench', () => {
  it.each([
    ['a kit of the owner\'s own', { kind: 'kit', body: KIT('own') }, 'private'],
    ['a part in proposal', { status: 'proposed' }, 'members'],
    ['a published part', {}, 'public'],
  ] as const)('stores %s with the visibility it has', async (_what, over, visibility) => {
    const storage = fresh();
    await plant(storage, 'benched', over, visibility);
    const result = await benchAndStamp(storage, config, 'benched');
    expect(result).toMatchObject({ ran: true, passed: true });
    const { rec, part } = await stored(storage, 'benched');
    expect(rec.visibility).toBe(visibility);
    expect(rec).toMatchObject({ version: 2, aiProvenanceId: 'prov-1', trackable: true });
    expect(part.bench.checks).toContain('browser-render');
  });

  it('keeps a retirement made while the browser ran', async () => {
    const storage = fresh();
    await plant(storage, 'benched');
    const read = storage.getMemory.bind(storage);
    let reads = 0;
    storage.getMemory = async (owner: string, key: string) => {
      const rec = await read(owner, key);
      // The second read of the part is the one the stamp is written from.
      if (key === partKey('benched') && ++reads === 2) await plant(storage, 'benched', { status: 'retired' });
      return rec;
    };
    await benchAndStamp(storage, config, 'benched');
    expect((await stored(storage, 'benched')).part).toMatchObject({ status: 'retired', bench: { browser: { passed: true } } });
  });
});
