/**
 * @file test/unit/component-name-table.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a plain name reaches, for each address form and each context that reads one, on
 *   records written as the code before 2026-12-25 stored them (no `nameSince`). The table was
 *   recorded on the code before the two levels of names (d6fe88998e) and holds what every existing node
 *   sees: an upgrade changes no answer in it.
 *
 *   The one difference is a cell that was a refusal: a name two accounts hold (`409` in the table) now
 *   answers its first holder, bob (Jouni, 2026-12-25). Each `409` is read as `bob/N`, nothing else is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-name-table.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial, recorded before the change.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';

// The run answers which extension it is, instead of starting the sandbox.
vi.mock('../../src/services/extension/runtime.js', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    executeExtensionAction: async (_script: string, ctx: { extension: { name: string } }) => ({ ran: ctx.extension.name }),
}));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import {
    findExtension, findCortex, extensionCallTarget, findBackingCapability, ownExtensionFileKey, ownExtensionMemoryOwner,
} from '../../src/services/component-address/address.js';
import { resolveCortexLib, resolveExtensionForCall } from '../../src/services/component-address/versions.js';
import { invokeExtensionAction, type ExtensionInvokeCaller } from '../../src/services/extension/invoke.js';

requirePostgresWhenAsked('component-name-table');

const NODE = 'n';
const SQLITE_PATH = `./test/.component-name-table-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test' };
const S = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
/** The accounts: `op` holds the platform's records, `alice` reads, `erin` owns the app alice opens. */
const op = `op${S}`, alice = `alice${S}`, bob = `bob${S}`, carol = `carol${S}`, dave = `dave${S}`, erin = `erin${S}`;
const day = (n: number) => new Date(Date.UTC(2026, 5, n)).toISOString();

type World = { bare?: string; held?: string[]; released?: string };
const WORLDS: Record<string, World> = {
    platform: { bare: op },
    stranger: { bare: bob },
    one: { held: [bob] },
    two: { held: [bob, carol] },
    bareAndOwn: { bare: op, held: [alice] },
    oneAndOwn: { held: [bob, alice] },
    retired: { released: dave },
    retiredAndOne: { released: dave, held: [bob] },
    retiredAndOwn: { released: dave, held: [alice] },
    none: {},
};
const nameOf = (world: string) => `${world.toLowerCase()}${S}`;

const provs: Array<{ name: string; storage: Storage }> = [];

const ext = (name: string, installedBy: string, at: string) => ({
    name, version: '1.0.0', description: 'table', author: installedBy, status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;', public: true }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] },
    installedBy, installedAt: at,
});
const cortex = (name: string, installedBy: string, at: string) => ({
    name, namespace: 'community', shortName: name.split('/').pop(), apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: 'table',
    author: installedBy, tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: at, installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: ['v.js'] },
});
const capability = (stored: string, owner: string) => ({
    id: `ext:${stored}:run`, name: 'run', summary: 'table', ownerGhii: `${owner}@${NODE}`, scope: 'local', status: 'active', visibility: 'public',
    rejectionReason: null, deprecationMessage: null, replacedBy: null, source: { type: 'extension', ref: `ext:${stored}:run`, version: '1.0.0' },
    authRequired: 'registered', callable: true, inputSchema: {}, outputSchema: {}, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash: '', webhookUrl: null, cost: null, trustRequired: null, trust: {}, redactedFields: [],
    operatorOverride: null, stats: {}, tags: [], createdAt: day(1), updatedAt: day(1),
});

async function seed(storage: Storage): Promise<void> {
    for (const [world, w] of Object.entries(WORLDS)) {
        const n = nameOf(world);
        const put = async (stored: string, holder: string, at: string) => {
            await storage.createExtension(ext(stored, holder, at) as never);
            await storage.createCortexExtension(cortex(stored, holder, at) as never);
            await storage.setCortexLibFile(stored, 'v.js', stored);
            await storage.createCapability(capability(stored, holder) as never);
        };
        if (w.bare) await put(n, w.bare, day(1));
        let i = 2;
        for (const h of w.held ?? []) await put(`${h}/${n}`, h, day(i++));
        if (w.released) for (const kind of ['extension', 'cortex'] as const) await storage.recordReleasedComponentName({ kind, name: n, holder: w.released, releasedAt: day(1) });
    }
    await storage.createAppGrant({
        grantId: `g-${S}`, app: `${erin}/app.html`, appName: 'app', appOrigin: 'https://x.test', owner: alice, gaii: `${alice}@${NODE}`,
        scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: day(1), lastUsedAt: null, revoked: false,
    } as never);
}

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    for (const p of provs) await seed(p.storage);
}, 60_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

const caller = (kind: ExtensionInvokeCaller['kind'], extra: Partial<ExtensionInvokeCaller> = {}): ExtensionInvokeCaller =>
    ({ gaii: `${alice}@${NODE}`, metered: `${alice}@${NODE}`, owner: alice, kind, roles: [], scopes: ['ext:invoke'], appGrantId: null, ...extra });
const nobody: Partial<ExtensionInvokeCaller> = { gaii: `anonymous@${NODE}`, metered: `anonymous@${NODE}`, owner: '', scopes: [] };
const run = async (storage: Storage, n: string, c: ExtensionInvokeCaller): Promise<string | null> => {
    const out = await invokeExtensionAction({
        config, storage, enforcePaywall: (async () => ({ ok: true })) as never, extRef: n, actionId: 'run', input: {}, caller: c, paywall: { res: {} as never },
    });
    return out.kind === 'ok' ? (out.result as { ran: string }).ran : null;
};

/** One way a plain name is read: the stored name it reaches, or null. */
const CONTEXTS: Record<string, (s: Storage, n: string) => Promise<string | null | undefined>> = {
    'extension, a call by alice': async (s, n) => (await findExtension(s, n, alice))?.name,
    'extension, nobody signed in': async (s, n) => (await findExtension(s, n))?.name,
    'extension, alice manages': async (s, n) => (await findExtension(s, n, alice, 'manage'))?.name,
    'extension, pinned by alice': async (s, n) => { const r = await resolveExtensionForCall(s, `${n}@1.0.0`, alice); return r.ok ? r.name : null; },
    'extension, run by alice': (s, n) => run(s, n, caller('owner')),
    'extension, run by an app session of alice': (s, n) => run(s, n, caller('app', { appGrantId: `g-${S}` })),
    'extension, run by nobody signed in': (s, n) => run(s, n, caller('anonymous', nobody)),
    'capability of an app tool of alice': async (s, n) => (await findBackingCapability(s, `ext:${n}:run`, alice))?.id.split(':')[1],
    'cortex, read by alice': async (s, n) => (await findCortex(s, n, alice))?.name,
    'cortex, alice manages': async (s, n) => (await findCortex(s, n, alice, 'manage'))?.name,
    'cortex library': async (s, n) => { const r = await resolveCortexLib(s, n, 'v.js'); return r.ok ? r.content : null; },
    'cortex library, pinned': async (s, n) => { const r = await resolveCortexLib(s, `${n}@1.0.0`, 'v.js'); return r.ok ? r.content : null; },
    'memory of alice\'s own': async (s, n) => (await ownExtensionMemoryOwner(s, `ext:${n}`, alice))?.slice(4),
    'files of alice\'s own': async (s, n) => (await ownExtensionFileKey(s, `ext/${n}/a.txt`, alice))?.replace(/^ext\/(.*)\/a\.txt$/, '$1'),
    'exact, bob\'s': async (s, n) => (await findExtension(s, `${bob}/${n}`, alice))?.name,
    'exact, the operator\'s': async (s, n) => (await findCortex(s, `${op}/${n}`, alice))?.name,
    'exact library, bob\'s': async (s, n) => { const r = await resolveCortexLib(s, `${bob}/${n}`, 'v.js'); return r.ok ? r.content : null; },
    'three segments, as the instance form': async (s, n) => { const t = await extensionCallTarget(s, n, 'i1', alice); return t.instanceId ? 'instance' : 'name'; },
};

const WORLD_ORDER = Object.keys(WORLDS);
/** `N` the bare record, `<account>/N` that account's own, `-` nothing, `409` the refusal that names two accounts. */
const CALL = 'N N bob/N 409 N alice/N - - alice/N -';
const NOBODY = 'N N bob/N 409 N 409 - - - -';
const MANAGE = 'N N bob/N 409 alice/N alice/N - - alice/N -';
const OWN = '- - - - alice/N alice/N - - alice/N -';
const BOBS = '- N bob/N bob/N - bob/N - bob/N - -';
const TABLE: Record<string, string> = {
    // platform stranger one two bareAndOwn oneAndOwn retired retiredAndOne retiredAndOwn none
    'extension, a call by alice': CALL,
    'extension, nobody signed in': NOBODY,
    'extension, alice manages': MANAGE,
    'extension, pinned by alice': CALL,
    'extension, run by alice': CALL,
    'extension, run by an app session of alice': CALL,
    'extension, run by nobody signed in': NOBODY,
    'capability of an app tool of alice': CALL,
    'cortex, read by alice': CALL,
    'cortex, alice manages': MANAGE,
    'cortex library': NOBODY,
    'cortex library, pinned': NOBODY,
    'memory of alice\'s own': OWN,
    'files of alice\'s own': OWN,
    'exact, bob\'s': BOBS,
    'exact, the operator\'s': 'N - - - N - - - - -',
    'exact library, bob\'s': BOBS,
    'three segments, as the instance form': 'instance instance name name instance instance instance instance instance name',
};
/** What a row answers now: the refusal is the first holder, every other cell as recorded. */
const now = (row: string) => row.replaceAll('409', 'bob/N');

async function rowOf(storage: Storage, read: (s: Storage, n: string) => Promise<string | null | undefined>): Promise<string> {
    const cells: string[] = [];
    for (const world of WORLD_ORDER) {
        const n = nameOf(world);
        let cell: string;
        try {
            cell = (await read(storage, n)) ?? '-';
        } catch (err) {
            cell = String((err as { statusCode?: number }).statusCode ?? 'threw');
        }
        cells.push(cell.replace(n, 'N').replace(S, ''));
    }
    return cells.join(' ');
}

describe('what a plain name reaches on records from before the owner\'s own names', () => {
    for (const [context, read] of Object.entries(CONTEXTS)) {
        it(context, async () => {
            for (const { name, storage } of provs) {
                expect(await rowOf(storage, read), `${name}: ${WORLD_ORDER.join(' ')}`).toBe(now(TABLE[context]));
            }
        });
    }
});
