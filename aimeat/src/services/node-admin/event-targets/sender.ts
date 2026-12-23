/**
 * @file src/services/node-admin/event-targets/sender.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sends the node's events to one outside target and keeps what could not be sent yet.
 *   Every target the node has goes through here, whether it came from the three settings
 *   (security.siem_syslog, siem_otlp_url, siem_webhook_url) or from the operator's list of targets
 *   (store.ts): one implementation of each transport.
 *
 *   THE TRANSPORTS.
 *   - syslog over UDP (`udp://host:port`): one datagram per event. UDP confirms nothing, so nothing
 *     is queued: a send the system refuses is counted as dropped.
 *   - syslog over TCP (`tcp://host:port`): newline-framed lines on one kept connection.
 *   - syslog over TLS (`tls://host:port`, RFC 5425): each line with its length in front (RFC 6587
 *     octet counting) on one kept connection. The receiver's certificate is checked against the
 *     system's roots and its name against the host.
 *   - OTLP/HTTP logs (JSON), and an HTTPS webhook: one POST a second at most, through safeFetch with
 *     the target's own origin allowed and no redirect followed. An OTLP target sends the operator's
 *     header (Authorization by default) with its secret; a webhook signs the body with its secret.
 *
 *   THE QUEUE. TCP, TLS, OTLP and webhook targets each keep up to QUEUE_MAX events in this
 *   process's memory. A send that fails leaves its events at the head of the queue and is tried again
 *   after 5 seconds, then 30, then 2, 5 and 15 minutes, for as long as it fails; the events leave in
 *   the order they arrived. An event that arrives at a full queue is dropped and counted; an event
 *   that is no refusal, trail or gateway event takes the place of the oldest of those instead, so a
 *   flood of refused requests pushes out no operator act and no incident. A process
 *   that stops loses what its queues hold: the queue covers a receiver's pause, not the node's own.
 *
 *   A REFUSED EVENT NEVER STOPS THE QUEUE. One send carries at most BATCH_MAX events and BATCH_BYTES.
 *   A batch answered 400, 413 or 422 is halved until the refused event stands alone, and that event is
 *   dropped when the receiver takes others. A receiver that answers so to everything, answers another
 *   error or does not answer keeps the queue and the retry above.
 *
 *   NEVER IN THE WAY. enqueue() never throws and never waits; a caller of siemEmit is not slowed by
 *   a receiver that is down.
 *
 *   A target that starts to fail tells the listeners once, and once more when it takes events again;
 *   while it keeps failing they are told again at most once in ten minutes.
 * @structure SendTarget · TargetStatus · enqueue · sendNow · targetStatus · forgetTargetsExcept · quietTarget · onTargetFailure ·
 *   onTargetRecovered · flushTargets · parseSyslogAddress · endpointOf · shownAddress · QUEUE_MAX · RETRY_SECONDS
 * @version-history
 *   2026-12-23 — shownAddress: an address for a status or a log line, without its path and query
 *     (security review portion 50).
 *   2026-12-23 — Security review portion 45: a refused batch is halved and a refused event dropped, with a
 *     limit in bytes for one send (F-da3c7e17c3); a write on an open connection has the send's deadline
 *     (F-b9536b37d0); a full queue gives the place of a refusal, trail or gateway event to another kind,
 *     and the failure listeners are told at the first drop (F-f2442651ad).
 *   v1.0.3 — 2026-12-21 — An HTTP send that meets a kept-alive connection the receiver closed while
 *     idle (ECONNRESET, EPIPE, UND_ERR_SOCKET) is sent once more at once: it used to count as a failure,
 *     tell the operator, and wait five seconds for a receiver that was fine.
 *   v1.0.2 — 2026-12-19 — quietTarget: a switched-off target loses its queue and keeps its counts.
 *   v1.0.1 — 2026-12-19 — An HTTP target's error names the system's own error (ECONNREFUSED, a
 *     certificate's) and not only "fetch failed".
 *   v1.0.0 — 2026-12-19 — Initial: the transports of siem-export.ts v1.3.0 moved here, with the queue,
 *     the retry, syslog over TLS and the OTLP header (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { randomUUID } from 'node:crypto';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { connect as tcpConnect, isIP, type Socket as TcpSocket } from 'node:net';
import { hostname } from 'node:os';
import { connect as tlsConnect } from 'node:tls';
import { logger } from '../../../utils/logger.js';
import { isLinkLocalHost, safeFetch } from '../../../utils/url-validator.js';
import { signedWebhookHeaders } from '../../webhook-dispatcher.js';
import type { SiemFormat } from '../siem-formats.js';
import { otlpBody, syslogLine, webhookBody, type SiemEvent, type SiemKind } from '../siem-wire.js';

export type TargetType = 'syslog' | 'otlp' | 'webhook';

/** One target as the sender needs it: where, in which shape, and the secret in the clear. */
export interface SendTarget {
    id: string;
    name: string;
    type: TargetType;
    /** syslog: `udp://host:port`, `tcp://host:port` or `tls://host:port`. otlp and webhook: a URL. */
    address: string;
    format: SiemFormat;
    /** otlp: the value of `header`. webhook: the signing secret. */
    secret?: string;
    /** otlp: the request header that takes the secret; Authorization when absent. */
    header?: string;
    /** syslog over TLS: the PEM certificate of the receiver's own authority, in place of the system's roots. */
    ca?: string;
}

export interface TargetStatus {
    queued: number; sent: number; dropped: number;
    /** Sends in a row that failed; 0 while the target takes events. */
    fails: number;
    last_ok_at: string | null; last_error: string | null; last_error_at: string | null;
    /** When the next try is due, while the target fails. */
    next_try_at: string | null;
}

/** The most events one target's queue holds in one process. */
export const QUEUE_MAX = 2000;
/** The most events one send carries. */
const BATCH_MAX = 500;
/** The most bytes one send carries, when it carries more than one event. Collectors commonly take 1 to 5 MB. */
const BATCH_BYTES = 512 * 1024;
/** The answers that refuse a request for what it holds; every other one is about the receiver. */
const REFUSED_FOR_CONTENT: ReadonlySet<number> = new Set([400, 413, 422]);
/** Events refused one by one with none taken in between, after which the receiver counts as down. */
const REFUSED_MAX = 20;
/** The kinds that arrive in floods, from requests anyone can make. */
const HIGH_VOLUME: ReadonlySet<SiemKind> = new Set(['refusal', 'trail', 'gateway']);
/** How long an OTLP or webhook target collects before it posts. */
const HTTP_BATCH_MS = 1000;
/** The deadline of one send, the answer included. */
const SEND_MS = 5000;
/** Seconds before the next try, by how many sends in a row have failed; the last one holds from then on. */
export const RETRY_SECONDS = [5, 30, 120, 300, 900];
const TELL_AGAIN_MS = 10 * 60_000;

interface State {
    /** The target as the last event named it: a changed shape or secret holds from the next send. */
    target: SendTarget;
    /** The target's type and address when this state was made: a change of either starts a new state. */
    signature: string;
    queue: SiemEvent[];
    sent: number; dropped: number; fails: number;
    lastOkAt: string | null; lastError: string | null; lastErrorAt: string | null;
    notBefore: number; lastTold: number;
    flying: boolean;
    /** How many events at the head of the queue the send in progress carries. */
    inFlight: number;
    /** The queue filled up since the last send that worked, and the listeners were told. */
    full: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    socket: TcpSocket | null;
}

/** `first`: the target took events until now; false for a reminder that it still fails. */
export interface TargetFailure { id: string; name: string; transport: TargetType; target: string; error: string; first: boolean }
type FailureListener = (f: TargetFailure) => void;
type RecoveryListener = (f: Omit<TargetFailure, 'error' | 'first'>) => void;

// process-local: each process sends its own events and keeps its own queues, counters and connections.
const states = new Map<string, State>();
// process-local: each process tells its own listeners of its own targets.
const failureListeners = new Set<FailureListener>();
// process-local: each process tells its own listeners of its own targets.
const recoveryListeners = new Set<RecoveryListener>();
// process-local: nothing; each process opens its own datagram sockets, one per address family.
const udp: { udp4: UdpSocket | null; udp6: UdpSocket | null } = { udp4: null, udp6: null };
// process-local: the clock of retries, so a test can move it.
let clock: () => number = Date.now;

/** Be told when a target fails: when it starts to, and at most once in ten minutes while it goes on. */
export function onTargetFailure(listener: FailureListener): () => void {
    failureListeners.add(listener);
    return () => { failureListeners.delete(listener); };
}

/** Be told when a target that failed takes events again. */
export function onTargetRecovered(listener: RecoveryListener): () => void {
    recoveryListeners.add(listener);
    return () => { recoveryListeners.delete(listener); };
}

const signatureOf = (t: SendTarget): string => `${t.type}|${t.address}`;

function stateOf(t: SendTarget): State {
    const signature = signatureOf(t);
    let s = states.get(t.id);
    if (s && s.signature !== signature) { dropState(t.id); s = undefined; }
    if (!s) {
        s = newState(t);
        states.set(t.id, s);
    }
    s.target = t;
    return s;
}

function newState(t: SendTarget): State {
    return { target: t, signature: signatureOf(t), queue: [], sent: 0, dropped: 0, fails: 0, lastOkAt: null, lastError: null, lastErrorAt: null, notBefore: 0, lastTold: 0, flying: false, inFlight: 0, full: false, timer: null, socket: null };
}

function dropState(id: string): void {
    const s = states.get(id);
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    s.socket?.destroy();
    states.delete(id);
}

/**
 * A target that is switched off: what its queue held is dropped and counted, its retry and its
 * connection end, and it no longer reads as failing. Its counts of sent and dropped events stay.
 */
export function quietTarget(id: string): void {
    const s = states.get(id);
    if (!s) return;
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    s.dropped += s.queue.length;
    s.queue = [];
    s.socket?.destroy();
    s.socket = null;
    s.fails = 0; s.lastError = null; s.lastErrorAt = null; s.notBefore = 0;
}

/** Forget the state of every target that is not in `ids`: a target the operator removed. */
export function forgetTargetsExcept(ids: ReadonlySet<string>): void {
    for (const id of [...states.keys()]) if (!ids.has(id)) dropState(id);
}

/** `udp://host:port`, `tcp://host:port` or `tls://host:port`, or null. A link-local host is refused. */
export function parseSyslogAddress(raw: string): { proto: 'udp' | 'tcp' | 'tls'; host: string; port: number } | null {
    const m = /^(udp|tcp|tls):\/\/(\[[^\]]+\]|[^:/\s]+):(\d{1,5})\/?$/i.exec(raw.trim());
    if (!m) return null;
    const port = Number(m[3]);
    const host = m[2].replace(/^\[|\]$/g, '');
    if (port < 1 || port > 65535 || isLinkLocalHost(host)) return null;
    return { proto: m[1].toLowerCase() as 'udp' | 'tcp' | 'tls', host, port };
}

/** Scheme, host and port of a target's address: which receiver it is. The path and the query stay out, since they can hold a credential. */
export function endpointOf(address: string): string {
    // A syslog address has no path, and its host may be a name URL does not take: it is its own endpoint.
    if (!URL.canParse(address)) return address.toLowerCase();
    const u = new URL(address);
    return `${u.protocol}//${u.host.toLowerCase()}`;
}

/**
 * An address as a status or a log line shows it: its endpoint, and `/…` when a path or a query follows,
 * so the reader sees that there is more than the host. A syslog address is shown whole: it has neither.
 */
export function shownAddress(address: string): string {
    if (!URL.canParse(address)) return address;
    const u = new URL(address);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return address;
    return endpointOf(address) + (u.pathname.length > 1 || u.search || u.hash || u.username || u.password ? '/…' : '');
}

/** A short text of what went wrong, with nothing of the secret in it. */
function errorText(e: unknown, secret?: string): string {
    const err = e as { code?: string; message?: string; name?: string; cause?: { code?: string; message?: string } };
    // fetch says only "fetch failed" and keeps the system's own error (ECONNREFUSED, ENOTFOUND, a certificate's) in `cause`.
    const own = err?.code ?? err?.cause?.code ?? (err?.message === 'fetch failed' ? err?.cause?.message : undefined) ?? err?.message ?? e;
    let text = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? `no answer within ${SEND_MS / 1000} seconds` : String(own);
    if (secret) text = text.split(secret).join('[hidden]');
    // Control characters out: the text goes into a log line, a notification and an event.
    return Array.from(text, c => (c.charCodeAt(0) < 32 ? ' ' : c)).join('').slice(0, 300);
}

function recordFailure(t: SendTarget, s: State, error: string): void {
    const now = clock();
    const first = s.fails === 0;
    s.fails++;
    s.lastError = error;
    s.lastErrorAt = new Date(now).toISOString();
    s.notBefore = now + RETRY_SECONDS[Math.min(s.fails, RETRY_SECONDS.length) - 1] * 1000;
    if (first) logger.warn('siem: a target stopped taking events; they wait in its queue and the send is tried again', { target: t.name, type: t.type, error });
    if (!first && now - s.lastTold < TELL_AGAIN_MS) return;
    s.lastTold = now;
    tellFailure(t, error, first);
}

function tellFailure(t: SendTarget, error: string, first: boolean): void {
    for (const l of failureListeners) {
        try { l({ id: t.id, name: t.name, transport: t.type, target: t.address, error, first }); } catch (err) { logger.warn('siem: a failure listener threw', { error: String(err) }); }
    }
}

function recordOk(t: SendTarget, s: State, count: number): void {
    const failing = s.fails > 0;
    s.sent += count;
    s.fails = 0;
    s.full = false;
    s.notBefore = 0;
    s.lastOkAt = new Date(clock()).toISOString();
    if (!failing) return;
    logger.info('siem: a target takes events again', { target: t.name, type: t.type });
    for (const l of recoveryListeners) {
        try { l({ id: t.id, name: t.name, transport: t.type, target: t.address }); } catch (err) { logger.warn('siem: a recovery listener threw', { error: String(err) }); }
    }
}

// ── syslog ──

function sendUdp(t: SendTarget, s: State, host: string, port: number, e: SiemEvent): void {
    const family = host.includes(':') ? 'udp6' : 'udp4';
    let socket = udp[family];
    if (!socket) {
        socket = createSocket(family);
        socket.on('error', err => logger.warn('siem: the syslog datagram socket failed', { error: String(err) }));
        socket.unref();
        udp[family] = socket;
    }
    const line = Buffer.from(syslogLine(e, hostname(), t.format), 'utf8');
    socket.send(line, port, host, err => {
        if (err) { s.dropped++; recordFailure(t, s, errorText(err)); } else recordOk(t, s, 1);
    });
}

/** The connection of a TCP or TLS target, opened when there is none. */
function connectionOf(s: State, proto: 'tcp' | 'tls', host: string, port: number, ca?: string): Promise<TcpSocket> {
    if (s.socket && !s.socket.destroyed && s.socket.writable) return Promise.resolve(s.socket);
    return new Promise<TcpSocket>((resolve, reject) => {
        let settled = false;
        // A server name is a host name, never an address (RFC 6066); the certificate is checked either way.
        const socket: TcpSocket = proto === 'tls'
            ? tlsConnect({ host, port, ...(isIP(host) ? {} : { servername: host }), ...(ca ? { ca } : {}) })
            : tcpConnect({ host, port });
        const timer = setTimeout(() => fail(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), SEND_MS);
        function fail(err: Error): void {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            reject(err);
        }
        socket.once(proto === 'tls' ? 'secureConnect' : 'connect', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.setKeepAlive(true);
            socket.unref();
            s.socket = socket;
            resolve(socket);
        });
        // After the connection is made, an error or a close only forgets the socket: the next send opens a new one.
        socket.on('error', err => { if (s.socket === socket) s.socket = null; fail(err); });
        socket.on('close', () => { if (s.socket === socket) s.socket = null; });
    });
}

/** The bytes of a batch on a stream. TLS: each line with its length in front (RFC 5425). TCP: newline-framed, as a syslog receiver reads it. */
function streamBody(t: SendTarget, proto: 'tcp' | 'tls', events: SiemEvent[]): Buffer {
    const lines = events.map(e => Buffer.from(syslogLine(e, hostname(), t.format), 'utf8'));
    return proto === 'tls'
        ? Buffer.concat(lines.flatMap(l => [Buffer.from(`${l.length} `, 'ascii'), l]))
        : Buffer.concat(lines.flatMap(l => [l, Buffer.from('\n', 'ascii')]));
}

async function sendStream(t: SendTarget, s: State, proto: 'tcp' | 'tls', host: string, port: number, data: Buffer): Promise<void> {
    const socket = await connectionOf(s, proto, host, port, t.ca);
    await new Promise<void>((resolve, reject) => {
        // The write answers when the data has left this process, which a receiver that reads nothing never
        // lets happen (F-b9536b37d0). The connection is closed then, and the next try opens a new one.
        const timer = setTimeout(() => {
            reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
            socket.destroy();
        }, SEND_MS);
        socket.write(data, err => { clearTimeout(timer); if (err) { socket.destroy(); reject(err); } else resolve(); });
    });
}

// ── OTLP and webhook ──

/** The error of a pooled connection the receiver had closed: reset, or closed under the request. */
function isStaleConnection(e: unknown): boolean {
    const err = e as { code?: string; cause?: { code?: string } };
    const code = err?.code ?? err?.cause?.code;
    return code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET';
}

/** An answer that is not a success, with its status, so pump() can tell a refused batch from a receiver in trouble. */
class HttpError extends Error {
    constructor(public status: number) { super(`HTTP ${status}`); }
}

async function sendHttp(t: SendTarget, data: Buffer): Promise<void> {
    const origin = new URL(t.address).origin;
    const body = data.toString('utf8');
    let headers: Record<string, string>;
    if (t.type === 'otlp') {
        headers = { 'Content-Type': 'application/json', ...(t.secret ? { [t.header || 'Authorization']: t.secret } : {}) };
    } else {
        // Unsigned when no secret is set: the receiver then trusts the TLS address alone.
        headers = t.secret
            ? signedWebhookHeaders('security.events', t.secret, body, randomUUID())
            : { 'Content-Type': 'application/json', 'X-AIMEAT-Event': 'security.events', 'X-AIMEAT-Delivery': randomUUID() };
    }
    // The operator named this receiver; it is often on the organisation's own network, which the
    // SSRF rule refuses for every address nobody named. A redirect is not followed, so the secret
    // never reaches another server.
    const post = () => safeFetch(t.address, { method: 'POST', headers, body, allowOrigins: [origin], maxRedirects: 0, signal: AbortSignal.timeout(SEND_MS) });
    let res: Response;
    try {
        res = await post();
    } catch (err) {
        if (!isStaleConnection(err)) throw err;
        // A kept-alive connection the receiver closed while idle: the request never reached it. Sent
        // again at once on a new connection, with the same delivery id, so the target does not read as failing.
        res = await post();
    }
    // The answer's body is never read: only whether the receiver took the batch.
    await res.body?.cancel().catch((err: unknown) => { logger.debug('siem: an answer body could not be dropped', { error: String(err) }); });
    if (!res.ok) throw new HttpError(res.status);
}

/** A batch as the target's transport carries it. */
function wireOf(t: SendTarget, events: SiemEvent[], node: string): Buffer {
    if (t.type === 'otlp') return Buffer.from(JSON.stringify(otlpBody(events, node, t.format)), 'utf8');
    if (t.type === 'webhook') return Buffer.from(webhookBody(events, node, t.format), 'utf8');
    return streamBody(t, parseSyslogAddress(t.address)?.proto === 'tls' ? 'tls' : 'tcp', events);
}

async function sendBody(t: SendTarget, s: State, body: Buffer): Promise<void> {
    if (t.type !== 'syslog') return sendHttp(t, body);
    const a = parseSyslogAddress(t.address);
    if (!a || a.proto === 'udp') throw new Error('not a tcp:// or tls:// address');
    return sendStream(t, s, a.proto, a.host, a.port, body);
}

// ── the queue ──

function schedule(s: State, node: string, ms: number): void {
    if (s.timer) return;
    s.timer = setTimeout(() => { s.timer = null; void pump(s, node); }, Math.max(0, ms));
    s.timer.unref?.();
}

/** The first events of the queue that fit one send: at most `most`, halved until the body is under BATCH_BYTES. */
function nextBatch(t: SendTarget, queue: readonly SiemEvent[], most: number, node: string): { count: number; body: Buffer } {
    let count = Math.min(most, queue.length);
    let body = wireOf(t, queue.slice(0, count), node);
    while (count > 1 && body.length > BATCH_BYTES) {
        count = Math.ceil(count / 2);
        body = wireOf(t, queue.slice(0, count), node);
    }
    return { count, body };
}

/**
 * Send what waits, batch by batch, until nothing waits or a send fails.
 *
 * A batch the receiver refuses for what it holds (REFUSED_FOR_CONTENT) is halved. An event refused
 * alone is dropped and counted when the receiver took another event just before or takes one after it;
 * when it takes nothing, the receiver is what is wrong, and every event is kept as for a receiver that
 * is down. The refused ones then go last, so they never stand before the others.
 */
async function pump(s: State, node: string): Promise<void> {
    if (s.flying || states.get(s.target.id) !== s) return;
    const wait = s.notBefore - clock();
    if (wait > 0) { schedule(s, node, wait); return; }
    s.flying = true;
    // quietTarget gives the state a new, empty queue: what this run holds of the old one is gone then.
    const queue = s.queue;
    const refused: SiemEvent[] = [];
    let most = BATCH_MAX;
    let takes = s.fails === 0 && s.lastOkAt !== null;
    const fail = (t: SendTarget, error: string): void => {
        queue.push(...refused);
        recordFailure(t, s, error);
        schedule(s, node, s.notBefore - clock());
    };
    const drop = (t: SendTarget, n: number): void => {
        s.dropped += n;
        logger.warn('siem: a target refused an event and takes others; the event is dropped', { target: t.name, type: t.type, events: n });
    };
    try {
        while (queue.length && s.queue === queue && states.get(s.target.id) === s) {
            const t = s.target;
            const { count, body } = nextBatch(t, queue, most, node);
            s.inFlight = count;
            try {
                await sendBody(t, s, body);
            } catch (err) {
                if (s.queue !== queue) return;
                const error = errorText(err, t.secret);
                if (!(err instanceof HttpError) || !REFUSED_FOR_CONTENT.has(err.status)) { fail(t, error); return; }
                if (count > 1) { most = Math.ceil(count / 2); continue; }
                const [one] = queue.splice(0, 1);
                if (takes) { takes = false; drop(t, 1); continue; }
                refused.push(one);
                if (refused.length >= REFUSED_MAX || !queue.length) { fail(t, error); return; }
                continue;
            }
            // Only enqueue() changes the queue meanwhile: at its tail, and past the events in flight.
            if (s.queue === queue) queue.splice(0, count);
            recordOk(t, s, count);
            if (refused.length) drop(t, refused.splice(0).length);
            takes = true;
            most = Math.min(most * 2, BATCH_MAX);
        }
    } finally {
        s.flying = false;
        s.inFlight = 0;
        // The target was switched off and on again during the send: the new queue starts its own run.
        if (s.queue !== queue && s.queue.length) schedule(s, node, 0);
    }
}

/**
 * Take a place in a full queue for `e`: the oldest refusal, trail or gateway event that is not being
 * sent now leaves for an event of another kind, so a flood of refused requests pushes out no operator
 * act and no incident. False when there is no such event, and `e` is what is dropped.
 */
function makeRoom(s: State, e: SiemEvent): boolean {
    if (HIGH_VOLUME.has(e.kind)) return false;
    const at = s.queue.findIndex((q, i) => i >= s.inFlight && HIGH_VOLUME.has(q.kind));
    if (at < 0) return false;
    s.queue.splice(at, 1);
    return true;
}

/**
 * Hand one event to a target. Never throws, never waits. A UDP target sends at once; every other
 * target queues the event and sends in the background.
 */
export function enqueue(t: SendTarget, e: SiemEvent, node: string): void {
    try {
        const s = stateOf(t);
        if (t.type === 'syslog') {
            const a = parseSyslogAddress(t.address);
            if (!a) { s.dropped++; if (!s.lastError) recordFailure(t, s, 'the address is not udp://host:port, tcp://host:port or tls://host:port'); return; }
            if (a.proto === 'udp') { sendUdp(t, s, a.host, a.port, e); return; }
        }
        if (s.queue.length >= QUEUE_MAX) {
            s.dropped++;
            if (!s.full) { s.full = true; tellFailure(t, `the queue is full (${QUEUE_MAX} events) and events are dropped`, false); }
            if (!makeRoom(s, e)) return;
        }
        s.queue.push(e);
        // A stream sends as soon as it can; an HTTP target collects for a second, so a burst is one request.
        schedule(s, node, t.type === 'syslog' ? 0 : HTTP_BATCH_MS);
    } catch (err) {
        logger.warn('siem: an event could not be handed to a target', { target: t.name, error: String(err) });
    }
}

/**
 * Send one event now, apart from the queue, and answer how it went. `confirmed` is false for UDP,
 * which gives no answer: the datagram left, and whether it arrived is not known here.
 */
export async function sendNow(t: SendTarget, e: SiemEvent, node: string): Promise<{ ok: boolean; confirmed: boolean; error?: string }> {
    try {
        if (t.type === 'syslog') {
            const a = parseSyslogAddress(t.address);
            if (!a) return { ok: false, confirmed: false, error: 'the address is not udp://host:port, tcp://host:port or tls://host:port' };
            if (a.proto === 'udp') {
                const socket = createSocket(a.host.includes(':') ? 'udp6' : 'udp4');
                try {
                    await new Promise<void>((resolve, reject) => socket.send(Buffer.from(syslogLine(e, hostname(), t.format), 'utf8'), a.port, a.host, err => err ? reject(err) : resolve()));
                } finally { socket.close(); }
                return { ok: true, confirmed: false };
            }
            // A connection of its own, so a test never shares the queue's connection.
            const probe = newState(t);
            try { await sendStream(t, probe, a.proto, a.host, a.port, wireOf(t, [e], node)); } finally { probe.socket?.end(); }
            return { ok: true, confirmed: true };
        }
        await sendHttp(t, wireOf(t, [e], node));
        return { ok: true, confirmed: true };
    } catch (err) {
        return { ok: false, confirmed: false, error: errorText(err, t.secret) };
    }
}

/** What one target has done in this process; null when it has handled no event here yet. */
export function targetStatus(id: string): TargetStatus | null {
    const s = states.get(id);
    if (!s) return null;
    return {
        queued: s.queue.length, sent: s.sent, dropped: s.dropped, fails: s.fails,
        last_ok_at: s.lastOkAt, last_error: s.fails > 0 ? s.lastError : null, last_error_at: s.lastErrorAt,
        next_try_at: s.fails > 0 && s.queue.length ? new Date(s.notBefore).toISOString() : null,
    };
}

/** Send what every queue holds now, whatever its wait (a test, and a stopping node). */
export async function flushTargets(targets: readonly SendTarget[], node: string): Promise<void> {
    await Promise.all(targets.map(async t => {
        const s = states.get(t.id);
        if (!s) return;
        if (s.timer) { clearTimeout(s.timer); s.timer = null; }
        s.notBefore = 0;
        s.target = t;
        await pump(s, node);
    }));
}

/** Test seam: forget every target's state, and set the clock of retries. */
export function resetSenderForTest(now?: () => number): void {
    forgetTargetsExcept(new Set());
    clock = now ?? Date.now;
}
