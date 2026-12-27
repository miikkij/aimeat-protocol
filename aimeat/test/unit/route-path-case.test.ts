/**
 * @file test/unit/route-path-case.test.ts
 * @description Path lists are compared with the path as Express routes it: any letter case, with or
 *   without a trailing slash (middleware/route-path-key.ts). The body guard's contract lookup found no
 *   operation for /V1/MEMORY/x, so enforce mode passed that body unchecked to the handler Express
 *   routed it to (F-cebbb03f7f); the CORS cookie-route list reflected the wildcard origin for
 *   /V1/AUTH/REFRESH (coherence R10). The lowercase path keeps its answer (the designed use).
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { loadBodyContract, buildBodyContract } from '../../src/services/node-docs/openapi-body-contract.js';
import { openapiBodyGuard } from '../../src/middleware/openapi-body-guard.js';
import type { BodyCheckMode } from '../../src/data/openapi-body-modes.js';
import { corsMiddleware } from '../../src/middleware/cors.js';
import type { AimeatConfig } from '../../src/config.js';

describe('the body contract is looked up as Express routes the path', () => {
    const contract = loadBodyContract();
    it('finds the same operation for the path in any letter case and with a trailing slash', () => {
        expect(contract).toBeTruthy();
        const lower = contract!.match('PUT', '/v1/memory/notes.a');
        expect(lower).toBeTruthy();
        expect(contract!.match('PUT', '/V1/MEMORY/notes.a')).toBe(lower);
        expect(contract!.match('put', '/v1/Memory/notes.a/')).toBe(lower);
    });
});

describe('enforce mode refuses a body sent to a route spelled in another letter case', () => {
    const thing = { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 10 } } };
    const DOC = { paths: { '/v1/things/{id}': { put: { requestBody: { required: true, content: { 'application/json': { schema: thing } } } } } } };

    async function put(path: string, body: unknown): Promise<{ status: number; handled: number }> {
        const a = express();
        a.use(express.json());
        a.use(openapiBodyGuard('case-node', {
            load: () => buildBodyContract(DOC as never), hasSession: () => true, mode: () => 'enforce' as BodyCheckMode,
        }));
        let handled = 0;
        a.put('/v1/things/:id', (_req, res) => { handled++; res.status(201).json({ ok: true }); });
        const server = a.listen(0);
        try {
            const port = (server.address() as AddressInfo).port;
            const res = await fetch(`http://127.0.0.1:${port}${path}`, {
                method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
            });
            return { status: res.status, handled };
        } finally { server.close(); }
    }

    it('Express routes /V1/THINGS/1 to the handler, and the guard refuses the body there too', async () => {
        const bad = { name: 'x', extra: 'not in the contract' };
        expect(await put('/v1/things/1', bad)).toEqual({ status: 400, handled: 0 });
        expect(await put('/V1/THINGS/1', bad)).toEqual({ status: 400, handled: 0 });
    });

    it('a body the contract takes still reaches the handler in either spelling', async () => {
        expect(await put('/v1/things/1', { name: 'ok' })).toEqual({ status: 201, handled: 1 });
        expect(await put('/V1/Things/1/', { name: 'ok' })).toEqual({ status: 201, handled: 1 });
    });
});

describe('the CORS cookie routes are recognised in any letter case', () => {
    function preflight(path: string): Record<string, string> {
        const headers: Record<string, string> = {};
        const res = {
            setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
            status: () => res, end: () => res,
        } as unknown as Response;
        const config = { anonymousMode: false, corsAllowedOrigins: ['*'] } as unknown as AimeatConfig;
        void corsMiddleware(config)({ method: 'OPTIONS', path, headers: { origin: 'https://shop.apps.example.test' } } as unknown as Request, res, () => undefined);
        return headers;
    }
    it('gives no wildcard grant to the refresh route, whatever its spelling', async () => {
        const lower = preflight('/v1/auth/refresh');
        const upper = preflight('/V1/AUTH/REFRESH');
        await new Promise(r => setTimeout(r, 0));
        expect(lower['access-control-allow-origin']).toBeUndefined();
        expect(upper['access-control-allow-origin']).toBeUndefined();
    });
    it('still grants an ordinary API route to an app origin', async () => {
        const memory = preflight('/v1/memory/notes');
        await new Promise(r => setTimeout(r, 0));
        expect(memory['access-control-allow-origin']).toBe('https://shop.apps.example.test');
    });
});
