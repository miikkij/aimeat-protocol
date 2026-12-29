/**
 * @file test/unit/ended-share-open-package.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A named share only adds a way in. When it ended, expired or names another version, a person of
 *   another server still reads what the package's own audience or their EXCHANGE contract opens to them
 *   (routes/package-reader.ts, services/parties/visitor-read.ts). Asked over HTTP on GET /v1/datapackages and
 *   the OData feed, for the person's member account here, its agent, and the person visiting from home.
 *   The other half proves what stays: a package nothing else opens answers the share's refusal, a live share
 *   reads and is logged as before, and the owner's read log names no refusal of a read that was served.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ended-share-open-package.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, K-2).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { recordDatapackageAudiencesOnce, trustedPackageOf } from '../../src/services/datapackage-record/audience-record.js';
import { shareWithParty, type PartyServiceCtx } from '../../src/services/party-service/service.js';
import { endShares } from '../../src/services/parties/shares.js';
import { flushOwner, readLogKey, type PartyReadLog } from '../../src/services/parties/activity.js';
import { FEDERATION_PROVIDER } from '../../src/services/member-account/lookup.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { ensureInterfaceVersion } from '../../src/services/app-record/tool-interfaces.js';
import { datapackageCoordinate, packageDescriptor } from '../../src/services/exchange/datapackage.js';
import { DATAPACKAGE_ACTION, packageIfaceApp, packageSchemaDef } from '../../src/services/datapackage-record/contract-hashes.js';
import { dataPackagesRouter } from '../../src/routes/datapackages.js';
import { odataRouter } from '../../src/routes/odata.js';

const N = 'ended-share-node';
const ALICE = `alice@${N}`;
const BOB_HOME = 'bob@other-node';
const BOB_HERE = `fx-bob@${N}`;
const PKG = 'prices';

const SESSIONS: Record<string, unknown> = {
    member: { sub: 'fx-bob', owner: 'fx-bob', roles: ['owner'], scopes: [] },
    agent: { sub: `claude#${BOB_HERE}`, owner: 'fx-bob', roles: ['agent'], scopes: ['storage:read'] },
    visitor: { sub: BOB_HOME, owner: BOB_HOME, roles: ['federated'], scopes: [], federated: true, homeNode: 'other-node' },
};

let storage: SqliteStorage;
let deps: { storage: SqliteStorage; config: AimeatConfig };
let ctx: PartyServiceCtx;
let server: http.Server;
let base: string;

const publish = async (price: number, visibility: string): Promise<string> => {
    const out = await publishPackage(deps, ALICE, {
        name: PKG, title: 'Prices', changes: `Price ${price}`, visibility, resources: [{ name: 'rows', rows: [{ item: 'bread', price }], schema: 'infer' }],
    } as never, { gaii: ALICE, kind: 'manual' });
    if (!out.ok) throw new Error(`publish: ${out.code} ${out.message}`);
    await new Promise(r => setTimeout(r, 3));
    return out.contentHash;
};
const shareWithBob = async (over: Record<string, unknown> = {}): Promise<string> => {
    const out = await shareWithParty(ctx, { recipient: BOB_HOME, package: PKG, purpose: 'a test', ...over } as never);
    if (!out.ok) throw new Error(`share: ${out.code} ${out.message}`);
    return String((out.data.share as { id: string }).id);
};
const endOf = (id: string) => endShares(storage, ALICE, c => c.id === id, 'the owner ended it');
/** The owner opens or closes the package on the version it stands on. */
const setAudience = async (visibility: string): Promise<void> => {
    const current = (await trustedPackageOf(storage, N, ALICE, PKG))!.trusted.current!;
    const out = await setVersionAudience(deps, ALICE, PKG, current, visibility, { catalogue: false });
    if (!out.ok) throw new Error(out.message);
};

type Answer = { status: number; code?: string; text: string };
const get = async (as: string, path: string): Promise<Answer> => {
    const res = await fetch(`${base}${path}`, { headers: as ? { 'x-session': as } : {} });
    const text = await res.text();
    let code: string | undefined;
    try { code = (JSON.parse(text) as { error?: { code?: string } }).error?.code; } catch { code = undefined; }
    return { status: res.status, ...(code ? { code } : {}), text };
};
const q = (version?: string) => (version ? `?version=${encodeURIComponent(version)}` : '');
/** The status or the refusal's code on each address of the package's data. */
const reads = async (as: string, version?: string): Promise<Record<string, string | number>> => {
    const out: Record<string, string | number> = {};
    for (const [name, path] of Object.entries({
        descriptor: `/v1/datapackages/alice/${PKG}`, rows: `/v1/datapackages/alice/${PKG}/rows/rows`,
        feed: `/v1/odata/alice/${PKG}`, set: `/v1/odata/alice/${PKG}/rows`,
    })) {
        const r = await get(as, `${path}${q(version)}`);
        out[name] = r.code ?? r.status;
    }
    return out;
};
const OPEN = { descriptor: 200, rows: 200, feed: 200, set: 200 };
const all = (code: string) => ({ descriptor: code, rows: code, feed: code, set: code });
const log = async () => {
    await flushOwner(ALICE);
    return ((await storage.getMemory(ALICE, readLogKey()))?.value as PartyReadLog | undefined)?.entries ?? [];
};

beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    const config = {
        ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false, anonymousMode: false, partyReadsPerMinute: 100_000,
    } as AimeatConfig;
    deps = { storage, config };
    const now = new Date().toISOString();
    for (const name of ['alice', 'fx-bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    }
    await storage.createGHII({
        username: 'fx-bob', nodeId: N, ghii: BOB_HERE, displayName: 'Bob', verificationLevel: 0, ownerName: 'fx-bob',
        createdAt: now, updatedAt: now, totpEnabled: false, externalIdentities: { [FEDERATION_PROVIDER]: BOB_HOME },
    } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    ctx = { deps, caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage) };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const as = req.header('x-session');
        if (as) (req as unknown as { auth: unknown }).auth = SESSIONS[as];
        next();
    });
    app.use(dataPackagesRouter(config, storage));
    app.use(odataRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
    // The log waits in this process under the owner's name, which every test uses.
    await flushOwner(ALICE);
    await new Promise(r => server.close(r));
    setThisNodeId(null);
    storage.close();
});

describe('a share that ended, and a package open anyway', () => {
    it.each([['member'], ['agent'], ['visitor']])('a public package opens to the %s', async (as) => {
        await publish(1, 'private');
        await endOf(await shareWithBob());
        expect(await reads(as)).toEqual(all('SHARE_ENDED'));
        await setAudience('public');
        expect(await reads(''), 'anybody without an account reads it').toEqual(OPEN);
        expect(await reads(as)).toEqual(OPEN);
    });

    it('a members package opens to the member account and its agent, and not to the visitor', async () => {
        await publish(1, 'members');
        await endOf(await shareWithBob());
        expect(await reads('member')).toEqual(OPEN);
        expect(await reads('agent')).toEqual(OPEN);
        expect(await reads('visitor')).toEqual(all('SHARE_ENDED'));
    });

    it('an expired share is no different', async () => {
        await publish(1, 'public');
        const id = await shareWithBob();
        await storage.updateConsent(id, { expires: new Date(Date.now() - 60_000).toISOString() } as never);
        expect(await reads('member')).toEqual(OPEN);
        expect(await reads('visitor')).toEqual(OPEN);
        await setAudience('private');
        expect(await reads('member')).toEqual(all('SHARE_EXPIRED'));
    });

    it('a contract the member account holds opens it', async () => {
        const hash = await publish(1, 'private');
        await endOf(await shareWithBob());
        expect(await reads('member')).toEqual(all('SHARE_ENDED'));
        const iface = await ensureInterfaceVersion(
            storage, ALICE, packageIfaceApp(PKG), DATAPACKAGE_ACTION, packageSchemaDef((await packageDescriptor(storage, ALICE, PKG, hash))!),
        );
        await createEntitlement(storage, {
            consumerGaii: BOB_HERE, providerGhii: ALICE, ...datapackageCoordinate('alice', PKG), unit: 'morsel', pricePerCall: 0,
            surface: { kind: 'datapackage', ownerName: 'alice', packageName: PKG, ifaceVersion: iface.ifaceVersion, model: 'per_read' },
        } as never);
        const descriptor = await get('member', `/v1/datapackages/alice/${PKG}`);
        expect({ status: descriptor.status, code: descriptor.code }).toEqual({ status: 200, code: undefined });
        expect(await reads('visitor'), 'the visitor holds no contract').toEqual(all('SHARE_ENDED'));
    });

    it('the owner\'s read log names no refusal of a read that was served', async () => {
        await publish(1, 'public');
        await endOf(await shareWithBob());
        await reads('member');
        await reads('visitor');
        expect(await log()).toEqual([]);
    });
});

describe('a live share that names one version', () => {
    it.each([['member'], ['visitor']])('the %s opens the other versions of a public package too', async (as) => {
        const first = await publish(1, 'public');
        await shareWithBob({ pinned_version: first });
        const second = await publish(2, 'public');
        expect(await reads(as, second)).toEqual(OPEN);
        expect((await get(as, `/v1/datapackages/alice/${PKG}/rows/rows${q(second)}`)).text).toContain('2');
        expect(await reads(as, first)).toEqual(OPEN);
    });

    it('keeps the refusal for a version the package\'s own audience does not open', async () => {
        const hidden = await publish(1, 'private');
        const first = await publish(2, 'public');
        await shareWithBob({ pinned_version: first });
        for (const as of ['member', 'visitor']) expect(await reads(as, hidden)).toEqual(all('VERSION_NOT_SHARED'));
        for (const as of ['member', 'visitor']) expect(await reads(as, `sha256:${'0'.repeat(64)}`)).toEqual(all('VERSION_NOT_SHARED'));
    });
});

describe('what stays', () => {
    it.each([['member'], ['agent'], ['visitor']])('a private package whose share ended refuses the %s, and the log says so', async (as) => {
        await publish(1, 'private');
        const id = await shareWithBob();
        expect(await reads(as)).toEqual(OPEN);
        await endOf(id);
        expect(await reads(as)).toEqual(all('SHARE_ENDED'));
        const entries = await log();
        expect(entries.filter(e => e.verdict === 'served').length).toBeGreaterThan(0);
        expect(entries.filter(e => e.code === 'SHARE_ENDED').length).toBeGreaterThan(0);
    });

    it('a live share reads a private package through the share and is logged', async () => {
        await publish(1, 'private');
        await shareWithBob();
        expect(await reads('member')).toEqual(OPEN);
        expect((await log()).every(e => e.verdict === 'served' && e.party === BOB_HOME)).toBe(true);
        expect(await reads('')).not.toEqual(OPEN);
    });

    it('the read limit still holds for a package only the share opens, and not for a public one', async () => {
        deps.config.partyReadsPerMinute = 1;
        await publish(1, 'private');
        await shareWithBob({ recipient: BOB_HOME });
        await get('member', `/v1/datapackages/alice/${PKG}`);
        expect((await get('member', `/v1/datapackages/alice/${PKG}`)).code).toBe('RATE_LIMITED');
        await setAudience('public');
        expect((await get('member', `/v1/datapackages/alice/${PKG}`)).status).toBe(200);
    });
});
