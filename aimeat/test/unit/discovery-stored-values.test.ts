/**
 * @file test/unit/discovery-stored-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The directory answers every account whatever one account stored under a key the directory
 *   reads. A template proposal is an ordinary memory record, so its fields can have any type; one with
 *   `tags` a number ended the whole answer for everybody, and a very long description took the search's
 *   time from everybody (security review portion 98: V4-1, V4-8, and the public memory search of V4-4).
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/discovery-stored-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { buildDiscoveryRegistry, runDiscovery, computeFacets, type DiscoveryEntry, type DiscoveryRequest } from '../../src/services/discovery/index.js';
import { createRegistry } from '../../src/services/discovery/registry.js';
import type { DiscoverySource } from '../../src/services/discovery/types.js';
import { discoverMemory } from '../../src/services/discovery/public-memory.js';
import { pickByPurpose, prepareText } from '../../src/services/text-match/purpose-match.js';
import { getTemplateProposal, listTemplateProposals, proposeTemplate, setTemplateRecipe } from '../../src/services/app/template-proposals.js';
import { attachContributionProof } from '../../src/services/component/contribution-proofs.js';
import { SKILL_DESCRIPTION_MAX_CHARS } from '../../src/services/skill/md.js';
import { cpuNow } from '../helpers/cpu-time.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const HAN = '我能吞下玻璃而不傷身體';

let config: AimeatConfig;
let storage: Storage;

async function remember(ownerGaii: string, key: string, value: unknown, visibility = 'public', tags: unknown[] = ['template']): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii, value, visibility, tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

const request = (scope: DiscoveryRequest['scope'], q?: string): DiscoveryRequest => {
  const auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
  return {
    caller: { ownerName: 'alice', sub: 'alice', gaii: ALICE, isOwnerSession: true, isApp: false, isEcosystem: false, scopes: [] },
    readerAuth: auth, scope, filters: { ...(q ? { q } : {}), limit: 50 }, nodeId: NODE, reader: readerFor({ storage, config }, auth as never),
  } as unknown as DiscoveryRequest;
};
const templates = (entries: DiscoveryEntry[]) => entries.filter(e => e.type === 'template');

beforeEach(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  }
});

const good = { id: 'sales-board', title: `Sales board ${HAN}`, description: 'A board for the sales meeting 👩‍👩‍👧‍👦 مرحبا', tags: ['sales', HAN], model: 'claude-opus', tier: 'T2',
  reuseNotes: 'Copy the list and the filters', startMode: 'fork', derivedFrom: { owner: 'bob', filename: 'sales.html', version: 1, node: NODE } };

describe('a template record of another type beside a good one (V4-1)', () => {
  const broken: Array<[string, unknown]> = [
    ['tags a number', { title: 'Sales', tags: 5 }],
    ['tags a list of numbers', { title: 'Sales', tags: [5, null] }],
    ['title and tier objects, notes a number', { title: { a: 1 }, tier: { b: 2 }, tags: 'sales', reuseNotes: 5, description: ['sales'], model: { c: 1 }, id: 7, updatedAt: 3 }],
    ['the value null', null],
    ['the value a text', 'sales'],
  ];
  for (const [what, value] of broken) {
    for (const scope of ['public', 'all'] as const) {
      it(`${what}, scope ${scope}: the good one is listed and the counts answer`, async () => {
        await remember(BOB, 'template.catalog.broken.manifest', value);
        await remember(BOB, 'template.catalog.sales-board.manifest', good);
        const registry = buildDiscoveryRegistry(storage, config);
        for (const q of [undefined, 'sales meeting', HAN]) {
          const entries = await runDiscovery(registry, request(scope, q));
          const shown = templates(entries).find(e => e.id === 'sales-board');
          expect(shown).toMatchObject({ title: good.title, description: good.description, tags: ['sales', HAN, 'model:claude-opus'], segment: 'T2', owner: BOB });
          expect(computeFacets(entries).types.some(t => t.value === 'template')).toBe(true);
          for (const e of templates(entries)) expect([typeof e.id, typeof e.title, typeof e.description]).toEqual(['string', 'string', 'string']);
        }
      });
    }
  }
});

describe('the owner\'s own proposal records', () => {
  it('a record of another type is read as incomplete by the list and the detail, and stays as stored', async () => {
    const stored = { tags: 5, title: 7, derivedFrom: 'x', recipe: { screens: [null] }, proofs: [null], newerField: { kept: true } };
    await remember(ALICE, 'template.catalog.odd.manifest', stored, 'private');
    const list = await listTemplateProposals(storage, config, ALICE);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'odd', title: '', tags: [], derivedFrom: { owner: '', filename: '' }, newerField: { kept: true } });
    expect(list[0]!.recipe).toBeUndefined();
    expect((await getTemplateProposal(storage, config, ALICE, 'odd'))!.manifest.proofs).toEqual([]);
    expect((await storage.getMemory(ALICE, 'template.catalog.odd.manifest'))!.value).toEqual(stored);
  });

  it('a record that is no object is no proposal: the list leaves it out and a recipe is not written on it', async () => {
    await remember(ALICE, 'template.catalog.plain.manifest', 'text', 'private');
    expect(await listTemplateProposals(storage, config, ALICE)).toEqual([]);
    expect(await getTemplateProposal(storage, config, ALICE, 'plain')).toBeNull();
    expect(await setTemplateRecipe(storage, config, ALICE, 'plain', { look: 'kit-mappi' })).toMatchObject({ status: 404 });
    expect((await storage.getMemory(ALICE, 'template.catalog.plain.manifest'))!.value).toBe('text');
  });

  it('propose, a proof and a recipe keep every field, in any script', async () => {
    await storage.createApp({
      ownerGaii: ALICE, ownerName: 'alice', filename: 'shop.html', versionNumber: 1,
      manifest: { name: 'Shop', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], description: '' },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: new Date().toISOString(),
    });
    const input = { id: 'shop', title: HAN, description: `${HAN} 👩‍👩‍👧‍👦`, derived_from: { owner: 'alice', filename: 'shop.html' }, tags: [HAN], reuse_notes: 'مرحبا بالعالم'.repeat(100),
      model: 'claude-opus', recipe: { look: 'kit-mappi', screens: [{ name: HAN }] } };
    expect(await proposeTemplate(storage, config, ALICE, input)).toMatchObject({ updated: false });
    const attached = await attachContributionProof({ storage, config }, { principal: ALICE, scopes: ['*'], roles: ['owner'] },
      { subjectType: 'app_template', subjectId: 'shop', model: 'claude-opus', verdict: 'pass', evidence: 'https://example.test/run', pipeline: 'test' });
    expect(attached).toMatchObject({ ok: true, proofsTotal: 1 });
    expect(await proposeTemplate(storage, config, ALICE, { ...input, recipe: undefined })).toMatchObject({ updated: true });
    const [read] = await listTemplateProposals(storage, config, ALICE);
    expect(read).toMatchObject({ title: HAN, tags: [HAN], reuseNotes: input.reuse_notes, startMode: 'either', recipe: input.recipe, proofs: [{ model: 'claude-opus' }] });
  });
});

describe('one source or one row that fails (runDiscovery)', () => {
  const entry = (id: string, over: Partial<Record<keyof DiscoveryEntry, unknown>> = {}): DiscoveryEntry => ({
    type: 'app', segment: null, id, title: id, description: 'sales', tags: ['sales'], visibility: 'public', owner: BOB, node: NODE, score: 0, updatedAt: '2026-01-01T00:00:00.000Z', href: `/${id}`, ...over,
  } as DiscoveryEntry);
  const source = (id: string, rows: string[], toEntry: (id: string) => DiscoveryEntry): DiscoverySource => ({
    id, gating: 'none', enumerate: async () => rows.map(record => ({ sourceId: id, record })), toEntry: raw => toEntry(raw.record as string),
  });

  it('leaves out the row and the source, and the others answer', async () => {
    const registry = createRegistry();
    registry.register(source('good', ['a', 'bad', 'b'], id => { if (id === 'bad') throw new TypeError('no'); return entry(id); }));
    registry.register({ ...source('down', [], entry), enumerate: async () => { throw new Error('down'); } });
    registry.register(source('odd', ['c', 'd'], id => (id === 'c' ? entry(id, { tags: [5, 'x'], segment: { a: 1 }, description: 9 }) : entry(id, { id: 5 }))));
    for (const q of [undefined, 'sales']) {
      const entries = await runDiscovery(registry, request('public', q));
      expect(entries.map(e => e.id).sort()).toEqual(q ? ['a', 'b', 'c'] : ['a', 'b', 'c']);
      expect(entries.find(e => e.id === 'c')).toMatchObject({ tags: ['x'], segment: null, description: '' });
      expect(computeFacets(entries).tags).toEqual([{ value: 'sales', count: 2 }, { value: 'x', count: 1 }]);
    }
  });

  it('when no source answers, the caller is told so and does not read it as an empty directory', async () => {
    const registry = createRegistry();
    registry.register({ ...source('down', [], entry), enumerate: async () => { throw new Error('storage is down'); } });
    await expect(runDiscovery(registry, request('public'))).rejects.toThrow('storage is down');
    // The node's own capabilities are read from no storage: beside a failure they are no answer about the rest.
    registry.register({ ...source('own-list', ['a'], entry), builtIn: true });
    await expect(runDiscovery(registry, request('public'))).rejects.toThrow('storage is down');
  });
});

describe('a very long text in one candidate (V4-8)', () => {
  it('a search over three records of 1 MB each stays short, and finds a published description by its last word', () => {
    const long = Array.from({ length: 130_000 }, (_, i) => `w${i.toString(36).padStart(6, 'x')}`).join(' ').slice(0, 1_000_000);
    const items = [0, 1, 2].map(i => ({ name: long, tags: [long], lead: long, id: i }));
    const query = Array.from({ length: 24 }, (_, i) => `wab${i}k`).join(' ');
    const started = cpuNow();
    pickByPurpose(items, query, item => item, 10);
    expect(cpuNow() - started).toBeLessThan(400);

    const lastWord = 'viimeinen';
    const lead = `${'sana '.repeat(400)}`.slice(0, SKILL_DESCRIPTION_MAX_CHARS - lastWord.length - 1) + ` ${lastWord}`;
    expect(lead.length).toBe(SKILL_DESCRIPTION_MAX_CHARS);
    expect(pickByPurpose([{ name: 'a', lead }], lastWord, item => item, 10)).toHaveLength(1);
    // An app's description may have 10,000 characters.
    const appLead = `${'sana '.repeat(3000)}`.slice(0, 10_000 - lastWord.length - 1) + ` ${lastWord}`;
    expect(pickByPurpose([{ name: 'a', lead: appLead }], lastWord, item => item, 10)).toHaveLength(1);
    expect(pickByPurpose([{ name: HAN, tags: ['مرحبا'] }], HAN, item => item, 10)).toHaveLength(1);
  });

  it('a field of another type meets no word and throws nothing', () => {
    expect(() => prepareText({ name: 5, tags: 5, lead: {}, body: [] } as never)).not.toThrow();
    expect(() => prepareText({ name: 'a', tags: [5, null, { toString: 1 }] } as never)).not.toThrow();
  });
});

describe('the public memory search beside a record with odd tags (V4-4)', () => {
  it('answers the other rows', async () => {
    await remember(BOB, 'notes.odd', 'x', 'public', [null, 5]);
    await remember(BOB, 'notes.sales', 'x', 'public', ['Sales', HAN]);
    for (const q of ['sales', HAN]) {
      expect((await discoverMemory(storage, config, ALICE, { q, limit: 10, offset: 0 })).map(r => r.key)).toEqual(['notes.sales']);
    }
  });
});
