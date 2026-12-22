/**
 * @file test/unit/ai-picture-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A generated picture the account paid for is stored whatever its size, and the app or agent
 *   that made a picture uses and redraws it with ai:use alone, also on a node that keeps no provenance records.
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
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { initDownloadTokenKeys } from '../../src/services/download-token.js';

let node: AiUnitNode;
let auth: Record<string, unknown>;
let n = 0;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const OWNER = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const APP = { sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['ai:use'], app: 'alice/comic.html' };
beforeAll(async () => {
    const pair = await generateKeyPair('EdDSA', { extractable: true });
    initDownloadTokenKeys(pair.privateKey as CryptoKey, pair.publicKey as CryptoKey);
});
async function start(config: Record<string, unknown> = {}): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-pic-${n++}`, settings: null, config: onNodeKey(50, { modelDefaultImage: 'stub/picture', ...config } as never), routers: (c, s) => {
        const who = Router(); who.use((req, _res, next) => { req.auth = auth as never; next(); });
        return [who, aiRouter(c, s)];
    } });
    await loadCatalog(node.storage, node.config);
    auth = OWNER;
}
beforeEach(() => providerNet.reset());
afterEach(async () => { await node?.close(); });
const image = async (body: Record<string, unknown>) => {
    const r = await fetch(`${node.base}/v1/ai/image`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await r.json() as { error?: { code: string; message: string } };
    return `${r.status} ${json.error ? `${json.error.code}: ${json.error.message}` : 'ok'}`;
};
const draws = (bytes: Buffer) => { providerNet.answer = () => jsonAnswer({ data: [{ b64_json: bytes.toString('base64') }], usage: { cost: 0.2 } }); };
const MB = 1024 * 1024;

describe('a picture', () => {
    it.each([1, 9, 11])('of %i MB that was paid for is stored', async (mb) => {
        await start();
        const bytes = Buffer.concat([PNG, Buffer.alloc(mb * MB)]);
        draws(bytes);
        const answer = await image({ prompt: 'a wall poster', storage_key: 'poster.png' });
        expect(node.ledger.map(r => r.costUsd)).toEqual([0.2]);
        const file = await node.storage.getStorageFile(node.owner, 'poster.png');
        expect({ answer, stored: file?.data.length ?? 0 }).toEqual({ answer: '200 ok', stored: bytes.length });
    });
    it.each([true, false])('an app made is its own reference picture and its own to draw again (AIMEAT_AI_PROVENANCE=%s)', async (aiProvenance) => {
        await start({ aiProvenance });
        auth = { ...APP, sub: node.owner };
        draws(PNG);
        expect(await image({ prompt: 'a hero', storage_key: 'comic/hero.png', app_id: 'comic' })).toBe('200 ok');
        const reference = await image({ prompt: 'the hero runs', reference_images: [{ storage_key: 'comic/hero.png' }] });
        const again = await image({ prompt: 'a hero', storage_key: 'comic/hero.png' });
        expect({ reference, again }).toEqual({ reference: '200 ok', again: '200 ok' });
    });
    it('an agent made is its own to draw again', async () => {
        await start();
        await node.storage.createAgent({ name: 'helper', owner: 'alice', gaii: `helper#alice@${node.config.nodeId}`, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: new Date().toISOString(), lastSeen: new Date().toISOString() } as never);
        auth = { sub: `helper#alice@${node.config.nodeId}`, owner: 'alice', roles: ['agent'], scopes: ['ai:use'] };
        draws(PNG);
        expect(await image({ prompt: 'a hero', storage_key: 'daily.png' })).toBe('200 ok');
        expect(await image({ prompt: 'a hero', storage_key: 'daily.png' })).toBe('200 ok');
    });
});
