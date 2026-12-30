/**
 * @file test/unit/appdev-kb-report-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The report of a learned app-building pitfall (services/appdev/kb-report.ts and its
 *   rules in internal/kb-quality.ts): the check for one app's file name takes a time that grows with
 *   the text and answers as before, a category or a facet named like a property of every object is an
 *   ordinary word, the report's own text is split once and not once per candidate, and the operator
 *   gets a bounded number of short messages per account and day while every report is stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-report-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SendMessageInput } from '../../src/services/message/send.js';

const sent = vi.hoisted(() => [] as SendMessageInput[]);
vi.mock('../../src/services/message/send.js', async (original) => ({
    ...await original<object>(),
    sendDirectMessage: async (_ctx: unknown, input: SendMessageInput) => { sent.push(input); return { ok: true }; },
}));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';
import { namesOneApp, nearestPitfallCategory } from '../../src/services/appdev/internal/kb-quality.js';
import { pitfallFacets, deletePitfallEntry, PITFALL_MANIFEST_KEY } from '../../src/services/appdev/kb.js';
import type { LearnedPitfallValue } from '../../src/services/appdev/internal/learned-value.js';
import { reportLearnedPitfall, type PitfallReportInput } from '../../src/services/appdev/kb-report.js';
import { windowCounter } from '../../src/services/ephemeral-claims.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', aiProvenance: false } as AimeatConfig;
setThisNodeId(NODE);

/** How many times `run` asks an expression about a text: the work of the check, which no other process changes. */
const questions = (run: () => unknown): number => {
    const asked = vi.spyOn(RegExp.prototype, 'test');
    try { run(); return asked.mock.calls.length; } finally { asked.mockRestore(); }
};

describe('the check for one app\'s file name', () => {
    it.each([
        ['open alice/notes.html to see it', true],
        ['- the list item -alice/notes.html', true],
        ['alice-b_c/my.app-2.html.', true],
        ['ALICE/NOTES.HTML', true],
        ['https://node.example/v1/apps/alice/notes.html', true],
        ['write /notes.html at the root', false],
        ['_abc/x.html', false],
        ['alice/notes.htmlx', false],
        ['alice/ notes.html', false],
        ['a page.html and a folder/', false],
    ])('%s: %s', (text, expected) => {
        expect(namesOneApp(text)).toBe(expected);
    });

    it.each([
        ['one long run of dashes and letters', 'a-'.repeat(20_000)],
        ['the same run before a slash', `${'a-'.repeat(20_000)}/`],
        ['many slashes with long names after them', '/'.concat('a'.repeat(200)).repeat(200)],
        ['a long name before a file that is no page', `${'_'.repeat(40_000)}/x.html`],
        ['many page names no folder stands before', `${'-'.repeat(200)}/x.html `.repeat(190)],
    ])('reads each letter a fixed number of times for %s', (_name, text) => {
        let answer: boolean | undefined;
        // Three questions for a letter: is it of a name, may a name start here, and what stands before it.
        expect(questions(() => { answer = namesOneApp(text); })).toBeLessThanOrEqual(3 * text.length);
        expect(answer).toBe(false);
    });
});

describe('a word that is also a property of every object', () => {
    it.each(['constructor', 'valueof', '__proto__', 'x-constructor', 'hasOwnProperty'])('files the category %s under app', (word) => {
        expect(nearestPitfallCategory(word)).toBe('app');
    });

    it('is counted as a facet like any other', () => {
        const f = pitfallFacets([{ model: 'constructor', app_ref: 'toString' }, { model: 'constructor' }]);
        expect(f.model.constructor).toBe(2);
        expect(f.app.toString).toBe(1);
    });
});

const report = (over: Partial<PitfallReportInput> = {}): PitfallReportInput => ({
    model: 'model-x', category: 'data', title: 'Zebra quilting halts', symptom: 'The quilting zebra halts midway',
    resolution: 'Feed the zebra first', evidence: 'src/zebra.ts:1', seen_version: '4.3.1', confirm_new: true, ...over,
});

async function node(operator = true): Promise<SqliteStorage> {
    const storage = new SqliteStorage(':memory:');
    const createdAt = '2026-01-01T00:00:00.000Z';
    if (operator) await storage.createOwner({ name: 'olga', displayName: 'olga', publicKey: 'pk', roles: ['owner', 'operator'], createdAt });
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
    }
    return storage;
}

const send = (storage: SqliteStorage, input: PitfallReportInput, name = 'alice') => reportLearnedPitfall(
    storage, config, { principal: `${name}@${NODE}`, scopes: [], roles: ['owner'] }, input, '4.3.1',
    { reader: readerFor({ storage, config }, { sub: name, owner: name, roles: ['owner'] } as never), view: { principal: `${name}@${NODE}`, readsAll: true } },
);

describe('a report compared with the entries that are there', () => {
    it('splits its own text once, however many entries there are', async () => {
        const storage = await node();
        let reads = 0;
        const base = report({ confirm_new: false });
        const input = { ...base, get symptom() { reads++; return base.symptom; } };
        const r = await send(storage, input);
        expect(r.ok).toBe(true);
        expect(getAppdevPitfalls({ includeOutdated: true }).length).toBeGreaterThan(20);
        expect(reads).toBeLessThan(10);
    });
});

describe('the operator and a platform defect', () => {
    beforeEach(() => { sent.length = 0; windowCounter('appdev-platform-defect').here.clearAll(); });
    const defect = (n: number, over: Partial<PitfallReportInput> = {}) => report({ slug: `defect-${n}`, kind: 'platform-defect', ...over });

    it('gets ten messages from one account in a day; every report is stored', async () => {
        const storage = await node();
        const told: boolean[] = [];
        let last = '';
        for (let n = 1; n <= 12; n++) {
            const r = await send(storage, defect(n));
            if (!r.ok) throw new Error(r.message);
            told.push(r.platform_defect!.operators_told);
            last = r.platform_defect!.how;
        }
        expect(told).toEqual([...Array(10).fill(true), false, false]);
        expect(sent).toHaveLength(10);
        expect(last).toMatch(/10 .*24 hours/);
        expect(await storage.getMemory(`alice@${NODE}`, 'packages/appdev-pitfalls/data/defect-12')).toBeTruthy();
        // Another account has its own ten, and a re-report uses none.
        const bob = await send(storage, defect(1), 'bob');
        expect(bob.ok && bob.platform_defect!.operators_told).toBe(true);
    });

    it('gets a short message that names the entry; the answer keeps the whole text', async () => {
        const storage = await node();
        const long = 'word '.repeat(1900);
        const r = await send(storage, defect(1, { symptom: long, resolution: long.repeat(4), evidence: 'e '.repeat(900) }));
        if (!r.ok) throw new Error(r.message);
        expect(sent).toHaveLength(1);
        expect(sent[0].body.length).toBeLessThan(2500);
        expect(sent[0].body).toContain('packages/appdev-pitfalls/data/defect-1');
        expect(sent[0].body).toContain(`alice@${NODE}`);
        expect(r.platform_defect!.wish_text).toContain(long.trimEnd());
    });

    it('is told a short report whole', async () => {
        const storage = await node();
        await send(storage, defect(1));
        for (const words of ['Zebra quilting halts', 'The quilting zebra halts midway', 'Feed the zebra first', 'src/zebra.ts:1', '4.3.1']) {
            expect(sent[0].body).toContain(words);
        }
    });

    it('that does not exist takes nothing from the day\'s messages', async () => {
        const storage = await node(false);
        const r = await send(storage, defect(1));
        expect(r.ok && r.platform_defect!.operators_told).toBe(false);
        expect(r.ok && r.platform_defect!.how).toContain('no operator on this node could be told');
        expect((await windowCounter('appdev-platform-defect').bump(`alice@${NODE}`, { windowMs: 1000 })).count).toBe(1);
    });
});

describe('the package manifest', () => {
    it('lists every entry reported at the same moment, and drops the ones deleted at the same moment', async () => {
        const storage = await node();
        const slugs = ['one', 'two', 'three', 'four'];
        const listed = async () => ((await storage.getMemory(`alice@${NODE}`, PITFALL_MANIFEST_KEY))!.value as { entries: Array<{ key: string }> }).entries
            .map(e => e.key.split('/').pop()).sort();
        await Promise.all(slugs.map(slug => send(storage, report({ slug }))));
        expect(await listed()).toEqual([...slugs].sort());
        await Promise.all(['one', 'two'].map(slug => deletePitfallEntry(storage, config, `alice@${NODE}`, 'data', slug)));
        expect(await listed()).toEqual(['four', 'three']);
    });
});

describe('the stored entry', () => {
    it('keeps the reporter\'s own words', async () => {
        const storage = await node();
        const r = await send(storage, report({ slug: 'plain' }));
        expect(r.ok).toBe(true);
        const v = (await storage.getMemory(`alice@${NODE}`, 'packages/appdev-pitfalls/data/plain'))!.value as LearnedPitfallValue;
        expect(v.title).toBe('Zebra quilting halts');
        expect(v.symptom).toBe('The quilting zebra halts midway');
    });
});
