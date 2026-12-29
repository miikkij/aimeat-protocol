/**
 * @file test/unit/living-page-history-size.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The history the page keeps of a section of a living document (public/js/services/living.js):
 *   one that is larger than one value may hold drops its oldest versions and is written, as the pulse's is.
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, H-3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Stored = { slot: string; versions: { markdown: string }[] };
const MAX_BYTES = 10_000;
const store = new Map<string, unknown>();
let refused = 0;

vi.mock('/js/api.js', () => ({ api: vi.fn() }));
vi.mock('/js/services/organisms.js', () => ({ wsRoot: () => 'ws', saveManifest: vi.fn() }));
vi.mock('/js/services/offers.js', () => ({}));
vi.mock('/js/services/agent-tasks.js', () => ({ getTask: vi.fn() }));
vi.mock('/js/swallowed.js', () => ({ swallowed: vi.fn() }));
vi.mock('/js/services/memory.js', () => ({
    getMemory: vi.fn(async (key: string) => ({ data: { value: structuredClone(store.get(key)) } })),
    createMemory: vi.fn(async (key: string, value: unknown) => {
        if (JSON.stringify(value).length > MAX_BYTES) { refused++; throw Object.assign(new Error('too large'), { status: 413 }); }
        store.set(key, structuredClone(value));
        return { ok: true };
    }),
    listMemories: vi.fn(), deleteMemory: vi.fn(), librarianSearch: vi.fn(),
}));

// @ts-expect-error a browser module under public/ with no declaration file
const { setSlotContent } = await import('../../public/js/services/living.js');
const loc = { orgId: 'org', wsId: 'ws', docId: 'doc' };
const history = (): Stored => [...store.values()].find((v): v is Stored => Array.isArray((v as Stored).versions))!;

beforeEach(() => { store.clear(); refused = 0; });

describe('the history of a section written on the page', () => {
    it('keeps the newest versions when all of them are larger than one value may hold', async () => {
        for (let i = 1; i <= 8; i++) await setSlotContent(loc, 'intro', `${i}:${'x'.repeat(2000)}`, [], 'human');
        const kept = history().versions.map(v => Number(v.markdown.split(':')[0]));
        expect(kept[0]).toBe(8);
        expect(kept.length).toBeGreaterThan(1);
        expect(refused).toBeGreaterThan(0);
    });

    it('keeps every version up to twenty when they fit', async () => {
        for (let i = 1; i <= 22; i++) await setSlotContent(loc, 'intro', `${i}:`, [], 'human');
        expect(history().versions.map(v => Number(v.markdown.split(':')[0]))).toEqual(Array.from({ length: 20 }, (_, i) => 22 - i));
        expect(refused).toBe(0);
    });
});
