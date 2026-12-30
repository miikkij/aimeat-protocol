/**
 * @file test/unit/request-shape-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits every request meets before a route runs: how deep a JSON body may be nested,
 *   how large a packed body may unpack, how fast the junk check reads a body of many small values, and
 *   a route parameter with a percent sign in it. On a real HTTP server.
 * @usage pnpm exec vitest run test/unit/request-shape-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { findJunk, inputJunkGuard } from '../../src/middleware/input-junk.js';
import { packedBodyLimit } from '../../src/middleware/packed-body-limit.js';
import { countsInRange, parseQuery } from '../../src/middleware/single-query.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';
import { openapiBodyGuard } from '../../src/middleware/openapi-body-guard.js';
import { buildBodyContract } from '../../src/services/node-docs/openapi-body-contract.js';
import { JSON_MAX_DEPTH, deeperThan } from '../../src/utils/json-depth.js';
import { routeText } from '../../src/utils/uri-decode.js';
import { cpuNow } from '../helpers/cpu-time.js';

const MB = 1024 * 1024;
let server: http.Server;
let base = '';

beforeAll(async () => {
    const app = express();
    app.use((req, res, next) => express.json({ limit: packedBodyLimit(req.headers, 5 * MB) })(req, res, next));
    app.use(inputJunkGuard('test-node'));
    app.post('/v1/echo', (req, res) => { res.json({ body: req.body }); });
    app.get('/v1/key/:key', (req, res) => { res.json({ key: routeText(req.params.key) }); });
    app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(err.status ?? 500).json({ error: { code: 'X' } });
    });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise(resolve => server.close(resolve)));

const nested = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);
const post = (body: string | Buffer, headers: Record<string, string> = {}) => fetch(`${base}/v1/echo`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body as unknown as string,
});

describe('a nested body', () => {
    it('is refused with a reason past the limit, and passes at it', async () => {
        const deep = await post(nested(JSON_MAX_DEPTH + 1));
        expect(deep.status).toBe(400);
        const answer = await deep.json() as { error: { code: string; details: { fields?: unknown } } };
        expect(answer.error.code).toBe('VALIDATION_ERROR');
        expect(JSON.stringify(answer)).toContain('too_deep');
        expect((await post(nested(JSON_MAX_DEPTH))).status).toBe(200);
    });

    it('is measured without a stack overflow, sideways as well as down', () => {
        expect(deeperThan(JSON.parse(nested(100_000)))).toBe(true);
        expect(deeperThan({ a: { b: [{ c: 1 }] } }, 4)).toBe(false);
        expect(deeperThan({ a: { b: [{ c: 1 }] } }, 3)).toBe(true);
        expect(deeperThan('text', 0)).toBe(false);
        expect(deeperThan(null, 0)).toBe(false);
    });
});

describe('a packed body', () => {
    it('that unpacks to hundreds of times its size is refused', async () => {
        const packed = gzipSync(JSON.stringify({ a: 'x'.repeat(4 * MB) }));
        expect(packed.byteLength).toBeLessThan(10_000);
        expect((await post(packed, { 'Content-Encoding': 'gzip' })).status).toBe(413);
    });

    it('of ordinary text is read whole, in any script', async () => {
        const words = Array.from({ length: 40_000 }, (_, i) => `${i} 我能吞下玻璃而不傷身體 ${Math.imul(i, 2654435761) >>> 0}`);
        const plain = JSON.stringify(words);
        expect(Buffer.byteLength(plain)).toBeGreaterThan(MB);
        const answer = await post(gzipSync(plain), { 'Content-Encoding': 'gzip' });
        expect(answer.status).toBe(200);
        expect((await answer.json() as { body: string[] }).body).toEqual(words);
    });

    it('keeps the plain limit for a plain body', () => {
        expect(packedBodyLimit({}, 5 * MB)).toBe(5 * MB);
        expect(packedBodyLimit({ 'content-encoding': 'identity' }, 5 * MB)).toBe(5 * MB);
        expect(packedBodyLimit({ 'content-encoding': 'gzip', 'content-length': '100' }, 5 * MB)).toBe(MB);
        expect(packedBodyLimit({ 'content-encoding': 'gzip' }, 5 * MB)).toBe(MB);
        expect(packedBodyLimit({ 'content-encoding': 'gzip', 'content-length': '100' }, 64 * 1024)).toBe(64 * 1024);
        expect(packedBodyLimit({ 'content-encoding': 'gzip', 'content-length': String(MB) }, 5 * MB)).toBe(5 * MB);
    });
});

describe('the junk check', () => {
    it('reads two million small values in well under a second', () => {
        const many = JSON.parse(`[${'0,'.repeat(2_000_000)}0]`) as unknown;
        const from = cpuNow();
        expect(findJunk(many)).toEqual([]);
        expect(cpuNow() - from).toBeLessThan(700);
    });

    it('names the place of a bad character at depth, and stops at the most it reports', () => {
        expect(findJunk({ a: [{ b: 'x\u0000' }] })).toEqual([{ path: 'a.0.b', reason: 'nul_byte' }]);
        expect(findJunk(Array.from({ length: 50 }, () => '\ud800'))).toHaveLength(20);
    });
});

describe('a count in the query', () => {
    it('past what a list or a date holds is read as the largest one; every other value goes to the route', () => {
        expect(countsInRange({ limit: '99999999999999999999', q: 'a' })).toEqual({ limit: '2147483647', q: 'a' });
        expect(countsInRange({ offset: '1e300', days: '200000' })).toEqual({ offset: '2147483647', days: '100000' });
        expect(countsInRange({ page: '-Infinity' })).toEqual({ page: '-2147483647' });
        expect(countsInRange({ limit: ['99999999999', '1'] })).toEqual({ limit: ['2147483647', '1'] });
        for (const query of [{}, { limit: '' }, { limit: '100000' }, { limit: 'all' }, { limit: 'NaN' }, { days: '3650' }, { q: '99999999999999999999' }, { since: '1767139200000' }]) {
            expect(countsInRange(query)).toBeUndefined();
        }
    });

    it('is brought to its largest value where the address is parsed, and the rest reads as Express reads it', () => {
        expect({ ...parseQuery('limit=99999999999&q=%E9%9D%9C&tag=a&tag=b&x[y]=1') }).toEqual({ limit: '2147483647', q: '靜', tag: ['a', 'b'], 'x[y]': '1' });
        expect({ ...parseQuery('') }).toEqual({});
    });
});

describe('a route that validates its own body and misses a field', () => {
    const contract = buildBodyContract({ paths: { '/v1/own': { post: { requestBody: { content: { 'application/json': { schema: {
        type: 'object', properties: { key: { type: 'string' } } } } } } } } } } as never);
    const run = async (body: unknown, fail: (key: never) => void): Promise<[number, string]> => {
        const app = express();
        app.use(express.json());
        app.use(openapiBodyGuard('test-node', { load: () => contract, loadNow: true, mode: () => 'enforce', exempt: ['POST /v1/own'] }));
        app.post('/v1/own', (req, res) => { fail((req.body as { key: never }).key); res.json({ done: true }); });
        app.use(errorHandler('test-node'));
        const s = await new Promise<http.Server>(resolve => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
        try {
            const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/own`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            return [r.status, JSON.stringify(await r.json())];
        } finally { s.close(); }
    };
    const startsWith = (key: never): void => { (key as string).startsWith('x'); };

    it('answers 400 with the field when it fails on it', async () => {
        const [status, text] = await run({ key: 5 }, startsWith);
        expect(status).toBe(400);
        expect(text).toContain('"path":"key"');
        expect(text).toContain('invalid_type');
    });

    it('answers itself when it takes the body, and 500 when the fault is the node\'s', async () => {
        expect((await run({ key: 5 }, () => undefined))[0]).toBe(200);
        expect((await run({ key: 'x' }, () => { throw new TypeError('a fault of the node'); }))[0]).toBe(500);
        expect((await run({ key: 5 }, () => { throw new Error('the database is away'); }))[0]).toBe(500);
    });
});

describe('a route parameter with a percent sign', () => {
    const read = async (path: string): Promise<[number, string]> => {
        const r = await fetch(`${base}/v1/key/${path}`);
        return [r.status, (await r.json() as { key: string }).key];
    };

    it('is a text, never an error', async () => {
        expect(await read(encodeURIComponent('100%'))).toEqual([200, '100%']);
        expect(await read(encodeURIComponent("x%' OR 1=1"))).toEqual([200, "x%' OR 1=1"]);
        expect(await read(encodeURIComponent('%zz'))).toEqual([200, '%zz']);
        expect(await read(encodeURIComponent('我能.吞下/玻璃'))).toEqual([200, '我能.吞下/玻璃']);
    });

    it('keeps serving a key that is encoded twice, and never yields a NUL from one', async () => {
        expect(await read(encodeURIComponent(encodeURIComponent('a/b c')))).toEqual([200, 'a/b c']);
        expect(await read('a%2500b')).toEqual([200, 'a%00b']);
        expect(await read('a%25ffb')).toEqual([200, 'a%ffb']);
    });
});
