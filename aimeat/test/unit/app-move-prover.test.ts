/**
 * @file app-move-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover probes of services/app/move-ops.ts moveAppFor and
 *   services/subdomain/held-app-labels.ts forwardAppLabels, on both backends.
 *   1. Two moves at once onto each other (a -> b and b -> a): at most one may succeed, and one app stays.
 *   2. A forward made by a move does not point at another owner's app after the target app is deleted
 *      and its held label is released.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-move-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run); both cases red on 09066abdea (the source was
 *     broken: no lock between two moves, and a forward outlived its target's held label).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { moveAppFor } from '../../src/services/app/move-ops.js';
import { deleteOwnedApp } from '../../src/services/app/lifecycle.js';
import { sweepHeldAppLabels } from '../../src/services/subdomain/held-app-labels.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';

requirePostgresWhenAsked('app-move-prover');

const SQLITE_PATH = `./test/.app-move-prover-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-appmove-001';
const APP_HOST = 'apps.move.test';
const STAMP = Date.now().toString(36);

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
let config: AimeatConfig;

const ALICE = `mvalice${STAMP}`;
const BOB = `mvbob${STAMP}`;
const caller = (owner: string) => ({ sub: owner, owner, roles: ['owner'], scopes: [] as string[], gaii: `${owner}@${NODE}` });

async function publish(s: Storage, owner: string, filename: string): Promise<void> {
    const data = Buffer.from(`<!doctype html><html><body>${filename}</body></html>`);
    await s.createApp({
        ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1,
        manifest: { name: filename.replace('.html', ''), description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [] } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
    } as never);
}

async function label(s: Storage, owner: string, filename: string): Promise<string> {
    const sub = await ensureAppSubdomain(s, config, owner, filename);
    if (!sub) throw new Error(`no label for ${owner}/${filename}`);
    return sub;
}

beforeAll(async () => {
    setThisNodeId(NODE);
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.move.test', appHost: APP_HOST, appHeldLabelDays: 30 } as AimeatConfig;
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    for (const { storage } of provs) {
        for (const name of [ALICE, BOB]) {
            const k = await generateKeyPair();
            await storage.createOwner({ name, displayName: name, publicKey: k.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
        }
    }
}, 60_000);

afterAll(async () => {
    setThisNodeId(null);
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

describe('moveAppFor', () => {
    it('two moves at once onto each other: at most one succeeds, and one of the two apps stays', async () => {
        const seen: unknown[] = [];
        for (const p of provs) {
            const A = `xa${STAMP}${p.name.slice(0, 2)}.html`;
            const B = `xb${STAMP}${p.name.slice(0, 2)}.html`;
            await publish(p.storage, ALICE, A);
            await publish(p.storage, ALICE, B);
            await label(p.storage, ALICE, A);
            await label(p.storage, ALICE, B);
            const [ab, ba] = await Promise.all([
                moveAppFor(p.storage, config, caller(ALICE), { owner: 'me', filename: A }, { to: B }),
                moveAppFor(p.storage, config, caller(ALICE), { owner: 'me', filename: B }, { to: A }),
            ]);
            const left = [A, B].filter(Boolean);
            const stays: string[] = [];
            for (const f of left) if (await p.storage.getAppByOwnerName(ALICE, f)) stays.push(f);
            const okCount = [ab, ba].filter(o => o.ok).length;
            const aRow = await p.storage.getSubdomainSite(A.replace('.html', ''));
            const bRow = await p.storage.getSubdomainSite(B.replace('.html', ''));
            seen.push({ backend: p.name, okCount, stays, aForward: `${aRow?.kind} ${aRow?.target}`, bForward: `${bRow?.kind} ${bRow?.target}` });
        }
        expect(seen).toEqual(provs.map(p => expect.objectContaining({ backend: p.name, okCount: 1, stays: [expect.any(String)] })));
    });

    it("a move's forward does not point at another owner's app after the target app is deleted and its label released", async () => {
        const seen: unknown[] = [];
        for (const p of provs) {
            const C = `yc${STAMP}${p.name.slice(0, 2)}.html`;
            const D = `yd${STAMP}${p.name.slice(0, 2)}.html`;
            await publish(p.storage, ALICE, C);
            await publish(p.storage, ALICE, D);
            const cLabel = await label(p.storage, ALICE, C);
            const dLabel = await label(p.storage, ALICE, D);
            const moved = await moveAppFor(p.storage, config, caller(ALICE), { owner: 'me', filename: C }, { to: D });
            expect(JSON.stringify(moved)).toContain('"deleted":true');
            // alice later deletes the app that replaced it, as her ordinary delete does.
            const gone = await deleteOwnedApp(p.storage, { ownerName: ALICE, ownerGhii: `${ALICE}@${NODE}`, callerGaii: `${ALICE}@${NODE}`, filename: D, config });
            expect('refusal' in gone).toBe(false);
            // The daily sweep marks the label held, and releases it after apps.held_label_days.
            await sweepHeldAppLabels(p.storage, config, new Date());
            await sweepHeldAppLabels(p.storage, config, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000));
            // bob publishes an app of the same file name and gets the released label.
            await publish(p.storage, BOB, D);
            const bobLabel = await label(p.storage, BOB, D);
            const forward = await p.storage.getSubdomainSite(cLabel);
            const dRow = await p.storage.getSubdomainSite(dLabel);
            const forwardHost = forward && forward.kind === 'redirect' ? new URL(forward.target).hostname : null;
            const lands = forwardHost === `${dLabel}.${APP_HOST}` && dRow?.kind === 'app' ? dRow.target : null;
            seen.push({ backend: p.name, oldAddress: cLabel, bobLabel, forward: forward?.target ?? null, landsOn: lands });
        }
        expect(seen).toEqual(provs.map(p => expect.objectContaining({ backend: p.name, landsOn: expect.not.stringMatching(new RegExp(`^${BOB}/`)) })));
    });
});
