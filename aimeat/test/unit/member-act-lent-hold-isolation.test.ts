/**
 * @file test/unit/member-act-lent-hold-isolation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hold lent to a member account is for its own call only (Core FED-32, FED-52). A
 *   forwarded call that carries no hold (the home had nothing left to hold, or the tool is not one
 *   that holds) runs outside the per-account queue of pacing.ts withLentHold, so while a lent call
 *   runs it can spend that call's hold:
 *     1. the lent call's receipt then signs more than the call used;
 *     2. when its debit lands between the lent call's read of the balance and its take-back, the
 *        take-back fails, the receipt signs the whole hold as used, and the rest stays in the member
 *        account.
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-act-lent-hold-isolation.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-16 — B starts while A holds the account and A is let go after a moment, so the test holds
 *     the fix (every call of the account waits its turn) instead of waiting for B inside A.
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run of federation phase A.2).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { withLentHold } from '../../src/services/federation/member-act/internal/pacing.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('member-act-lent-hold-isolation.test.ts');

const SQLITE_PATH = `./test/.lent-hold-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-visit-001';
const HOME = 'aimeat-unit-home-001';
const config = { nodeId: NODE, maxOperatorMintPerDay: 1_000_000 } as unknown as AimeatConfig;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

let seq = 0;
async function memberAccount(s: Storage): Promise<string> {
    seq += 1;
    const name = `carol${Date.now().toString(36)}${seq}`;
    const ghii = `${name}@${NODE}`;
    const at = new Date().toISOString();
    await s.createGHII({ username: name, nodeId: NODE, ghii, displayName: 'Carol', verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at, morselBalance: 0 } as never);
    return ghii;
}
const balance = async (s: Storage, g: string) => (await s.getGHII(g))?.morselBalance ?? 0;

describe('a lent hold is for its own call only', () => {
    it('a call without a hold cannot spend the hold lent to a running call of the same account', async () => {
        const seen: Array<{ backend: string; bSpentAsHold: boolean | null; aPaced: number }> = [];
        for (const p of provs) {
            const s = p.storage;
            const acct = await memberAccount(s);
            let release!: () => void;
            const gate = new Promise<void>(r => { release = r; });
            // A: a forwarded call with a hold of 100 whose tool paces 5.
            const a = withLentHold({ config, storage: s }, { accountGhii: acct, home: HOME, hold: 100, requestId: `fa-a-${seq}` }, async () => {
                await gate;
                return s.debitBalance(acct, 5);
            });
            while (await balance(s, acct) !== 100) await new Promise(r => setTimeout(r, 5));
            // B: a forwarded call of the same person that carries no hold; its tool paces 3. It starts
            // while A holds the account; A is let go a moment later, so B runs only after A when it waits its turn.
            const bRun = withLentHold({ config, storage: s }, { accountGhii: acct, home: HOME, hold: 0, requestId: `fa-b-${seq}` }, () => s.debitBalance(acct, 3));
            await new Promise(r => setTimeout(r, 50));
            release();
            const [ra, b] = await Promise.all([a, bRun]);
            if (ra.refused) throw new Error('A was refused');
            // FED-32: the hold is lent for that call only, so B finds the account at 0, as without A.
            // FED-52: A's receipt signs what A used: 5.
            seen.push({ backend: p.name, bSpentAsHold: b.refused ? null : b.result, aPaced: ra.paced });
        }
        expect(seen).toEqual(provs.map(p => ({ backend: p.name, bSpentAsHold: false, aPaced: 5 })));
    });

    it('what a lent call left is always taken back: the member account never keeps a lent morsel', async () => {
        const byBackend: Array<{ backend: string; kept: Array<{ yields: number; paced: number; left: number }> }> = [];
        for (const p of provs) {
            const s = p.storage;
            const kept: Array<{ yields: number; paced: number; left: number }> = [];
            for (let n = 0; n < 80; n++) {
                const acct = await memberAccount(s);
                const a = withLentHold({ config, storage: s }, { accountGhii: acct, home: HOME, hold: 100, requestId: `fa-a-${seq}` }, () => s.debitBalance(acct, 5));
                const b = (async () => {
                    for (let i = 0; i < n; i++) await Promise.resolve();
                    return withLentHold({ config, storage: s }, { accountGhii: acct, home: HOME, hold: 0, requestId: `fa-b-${seq}` }, () => s.debitBalance(acct, 3));
                })();
                const [ra] = await Promise.all([a, b]);
                const left = await balance(s, acct);
                if (left !== 0) kept.push({ yields: n, paced: ra.refused ? -1 : ra.paced, left });
            }
            byBackend.push({ backend: p.name, kept: kept.slice(0, 2) });
        }
        expect(byBackend).toEqual(provs.map(p => ({ backend: p.name, kept: [] })));
    });
});
