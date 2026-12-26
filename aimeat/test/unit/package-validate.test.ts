/**
 * @file test/unit/package-validate.test.ts
 * @description The content checks a package write runs before it stores anything
 *   (services/packages/compose/internal/package-validate.ts): every problem is listed and names its component,
 *   a valid package has none, and createPackageGroup refuses a bad body with 400 PACKAGE_INVALID and
 *   writes nothing, while its dry run answers the problems and also writes nothing.
 * @usage pnpm exec vitest run test/unit/package-validate.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The storage double answers that the author's account is there; no assertion changed.
 *   v1.0.0 — 2026-12-03 — Initial (aimeat-apps RELEASE.md V1).
 */
import { describe, it, expect } from 'vitest';
import { standingAccountReads } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import { validatePackageComponents, dependencyCycles } from '../../src/services/packages/compose/internal/package-validate.js';
import { createPackageGroup } from '../../src/services/packages/compose/package-create.js';

const config = {
    nodeId: 'n1', port: 1, appAssetProbe: false,
    packageMaxComponents: 20, packageMaxSizeMb: 5, packageMaxPerAuthor: 10,
    extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 30_000, extensionMaxApiCalls: 30, extensionMaxDebitPerCall: 100,
} as unknown as AimeatConfig;

/** A storage that holds no package, and records what a write would store. */
function fakeStorage() {
    const written: PackageRecord[] = [];
    const storage = {
        ...standingAccountReads,
        countPackageGroups: async () => 0,
        listVersions: async () => ({ versions: [], total: 0 }),
        getLatestPublished: async () => null,
        getGHIIByOwner: async () => null,
        createPackage: async (r: PackageRecord) => { written.push(r); return r; },
    } as unknown as Storage;
    return { storage, written };
}

const extensionContent = (manifest: string) => JSON.stringify({
    manifest, scripts: { 'm.js': 'export default async function(){ return {}; }' },
});
const goodExtension = extensionContent([
    'metadata: { name: shopext, version: "1.0.0", description: d, author: e }',
    'actions:',
    '  - id: list',
    '    method: GET',
    '    path: /list',
    '    script: m.js',
].join('\n'));
const app = (id: string, html = '<!DOCTYPE html><html><head><title>Shop</title></head><body><h1>Shop</h1></body></html>') =>
    ({ id, type: 'app', content: html, dependencies: [] as string[] });

const check = (components: Parameters<typeof validatePackageComponents>[1]) =>
    validatePackageComponents({ storage: fakeStorage().storage, config }, components, { owner: 'alice', packageName: 'shop' });

describe('validatePackageComponents', () => {
    it('a valid package has no problems', async () => {
        expect(await check([
            app('shop.html'),
            { id: 'shopext', type: 'extension', content: goodExtension, dependencies: [] },
            { id: 'seed', type: 'memory', content: JSON.stringify({ entries: [{ key: 'shop.items', value: [] }] }), dependencies: ['shop.html'] },
        ])).toEqual([]);
    });

    it('a component of an unknown type is a problem that names it', async () => {
        const problems = await check([{ id: 'x', type: 'bogus', content: 'hi' }]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('"x"');
        expect(problems[0]).toContain('"bogus"');
        // A name every object inherits is not a type either.
        expect(await check([{ id: 'y', type: 'toString', content: 'hi' }])).toHaveLength(1);
    });

    it('a duplicate id, an unknown dependency and a cycle are each listed, all in one answer', async () => {
        const problems = await check([
            { ...app('a.html'), dependencies: ['b'] },
            { id: 'b', type: 'memory', content: '{}', dependencies: ['a.html', 'ghost'] },
            { id: 'b', type: 'memory', content: '{}' },
        ]);
        expect(problems.some(p => p.includes('"b"') && p.includes('unique'))).toBe(true);
        expect(problems.some(p => p.includes('"ghost"'))).toBe(true);
        expect(problems.some(p => p.includes('cycle'))).toBe(true);
    });

    it('finds each cycle once, with its path', () => {
        expect(dependencyCycles([
            { id: 'a', dependencies: ['b'] }, { id: 'b', dependencies: ['c'] }, { id: 'c', dependencies: ['a'] }, { id: 'd', dependencies: ['a'] },
        ])).toEqual([['a', 'b', 'c', 'a']]);
        expect(dependencyCycles([{ id: 'a', dependencies: ['a'] }])).toEqual([['a', 'a']]);
        expect(dependencyCycles([{ id: 'a', dependencies: [] }, { id: 'b', dependencies: ['a'] }])).toEqual([]);
    });

    it('an extension whose manifest does not build is a problem with the builder\'s code', async () => {
        const problems = await check([{ id: 'ext', type: 'extension', content: extensionContent('metadata: { name: x }\nactions: nope') }]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatch(/^"ext": the extension manifest does not build: /);
    });

    it('an app the publish lint refuses is a problem with the lint\'s pitfall', async () => {
        const problems = await check([app('broken.html', '<html><body><script>function (</script></body></html>')]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('"broken.html"');
        expect(problems[0]).toContain('APP_ARTIFACT_BROKEN');
    });

    it('a memory component that writes a reserved key is a problem', async () => {
        const problems = await check([{ id: 'seed', type: 'memory', content: JSON.stringify({ entries: [{ key: 'skills.x.manifest', value: 1 }] }) }]);
        expect(problems.some(p => p.includes('RESERVED_KEY'))).toBe(true);
    });
});

describe('createPackageGroup and the content checks', () => {
    const bogus = [{ id: 'x', type: 'bogus', content: 'hi' }];

    it('refuses a bogus component with 400 PACKAGE_INVALID and writes nothing', async () => {
        const { storage, written } = fakeStorage();
        const out = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'shop', components: bogus });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'PACKAGE_INVALID' });
        expect(!out.ok && out.problems?.length).toBe(1);
        expect(written).toHaveLength(0);
    });

    it('a dry run answers the problems and the record, and writes nothing', async () => {
        const { storage, written } = fakeStorage();
        const out = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'shop', components: bogus, dryRun: true });
        expect(out.ok && out.dryRun && out.problems).toHaveLength(1);
        expect(out.ok && out.package.packageGroupId).toBe('shop::alice');
        const valid = await createPackageGroup({ storage, config }, { owner: 'alice' }, { name: 'shop', components: [app('shop.html')], dryRun: true });
        expect(valid.ok && valid.dryRun && valid.problems).toEqual([]);
        expect(written).toHaveLength(0);
    });
});
