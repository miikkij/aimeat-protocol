/**
 * @file test/unit/datapackage-text-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package's title, description, keywords, credit and change note have a length limit
 *   (services/datapackage/internal/text-limits.ts), against SqliteStorage(':memory:') through publishPackage: a
 *   longer text is refused by name and nothing is written, a text at the limit is stored, and a package
 *   that already has a longer one keeps getting its versions while the text does not grow. The longer
 *   text of the version before counts only from the version the service recorded.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-text-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, listPackages } from '../../src/services/datapackage/store.js';
import { audienceRecordKey, recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { contentHashOf, descriptorKey, latestKey, type Descriptor, type PublishInput } from '../../src/services/datapackage-record/contract.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'dp-text-node';
const ALICE = `alice@${NODE}`;
let storage: SqliteStorage;
let deps: { storage: SqliteStorage; config: AimeatConfig };

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    deps = { storage, config: { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig };
    await standingAccount(storage, 'alice');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE });
});
afterAll(() => { setThisNodeId(null); storage.close(); });

const ROWS: PublishInput['resources'] = [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }];
const publish = (name: string, over: Partial<PublishInput> = {}) =>
    publishPackage(deps, ALICE, { name, changes: 'first', visibility: 'private', resources: ROWS, ...over }, { gaii: ALICE, kind: 'manual' });

/** What a publish answered: its version, or the refusal's code and words. */
async function answered(name: string, over: Partial<PublishInput> = {}): Promise<string> {
    const out = await publish(name, over);
    return out.ok ? 'published' : `${out.code}: ${out.message}`;
}

async function descriptorOf(name: string, hash: string): Promise<Descriptor> {
    const file = await storage.getStorageFile(ALICE, descriptorKey(name, hash));
    if (!file) throw new Error(`no descriptor of ${name}`);
    return JSON.parse(file.data.toString('utf8')) as Descriptor;
}

async function putDescriptor(name: string, hash: string, d: Descriptor): Promise<void> {
    const data = Buffer.from(JSON.stringify(d), 'utf8');
    await storage.createStorageFile({ key: descriptorKey(name, hash), ownerGaii: ALICE, visibility: 'private', mimeType: 'application/json', size: data.length, data, createdAt: new Date().toISOString() });
}

/** A package whose newest version has `title`, as one published before the limit: descriptor and the service's record. */
async function packageFromBefore(name: string, title: string): Promise<string> {
    const out = await publish(name, { title: 'short' });
    if (!out.ok) throw new Error(out.message);
    const d = { ...(await descriptorOf(name, out.contentHash)), title };
    const hash = contentHashOf(d);
    await putDescriptor(name, hash, d);
    const rec = await storage.getMemory(ALICE, audienceRecordKey(name));
    if (!rec) throw new Error('the service recorded no audience');
    const value = JSON.parse(JSON.stringify(rec.value)) as { current: string };
    await storage.setMemory({ ...rec, value: { ...value, current: hash }, version: rec.version + 1 });
    return hash;
}

describe('a new text of a data package past its limit', () => {
    const cases: Array<[string, Partial<PublishInput>]> = [
        ['title', { title: 'x'.repeat(1_000_000) }],
        ['description', { description: 'x'.repeat(10_001) }],
        ['changes', { changes: 'x'.repeat(100_001) }],
        ['keywords', { keywords: Array.from({ length: 11 }, () => 'x'.repeat(1000)) }],
        ['attribution', { provenance: { attribution: 'x'.repeat(10_001) } }],
        ['i18n.fi.title', { provenance: { i18n: { fi: { title: 'x'.repeat(501) } } } }],
        ['i18n.fi.description', { provenance: { i18n: { fi: { description: 'x'.repeat(10_001) } } } }],
        ['resources.rows.title', { resources: [{ ...ROWS[0]!, title: 'x'.repeat(501) }] }],
        ['resources.rows.description', { resources: [{ ...ROWS[0]!, description: 'x'.repeat(10_001) }] }],
    ];
    it.each(cases)('%s is refused by name, and nothing is written', async (field, over) => {
        const name = `long-${field.toLowerCase().replaceAll('.', '-')}`;
        const said = await answered(name, over);
        expect(said.startsWith(`INVALID_INPUT: ${field} has `)).toBe(true);
        expect(said).toMatch(/takes at most \d+/);
        expect(await storage.getStorageFileMeta(ALICE, latestKey(name))).toBeNull();
        expect((await listPackages(deps, ALICE)).some(p => p.name === name)).toBe(false);
    });

    it('kept: texts at their limits are stored whole', async () => {
        const out = await publish('at-limit', { title: 't'.repeat(500), description: 'd'.repeat(10_000), changes: 'c'.repeat(100_000), keywords: ['budget', 'city'] });
        if (!out.ok) throw new Error(out.message);
        const d = await descriptorOf('at-limit', out.contentHash);
        expect([d.title?.length, d.description?.length, d.aimeat.changes.length]).toEqual([500, 10_000, 100_000]);
    });

    it('kept: a package with no title and no description publishes', async () => {
        expect(await answered('bare')).toBe('published');
    });
});

describe('a text longer than the limit that the newest version already has', () => {
    it('is published again with new rows, or shorter, and does not grow', async () => {
        await packageFromBefore('old-long', 'x'.repeat(900));
        expect(await answered('old-long', { title: 'x'.repeat(901), changes: 'grown' })).toMatch(/^INVALID_INPUT: title has 901 /);
        expect(await answered('old-long', { title: 'x'.repeat(900), changes: 'new rows', resources: [{ name: 'rows', rows: [{ a: 2 }], schema: 'infer' }] })).toBe('published');
        expect(await answered('old-long', { title: 'x'.repeat(800), changes: 'shorter' })).toBe('published');
        expect(await answered('old-long', { title: 'x'.repeat(900), changes: 'back to the longer one' })).toMatch(/^INVALID_INPUT: title has 900 /);
    });

    it('gives another field no room', async () => {
        await packageFromBefore('old-title', 'x'.repeat(20_000));
        expect(await answered('old-title', { title: 'x'.repeat(20_000), description: 'd'.repeat(15_000), changes: 'more' })).toMatch(/^INVALID_INPUT: description has /);
    });

    it('counts only while the descriptor is the one the service recorded', async () => {
        const hash = await packageFromBefore('rewritten', 'x'.repeat(900));
        const d = await descriptorOf('rewritten', hash);
        await putDescriptor('rewritten', hash, { ...d, title: 'x'.repeat(500_000) });
        expect(await answered('rewritten', { title: 'x'.repeat(400_000), changes: 'longer' })).toMatch(/^INVALID_INPUT: title has 400000 /);
        expect(await answered('rewritten', { title: 'an ordinary title', changes: 'ordinary' })).toBe('published');
    });
});
