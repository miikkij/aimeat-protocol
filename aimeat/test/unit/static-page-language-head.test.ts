/**
 * @file test/unit/static-page-language-head.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The language copies of the static information pages (privacy, terms, connect) on the
 *   real portal router: each is served with the title, description and canonical address of its own
 *   language. They were served as "AIMEAT" with the English site description, because the registry
 *   entry that restores a page's own title covers only the English path.
 * @usage cd aimeat && pnpm exec vitest run test/unit/static-page-language-head.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { portalRouter } from '../../src/routes/portal.js';

let server: http.Server;
let url = '';

beforeAll(async () => {
    const config: AimeatConfig = {
        ...loadConfig().config, nodeId: 'aimeat-test-language-head', baseUrl: 'https://node.test',
        operator: {
            ...loadConfig().config.operator, type: 'natural_person', name: 'Alice', email: 'alice@example.com', country: 'Finland',
            hostingName: 'Example Hosting', hostingLocation: 'Finland', supervisoryName: 'Example Authority',
            supervisoryUrl: 'https://authority.example', effectiveDate: '2026-01-01',
        },
    };
    const app = express();
    app.use(portalRouter(config, new SqliteStorage(':memory:') as unknown as Storage));
    server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

describe('a language copy of a static page', () => {
    it.each([
        ['/v1/connect/fi', /^Yhdistä AIMEAT/, 'fi'],
        ['/v1/connect/es', /^Conecta AIMEAT/, 'es'],
        ['/v1/privacy/fi', /^Tietosuojaseloste/, 'fi'],
        ['/v1/terms/fi', /^Käyttöehdot/, 'fi'],
        ['/v1/privacy/es', /^Política de privacidad/, 'es'],
        ['/v1/terms/es', /^Términos de servicio/, 'es'],
    ])('%s has its own title, description and address', async (path, title, lang) => {
        const res = await fetch(`${url}${path}`, { headers: { Accept: 'text/html' } });
        const html = await res.text();
        expect(res.status, html.slice(0, 200)).toBe(200);
        const head = html.slice(0, html.indexOf('</head>'));
        expect(html).toMatch(new RegExp(`<html[^>]* lang="${lang}"`));
        expect(head.match(/<title>([^<]*)<\/title>/)?.[1]).toMatch(title);
        expect(head.match(/<meta property="og:title" content="([^"]*)"/)?.[1]).toMatch(title);
        expect(head.match(/<meta name="description" content="([^"]*)"/)?.[1]).not.toMatch(/\bthe\b/i);
        expect(head).toContain(`<link rel="canonical" href="https://node.test${path}">`);
        expect(head.match(/<title>/g)?.length).toBe(1);
    });

    it('leaves the English page with the registry\'s title', async () => {
        const head = (await (await fetch(`${url}/v1/connect`, { headers: { Accept: 'text/html' } })).text()).split('</head>')[0];
        expect(head.match(/<title>([^<]*)<\/title>/)?.[1]).toMatch(/connect/i);
        expect(head).toContain('<link rel="canonical" href="https://node.test/v1/connect">');
    });
});
