/**
 * @file test/unit/front-page-start.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "start" value of the front page switch (AIMEAT_FRONT_PAGE), on the real
 *   bootstrap router over in-memory SQLite:
 *   - the env value is read case- and space-insensitively, and an unknown value stays classic;
 *   - with frontPage 'start', GET / for a browser answers public/front-start.fi.html for a
 *     Finnish Accept-Language and public/front-start.html for ?lang=en, with Vary on the language;
 *   - with frontPage 'classic', GET / answers the SPA shell and not the start page;
 *   - JSON negotiation is untouched by the switch;
 *   - the served page carries the node's head metadata (canonical, og:*, JSON-LD) and keeps its
 *     own title and description.
 * @usage cd aimeat && pnpm exec vitest run test/unit/front-page-start.test.ts
 * @version-history
 *   v1.4.0 — 2026-12-23 — The Spanish copies: who gets them at `/`, and the links between the copies.
 *   v1.3.0 — 2026-11-06 — The page's new headline and titles (the etusivu-mock v1.4.0 design).
 *   v1.2.0 — 2026-11-02 — A browser that lists Finnish anywhere gets Finnish; a marked pick beats it.
 *   v1.1.0 — 2026-10-27 — The head metadata the shell gets: the page was sent as read from disk, so
 *     aimeat.io's front page had no canonical, og:* or JSON-LD from 2026-10-21 (AGENTSCAN S10, S12, S13).
 *   v1.0.0 — 2026-10-21 — Initial (the "accelerate your AI" front page, staged before the flip).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { bootstrapRouter } from '../../src/routes/bootstrap.js';

const NODE_ID = 'aimeat-test-front-start';

let storage: Storage;
let base: AimeatConfig;
const servers: http.Server[] = [];

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
    const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
    for (const [k, val] of Object.entries(vars)) { if (val === undefined) delete process.env[k]; else process.env[k] = val; }
    try { return fn(); } finally {
        for (const [k, val] of Object.entries(saved)) { if (val === undefined) delete process.env[k]; else process.env[k] = val; }
    }
}

async function serve(config: AimeatConfig): Promise<string> {
    const app = express();
    app.use(bootstrapRouter(config, storage));
    const server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(() => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    base = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
});

afterAll(async () => {
    await Promise.all(servers.map(s => new Promise<void>(resolve => s.close(() => resolve()))));
});

describe('AIMEAT_FRONT_PAGE=start', () => {
    it('is read case- and space-insensitively, and an unknown value stays classic', () => {
        expect(withEnv({ AIMEAT_FRONT_PAGE: ' Start ' }, () => loadConfig().config.frontPage)).toBe('start');
        expect(withEnv({ AIMEAT_FRONT_PAGE: 'starts' }, () => loadConfig().config.frontPage)).toBe('classic');
        expect(withEnv({ AIMEAT_FRONT_PAGE: undefined }, () => loadConfig().config.frontPage)).toBe('classic');
    });

    it('serves the Finnish page to a Finnish browser and the English page for ?lang=en', async () => {
        const url = await serve({ ...base, frontPage: 'start' });

        const fi = await fetch(`${url}/`, { headers: { Accept: 'text/html', 'Accept-Language': 'fi-FI,fi;q=0.9' } });
        expect(fi.status).toBe(200);
        expect(fi.headers.get('vary') ?? '').toMatch(/Accept-Language/i);
        const fiText = await fi.text();
        expect(fiText).toContain('<html lang="fi">');
        expect(fiText).toContain('Tekoäly hoitaa tehtävät.');

        const en = await fetch(`${url}/?lang=en`, { headers: { Accept: 'text/html', 'Accept-Language': 'fi-FI' } });
        expect(en.status).toBe(200);
        const enText = await en.text();
        expect(enText).toContain('<html lang="en">');
        expect(enText).toContain('AI handles the tasks.');
    });

    it('gives Finnish to a browser that lists Finnish anywhere, and a pick on this device beats it', async () => {
        const url = await serve({ ...base, frontPage: 'start' });
        const lang = async (headers: Record<string, string>, path = '/') => {
            const res = await fetch(`${url}${path}`, { headers: { Accept: 'text/html', ...headers } });
            return /<html lang="([a-z]+)">/.exec(await res.text())?.[1];
        };
        expect(await lang({ 'Accept-Language': 'en-US,en;q=0.9,fi;q=0.8' })).toBe('fi');
        expect(await lang({ 'Accept-Language': 'en-GB,en;q=0.9' })).toBe('en');
        expect(await lang({ 'Accept-Language': 'en-US,fi;q=0' })).toBe('en');
        expect(await lang({})).toBe('en');
        // What the SPA stored by itself is not a pick; with the mark beside it, it is.
        expect(await lang({ 'Accept-Language': 'fi', Cookie: 'aimeat-lang=en' })).toBe('fi');
        expect(await lang({ 'Accept-Language': 'fi', Cookie: 'aimeat-lang=en; aimeat-lang-chosen=1' })).toBe('en');
        expect(await lang({ 'Accept-Language': 'en', Cookie: 'aimeat-lang=fi; aimeat-lang-chosen=1' })).toBe('fi');
        // The address beats the pick.
        expect(await lang({ Cookie: 'aimeat-lang=fi; aimeat-lang-chosen=1' }, '/?lang=en')).toBe('en');
        const res = await fetch(`${url}/`, { headers: { Accept: 'text/html' } });
        expect(res.headers.get('vary') ?? '').toMatch(/Cookie/i);
    });

    it('gives Spanish for ?lang=es, a Spanish pick and a browser that prefers Spanish to English', async () => {
        const url = await serve({ ...base, frontPage: 'start' });
        const lang = async (headers: Record<string, string>, path = '/') => {
            const res = await fetch(`${url}${path}`, { headers: { Accept: 'text/html', ...headers } });
            return /<html lang="([a-z]+)">/.exec(await res.text())?.[1];
        };
        const es = await fetch(`${url}/?lang=es`, { headers: { Accept: 'text/html', 'Accept-Language': 'en' } });
        expect(es.status).toBe(200);
        expect(await es.text()).toContain('La IA se encarga de las tareas.');
        expect(await lang({ 'Accept-Language': 'es-MX,es;q=0.9,en;q=0.8' })).toBe('es');
        expect(await lang({ 'Accept-Language': 'en', Cookie: 'aimeat-lang=es; aimeat-lang-chosen=1' })).toBe('es');
        // English before Spanish is an English reader, and Finnish anywhere is still a Finnish one.
        expect(await lang({ 'Accept-Language': 'en-US,en;q=0.9,es;q=0.8' })).toBe('en');
        expect(await lang({ 'Accept-Language': 'es,fi;q=0.5' })).toBe('fi');
        expect(await lang({ 'Accept-Language': 'es' }, '/?lang=en')).toBe('en');
        expect(await lang({ 'Accept-Language': 'es' }, '/?lang=sv')).toBe('en');
    });

    it('serves the Spanish OS page, and the English demo page where there is no Spanish copy', async () => {
        for (const [frontPage, expected] of [['os', 'es'], ['demo', 'en']] as const) {
            const url = await serve({ ...base, frontPage });
            const res = await fetch(`${url}/?lang=es`, { headers: { Accept: 'text/html' } });
            expect(res.status).toBe(200);
            expect(await res.text()).toContain(`<html lang="${expected}">`);
        }
    });

    it('links each language copy of a page to the other two', () => {
        const page = (file: string) => readFileSync(new URL(`../../public/${file}`, import.meta.url), 'utf8');
        for (const name of ['front-start', 'front-os', 'wiifm']) {
            const files = [`${name}.html`, `${name}.fi.html`, `${name}.es.html`];
            for (const file of files) {
                for (const other of files) if (other !== file) expect(page(file), `${file} → ${other}`).toContain(`href="/${other}"`);
            }
        }
        for (const file of ['connect.html', 'connect.fi.html', 'connect.es.html']) {
            for (const path of ['/v1/connect', '/v1/connect/fi', '/v1/connect/es']) {
                expect(page(file), `${file} → ${path}`).toContain(`<a href="${path}"`);
                expect(page(file)).toMatch(new RegExp(`<link rel="alternate" hreflang="[a-z]+" href="https://aimeat\\.io${path}">`));
            }
        }
    });

    it('carries the node head metadata and keeps its own title and description', async () => {
        const url = await serve({ ...base, frontPage: 'start' });
        for (const [lang, title] of [['en', 'AIMEAT · AI handles the tasks, you set the direction'], ['fi', 'AIMEAT · Tekoäly hoitaa tehtävät, sinä päätät suunnan'], ['es', 'AIMEAT · La IA se encarga de las tareas, tú marcas el rumbo']] as const) {
            const res = await fetch(`${url}/?lang=${lang}`, { headers: { Accept: 'text/html' } });
            const html = await res.text();
            const head = html.slice(0, html.indexOf('</head>'));
            expect(head).toContain('<link rel="canonical" href="https://node.test/">');
            expect(head).toContain(`<title>${title}</title>`);
            expect(head).toContain(`<meta property="og:title" content="${title}">`);
            expect(head).toMatch(/<meta property="og:description" content="[^"]{50,}">/);
            expect(head).toContain('<meta property="og:url" content="https://node.test/">');
            expect(head.match(/<title>/g)?.length).toBe(1);
            expect(head.match(/<meta name="description"/g)?.length).toBe(1);
            const blocks = [...head.matchAll(/<script type="application\/ld\+json"[^>]*>([^<]*)<\/script>/g)]
                .map(m => JSON.parse(m[1]!) as { '@type': string; name?: string });
            expect(blocks.map(b => b['@type']).sort()).toEqual(['Organization', 'SoftwareApplication', 'WebPage']);
            expect(blocks.find(b => b['@type'] === 'WebPage')?.name).toBe(title);
        }
    });

    it('leaves the classic front page alone when the switch is classic', async () => {
        const url = await serve({ ...base, frontPage: 'classic' });
        const res = await fetch(`${url}/`, { headers: { Accept: 'text/html', 'Accept-Language': 'fi' } });
        const text = await res.text();
        expect(text).not.toContain('front-start.css');
        expect(text).not.toContain('Tekoäly hoitaa tehtävät.');
    });

    it('answers JSON for a JSON request whatever the switch says', async () => {
        const url = await serve({ ...base, frontPage: 'start' });
        const res = await fetch(`${url}/`, { headers: { Accept: 'application/json' } });
        expect(res.headers.get('content-type') ?? '').toMatch(/application\/json/);
        const text = await res.text();
        expect(text).not.toContain('front-start.css');
    });
});
