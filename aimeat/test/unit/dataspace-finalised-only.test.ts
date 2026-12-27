/**
 * @file test/unit/dataspace-finalised-only.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data space transfer needs a finalised agreement, and the sale of a priced one is booked
 *   before the agreement is final (security review portion 48, F-79a37e81c9): the provider side runs on a
 *   real in-memory storage, and only the messages to the consumer are replaced, so each test decides what
 *   the consumer does while the agreement message is open. Beside it: a request whose agreement message
 *   failed waits for the owner again (note u004), a stopped participant gets no agreement
 *   (F-53fa9bb1ea), and two declines of one agreement take its reads back once (F-237e5b0213).
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   2026-12-23 — Initial (security review portion 48).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { generateKeyPair } from 'jose';

type Reply = { ok: true } | { ok: false; error: string };
const sent: string[] = [];
let onSend: (type: string) => Promise<Reply> = async () => ({ ok: true });
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, _to: unknown, _url: string, body: Record<string, unknown>) => {
        sent.push(`${String(body['@type'])}${body.eventType ? `:${String(body.eventType)}` : ''}`);
        return onSend(String(body['@type']));
    }),
    later: (fn: () => Promise<unknown>) => { setTimeout(() => { void fn(); }, 1); },
}));
const booked: string[] = [];
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async (_deps: unknown, n: { agreementId?: string }) => { booked.push(String(n.agreementId)); }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { initPartyTokenKeys } from '../../src/services/parties/token.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { standingAccount } from '../helpers/standing-account.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { changeParty } from '../../src/services/parties/store.js';
import { PULL_FORMAT, agreementIdOf, datasetIdOf, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { changeNegotiation, listNegotiations, listTransfers, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { providerAgree, requestNegotiation, terminateNegotiation, verifyAgreement } from '../../src/services/dataspace/negotiation.js';
import { requestTransfer } from '../../src/services/dataspace/transfer.js';
import { approveNegotiation, declineNegotiation, listOwnerNegotiations } from '../../src/services/dataspace/owner.js';
import { dataspacePartyName, ensureParticipantParty } from '../../src/services/dataspace/internal/participant.js';
import { writeOwnerSettings } from '../../src/services/dataspace/settings.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { readAccountEvents } from '../../src/services/account/events.js';

const NODE = 'unit-dspfinal-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const PAID = 'paid';
const FREE = 'free';
const EXT = `datapkg:${OWNER}/${PAID}`;
const BUYER = { id: 'did:web:buyer.example', method: 'dcp' as const };
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
const owner = () => ({ deps: deps(), caller: callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, storage) });

const DSP = (type: string, fields: Record<string, unknown>) => ({ '@context': [], '@type': type, ...fields });
let seq = 0;
async function ask(name: string, kind: 'open' | 'exchange', who = BUYER): Promise<{ status: number; body: Record<string, unknown> }> {
    const offerId = offerIdOf(OWNER, name, kind, kind === 'exchange' ? 'off-paid' : undefined);
    return requestNegotiation(deps(), who, DSP('ContractRequestMessage', {
        consumerPid: `urn:uuid:c${++seq}`, callbackAddress: 'https://buyer.example/cb', offer: { '@id': offerId, target: datasetIdOf(OWNER, name) },
    }));
}
const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
const record = async (pid: string) => (await readNegotiation(storage, GHII, hexOf(pid)))!;
async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never: ${what}`);
}
/** A request that waits for the owner, as the consumer sent it. */
async function waiting(name = PAID, kind: 'open' | 'exchange' = 'exchange'): Promise<string> {
    const out = await ask(name, kind);
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const pid = String(out.body.providerPid);
    await until('the request waits', async () => (await record(pid)).waitingForOwner === true);
    return pid;
}
const verify = (pid: string) => verifyAgreement(deps(), BUYER, pid, DSP('ContractAgreementVerificationMessage', { providerPid: pid }));
const pull = (agreementId: string) => requestTransfer(deps(), BUYER, DSP('TransferRequestMessage', {
    consumerPid: `urn:uuid:t${++seq}`, agreementId, format: PULL_FORMAT, callbackAddress: 'https://buyer.example/cb',
}));
const readsLeft = async (n: NegotiationRecord): Promise<number | null> => {
    const c = await readContractForCall(storage, partyRefOf(OWNER, n.materialised!.partyName, NODE), EXT, 'read');
    return c?.state !== 'revoked' && c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null;
};

beforeAll(async () => {
    const kp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    initPartyTokenKeys(kp.privateKey, kp.publicKey);
});

beforeEach(async () => {
    storage =new SqliteStorage(':memory:') as unknown as Storage;
    await standingAccount(storage, OWNER);
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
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
    sent.length = 0;
    booked.length = 0;
    onSend = async () => ({ ok: true });
});

describe('a transfer needs a finalised agreement', () => {
    it('asked for while the agreement message is open: refused, and nothing starts when the consumer then refuses the agreement', async () => {
        const pid = await waiting();
        const agreementId = agreementIdOf(OWNER, hexOf(pid));
        let early: { status: number; body: Record<string, unknown> } | null = null;
        onSend = async (type) => {
            if (type !== 'ContractAgreementMessage') return { ok: true };
            early = await pull(agreementId);
            await new Promise(r => setTimeout(r, 50));
            return { ok: false, error: '400' };
        };
        const out = await approveNegotiation(owner(), pid);
        expect(out).toMatchObject({ ok: false, status: 502, code: 'CALLBACK_FAILED' });
        expect(early).toMatchObject({ status: 400, body: { '@type': 'TransferError', code: 'AGREEMENT_NOT_FINALIZED' } });
        expect(sent, 'a TransferStartMessage carries the read token').not.toContain('TransferStartMessage');
        expect(await listTransfers(storage, GHII)).toHaveLength(0);
        expect(booked).toHaveLength(0);
    });

    it('verified while the agreement message is open, then answered 400: the agreement stands and its sale is booked once', async () => {
        const pid = await waiting();
        onSend = async (type) => {
            if (type !== 'ContractAgreementMessage') return { ok: true };
            expect((await verify(pid)).status).toBe(200);
            return { ok: false, error: '400' };
        };
        await approveNegotiation(owner(), pid);
        await until('the agreement is final', async () => (await record(pid)).state === 'FINALIZED');
        const n = await record(pid);
        expect(booked).toEqual([n.agreementId]);
        expect(await readsLeft(n)).toBe(PER_READ_BLOCK);
        expect((await pull(n.agreementId!)).status).toBe(201);
        await until('the read token goes out', async () => sent.includes('TransferStartMessage'));
        expect(booked, 'one sale for one agreement').toHaveLength(1);
    });

    it('terminated while the agreement message is open, then answered 200: no sale for an agreement that ended', async () => {
        const pid = await waiting();
        onSend = async (type) => {
            if (type !== 'ContractAgreementMessage') return { ok: true };
            expect((await terminateNegotiation(deps(), BUYER, pid, DSP('ContractNegotiationTerminationMessage', { providerPid: pid }))).status).toBe(200);
            return { ok: true };
        };
        await approveNegotiation(owner(), pid);
        expect((await record(pid)).state).toBe('TERMINATED');
        expect(booked).toHaveLength(0);
    });

    it('a priced agreement in the designed order: one sale, final, then the transfer starts', async () => {
        const pid = await waiting();
        expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
        expect(booked).toHaveLength(1);
        const { agreementId } = await record(pid);
        expect(await pull(agreementId!)).toMatchObject({ status: 400, body: { code: 'AGREEMENT_NOT_FINALIZED' } });
        expect((await verify(pid)).status).toBe(200);
        await until('the agreement is final', async () => (await record(pid)).state === 'FINALIZED');
        expect((await pull(agreementId!)).status).toBe(201);
        await until('the transfer starts', async () => (await listTransfers(storage, GHII))[0]?.state === 'STARTED');
        expect(booked).toHaveLength(1);
    });

    it('a free package keeps its flow: agreed on its own, final, transferred, and no sale', async () => {
        await writeOwnerSettings(storage, GHII, FREE, true, GHII);
        const out = await ask(FREE, 'open');
        const pid = String(out.body.providerPid);
        await until('it agrees on its own', async () => (await record(pid)).state === 'AGREED');
        expect((await verify(pid)).status).toBe(200);
        await until('the agreement is final', async () => (await record(pid)).state === 'FINALIZED');
        expect((await pull((await record(pid)).agreementId!)).status).toBe(201);
        await until('the transfer starts', async () => (await listTransfers(storage, GHII))[0]?.state === 'STARTED');
        expect(booked).toHaveLength(0);
    });

    it('a FINALIZED message the consumer missed goes out again when it asks for the transfer', async () => {
        await writeOwnerSettings(storage, GHII, FREE, true, GHII);
        const pid = String((await ask(FREE, 'open')).body.providerPid);
        await until('it agrees on its own', async () => (await record(pid)).state === 'AGREED');
        onSend = async (type) => (type === 'ContractNegotiationEventMessage' ? { ok: false, error: '503' } : { ok: true });
        await verify(pid);
        await until('the message failed', async () => (await record(pid)).state === 'VERIFIED' && !!(await record(pid)).callbackError);
        onSend = async () => ({ ok: true });
        const { agreementId } = await record(pid);
        expect(await pull(agreementId!)).toMatchObject({ status: 400, body: { code: 'AGREEMENT_NOT_FINALIZED' } });
        await until('the message went out again', async () => (await record(pid)).state === 'FINALIZED');
        expect((await pull(agreementId!)).status).toBe(201);
    });
});

describe('a request whose agreement message failed', () => {
    it('waits for the owner again, in the list and in its count, and the next approval makes it', async () => {
        const pid = await waiting();
        onSend = async (type) => (type === 'ContractAgreementMessage' ? { ok: false, error: '503' } : { ok: true });
        expect(await approveNegotiation(owner(), pid)).toMatchObject({ ok: false, code: 'CALLBACK_FAILED' });
        const list = await listOwnerNegotiations(owner(), { waiting: true });
        expect(list).toMatchObject({ ok: true, data: { total: 1, waiting_for_you: 1, negotiations: [{ provider_pid: pid, waiting_for_you: true }] } });
        onSend = async () => ({ ok: true });
        expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
        expect(booked).toHaveLength(1);
        expect(await readsLeft(await record(pid)), 'one block, not two').toBe(PER_READ_BLOCK);
    });

    it('one that agrees on its own waits for the owner too, and the owner is told', async () => {
        await writeOwnerSettings(storage, GHII, FREE, true, GHII);
        onSend = async (type) => (type === 'ContractAgreementMessage' ? { ok: false, error: '503' } : { ok: true });
        const pid = String((await ask(FREE, 'open')).body.providerPid);
        await until('it waits', async () => (await record(pid)).waitingForOwner === true);
        await until('the owner is told', async () => (await readAccountEvents(storage, GHII)).some(e => e.kind === 'dataspace_request' && e.subject === pid));
        expect(await listOwnerNegotiations(owner(), { waiting: true })).toMatchObject({ ok: true, data: { total: 1, waiting_for_you: 1 } });
    });

    it('a record from before this change, without the mark, is in the list as well', async () => {
        const pid = await waiting();
        await changeNegotiation(storage, GHII, hexOf(pid), cur => ({ ...cur, waitingForOwner: false, callbackError: 'ContractAgreementMessage to https://buyer.example: 503' }));
        expect(await listOwnerNegotiations(owner(), { waiting: true })).toMatchObject({ ok: true, data: { total: 1, waiting_for_you: 1 } });
    });
});

describe('a stopped participant', () => {
    const stop = async (stopped: boolean) => {
        if (stopped) await ensureParticipantParty(storage, GHII, BUYER.id, 'dsp:test');
        await changeParty(storage, GHII, dataspacePartyName(BUYER.id), cur => (stopped
            ? { ...cur, status: 'stopped', stoppedBy: 'owner', stoppedAt: new Date().toISOString() }
            : { ...cur, status: 'active', stoppedBy: undefined, stoppedAt: undefined }));
    };

    it('gets no agreement and no sale: the approval is refused and the request still waits, and after a resume it is made', async () => {
        const pid = await waiting();
        await stop(true);
        expect(await approveNegotiation(owner(), pid)).toMatchObject({ ok: false, status: 409, code: 'PARTY_STOPPED' });
        const n = await record(pid);
        expect(n).toMatchObject({ state: 'REQUESTED', waitingForOwner: true });
        expect(n.materialised).toBeUndefined();
        expect(booked).toHaveLength(0);
        expect(await storage.listConsents(GHII, { status: 'active' })).toHaveLength(0);
        await stop(false);
        expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
        expect(booked).toHaveLength(1);
    });

    it('is refused a new request, and no record is made', async () => {
        await stop(true);
        expect(await ask(FREE, 'open')).toMatchObject({ status: 400, body: { '@type': 'ContractNegotiationError', code: 'PARTY_STOPPED' } });
        expect(await listNegotiations(storage, GHII)).toHaveLength(0);
    });
});

describe('ending a finalised agreement', () => {
    async function final(): Promise<NegotiationRecord> {
        const pid = await waiting();
        expect((await approveNegotiation(owner(), pid)).ok).toBe(true);
        await verify(pid);
        await until('the agreement is final', async () => (await record(pid)).state === 'FINALIZED');
        return record(pid);
    }

    it('two declines at the same moment take one block back, and the second is told that it has ended', async () => {
        const first = await final();
        const second = await final();
        expect(await readsLeft(second)).toBe(2 * PER_READ_BLOCK);
        const out = await Promise.all([declineNegotiation(owner(), first.providerPid), declineNegotiation(owner(), first.providerPid)]);
        expect(out.filter(o => o.ok)).toHaveLength(1);
        expect(out.find(o => !o.ok)).toMatchObject({ status: 409, code: 'ALREADY_ENDED' });
        expect(await readsLeft(second), 'the other agreement keeps its block').toBe(PER_READ_BLOCK);
        expect((await record(first.providerPid)).agreementEndedAt).toBeTruthy();
    });

    it('one decline ends the agreement and its transfer, and the consumer is told', async () => {
        const n = await final();
        await pull(n.agreementId!);
        await until('the transfer starts', async () => (await listTransfers(storage, GHII))[0]?.state === 'STARTED');
        expect((await declineNegotiation(owner(), n.providerPid, 'No longer needed.')).ok).toBe(true);
        expect((await listTransfers(storage, GHII))[0]?.state).toBe('TERMINATED');
        expect(sent).toContain('TransferTerminationMessage');
        expect(await pull(n.agreementId!)).toMatchObject({ status: 400, body: { code: 'UNKNOWN_AGREEMENT' } });
        expect(await record(n.providerPid)).toMatchObject({ endedReason: 'No longer needed.', decidedBy: GHII });
    });
});

describe('two calls that finalise the same sale', () => {
    it('an approval and its verification at the same time book one sale', async () => {
        const pid = await waiting();
        const n = await record(pid);
        onSend = async (type) => {
            if (type === 'ContractAgreementMessage') { await verify(pid); await new Promise(r => setTimeout(r, 5)); }
            return { ok: true };
        };
        await providerAgree(deps(), n, 'owner', GHII);
        await until('the agreement is final', async () => (await record(pid)).state === 'FINALIZED');
        expect(booked).toHaveLength(1);
    });
});
