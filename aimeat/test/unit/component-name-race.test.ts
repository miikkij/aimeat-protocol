/**
 * @file test/unit/component-name-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two accounts that install the same free name at the same moment both get their extension or
 *   cortex: one the plain name, the other `<account>/<name>`, and the second is told so
 *   (services/extension/lifecycle.ts writeExtensionRecord, services/cortex/internal/create-placed.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-name-race.test.ts (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.1 — 2026-12-26 — The setup makes the two accounts an install now holds; no assertion changed.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { standingAccount } from '../helpers/standing-account.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig } from '../../src/config.js';
import type { ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { placeExtensionInstall } from '../../src/services/component-address/address.js';
import { uninstallExtension, writeExtensionRecord } from '../../src/services/extension/lifecycle.js';
import { installCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';

requirePostgresWhenAsked('component-name-race');
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { ...loadConfig().config, nodeId: 'n' };
const MANIFEST = (name: string) => ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, '  namespace: community',
    'spec:', '  version: "1.0.0"', '  components:', '    - type: prompt', '      name: ask', '      content: "x"', '      variables: []', ''].join('\n');

describe('two accounts install one free name at the same moment', () => {
    const provs: Array<{ at: string; storage: Storage }> = [];
    const s = Date.now().toString(36);
    const accounts = [`ann${s}`, `bea${s}`];
    beforeAll(async () => {
        provs.push({ at: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) });
        if (PG_URL) provs.push({ at: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
        for (const { storage } of provs) for (const name of accounts) await standingAccount(storage, name);
    }, 60_000);
    afterAll(async () => {
        for (const { storage } of provs) {
            for (const e of await storage.listExtensions({ lean: true })) if (accounts.includes(e.installedBy)) await uninstallExtension({ storage, config }, e.name);
            for (const c of await storage.listCortexExtensions({ lean: true })) if (accounts.includes(c.installedBy)) await storage.deleteCortexExtension(c.name);
            for (const kind of ['extension', 'cortex'] as const) {
                for (let i = 0; i < 5; i++) for (const n of ['', ...accounts.map(a => `${a}/`)].map(p => `${p}race${i}${s}`)) await storage.deleteReleasedComponentName(kind, n);
            }
            for (const name of accounts) await storage.deleteOwner(name);
            await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
        }
    });

    /** What POST /v1/extensions does after its checks: the placement, then the write. */
    const extension = async (storage: Storage, owner: string, name: string): Promise<string> => {
        const record = {
            name, version: '1.0.0', description: 'race', author: owner, status: 'active', requiredApis: [], actions: [], config: {},
            limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy: owner, installedAt: new Date().toISOString(),
        } as unknown as ExtensionRecord;
        const { notice } = await placeExtensionInstall(storage, { owner }, record);
        const out = await writeExtensionRecord({ storage, config }, record, { existing: null, ownerName: owner, actor: `${owner}@n`, isOperator: false });
        if (!out.ok) return out.code;
        const told = (out.notice ?? notice) !== null;
        return out.record.name === name && !told ? 'plain' : out.record.name === `${owner}/${name}` && told ? 'own, and told' : `${out.record.name} ${told}`;
    };
    const who = (ownerName: string) => ({ ownerName, gaii: ownerName, identity: `${ownerName}@n`, isOperator: false });
    const where = (stored: string, warnings: string[] | undefined, owner: string, name: string) =>
        (stored === name && !warnings?.length ? 'plain' : stored === `${owner}/${name}` && warnings?.some(w => w.includes(stored)) ? 'own, and told' : `${stored} ${JSON.stringify(warnings)}`);
    const cortex = async (storage: Storage, owner: string, name: string): Promise<string> => {
        const out = await installCortex({ storage, config }, who(owner), { manifest: MANIFEST(name), libs: {} } as never);
        if (!out.ok) return JSON.stringify(out.refusal);
        return where(out.value.record.name, out.value.warnings, owner, name);
    };
    const cortexPut = async (storage: Storage, owner: string, name: string): Promise<string> => {
        const out = await upsertCortex({ storage, config }, who(owner), { name, manifest: MANIFEST(name), libs: {} } as never);
        return out.ok ? where(out.value.record.name, 'warnings' in out.value ? out.value.warnings : undefined, owner, name) : JSON.stringify(out);
    };

    // The moment is one between two reads of one placement, so it is made here on each of them.
    for (const [what, install, read] of [['an extension', extension, 'getExtension'], ['a cortex', cortex, 'getCortexExtension'], ['a cortex by PUT', cortexPut, 'getCortexExtension']] as const) {
        it(`${what}: a name the other account takes after any read of the placement`, async () => {
            for (const { at, storage } of provs) {
                for (let n = 1; n <= 4; n++) {
                    const name = `between${n}${read === 'getExtension' ? 'e' : what.length}${s}`;
                    let reads = 0;
                    const slow = new Proxy(storage, {
                        get(target, prop) {
                            const value = (target as unknown as Record<PropertyKey, unknown>)[prop];
                            if (typeof value !== 'function') return value;
                            if (prop !== read) return value.bind(target);
                            return async (asked: string) => {
                                const found = await value.call(target, asked);
                                if (asked === name && ++reads === n) expect(await install(storage, accounts[0], name), `${at}: the first one`).toBe('plain');
                                return found;
                            };
                        },
                    });
                    const second = await install(slow, accounts[1], name);
                    if (reads >= n) expect(second, `${at}: after read ${n}`).toBe('own, and told');
                }
            }
        }, 60_000);
    }

    for (const [what, install] of [['an extension', extension], ['a cortex', cortex], ['a cortex by PUT', cortexPut]] as const) {
        it(`${what}: each gets one`, async () => {
            const kind = { 'an extension': '', 'a cortex': '', 'a cortex by PUT': 'put' }[what];
            for (const { at, storage } of provs) {
                for (let i = 0; i < 5; i++) {
                    const name = `race${i}${kind}${s}`;
                    expect.soft((await Promise.all(accounts.map(a => install(storage, a, name)))).sort(), at).toEqual(['own, and told', 'plain']);
                }
            }
        });
    }
});
