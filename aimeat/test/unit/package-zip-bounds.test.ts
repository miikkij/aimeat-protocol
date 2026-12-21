/**
 * @file test/unit/package-zip-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The package ZIP reader decodes each archive file once (security review portion 29,
 *   F-3060c48601): a manifest that names one file from many components, lists more components than
 *   the bound, or is no list is refused before any file is decoded. And the export names a
 *   component's file safely whatever its id (F-4efd9717fd): an id with `../` travels as itself under a
 *   file named from its hash, so the export imports again. Ordinary packages keep their file names.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-zip-bounds.test.ts
 * @version-history
 *   2026-12-21 — Initial (security review portion 29, F-3060c48601, F-4efd9717fd).
 */
import { describe, it, expect } from 'vitest';
import { ZipArchive } from 'archiver';
import YAML from 'yaml';
import yauzl from 'yauzl';
import { buildZip, parseZip, ZipValidationError } from '../../src/services/packages/compose/package-zip.js';
import type { PackageRecord } from '../../src/storage/interface.js';

async function zipOf(entries: Array<{ name: string; content: string }>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const archive = new ZipArchive({ zlib: { level: 9 } });
        const chunks: Buffer[] = [];
        archive.on('data', (d: Buffer) => chunks.push(d));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);
        for (const e of entries) archive.append(e.content, { name: e.name });
        void archive.finalize();
    });
}

const head = { 'aimeat-package': '1.0', name: 'bounds', author: 'alice', version: 'v1', description: '', category: 'other' };
const component = (id: string, file: string) => ({ id, type: 'app', label: id, file, dependencies: [] });

async function codeOf(p: Promise<unknown>): Promise<string> {
    try { await p; return 'parsed'; } catch (e) { return e instanceof ZipValidationError ? e.code : `other: ${String(e)}`; }
}

function entryNames(buf: Buffer): Promise<string[]> {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
            if (err || !zip) { reject(err); return; }
            const names: string[] = [];
            zip.on('error', reject);
            zip.on('entry', (e: yauzl.Entry) => { names.push(e.fileName); zip.readEntry(); });
            zip.on('end', () => resolve(names));
            zip.readEntry();
        });
    });
}

function pkgWith(ids: string[]): PackageRecord {
    return {
        id: 'p1', packageGroupId: 'bounds::alice', name: 'bounds', author: 'alice', authorGhii: 'alice@node-1',
        version: 'v1', changelog: '', description: '', category: 'other', tags: [], visibility: 'private', status: 'published',
        components: ids.map(id => ({ id, type: 'app' as const, label: id, content: `<html>${id}</html>`, contentHash: 'x', dependencies: [] })),
        manifest: '', createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z',
    } as PackageRecord;
}

describe('parseZip decodes each archive file once', () => {
    it('refuses a manifest whose components name one file many times, before decoding it', async () => {
        const big = 'a'.repeat(1024 * 1024);
        const manifest = { ...head, components: Array.from({ length: 50 }, (_, i) => component(`c${i}`, 'components/big.html')) };
        const zip = await zipOf([{ name: 'manifest.yaml', content: YAML.stringify(manifest) }, { name: 'components/big.html', content: big }]);
        // A ZIP of a few kilobytes: 50 entries naming one 1 MB file were 50 MB of decoded strings.
        expect(zip.length).toBeLessThan(16 * 1024);
        expect(await codeOf(parseZip(zip, { maxSizeMb: 50 }))).toBe('INVALID_MANIFEST');
    });

    it('refuses more components than the bound, and a components field that is no list', async () => {
        const files = Array.from({ length: 6 }, (_, i) => ({ name: `components/c${i}.html`, content: `<html>${i}</html>` }));
        const six = { ...head, components: files.map((f, i) => component(`c${i}`, f.name)) };
        const zip = await zipOf([{ name: 'manifest.yaml', content: YAML.stringify(six) }, ...files]);
        expect(await codeOf(parseZip(zip, { maxSizeMb: 50, maxComponents: 5 }))).toBe('INVALID_MANIFEST');
        // Use kept: the same archive under the default bound parses, each component once.
        const parsed = await parseZip(zip, { maxSizeMb: 50 });
        expect(parsed.components.map(c => c.id)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);

        const notList = await zipOf([{ name: 'manifest.yaml', content: YAML.stringify({ ...head, components: { a: 1 } }) }]);
        expect(await codeOf(parseZip(notList, { maxSizeMb: 50 }))).toBe('INVALID_MANIFEST');
    });
});

describe('buildZip names component files safely', () => {
    it('an id with ../ is exported under a hashed name and imports back under its own id', async () => {
        const zip = await buildZip(pkgWith(['../../evil', 'main']));
        const names = await entryNames(zip);
        expect(names.some(n => n.includes('..'))).toBe(false);
        const parsed = await parseZip(zip, { maxSizeMb: 50 });
        const evil = parsed.components.find(c => c.id === '../../evil');
        expect(evil?.content).toBe('<html>../../evil</html>');
    });

    it('an ordinary id keeps the file name it always had', async () => {
        const zip = await buildZip(pkgWith(['app-admin', 'apps/main']));
        expect((await entryNames(zip)).filter(n => n.startsWith('components/')).sort()).toEqual(['components/app-admin.html', 'components/apps/main.html']);
        const parsed = await parseZip(zip, { maxSizeMb: 50 });
        expect(parsed.components.map(c => c.content)).toEqual(['<html>app-admin</html>', '<html>apps/main</html>']);
    });
});
