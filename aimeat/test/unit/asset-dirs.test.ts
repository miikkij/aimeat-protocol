/**
 * @file test/unit/asset-dirs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Resolves the three served asset trees against REAL throwaway directories shaped
 *   like each layout the node runs in: the dev checkout, a compiled tree inside that checkout, an
 *   npm install (dist/ and nothing else), and a scaffolded CWD. The npm case is the one that was
 *   wrong in production on aimeat@3.13.1 — the static/ tree resolved to nothing, so
 *   /app-catalog.html, /manifest.json, /app-silent.html and /app-login.js were all 404 — and it
 *   fails on the candidate list this replaced.
 * @usage pnpm test -- asset-dirs
 * @version-history
 *   2026-12-27 — The front page finds the SPA shell from services/site/.
 *   2026-12-27 — The two services that read a shipped file by a path from their own folder find it.
 *   2026-12-26 — Every caller in src/ passes a folder one level under src/.
 *   v1.0.0 -- 2026-09-08 -- Initial, with the four layouts.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { assetDirCandidates, resolveAssetDir } from '../../src/server-bootstrap/asset-dirs.js';
import { readSeed } from '../../src/services/ai-catalog/store.js';
import { csmTemplates } from '../../src/services/csm/csm-service.js';
import { SiteService } from '../../src/services/site/site.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';

const scratch = mkdtempSync(join(tmpdir(), 'aimeat-asset-dirs-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Build one package tree under the scratch dir and hand back its root. */
function layout(name: string, dirs: string[]): string {
    const root = join(scratch, name);
    for (const d of dirs) mkdirSync(join(root, ...d.split('/')), { recursive: true });
    return root;
}

/** A directory carrying nothing, to stand in for a CWD that must not answer. */
const elsewhere = layout('elsewhere', ['.']);

const SOURCE_TREE = ['src/server-bootstrap', 'public', 'locales', 'src/static'];
const PACKAGE_TREE = ['dist/src/server-bootstrap', 'dist/public', 'dist/locales', 'dist/static'];

describe('asset tree resolution, per install layout', () => {
    it('dev checkout run through tsx: the source tree', () => {
        const root = layout('dev', SOURCE_TREE);
        const serverDir = join(root, 'src', 'server-bootstrap');
        expect(resolveAssetDir('public', serverDir, elsewhere)).toBe(join(root, 'public'));
        expect(resolveAssetDir('locales', serverDir, elsewhere)).toBe(join(root, 'locales'));
        expect(resolveAssetDir('static', serverDir, elsewhere)).toBe(join(root, 'src', 'static'));
    });

    it('npm install: dist/ is all there is, and static/ lives there too', () => {
        const root = layout('npm', PACKAGE_TREE);
        const serverDir = join(root, 'dist', 'src', 'server-bootstrap');
        expect(resolveAssetDir('public', serverDir, elsewhere)).toBe(join(root, 'dist', 'public'));
        expect(resolveAssetDir('locales', serverDir, elsewhere)).toBe(join(root, 'dist', 'locales'));
        // The one that was missing: src/static is copied to dist/static, so a candidate written as
        // <serverDir>/../../src/static reads dist/src/static, which no layout has ever had.
        expect(resolveAssetDir('static', serverDir, elsewhere)).toBe(join(root, 'dist', 'static'));
    });

    it('compiled tree inside the checkout: the packaged copy, matching the code that is running', () => {
        const root = layout('built', [...SOURCE_TREE, ...PACKAGE_TREE]);
        const serverDir = join(root, 'dist', 'src', 'server-bootstrap');
        expect(resolveAssetDir('public', serverDir, elsewhere)).toBe(join(root, 'dist', 'public'));
        expect(resolveAssetDir('locales', serverDir, elsewhere)).toBe(join(root, 'dist', 'locales'));
        expect(resolveAssetDir('static', serverDir, elsewhere)).toBe(join(root, 'dist', 'static'));
    });

    it('scaffolded: the operator\'s own working directory wins over everything', () => {
        const root = layout('scaffold-pkg', PACKAGE_TREE);
        const cwd = layout('scaffold-cwd', ['public', 'locales', 'static']);
        const serverDir = join(root, 'dist', 'src', 'server-bootstrap');
        expect(resolveAssetDir('public', serverDir, cwd)).toBe(join(cwd, 'public'));
        expect(resolveAssetDir('locales', serverDir, cwd)).toBe(join(cwd, 'locales'));
        expect(resolveAssetDir('static', serverDir, cwd)).toBe(join(cwd, 'static'));
    });

    it('a tree that was never shipped resolves to nothing rather than a wrong guess', () => {
        const root = layout('bare', ['dist/src/server-bootstrap']);
        const serverDir = join(root, 'dist', 'src', 'server-bootstrap');
        expect(resolveAssetDir('static', serverDir, elsewhere)).toBeUndefined();
    });
});

describe('the callers', () => {
    // The candidates count two folders up from the caller, to the package root. A module that lies
    // deeper and passes its own folder finds the tree in a checkout and nothing in a built node.
    it('each pass a folder one level under src/', () => {
        const src = join(import.meta.dirname, '..', '..', 'src');
        const seen: string[] = [];
        for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))) {
            const text = readFileSync(join(src, file), 'utf8');
            for (const [, ups] of text.matchAll(/resolveAssetDir\('\w+',\s*(?:join\()?(?:dirname\(fileURLToPath\(import\.meta\.url\)\)|__dirname)((?:, '\.\.')*)/g)) {
                const base = relative(src, normalize(join(src, dirname(file), ...ups.split(', ').filter(Boolean).map(() => '..'))));
                seen.push(`${file.split(sep).join('/')}: ${base.split(sep).length}`);
            }
        }
        expect(seen.length).toBeGreaterThan(8);
        expect(seen.filter(s => !s.endsWith(': 1'))).toEqual([]);
    });
});

describe('the candidate lists themselves', () => {
    it('name the packaged location of every tree', () => {
        const serverDir = join('/pkg', 'dist', 'src', 'server-bootstrap');
        for (const tree of ['public', 'locales', 'static'] as const) {
            expect(assetDirCandidates(tree, serverDir, '/cwd'))
                .toContain(join('/pkg', 'dist', tree));
        }
    });

    it('carry no duplicate, so public/ and locales/ do not try the same path twice', () => {
        for (const tree of ['public', 'locales', 'static'] as const) {
            const candidates = assetDirCandidates(tree, '/pkg/src/server-bootstrap', '/cwd');
            expect(new Set(candidates).size).toBe(candidates.length);
        }
    });
});

describe('a service that reads a shipped file by a path from its own folder', () => {
    it('finds the seed of the model catalogue', () => {
        expect(readSeed()?.models.length).toBeGreaterThan(0);
    });

    it('finds the CSM examples', () => {
        expect(csmTemplates().map(t => t.type)).toContain('auction');
    });

    it('finds the SPA shell for a front page without a template', async () => {
        const site = new SiteService(loadConfig().config, new SqliteStorage(':memory:') as unknown as Storage);
        expect(await site.getPortalHtml(undefined, undefined, undefined)).toContain('type="importmap"');
    });
});
