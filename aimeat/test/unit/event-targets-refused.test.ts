/**
 * @file test/unit/event-targets-refused.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a target's queue does with an event its receiver does not take
 *   (services/node-admin/event-targets/sender.ts), against real receivers on this machine: one
 *   refused event never stops the others, a receiver that refuses everything keeps its queue, a
 *   send stays under the size a collector takes, a receiver that reads nothing does not hold the
 *   queue for ever, a flood of refused requests pushes out no operator act, and an event with a very
 *   long field still fits its transport. A finding about a failing target names it without its address's path and query.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-da3c7e17c3, F-b9536b37d0,
 *     F-f2442651ad, F-4e159f2ed2, and the address in export_failed).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createSocket } from 'node:dgram';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import {
    enqueue, flushTargets, onTargetFailure, QUEUE_MAX, resetSenderForTest, targetStatus, type SendTarget,
} from '../../src/services/node-admin/event-targets/sender.js';
import { configureSiem, setListedTargets, siemEmit } from '../../src/services/node-admin/siem-export.js';
import type { SiemEvent, SiemKind } from '../../src/services/node-admin/siem-wire.js';
import { watchExportFailures } from '../../src/services/usage-watch/internal/export.js';

const NODE = 'test-node';
const event = (n: number, kind: SiemKind = 'operator', fields: Record<string, unknown> = {}): SiemEvent => ({ kind, at: '2026-12-23T10:00:00.000Z', node: NODE, fields: { act: 'config.set', n, ...fields } });
async function until(check: () => boolean, ms = 4000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) throw new Error('the condition did not come true in time');
        await new Promise(r => setTimeout(r, 20));
    }
}
const portOf = (s: { address(): unknown }) => (s.address() as AddressInfo).port;

const closers: Array<() => void> = [];
afterEach(() => { setListedTargets([]); resetSenderForTest(); for (const c of closers.splice(0)) c(); });

/** A webhook receiver that answers by what the batch holds, and records the numbers of what it took. */
async function receiver(answer: (ns: number[], bytes: number) => number): Promise<{ target: SendTarget; took: number[]; largest: () => number }> {
    const took: number[] = [];
    let largest = 0;
    const server = createHttpServer((req, res) => {
        const parts: Buffer[] = [];
        req.on('data', (d: Buffer) => { parts.push(d); });
        req.on('end', () => {
            const raw = Buffer.concat(parts);
            largest = Math.max(largest, raw.length);
            const ns = (JSON.parse(raw.toString('utf8')) as { events: Array<{ n: number }> }).events.map(e => e.n);
            res.statusCode = answer(ns, raw.length);
            if (res.statusCode === 200) took.push(...ns);
            res.end('{}');
        });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    closers.push(() => { server.closeAllConnections(); server.close(); });
    return { target: { id: `hook-${portOf(server)}`, name: 'soc', type: 'webhook', address: `http://127.0.0.1:${portOf(server)}/in`, format: 'aimeat' }, took, largest: () => largest };
}

describe('an event a target does not take', () => {
    for (const status of [400, 413, 422]) {
        it(`one event answered ${status} leaves the queue, and every other event arrives in order`, async () => {
            const rx = await receiver(ns => (ns.includes(3) ? status : 200));
            for (let n = 0; n < 8; n++) enqueue(rx.target, event(n), NODE);
            await flushTargets([rx.target], NODE);
            expect(rx.took).toEqual([0, 1, 2, 4, 5, 6, 7]);
            expect(targetStatus(rx.target.id)).toMatchObject({ queued: 0, sent: 7, dropped: 1, fails: 0, last_error: null });
        });
    }

    it('the first event of a queue is refused before any was taken: the others arrive, and it is dropped after them', async () => {
        const rx = await receiver(ns => (ns.includes(0) ? 400 : 200));
        for (let n = 0; n < 4; n++) enqueue(rx.target, event(n), NODE);
        await flushTargets([rx.target], NODE);
        expect(rx.took).toEqual([1, 2, 3]);
        expect(targetStatus(rx.target.id)).toMatchObject({ queued: 0, sent: 3, dropped: 1, fails: 0 });
    });

    it('a receiver that refuses everything loses nothing: the queue waits, and all of it arrives when the receiver is put right', async () => {
        let up = false;
        const rx = await receiver(() => (up ? 200 : 400));
        for (let n = 0; n < 40; n++) enqueue(rx.target, event(n), NODE);
        await flushTargets([rx.target], NODE);
        expect(targetStatus(rx.target.id)).toMatchObject({ queued: 40, sent: 0, dropped: 0, fails: 1, last_error: 'HTTP 400' });
        expect(targetStatus(rx.target.id)!.next_try_at).not.toBeNull();
        up = true;
        await flushTargets([rx.target], NODE);
        expect([...rx.took].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, n) => n));
        expect(targetStatus(rx.target.id)).toMatchObject({ queued: 0, sent: 40, dropped: 0, fails: 0 });
    });

    it('a receiver in trouble (503, 401) keeps its events in order, as before', async () => {
        let status = 503;
        const rx = await receiver(() => status);
        for (let n = 0; n < 5; n++) enqueue(rx.target, event(n), NODE);
        await flushTargets([rx.target], NODE);
        status = 401;
        await flushTargets([rx.target], NODE);
        expect(targetStatus(rx.target.id)).toMatchObject({ queued: 5, sent: 0, dropped: 0, fails: 2, last_error: 'HTTP 401' });
        status = 200;
        await flushTargets([rx.target], NODE);
        expect(rx.took).toEqual([0, 1, 2, 3, 4]);
    });

    it('a send stays under the size a collector takes: long events go in more than one request', async () => {
        // The receiver takes 1 MB, as nginx and several collectors do by default.
        const rx = await receiver((_ns, bytes) => (bytes > 1024 * 1024 ? 413 : 200));
        for (let n = 0; n < 300; n++) enqueue(rx.target, event(n, 'operator', { note: 'x'.repeat(8000) }), NODE);
        await flushTargets([rx.target], NODE);
        expect(rx.took).toEqual(Array.from({ length: 300 }, (_, n) => n));
        expect(rx.largest()).toBeLessThanOrEqual(512 * 1024);
        expect(targetStatus(rx.target.id)).toMatchObject({ queued: 0, sent: 300, dropped: 0 });
    });

    it('a TCP receiver that accepts and reads nothing is a failing target, with its events kept', async () => {
        const open: Socket[] = [];
        const server = createTcpServer(sock => { sock.pause(); sock.on('error', () => { /* the sender closes it */ }); open.push(sock); });
        await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
        closers.push(() => { for (const s of open) s.destroy(); server.close(); });
        const t: SendTarget = { id: 'mute', name: 'mute', type: 'syslog', address: `tcp://127.0.0.1:${portOf(server)}`, format: 'aimeat' };
        for (let n = 0; n < QUEUE_MAX; n++) enqueue(t, event(n, 'operator', { note: 'x'.repeat(30_000) }), NODE);
        await until(() => (targetStatus('mute')?.fails ?? 0) > 0, 25_000);
        const st = targetStatus('mute')!;
        expect(st.last_error).toBe('no answer within 5 seconds');
        expect(st.queued + st.sent).toBe(QUEUE_MAX);
        expect(st.queued).toBeGreaterThan(0);
        expect(st.next_try_at).not.toBeNull();
    }, 40_000);

    it('a flood of refused requests pushes out no operator act and no incident, and a full queue is told at the first loss', async () => {
        let up = false;
        const rx = await receiver(() => (up ? 200 : 503));
        const told: string[] = [];
        closers.push(onTargetFailure(f => told.push(f.error)));
        for (let n = 0; n < QUEUE_MAX + 10; n++) enqueue(rx.target, event(n, 'refusal'), NODE);
        expect(told.filter(e => e.includes('queue is full'))).toHaveLength(1);
        enqueue(rx.target, event(90_001, 'operator'), NODE);
        enqueue(rx.target, event(90_002, 'incident'), NODE);
        expect(targetStatus(rx.target.id)).toMatchObject({ queued: QUEUE_MAX, dropped: 12 });
        up = true;
        await flushTargets([rx.target], NODE);
        expect(rx.took).toContain(90_001);
        expect(rx.took).toContain(90_002);
        expect(rx.took).toHaveLength(QUEUE_MAX);
    });
});

describe('what leaves the node', () => {
    it('an event with a very long path fits one UDP datagram in every shape', async () => {
        const got: string[] = [];
        const sock = createSocket('udp4');
        sock.on('message', m => got.push(m.toString('utf8')));
        await new Promise<void>(r => sock.bind(0, '127.0.0.1', () => r()));
        closers.push(() => sock.close());
        configureSiem({ nodeId: NODE, siemSyslog: '', siemOtlpUrl: '', siemEvents: '' });
        const formats = ['ecs', 'aimeat', 'ocsf', 'cef'] as const;
        setListedTargets(formats.map(format => ({ enabled: true, kinds: ['refusal'], send: { id: `udp-${format}`, name: format, type: 'syslog', address: `udp://127.0.0.1:${portOf(sock)}`, format } })));
        // 15 000 quotation marks, each two bytes in JSON, and a shape repeats the path.
        siemEmit('refusal', { status: 404, code: 'NOT_FOUND', path: `/${'"'.repeat(15_000)}` });
        await until(() => got.length === formats.length);
        for (const format of formats) expect(targetStatus(`udp-${format}`), format).toMatchObject({ sent: 1, dropped: 0, fails: 0 });
        // An ordinary field goes out whole.
        siemEmit('refusal', { status: 404, code: 'NOT_FOUND', path: '/v1/memory/an.ordinary.key' });
        await until(() => got.length === 2 * formats.length);
        expect(got.slice(formats.length).every(l => l.includes('/v1/memory/an.ordinary.key'))).toBe(true);
    });

    it('the finding about a failing target names the target, and holds no path and no query of its address', async () => {
        const rx = await receiver(() => 503);
        const t: SendTarget = { ...rx.target, name: 'soc-hook', address: `${rx.target.address}?key=in-the-query` };
        const signals: Array<{ target?: string; code?: string }> = [];
        closers.push(watchExportFailures(s => signals.push(s)));
        enqueue(t, event(1), NODE);
        await flushTargets([t], NODE);
        expect(signals).toEqual([expect.objectContaining({ code: 'export_failed', target: `webhook:${new URL(rx.target.address).origin} (soc-hook)` })]);
    });
});
