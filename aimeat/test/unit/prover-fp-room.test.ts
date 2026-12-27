/**
 * @file test/unit/prover-fp-room.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stranger that gets no place itself does not end the waiting requests of the participants a trusted
 *   issuer vouches for: the rest of the room stays for them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fp-room.test.ts
 * @version-history
 *   2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const sent: Array<{ to: string; type: string }> = [];
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, to: { participantId: string }, _url: string, body: Record<string, unknown>) => {
        sent.push({ to: to.participantId, type: String(body['@type']) });
        return { ok: true };
    }),
    later: (fn: () => Promise<unknown>) => { setTimeout(() => { void fn(); }, 1); },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { MAX_LIVE_PROCESSES, MAX_NEWCOMER_PROCESSES, datasetIdOf, negotiationPid, newProcessHex, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { createNegotiation, readArchive, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation } from '../../src/services/dataspace/negotiation.js';
import type { Participant } from '../../src/services/dataspace/verifier.js';

const NODE = 'unit-fproom-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const PKG = 'open-table';
const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;
let seq = 0;
const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
const ask = (who: Participant) => requestNegotiation({ storage, config }, who, {
    '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:f${++seq}`, callbackAddress: 'https://consumer.example/cb',
    offer: { '@id': offerIdOf(OWNER, PKG, 'open'), target: datasetIdOf(OWNER, PKG) },
});
async function waits(participantId: string, ageMs: number, over: Partial<NegotiationRecord> = {}): Promise<string> {
    const at = new Date(Date.now() - ageMs).toISOString();
    const providerPid = negotiationPid(OWNER, newProcessHex());
    await createNegotiation(storage, {
        providerPid, consumerPid: `urn:uuid:n${++seq}`, state: 'REQUESTED', ownerGhii: GHII, participantId, authMethod: 'dcp',
        callbackAddress: 'https://consumer.example/cb', datasetId: datasetIdOf(OWNER, PKG), packageName: PKG, offerId: offerIdOf(OWNER, PKG, 'open'),
        offerKind: 'open', offer: {}, lastOfferFrom: 'consumer', waitingForOwner: true, history: [], createdAt: at, updatedAt: at, ...over,
    }, hexOf(providerPid));
    return providerPid;
}
/** An ended request goes into the monthly archive at once when the records need the place. */
const stateOf = async (pid: string) => (await readNegotiation(storage, GHII, hexOf(pid)))?.state
    ?? (await readArchive(storage, GHII, new Date().toISOString().slice(0, 7))).find(l => l.providerPid === pid)?.state;
const MEMBER = { dataspace: 'ds1' };

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceTrustedIssuers: '', dataspaceMaxProcessesPerParticipant: 100, accountEventWindow: 100 };
    const published = await publishPackage({ storage, config }, GHII, {
        name: PKG, changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    sent.length = 0;
});

/** Strangers of four hosts hold all their places with new requests; `members` hold the rest, one of them waiting for 40 days. */
async function fill(members: number): Promise<string> {
    for (let i = 0; i < MAX_NEWCOMER_PROCESSES; i++) await waits(`did:web:crowd${i % 4}.example`, 60_000);
    const old = await waits('did:web:bob.example', 40 * DAY, MEMBER);
    for (let i = 1; i < members; i++) await waits(`did:web:member${i % 5}.example`, 60_000, MEMBER);
    return old;
}

describe('a stranger asks when the strangers hold all their places', () => {
    it('control: with one place free for the chosen ones, the stranger is refused and nobody loses a request', async () => {
        const old = await fill(MAX_LIVE_PROCESSES - MAX_NEWCOMER_PROCESSES - 1);
        expect(await ask({ id: 'did:web:carol.example', method: 'dcp' })).toMatchObject({ status: 400, body: { code: 'NEWCOMERS_BUSY' } });
        expect(await stateOf(old)).toBe('REQUESTED');
    });

    it('control: a member asks when the whole room is full: the oldest unanswered request gives its place to it', async () => {
        const old = await fill(MAX_LIVE_PROCESSES - MAX_NEWCOMER_PROCESSES);
        expect((await ask({ id: 'did:web:carol.example', method: 'dcp', dataspace: 'ds1' })).status).toBe(201);
        expect(await stateOf(old)).toBe('TERMINATED');
    });

    it('with the whole room full, the stranger is refused as well, and nobody loses a request for it', async () => {
        const old = await fill(MAX_LIVE_PROCESSES - MAX_NEWCOMER_PROCESSES);
        expect((await ask({ id: 'did:web:carol.example', method: 'dcp' })).status, 'the stranger gets no place').toBe(400);
        expect(await stateOf(old), 'the member\'s request still waits for the owner').toBe('REQUESTED');
    });
});
