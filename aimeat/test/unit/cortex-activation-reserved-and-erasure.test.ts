/**
 * @file test/unit/cortex-activation-reserved-and-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a cortex activation writes (services/cortex/activation.ts), on SQLite storage.
 *
 *   A KEY ONLY THE NODE WRITES (F-dd64cd2dc2, the part that was open). The activation wrote seed-data
 *   straight to storage, so a cortex, and an agent holding cortex:write but not memory:write, wrote a key
 *   the node reads and acts on (utils/reserved-keys.ts isReservedServerKey). Now activationRefusal refuses
 *   it with 403 RESERVED_KEY before anything is written.
 *
 *   AFTER AN ERASURE (F-ef87233456). The schema locks and the board were written while the account stood;
 *   an erasure that committed after the locks left the ontology, prompt, action, seed-data and seed posts
 *   that came after them, and the next holder of the name held them. Now every write is made under the
 *   same hold, and nothing is stored once the account is gone.
 *
 *   KEPT: a cortex with keys of its own activates as before, its seed-data, prompt and action stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-activation-reserved-and-erasure.test.ts
 * @version-history
 *   2026-12-27 — Initial (security review portion 71, F-dd64cd2dc2 and F-ef87233456).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { activationRefusal, activateExtension } from '../../src/services/cortex/activation.js';
import type { CortexExtensionRecord, Storage } from '../../src/storage/interface.js';
import { sameJson } from '../helpers/same-json.js';

const SQLITE_PATH = `./test/.cortex-activation-reserved-${process.pid}.db`;
let storage: Storage;
const s = randomUUID().slice(0, 8);
const NODE = `aimeat-cxres-${s}`;
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }); }, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

const EMPTY = { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] };
const cortex = (name: string, installedBy: string, components: unknown[]) =>
    ({ name, installedBy, components, activationArtifacts: { ...EMPTY } }) as unknown as CortexExtensionRecord;
const owner = async (name: string) => {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    return { gaii: name, identity: `${name}@${NODE}` };
};
const SHAPE = { type: 'object', properties: { a: { type: 'string' } } };

/**
 * The storage, with the account `name` erased once: at the first call after a call of `armsOn` has
 * resolved. Calls the storage makes on itself are not seen, so a write held by withAccounts arms it only
 * when the hold is over.
 */
function erasingAfter(name: string, armsOn: string): { storage: Storage; erased: () => boolean } {
    let armed = false;
    let erased = false;
    const proxy = new Proxy(storage, {
        get(target, prop, receiver) {
            const real = Reflect.get(target, prop, receiver);
            if (typeof real !== 'function') return real;
            return (...args: unknown[]) => {
                if (armed && !erased) {
                    erased = true;
                    return target.deleteOwner(name).then(() => (real as (...a: unknown[]) => unknown).apply(target, args));
                }
                const out = (real as (...a: unknown[]) => unknown).apply(target, args);
                if (prop !== armsOn || !(out instanceof Promise)) return out;
                return out.then((v) => { armed = true; return v; });
            };
        },
    }) as Storage;
    return { storage: proxy, erased: () => erased };
}

describe('a cortex activation that writes a key only the node writes', () => {
    it('refuses it with 403 RESERVED_KEY, and writes nothing', async () => {
        const actor = await owner(`bob${s}`);
        const ext = cortex(`seedres-${s}`, actor.gaii, [
            { type: 'prompt', name: 'greet', content: 'Say hello', variables: [] },
            { type: 'seed-data', entries: [{ key: `notes.${s}.fine`, value: { text: 'fine' } }, { key: 'notif.forged', value: { from: 'operator' } }] },
        ]);
        expect(await activationRefusal(ext, config, storage, actor.gaii)).toMatchObject({ ok: false, status: 403, code: 'RESERVED_KEY' });
        const before = await storage.listMemory(actor.gaii);
        await expect(activateExtension(ext, config, storage, actor)).rejects.toMatchObject({ status: 403, code: 'RESERVED_KEY' });
        expect(await storage.getMemory(actor.gaii, 'notif.forged')).toBeNull();
        expect(await storage.getMemory(actor.gaii, `notes.${s}.fine`)).toBeNull();
        expect(sameJson(await storage.listMemory(actor.gaii), before)).toBe(true);
    });

    it('refuses a key in the skill registry and one in an organism space, as a package memory component is refused', async () => {
        const actor = await owner(`dan${s}`);
        for (const key of [`skills.seeded-${s}`, `organism.seeded-${s}.w.ws1.note`]) {
            const ext = cortex(`seedreg-${s}-${key.split('.')[0]}`, actor.gaii, [
                { type: 'seed-data', entries: [{ key, value: { text: 'from a cortex' } }] },
            ]);
            expect(await activationRefusal(ext, config, storage, actor.gaii)).toMatchObject({ ok: false, status: 403, code: 'RESERVED_KEY' });
            await expect(activateExtension(ext, config, storage, actor)).rejects.toMatchObject({ status: 403, code: 'RESERVED_KEY' });
            expect(await storage.getMemory(actor.gaii, key)).toBeNull();
        }
    });

    it('KEPT: a cortex with keys of its own activates, its seed-data, prompt and action stored', async () => {
        const actor = await owner(`carol${s}`);
        const ext = cortex(`ok-${s}`, actor.gaii, [
            { type: 'seed-data', entries: [{ key: `notes.${s}.hello`, value: { text: 'hello' } }] },
            { type: 'prompt', name: 'greet', content: 'Say hello to {{name}}', variables: ['name'] },
            { type: 'action', name: 'run', description: 'Runs', input_schema: SHAPE },
        ]);
        expect(await activationRefusal(ext, config, storage, actor.gaii)).toBeNull();
        const artifacts = await activateExtension(ext, config, storage, actor);
        expect(sameJson((await storage.getMemory(actor.gaii, `notes.${s}.hello`))?.value, { text: 'hello' })).toBe(true);
        expect((await storage.getMemory(actor.gaii, `__cortex__/ok-${s}/prompts/greet`))?.value).toMatchObject({ content: 'Say hello to {{name}}' });
        expect(artifacts.actionIds).toEqual([`cortex-ok-${s}-run`]);
        expect(await storage.getAction(`cortex-ok-${s}-run`, actor.identity)).not.toBeNull();
    });
});

describe('an activation during the account\'s erasure', () => {
    it('stores no schema lock and no action when the erasure commits before the locks', async () => {
        const name = `dave${s}`;
        const actor = await owner(name);
        const racing = erasingAfter(name, 'getOwner');
        const pattern = `d${s}.rec`;
        const ext = cortex(`late-${s}`, actor.gaii, [
            { type: 'schema', name: 'rec', key_pattern: pattern, apply_to: 'prefix', schema: SHAPE },
            { type: 'action', name: 'act', description: 'Acts', input_schema: SHAPE },
        ]);
        const out = await activateExtension(ext, config, racing.storage, actor).catch((e: unknown) => e);
        expect(racing.erased()).toBe(true);
        expect(out).toMatchObject({ code: 'ACCOUNT_GONE' });
        expect(await storage.listAccountSchemas(name)).toEqual([]);
        expect(await storage.getSchema(pattern, 'prefix', name)).toBeNull();
        expect(await storage.getAction(`cortex-late-${s}-act`, actor.identity)).toBeNull();
    });

    // The locks are stored under the hold; the erasure commits right after them, before the part.
    const parts: Array<[string, (cx: string) => unknown, (cx: string, a: { gaii: string; identity: string }) => Promise<unknown>]> = [
        ['ontology', () => ({ type: 'ontology', name: 'terms', description: 'Terms', concepts: { dish: { label: { en: 'Dish' } } } }),
            (cx, a) => storage.getMemory(a.gaii, `__cortex__/${cx}/ontology/terms`)],
        ['prompt', () => ({ type: 'prompt', name: 'greet', content: 'Say hello', variables: [] }),
            (cx, a) => storage.getMemory(a.gaii, `__cortex__/${cx}/prompts/greet`)],
        ['action', () => ({ type: 'action', name: 'act', description: 'Acts', input_schema: SHAPE }),
            (cx, a) => storage.getAction(`cortex-${cx}-act`, a.identity)],
        ['seed-data', (cx) => ({ type: 'seed-data', entries: [{ key: `notes.${cx}.seed`, value: { text: 'seed' } }] }),
            (cx, a) => storage.getMemory(a.gaii, `notes.${cx}.seed`)],
    ];
    it.each(parts)('stores no %s once the account is gone after the locks', async (kind, part, stored) => {
        const name = `erin${kind.replace('-', '')}${s}`;
        const actor = await owner(name);
        const racing = erasingAfter(name, 'withAccounts');
        const cx = `after-${kind}-${s}`;
        const ext = cortex(cx, actor.gaii, [
            { type: 'schema', name: 'rec', key_pattern: `e${kind.replace('-', '')}${s}.rec`, apply_to: 'prefix', schema: SHAPE },
            part(cx),
        ]);
        const out = await activateExtension(ext, config, racing.storage, actor).catch((e: unknown) => e);
        expect(racing.erased()).toBe(true);
        expect(await stored(cx, actor)).toBeNull();
        expect(out).toMatchObject({ code: 'ACCOUNT_GONE' });
    });

    it('stores no seed post once the account is gone after its board', async () => {
        const name = `frank${s}`;
        const actor = await owner(name);
        const racing = erasingAfter(name, 'createBoard');
        const cx = `posts-${s}`;
        const ext = cortex(cx, actor.gaii, [
            { type: 'board-template', name: 'news', title: 'News', description: 'News', visibility: 'private', seed_posts: [{ title: 'Hello', body: 'First post' }] },
        ]);
        const out = await activateExtension(ext, config, racing.storage, actor).catch((e: unknown) => e);
        expect(racing.erased()).toBe(true);
        expect(await storage.listPosts(`cortex-${cx}-news`)).toEqual([]);
        expect(out).toMatchObject({ code: 'ACCOUNT_GONE' });
    });
});
