/**
 * @file test/unit/party-share-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which stored versions of a data package a named share without a pinned version opens
 *   (services/datapackage-record/share-versions.ts), for an outside party and for a person on another
 *   node: the version that was the newest when the share was made, every later one, and an earlier one
 *   only when it has no table and no column that version lacks, and no rows where that version has the
 *   figures of a data product. Asked on each address the bytes leave by:
 *   the gate, the rows and the search, the descriptor OData and the download read, the CSV address and the
 *   versions list. Each refusal has its control: a version of the same shape, a later one, a pinned one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/party-share-versions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { listVersions, openPackage, publishPackage } from '../../src/services/datapackage/store.js';
import { setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { packageFileVerdict } from '../../src/services/datapackage/file-read.js';
import { bare, descriptorKey, resourceKey, type Descriptor } from '../../src/services/datapackage-record/contract.js';
import type { DatapackageReader } from '../../src/services/datapackage-record/audience.js';
import { recordDatapackageAudiencesOnce, trustedPackageOf } from '../../src/services/datapackage-record/audience-record.js';
import { defineProduct, runStored } from '../../src/services/dataproduct/service.js';
import { shareWithParty, type PartyServiceCtx } from '../../src/services/party-service/service.js';
import { verifyParty } from '../../src/services/parties/verify.js';
import { partyReadVerdict } from '../../src/services/parties/read-gate.js';
import { visitorReadVerdict } from '../../src/services/parties/visitor-read.js';
import { shareMetaOf } from '../../src/services/parties/shares.js';
import { materialiseAgreement } from '../../src/services/dataspace/internal/agreement.js';
import { agreementIdOf, negotiationPid, newProcessHex, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';

type Row = Record<string, unknown>;
const N = 'share-versions-node';
const ALICE = `alice@${N}`;
const BOB_AWAY = 'bob@other-node';
const PKG = 'spending';
let storage: SqliteStorage;
let deps: { storage: SqliteStorage; config: AimeatConfig };
let ctx: PartyServiceCtx;

/** The rows a person is in, and the figures made of them. */
const people = (day: number): Row[] => [{ person: 'carol', town: 'Oulu', amount: day }, { person: 'dave', town: 'Oulu', amount: 2 * day }];
const figures = (day: number): Row[] => [{ town: 'Oulu', total: 3 * day }];

const day = (n: number) => vi.setSystemTime(new Date(Date.UTC(2026, 10, n, 6)));
const publish = async (rows: Row[], table = 'rows'): Promise<string> => {
    const out = await publishPackage(deps, ALICE, { name: PKG, title: 'Spending', changes: 'x', visibility: 'private', resources: [{ name: table, rows, schema: 'infer' }] } as never, { gaii: ALICE, kind: 'manual' });
    if (!out.ok) throw new Error(`publish: ${out.code} ${out.message}`);
    return out.contentHash;
};
const share = async (over: Row = {}): Promise<{ id: string; key: string }> => {
    const out = await shareWithParty(ctx, { name: 'reader', package: PKG, purpose: 'a test', kind: 'program', ...over } as never);
    if (!out.ok) throw new Error(`share: ${out.code} ${out.message}`);
    return { id: String((out.data.share as { id: string }).id), key: String((out.data.connection as { key?: string } | undefined)?.key ?? '') };
};
/** A share as it was stored before 2026-12-29: only its date says when it was made. */
const asOlder = async (id: string): Promise<void> => {
    const { sharedFrom, ...metadata } = (await storage.getConsent(id))!.metadata as Row;
    void sharedFrom;
    await storage.updateConsent(id, { metadata });
};
type Verdict = { ok: true; reader: DatapackageReader; version?: string } | { ok: false; status: number; code: string; message: string; details?: Row };
/** The party's read of `version`, or of the package without one. */
const partyReads = (key: string, name = 'reader') => async (version?: string): Promise<Verdict> => {
    const v = await verifyParty(deps, { form: 'basic', owner: 'alice', name, key });
    if (!v.ok) throw new Error(`verify: ${v.code}`);
    return await partyReadVerdict(deps, v.ctx, { name: PKG, what: 'rows/rows', ...(version ? { version } : {}) }) as Verdict;
};
const visitorReads = async (version?: string): Promise<Verdict> => {
    const v = await visitorReadVerdict(deps, BOB_AWAY, ALICE, { name: PKG, what: 'rows/rows', ...(version ? { version } : {}) });
    if (v === 'none') throw new Error('no share');
    return v as Verdict;
};
type Reads = (version?: string) => Promise<Verdict>;

/** Each address a version's bytes leave by, for the reader a read without a version gets. */
async function opens(reads: Reads, version: string, table = 'rows'): Promise<Record<string, boolean>> {
    const gate = await reads();
    if (!gate.ok) throw new Error(`gate: ${gate.code}`);
    const { reader } = gate;
    const ref = `pkg:alice/${PKG}@${version}`;
    const found = await readRows(deps, ref, N, table, { filter: "contains(town,'Oulu')" }, reader);
    return {
        gate: (await reads(version)).ok,
        rows: !!(await readRows(deps, ref, N, table, {}, reader)),
        search: !!found && !('refused' in found) && found.rows.length > 0,
        descriptor: !!(await openPackage(deps, ref, N, reader)),
        csv: (await packageFileVerdict(storage, ALICE, resourceKey(PKG, bare(version), table), reader, N)).kind === 'open',
        file: (await packageFileVerdict(storage, ALICE, descriptorKey(PKG, version), reader, N)).kind === 'open',
        listed: (await listVersions(deps, ALICE, PKG, reader)).some(v => bare(v.contentHash) === bare(version)),
    };
}
const EVERY = { gate: true, rows: true, search: true, descriptor: true, csv: true, file: true, listed: true };
const NONE = { gate: false, rows: false, search: false, descriptor: false, csv: false, file: false, listed: false };

beforeEach(async () => {
    setThisNodeId(N);
    vi.useFakeTimers({ toFake: ['Date'] });
    day(1);
    storage = new SqliteStorage(':memory:');
    const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false, partyReadsPerMinute: 100_000 } as AimeatConfig;
    deps = { storage, config };
    const stamp = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    ctx = { deps, caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage) };
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null); storage.close(); });

describe('a share made when the package stood on figures', () => {
    /** Two versions with the rows, then the figures the share is made on. */
    const history = async () => {
        const first = await publish(people(1));
        day(2);
        const second = await publish(people(2));
        day(3);
        return { first, second, now: await publish(figures(2)) };
    };

    it('a party does not open the earlier versions with the rows, on any address', async () => {
        const { first, second, now } = await history();
        const reads = partyReads((await share()).key);
        expect(await opens(reads, first)).toEqual(NONE);
        expect(await opens(reads, second)).toEqual(NONE);
        expect(await opens(reads, now), 'USE: the version of the share').toEqual(EVERY);
        expect(await reads(first)).toMatchObject({ ok: false, status: 403, code: 'VERSION_NOT_SHARED' });
    });

    it('a person on another node does not either', async () => {
        const { first, now } = await history();
        await share({ name: undefined, kind: undefined, recipient: BOB_AWAY });
        expect(await opens(visitorReads, first)).toEqual(NONE);
        expect(await opens(visitorReads, now)).toEqual(EVERY);
        expect(await visitorReads(first)).toMatchObject({ ok: false, status: 403, code: 'VERSION_NOT_SHARED' });
    });

    it('USE: every later version opens, one with a new column too, and stays open when it is no longer the newest', async () => {
        const { now } = await history();
        const reads = partyReads((await share()).key);
        day(4);
        const later = await publish([{ town: 'Oulu', total: 9, average: 3 }]);
        day(5);
        const newest = await publish(figures(5));
        for (const v of [now, later, newest]) expect(await opens(reads, v)).toEqual(EVERY);
    });

    it('a share stored before the version was written on it is judged by its date', async () => {
        const { first, second, now } = await history();
        const made = await share();
        await asOlder(made.id);
        day(4);
        const later = await publish([{ town: 'Oulu', total: 9, average: 3 }]);
        const reads = partyReads(made.key);
        for (const v of [first, second]) expect(await opens(reads, v)).toEqual(NONE);
        for (const v of [now, later]) expect(await opens(reads, v)).toEqual(EVERY);
        // Another audience writes the files of the version again: its time in storage is no longer when it was made.
        day(6);
        const moved = await setVersionAudience(deps as never, ALICE, PKG, first, 'private', { catalogue: false });
        expect(moved.ok).toBe(true);
        day(7);
        await publish(figures(7));
        expect(await reads(second)).toMatchObject({ ok: false, code: 'VERSION_NOT_SHARED' });
    });

    it('an earlier version the package came back to after the share opens, and the others stay closed', async () => {
        const { first, second } = await history();
        const reads = partyReads((await share()).key);
        day(4);
        await publish(people(2));
        day(5);
        await publish(figures(5));
        expect(await opens(reads, second), 'the package stood on it after the share').toEqual(EVERY);
        expect(await opens(reads, first)).toEqual(NONE);
    });
});

describe('a share of a package whose shape has not changed', () => {
    it('USE: every earlier version opens, for a new share and an older one', async () => {
        const first = await publish(people(1));
        day(2);
        const now = await publish(people(2));
        const made = await share();
        const reads = partyReads(made.key);
        for (const v of [first, now]) expect(await opens(reads, v)).toEqual(EVERY);
        await asOlder(made.id);
        expect(await opens(partyReads(made.key), first)).toEqual(EVERY);
    });

    it('USE: an earlier version with fewer columns opens; one with a column or a table more does not', async () => {
        const fewer = await publish([{ town: 'Oulu' }]);
        day(2);
        const more = await publish([{ town: 'Oulu', amount: 1, person: 'carol' }]);
        day(3);
        const otherTable = await publish([{ town: 'Oulu' }], 'visits');
        day(4);
        await publish([{ town: 'Oulu', amount: 1 }]);
        const reads = partyReads((await share()).key);
        expect(await opens(reads, fewer)).toEqual(EVERY);
        expect(await opens(reads, more)).toEqual(NONE);
        expect(await opens(reads, otherTable, 'visits')).toEqual(NONE);
    });

    it('a share whose own version retention removed compares an earlier version with the newest', async () => {
        const wide = await publish(people(1));
        day(2);
        const same = await publish(figures(1));
        day(3);
        const base = await publish(figures(2));
        const reads = partyReads((await share()).key);
        day(4);
        const now = await publish(figures(4));
        for (const key of [descriptorKey(PKG, base), resourceKey(PKG, bare(base), 'rows')]) await storage.deleteStorageFile(ALICE, key);
        expect(await opens(reads, wide)).toEqual(NONE);
        for (const v of [same, now]) expect(await opens(reads, v)).toEqual(EVERY);
    });
});

describe('a data product whose rows and figures have the same table and column names', () => {
    const SOURCE = { kind: 'memory', key: 'visits', rows_at: 'rows', resource_name: 'rows' };
    const ROWS = { title: 'Spending', visibility: 'private', sources: [SOURCE] };
    const FIGURES = { ...ROWS, aggregate: { resource: 'rows', by: [{ column: 'town' }], measures: [{ name: 'amount', fn: 'sum', column: 'amount' }] } };
    /** One run of the product over these rows: the version it published. */
    const produce = async (body: Row, amounts: number[]): Promise<string> => {
        const stamp = new Date().toISOString();
        await storage.setMemory({
            key: 'visits', ownerGaii: ALICE, value: { rows: amounts.map(amount => ({ town: 'Oulu', amount })) }, visibility: 'private', tags: [], ttlHours: null, version: 1,
            createdAt: stamp, updatedAt: stamp, lastAccessedAt: stamp,
        } as never);
        const defined = await defineProduct(ctx as never, PKG, body);
        if (!defined.ok) throw new Error(JSON.stringify(defined));
        const out = await runStored({ ...ctx, acceptShapeChange: true } as never, PKG);
        if (!out.ok) throw new Error(JSON.stringify(out));
        const pointer = await trustedPackageOf(storage, N, ALICE, PKG);
        return pointer!.trusted.current!;
    };
    const columnsOf = async (version: string): Promise<string[]> => {
        const file = await storage.getStorageFile(ALICE, descriptorKey(PKG, version));
        return (JSON.parse(file!.data.toString('utf8')) as Descriptor).resources.flatMap(r => r.schema.fields.map(f => `${r.name}.${f.name}`)).sort();
    };

    it('a share made on the figures opens no earlier version with the rows, new or older share, party or visitor', async () => {
        const rows = await produce(ROWS, [1, 2]);
        day(2);
        const earlierFigures = await produce(FIGURES, [1, 2]);
        day(3);
        const now = await produce(FIGURES, [3, 4]);
        expect(await columnsOf(rows), 'the names say nothing here').toEqual(await columnsOf(now));
        const made = await share();
        const reads = partyReads(made.key);
        expect(await opens(reads, rows)).toEqual(NONE);
        expect(await opens(reads, earlierFigures), 'USE: an earlier version that was figures too').toEqual(EVERY);
        expect(await opens(reads, now)).toEqual(EVERY);
        await asOlder(made.id);
        expect(await opens(partyReads(made.key), rows)).toEqual(NONE);
        expect(await opens(partyReads(made.key), earlierFigures)).toEqual(EVERY);
        await share({ name: undefined, kind: undefined, recipient: BOB_AWAY });
        expect(await opens(visitorReads, rows)).toEqual(NONE);
        expect(await opens(visitorReads, earlierFigures)).toEqual(EVERY);
    });

    it('USE: a share made on the rows opens the earlier rows, and goes on doing so when the product turns to figures', async () => {
        const first = await produce(ROWS, [1, 2]);
        day(2);
        const second = await produce(ROWS, [3, 4]);
        const reads = partyReads((await share()).key);
        day(3);
        const later = await produce(FIGURES, [3, 4]);
        for (const v of [first, second, later]) expect(await opens(reads, v)).toEqual(EVERY);
    });

    it('what the share was made on holds also when retention removed that version', async () => {
        const remove = async (version: string) => {
            for (const key of [descriptorKey(PKG, version), resourceKey(PKG, bare(version), 'rows')]) await storage.deleteStorageFile(ALICE, key);
        };
        const rows = await produce(ROWS, [1, 2]);
        day(2);
        const second = await produce(ROWS, [3, 4]);
        const onRows = partyReads((await share({ name: 'rows-reader' })).key, 'rows-reader');
        day(3);
        const summed = await produce(FIGURES, [3, 4]);
        const onFigures = partyReads((await share()).key);
        await remove(second);
        expect(await opens(onRows, rows), 'USE: made on rows, with figures now').toEqual(EVERY);
        day(4);
        await produce(ROWS, [5, 6]);
        await remove(summed);
        expect(await opens(onFigures, rows), 'made on figures, with rows now').toEqual(NONE);
    });

    it('a version that does not say it is figures counts as rows', async () => {
        const byHand = await publish([{ town: 'Oulu', amount: 3 }]);
        day(2);
        const now = await produce(FIGURES, [3, 4]);
        const reads = partyReads((await share()).key);
        expect(await opens(reads, byHand)).toEqual(NONE);
        expect(await opens(reads, now)).toEqual(EVERY);
    });
});

describe('a share that pins a version', () => {
    it('USE: opens that one, an earlier one with the rows too, and no other', async () => {
        const first = await publish(people(1));
        day(2);
        const now = await publish(figures(1));
        const reads = partyReads((await share({ pinned_version: first })).key);
        expect(await opens(reads, first)).toEqual(EVERY);
        expect(await reads(now)).toMatchObject({ ok: false, status: 403, code: 'VERSION_NOT_SHARED', details: { shared_version: first } });
    });

    it('USE: beside one without a pin, each opens what it covers', async () => {
        const first = await publish(people(1));
        day(2);
        const second = await publish(people(2));
        day(3);
        const now = await publish(figures(2));
        const { key } = await share();
        await share({ pinned_version: first });
        const reads = partyReads(key);
        const pinned = await reads(first);
        expect(pinned.ok && !!(await readRows(deps, `pkg:alice/${PKG}@${first}`, N, 'rows', {}, pinned.reader))).toBe(true);
        expect(await reads(second)).toMatchObject({ ok: false, code: 'VERSION_NOT_SHARED' });
        expect((await reads(now)).ok).toBe(true);
    });
});

describe('a Dataspace agreement on a share', () => {
    it('opens no version the share it stands on does not open', async () => {
        const rows = await publish(people(1));
        day(2);
        await publish(figures(1));
        const source = await share();
        day(3);
        const wider = await publish(people(3));
        day(4);
        const hex = newProcessHex();
        const n = {
            providerPid: negotiationPid('alice', hex), participantId: 'did:web:erin.example', ownerGhii: ALICE, packageName: PKG,
            offerKind: 'share', offerRef: source.id, offerId: offerIdOf('alice', PKG, 'share', source.id), agreementId: agreementIdOf('alice', hex),
        } as unknown as NegotiationRecord;
        const made = await materialiseAgreement(deps, n);
        if (!made.ok || !made.value) throw new Error(JSON.stringify(made));
        const of = (await storage.getConsent(made.value.shareId))!;
        expect(shareMetaOf(of).sourceShare).toBe(source.id);
        const party = { uid: made.value.partyUid, name: made.value.partyName };
        const reads = (version: string) => partyReadVerdict(deps, { ownerGhii: ALICE, party, partyRef: of.recipient, form: 'basic' } as never, { name: PKG, what: 'rows/rows', version });
        expect(await reads(rows)).toMatchObject({ ok: false, code: 'VERSION_NOT_SHARED' });
        expect((await reads(wider)).ok, 'USE: a version from after the share').toBe(true);
    });
});
