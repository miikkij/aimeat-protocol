/**
 * @file test/unit/event-targets-service.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's list of event targets (services/node-admin/event-targets/service.ts
 *   and store.ts): a target is added, read back without its secret and sent to; the secret is stored
 *   sealed and opens only for the sender; what must be refused is refused before anything is written
 *   (a link-local address, a webhook over plain http, a secret over plain http to another machine, a
 *   name in use, an eleventh target, a settings' target); a change keeps what it does not name; a
 *   switched-off or deleted target is told to the usage watch; and the data key's re-encrypt job
 *   knows the record.
 * @version-history
 *   v1.0.2 — 2026-12-21 — A dropped kept-alive connection is sent again at once. It made "two targets in
 *     the same millisecond" fail in a whole-file run: the shared receiver closed an idle connection
 *     five seconds after an earlier test, and the next send met it.
 *   v1.0.1 — 2026-12-20 — A CA certificate is checked in linear time (CodeQL js/polynomial-redos).
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
const signals: Array<{ name: string; target?: string; code?: string }> = [];
vi.mock('../../src/services/usage-watch/watch.js', () => ({ watchSignal: (s: { name: string; target?: string; code?: string }) => { signals.push(s); } }));
const acts: Array<{ area: string; action: string; meta?: Record<string, string | number> }> = [];
vi.mock('../../src/services/operator-record/access-audit.js', () => ({ recordOperatorNodeAct: (a: { area: string; action: string; meta?: Record<string, string | number> }) => { acts.push(a); } }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { configureSiem, setListedTargets, siemEmit, flushSiem } = await import('../../src/services/siem/siem-export.js');
const { deleteEventTarget, listEventTargets, setEventTarget, testEventTarget, MAX_TARGETS } = await import('../../src/services/node-admin/event-targets/service.js');
const { EVENT_TARGETS_KEY, readTargets, stopEventTargetsSync } = await import('../../src/services/node-admin/event-targets/store.js');
const { securityOwner } = await import('../../src/services/security-incident.js');
const { REENCRYPT_SOURCES } = await import('../../src/services/key-reencrypt/internal/sources.js');
const { getEncryptionKey } = await import('../../src/services/encryption.js');

const NODE = 'aimeat-test-targets';
const KEY_A = randomBytes(32).toString('hex');
const KEY_B = randomBytes(32).toString('hex');
const cfg = (over: Partial<AimeatConfig> = {}) => ({ nodeId: NODE, encryptionKey: KEY_A, siemSyslog: '', siemOtlpUrl: '', siemEvents: '', siemWebhookUrl: '', ...over }) as unknown as AimeatConfig;
const BY = { operatorGhii: `op@${NODE}`, principal: `op@${NODE}` };

let storage: Storage;
let rx: Server | null = null;
const got: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
afterAll(() => { rx?.close(); setListedTargets([]); stopEventTargetsSync(); });

async function receiver(): Promise<string> {
    if (!rx) {
        rx = createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { got.push({ headers: req.headers, body }); res.end('{}'); }); });
        await new Promise<void>(r => rx!.listen(0, '127.0.0.1', () => r()));
    }
    return `http://127.0.0.1:${(rx.address() as AddressInfo).port}/in`;
}

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
    setListedTargets([]);
    configureSiem(cfg());
    signals.length = 0; acts.length = 0; got.length = 0;
});

const ok = <T>(r: { ok: true; data: T } | { ok: false; code: string; message: string }): T => {
    if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
    return r.data;
};
const refusal = (r: { ok: boolean; code?: string; status?: number }) => (r.ok ? 'ok' : `${r.status} ${r.code}`);

describe('the operator\'s list of event targets', () => {
    it('a target is added, read back without its secret, sent to, and its secret is stored sealed', async () => {
        const ctx = { storage, config: cfg() };
        const url = await receiver();
        const added = ok(await setEventTarget(ctx, BY, { name: 'SOC webhook', type: 'webhook', address: url, secret: 'signing-secret-1', kinds: ['incident', 'ops'] }));
        expect(added.outcome).toBe('added');
        expect(added.target).toMatchObject({ name: 'SOC webhook', source: 'list', type: 'webhook', format: 'ecs', enabled: true, kinds: ['incident', 'ops'], takes: ['incident', 'ops'], has_secret: true, secret_readable: true });
        expect(JSON.stringify(added)).not.toContain('signing-secret-1');

        // What the record holds: the ciphertext, never the secret.
        const rec = await storage.getMemory(securityOwner(NODE), EVENT_TARGETS_KEY);
        expect(JSON.stringify(rec?.value)).not.toContain('signing-secret-1');
        expect((rec?.value as { targets: Array<{ secret: string }> }).targets[0].secret).toMatch(/^v\d\w*:[0-9a-f:]+$/);

        // The list answers it as the reader needs it, and the write handed it to the exporter at once.
        const view = await listEventTargets(ctx);
        expect(view.targets.map(t => [t.name, t.source, t.has_secret])).toEqual([['SOC webhook', 'list', true]]);
        expect(view.secrets_storable).toBe(true);
        expect(siemEmit('refusal', { code: 'NOT_ITS_KIND' })).toBeNull();
        expect(siemEmit('incident', { id: 'i1', type: 'zip', code: 'ZIP' })).not.toBeNull();
        await flushSiem();
        expect(got).toHaveLength(1);
        expect(got[0].headers['x-aimeat-signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
        expect((JSON.parse(got[0].body) as { events: Array<{ event: { action: string } }> }).events.map(e => e.event.action)).toEqual(['incident.zip']);

        // The operator's log has the act, with whether a secret is set and never the secret.
        expect(acts).toEqual([expect.objectContaining({ area: 'event_target', action: 'add', meta: expect.objectContaining({ target: 'SOC webhook', secret: 'configured' }) })]);
    });

    it('a test send answers whether the receiver took the event, for a listed target and for one that is unknown', async () => {
        const ctx = { storage, config: cfg() };
        const added = ok(await setEventTarget(ctx, BY, { name: 'hook', type: 'webhook', address: await receiver() }));
        const t = ok(await testEventTarget(ctx, BY, added.target.id));
        expect(t).toMatchObject({ ok: true, confirmed: true });
        expect((JSON.parse(got[0].body) as { events: Array<{ event: { action: string } }> }).events[0].event.action).toBe('operator.event_target.test');
        expect(refusal(await testEventTarget(ctx, BY, 'tgt-nope'))).toBe('404 NOT_FOUND');
    });

    it('refuses, before anything is written, what must not be a target', async () => {
        const ctx = { storage, config: cfg() };
        const tries: Array<[Record<string, unknown>, string]> = [
            [{ name: 'a', type: 'syslog', address: 'tcp://169.254.169.254:514' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'syslog', address: 'http://soc.example:514' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'webhook', address: 'http://soc.example/in' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'webhook', address: 'https://user:pw@soc.example/in' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'otlp', address: 'http://collector.example:4318/v1/logs', secret: 'Bearer x' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'otlp', address: 'https://collector.example/v1/logs', header: 'Content-Type', secret: 'x' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'syslog', address: 'tcp://soc.example:514', ca: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----' }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'syslog', address: 'udp://soc.example:514', kinds: ['everything'] }, '400 INVALID_INPUT'],
            [{ name: 'a', type: 'ftp', address: 'udp://soc.example:514' }, '400 INVALID_INPUT'],
            [{ name: 'security.siem_syslog', type: 'syslog', address: 'udp://soc.example:514' }, '400 INVALID_INPUT'],
            [{ id: 'settings:syslog', address: 'udp://soc.example:514' }, '400 INVALID_INPUT'],
            [{ id: 'tgt-unknown', address: 'udp://soc.example:514' }, '404 NOT_FOUND'],
        ];
        for (const [input, want] of tries) expect(refusal(await setEventTarget(ctx, BY, input)), JSON.stringify(input)).toBe(want);
        // An OTLP collector on the organisation's own network may be plain http, without a secret.
        expect(refusal(await setEventTarget(ctx, BY, { name: 'inner', type: 'otlp', address: 'http://collector.internal:4318/v1/logs' }))).toBe('ok');
        expect(refusal(await setEventTarget(ctx, BY, { name: 'INNER', type: 'syslog', address: 'udp://soc.example:514' }))).toBe('409 CONFLICT');
        // Nothing but the one accepted target was written.
        expect((await readTargets(ctx)).map(t => t.name)).toEqual(['inner']);
    });

    it('a CA certificate is read in linear time: a megabyte of BEGIN markers is refused at once, and a PEM over TLS is taken', async () => {
        const ctx = { storage, config: cfg() };
        // The quadratic expression this replaced took about 97 s on this value, far past the test's timeout.
        const flood = '-----BEGIN CERTIFICATE-----'.repeat(40_000);
        expect(refusal(await setEventTarget(ctx, BY, { name: 'a', type: 'syslog', address: 'tls://soc.example:6514', ca: flood }))).toBe('400 INVALID_INPUT');
        expect(refusal(await setEventTarget(ctx, BY, { name: 'a', type: 'syslog', address: 'tls://soc.example:6514', ca: flood.slice(0, 19_000) }))).toBe('400 INVALID_INPUT');
        expect(refusal(await setEventTarget(ctx, BY, { name: 'a', type: 'syslog', address: 'tls://soc.example:6514', ca: '-----BEGIN CERTIFICATE----------END CERTIFICATE-----' }))).toBe('400 INVALID_INPUT');
        const taken = ok(await setEventTarget(ctx, BY, { name: 'a', type: 'syslog', address: 'tls://soc.example:6514', ca: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----' }));
        // The sender keeps a listed target between tests; the next test must not send to this one.
        ok(await deleteEventTarget(ctx, BY, taken.target.id));
    });

    it('a secret is refused on a node without a data key, and the same target is taken without one', async () => {
        const ctx = { storage, config: cfg({ encryptionKey: '' } as Partial<AimeatConfig>) };
        expect(refusal(await setEventTarget(ctx, BY, { name: 'a', type: 'webhook', address: 'https://soc.example/in', secret: 's' }))).toBe('503 NO_ENCRYPTION_KEY');
        expect(await readTargets(ctx)).toEqual([]);
        expect(refusal(await setEventTarget(ctx, BY, { name: 'a', type: 'webhook', address: 'https://soc.example/in' }))).toBe('ok');
        expect((await listEventTargets(ctx)).secrets_storable).toBe(false);
    });

    it('the list holds ten targets and refuses the eleventh', async () => {
        const ctx = { storage, config: cfg() };
        for (let n = 0; n < MAX_TARGETS; n++) ok(await setEventTarget(ctx, BY, { name: `t${n}`, type: 'syslog', address: `udp://soc.example:${5000 + n}` }));
        expect(refusal(await setEventTarget(ctx, BY, { name: 'one-more', type: 'syslog', address: 'udp://soc.example:6000' }))).toBe('409 LIMIT_REACHED');
        expect(await readTargets(ctx)).toHaveLength(MAX_TARGETS);
    });

    it('a change keeps what it does not name, an empty secret removes it, and a narrowed target is told to the usage watch', async () => {
        const ctx = { storage, config: cfg() };
        const added = ok(await setEventTarget(ctx, BY, { name: 'logs', type: 'otlp', address: 'https://collector.example/v1/logs', secret: 'key-1', header: 'x-api-key' }));
        const id = added.target.id;
        expect(added.target).toMatchObject({ header: 'x-api-key', has_secret: true, takes: ['refusal', 'operator', 'incident', 'team', 'agent', 'stop', 'finding'] });
        expect(signals).toEqual([]);

        // A new format only: the address, the header and the secret stay.
        const changed = ok(await setEventTarget(ctx, BY, { id, format: 'ocsf' }));
        expect(changed).toMatchObject({ outcome: 'changed', target: { format: 'ocsf', address: 'https://collector.example/v1/logs', header: 'x-api-key', has_secret: true } });
        expect(signals).toEqual([]);
        expect(refusal(await setEventTarget(ctx, BY, { id, type: 'webhook' }))).toBe('400 INVALID_INPUT');

        // The kinds without `incident`: a security monitoring now sees less.
        ok(await setEventTarget(ctx, BY, { id, kinds: ['refusal', 'operator'] }));
        expect(signals.pop()).toMatchObject({ name: 'watch_config', code: 'export_off', target: 'event-target:logs' });
        ok(await setEventTarget(ctx, BY, { id, enabled: false }));
        expect(signals.pop()).toMatchObject({ code: 'export_off' });

        const bare = ok(await setEventTarget(ctx, BY, { id, secret: '' }));
        expect(bare.target).toMatchObject({ has_secret: false, header: null });
        expect((await readTargets(ctx))[0].secret).toBeUndefined();

        // Deleting a switched-off target tells nothing new; deleting one that sends does.
        expect(ok(await deleteEventTarget(ctx, BY, id))).toEqual({ deleted: id, name: 'logs' });
        expect(signals).toEqual([]);
        const again = ok(await setEventTarget(ctx, BY, { name: 'logs', type: 'syslog', address: 'udp://soc.example:514' }));
        ok(await deleteEventTarget(ctx, BY, again.target.id));
        expect(signals.pop()).toMatchObject({ code: 'export_off', target: 'event-target:logs' });
        expect(refusal(await deleteEventTarget(ctx, BY, again.target.id))).toBe('404 NOT_FOUND');
        expect(refusal(await deleteEventTarget(ctx, BY, 'settings:otlp'))).toBe('400 INVALID_INPUT');
        expect(await readTargets(ctx)).toEqual([]);
    });

    it('two targets added in the same millisecond both get the next event', async () => {
        const ctx = { storage, config: cfg() };
        const url = await receiver();
        // The clock stands still, as it does for two writes inside one millisecond.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
        try {
            ok(await setEventTarget(ctx, BY, { name: 'first', type: 'webhook', address: `${url}?t=first`, kinds: ['incident'] }));
            ok(await setEventTarget(ctx, BY, { name: 'second', type: 'webhook', address: `${url}?t=second`, kinds: ['incident'] }));
        } finally {
            clock.mockRestore();
        }
        siemEmit('incident', { id: 'i1', type: 'zip', code: 'ZIP' });
        await flushSiem();
        expect(got).toHaveLength(2);
    });

    it('a connection the receiver drops under a send is sent again at once, and the target does not read as failing', async () => {
        const ctx = { storage, config: cfg() };
        // The first request meets a socket that closes, as a kept-alive connection does when the receiver ended it while idle.
        let requests = 0;
        const taken: string[] = [];
        const dropping = createServer((req, res) => {
            requests++;
            if (requests === 1) { req.socket.destroy(); return; }
            let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { taken.push(body); res.end('{}'); });
        });
        await new Promise<void>(r => dropping.listen(0, '127.0.0.1', () => r()));
        try {
            ok(await setEventTarget(ctx, BY, { name: 'dropping', type: 'webhook', address: `http://127.0.0.1:${(dropping.address() as AddressInfo).port}/in`, kinds: ['incident'] }));
            siemEmit('incident', { id: 'i1', type: 'zip', code: 'ZIP' });
            await flushSiem();
            expect(requests).toBe(2);
            expect(taken).toHaveLength(1);
            expect((await listEventTargets(ctx)).targets.find(t => t.name === 'dropping')!.status).toMatchObject({ queued: 0, sent: 1, fails: 0, last_error: null });
        } finally {
            dropping.closeAllConnections();
            await new Promise<void>(r => dropping.close(() => r()));
        }
    });

    it('a target that is switched off gets nothing more: what its queue held is dropped', async () => {
        const ctx = { storage, config: cfg() };
        const url = await receiver();
        // A second receiver that refuses, so the target has something queued when it is switched off.
        let status = 503;
        const refused: string[] = [];
        const bad = createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { if (status === 200) refused.push(body); res.statusCode = status; res.end('{}'); }); });
        await new Promise<void>(r => bad.listen(0, '127.0.0.1', () => r()));
        try {
            const added = ok(await setEventTarget(ctx, BY, { name: 'pausing', type: 'webhook', address: `http://127.0.0.1:${(bad.address() as AddressInfo).port}/in`, kinds: ['incident'] }));
            ok(await setEventTarget(ctx, BY, { name: 'steady', type: 'webhook', address: url, kinds: ['incident'] }));
            siemEmit('incident', { id: 'i1', type: 'zip', code: 'ZIP' });
            await flushSiem();
            const failing = (await listEventTargets(ctx)).targets.find(t => t.name === 'pausing')!;
            expect(failing.status).toMatchObject({ queued: 1, fails: 1, last_error: 'HTTP 503' });

            ok(await setEventTarget(ctx, BY, { id: added.target.id, enabled: false }));
            // The queue is dropped and counted; the target no longer reads as failing.
            expect((await listEventTargets(ctx)).targets.find(t => t.name === 'pausing')!.status).toMatchObject({ queued: 0, fails: 0, last_error: null, dropped: 1 });
            // The receiver takes events again, and nothing of the old queue reaches it.
            status = 200;
            siemEmit('incident', { id: 'i2', type: 'zip', code: 'ZIP' });
            await flushSiem();
            await new Promise(r => setTimeout(r, 200));
            expect(refused).toEqual([]);
            // The other target got both events.
            expect(got.flatMap(g => (JSON.parse(g.body) as { events: Array<{ aimeat: { id: string } }> }).events.map(e => e.aimeat.id))).toEqual(['i1', 'i2']);
        } finally {
            bad.close();
        }
    });

    it('a secret another data key sealed leaves the target without one and says so, and the re-encrypt job reseals the record', async () => {
        const ctxA = { storage, config: cfg() };
        ok(await setEventTarget(ctxA, BY, { name: 'hook', type: 'webhook', address: 'https://soc.example/in', secret: 'under-key-a' }));
        const before = (await readTargets(ctxA))[0].secret!;

        // With A as key 0 and B as the current key 1, the re-encrypt source moves the secret to B.
        const ring = cfg({ encryptionKey: KEY_A, encryptionKey1: KEY_B, encryptionKeyCurrent: 1 } as Partial<AimeatConfig>);
        const source = REENCRYPT_SOURCES.find(s => s.id === 'event targets')!;
        expect(source.prefix).toBe(EVENT_TARGETS_KEY);
        const rec = (await storage.getMemory(securityOwner(NODE), EVENT_TARGETS_KEY))!;
        const plan = source.planRecord!(rec, { storage, config: ring, key: getEncryptionKey(ring)! });
        expect(plan?.tally).toMatchObject({ moved: 1, unreadable: 0 });
        const moved = (plan!.next as { targets: Array<{ secret: string; name: string }> }).targets[0];
        expect(moved.secret).not.toBe(before);
        expect(moved.name).toBe('hook');
        // A record of another account under the same key is not this source's.
        expect(source.planRecord!({ ...rec, ownerGaii: `alice@${NODE}` }, { storage, config: ring, key: getEncryptionKey(ring)! })).toBeNull();

        // A node that runs on key B alone, before the job ran: the stored secret does not open, and the list says so.
        const onlyB = { storage, config: cfg({ encryptionKey: null, encryptionKey1: KEY_B, encryptionKeyCurrent: 1 } as unknown as Partial<AimeatConfig>) };
        expect((await listEventTargets(onlyB)).targets[0]).toMatchObject({ has_secret: true, secret_readable: false });
    });
});
