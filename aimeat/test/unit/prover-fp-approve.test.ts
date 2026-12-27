/**
 * @file test/unit/prover-fp-approve.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner approves a priced data space request while something else happens: the process stops while
 *   an agreement the participant did not take is undone, or the participant is stopped at the same moment. One
 *   price gives one block of reads, and a request that is refused PARTY_STOPPED still waits.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fp-approve.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Reply = { ok: true } | { ok: false; error: string };
let onSend: (type: string) => Promise<Reply> = async () => ({ ok: true });
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, _to: unknown, _url: string, body: Record<string, unknown>) => onSend(String(body['@type']))),
    later: (fn: () => Promise<unknown>) => { setTimeout(() => { fn().catch(() => undefined); }, 1); },
}));
const booked: string[] = [];
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async (_deps: unknown, n: { agreementId?: string }) => { booked.push(String(n.agreementId)); }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { PARTIES_KEY, partyRefOf } from '../../src/services/parties/contract.js';
import { changeParty } from '../../src/services/parties/store.js';
import { datasetIdOf, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { changeNegotiation, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation } from '../../src/services/dataspace/negotiation.js';
import { approveNegotiation } from '../../src/services/dataspace/owner.js';
import { dataspacePartyName, ensureParticipantParty } from '../../src/services/dataspace/internal/participant.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'unit-fpapprove-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const PAID = 'paid';
const EXT = `datapkg:${OWNER}/${PAID}`;
const BOB = { id: 'did:web:bob.example', method: 'dcp' as const };
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
const owner = (on: Storage = storage) => ({ deps: { storage: on, config }, caller: callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, on) });
const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
const record = async (pid: string) => (await readNegotiation(storage, GHII, hexOf(pid)))!;
async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never: ${what}`);
}
let seq = 0;
async function waiting(): Promise<string> {
    const out = await requestNegotiation(deps(), BOB, {
        '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:c${++seq}`, callbackAddress: 'https://bob.example/cb',
        offer: { '@id': offerIdOf(OWNER, PAID, 'exchange', 'off-paid'), target: datasetIdOf(OWNER, PAID) },
    });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const pid = String(out.body.providerPid);
    await until('the request waits', async () => (await record(pid)).waitingForOwner === true);
    return pid;
}
const given = async (pid: string) => {
    const n = await record(pid);
    const c = await readContractForCall(storage, partyRefOf(OWNER, n.materialised!.partyName, NODE), EXT, 'read');
    return {
        sales: booked.length,
        reads: c?.state !== 'revoked' && c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null,
        shares: (await storage.listConsents(GHII, { status: 'active' })).length,
    };
};
/** The storage as one process sees it: every call after `stops` said so never answers, as in a process that is gone. */
function processOf(real: Storage, stops: (name: string, args: unknown[]) => boolean): { on: Storage; gone: () => boolean } {
    let gone = false;
    const on = new Proxy(real as unknown as Record<string, unknown>, {
        get(target, name: string) {
            const fn = target[name];
            if (typeof fn !== 'function') return fn;
            return (...args: unknown[]) => {
                if (gone) return new Promise(() => undefined);
                const out = (fn as (...a: unknown[]) => unknown).apply(target, args);
                if (stops(name, args)) gone = true;
                return out;
            };
        },
    }) as unknown as Storage;
    return { on, gone: () => gone };
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
    await standingAccount(storage, OWNER);
    const published = await publishPackage(deps(), GHII, {
        name: PAID, changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    await putOffering(storage, {
        offeringId: 'off-paid', providerGhii: GHII, providerOwner: OWNER, kind: 'datapackage', ext: EXT, action: 'read',
        surface: { kind: 'datapackage', ownerName: OWNER, packageName: PAID, ifaceVersion: 1, model: 'per_read' },
        title: 'Paid', description: 'A paid table', unit: 'money', basePrice: 1000, currency: 'EUR', plans: [], state: 'listed',
    } as unknown as Offering);
    booked.length = 0;
    onSend = async () => ({ ok: true });
});

describe('an agreement the participant did not take is undone, and the owner approves again', () => {
    const fails = async (type: string): Promise<Reply> => (type === 'ContractAgreementMessage' ? { ok: false, error: '503' } : { ok: true });

    it('control: with no stop, one sale gives one block of reads and one share', async () => {
        const pid = await waiting();
        onSend = fails;
        expect(await approveNegotiation(owner(), pid)).toMatchObject({ ok: false, code: 'CALLBACK_FAILED' });
        onSend = async () => ({ ok: true });
        expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
        expect(await given(pid)).toEqual({ sales: 1, reads: PER_READ_BLOCK, shares: 1 });
    });

    it('the process stops while it undoes the agreement: the next approval still gives one block and one share for one sale', async () => {
        const pid = await waiting();
        onSend = fails;
        const first = processOf(storage, (name, args) => {
            const v = name === 'setMemoryIfVersion' ? (args[0] as MemoryRecord).value as NegotiationRecord : null;
            return v?.state === 'REQUESTED' && !!v.callbackError;
        });
        void approveNegotiation(owner(first.on), pid);
        await until('the process stopped', async () => first.gone());
        expect(await record(pid)).toMatchObject({ state: 'REQUESTED', callbackError: '503' });

        // Three minutes later the stopped call's claim no longer holds, and the owner approves again.
        await changeNegotiation(storage, GHII, hexOf(pid), cur => ({ ...cur, ...(cur.agreeing ? { agreeing: { ...cur.agreeing, at: new Date(Date.now() - 180_000).toISOString() } } : {}) }));
        onSend = async () => ({ ok: true });
        expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
        expect(await given(pid)).toEqual({ sales: 1, reads: PER_READ_BLOCK, shares: 1 });
    });
});

describe('the participant is stopped while the owner approves its request', () => {
    const stop = () => changeParty(storage, GHII, dataspacePartyName(BOB.id), cur => ({ ...cur, status: 'stopped', stoppedBy: 'owner', stoppedAt: new Date().toISOString() }));

    it('control: stopped before the approval, the request still waits', async () => {
        const pid = await waiting();
        await ensureParticipantParty(storage, GHII, BOB.id, 'dsp:test');
        await stop();
        expect(await approveNegotiation(owner(), pid)).toMatchObject({ ok: false, status: 409, code: 'PARTY_STOPPED' });
        expect((await record(pid)).state).toBe('REQUESTED');
    });

    it('stopped right after the approval looked: no agreement and no sale, and the request still waits', async () => {
        const pid = await waiting();
        await ensureParticipantParty(storage, GHII, BOB.id, 'dsp:test');
        let looked = false;
        const crossing = new Proxy(storage as unknown as Record<string, unknown>, {
            get(target, name: string) {
                const fn = target[name];
                if (typeof fn !== 'function') return fn;
                return (...args: unknown[]) => {
                    const run = () => (fn as (...a: unknown[]) => unknown).apply(target, args);
                    if (looked || name !== 'getMemory' || args[1] !== PARTIES_KEY) return run();
                    looked = true;
                    return (async () => { const out = await run(); await stop(); return out; })();
                };
            },
        }) as unknown as Storage;
        const out = await approveNegotiation(owner(crossing), pid);
        expect(looked).toBe(true);
        expect(out.ok).toBe(false);
        expect(booked).toHaveLength(0);
        expect((await record(pid)).state).toBe('REQUESTED');
    });
});
