/**
 * @file test/unit/prover-fp-decline.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner ends a data space agreement while something else happens: the process stops after the
 *   end is claimed, a write fails in the middle, or the FINALIZED message is answered at the same moment. An
 *   answer that says the agreement has ended is true, and the owner can always end it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fp-decline.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — The process that stops is staged by calls that fail, not by calls that never answer, because the end
 *     is one storage transaction now. What each test expects is as it was.
 *   2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { generateKeyPair } from 'jose';

type Reply = { ok: true } | { ok: false; error: string };
const bodies: Array<Record<string, unknown>> = [];
let onSend: (type: string) => Promise<Reply> = async () => ({ ok: true });
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, _to: unknown, _url: string, body: Record<string, unknown>) => {
        bodies.push(body);
        return onSend(String(body['@type']));
    }),
    later: (fn: () => Promise<unknown>) => { setTimeout(() => { fn().catch(() => undefined); }, 1); },
}));
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async () => undefined),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { initPartyTokenKeys } from '../../src/services/parties/token.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { verifyParty } from '../../src/services/parties/verify.js';
import { partyReadVerdict } from '../../src/services/parties/read-gate.js';
import { PULL_FORMAT, datasetIdOf, negotiationKey, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { listTransfers, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation, verifyAgreement } from '../../src/services/dataspace/negotiation.js';
import { requestTransfer } from '../../src/services/dataspace/transfer.js';
import { approveNegotiation, declineNegotiation } from '../../src/services/dataspace/owner.js';
import { writeOwnerSettings } from '../../src/services/dataspace/settings.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'unit-fpdecline-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const PAID = 'paid';
const FREE = 'free';
const EXT = `datapkg:${OWNER}/${PAID}`;
const BOB = { id: 'did:web:bob.example', method: 'dcp' as const };
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
/** The owner's call, on `on`: the storage of the process that serves it. */
const owner = (on: Storage = storage) => ({ deps: { storage: on, config }, caller: callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, on) });

const DSP = (type: string, fields: Record<string, unknown>) => ({ '@context': [], '@type': type, ...fields });
let seq = 0;
const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
const record = async (pid: string) => (await readNegotiation(storage, GHII, hexOf(pid)))!;
async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never: ${what}`);
}
async function ask(name: string, kind: 'open' | 'exchange'): Promise<string> {
    const out = await requestNegotiation(deps(), BOB, DSP('ContractRequestMessage', {
        consumerPid: `urn:uuid:c${++seq}`, callbackAddress: 'https://bob.example/cb',
        offer: { '@id': offerIdOf(OWNER, name, kind, kind === 'exchange' ? 'off-paid' : undefined), target: datasetIdOf(OWNER, name) },
    }));
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    return String(out.body.providerPid);
}
const verify = (pid: string) => verifyAgreement(deps(), BOB, pid, DSP('ContractAgreementVerificationMessage', { providerPid: pid }));
const pull = (agreementId: string) => requestTransfer(deps(), BOB, DSP('TransferRequestMessage', {
    consumerPid: `urn:uuid:t${++seq}`, agreementId, format: PULL_FORMAT, callbackAddress: 'https://bob.example/cb',
}));
async function agreedFree(): Promise<string> {
    await writeOwnerSettings(storage, GHII, FREE, true, GHII);
    const pid = await ask(FREE, 'open');
    await until('it agrees on its own', async () => (await record(pid)).state === 'AGREED');
    return pid;
}
async function finalFree(): Promise<NegotiationRecord> {
    const pid = await agreedFree();
    await verify(pid);
    await until('it is final', async () => (await record(pid)).state === 'FINALIZED');
    return record(pid);
}
async function finalPaid(): Promise<NegotiationRecord> {
    const pid = await ask(PAID, 'exchange');
    await until('the request waits', async () => (await record(pid)).waitingForOwner === true);
    expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
    await verify(pid);
    await until('it is final', async () => (await record(pid)).state === 'FINALIZED');
    return record(pid);
}
/** Start a transfer and answer the read token the participant gets. */
async function started(n: NegotiationRecord): Promise<string> {
    expect((await pull(n.agreementId!)).status).toBe(201);
    await until('the transfer starts', async () => (await listTransfers(storage, GHII))[0]?.state === 'STARTED');
    await until('the token goes out', async () => bodies.some(b => b['@type'] === 'TransferStartMessage'));
    const address = bodies.find(b => b['@type'] === 'TransferStartMessage')!.dataAddress as { endpointProperties: Array<{ name: string; value: string }> };
    return address.endpointProperties.find(p => p.name === 'authorization')!.value;
}
/** What a read of the free package with the transfer's token is answered. */
async function readWith(token: string): Promise<string> {
    const v = await verifyParty(deps(), { form: 'token', token }, { transferKeys: true });
    if (!v.ok) return v.code;
    const r = await partyReadVerdict(deps(), v.ctx, { name: FREE, what: 'odata' });
    return r.ok ? 'served' : r.code;
}
const readsLeft = async (n: NegotiationRecord): Promise<number | null> => {
    const c = await readContractForCall(storage, partyRefOf(OWNER, n.materialised!.partyName, NODE), EXT, 'read');
    return c?.state !== 'revoked' && c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null;
};
/** The storage as one process sees it: `before` may hold a call (a process that stopped) or fail it, `after` runs when it is done. */
function seenBy(real: Storage, hooks: { before?: (name: string, args: unknown[]) => Promise<void> | undefined; after?: (name: string, args: unknown[]) => Promise<void> | undefined }): Storage {
    return new Proxy(real as unknown as Record<string, unknown>, {
        get(target, name: string) {
            const fn = target[name];
            if (typeof fn !== 'function') return fn;
            return (...args: unknown[]) => {
                const held = hooks.before?.(name, args);
                const run = () => (fn as (...a: unknown[]) => unknown).apply(target, args);
                if (!held && !hooks.after) return run();
                return (async () => { await held; const out = await run(); await hooks.after?.(name, args); return out; })();
            };
        },
    }) as unknown as Storage;
}

beforeAll(async () => {
    const kp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    initPartyTokenKeys(kp.privateKey, kp.publicKey);
});

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
    await standingAccount(storage, OWNER);
    for (const [name, visibility] of [[PAID, 'private'], [FREE, 'public']] as const) {
        const published = await publishPackage(deps(), GHII, {
            name, changes: 'First.', visibility, resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
        } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
        expect(published.ok, JSON.stringify(published)).toBe(true);
    }
    await putOffering(storage, {
        offeringId: 'off-paid', providerGhii: GHII, providerOwner: OWNER, kind: 'datapackage', ext: EXT, action: 'read',
        surface: { kind: 'datapackage', ownerName: OWNER, packageName: PAID, ifaceVersion: 1, model: 'per_read' },
        title: 'Paid', description: 'A paid table', unit: 'money', basePrice: 1000, currency: 'EUR', plans: [], state: 'listed',
    } as unknown as Offering);
    bodies.length = 0;
    onSend = async () => ({ ok: true });
});

describe('the process stops while the owner ends a finalised agreement', () => {
    it('control: with no stop, the next read is refused', async () => {
        const n = await finalFree();
        const token = await started(n);
        expect(await readWith(token)).toBe('served');
        expect((await declineNegotiation(owner(), n.providerPid)).ok).toBe(true);
        expect(await readWith(token)).not.toBe('served');
    });

    it('the owner declines again after the restart, and the participant reads nothing more', async () => {
        const n = await finalFree();
        const token = await started(n);
        let stopped = false;
        const first = seenBy(storage, {
            // The end is one transaction, and SQLite has one connection: a call that never answered would hold it for
            // everybody. The database gives up the transaction of a process that is gone, so its next call fails here.
            before: () => (stopped ? Promise.reject(new Error('the process is gone')) : undefined),
            after: async (name, args) => { if (name === 'setMemoryIfVersion' && ((args[0] as MemoryRecord).value as NegotiationRecord).agreementEndedAt) stopped = true; },
        });
        void declineNegotiation(owner(first), n.providerPid).catch(() => undefined);
        await until('the process stopped', async () => stopped);

        const again = await declineNegotiation(owner(), n.providerPid);
        expect({ again: again.ok ? 'ended' : again.code, read: await readWith(token) }).toEqual({ again: 'ended', read: expect.not.stringMatching('served') });
    });
});

describe('a write fails while the owner ends one of two priced agreements', () => {
    async function endFirst(failAt: number): Promise<{ left: number | null; again: string }> {
        const first = await finalPaid();
        const second = await finalPaid();
        expect(await readsLeft(second)).toBe(2 * PER_READ_BLOCK);
        let failed = false;
        const flaky = seenBy(storage, { before: (name, args) => {
            // The share is ended by updateConsent; the next write is the block taken back from the contract.
            if (failAt && !failed && name.startsWith('setMemory') && JSON.stringify((args[0] as MemoryRecord).value).includes('callsRemaining')) {
                failed = true;
                return Promise.reject(new Error('the connection to the database was lost'));
            }
            return undefined;
        } });
        const out = await declineNegotiation(owner(flaky), first.providerPid).then(o => (o.ok ? 'ended' : o.code), (e: Error) => e.message);
        expect(out).toBe(failAt ? 'the connection to the database was lost' : 'ended');
        const again = await declineNegotiation(owner(), first.providerPid);
        return { left: await readsLeft(second), again: again.ok ? 'ended' : again.code };
    }

    it('control: with no failure, the ended one takes its block with it', async () => {
        expect(await endFirst(0)).toEqual({ left: PER_READ_BLOCK, again: 'ALREADY_ENDED' });
    });

    it('the next decline finishes the end, so the ended one takes its block with it', async () => {
        expect((await endFirst(1)).left).toBe(PER_READ_BLOCK);
    });
});

describe('the owner ends an agreement at the moment its FINALIZED message is answered', () => {
    /** Decline `pid` on a storage where `between` runs after the decline read the record and before it writes. */
    async function declineCrossing(pid: string, between: () => Promise<void>) {
        let once = false;
        const crossing = seenBy(storage, { after: async (name, args) => {
            if (once || name !== 'getMemory' || args[1] !== negotiationKey(hexOf(pid))) return;
            once = true;
            await between();
        } });
        return declineNegotiation(owner(crossing), pid, 'No longer needed.');
    }
    /** An agreement whose FINALIZED message is open: `answer` is what the participant then answers. */
    async function messageOpen(): Promise<{ pid: string; answer: (r: Reply) => void }> {
        const pid = await agreedFree();
        let answer: (r: Reply) => void = () => undefined;
        onSend = async type => (type === 'ContractNegotiationEventMessage' ? new Promise<Reply>(r => { answer = r; }) : { ok: true });
        await verify(pid);
        await until('the message is open', async () => (await record(pid)).state === 'FINALIZED' && bodies.some(b => b.eventType === 'FINALIZED'));
        return { pid, answer: r => answer(r) };
    }
    /** Does the participant get a transfer of the agreement, asking twice as a connector does? */
    async function getsData(pid: string): Promise<boolean> {
        onSend = async () => ({ ok: true });
        const { agreementId } = await record(pid);
        if (!agreementId) return false;
        await pull(agreementId);
        await new Promise(r => setTimeout(r, 50));
        return (await pull(agreementId)).status === 201;
    }

    it('control: declined while the message is open, the agreement has ended', async () => {
        const { pid, answer } = await messageOpen();
        const out = await declineNegotiation(owner(), pid);
        answer({ ok: false, error: '503' });
        await new Promise(r => setTimeout(r, 20));
        expect({ said: out.ok ? 'ended' : out.code, getsData: await getsData(pid) }).toEqual({ said: 'ended', getsData: false });
    });

    it('the message fails between the decline\'s read and its write: the agreement does not go on after the owner is told that it has ended', async () => {
        const { pid, answer } = await messageOpen();
        const out = await declineCrossing(pid, async () => {
            answer({ ok: false, error: '503' });
            await until('the message failed', async () => (await record(pid)).state === 'VERIFIED');
        });
        expect({ said: out.ok ? 'ended' : out.code, getsData: await getsData(pid) }).toEqual({ said: expect.any(String), getsData: false });
    });

    it('the participant asks for the transfer, which sends FINALIZED again, between the read and the write: the same', async () => {
        const { pid, answer } = await messageOpen();
        answer({ ok: false, error: '503' });
        await until('the message failed', async () => (await record(pid)).state === 'VERIFIED');
        onSend = async () => ({ ok: true });
        const out = await declineCrossing(pid, async () => {
            await pull((await record(pid)).agreementId!);
            await until('it is final', async () => (await record(pid)).state === 'FINALIZED');
        });
        expect({ said: out.ok ? 'ended' : out.code, getsData: await getsData(pid) }).toEqual({ said: expect.any(String), getsData: false });
    });
});
