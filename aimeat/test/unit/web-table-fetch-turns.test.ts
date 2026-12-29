/**
 * @file test/unit/web-table-fetch-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Files from the web are fetched in turns between accounts (dataproduct/source-url.ts): one
 *   account whose servers never answer leaves a place for the others, and one account may still fetch
 *   several files. A table is also named after its address when the address has a percent code of an
 *   older character set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/web-table-fetch-turns.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90).
 */
import { describe, expect, it, vi } from 'vitest';

const held: Array<() => void> = [];
const started: string[] = [];
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => {
        started.push(String(url));
        if (String(url).includes('slow')) await new Promise<void>(resolve => { held.push(resolve); });
        return new Response('city,rent\nTurku,1\n');
    },
}));
const { fetchTableFile, readUrlSource } = await import('../../src/services/dataproduct/source-url.js');
const { loadConfig } = await import('../../src/config.js');

const MB = 1024 * 1024;
const ALICE = 'alice@web-table-test';
const BOB = 'bob@web-table-test';
const within = <T>(work: Promise<T>, ms: number): Promise<T | 'still waiting'> => Promise.race([work, new Promise<'still waiting'>(r => { setTimeout(() => r('still waiting'), ms); })]);

describe('files fetched from the web', () => {
    it('of one account whose servers do not answer do not stop another account\'s file', async () => {
        const slow = [1, 2, 3, 4].map(n => fetchTableFile(`https://slow.example.org/${n}.csv`, MB, ALICE));
        try {
            expect(await within(fetchTableFile('https://files.example.org/bob.csv', MB, BOB), 3000)).toMatchObject({ kind: 'csv' });
        } finally {
            // Every one of alice's files is fetched in its turn once the servers answer.
            const all = Promise.all(slow);
            const open = setInterval(() => { for (const go of held.splice(0)) go(); }, 5);
            expect(await all).toHaveLength(4);
            clearInterval(open);
        }
        expect(started.filter(u => u.includes('slow'))).toHaveLength(4);
    }, 20_000);

    it.each([
        ['v%E4kiluku.csv', 'v%E4kiluku.csv'],
        ['v%C3%A4kiluku.csv', 'väkiluku.csv'],
        ['100%.csv', '100%.csv'],
    ])('a table at /data/%s is read and is named %s', async (file, title) => {
        const config = loadConfig().config;
        const call = {
            deps: { storage: {}, config }, productName: 'population', spec: { id: 'A', kind: 'url', url: `https://files.example.org/data/${file}` },
            caller: { principal: ALICE, owner: 'alice', ownerGhii: ALICE, kind: 'owner', roles: ['owner'], scopes: [], has: () => true, auth: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } },
        } as unknown as Parameters<typeof readUrlSource>[0];
        expect(await readUrlSource(call)).toMatchObject({ columns: ['city', 'rent'], provenance: { title } });
    }, 30_000);
});
