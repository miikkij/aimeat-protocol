/**
 * @file test/unit/portfolio-page-quota.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A welcome page takes room of its account's file quota, whichever way it is stored
 *   (services/portfolio/page-write.ts): the upload route, the MCP tool and the welcome mat. A page that
 *   does not fit answers QUOTA_EXCEEDED and the earlier page stays; a page that is not larger passes.
 * @usage pnpm exec vitest run test/unit/portfolio-page-quota.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U9).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerPortfolioTools } from '../../src/mcp/portfolio.js';
import { homeRouter } from '../../src/routes/home.js';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { PORTFOLIO_HTML_KEY } from '../../src/services/portfolio-record/config.js';
import { gaiiOf, ghiiOf, NODE_ID, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

let node: ProvenanceUnitNode;
let roomy: number;
beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [portfolioRouter(config, storage), homeRouter(config, storage)], { publishGate: 'off' });
    roomy = node.config.storageQuotaMb;
}, 60_000);
afterAll(async () => { await node?.close(); });

const page = (kb: number) => `<!doctype html><html><head><title>A</title></head><body><h1>Alice</h1><p>${'a'.repeat(kb * 1024)}</p></body></html>`;
const sizeOf = async (gaii: string) => (await node.storage.getStorageFile(gaii, PORTFOLIO_HTML_KEY))?.size ?? 0;
/** The account has 10 KB while `run` runs. */
async function small<T>(run: () => Promise<T>): Promise<T> {
    node.config.storageQuotaMb = 10 / 1024;
    try { return await run(); } finally { node.config.storageQuotaMb = roomy; }
}

/** Store a page of 8 KB, then one of 40 that does not fit, then one of 7. */
async function threePages(holder: string, store: (html: string) => Promise<{ code: string | null }>) {
    expect((await store(page(8))).code).toBeNull();
    const before = await sizeOf(holder);
    expect(before).toBeGreaterThan(8 * 1024);
    expect((await small(() => store(page(40)))).code).toBe('QUOTA_EXCEEDED');
    expect(await sizeOf(holder)).toBe(before);
    expect((await small(() => store(page(7)))).code).toBeNull();
    expect(await sizeOf(holder)).toBeLessThan(before);
}

describe('a welcome page and the file quota of its account', () => {
    it('through the upload', async () => {
        const token = await node.owner('alice');
        await threePages(ghiiOf('alice'), async (html) => {
            const r = await node.call('/v1/portfolio/upload', { method: 'PUT', token, body: { html } });
            expect(r.status).toBe(r.body.ok ? 200 : 413);
            return { code: r.body.ok ? null : r.body.error.code };
        });
    });

    it('through the welcome mat, which then switches nothing on', async () => {
        const token = await node.owner('bob');
        const mat = (html: string) => node.call('/v1/home/welcome-mat', { method: 'POST', token, body: { paste: html } });
        const first = await small(() => mat(page(40)));
        expect([first.status, first.body.error?.code]).toEqual([413, 'QUOTA_EXCEEDED']);
        expect((await node.call('/v1/portfolio/data/bob')).status).toBe(404);
        await threePages(ghiiOf('bob'), async (html) => {
            const r = await mat(html);
            return { code: r.body.ok ? null : r.body.error.code };
        });
    });

    it('through the MCP tool', async () => {
        await node.owner('carol');
        const scopes = ['storage:write', 'memory:write', 'memory:read', 'publish:public'];
        await node.agent('helper', 'carol', scopes);
        const gaii = gaiiOf('helper', 'carol');
        type Handler = (input: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
        const tools = new Map<string, Handler>();
        const mcp = { registerTool: (name: string, _def: unknown, h: Handler) => { tools.set(name, h); } };
        registerPortfolioTools(mcp as never, node.storage, node.config, () => gaii, () => agentSessionCaller(gaii, 'carol', scopes, NODE_ID, node.storage));
        await threePages(gaii, async (html) => {
            const r = await tools.get('aimeat_portfolio_publish')!({ html });
            return { code: r.isError ? JSON.parse(r.content[0]!.text).error : null };
        });
        expect(await sizeOf(ghiiOf('carol'))).toBe(0);
    });
});
