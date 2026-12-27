/**
 * @file notice-delivery.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a notice may cost its recipient and when it reaches the lock screen, on a real
 *   SQLite storage with a recording push service: the push of a window reads the settings and the notices
 *   again, the sender decides the quiet-hours group, a sender's notices are limited, the kept number is
 *   bounded, a deactivated account gets nothing, and a grant notice follows the block list (security
 *   review portion 32).
 * @structure describes: the push of a window · who sent it · how many · deactivated accounts ·
 *   grant notices · marking read · delivery targets of an agent
 * @usage cd aimeat && pnpm exec vitest run test/unit/notice-delivery.test.ts
 * @version-history
 *   2026-12-25 — deliverToPushTargets takes the node's config; no assertion changed (F-7edfe092d0).
 *   v1.0.0 — 2026-12-22 — Initial (F-01a0b70562, F-90282529fa, F-fb5816b378, F-0038786625, F-b060119c13,
 *     F-fff3296da0, F-cb455e921e, F-9fea6bf92b, F-f23cda2c1c, F-bdd1cdc82b, F-fdc0ad2e38, F-beb709c3d3, F-ccac36c162, C5, C8).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type Database from 'better-sqlite3';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, GHIIRecord, AgentV2MessageRecord } from '../../src/storage/interface.js';
import type { PushPayload, PushService } from '../../src/services/notifications/push.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { applyMemoryTotals } from '../../src/storage/providers/sqlite/schema-memory-totals.js';
import { NOTIF_PREFIX, notify, openPushWindows, setNotifyPushService } from '../../src/services/notify.js';
import { NOTIF_SETTINGS_KEY, type NotifSource } from '../../src/services/notifications/settings.js';
import { MAX_KEPT_NOTICES, SENDER_NOTICE_LIMIT, trimNotices } from '../../src/services/notifications/retention.js';
import { sweepHeldPushes, sweepNotificationDigests } from '../../src/services/notifications/sweeps.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { listOperatorGhiis } from '../../src/services/operators.js';
import { notifyGrantIssued, notifyGrantsRevoked } from '../../src/services/app/membership-notify.js';
import { deliverToPushTargets } from '../../src/services/agent-messages/v2-messaging.js';
import { setPushTarget } from '../../src/services/agent/v2-messaging-ops.js';
import { answerNotifications } from '../../src/services/notifications/answers.js';
import { notificationsRouter } from '../../src/routes/notifications.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'notice-delivery-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'https://node.example.test' } as unknown as AimeatConfig;
const MINUTE = 60_000;

let storage: Storage;
let pushes: Array<{ to: string } & PushPayload>;
let agentNo = 0;
/** A sender of its own per test, so that no test counts in another's window or limit. */
let agent: NotifSource;

async function account(name: string, over: Record<string, unknown> = {}): Promise<void> {
    const now = new Date().toISOString();
    await storage.createOwner({ name, publicKey: '', createdAt: now, roles: ['owner'], morselBalance: 0, ...over } as never);
    await storage.createGHII({
        username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 1, ownerName: name,
        createdAt: now, updatedAt: now, totpEnabled: false, publicKey: '', notificationEmail: `${name}@example.test`, emailVerifiedAt: now,
    } as GHIIRecord);
}
async function settings(ghii: string, value: Record<string, unknown>): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({ key: NOTIF_SETTINGS_KEY, ownerGaii: ghii, value, visibility: 'private', tags: ['settings'], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
}
async function plant(ghii: string, id: string, createdAt: string, over: Record<string, unknown> = {}): Promise<string> {
    const key = `${NOTIF_PREFIX}${createdAt}.${id}`;
    await storage.setMemory({
        key, ownerGaii: ghii, value: { id, type: 'report', title: `T ${id}`, body: 'b', link: '', read: false, createdAt, ...over },
        visibility: 'private', tags: ['notif'], ttlHours: null, version: 1, createdAt, updatedAt: createdAt,
    });
    return key;
}
const notices = async (ghii: string) => (await storage.listMemory(ghii, { prefix: NOTIF_PREFIX })).sort((a, b) => a.key.localeCompare(b.key));
const say = (title: string, over: Record<string, unknown> = {}) => notify(storage, ALICE, { type: 'report', title, source: agent, ...over });
const hhmm = (offsetMin: number) => new Date(Date.now() + offsetMin * MINUTE).toISOString().slice(11, 16);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date('2026-12-22T12:00:00.000Z') });
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    pushes = [];
    agentNo++;
    agent = { kind: 'agent', name: `postman${agentNo}`, id: `postman${agentNo}#alice@${NODE}` };
    setNotifyPushService({ enabled: true, sendNotification: async (to: string, payload: PushPayload) => { pushes.push({ to, ...payload }); return true; } } as unknown as PushService);
    await account('alice');
    await account('bob');
});
afterEach(async () => {
    await vi.advanceTimersByTimeAsync(4 * 60 * MINUTE);   // every open window ends
    setNotifyPushService(null);
    setActiveEmailService(null as unknown as EmailService);
    vi.useRealTimers();
    (storage as unknown as { close(): void }).close();
});

describe('the push of a window', () => {
    it('sends one summary of what still waits, and leaves out what was read or removed meanwhile', async () => {
        await say('one'); await say('two'); await vi.advanceTimersByTimeAsync(5); await say('three'); await vi.advanceTimersByTimeAsync(5); await say('four');
        const rows = await notices(ALICE);
        const read = rows.find(r => (r.value as { title: string }).title === 'four')!;
        await storage.setMemory({ ...read, value: { ...(read.value as object), read: true }, version: read.version + 1 });
        await vi.advanceTimersByTimeAsync(10 * MINUTE);
        expect(pushes.map(p => p.title)).toEqual(['one', `2 more from ${agent.name}`]);
        expect(pushes[1]!.body).toBe('three');
    });

    it('sends nothing when the person muted the sender or left it to the bell meanwhile', async () => {
        await say('one'); await say('two');
        await settings(ALICE, { senders: { [`agent:${agent.id}`]: { push: false } } });
        await vi.advanceTimersByTimeAsync(10 * MINUTE);
        expect(pushes.map(p => p.title)).toEqual(['one']);
    });

    it('holds the summary for the morning when the quiet hours began meanwhile', async () => {
        await say('one'); await say('two');
        await settings(ALICE, { quiet: { start: hhmm(5), end: hhmm(120), tz: 'UTC', breakthrough: [] } });
        await vi.advanceTimersByTimeAsync(10 * MINUTE);
        expect(pushes.map(p => p.title)).toEqual(['one']);
        const held = (await notices(ALICE)).filter(r => (r.value as { held?: boolean }).held).map(r => (r.value as { title: string }).title);
        expect(held).toEqual(['two']);
    });

    it('keeps no entry after the window has ended', async () => {
        const before = openPushWindows();
        await say('one');
        expect(openPushWindows()).toBe(before + 1);
        await vi.advanceTimersByTimeAsync(10 * MINUTE);
        expect(openPushWindows()).toBe(before);
        await say('later');
        expect(pushes.map(p => p.title)).toEqual(['one', 'later']);
    });
});

describe('who sent it decides the group', () => {
    const quietNow = () => ({ quiet: { start: hhmm(-60), end: hhmm(60), tz: 'UTC', breakthrough: ['messages'] } });

    it('a sender that names a message type does not pass the quiet hours; the node\'s message does', async () => {
        await settings(ALICE, quietNow());
        const own = await say('Your bank', { type: 'direct_message' });
        expect(own).toMatchObject({ stored: true, pushed: false, held: true });
        const node = await notify(storage, ALICE, { type: 'direct_message', title: 'New message from bob' });
        expect(node).toMatchObject({ stored: true, pushed: true, held: false });
        expect(pushes.map(p => p.title)).toEqual(['New message from bob']);
    });

    it('a sender\'s push never carries the tag of the node\'s own notice', async () => {
        await say('mine', { type: 'direct_message' });
        await notify(storage, ALICE, { type: 'direct_message', title: 'New message from bob' });
        expect(pushes[1]!.tag).toBe('notif:direct_message');
        expect(pushes[0]!.tag).toBe(`notif:agent:${agent.id}:direct_message`);
    });
});

describe('how many', () => {
    it('refuses a sender past its limit and stores nothing, and still takes another sender\'s and the node\'s', async () => {
        for (let i = 0; i < SENDER_NOTICE_LIMIT.max; i++) expect((await say(`n${i}`)).stored).toBe(true);
        const over = await say('one too many');
        expect(over).toMatchObject({ stored: false, pushed: false, limited: { code: 'RATE_LIMITED' } });
        expect(await notices(ALICE)).toHaveLength(SENDER_NOTICE_LIMIT.max);
        expect((await say('from the node', { source: undefined })).stored).toBe(true);
        expect((await say('from another', { source: { ...agent, id: `other${agentNo}#alice@${NODE}` } })).stored).toBe(true);
        await vi.advanceTimersByTimeAsync(SENDER_NOTICE_LIMIT.windowMs + 1);
        expect((await say('a minute later')).stored).toBe(true);
    });

    it('takes none of the person\'s key allowance; their own records still count', async () => {
        for (let i = 0; i < 3; i++) await say(`n${i}`);
        await storage.setMemory({ key: 'notes.trip', ownerGaii: ALICE, value: 'x', visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: 'c', updatedAt: 'c' });
        expect((await storage.getMemoryTotals(ALICE)).keys).toBe(1);
        expect(await notices(ALICE)).toHaveLength(3);
    });

    it('a database whose triggers counted the notices is counted again at the next start', async () => {
        await plant(ALICE, 'older001', '2026-12-01T00:00:00.000Z');
        const db = (storage as unknown as { db: Database.Database }).db;
        const now = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'memory_totals_ai'").get() as { sql: string }).sql;
        const before = now.replace(" AND new.key NOT GLOB 'notif.*'", '');
        expect(before).not.toBe(now);
        db.exec(`DROP TRIGGER memory_totals_ai; ${before}`);
        await plant(ALICE, 'older002', '2026-12-02T00:00:00.000Z');
        expect((await storage.getMemoryTotals(ALICE)).keys).toBe(1);
        applyMemoryTotals(db);
        expect((await storage.getMemoryTotals(ALICE)).keys).toBe(0);
    });

    it('trims the oldest read notices first and never an unanswered question', async () => {
        const at = (i: number) => new Date(Date.parse('2026-11-01T00:00:00.000Z') + i * 1000).toISOString();
        await plant(ALICE, 'question', at(0), { ref: 'publish-request:1', actions: [{ id: 'allow', kind: 'api' }] });
        await plant(ALICE, 'unread01', at(1));
        for (let i = 2; i < MAX_KEPT_NOTICES + 1; i++) await plant(ALICE, `r${i}`, at(i), { read: true });
        expect(await trimNotices(storage, ALICE, NOTIF_PREFIX)).toBeGreaterThan(0);
        const left = (await notices(ALICE)).map(r => (r.value as { id: string }).id);
        expect(left.slice(0, 2)).toEqual(['question', 'unread01']);
        expect(left.at(-1)).toBe(`r${MAX_KEPT_NOTICES}`);
        expect(left.length).toBeLessThan(MAX_KEPT_NOTICES);
        expect(await trimNotices(storage, ALICE, NOTIF_PREFIX)).toBe(0);
    });
});

describe('the morning push and the digest', () => {
    const ended = () => ({ quiet: { start: hhmm(-120), end: hhmm(-2), tz: 'UTC', breakthrough: [] }, emailDigest: { enabled: true, afterHours: 1 } });
    const recording = (to: string[]) => ({ enabled: true, sendNotification: async (owner: string, p: PushPayload) => { to.push(`${owner}: ${p.title}`); return true; } }) as unknown as PushService;
    const old = () => new Date(Date.now() - 3 * 60 * MINUTE).toISOString();

    it('leaves out a held notice that was read or answered, and one whose sender was muted', async () => {
        await settings(ALICE, { ...ended(), senders: { 'app:bob/shop.html': { muted: true } } });
        await plant(ALICE, 'waiting1', old(), { held: true });
        await plant(ALICE, 'readone1', old(), { held: true, read: true });
        await plant(ALICE, 'answered', old(), { held: true, answered: { outcome: 'allowed' } });
        await plant(ALICE, 'mutedone', old(), { held: true, source: { kind: 'app', name: 'Shop', id: 'bob/shop.html' } });
        const sent: string[] = [];
        expect(await sweepHeldPushes(storage, config, recording(sent))).toEqual({ owners: 1, pushed: 1 });
        expect(sent).toEqual(['alice: T waiting1']);
        expect((await notices(ALICE)).some(r => (r.value as { held?: boolean }).held)).toBe(false);
    });

    it('sends nothing to a deactivated account, and both go out when it is active again', async () => {
        await settings(ALICE, ended());
        await plant(ALICE, 'waiting1', old(), { held: true });
        const mails: string[] = [];
        setActiveEmailService({ enabled: true, sendRaw: async (to: string) => { mails.push(to); return true; } } as unknown as EmailService);
        const sent: string[] = [];
        await storage.updateOwner('alice', { disabledAt: new Date().toISOString() } as never);
        expect(await sweepHeldPushes(storage, config, recording(sent))).toEqual({ owners: 0, pushed: 0 });
        expect(await sweepNotificationDigests(storage, config)).toEqual({ owners: 0, sent: 0 });
        expect([sent, mails]).toEqual([[], []]);
        expect(((await notices(ALICE))[0]!.value as { held?: boolean }).held).toBe(true);

        await storage.updateOwner('alice', { disabledAt: null } as never);
        expect(await sweepNotificationDigests(storage, config)).toEqual({ owners: 1, sent: 1 });
        expect(await sweepHeldPushes(storage, config, recording(sent))).toEqual({ owners: 1, pushed: 1 });
        expect([sent, mails]).toEqual([['alice: T waiting1'], ['alice@example.test']]);
    });

    it('a deactivated operator is not among the operators an alert goes to', async () => {
        await account('carol', { roles: ['owner', 'operator'] });
        await account('dave', { roles: ['owner', 'operator'] });
        expect(await listOperatorGhiis(storage, config)).toEqual([`carol@${NODE}`, `dave@${NODE}`]);
        await storage.updateOwner('carol', { disabledAt: new Date().toISOString() } as never);
        expect(await listOperatorGhiis(storage, config)).toEqual([`dave@${NODE}`]);
    });
});

describe('grant notices', () => {
    const issue = (consumerGaii: string, appId = 'bob/shop.html') =>
        notifyGrantIssued(storage, config, { providerOwner: 'bob', consumerGaii, appId, capabilityLabel: 'chat', existing: [] });

    it('reaches the person the grant is for, and names nobody that does not exist', async () => {
        expect(await issue(ALICE)).toBe(true);
        expect(await notices(ALICE)).toHaveLength(1);
        expect(await issue(`nobody@${NODE}`)).toBe(false);
        expect(await notices(`nobody@${NODE}`)).toHaveLength(0);
    });

    it('does not reach a person who blocked the provider, on the grant or on its end', async () => {
        await storage.setContactState(ALICE, BOB, 'blocked');
        expect(await issue(ALICE)).toBe(false);
        const revoked = [{ state: 'revoked', consumerGaii: ALICE, appId: 'bob/shop.html' }] as never;
        expect(await notifyGrantsRevoked(storage, config, { providerOwner: 'bob', revoked, remaining: [] })).toBe(0);
        expect(await notices(ALICE)).toHaveLength(0);
    });

    it('stops at the limit per provider and person', async () => {
        await account('erin');
        const erin = `erin@${NODE}`;
        for (let i = 0; i < 20; i++) expect(await issue(erin, `bob/a${i}.html`)).toBe(true);
        expect(await issue(erin, 'bob/more.html')).toBe(false);
        expect(await notices(erin)).toHaveLength(20);
    });
});

describe('marking read', () => {
    /** Run the route's own handler: the sign-in and the permission are the E2E suite's subject. */
    async function markRead(ids: string[]): Promise<{ marked: number }> {
        const router = notificationsRouter(config, storage) as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> };
        const route = router.stack.find(l => l.route?.path === '/v1/notifications/read')!.route!;
        let body: { data?: { marked: number } } = {};
        const res = { status: () => res, json: (b: typeof body) => { body = b; return res; } };
        await route.stack.at(-1)!.handle({ body: { ids }, auth: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } }, res);
        return body.data!;
    }

    it('keeps an answer given, and leaves a cleared notice gone, when they land after the rows were read', async () => {
        const asked = await plant(ALICE, 'asked', '2026-12-22T11:00:00.000Z', { actions: [{ id: 'yes', label: 'Allow' }] });
        const cleared = await plant(ALICE, 'cleared', '2026-12-22T11:01:00.000Z');
        const plain = await plant(ALICE, 'plain', '2026-12-22T11:02:00.000Z');
        const list = storage.listInboxRows.bind(storage);
        const spy = vi.spyOn(storage, 'listInboxRows').mockImplementationOnce(async (...args) => {
            const rows = await list(...args);
            await answerNotifications(storage, ALICE, { id: 'asked' }, { outcome: 'allowed', by: ALICE, at: '2026-12-22T12:00:00.000Z' });
            await storage.deleteMemory(ALICE, cleared);
            return rows;
        });
        expect(await markRead(['asked', 'cleared', 'plain'])).toEqual({ marked: 2 });
        spy.mockRestore();
        expect((await storage.getMemory(ALICE, asked))!.value).toMatchObject({ read: true, actions: [], answered: { outcome: 'allowed' } });
        expect(await storage.getMemory(ALICE, cleared)).toBeNull();
        expect((await storage.getMemory(ALICE, plain))!.value).toMatchObject({ read: true });
    });

    it('looks up many ids in bounded reads, and finds each of them', async () => {
        await plant(ALICE, 'i0000', '2026-12-22T11:00:00.000Z');
        await plant(ALICE, 'i0999', '2026-12-22T11:01:00.000Z');
        const spy = vi.spyOn(storage, 'listInboxRows');
        expect(await markRead(Array.from({ length: 1000 }, (_, i) => `i${String(i).padStart(4, '0')}`))).toEqual({ marked: 2 });
        const sizes = spy.mock.calls.map(c => c[2]?.keySuffixes?.length ?? 0);
        spy.mockRestore();
        expect(Math.max(...sizes)).toBeLessThanOrEqual(200);
    });
});

describe('the delivery targets of an agent', () => {
    const KEEPER = `keeper#alice@${NODE}`;
    const owner = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
    beforeEach(async () => {
        vi.useRealTimers();
        const now = new Date().toISOString();
        await storage.createAgent({ name: 'keeper', owner: 'alice', gaii: KEEPER, publicKey: 'k', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['messages:read'], createdAt: now, lastSeen: now } as never);
    });
    afterEach(() => { vi.useFakeTimers(); });

    it('refuses an address this node may not call, with the reason, and stores nothing', async () => {
        const out = await setPushTarget(storage, config, owner, { url: 'http://10.0.0.8/hook', principal: KEEPER });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_PUSH_CONFIG', details: { defects: [{ field: 'url' }] } });
        expect(await storage.listAgentV2PushConfigs('alice', KEEPER)).toEqual([]);
        const kept = await setPushTarget(storage, config, owner, { url: 'https://93.184.216.34/hook', principal: KEEPER });
        expect(kept.ok).toBe(true);
        expect((await storage.listAgentV2PushConfigs('alice', KEEPER)).map(t => t.url)).toEqual(['https://93.184.216.34/hook']);
    });

    it('calls none of them while the account is deactivated and counts no failure', async () => {
        const now = new Date().toISOString();
        await storage.upsertAgentV2PushConfig({
            id: 'target-1', principal: KEEPER, taskId: null, owner: 'alice', url: 'http://10.0.0.8/hook', token: null, authSchemes: [], authCredentials: null,
            createdAt: now, updatedAt: now, lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null, registeredBy: null, registeredCredentialIssuedAt: null,
        } as never);
        const turn = { messageId: 'm1', owner: 'alice', from: ALICE, to: KEEPER, role: 'user', parts: [], contextId: null, taskId: null, createdAt: now, metadata: null } as unknown as AgentV2MessageRecord;
        const failures = async () => (await storage.listAgentV2PushConfigs('alice', KEEPER))[0]!.failCount;
        await storage.updateOwner('alice', { disabledAt: now } as never);
        await deliverToPushTargets(storage, turn, config);
        expect(await failures()).toBe(0);
        // Active again, the attempt is made: this address is refused at the send, which counts as a failure.
        await storage.updateOwner('alice', { disabledAt: null } as never);
        await deliverToPushTargets(storage, turn, config);
        expect(await failures()).toBe(1);
    });
});
