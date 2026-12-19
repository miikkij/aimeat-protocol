/**
 * @file test/unit/event-targets-sender.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sender of the node's event targets (services/node-admin/event-targets/sender.ts):
 *   a TCP target gets the events that arrived before its connection was made, in order; a receiver
 *   that answers an error keeps its events in the queue, is told to the listeners once, and gets
 *   them all when it takes events again; a full queue drops and counts what arrives; an OTLP target
 *   sends its secret in the header the operator named and a webhook signs its body; syslog over TLS
 *   frames each line with its length and refuses a receiver whose certificate it does not trust; a
 *   test send answers whether the receiver took the event.
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import {
    enqueue, flushTargets, onTargetFailure, onTargetRecovered, parseSyslogAddress, QUEUE_MAX, resetSenderForTest, sendNow, targetStatus,
    type SendTarget,
} from '../../src/services/node-admin/event-targets/sender.js';
import type { SiemEvent } from '../../src/services/node-admin/siem-wire.js';
import { makeCert, name, pem } from '../fixtures/docsign/pdf-sign.js';

const NODE = 'test-node';
const event = (n: number): SiemEvent => ({ kind: 'operator', at: '2026-12-19T10:00:00.000Z', node: NODE, fields: { act: 'config.set', n } });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(check: () => boolean, ms = 4000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) throw new Error('the condition did not come true in time');
        await wait(20);
    }
}
const portOf = (s: { address(): unknown }) => (s.address() as AddressInfo).port;

const closers: Array<() => void> = [];
afterEach(() => { resetSenderForTest(); for (const c of closers.splice(0)) c(); });

/** An HTTP receiver that records each request and answers the status `state.status` holds. */
async function httpReceiver(): Promise<{ url: string; state: { status: number }; got: Array<{ headers: Record<string, string | string[] | undefined>; body: string }>; server: HttpServer }> {
    const got: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
    const state = { status: 200 };
    const server = createHttpServer((req, res) => {
        let body = '';
        req.on('data', d => { body += d; });
        req.on('end', () => { got.push({ headers: req.headers, body }); res.statusCode = state.status; res.end('{}'); });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    closers.push(() => server.close());
    return { url: `http://127.0.0.1:${portOf(server)}/in`, state, got, server };
}

describe('the event targets\' sender', () => {
    it('a TCP target gets the events that arrived before its connection was made, in order', async () => {
        const lines: string[] = [];
        const server: TcpServer = createTcpServer(sock => sock.on('data', d => lines.push(...d.toString('utf8').split('\n').filter(Boolean))));
        await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
        closers.push(() => server.close());
        const t: SendTarget = { id: 'tcp-1', name: 'soc', type: 'syslog', address: `tcp://127.0.0.1:${portOf(server)}`, format: 'aimeat' };
        for (let n = 0; n < 3; n++) enqueue(t, event(n), NODE);
        await until(() => lines.length === 3);
        expect(lines.map(l => JSON.parse(l.slice(l.indexOf('{'))).n)).toEqual([0, 1, 2]);
        expect(lines[0]).toMatch(/^<109>1 \S+ \S+ aimeat - operator - \{/);
        expect(targetStatus('tcp-1')).toMatchObject({ sent: 3, queued: 0, dropped: 0, fails: 0 });
    });

    it('a receiver that answers an error keeps its events, is told once, and gets them all when it takes events again', async () => {
        const rx = await httpReceiver();
        rx.state.status = 503;
        const failures: string[] = []; const recoveries: string[] = [];
        closers.push(onTargetFailure(f => failures.push(`${f.name}:${f.error}`)), onTargetRecovered(f => recoveries.push(f.name)));
        const t: SendTarget = { id: 'hook-1', name: 'soc-hook', type: 'webhook', address: rx.url, format: 'ecs', secret: 'signing-secret' };
        enqueue(t, event(1), NODE);
        enqueue(t, event(2), NODE);
        await until(() => (targetStatus('hook-1')?.fails ?? 0) === 1);
        expect(targetStatus('hook-1')).toMatchObject({ queued: 2, sent: 0, last_error: 'HTTP 503' });
        expect(targetStatus('hook-1')!.next_try_at).not.toBeNull();
        expect(failures).toEqual(['soc-hook:HTTP 503']);

        // A third event arrives while the target fails: it waits behind the first two.
        enqueue(t, event(3), NODE);
        rx.state.status = 200;
        await flushTargets([t], NODE);
        expect(targetStatus('hook-1')).toMatchObject({ queued: 0, sent: 3, fails: 0, last_error: null });
        expect(recoveries).toEqual(['soc-hook']);
        const last = rx.got[rx.got.length - 1];
        const sent = JSON.parse(last.body) as { node: string; format: string; events: Array<{ aimeat: { n: number }; event: { action: string; outcome: string }; observer: { type: string } }> };
        expect(sent.events.map(e => e.aimeat.n)).toEqual([1, 2, 3]);
        // The shape Microservices Central sends too: what happened and how it ended, in the same fields.
        expect(sent.events[0].event).toMatchObject({ action: 'operator.config.set', outcome: 'unknown' });
        expect(sent.events[0].observer.type).toBe('aimeat');
        expect(last.headers['x-aimeat-signature']).toBe(`sha256=${createHmac('sha256', 'signing-secret').update(last.body).digest('hex')}`);
    });

    it('a full queue drops what arrives and counts it', async () => {
        // A port nothing listens on: every send fails, so the queue only grows.
        const server = createTcpServer();
        await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
        const port = portOf(server);
        await new Promise<void>(r => server.close(() => r()));
        const t: SendTarget = { id: 'down-1', name: 'down', type: 'otlp', address: `http://127.0.0.1:${port}/v1/logs`, format: 'aimeat' };
        for (let n = 0; n < QUEUE_MAX + 5; n++) enqueue(t, event(n), NODE);
        expect(targetStatus('down-1')).toMatchObject({ queued: QUEUE_MAX, dropped: 5, sent: 0 });
    });

    it('an OTLP target sends its secret in the header the operator named, and Authorization by default', async () => {
        const rx = await httpReceiver();
        const named: SendTarget = { id: 'otlp-1', name: 'logs', type: 'otlp', address: rx.url, format: 'aimeat', secret: 'key-123', header: 'x-api-key' };
        const plain: SendTarget = { id: 'otlp-2', name: 'logs2', type: 'otlp', address: rx.url, format: 'aimeat', secret: 'Bearer abc' };
        expect(await sendNow(named, event(1), NODE)).toEqual({ ok: true, confirmed: true });
        expect(await sendNow(plain, event(2), NODE)).toEqual({ ok: true, confirmed: true });
        expect(rx.got[0].headers['x-api-key']).toBe('key-123');
        expect(rx.got[0].headers.authorization).toBeUndefined();
        expect(rx.got[1].headers.authorization).toBe('Bearer abc');
        const body = JSON.parse(rx.got[0].body) as { resourceLogs: Array<{ scopeLogs: Array<{ logRecords: unknown[] }> }> };
        expect(body.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(1);
    });

    it('a test send says that nothing arrived, without the secret in the error', async () => {
        const rx = await httpReceiver();
        rx.state.status = 401;
        const t: SendTarget = { id: 'otlp-3', name: 'logs', type: 'otlp', address: rx.url, format: 'aimeat', secret: 'key-123' };
        const r = await sendNow(t, event(1), NODE);
        expect(r).toEqual({ ok: false, confirmed: false, error: 'HTTP 401' });
        // A test send is apart from the queue: it leaves no state behind.
        expect(targetStatus('otlp-3')).toBeNull();
        // A receiver nothing listens on: the error is the system's own, not only "fetch failed".
        await new Promise<void>(r => rx.server.close(() => r()));
        const down = await sendNow(t, event(2), NODE);
        expect(down).toMatchObject({ ok: false, confirmed: false, error: 'ECONNREFUSED' });
    });

    it('syslog over TLS frames each line with its length, and refuses a receiver whose certificate it does not trust', async () => {
        const ca = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const leaf = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const caName = name('AIMEAT Test Syslog CA', 'AIMEAT Test');
        const caCert = pem(makeCert({ subject: caName, issuer: caName, publicKey: ca.publicKey, signer: ca.privateKey, ca: true, serial: 7 }));
        const leafCert = pem(makeCert({ subject: name('localhost', 'AIMEAT Test'), issuer: caName, publicKey: leaf.publicKey, signer: ca.privateKey, ca: false, serial: 8, dnsNames: ['localhost'] }));
        let received = '';
        const server = createTlsServer({ key: leaf.privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: leafCert }, sock => sock.on('data', d => { received += d.toString('utf8'); }));
        await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
        closers.push(() => server.close());
        const address = `tls://localhost:${portOf(server)}`;

        // Without the receiver's authority the system's roots decide, and they do not know this one.
        const untrusted = await sendNow({ id: 'tls-0', name: 'soc', type: 'syslog', address, format: 'aimeat' }, event(1), NODE);
        expect(untrusted.ok).toBe(false);
        expect(received).toBe('');

        const t: SendTarget = { id: 'tls-1', name: 'soc', type: 'syslog', address, format: 'aimeat', ca: caCert };
        enqueue(t, event(1), NODE);
        enqueue(t, event(2), NODE);
        await until(() => (targetStatus('tls-1')?.sent ?? 0) === 2 && received.includes('"n":2'));
        // RFC 5425: `<length> <line>` with no newline between two lines.
        const first = /^(\d+) /.exec(received)!;
        const len = Number(first[1]);
        const line = Buffer.from(received, 'utf8').subarray(first[0].length, first[0].length + len).toString('utf8');
        expect(line).toMatch(/^<109>1 .* aimeat - operator - \{.*"n":1\}$/);
        expect(received).not.toContain('\n');
    });

    it('a syslog address is udp, tcp or tls, and never a link-local host', () => {
        expect(parseSyslogAddress('tls://soc.example:6514')).toEqual({ proto: 'tls', host: 'soc.example', port: 6514 });
        expect(parseSyslogAddress('udp://[2001:db8::5]:514')).toEqual({ proto: 'udp', host: '2001:db8::5', port: 514 });
        expect(parseSyslogAddress('tcp://169.254.169.254:514')).toBeNull();
        expect(parseSyslogAddress('http://soc.example:514')).toBeNull();
        expect(parseSyslogAddress('tcp://soc.example:70000')).toBeNull();
    });
});
