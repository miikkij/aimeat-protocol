/**
 * @file test/unit/prover-fp2-approval-crossings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approval of a priced data space request meets the end of the request, or a stop of the
 *   participant, while it makes the agreement. A request that ends with no agreement leaves no block of reads on
 *   the contract the participant holds from another agreement.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fp2-approval-crossings.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async () => ({ ok: true })),
    later: () => undefined,
}));
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async () => undefined),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { resumeParty, stopParty } from '../../src/services/party-service/service.js';
import { datasetIdOf, offerIdOf } from '../../src/services/dataspace-record/contract.js';
import { readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation, terminateNegotiation } from '../../src/services/dataspace/negotiation.js';
import { approveNegotiation, declineNegotiation } from '../../src/services/dataspace/owner.js';
import { dataspacePartyName } from '../../src/services/dataspace/internal/participant.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'unit-fp2cross-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const PAID = 'paid';
const EXT = `datapkg:${OWNER}/${PAID}`;
const BOB = { id: 'did:web:bob.example', method: 'dcp' as const };
let storage: Storage;
let config: AimeatConfig;
const owner = (on: Storage = storage) => ({ deps: { storage: on, config }, caller: callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, on) });
const record = async (pid: string) => (await readNegotiation(storage, GHII, pid.slice(pid.lastIndexOf(':') + 1)))!;
let seq = 0;
async function waiting(): Promise<{ pid: string; consumerPid: string }> {
    const consumerPid = `urn:uuid:c${++seq}`;
    const out = await requestNegotiation({ storage, config }, BOB, {
        '@context': [], '@type': 'ContractRequestMessage', consumerPid, callbackAddress: 'https://bob.example/cb',
        offer: { '@id': offerIdOf(OWNER, PAID, 'exchange', 'off-paid'), target: datasetIdOf(OWNER, PAID) },
    });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    return { pid: String(out.body.providerPid), consumerPid };
}
/** What the participant holds now: the reads left of its contract, and its shares. */
const holds = async () => {
    const c = await readContractForCall(storage, partyRefOf(OWNER, dataspacePartyName(BOB.id), NODE), EXT, 'read');
    return {
        reads: c?.state !== 'revoked' && c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : 0,
        shares: (await storage.listConsents(GHII, { status: 'active' })).length,
    };
};
/** The node's storage, with `act` run once just before or just after the approval writes the contract. */
function crossing(when: 'before' | 'after', act: () => Promise<void>): { on: Storage; crossed: () => boolean } {
    let done = false;
    const on = new Proxy(storage as unknown as Record<string, unknown>, {
        get(target, name: string) {
            const fn = target[name];
            if (typeof fn !== 'function') return fn;
            return (...args: unknown[]) => {
                const run = () => (fn as (...a: unknown[]) => unknown).apply(target, args);
                const contract = (name === 'setMemoryIfVersion' || name === 'createMemoryIfAbsent') && !!(args[0] as MemoryRecord).tags?.includes('metered-entitlement');
                if (done || !contract) return run();
                done = true;
                return (async () => {
                    if (when === 'before') await act();
                    const out = await run();
                    if (when === 'after') await act();
                    return out;
                })();
            };
        },
    }) as unknown as Storage;
    return { on, crossed: () => done };
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
    await standingAccount(storage, OWNER);
    const published = await publishPackage({ storage, config }, GHII, {
        name: PAID, changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    await putOffering(storage, {
        offeringId: 'off-paid', providerGhii: GHII, providerOwner: OWNER, kind: 'datapackage', ext: EXT, action: 'read',
        surface: { kind: 'datapackage', ownerName: OWNER, packageName: PAID, ifaceVersion: 1, model: 'per_read' },
        title: 'Paid', description: 'A paid table', unit: 'money', basePrice: 1000, currency: 'EUR', plans: [], state: 'listed',
    } as unknown as Offering);
    // The participant holds one agreement already: one block of reads, one share.
    expect((await approveNegotiation(owner(), (await waiting()).pid)).ok).toBe(true);
    expect(await holds()).toEqual({ reads: PER_READ_BLOCK, shares: 1 });
});

describe('the request ends while the approval makes its agreement', () => {
    const terminate = async (r: { pid: string; consumerPid: string }) => {
        const out = await terminateNegotiation({ storage, config }, BOB, r.pid, {
            '@context': [], '@type': 'ContractNegotiationTerminationMessage', providerPid: r.pid, consumerPid: r.consumerPid, code: 'X', reason: ['no longer needed'],
        });
        expect(out.status, JSON.stringify(out.body)).toBe(200);
    };

    it.each(['the consumer', 'the owner'])('control: %s ends it after the contract is written, and the block and the share end with it', async (who) => {
        const r = await waiting();
        const c = crossing('after', async () => { if (who === 'the consumer') await terminate(r); else expect((await declineNegotiation(owner(), r.pid)).ok).toBe(true); });
        expect((await approveNegotiation(owner(c.on), r.pid)).ok).toBe(false);
        expect(c.crossed()).toBe(true);
        expect((await record(r.pid)).state).toBe('TERMINATED');
        expect(await holds()).toEqual({ reads: PER_READ_BLOCK, shares: 1 });
    });

    it.each(['the consumer', 'the owner'])('%s ends it just before the contract is written: no block stays for an agreement that was never made', async (who) => {
        const r = await waiting();
        const c = crossing('before', async () => { if (who === 'the consumer') await terminate(r); else expect((await declineNegotiation(owner(), r.pid)).ok).toBe(true); });
        expect((await approveNegotiation(owner(c.on), r.pid)).ok).toBe(false);
        expect(c.crossed()).toBe(true);
        expect((await record(r.pid)).state).toBe('TERMINATED');
        expect(await holds()).toEqual({ reads: PER_READ_BLOCK, shares: 1 });
    });
});

describe('the participant is stopped while the approval makes its agreement', () => {
    const name = dataspacePartyName(BOB.id);
    const stop = async () => { expect((await stopParty(owner(), name)).ok).toBe(true); };

    it('control: stopped after the contract is written and approved again after a resume, one approval gives one block', async () => {
        const r = await waiting();
        expect(await approveNegotiation(owner(crossing('after', stop).on), r.pid)).toMatchObject({ ok: false, code: 'PARTY_STOPPED' });
        expect((await resumeParty(owner(), name)).ok).toBe(true);
        expect((await approveNegotiation(owner(), r.pid)).ok).toBe(true);
        expect(await holds()).toEqual({ reads: 2 * PER_READ_BLOCK, shares: 2 });
    });

    it('control: stopped before the approval and then declined, the other agreement keeps its one block', async () => {
        const r = await waiting();
        await stop();
        expect(await approveNegotiation(owner(), r.pid)).toMatchObject({ ok: false, code: 'PARTY_STOPPED' });
        expect((await declineNegotiation(owner(), r.pid)).ok).toBe(true);
        expect((await holds()).reads).toBe(PER_READ_BLOCK);
    });

    it('stopped after the contract is written and then declined: the block of the request that was never agreed is gone', async () => {
        const r = await waiting();
        const c = crossing('after', stop);
        expect(await approveNegotiation(owner(c.on), r.pid)).toMatchObject({ ok: false, code: 'PARTY_STOPPED' });
        expect(c.crossed()).toBe(true);
        expect((await declineNegotiation(owner(), r.pid)).ok).toBe(true);
        expect((await record(r.pid)).state).toBe('TERMINATED');
        expect((await holds()).reads).toBe(PER_READ_BLOCK);
    });
});
