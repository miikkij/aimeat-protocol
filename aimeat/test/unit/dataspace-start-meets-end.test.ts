/**
 * @file test/unit/dataspace-start-meets-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data space transfer whose consumer starts it again while another message of the same
 *   consumer ends or suspends it. The provider side runs on a real in-memory storage; the messages to the
 *   consumer are replaced, and the other message is sent at the moment the key is put back or removed, which
 *   is where the two meet. The state the last message gave stands, and the key is there only while the
 *   transfer is started.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataspace-start-meets-end.test.ts
 * @version-history
 *   2027-01-02 — A suspension that meets a start with a token past its life, and a second start that meets
 *     the removal of the key. Red before the key followed the state.
 *   2027-01-02 — Initial. Red on the old code: the ended transfer started again, and its key stayed.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { generateKeyPair } from 'jose';

const sent: string[] = [];
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, _to: unknown, _url: string, body: Record<string, unknown>) => {
        sent.push(String(body['@type']));
        return { ok: true };
    }),
    later: (fn: () => Promise<unknown>) => { followUps.push(fn()); },
}));
const followUps: Promise<unknown>[] = [];
/** Sent once, just before the next key is put back (`meanwhile`) or removed (`beforeDrop`). */
let meanwhile: (() => Promise<unknown>) | null = null;
let beforeDrop: (() => Promise<unknown>) | null = null;
vi.mock('../../src/services/dataspace/internal/transfer-token.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/dataspace/internal/transfer-token.js')>();
    return {
        ...real,
        restoreTransferKey: async (...of: Parameters<typeof real.restoreTransferKey>) => {
            const act = meanwhile;
            meanwhile = null;
            await act?.();
            return real.restoreTransferKey(...of);
        },
        dropTransferKey: async (...of: Parameters<typeof real.dropTransferKey>) => {
            const act = beforeDrop;
            beforeDrop = null;
            await act?.();
            return real.dropTransferKey(...of);
        },
    };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initPartyTokenKeys } from '../../src/services/parties/token.js';
import { findParty } from '../../src/services/parties/store.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { standingAccount } from '../helpers/standing-account.js';
import { PULL_FORMAT, datasetIdOf, offerIdOf, type TransferRecord } from '../../src/services/dataspace-record/contract.js';
import { changeTransfer, listTransfers, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation, verifyAgreement } from '../../src/services/dataspace/negotiation.js';
import { requestTransfer, transferMessage } from '../../src/services/dataspace/transfer.js';
import { writeOwnerSettings } from '../../src/services/dataspace/settings.js';

const NODE = 'unit-dspmeet-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const FREE = 'free';
const BUYER = { id: 'did:web:buyer.example', method: 'dcp' as const };
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
const DSP = (type: string, fields: Record<string, unknown>) => ({ '@context': [], '@type': type, ...fields });
const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);

async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never: ${what}`);
}
const now = async (): Promise<TransferRecord> => (await listTransfers(storage, GHII))[0]!;
const settled = async () => { while (followUps.length) await followUps.shift(); };
/** The transfer keys the buyer's party holds. */
const keys = async (t: TransferRecord) => ((await findParty(storage, GHII, t.partyName!))?.keys ?? []).filter(k => k.transfer === t.providerPid);

const MESSAGE = { start: 'TransferStartMessage', suspension: 'TransferSuspensionMessage', termination: 'TransferTerminationMessage' } as const;
const send = (t: TransferRecord, kind: keyof typeof MESSAGE) =>
    transferMessage(deps(), BUYER, t.providerPid, kind, DSP(MESSAGE[kind], { providerPid: t.providerPid, consumerPid: t.consumerPid }));

/** A transfer of a free package, started and then suspended by its consumer. */
async function suspended(): Promise<TransferRecord> {
    const asked = await requestNegotiation(deps(), BUYER, DSP('ContractRequestMessage', {
        consumerPid: 'urn:uuid:c1', callbackAddress: 'https://buyer.example/cb', offer: { '@id': offerIdOf(OWNER, FREE, 'open'), target: datasetIdOf(OWNER, FREE) },
    }));
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const pid = String((asked.body as Record<string, unknown>).providerPid);
    const negotiation = async () => (await readNegotiation(storage, GHII, hexOf(pid)))!;
    await until('agreed', async () => (await negotiation()).state === 'AGREED');
    await verifyAgreement(deps(), BUYER, pid, DSP('ContractAgreementVerificationMessage', { providerPid: pid }));
    await until('final', async () => (await negotiation()).state === 'FINALIZED');
    const pulled = await requestTransfer(deps(), BUYER, DSP('TransferRequestMessage', {
        consumerPid: 'urn:uuid:t1', agreementId: (await negotiation()).agreementId!, format: PULL_FORMAT, callbackAddress: 'https://buyer.example/cb',
    }));
    expect(pulled.status, JSON.stringify(pulled.body)).toBe(201);
    await until('started', async () => (await now())?.state === 'STARTED');
    await settled();
    expect((await send(await now(), 'suspension')).status).toBe(200);
    const t = await now();
    expect(t.state).toBe('SUSPENDED');
    expect(await keys(t)).toHaveLength(0);
    sent.length = 0;
    return t;
}
const expire = (t: TransferRecord) =>
    changeTransfer(storage, GHII, hexOf(t.providerPid), cur => ({ ...cur, tokenExpiresAt: new Date(Date.now() - 1000).toISOString() }));

beforeAll(async () => {
    const kp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    initPartyTokenKeys(kp.privateKey, kp.publicKey);
});
beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await standingAccount(storage, OWNER);
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
    const published = await publishPackage(deps(), GHII, {
        name: FREE, changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    await writeOwnerSettings(storage, GHII, FREE, true, GHII);
    sent.length = 0;
    followUps.length = 0;
    meanwhile = null;
    beforeDrop = null;
});

describe('a start that meets the end of the same transfer', () => {
    it('with a token past its life: the ended transfer stays ended and no new key goes out', async () => {
        const t = await suspended();
        await expire(t);
        meanwhile = () => send(t, 'termination');
        expect((await send(t, 'start')).status).toBe(200);
        await settled();
        expect((await now()).state).toBe('TERMINATED');
        expect(await keys(t)).toHaveLength(0);
        expect(sent).not.toContain('TransferStartMessage');
    });

    it('with a token still in its life: the key of an ended or suspended transfer is not left behind', async () => {
        const t = await suspended();
        meanwhile = () => send(t, 'suspension');
        await send(t, 'start');
        expect((await now()).state).toBe('SUSPENDED');
        expect(await keys(t)).toHaveLength(0);
        meanwhile = () => send(t, 'termination');
        await send(t, 'start');
        expect((await now()).state).toBe('TERMINATED');
        expect(await keys(t)).toHaveLength(0);
    });
});

describe('a start that meets a suspension of the same transfer', () => {
    it('with a token past its life: the transfer stays suspended and no new key goes out', async () => {
        const t = await suspended();
        await expire(t);
        const answers: number[] = [];
        meanwhile = async () => { answers.push((await send(t, 'suspension')).status); };
        expect((await send(t, 'start')).status).toBe(200);
        await settled();
        expect(answers).toEqual([200]);
        const after = await now();
        expect(after.state).toBe('SUSPENDED');
        expect(await keys(after)).toHaveLength(0);
        expect(sent).toEqual([]);
    });

    it('and then a second start: the started transfer has its key', async () => {
        const t = await suspended();
        const answers: number[] = [];
        meanwhile = async () => {
            answers.push((await send(t, 'suspension')).status);
            beforeDrop = async () => { answers.push((await send(t, 'start')).status); };
        };
        expect((await send(t, 'start')).status).toBe(200);
        await settled();
        expect(answers).toEqual([200, 200]);
        expect((await now()).state).toBe('STARTED');
        expect((await keys(t)).map(k => k.id)).toEqual([t.keyId]);
    });

    it('a start that comes before the suspension removed the key: the started transfer has its key', async () => {
        const t = await suspended();
        expect((await send(t, 'start')).status).toBe(200);
        const answers: number[] = [];
        beforeDrop = async () => { answers.push((await send(t, 'start')).status); };
        expect((await send(t, 'suspension')).status).toBe(200);
        await settled();
        expect(answers).toEqual([200]);
        expect((await now()).state).toBe('STARTED');
        expect((await keys(t)).map(k => k.id)).toEqual([t.keyId]);
    });
});

describe('a start that meets nothing (use kept)', () => {
    it('puts the same key back while its token is in its life', async () => {
        const t = await suspended();
        expect((await send(t, 'start')).status).toBe(200);
        await settled();
        expect((await now()).state).toBe('STARTED');
        expect((await keys(t)).map(k => k.id)).toEqual([t.keyId]);
        expect(sent).toEqual([]);
    });

    it('makes a new key and tells the consumer when the token is past its life', async () => {
        const t = await suspended();
        await expire(t);
        expect((await send(t, 'start')).status).toBe(200);
        await settled();
        const after = await now();
        expect(after.state).toBe('STARTED');
        expect(after.keyId).not.toBe(t.keyId);
        expect((await keys(after)).map(k => k.id)).toEqual([after.keyId]);
        expect(sent).toEqual(['TransferStartMessage']);
    });
});
