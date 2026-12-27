/**
 * @file test/unit/shared-app-host.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one rule of the bare app host (src/middleware/shared-app-host.ts): whatever a route
 *   answers there, a browser gives no document of it that host's own origin, except the node's page that
 *   holds an app in a frame. Over HTTP with real Host headers, against routes that answer in every way the
 *   node's routes do. The walk through the real node's paths is test/e2e-app-shared-host.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/shared-app-host.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { type Response } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AimeatConfig } from '../../src/config.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { markFramePage } from '../../src/middleware/shared-app-host.js';
import { serveSpa } from '../../src/routes/portal-spa.js';
import { setServedDomainsForTest } from '../../src/services/app-domains-record/registry.js';
import { hostRequest } from '../helpers/host-request.js';

const APPS = 'apps.node.test';
const config = { baseUrl: 'https://node.test', appHost: APPS, appOriginEnabled: true } as unknown as AimeatConfig;
const PAGE = '<script>theirs()</script>';
const answers: Record<string, (res: Response) => void> = {
    'a page': (res) => { res.type('html').send(PAGE); },
    'a page with a policy of its own': (res) => { res.setHeader('Content-Security-Policy', "default-src 'self'"); res.type('html').send(PAGE); },
    'a page whose sandbox keeps the origin': (res) => { res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-same-origin'); res.type('html').send(PAGE); },
    'an SVG': (res) => { res.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg"><script>theirs()</script></svg>'); },
    'an XHTML page': (res) => { res.type('application/xhtml+xml').send(PAGE); },
    'an XML file': (res) => { res.type('application/xml').send('<x/>'); },
    'headers given to writeHead': (res) => { res.writeHead(200, { 'content-type': 'text/html', 'Content-Security-Policy': "default-src 'self'" }); res.end(PAGE); },
    'a flat list given to writeHead': (res) => { res.writeHead(200, 'OK', ['Content-Type', 'text/html']); res.end(PAGE); },
    'no type at all': (res) => { res.end(PAGE); },
    'headers flushed first': (res) => { res.setHeader('Content-Type', 'text/html'); res.flushHeaders(); res.end(PAGE); },
    'an error page': (res) => { res.status(404).type('html').send(PAGE); },
};
const inert: Record<string, string> = { picture: 'image/png', sound: 'audio/mpeg', video: 'video/mp4', PDF: 'application/pdf', text: 'text/plain; charset=utf-8' };

let server: http.Server;
let base = '';
beforeAll(async () => {
    setServedDomainsForTest([]);
    const app = express();
    app.use(subdomainMiddleware(config));
    app.get('/answer/:name', (req, res) => { answers[req.params.name]!(res); });
    app.get('/inert/:name', (req, res) => { res.setHeader('Content-Security-Policy', "default-src 'none'"); res.type(inert[req.params.name]!).send('bytes'); });
    app.get('/frame-page', (_req, res) => { markFramePage(res); res.setHeader('Content-Security-Policy', "script-src 'self'"); res.type('html').send('the node\'s page'); });
    app.get('/v1/profile', (_req, res) => { serveSpa(res, 'no such file', config, '/v1/profile'); });
    app.get(['/sw.js', '/files/worker.js'], (_req, res) => { res.type('application/javascript').send('served()'); });
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise(r => server.close(r)); });

const get = (path: string, host = APPS, headers: Record<string, string> = {}) => hostRequest(base, path, host, { headers: { accept: 'text/html', ...headers } });
/** Every policy the browser enforces; a document is opaque when one of them sandboxes it without its origin. */
const opaque = (csp: string | null) => (csp ?? '').split(', ').some(p => /(^|; *)sandbox( |;|$)/.test(p) && !p.includes('allow-same-origin'));

describe('the bare app host', () => {
    it.each(Object.keys(answers))('%s gets an opaque origin and nosniff', async (name) => {
        for (const headers of [{}, { 'x-app-origin': '1' }] as Array<Record<string, string>>) {
            const r = await get(`/answer/${encodeURIComponent(name)}`, APPS, headers);
            expect(r.body).toContain(name === 'an XML file' ? '<x/>' : 'theirs()');
            expect(opaque(r.header('content-security-policy')), String(r.header('content-security-policy'))).toBe(true);
            expect(r.header('x-content-type-options')).toBe('nosniff');
        }
    });
    it('keeps the route\'s own policy beside it, and its script still runs', async () => {
        const csp = (await get(`/answer/${encodeURIComponent('a page with a policy of its own')}`)).header('content-security-policy') ?? '';
        expect(csp).toContain("default-src 'self'");
        expect(csp).toContain('allow-scripts');
    });
    it('USE: a picture, sound, video, PDF and plain text go out as the route sent them', async () => {
        for (const name of Object.keys(inert)) expect((await get(`/inert/${name}`)).header('content-security-policy'), name).toBe("default-src 'none'");
    });
    it('USE: the node\'s frame page keeps the origin', async () => {
        expect((await get('/frame-page')).header('content-security-policy')).toBe("script-src 'self'");
    });
    it('a page of the node opens on the node, where a person can sign in', async () => {
        const r = await get('/v1/profile?tab=x');
        expect(r.status).toBe(302);
        expect(r.header('location')).toBe('https://node.test/v1/profile?tab=x');
    });
    it('a service worker registered there before is ended; the node\'s own is served', async () => {
        const worker = { 'service-worker': 'script' };
        const theirs = await get('/files/worker.js', APPS, worker);
        expect(theirs.body).toContain('registration.unregister()');
        expect(theirs.header('content-type')).toContain('javascript');
        expect((await get('/sw.js', APPS, worker)).body).toBe('served()');
        expect((await get('/files/worker.js')).body, 'USE: the file itself is served').toBe('served()');
        expect((await get('/files/worker.js', `shop.${APPS}`, worker)).body, 'USE: an app\'s own address').toBe('served()');
    });
});

describe('every other host', () => {
    it.each(['node.test', `shop.${APPS}`])('%s sends what the route sent', async (host) => {
        const r = await get(`/answer/${encodeURIComponent('a page with a policy of its own')}`, host);
        expect(r.header('content-security-policy')).toBe("default-src 'self'");
    });
});
