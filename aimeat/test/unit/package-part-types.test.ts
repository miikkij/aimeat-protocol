/**
 * @file test/unit/package-part-types.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of a package and the manifest of its ZIP are another person's text, so each field
 *   is checked before it is stored: the entries of a memory part (V4-4), what a CSM or an MSM part declares
 *   (V4-11), and the fields of manifest.yaml (V4-7), where one wrong `tags` ended the search of the paid
 *   packages for everybody (security review portion 98).
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/package-part-types.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ZipArchive } from 'archiver';
import YAML from 'yaml';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, MemoryRecord, PackageComponentType, PackageRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import { buildZip, parseZip } from '../../src/services/packages/compose/package-zip.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { listForSale } from '../../src/services/packages/sale/package-account-sale.js';
import { NS_PACKAGE_ACCOUNT_SALES, saleKey } from '../../src/services/packages/sale/package-account-entitlement.js';
import { registerComponent, deleteComponent } from '../../src/services/component/registrar.js';
import { memoryComponentEntries } from '../../src/services/component-memory/package-memory-component.js';

const NODE = 'aimeat-parts-001';
const HAN = '我能吞下玻璃而不傷身體';
const WORDS = `${HAN} مرحبا 👩‍👩‍👧‍👦 𠮷`;
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob', 'carol']) await standingAccount(storage, name);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config, peers: new Map() });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const memoryPart = (entries: unknown) => ({ id: 'seed', type: 'memory', label: 'Seed', content: JSON.stringify({ entries }), dependencies: [] as string[] });
const register = (type: PackageComponentType, registeredAs: string, content: string, dryRun = false) => registerComponent(storage, {
  config, dryRun, componentId: 'part', type, registeredAs, label: 'Part', content, owner: 'alice', ownerGaii: `alice@${NODE}`, packageName: 'kit',
});
const nested = (levels: number): unknown => { let v: unknown = 1; for (let i = 0; i < levels; i++) v = [v]; return v; };

describe('the entries of a memory part (V4-4)', () => {
  const wrong: Array<[string, unknown, RegExp]> = [
    ['a tag that is null', [{ key: 'kit.a', value: 1, tags: [null] }], /kit\.a.*tags/],
    ['a tag that is an object', [{ key: 'kit.a', value: 1, tags: [{ a: 1 }] }], /kit\.a.*tags/],
    ['tags that are no list', [{ key: 'kit.a', value: 1, tags: 'x' }], /kit\.a.*tags/],
    ['more tags than a stored record has', [{ key: 'kit.a', value: 1, tags: Array.from({ length: 5000 }, (_, i) => `t${i}`) }], /kit\.a.*tags/],
    ['a visibility that is no level', [{ key: 'kit.a', value: 1, visibility: 'everyone' }], /kit\.a.*visibility/],
    ['a visibility of another type', [{ key: 'kit.a', value: 1, visibility: { a: 1 } }], /kit\.a.*visibility/],
    ['a key that is no text', [{ key: 'kit.ok', value: 1 }, { key: 5, value: 1 }], /entry 2.*key/],
    ['no key', [{ value: 1 }], /entry 1.*key/],
    ['a key that is too long', [{ key: 'k'.repeat(5000), value: 1 }], /entry 1.*key/],
    ['no value', [{ key: 'kit.a' }], /kit\.a.*value/],
    ['a value over the limit of a memory value', [{ key: 'kit.a', value: 'x'.repeat(1025 * 1024) }], /kit\.a.*1024 kB/],
    ['a value nested too deeply', [{ key: 'kit.a', value: nested(300) }], /kit\.a.*nested/],
    ['an entry that is null', [null], /entry 1/],
    ['entries that are no list', { a: 1 }, /entries.*list/],
  ];
  for (const [what, entries, named] of wrong) {
    it(`${what}: the install and its dry run are refused with the entry named, and nothing is stored`, async () => {
      const content = memoryPart(entries).content;
      for (const dryRun of [true, false]) {
        const out = await register('memory', 'kit-bad', content, dryRun);
        expect(out.success).toBe(false);
        expect(out.error).toMatch(/^INVALID_MEMORY_ENTRY: /);
        expect(out.error).toMatch(named);
        expect(out.refusal).toMatchObject({ status: 400, code: 'INVALID_MEMORY_ENTRY' });
      }
      expect(await storage.getMemory(`alice@${NODE}`, 'kit.a')).toBeNull();
      expect(await storage.getMemory(`alice@${NODE}`, 'kit.ok')).toBeNull();
      const made = await createPackageGroup(deps(), { owner: 'bob' }, { name: 'badkit', components: [memoryPart(entries)], visibility: 'public', status: 'published' });
      expect(made).toMatchObject({ ok: false, status: 400, code: 'PACKAGE_INVALID' });
      expect(JSON.stringify((made as { problems?: string[] }).problems)).toMatch(named);
    });
  }

  it('a package stored before the check: its install answers 400 with the entry, and leaves nothing', async () => {
    const made = await createPackageGroup(deps(), { owner: 'bob' }, { name: 'oldkit', components: [memoryPart([{ key: 'old.a', value: 1 }])], visibility: 'public', status: 'published' });
    if (!made.ok) throw new Error(made.message);
    await storage.updatePackage(made.package.id, { components: [{ ...made.package.components[0]!, content: memoryPart([{ key: 'old.ok', value: 1 }, { key: 'old.a', value: 1, tags: [null] }]).content }] });
    for (const dryRun of [true, false]) {
      expect(await installPackage(deps(), person('carol'), { groupId: made.package.packageGroupId, dryRun })).toMatchObject({ ok: false, status: 400, code: 'INVALID_MEMORY_ENTRY', message: expect.stringContaining('old.a') });
    }
    expect(await storage.getMemory(`carol@${NODE}`, 'old.ok')).toBeNull();
  });

  it('a package\'s entries with and without tags, visibility and Unicode text are stored as they are', async () => {
    const entries = [
      { key: 'kit.full', value: { text: WORDS }, visibility: 'public', tags: ['ledger', HAN] },
      { key: 'kit.plain', value: null },
      { key: 'kit.nulls', value: [1, 'two'], visibility: null, tags: null },
      { key: `kit.${HAN}`, value: WORDS, visibility: 'members', tags: [] },
      { key: 'kit.many', value: 1, tags: Array.from({ length: 40 }, (_, i) => `tag-${i}`) },
    ];
    const made = await createPackageGroup(deps(), { owner: 'bob' }, { name: 'goodkit', components: [memoryPart(entries)], visibility: 'public', status: 'published' });
    if (!made.ok) throw new Error(JSON.stringify(made));
    const out = await installPackage(deps(), person('carol'), { groupId: made.package.packageGroupId });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const at = async (key: string) => { const r = await storage.getMemory(`carol@${NODE}`, key); return [r?.value, r?.visibility, r?.tags?.filter(t => !t.startsWith('pkg:') && !t.includes('goodkit'))]; };
    expect(await at('kit.full')).toEqual([{ text: WORDS }, 'public', ['ledger', HAN]]);
    expect(await at('kit.plain')).toEqual([null, 'private', ['package-installed']]);
    expect(await at('kit.nulls')).toEqual([[1, 'two'], 'private', ['package-installed']]);
    expect(await at(`kit.${HAN}`)).toEqual([WORDS, 'members', []]);
    expect((await at('kit.many'))[2]).toHaveLength(40);
  });

  it('content without `entries`, a JSON list and text that is no JSON are stored whole under the name', async () => {
    for (const [name, content, value] of [['w-obj', '{"a":1}', { a: 1 }], ['w-list', '[1,2]', [1, 2]], ['w-text', `not json ${HAN}`, `not json ${HAN}`]] as const) {
      expect(await register('memory', name, content)).toMatchObject({ success: true });
      expect((await storage.getMemory(`alice@${NODE}`, name))!.value).toEqual(value);
      expect(await deleteComponent(storage, 'memory', name, `alice@${NODE}`)).toBe(true);
      expect(await storage.getMemory(`alice@${NODE}`, name)).toBeNull();
    }
  });

  it('a stored part with broken entries is still read for an update or an uninstall', () => {
    expect(memoryComponentEntries(JSON.stringify({ entries: [null, 5, { key: 7 }, { key: 'a', value: 1, tags: [null, 'x'], visibility: 9 }] }), 'n')).toEqual([{ key: 'a', value: 1, tags: ['x'] }]);
    expect(memoryComponentEntries('null', 'n')).toEqual([]);
    expect(memoryComponentEntries('{"entries":5}', 'n')).toEqual([]);
  });
});

describe('what a CSM or an MSM part declares (V4-11)', () => {
  it('fields of another type take the default, and content that is no object is kept as text', async () => {
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['m-types', 'category: { a: 1 }\nauth: { type: 5 }\nactions: many', { category: 'utility', authType: 'none', actionsCount: 0, definition: { category: { a: 1 }, auth: { type: 5 }, actions: 'many' } }],
      ['m-null', 'null', { category: 'utility', authType: 'none', actionsCount: 0, definition: { raw: 'null' } }],
      ['m-list', '[1, 2]', { category: 'utility', authType: 'none', actionsCount: 0, definition: { raw: '[1, 2]' } }],
      ['m-good', 'category: logistics\nauth: { type: apikey }\nactions: [{ id: ping }]', { category: 'logistics', authType: 'apikey', actionsCount: 1, definition: { category: 'logistics', auth: { type: 'apikey' }, actions: [{ id: 'ping' }] } }],
    ];
    for (const [name, content, row] of cases) {
      expect(await register('msm', name, content), name).toMatchObject({ success: true });
      expect(await storage.getMsm(name)).toMatchObject(row);
    }
    for (const [name, content, serviceType] of [['alice.c-types', 'service: { type: { a: 1 } }', 'other'], ['alice.c-null', 'null', 'other'], ['alice.c-text', '5', 'other'], ['alice.c-good', 'service: { type: directory }', 'directory']]) {
      expect(await register('csm', name!, content!), name).toMatchObject({ success: true });
      expect((await storage.getCsm(name!))!.serviceType).toBe(serviceType);
    }
    expect((await storage.getCsm('alice.c-null'))!.definition).toEqual({ raw: 'null' });
  });
});

describe('the manifest of a package ZIP (V4-7)', () => {
  const base = { name: 'zipkit', author: 'bob', version: 'v1', description: WORDS, category: 'utility', components: [{ id: 'csm-core', type: 'csm', label: 'Core', file: 'components/csm-core.yaml' }] };
  async function zipOf(manifest: unknown, extra: Record<string, string> = {}): Promise<Buffer> {
    const archive = new ZipArchive();
    const chunks: Buffer[] = [];
    archive.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((resolve, reject) => { archive.on('end', () => resolve()); archive.on('error', reject); });
    archive.append(typeof manifest === 'string' ? manifest : YAML.stringify(manifest), { name: 'manifest.yaml' });
    archive.append('{"fields":["a"]}', { name: 'components/csm-core.yaml' });
    for (const [name, text] of Object.entries(extra)) archive.append(text, { name });
    await archive.finalize();
    await done;
    return Buffer.concat(chunks);
  }
  const parse = async (manifest: unknown, extra?: Record<string, string>) => parseZip(await zipOf(manifest, extra), { maxSizeMb: 5 });

  const wrong: Array<[string, unknown, RegExp]> = [
    ['tags: 5', { ...base, tags: 5 }, /tags/],
    ['tags: an object', { ...base, tags: { a: 1 } }, /tags/],
    ['tags: a text', { ...base, tags: 'one' }, /tags/],
    ['a tag that is null', { ...base, tags: ['a', null] }, /tags/],
    ['name: a list', { ...base, name: ['a'] }, /name/],
    ['author: an object', { ...base, author: { a: 1 } }, /author/],
    ['authorGhii: a list', { ...base, authorGhii: [1] }, /authorGhii/],
    ['version: an object', { ...base, version: { a: 1 } }, /version/],
    ['category: true', { ...base, category: true }, /category/],
    ['changelog: a list', { ...base, changelog: ['x'] }, /changelog/],
    ['a component label that is an object', { ...base, components: [{ ...base.components[0], label: { a: 1 } }] }, /label/],
    ['component dependencies that are no list', { ...base, components: [{ ...base.components[0], dependencies: 5 }] }, /dependencies/],
    ['nested too deeply', `${YAML.stringify(base)}extra: ${'['.repeat(400)}${']'.repeat(400)}\n`, /nested/],
    ['a manifest that is null', 'null', /manifest\.yaml/],
    ['a manifest that is a list', '[1]', /manifest\.yaml/],
  ];
  for (const [what, manifest, field] of wrong) {
    it(`${what} is INVALID_MANIFEST with the field named`, async () => {
      await expect(parse(manifest)).rejects.toMatchObject({ code: 'INVALID_MANIFEST', message: expect.stringMatching(field) });
    });
  }

  it('a signature.json nested too deeply is refused, and a flat one is read', async () => {
    await expect(parse(base, { 'signature.json': `{"a":${'['.repeat(400)}${']'.repeat(400)}}` })).rejects.toMatchObject({ code: 'INVALID_MANIFEST', message: expect.stringContaining('signature.json') });
    expect((await parse(base, { 'signature.json': '{"descriptor":{"name":"zipkit"}}' })).attestation).toEqual({ descriptor: { name: 'zipkit' } });
  });

  it('a manifest without tags, and numbers a person wrote without quotes, are read', async () => {
    expect(await parse(base)).toMatchObject({ name: 'zipkit', description: WORDS, tags: [], components: [{ id: 'csm-core', label: 'Core', dependencies: [] }] });
    expect(await parse({ ...base, tags: null, changelog: null, version: 2, name: 2026 })).toMatchObject({ tags: [], version: '2', name: '2026' });
    expect(await parse({ ...base, tags: [2026, HAN] })).toMatchObject({ tags: ['2026', HAN] });
  });

  it('a package this node exports imports again with every field', async () => {
    const made = await createPackageGroup(deps(), { owner: 'bob' }, {
      name: 'roundkit', description: WORDS, category: 'signage', tags: ['ledger', HAN], changelog: HAN, visibility: 'public', status: 'published',
      components: [{ id: 'csm-core', type: 'csm', label: HAN, content: '{"fields":["a"]}', dependencies: [], meta: { note: { deep: nested(195) } } }, { ...memoryPart([{ key: 'r.a', value: WORDS }]), dependencies: ['csm-core'] }],
    });
    if (!made.ok) throw new Error(JSON.stringify(made));
    const parsed = await parseZip(await buildZip(made.package), { maxSizeMb: 5 });
    const out = await importParsedPackage(deps(), { owner: 'carol' }, { parsed, via: 'zip' });
    if (!out.ok) throw new Error(JSON.stringify(out));
    const fields = (p: PackageRecord) => [p.name, p.description, p.category, p.tags, p.changelog, p.components.map(c => [c.id, c.type, c.label, c.content, c.dependencies, c.meta ?? null])];
    expect(fields(out.package)).toEqual(fields(made.package));
  });

  it('a cortex part whose manifest gives other types installs with the defaults, and texts and numbers are kept', async () => {
    const odd = await register('cortex', 'kit-cortex-odd', JSON.stringify({ manifest: JSON.stringify({ metadata: { name: { a: 1 }, version: [1], description: { a: 1 }, author: 5, tags: [{ a: 1 }, 'ledger'] }, spec: { components: [null, { type: { a: 1 }, name: ['x'], content: 'x' }] } }) }));
    expect(odd).toMatchObject({ success: true });
    expect(await storage.getCortexExtension('kit-cortex-odd')).toMatchObject({ shortName: 'Part', version: '1.0.0', description: 'Part', author: '5', tags: ['ledger'], components: [{ type: 'lib', name: '', content: 'x' }] });
    const good = await register('cortex', 'kit-cortex-good', `metadata: { name: tally, version: 2.5, description: "${HAN}", author: bob, tags: [ledger, 2026, "${HAN}"] }`);
    expect(good).toMatchObject({ success: true });
    expect(await storage.getCortexExtension('kit-cortex-good')).toMatchObject({ shortName: 'tally', version: '2.5', description: HAN, author: 'bob', tags: ['ledger', '2026', HAN] });
  });

  it('a part whose content is JSON of another shape is stored or refused by name, and no create or install throws', async () => {
    const contents = ['null', '5', '[]', '""', '{}', '   ', '{"manifest":5}', '{"manifest":null,"libs":5,"scripts":5}', '{"manifest":" ","scripts":{"a.js":5},"libs":{"a.js":5}}',
      '{"manifest":"spec: {components: [null, 5]}"}', '{"components":[null]}', '{"files":null}', '{"files":{"SKILL.md":5}}', '{"toString":1}'];
    for (const type of ['extension', 'cortex', 'skill', 'csm', 'msm', 'memory', 'translation'] as PackageComponentType[]) {
      for (const [i, content] of contents.entries()) {
        const made = await createPackageGroup(deps(), { owner: 'bob' }, {
          name: `odd-${type}-${i}`, components: [{ id: 'part', type, label: 'Part', content, dependencies: [], ...(type === 'skill' ? { meta: { skill: { bindsTo: { toString: 1 } } } } : {}) }], visibility: 'private', status: 'draft',
        });
        // Every answer is about the content, never the author's quota: a stored one is archived at once.
        if (made.ok) await storage.updatePackage(made.package.id, { status: 'archived' });
        else expect(made, `${type} ${content}`).toMatchObject({ status: 400 });
        expect(await register(type, `odd-${type}-${i}`, content), `${type} ${content}`).toHaveProperty('success');
      }
    }
  });

  it('a package stored with other tags stays out of nobody\'s search, and is still found by its name', async () => {
    const sale = async (name: string, tags: unknown) => {
      const made = await createPackageGroup(deps(), { owner: 'bob' }, { name, components: base.components.map(c => ({ id: c.id, type: c.type, label: c.label, content: '{}' })), visibility: 'private', status: 'published' });
      if (!made.ok) throw new Error(JSON.stringify(made));
      await storage.updatePackage(made.package.id, { tags: tags as string[] });
      const now = new Date().toISOString();
      await storage.setMemory({
        key: saleKey(made.package.packageGroupId), ownerGaii: NS_PACKAGE_ACCOUNT_SALES, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
        value: { groupId: made.package.packageGroupId, author: 'bob', state: 'on_sale', prices: [{ id: 'p1', amount: 500, currency: 'EUR', createdAt: now }], purchases: [], preview: [], updatedAt: now },
      } as MemoryRecord);
    };
    await sale('oddsale', 5);
    await sale('nullsale', [null, 'ledger']);
    await sale('goodsale', ['ledger', HAN]);
    const found = async (search: string) => (await listForSale(storage, { search })).packages.map(p => p.name).sort();
    expect(await found('ledger')).toEqual(['goodsale', 'nullsale']);
    expect(await found(HAN)).toEqual(['goodsale']);
    expect(await found('oddsale')).toEqual(['oddsale']);
    for (const p of (await listForSale(storage)).packages) expect((p.tags as unknown[]).every(t => typeof t === 'string')).toBe(true);
  });
});
