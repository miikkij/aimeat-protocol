/**
 * @file test/unit/ai-data-keep-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app published before an AI call asked for the word of the content it names goes on
 *   making that call after the once-only step, however its code builds the call's options.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change prover, security review portion 33).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { Router } from 'express';
import { generateKeyPair } from 'jose';
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { aiUnitNode, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { aiRouter } from '../../src/routes/ai.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { keepAiDataForAppsOnce } from '../../src/services/app/ai-data-keep-migration.js';

let node: AiUnitNode;
let scopes: string[] = [];
let n = 0;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const past = new Date(Date.now() - 3_600_000).toISOString();
beforeAll(async () => {
    const pair = await generateKeyPair('EdDSA', { extractable: true });
    initDownloadTokenKeys(pair.privateKey as CryptoKey, pair.publicKey as CryptoKey);
});
beforeEach(async () => {
    providerNet.reset();
    providerNet.answer = () => jsonAnswer({ data: [{ b64_json: PNG.toString('base64') }], usage: { cost: 0.2 } });
    node = await aiUnitNode({ nodeId: `aimeat-keep-${n++}`, settings: null, config: onNodeKey(50, { modelDefaultImage: 'stub/picture' } as never), routers: (c, s) => {
        const who = Router();
        who.use((req, _res, next) => { req.auth = { sub: `alice@${c.nodeId}`, owner: 'alice', roles: ['app'], scopes, app: 'alice/cover.html' } as never; next(); });
        return [who, aiRouter(c, s)];
    } });
    await loadCatalog(node.storage, node.config);
});
afterEach(async () => { await node.close(); });

const LITERAL = "AIMEAT.ai.image({ prompt: p, storage_key: key, reference_images: refs })";
const ASSIGNED = "const opts = { prompt: p }; if (key) opts.storage_key = key; if (refs.length) opts.reference_images = refs; AIMEAT.ai.image(opts)";

describe('an app published before the update, with ai:use only, that draws from and over a stored picture', () => {
    it.each([['options written in the call', LITERAL], ['options set one by one', ASSIGNED]])('keeps working: %s', async (_name, code) => {
        const data = Buffer.from(`<html><head><meta name="aimeat-scopes" content="ai:use"><script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`);
        await node.storage.createApp({ ownerGaii: node.owner, ownerName: 'alice', filename: 'cover.html', versionNumber: 1,
            manifest: { name: 'cover', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never, mimeType: 'text/html', size: data.length, data, createdAt: past });
        await node.storage.createAppGrant({ grantId: 'g', app: 'alice/cover.html', appName: 'cover', appOrigin: 'https://x.node.test', owner: 'alice', gaii: node.owner,
            scopes: ['ai:use'], refreshTokenHash: null, createdAt: past, lastUsedAt: null, revoked: false } as never);
        await node.storage.createStorageFile({ key: 'cover.png', ownerGaii: node.owner, visibility: 'private', mimeType: 'image/png', size: PNG.length, data: PNG, createdAt: past });

        await keepAiDataForAppsOnce(node.storage, node.config, { existedBefore: new Date().toISOString() });
        scopes = (await node.storage.getAppGrant('g'))!.scopes;
        const r = await fetch(`${node.base}/v1/ai/image`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prompt: 'a cover', storage_key: 'cover.png', reference_images: [{ storage_key: 'cover.png' }] }) });
        const json = await r.json() as { error?: { code: string } };
        expect({ scopes, status: r.status, code: json.error?.code ?? null })
            .toEqual({ scopes: ['ai:use', 'storage:read', 'storage:write'], status: 200, code: null });
    });
});
