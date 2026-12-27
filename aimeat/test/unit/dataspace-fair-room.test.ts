/**
 * @file test/unit/dataspace-fair-room.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a data space participant can use of an owner's account (security review portion 48,
 *   F-0fd76452ff, F-f083e8b6e5, F-b842c91e46): one host with many DIDs, or many hosts nobody chose, leave
 *   room for the participants the owner chose; a request nobody answered ends when its place is needed; an
 *   ended agreement always has its archive line; the account's events and its own outside parties are not
 *   used up. On a real in-memory storage; only the messages to the consumer are replaced.
 * @version-history
 *   2026-12-27 — The owner has an account: an event is recorded only for one that is there.
 *   2026-12-23 — Initial (security review portion 48).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const sent: Array<{ to: string; type: string; reason: string }> = [];
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, to: { participantId: string }, _url: string, body: Record<string, unknown>) => {
        sent.push({ to: to.participantId, type: String(body['@type']), reason: JSON.stringify(body.reason ?? '') });
        return { ok: true };
    }),
    later: (fn: () => Promise<unknown>) => { setTimeout(() => { void fn(); }, 1); },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { standingAccount } from '../helpers/standing-account.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { MAX_PARTIES, type PartyRecord } from '../../src/services/parties/contract.js';
import { changeParty, insertParty, readParties } from '../../src/services/parties/store.js';
import {
    agreementIdOf, archiveKey, datasetIdOf, negotiationPid, newProcessHex, offerIdOf, type NegotiationRecord,
} from '../../src/services/dataspace-record/contract.js';
import { createNegotiation, listNegotiations, readArchive, readNegotiation, sweepArchive } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation, terminateNegotiation } from '../../src/services/dataspace/negotiation.js';
import { ensureParticipantParty } from '../../src/services/dataspace/internal/participant.js';
import { readAccountEvents, recordAccountEvent } from '../../src/services/account/events.js';
import type { Participant } from '../../src/services/dataspace/verifier.js';

const NODE = 'unit-dspfair-001';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const PKG = 'open-table';
const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });
const dcp = (id: string): Participant => ({ id, method: 'dcp' });

let seq = 0;
const ask = (who: Participant) => requestNegotiation(deps(), who, {
    '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:f${++seq}`, callbackAddress: 'https://consumer.example/cb',
    offer: { '@id': offerIdOf(OWNER, PKG, 'open'), target: datasetIdOf(OWNER, PKG) },
});

function neg(participantId: string, over: Partial<NegotiationRecord> = {}, ageMs = 60_000): NegotiationRecord {
    const at = new Date(Date.now() - ageMs).toISOString();
    return {
        providerPid: negotiationPid(OWNER, newProcessHex()), consumerPid: `urn:uuid:n${++seq}`, state: 'REQUESTED', ownerGhii: GHII, participantId,
        authMethod: 'dcp', callbackAddress: 'https://consumer.example/cb', datasetId: datasetIdOf(OWNER, PKG), packageName: PKG,
        offerId: offerIdOf(OWNER, PKG, 'open'), offerKind: 'open', offer: {}, lastOfferFrom: 'consumer', waitingForOwner: true, history: [],
        createdAt: at, updatedAt: at, ...over,
    };
}
const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
const put = async (n: NegotiationRecord) => { await createNegotiation(storage, n, hexOf(n.providerPid)); return n; };
/** An agreement the owner approved, live. */
const chosen = (id: string) => put(neg(id, {
    state: 'FINALIZED', waitingForOwner: false, decidedBy: GHII, decidedAt: new Date().toISOString(), agreementId: agreementIdOf(OWNER, newProcessHex()),
    materialised: { partyName: 'ds-000000000001', partyUid: 'u1', shareId: 's1' },
}));
async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never: ${what}`);
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await standingAccount(storage, OWNER);
    config = {
        ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceTrustedIssuers: '',
        dataspaceMaxProcessesPerParticipant: 100, accountEventWindow: 100,
    };
    const published = await publishPackage(deps(), GHII, {
        name: PKG, changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    sent.length = 0;
});

describe('the room for open negotiations and transfers', () => {
    it('many DIDs of one host share the room of one participant; another host is not affected', async () => {
        for (let i = 0; i < 100; i++) await put(neg(`did:web:crowd.example:p${i}`));
        const out = await ask(dcp('did:web:crowd.example:one-more'));
        expect(out).toMatchObject({ status: 400, body: { '@type': 'ContractNegotiationError', code: 'HOST_BUSY' } });
        expect(JSON.stringify(out.body.reason)).toContain('AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT');
        expect((await ask(dcp('did:web:bob.example'))).status).toBe(201);
    });

    it('strangers of any number of hosts leave room for a participant the owner chose', async () => {
        await chosen('did:web:partner.example');
        for (let h = 0; h < 3; h++) for (let i = 0; i < 99; i++) await put(neg(`did:web:crowd${h}.example`));
        const answers: number[] = [];
        for (let i = 0; i < 100; i++) answers.push((await ask(dcp('did:web:crowd3.example'))).status);
        expect(answers.slice(0, 3)).toEqual([201, 201, 201]);
        expect(new Set(answers.slice(3)), 'past 300 strangers are refused').toEqual(new Set([400]));
        expect(await ask(dcp('did:web:carol.example'))).toMatchObject({ status: 400, body: { code: 'NEWCOMERS_BUSY' } });
        expect((await ask(dcp('did:web:partner.example'))).status, 'the owner approved an agreement of it').toBe(201);
        expect((await ask({ id: 'did:web:member.example', method: 'dcp', dataspace: 'ds1' })).status, 'a trusted issuer vouches for it').toBe(201);
        expect((await ask({ id: 'lab', method: 'static' })).status, 'the operator gave it a token').toBe(201);
    });

    it('requests that arrive together do not pass the limit together', async () => {
        config.dataspaceMaxProcessesPerParticipant = 5;
        const answers = await Promise.all(Array.from({ length: 30 }, () => ask(dcp('did:web:bob.example'))));
        expect(answers.filter(a => a.status === 201)).toHaveLength(5);
        expect((await listNegotiations(storage, GHII)).filter(n => n.state === 'REQUESTED')).toHaveLength(5);
    });

    it('when the room is full, a request nobody answered in 30 days ends with a message, oldest first, and a newer one stays', async () => {
        const old = await put(neg('did:web:crowd0.example', {}, 40 * DAY));
        const newer = await put(neg('did:web:crowd1.example', {}, 10 * DAY));
        for (let h = 0; h < 3; h++) for (let i = 0; i < 100 - (h < 2 ? 1 : 0); i++) await put(neg(`did:web:crowd${h}.example`));
        expect((await ask(dcp('did:web:bob.example'))).status).toBe(201);
        expect(await readNegotiation(storage, GHII, hexOf(old.providerPid))).toMatchObject({ state: 'TERMINATED', waitingForOwner: false });
        expect((await readNegotiation(storage, GHII, hexOf(newer.providerPid)))?.state).toBe('REQUESTED');
        await until('the consumer is told', async () => sent.some(s => s.type === 'ContractNegotiationTerminationMessage' && s.to === 'did:web:crowd0.example' && s.reason.includes('30 days')));
    });

    it('while there is room, a request waits for the owner however old it is', async () => {
        const old = await put(neg('did:web:bob.example', {}, 200 * DAY));
        expect((await ask(dcp('did:web:carol.example'))).status).toBe(201);
        expect((await readNegotiation(storage, GHII, hexOf(old.providerPid)))?.state).toBe('REQUESTED');
    });
});

describe('the archive', () => {
    const endedAt = Date.now() - 100 * DAY;
    const month = new Date(endedAt).toISOString().slice(0, 7);
    const fillLines = (n: number, agreement: boolean) => storage.setMemory({
        key: archiveKey(month), ownerGaii: GHII, visibility: 'private', tags: [], ttlHours: null, version: 1,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        value: { lines: Array.from({ length: n }, (_, i) => ({
            kind: 'negotiation', providerPid: `urn:old:${i}`, consumerPid: 'c', participantId: 'did:web:crowd.example', state: 'TERMINATED',
            ...(agreement ? { agreementId: `urn:agreement:${i}` } : {}), createdAt: new Date(endedAt).toISOString(), endedAt: new Date(endedAt).toISOString(),
        })) },
    });
    const endedAgreement = () => put(neg('did:web:partner.example', {
        state: 'FINALIZED', decidedBy: GHII, agreementId: agreementIdOf(OWNER, newProcessHex()), agreementEndedAt: new Date(endedAt).toISOString(),
        materialised: { partyName: 'ds-000000000001', partyUid: 'u1', shareId: 's1' },
    }, 200 * DAY));

    it('full of requests that made nothing: an ended agreement still gets its line before its record goes', async () => {
        await fillLines(2000, false);
        const n = await endedAgreement();
        expect(await sweepArchive(storage, GHII, { force: true })).toBe(1);
        expect(await readNegotiation(storage, GHII, hexOf(n.providerPid))).toBeNull();
        const lines = await readArchive(storage, GHII, month);
        expect(lines.find(l => l.providerPid === n.providerPid)).toMatchObject({ participantId: 'did:web:partner.example', agreementId: n.agreementId, shareId: 's1' });
        expect(lines).toHaveLength(2000);
    });

    it('full of agreements: the next one goes into the month\'s next part, and every line is read back', async () => {
        await fillLines(2000, true);
        const n = await endedAgreement();
        await sweepArchive(storage, GHII, { force: true });
        const lines = await readArchive(storage, GHII, month);
        expect(lines).toHaveLength(2001);
        expect(lines.some(l => l.providerPid === n.providerPid)).toBe(true);
    });

    it('a request that made nothing is counted when the month is full, not lost without a word', async () => {
        await fillLines(2000, false);
        const at = new Date(endedAt).toISOString();
        await put(neg('did:web:crowd.example', { state: 'TERMINATED', updatedAt: at }, 100 * DAY));
        await sweepArchive(storage, GHII, { force: true });
        expect((await storage.getMemory(GHII, archiveKey(month)))?.value).toMatchObject({ notKept: 1 });
        expect(await readArchive(storage, GHII, month)).toHaveLength(2000);
    });
});

describe('the account events', () => {
    it('one participant that asks and terminates again and again cannot push the owner\'s events out', async () => {
        await recordAccountEvent(storage, { ownerGhii: GHII, kind: 'app_published', subject: 'mine', data: { name: 'mine' } }, config);
        const who = dcp('did:web:noisy.example');
        for (let i = 0; i < 40; i++) {
            const out = await ask(who);
            expect(out.status).toBe(201);
            const pid = String(out.body.providerPid);
            if (i % 2) await new Promise(r => setTimeout(r, 8));
            await terminateNegotiation(deps(), who, pid, { '@type': 'ContractNegotiationTerminationMessage', providerPid: pid });
        }
        await new Promise(r => setTimeout(r, 100));
        const events = await readAccountEvents(storage, GHII, {}, config);
        expect(events.filter(e => e.actorGaii === 'dsp:did:web:noisy.example').length).toBeLessThanOrEqual(10);
        expect(events.some(e => e.subject === 'mine')).toBe(true);
        const other = await ask(dcp('did:web:bob.example'));
        await until('another participant\'s request is told', async () => (await readAccountEvents(storage, GHII, {}, config)).some(e => e.subject === other.body.providerPid));
    });

    it('a request that was terminated before the owner was told records nothing', async () => {
        const who = dcp('did:web:bob.example');
        const pid = String((await ask(who)).body.providerPid);
        await terminateNegotiation(deps(), who, pid, { '@type': 'ContractNegotiationTerminationMessage', providerPid: pid });
        await new Promise(r => setTimeout(r, 60));
        expect((await readAccountEvents(storage, GHII, {}, config)).filter(e => e.kind === 'dataspace_request')).toHaveLength(0);
        expect((await readNegotiation(storage, GHII, hexOf(pid)))?.state).toBe('TERMINATED');
    });
});

describe('the owner\'s outside parties', () => {
    const program = (name: string): PartyRecord => ({
        uid: `uid-${name}`, name, displayName: name, kind: 'program', status: 'active', createdAt: new Date().toISOString(), createdBy: GHII,
        keys: [], failedAttempts: 0, lastSeenAt: null,
    });

    it('data space participants do not use the owner\'s own places, and the owner\'s limit still holds', async () => {
        for (let i = 0; i < MAX_PARTIES; i++) expect(await ensureParticipantParty(storage, GHII, `did:web:crowd.example:p${i}`, 'dsp:x')).toMatchObject({ kind: 'dataspace' });
        for (let i = 0; i < MAX_PARTIES; i++) expect(await insertParty(storage, GHII, program(`mine-${i}`))).toBe('ok');
        expect(await insertParty(storage, GHII, program('one-too-many'))).toBe('full');
        expect((await readParties(storage, GHII)).parties).toHaveLength(2 * MAX_PARTIES);
    });

    it('when the data space places are full, a participant with nothing open gives its place, and a stopped one never does', async () => {
        const stopped = await ensureParticipantParty(storage, GHII, 'did:web:stopped.example', 'dsp:x') as PartyRecord;
        await changeParty(storage, GHII, stopped.name, p => ({ ...p, status: 'stopped', stoppedBy: 'owner' }));
        const busy = await ensureParticipantParty(storage, GHII, 'did:web:partner.example', 'dsp:x') as PartyRecord;
        await chosen('did:web:partner.example');
        for (let i = 0; i < 398; i++) await ensureParticipantParty(storage, GHII, `did:web:crowd.example:p${i}`, 'dsp:x');
        expect(await ensureParticipantParty(storage, GHII, 'did:web:new.example', 'dsp:x')).toMatchObject({ did: 'did:web:new.example' });
        const { parties } = await readParties(storage, GHII);
        expect(parties.find(p => p.uid === stopped.uid)?.status).toBe('stopped');
        expect(parties.some(p => p.uid === busy.uid)).toBe(true);
        expect(parties.length).toBeLessThanOrEqual(400);
    }, 120_000);
});
