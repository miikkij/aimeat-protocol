/**
 * @file test/unit/publish-request-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record a publish request is decided from is the node's own, not the account's to
 *   write (services/publish-requests/records.ts; security review portion 31,
 *   LEAD-publish-request-record). The owner could write `publish.requests.<id>` with POST /v1/memory, and
 *   the decision reads from it who answers, whether it takes the owner in person, and what is approved.
 *   - DENIAL: the owner cannot become the approver of a question the operators answer, cannot change
 *     what the operators approve after the filing, cannot write a whole request of such a kind, and
 *     cannot let an agent confirm what only the owner in person may;
 *   - MOVE: a request that waits at the update is still answered, with its age; a question for the
 *     operators that already names another approver is closed;
 *   - KEPT: the operator, the owner, the owner's agent and the one who asked read and decide as before;
 *     the export carries the requests and the erasure removes them.
 * @usage cd aimeat && npx vitest run test/unit/publish-request-record.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-31 — The held content is dated from the run: a fixed date passed its 30 days.
 *   v1.1.0 — 2026-12-22 — A process stopped in the middle of the move, and a node whose id is one word.
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { registerOwnerExportRoute } from '../../src/routes/owners/export.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { askOperatorsForExtensionCode } from '../../src/services/extension/code-hold.js';
import { actionCodeDigest } from '../../src/services/extension/email-policy-ask.js';
import { decidePublishRequest, listPublishRequestsFor, readPublishRequestFor } from '../../src/services/publish-decisions/decide.js';
import { PUBLISH_PUBLIC_SCOPE } from '../../src/utils/scope-coverage.js';
import { filePublishRequest, listPublishRequests, readPublishRequest } from '../../src/services/publish-requests/store.js';
import { heldContentOfOwner } from '../../src/services/publish-requests/public-update-content.js';
import { heldMemoryKey, systemNamespace } from '../../src/services/publish-requests/public-update-types.js';
import { movePublishRequestsOnce } from '../../src/services/publish-requests/records.js';
import { serviceMoveStepKey } from '../../src/services/service-records.js';
import { claimLapsed, killedDuring } from '../helpers/killed-during.js';

const N = 'aimeat-publish-record-001';
const ALICE = `alice@${N}`;
const SCOUT = `scout#${ALICE}`;
const at = '2026-12-01T12:00:00.000Z';
const KEY = (id: string) => `publish.requests.${id}`;

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base: string;
const s = (): Storage => storage as unknown as Storage;
const ctx = () => ({ storage: s(), config }) as never;

const who = (sub: string, owner: string, roles: string[], scopes: string[] = []) => ({ caller: callerFromAuth({ sub, owner, roles, scopes } as never, N, s()) });
const alice = () => who('alice', 'alice', ['owner']);
const opal = () => who('opal', 'opal', ['owner', 'operator']);
const agent = (gaii: string, scopes = ['*']) => who(gaii, 'alice', ['agent'], scopes);

beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N } as AimeatConfig;
    for (const [name, roles] of [['alice', ['owner']], ['opal', ['owner', 'operator']], ['bob', ['owner']]] as const) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: at });
        await storage.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    }
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
    app.use(memoryRouter(config, s()));
    const owners = Router();
    registerOwnerExportRoute(owners, config, s());
    app.use(owners);
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); setThisNodeId(null); });

/** Alice, signed in, writes the request record as a memory record of her own. */
const write = async (id: string, value: unknown): Promise<void> => {
    await (await fetch(`${base}/v1/memory`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: KEY(id), value }) })).text();
};
const stored = async (id: string) => structuredClone((await readPublishRequest(s(), ALICE, id))!) as unknown as Record<string, any>;

const code = (script: string) => [{ id: 'run', scriptContent: script, inputSchema: {}, outputSchema: {} }];
/** An extension a package brought into alice's account, held for the operators: the request's id. */
async function heldExtension(name = 'mailer-ext'): Promise<string> {
    await storage.createExtension({
        name, version: '1.0.0', description: 'd', author: 'alice', actions: code('export default 1'), requiredApis: [], limits: {}, federation: {},
        scopes: [], hooks: [], capabilities: {}, config: {}, status: 'inactive', installedBy: 'alice', installedAt: at,
    } as never);
    const id = await askOperatorsForExtensionCode(ctx(), (await storage.getExtension(name))!, { principal: SCOUT, kind: 'agent', sub: SCOUT }, 'mail-pack');
    expect(id).toBeTruthy();
    return id!;
}
const statusOf = async (name = 'mailer-ext') => (await storage.getExtension(name))!.status;

describe('a question the operators answer', () => {
    beforeEach(async () => { await movePublishRequestsOnce(s(), config); });

    it('DENIAL: the owner who writes themselves in as the approver is still refused, and the code stays off', async () => {
        const id = await heldExtension();
        const value = await stored(id);
        await write(id, { ...value, approval: { ...value.approval, approver: 'owner' } });
        expect(await decidePublishRequest(ctx(), alice(), id, 'approve')).toMatchObject({ ok: false, status: 403, code: 'OPERATOR_DECIDES' });
        expect(await statusOf()).toBe('inactive');
        // KEPT: the operator answers it.
        expect(await decidePublishRequest(ctx(), opal(), id, 'approve', 'alice')).toMatchObject({ ok: true });
        expect(await statusOf()).toBe('active');
    });

    it('DENIAL: code changed after the filing is not approved by writing its digest into the request', async () => {
        const id = await heldExtension();
        const changed = code('export default 2');
        await storage.updateExtension('mailer-ext', { actions: changed } as never);
        const value = await stored(id);
        await write(id, { ...value, target: { ...value.target, digest: actionCodeDigest(changed as never) } });
        expect(await decidePublishRequest(ctx(), opal(), id, 'approve', 'alice')).toMatchObject({ ok: false, status: 409, code: 'OUTDATED' });
        expect(await statusOf()).toBe('inactive');
    });

    it('DENIAL: a whole request the owner wrote is no request: nobody reads or decides it', async () => {
        const id = await heldExtension();
        const forged = randomUUID();
        await write(forged, { ...await stored(id), id: forged, title: 'the code of the extension calendar' });
        expect(await readPublishRequestFor(ctx(), opal(), forged, 'alice')).toMatchObject({ ok: false, status: 404 });
        expect(await decidePublishRequest(ctx(), opal(), forged, 'approve', 'alice')).toMatchObject({ ok: false, status: 404 });
        expect((await listPublishRequests(s(), ALICE)).map(r => r.id)).toEqual([id]);
    });

    it('DENIAL: a decided request does not open again', async () => {
        const id = await heldExtension();
        const waiting = await stored(id);
        expect(await decidePublishRequest(ctx(), opal(), id, 'decline', 'alice')).toMatchObject({ ok: true });
        await write(id, waiting);
        expect(await decidePublishRequest(ctx(), opal(), id, 'approve', 'alice')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DECIDED' });
        expect(await statusOf()).toBe('inactive');
    });
});

/** A record of alice's an agent asks to make public. */
async function memoryRequest(id = 'notes.trip', by = SCOUT): Promise<string> {
    await storage.setMemory({ key: id, ownerGaii: ALICE, value: { text: 'Lisbon' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    const filed = await filePublishRequest(ctx(), ALICE, {
        kind: 'memory', target: { namespace: ALICE, key: id, version: 1 }, title: `the record ${id}`, name: id,
        change: { field: 'visibility', from: 'private', to: 'public' }, requested_by: { principal: by, kind: 'agent', sub: by },
    });
    if (!filed.ok) throw new Error(filed.message);
    return filed.request.id;
}

describe('a question the owner answers', () => {
    it('DENIAL: what only the owner in person allows is not opened to an agent by the record', async () => {
        await movePublishRequestsOnce(s(), config);
        const filed = await filePublishRequest(ctx(), ALICE, {
            kind: 'card-adult-confirm', target: { seller: `bob@${N}`, checkout: 'c1', payment: 'p1' }, title: 'whether you paid with your own card', name: 'bob',
            change: { field: 'adult', from: false, to: 'credit-card' }, requested_by: { principal: ALICE, kind: 'person', sub: ALICE },
            approval: { approver: 'owner', asks: 'confirm the card', why: 'Only you know.', in_person: true, i18n: { key: 'approval_card_adult', vars: { seller: 'bob' } } },
        });
        const id = filed.ok ? filed.request.id : '';
        const value = await stored(id);
        await write(id, { ...value, approval: { ...value.approval, in_person: false } });
        expect(await decidePublishRequest(ctx(), agent(SCOUT), id, 'approve')).toMatchObject({ ok: false, status: 403, code: 'OWNER_IN_PERSON' });
    });

    it('KEPT: the owner and their agent read it, the asker reads its own, and another agent of the owner approves', async () => {
        await movePublishRequestsOnce(s(), config);
        const id = await memoryRequest();
        expect(await listPublishRequestsFor(ctx(), alice())).toMatchObject({ ok: true, waiting: 1 });
        expect(await readPublishRequestFor(ctx(), agent(SCOUT), id)).toMatchObject({ ok: true, request: { id, state: 'awaiting_owner' } });
        expect(await decidePublishRequest(ctx(), agent(SCOUT), id, 'approve')).toMatchObject({ ok: false, code: 'OWN_REQUEST' });
        expect(await decidePublishRequest(ctx(), agent(`editor#${ALICE}`, [PUBLISH_PUBLIC_SCOPE]), id, 'approve')).toMatchObject({ ok: true });
        expect((await storage.getMemory(ALICE, 'notes.trip'))!.visibility).toBe('public');
        expect(await readPublishRequestFor(ctx(), agent(SCOUT), id)).toMatchObject({ ok: true, request: { state: 'approved' } });
    });

    it('KEPT: an operator who is the asking owner answers their own operators\' question in person', async () => {
        await movePublishRequestsOnce(s(), config);
        await storage.createExtension({
            name: 'opal-ext', version: '1.0.0', description: 'd', author: 'opal', actions: code('export default 1'), requiredApis: [], limits: {}, federation: {},
            scopes: [], hooks: [], capabilities: {}, config: {}, status: 'inactive', installedBy: 'opal', installedAt: at,
        } as never);
        const id = await askOperatorsForExtensionCode(ctx(), (await storage.getExtension('opal-ext'))!, { principal: `opal@${N}`, kind: 'person', sub: 'opal' }, 'pack');
        expect(await decidePublishRequest(ctx(), opal(), id!, 'approve')).toMatchObject({ ok: true });
        expect(await statusOf('opal-ext')).toBe('active');
    });
});

describe('the update from the account\'s own memory', () => {
    /** The record as the node kept it before: in alice's own namespace. */
    async function asBefore(id: string, over: Record<string, unknown> = {}): Promise<void> {
        const row = (await storage.getMemory(`svc:${ALICE}`, KEY(id)))!;
        await storage.deleteMemory(`svc:${ALICE}`, KEY(id));
        await storage.setMemory({ ...row, ownerGaii: ALICE, value: { ...(row.value as Record<string, unknown>), ...over }, tags: ['publish-request'], createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() } as MemoryRecord);
    }

    it('MOVE: a waiting request is answered after it, keeps its age and its end, and the old row is gone', async () => {
        const id = await memoryRequest();
        await asBefore(id);
        const before = (await storage.getMemory(ALICE, KEY(id)))!;
        expect((await readPublishRequest(s(), ALICE, id))?.state).toBe('awaiting_owner');
        expect(await movePublishRequestsOnce(s(), config)).toMatchObject({ ran: true, moved: 1, kept: 0 });
        expect(await storage.getMemory(ALICE, KEY(id))).toBeNull();
        expect(await storage.getMemory(`svc:${ALICE}`, KEY(id))).toMatchObject({ createdAt: before.createdAt, ttlHours: 720, visibility: 'private' });
        expect(await decidePublishRequest(ctx(), alice(), id, 'approve')).toMatchObject({ ok: true });
        expect((await storage.getMemory(ALICE, 'notes.trip'))!.visibility).toBe('public');
        // A decision keeps the lifetime counting from the filing.
        expect((await storage.getMemory(`svc:${ALICE}`, KEY(id)))!.createdAt).toBe(before.createdAt);
        expect(await movePublishRequestsOnce(s(), config)).toMatchObject({ ran: false });
    });

    it('MOVE: a question for the operators whose record names the owner as the approver is closed', async () => {
        const id = await heldExtension();
        const fair = await heldExtension('calendar-ext');
        await asBefore(id, { approval: { ...(await stored(id)).approval, approver: 'owner' } });
        await asBefore(fair);
        await movePublishRequestsOnce(s(), config);
        expect(await decidePublishRequest(ctx(), alice(), id, 'approve')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DECIDED' });
        expect(await statusOf()).toBe('inactive');
        expect(await decidePublishRequest(ctx(), opal(), fair, 'approve', 'alice')).toMatchObject({ ok: true });
    });

    describe('when the process stops in the middle of it', () => {
        const move = () => movePublishRequestsOnce(s(), config);
        const lapse = () => claimLapsed(s(), N, serviceMoveStepKey('publish.requests.'));
        const atCopy = (rec: { ownerGaii: string }) => rec.ownerGaii.startsWith('svc:');
        const atDelete = (owner: string) => owner === ALICE;
        const stops = [['createMemoryIfAbsent', false], ['createMemoryIfAbsent', true], ['deleteMemory', false], ['deleteMemory', true]] as const;
        const kill = (method: 'createMemoryIfAbsent' | 'deleteMemory') => killedDuring(s(), move, method, (method === 'deleteMemory' ? atDelete : atCopy) as never);

        it.each(stops)('DENIAL: a question for the operators that names the owner stays closed after a stop at %s (after 15 minutes: %s)', async (method, later) => {
            const id = await heldExtension();
            await asBefore(id, { approval: { ...(await stored(id)).approval, approver: 'owner' } });
            await kill(method);
            expect(await move()).toMatchObject({ ran: false });
            if (later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
            expect((await readPublishRequest(s(), ALICE, id))?.state).toBe('outdated');
            expect((await listPublishRequests(s(), ALICE)).map(r => r.state)).toEqual(['outdated']);
            expect(await decidePublishRequest(ctx(), alice(), id, 'approve')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DECIDED' });
            // It names the owner, so it is none of the operators' questions either.
            expect(await decidePublishRequest(ctx(), opal(), id, 'approve', 'alice')).toMatchObject({ ok: false, status: 404 });
            if (!later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
            expect(await decidePublishRequest(ctx(), alice(), id, 'approve')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DECIDED' });
            expect(await statusOf()).toBe('inactive');
        });

        it.each([false, true])('DENIAL: a request the owner writes while the claim stands is no request (after 15 minutes: %s)', async (later) => {
            await asBefore(await memoryRequest());
            await kill('createMemoryIfAbsent');
            const id = await heldExtension();
            const value = await stored(id);
            const forged = randomUUID();
            await write(forged, { ...value, id: forged, approval: { ...value.approval, approver: 'owner' } });
            expect(await storage.getMemory(ALICE, KEY(forged))).toBeTruthy();
            if (later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
            for (const caller of [alice(), opal()]) expect(await decidePublishRequest(ctx(), caller, forged, 'approve', 'alice')).toMatchObject({ ok: false, status: 404 });
            expect((await listPublishRequests(s(), ALICE)).map(r => r.id)).not.toContain(forged);
            if (!later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
            expect(await readPublishRequest(s(), ALICE, forged)).toBeNull();
            expect(await statusOf()).toBe('inactive');
            // KEPT: the question the operators were asked meanwhile is answered.
            expect(await decidePublishRequest(ctx(), opal(), id, 'approve', 'alice')).toMatchObject({ ok: true });
        });

        it.each(stops)('KEPT: a waiting request is answered after a stop at %s (after 15 minutes: %s), and stays answered', async (method, later) => {
            const id = await memoryRequest();
            const fair = await heldExtension();
            await asBefore(id);
            await asBefore(fair);
            await kill(method);
            if (later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
            expect(await decidePublishRequest(ctx(), alice(), id, 'approve')).toMatchObject({ ok: true });
            expect(await decidePublishRequest(ctx(), opal(), fair, 'approve', 'alice')).toMatchObject({ ok: true });
            if (!later) { await lapse(); expect(await move()).toMatchObject({ ran: true }); }
            expect((await listPublishRequests(s(), ALICE)).map(r => r.state)).toEqual(['approved', 'approved']);
            expect((await storage.getMemory(ALICE, 'notes.trip'))!.visibility).toBe('public');
        });
    });
});

describe('a node whose id is one word', () => {
    it('KEPT: a request is filed, listed and answered, before and after the boot step', async () => {
        const nodeId = 'mynode';
        setThisNodeId(nodeId);
        config = { ...config, nodeId };
        const owner = `alice@${nodeId}`;
        for (const step of [async () => {}, () => movePublishRequestsOnce(s(), config)]) {
            await step();
            const filed = await filePublishRequest(ctx(), owner, {
                kind: 'public-update', target: {}, title: 'an update', name: 'an update', change: { field: 'content', from: '1', to: '2' },
                requested_by: { principal: `scout#${owner}`, kind: 'agent', sub: `scout#${owner}` },
            });
            expect(filed).toMatchObject({ ok: true });
            if (filed.ok) expect((await readPublishRequest(s(), owner, filed.request.id))?.state).toBe('awaiting_owner');
        }
        expect((await listPublishRequests(s(), owner)).length).toBeGreaterThan(0);
    });
});

describe('the records are the account\'s', () => {
    it('KEPT: the export carries them, and the erasure removes them', async () => {
        await movePublishRequestsOnce(s(), config);
        const id = await memoryRequest();
        const exp = await (await fetch(`${base}/v1/owners/alice/export`)).json() as { data: { memories: Array<{ key: string }> } };
        expect(exp.data.memories.filter(m => m.key === KEY(id))).toHaveLength(1);
        await eraseOwner(s(), N, 'alice', config);
        expect((await storage.listAllMemory({ prefix: 'publish.requests.' })).items).toHaveLength(0);
    });

    it('DENIAL: a record naming another account\'s request does not bring its held content into the export', async () => {
        await movePublishRequestsOnce(s(), config);
        // Held content lives 30 days, so its age is counted from this run and not from a fixed date.
        const now = new Date().toISOString();
        const hold = (id: string, text: string) => storage.setMemory({ key: heldMemoryKey(id, 'x'), ownerGaii: systemNamespace(N), value: { text }, visibility: 'private', tags: [], ttlHours: 720, version: 1, createdAt: now, updatedAt: now });
        const own = await filePublishRequest(ctx(), ALICE, {
            kind: 'public-update', target: {}, title: 'an update', name: 'an update', change: { field: 'content', from: '1', to: '2' },
            requested_by: { principal: SCOUT, kind: 'agent', sub: SCOUT },
        });
        const ownId = own.ok ? own.request.id : '';
        const bobs = randomUUID();
        await hold(ownId, 'held for alice');
        await hold(bobs, 'held for bob');
        await write(randomUUID(), { ...await stored(ownId), id: bobs });
        const held = await heldContentOfOwner({ storage: s(), config }, ALICE);
        // KEPT: the content held for alice's own request is hers to export.
        expect(held.map(h => h.value)).toEqual([{ text: 'held for alice' }]);
    });
});
