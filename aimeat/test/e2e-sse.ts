/**
 * @file e2e-sse.ts
 * @description E2E for the SSE live-update stream (/v1/events). Self-spawns a server with the
 *   app origin enabled so a real app-grant token can be minted, and verifies the three things
 *   that were wrong:
 *     1. The stream OPENS immediately. It used to send nothing until the 30s keepalive, which is
 *        indistinguishable from a hung connection (and reads as "SSE is broken" to anyone
 *        debugging an app).
 *     2. Change domains are SCOPE-GATED for a restricted principal: an app grant holding only
 *        memory scopes is told about `memory` but never about `organisms`.
 *     3. An app-grant stream does NOT mark the owner present. Only a real owner session may.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-sse.ts
 * @version-history
 *   2027-01-02 — Phase 8: an extension stored as `<installer>/<name>` sends `ext:<installer>/<name>`.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-15 — Phase 10: an agent holding '*' without secrets:share does not hear a secret-shares
 *     change, an agent holding the word and the owner do, and the '*' agent still hears memory
 *     (F-9e539bd7bc). The agents connect through test/helpers/agent-device.ts.
 *   v1.6.0 — 2026-12-11 — Phase 9: a visitor's ticket may follow public workspaces; the stream hears a
 *     published record of a space the share opens to anyone and its delete, and no draft, no closed space, no share
 *     behind a password, and nothing on a ticket that names no workspace.
 *   2026-11-15 — Audit M016: the :open comment must arrive within 1 s, inside a 5 s wait.
 *   v1.5.0 — 2026-11-09 — Phase 8: an extension's ctx.changed sends its own domain to named owners,
 *     to principals holding ext:invoke, and to nobody else.
 *   v1.4.0 — 2026-10-25 — Phase 1: the 15 s keepalive is `event: alive`, which the shared-stream
 *     failover in public/lib/live-updates.js listens for.
 *   v1.3.0 — 2026-10-18 — Phase 7: a change in one workspace is that workspace's own domain, told to
 *     the organism's members and to nobody else.
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 — 2026-10-11 — Phase 6: one owner's private record and file are not another owner's
 *     event, a public record still is, and so is the write that takes it private. The last test
 *     of v1.0.0 measured the leak and left it; this closes it.
 *   v1.1.0 — 2026-10-11 — A memory delete reaches the stream as `memory`, which the live library's
 *     description now states and used to deny.
 *   v1.0.0 — 2026-07-25 — Initial, with the SSE open-immediately fix + scope gate.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { assert, finish, test } from './helpers/harness.js';

const PORT = process.env.E2E_SSE_PORT ?? '28268';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-sse.db');

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    const setCookie = res.headers.get('set-cookie') ?? '';
    const rt = /aimeat_rt=([^;]+)/.exec(setCookie)?.[1] ?? null;
    return { status: res.status, body, rt };
}

function cleanupDb() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(String(PORT), { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the SSE node' });
}

async function register(username: string): Promise<{ rt: string; token: string }> {
    const pw = 'SsePw#2026';
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: pw }) });
    assert(reg.status === 201, `register ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password: pw }) });
    assert(login.status === 200 && !!login.rt, `login ${username}: ${login.status}`);
    return { rt: login.rt!, token: login.body.data.token };
}

/** Mint an app-grant token for the owner's OWN app with an exact scope (the silent bridge). */
async function appToken(origin: string, scope: string, cookie: string): Promise<string> {
    const res = await fetch(
        `${BASE}/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(scope)}`,
        { headers: { Cookie: `aimeat_rt=${encodeURIComponent(cookie)}` } });
    const body = await res.json() as any;
    const d = body.data;
    assert(!!d && d.ok === true && !!d.access_token, `app token for ${scope}: ${JSON.stringify(d)}`);
    return d.access_token as string;
}

/** An agent of `owner` connected by device authorization with exactly `scopes`; its access token. */
async function deviceAgent(owner: string, ownerToken: string, scopes: string[]): Promise<string> {
    const name = `ssebot${Math.random().toString(36).slice(2, 8)}`;
    return (await connectAgentByDevice(BASE, { owner, ownerToken, name, scopes })).token;
}

/** An open SSE stream we can read incrementally and close deterministically. */
interface Stream {
    text(): string;
    /** Resolves once `pred` matches the accumulated text, or rejects after `ms`. */
    waitFor(pred: (t: string) => boolean, ms: number, what: string): Promise<number>;
    close(): void;
    openedAfterMs: number;
}

async function openStream(token: string): Promise<Stream> {
    const t = await json('/v1/events/ticket', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    assert(t.status === 200 && !!t.body.data.ticket, `ticket: ${t.status} ${JSON.stringify(t.body)}`);
    return streamOf(t.body.data.ticket as string);
}

/** A stream opened without an account, on a visitor's ticket with the given body. */
async function openVisitorStream(body: Record<string, unknown>): Promise<Stream> {
    const t = await json('/v1/events/visitor-ticket', { method: 'POST', body: JSON.stringify(body) });
    assert(t.status === 200 && !!t.body.data.ticket, `visitor ticket: ${t.status} ${JSON.stringify(t.body)}`);
    return streamOf(t.body.data.ticket as string);
}

async function streamOf(ticket: string): Promise<Stream> {
    const t = { body: { data: { ticket } } };
    const ctrl = new AbortController();
    const started = Date.now();
    const res = await fetch(`${BASE}/v1/events?ticket=${t.body.data.ticket}`, { signal: ctrl.signal });
    assert(res.status === 200, `stream status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').includes('text/event-stream'), 'content-type must be text/event-stream');

    let buf = '';
    let openedAfterMs = -1;
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    (async () => {
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) {
                    buf += dec.decode(value, { stream: true });
                    if (openedAfterMs < 0) openedAfterMs = Date.now() - started;
                }
            }
        } catch { /* aborted on close() */ }
    })();

    const stream: Stream = {
        text: () => buf,
        get openedAfterMs() { return openedAfterMs; },
        async waitFor(pred, ms, what) {
            const deadline = Date.now() + ms;
            while (Date.now() < deadline) {
                if (pred(buf)) return Date.now() - started;
                await new Promise(r => setTimeout(r, 50));
            }
            throw new Error(`timed out after ${ms}ms waiting for ${what}; got: ${JSON.stringify(buf.slice(0, 200))}`);
        },
        close() { ctrl.abort(); },
    };
    return stream;
}

/** The domains delivered so far, flattened from every `data:` frame. */
function domainsSeen(text: string): string[] {
    const out: string[] = [];
    for (const line of text.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try {
            const parsed = JSON.parse(line.slice(6));
            if (Array.isArray(parsed.domains)) out.push(...parsed.domains);
        } catch { /* partial frame */ }
    }
    return out;
}

async function main() {
    const server = await startServer();
    try {
        const user = `sseu${Date.now() % 100000}`;
        console.log('\n=== SSE live-update stream E2E ===\n');
        console.log('Phase 0: Setup (owner + own app on its own subdomain)');
        const A = await register(user);
        const pub = await json('/v1/apps', {
            method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
            body: JSON.stringify({
                filename: 'sse-app.html', content: b64('<!DOCTYPE html><html><body>a</body></html>'),
                name: 'sse-app', description: 'd', category: 'utility',
            }),
        });
        assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
        const sub = await json('/v1/admin/subdomains', {
            method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
            body: JSON.stringify({ subdomain: 'ssea', kind: 'app', target: `${user}/sse-app.html` }),
        });
        assert(sub.status === 201, `assign subdomain: ${sub.status} ${JSON.stringify(sub.body)}`);
        const ORIGIN = `https://ssea.${APP_HOST}`;

        console.log('\nPhase 1: The stream opens immediately');
        let owner: Stream | null = null;
        await test('owner stream sends its first bytes in well under a second', async () => {
            owner = await openStream(A.token);
            // The window is wider than the bound, so a slow :open fails on the bound with its time.
            const at = await owner.waitFor(t => t.includes(':open'), 5_000, 'the :open comment');
            assert(at < 1_000, `first bytes took ${at}ms`);
            assert(owner.text().includes('retry:'), 'a retry hint must be sent so the browser knows the backoff');
        });

        // The tab holding a browser's shared stream relays this keepalive to the other tabs, and a tab
        // that stops hearing it takes the stream over (public/lib/live-updates.js). A comment line is
        // invisible to the page, so it has to be a named event.
        await test('the 15 s keepalive is an "alive" event the page can see', async () => {
            assert(!!owner, 'owner stream open');
            await owner!.waitFor(t => t.includes('event: alive\ndata: {}\n\n'), 18_000, 'the alive event');
            assert(!owner!.text().includes(':keepalive'), 'the keepalive is no longer a comment line');
        });

        console.log('\nPhase 2: The owner sees their own changes');
        await test('a memory write is reported as the "memory" domain', async () => {
            assert(!!owner, 'owner stream open');
            const w = await json('/v1/memory', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ key: 'sse.probe.owner', value: { at: 1 }, visibility: 'private' }),
            });
            assert(w.status === 201, `memory write: ${w.status}`);
            await owner!.waitFor(t => domainsSeen(t).includes('memory'), 6_000, 'the memory domain');
        });

        // The live library's description said "Deletes do not emit a change event" until 2026-10-11.
        // It says now that a delete emits its domain as a write does, and this holds it to that for
        // the record an app deletes most. The stream coalesces for a second, so the write's frame is
        // let through first and the delete has to produce a frame of its own.
        await test('a memory delete is reported as the "memory" domain too', async () => {
            assert(!!owner, 'owner stream open');
            await new Promise(r => setTimeout(r, 2_500));
            const before = domainsSeen(owner!.text()).filter(d => d === 'memory').length;
            const d = await json('/v1/memory/sse.probe.owner', { method: 'DELETE', headers: { Authorization: `Bearer ${A.token}` } });
            assert(d.status === 200, `memory delete: ${d.status} ${JSON.stringify(d.body)}`);
            await owner!.waitFor(t => domainsSeen(t).filter(x => x === 'memory').length > before, 6_000, 'a memory frame after the delete');
        });

        console.log('\nPhase 3: Scope gate — an app grant is told only what its scopes cover');
        let app: Stream | null = null;
        await test('app-grant stream (memory scopes only) opens', async () => {
            const tok = await appToken(ORIGIN, 'memory:read memory:write', A.rt);
            app = await openStream(tok);
            await app.waitFor(t => t.includes(':open'), 3_000, 'the :open comment');
        });
        await test('an organism change reaches the OWNER stream but never the app stream', async () => {
            assert(!!owner && !!app, 'both streams open');
            const org = await json('/v1/organisms', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ name: 'SSE Gate Org', description: 'd', type: 'project', visibility: 'private' }),
            });
            assert(org.status === 201, `organism create: ${org.status} ${JSON.stringify(org.body)}`);
            // The owner is entitled to it, so this also proves the event really fired.
            await owner!.waitFor(t => domainsSeen(t).includes('organisms'), 6_000, 'organisms on the owner stream');
            assert(!domainsSeen(app!.text()).includes('organisms'),
                `app stream must not see organisms without organism:read; saw ${JSON.stringify(domainsSeen(app!.text()))}`);
        });
        await test('the app stream is alive and still gets the domain it IS scoped for', async () => {
            // Proves the gate is selective rather than the stream simply being dead.
            const w = await json('/v1/memory', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ key: 'sse.probe.app', value: { at: 2 }, visibility: 'private' }),
            });
            assert(w.status === 201, `memory write: ${w.status}`);
            await app!.waitFor(t => domainsSeen(t).includes('memory'), 6_000, 'memory on the app stream');
            assert(!domainsSeen(app!.text()).includes('organisms'), 'organisms must still be absent');
        });
        await test('a new realtime room reaches an app holding social:read as "realtime-rooms", and not the memory-only one', async () => {
            // A lobby (Band Jam) re-reads the public room list on this domain instead of waiting for Refresh.
            const tok = await appToken(ORIGIN, 'social:read social:write', A.rt);
            const lobby = await openStream(tok);
            try {
                await lobby.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on the lobby stream');
                const room = await json('/v1/realtime/rooms', {
                    method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                    body: JSON.stringify({ app_type: 'sse-lobby', name: 'SSE lobby room', is_public: true }),
                });
                assert(room.status === 201, `room create: ${room.status} ${JSON.stringify(room.body)}`);
                await lobby.waitFor(t => domainsSeen(t).includes('realtime-rooms'), 6_000, 'realtime-rooms on the lobby stream');
                assert(!domainsSeen(app!.text()).includes('realtime-rooms'), 'the memory-only app stream must not hear the room list');
                assert(!domainsSeen(lobby.text()).includes('realtime'), 'the infra domain "realtime" must stay hidden from apps');
            } finally { lobby.close(); }
        });

        console.log('\nPhase 4: An app may not speak for the human');
        await test('with only the app stream open, the owner is not marked available', async () => {
            owner!.close();                                  // the human closes their portal
            await new Promise(r => setTimeout(r, 500));
            const me = await json('/v1/presence/me', { headers: { Authorization: `Bearer ${A.token}` } });
            assert(me.status === 200, `presence/me: ${me.status}`);
            const status = me.body.data?.status ?? me.body.data?.presence?.status;
            assert(status !== 'available',
                `an app-grant stream must not hold the owner available; presence/me says ${JSON.stringify(status)}`);
        });
        await test('a real owner stream still marks them available', async () => {
            const again = await openStream(A.token);
            await again.waitFor(t => t.includes(':open'), 3_000, 'the :open comment');
            await new Promise(r => setTimeout(r, 400));
            const me = await json('/v1/presence/me', { headers: { Authorization: `Bearer ${A.token}` } });
            const status = me.body.data?.status ?? me.body.data?.presence?.status;
            assert(status === 'available', `owner stream should mark available, got ${JSON.stringify(status)}`);
            again.close();
        });

        console.log('\nPhase 5: The ticket is a bearer credential in a query string');
        // It is minted single-use with a thirty-second life, and openStream() only ever consumes a
        // fresh, valid one. Delete `tickets.delete(ticketId)` (single-use consumption) or the expiry
        // test in routes/sse.ts and all seven tests stay green while a ticket leaked through a Referer
        // header, browser history or a proxy log becomes a permanently replayable read of the owner's
        // live event stream.
        const openRaw = async (query: string): Promise<number> => {
            const ctrl = new AbortController();
            const res = await fetch(`${BASE}/v1/events${query}`, { signal: ctrl.signal });
            ctrl.abort();
            return res.status;
        };

        await test('no ticket, and a ticket nobody minted, are both refused', async () => {
            const none = await openRaw('');
            assert(none === 400, `a stream opened with no ticket: ${none}`);
            const bogus = await openRaw(`?ticket=${'a'.repeat(64)}`);
            assert(bogus === 401, `a stream opened with an invented ticket: ${bogus}`);
        });

        await test('a ticket is SINGLE USE — the second attempt is refused', async () => {
            const t = await json('/v1/events/ticket', { method: 'POST', headers: { Authorization: `Bearer ${A.token}` } });
            assert(t.status === 200 && !!t.body.data.ticket, `ticket: ${t.status}`);
            const first = await openRaw(`?ticket=${t.body.data.ticket}`);
            assert(first === 200, `the fresh ticket must open the stream: ${first}`);
            const replay = await openRaw(`?ticket=${t.body.data.ticket}`);
            assert(replay === 401, `the same ticket opened the stream twice: ${replay}`);
        });

        const B = await register(`${user}b`);
        await test('a second owner opens THEIR OWN stream with THEIR OWN ticket', async () => {
            // The credential half of the question. The other half is Phase 6.
            const t = await json('/v1/events/ticket', { method: 'POST', headers: { Authorization: `Bearer ${B.token}` } });
            assert(t.status === 200, `B ticket: ${t.status}`);
            const own = await openRaw(`?ticket=${t.body.data.ticket}`);
            assert(own === 200, `B could not open their own stream: ${own}`);
        });

        console.log('\nPhase 6: One owner\'s private records are nobody else\'s event');
        // Until 2026-10-11 every `memory` and `files` change was sent with no owner, so routes/sse.ts
        // forwarded it to every open stream: one frame on B's stream for each write by A, measured
        // here by the session that wrote this suite's v1.0.0 and left for the developer to decide.
        // The payload is a domain name only, and the name plus its timing is still something B was
        // never entitled to: that A, or an agent of A's, is writing right now. Decided 2026-10-11:
        // a record only its owner reads is told to that owner's streams (event-bus.ts
        // emitRecordChange). A record other people read stays a global event, and so does a write
        // that takes a record away from them.
        const authA = { Authorization: `Bearer ${A.token}` };
        const count = (s: Stream, domain: string) => domainsSeen(s.text()).filter(d => d === domain).length;
        // The stream coalesces for a second: a frame is waited for with waitFor, and an absence is
        // only asserted after the window has had time to flush.
        const SETTLE_MS = 2_500;
        // PUT asks for the version it replaces.
        const versionOf = async (key: string): Promise<number> => {
            const g = await json(`/v1/memory/${key}`, { headers: authA });
            assert(g.status === 200 && typeof g.body.data?.version === 'number', `read ${key}: ${g.status} ${JSON.stringify(g.body).slice(0, 200)}`);
            return g.body.data.version;
        };
        const settle = () => new Promise(r => setTimeout(r, SETTLE_MS));
        let other: Stream | null = null;
        let mine: Stream | null = null;

        await test('B\'s stream stays silent through A\'s private write, update, patch and delete', async () => {
            other = await openStream(B.token);
            mine = await openStream(A.token);
            await other.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on B');
            await mine.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on A');
            await settle();
            const before = count(other, 'memory');
            const mineBefore = count(mine, 'memory');

            const w = await json('/v1/memory', { method: 'POST', headers: authA, body: JSON.stringify({ key: 'sse.private.a', value: { n: 1 }, visibility: 'private' }) });
            assert(w.status === 201, `private write: ${w.status}`);
            const u = await json('/v1/memory/sse.private.a', { method: 'PUT', headers: authA, body: JSON.stringify({ value: { n: 2 }, version: await versionOf('sse.private.a') }) });
            assert(u.status === 200, `private update: ${u.status} ${JSON.stringify(u.body)}`);
            const p = await json('/v1/memory/sse.private.a', { method: 'PATCH', headers: authA, body: JSON.stringify({ patch: { m: 3 } }) });
            assert(p.status === 200, `private patch: ${p.status} ${JSON.stringify(p.body)}`);
            const d = await json('/v1/memory/sse.private.a', { method: 'DELETE', headers: authA });
            assert(d.status === 200, `private delete: ${d.status}`);

            // A hears their own record change, which also proves the four writes emitted at all.
            await mine.waitFor(t => domainsSeen(t).filter(x => x === 'memory').length > mineBefore, 6_000, 'memory on A\'s own stream');
            await settle();
            assert(count(other, 'memory') === before,
                `B heard ${count(other, 'memory') - before} memory frame(s) for A's private record; frames: ${JSON.stringify(domainsSeen(other.text()))}`);
        });

        await test('B\'s stream stays silent through A\'s private file upload and delete', async () => {
            assert(!!other && !!mine, 'both streams open');
            const before = { memory: count(other!, 'memory'), files: count(other!, 'files') };
            const mineBefore = count(mine!, 'files');
            const up = await json('/v1/storage', { method: 'POST', headers: authA, body: JSON.stringify({ key: 'sse/private.txt', data: b64('hello'), mime_type: 'text/plain', visibility: 'private' }) });
            assert(up.status === 201, `private upload: ${up.status} ${JSON.stringify(up.body)}`);
            const del = await json('/v1/storage/sse/private.txt', { method: 'DELETE', headers: authA });
            assert(del.status === 200, `private file delete: ${del.status} ${JSON.stringify(del.body)}`);
            await mine!.waitFor(t => domainsSeen(t).filter(x => x === 'files').length > mineBefore, 6_000, 'files on A\'s own stream');
            await settle();
            assert(count(other!, 'files') === before.files && count(other!, 'memory') === before.memory,
                `B heard A's private file: ${JSON.stringify(domainsSeen(other!.text()))}`);
        });

        await test('a PUBLIC record of A\'s still reaches B, because B may read it', async () => {
            assert(!!other, 'B stream open');
            const before = count(other!, 'memory');
            const w = await json('/v1/memory', { method: 'POST', headers: authA, body: JSON.stringify({ key: 'sse.public.a', value: { n: 1 }, visibility: 'public' }) });
            assert(w.status === 201, `public write: ${w.status}`);
            await other!.waitFor(t => domainsSeen(t).filter(x => x === 'memory').length > before, 6_000, 'memory on B for A\'s public record');
        });

        await test('taking that record private is told to B once more, and after that it is silent', async () => {
            assert(!!other, 'B stream open');
            await settle();
            const before = count(other!, 'memory');
            const u = await json('/v1/memory/sse.public.a', { method: 'PUT', headers: authA, body: JSON.stringify({ value: { n: 2 }, visibility: 'private', version: await versionOf('sse.public.a') }) });
            assert(u.status === 200, `public to private: ${u.status} ${JSON.stringify(u.body)}`);
            await other!.waitFor(t => domainsSeen(t).filter(x => x === 'memory').length > before, 6_000, 'memory on B when the record left public');
            await settle();
            const after = count(other!, 'memory');
            const again = await json('/v1/memory/sse.public.a', { method: 'PUT', headers: authA, body: JSON.stringify({ value: { n: 3 }, version: await versionOf('sse.public.a') }) });
            assert(again.status === 200, `private update: ${again.status}`);
            await settle();
            assert(count(other!, 'memory') === after, `B heard a write to a record that is private now: ${JSON.stringify(domainsSeen(other!.text()))}`);
        });

        console.log('\nPhase 7: A workspace\'s own domain, told to the organism\'s members only');
        // Until 2026-10-18 a page showing one workspace had only `memory` and `organisms` to listen
        // to, and a memory write anywhere on the node is a `memory` frame for every open stream: the
        // Kehitysputki app re-read its workspace and redrew about once a second on aimeat.io. A change
        // in one workspace is now `workspace:<organismId>/<ws>`, sent to the organism's members alone
        // (wish-reaaliaikainen-tapahtuma-kertoo-mink-ty-tilan-tieto-muuttui).
        const WS = 'ssews';
        let wsOrg = '';
        const wsDomain = () => `workspace:${wsOrg}/${WS}`;
        const writeInWs = async (id: string) => {
            const w = await json('/v1/memory', { method: 'POST', headers: authA, body: JSON.stringify({ key: `organism.${wsOrg}.w.${WS}.shared.note.${id}.draft`, value: { id, title: id }, visibility: 'private' }) });
            assert(w.status === 201, `workspace write ${id}: ${w.status} ${JSON.stringify(w.body?.error)}`);
        };
        await test('a write in a workspace reaches a member\'s stream as that workspace\'s domain', async () => {
            assert(!!mine, 'A stream open');
            const org = await json('/v1/organisms', { method: 'POST', headers: authA, body: JSON.stringify({ name: 'SSE Workspace Org', description: 'd', type: 'project', join_policy: 'open', visibility: 'public' }) });
            assert(org.status === 201, `organism: ${org.status} ${JSON.stringify(org.body?.error)}`);
            wsOrg = org.body.data.organism.id;
            const reg = await json('/v1/memory', { method: 'POST', headers: authA, body: JSON.stringify({ key: `organism.${wsOrg}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Notes', createdAt: new Date().toISOString(), createdBy: user }] }, visibility: 'private' }) });
            assert(reg.status === 201, `registry: ${reg.status}`);
            const man = { manifestVersion: '1.0', id: wsOrg, name: 'Notes', kind: 'project', status: 'active',
                objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.note', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records', versioned: true }] };
            const mr = await json('/v1/memory', { method: 'POST', headers: authA, body: JSON.stringify({ key: `organism.${wsOrg}.w.${WS}.meta.manifest`, value: man, visibility: 'private' }) });
            assert(mr.status === 201, `manifest: ${mr.status} ${JSON.stringify(mr.body?.error)}`);
            await settle();
            await writeInWs('n1');
            // HOLE: before this change no frame named the workspace; a page could only hear `memory`.
            await mine!.waitFor(t => domainsSeen(t).includes(wsDomain()), 6_000, 'the workspace domain on A\'s stream');
        });

        await test('a stream of someone outside the organism never hears that workspace', async () => {
            assert(!!other, 'B stream open');
            await settle();
            assert(!domainsSeen(other!.text()).some(d => d.startsWith('workspace:')),
                `B is no member and heard: ${JSON.stringify(domainsSeen(other!.text()).filter(d => d.startsWith('workspace:')))}`);
        });

        await test('once B joins, B\'s new stream hears the workspace too', async () => {
            const j = await json(`/v1/organisms/${wsOrg}/join`, { method: 'POST', headers: { Authorization: `Bearer ${B.token}` }, body: '{}' });
            assert(j.status === 201, `B joins: ${j.status} ${JSON.stringify(j.body?.error)}`);
            const joined = await openStream(B.token);
            await joined.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on B\'s new stream');
            await writeInWs('n2');
            await joined.waitFor(t => domainsSeen(t).includes(wsDomain()), 6_000, 'the workspace domain on B\'s stream after joining');
            joined.close();
        });

        console.log('\nPhase 8: An extension tells named owners that its data changed (ctx.changed)');
        // An extension whose data lives in an outside service had no way to tell a page that the
        // data changed: its own memory events reach the installer alone. ctx.changed({ owners }) sends
        // the extension's own domain, `ext:<installer>/<name>`, to the named owners' streams, to
        // principals holding ext:invoke, and to nobody else (services/extension/live-changed.ts).
        const EXT = `ssechg${Date.now() % 100000}`;
        const extDomain = `ext:${user}/${EXT}`;
        const tell = async (input: unknown) => {
            const r = await json(`/v1/ext/${EXT}/tell`, { method: 'POST', headers: authA, body: JSON.stringify(input) });
            assert(r.status === 200, `tell: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
            return (r.body.data?.result ?? r.body.data) as { told: number; has: boolean };
        };
        await test('the installer installs an extension whose action calls ctx.changed', async () => {
            const manifest = `metadata:\n  name: ${EXT}\n  version: 1.0.0\n  description: SSE E2E, ctx.changed\n  author: e2e-test\n`
                + 'actions:\n  - id: tell\n    method: POST\n    path: /tell\n    script: tell_script\n    input:\n      type: object\n    output:\n      type: object\n';
            const scripts = { tell_script: 'export default async function (ctx, input) { return { has: typeof ctx.changed === "function", told: ctx.changed ? await ctx.changed(input && input.owners ? { owners: input.owners } : undefined) : -1 }; }' };
            const ins = await json('/v1/extensions', { method: 'POST', headers: authA, body: JSON.stringify({ manifest, scripts }) });
            assert(ins.status === 201, `install: ${ins.status} ${JSON.stringify(ins.body).slice(0, 300)}`);
            const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: authA });
            assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body).slice(0, 300)}`);
        });

        await test('a named owner hears the extension\'s domain, and an owner nobody named does not', async () => {
            const aStream = await openStream(A.token);
            const bStream = await openStream(B.token);
            await bStream.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on B\'s stream');
            // An owner of another node and a name that is no string are left out of the count.
            const r = await tell({ owners: [`${user}b@${NODE_ID}`, 'someone@another-node', 42] });
            assert(r.has === true && r.told === 1, `one owner of this node was named: ${JSON.stringify(r)}`);
            // HOLE: before this change no call of an extension reached another owner's stream at all.
            await bStream.waitFor(t => domainsSeen(t).includes(extDomain), 6_000, 'the extension domain on B\'s stream');
            await settle();
            assert(!domainsSeen(aStream.text()).includes(extDomain), 'A was not named and heard the domain');
            aStream.close();
            bStream.close();
        });

        await test('without owners it tells the caller\'s owner; an app hears it only with ext:invoke', async () => {
            const aStream = await openStream(A.token);
            const without = await openStream(await appToken(ORIGIN, 'memory:read', A.rt));
            const withWord = await openStream(await appToken(ORIGIN, 'memory:read ext:invoke', A.rt));
            await withWord.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on the app stream');
            const r = await tell({});
            assert(r.told === 1, `the caller's owner was told: ${JSON.stringify(r)}`);
            await aStream.waitFor(t => domainsSeen(t).includes(extDomain), 6_000, 'the extension domain on A\'s own stream');
            await withWord.waitFor(t => domainsSeen(t).includes(extDomain), 6_000, 'the extension domain on the app stream holding ext:invoke');
            await settle();
            assert(!domainsSeen(without.text()).some(d => d.startsWith('ext:')),
                `an app without ext:invoke heard: ${JSON.stringify(domainsSeen(without.text()))}`);
            aStream.close();
            without.close();
            withWord.close();
        });

        await test('an extension stored under its installer\'s name sends the same domain, the installer named once', async () => {
            const wide = `${EXT}w`;
            const full = `${user}/${wide}`;
            const manifest = `metadata:\n  name: ${wide}\n  version: 1.0.0\n  description: SSE E2E, ctx.changed\n  author: e2e-test\n`
                + 'actions:\n  - id: tell\n    method: POST\n    path: /tell\n    script: tell_script\n    input:\n      type: object\n    output:\n      type: object\n';
            const scripts = { tell_script: 'export default async function (ctx, input) { return { told: await ctx.changed({ owners: input.owners }) }; }' };
            const put = await json(`/v1/extensions/${encodeURIComponent(full)}`, { method: 'PUT', headers: authA, body: JSON.stringify({ manifest, scripts }) });
            assert(put.status === 201, `install: ${put.status} ${JSON.stringify(put.body).slice(0, 300)}`);
            await json(`/v1/extensions/${encodeURIComponent(full)}/activate`, { method: 'POST', headers: authA });
            const stored = await json(`/v1/extensions/${encodeURIComponent(full)}`, { headers: authA });
            assert(JSON.stringify(stored.body).includes(`"${full}"`), `the extension is not stored as ${full}: ${JSON.stringify(stored.body).slice(0, 300)}`);

            const aStream = await openStream(A.token);
            const bStream = await openStream(B.token);
            await bStream.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on B\'s stream');
            const r = await json(`/v1/ext/${encodeURIComponent(full)}/tell`, { method: 'POST', headers: authA, body: JSON.stringify({ owners: [`${user}b@${NODE_ID}`] }) });
            assert(r.status === 200, `tell: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
            await bStream.waitFor(t => domainsSeen(t).includes(`ext:${full}`), 6_000, `ext:${full} on B's stream`);
            await settle();
            const heard = domainsSeen(bStream.text()).filter(d => d.startsWith('ext:'));
            assert(heard.every(d => d === `ext:${full}`), `B heard: ${JSON.stringify(heard)}`);
            assert(!domainsSeen(aStream.text()).some(d => d.includes(wide)), 'A was not named and heard the domain');
            aStream.close();
            bStream.close();
        });

        console.log('\nPhase 9: A visitor\'s stream follows a public workspace\'s published records');
        // A page open without an account (the Experience Center, a public catalogue on workspace
        // records) could not hear that its records changed: a visitor's stream carried the public
        // counters only, so it showed old text until a reload. A ticket may now name public
        // workspaces; the stream hears the workspace's domain for a published record or page the
        // share opens to anyone, and for nothing else (services/live/public-workspace-hearing.ts).
        const authB = { Authorization: `Bearer ${B.token}` };
        const publish = async (space: string, id: string, headers = authA) => {
            const p = await json(`/v1/organisms/${wsOrg}/workspace/records/publish`, { method: 'POST', headers,
                body: JSON.stringify({ ws: WS, namespace: `shared.${space}`, records: [{ id, value: { id, title: id } }] }) });
            assert(p.status === 200 && (p.body.data?.results ?? []).every((x: { ok?: boolean }) => x.ok),
                `publish ${space}/${id}: ${p.status} ${JSON.stringify(p.body).slice(0, 400)}`);
        };
        const share = async (body: Record<string, unknown>) => {
            const s = await json(`/v1/organisms/${wsOrg}/workspace/share?ws=${WS}`, { method: 'PUT', headers: authA, body: JSON.stringify(body) });
            assert(s.status === 200, `share: ${s.status} ${JSON.stringify(s.body?.error)}`);
        };
        let visitor: Stream | null = null;
        await test('the ticket refuses a workspace list it cannot use', async () => {
            const bad = await json('/v1/events/visitor-ticket', { method: 'POST', body: JSON.stringify({ workspaces: ['no slash'] }) });
            assert(bad.status === 400 && bad.body?.error?.code === 'INVALID_INPUT', `malformed: ${bad.status} ${JSON.stringify(bad.body?.error)}`);
            const many = await json('/v1/events/visitor-ticket', { method: 'POST', body: JSON.stringify({ workspaces: Array.from({ length: 9 }, (_, i) => `o${i}/w${i}`) }) });
            assert(many.status === 400, `nine workspaces: ${many.status}`);
            const signedIn = await json('/v1/events/ticket', { method: 'POST', headers: authB, body: JSON.stringify({ workspaces: 'x' }) });
            assert(signedIn.status === 400, `a signed-in ticket with a bad list: ${signedIn.status}`);
        });

        await test('a visitor following a public workspace hears a published record of a shared space', async () => {
            // A second space the share leaves closed, for the next test.
            const man = { manifestVersion: '1.0', id: wsOrg, name: 'Notes', kind: 'project', status: 'active',
                objectTypes: [
                    { name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.note', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records', versioned: true },
                    { name: 'memo', schemaRef: 'schema:memo@1', namespace: 'shared.memo', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records', versioned: true },
                ] };
            const mr = await json('/v1/memory', { method: 'POST', headers: authA, body: JSON.stringify({ key: `organism.${wsOrg}.w.${WS}.meta.manifest`, value: man, visibility: 'private' }) });
            assert(mr.status === 200, `manifest: ${mr.status} ${JSON.stringify(mr.body?.error)}`);
            await share({ spaces: { note: true } });
            visitor = await openVisitorStream({ workspaces: [`${wsOrg}/${WS}`] });
            await visitor.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on the visitor stream');
            await publish('note', 'p1');
            // HOLE: before this change a visitor's stream carried the public counters and nothing else.
            await visitor.waitFor(t => domainsSeen(t).includes(wsDomain()), 6_000, 'the workspace domain on the visitor stream');
        });

        await test('the visitor hears no draft and no record of a space the share keeps closed', async () => {
            assert(!!visitor, 'visitor stream open');
            await settle();
            const before = domainsSeen(visitor!.text()).filter(d => d === wsDomain()).length;
            await writeInWs('d1');            // a draft of the shared space
            await publish('memo', 'm1');      // a published record of a closed space
            await settle();
            const after = domainsSeen(visitor!.text()).filter(d => d === wsDomain()).length;
            assert(after === before, `the visitor heard ${after - before} change(s) it cannot read`);
        });

        await test('the visitor hears a published record of the shared space being deleted', async () => {
            assert(!!visitor, 'visitor stream open');
            await settle();
            const before = domainsSeen(visitor!.text()).filter(d => d === wsDomain()).length;
            const tok = await appToken(ORIGIN, 'memory:delete organism:read', A.rt);
            const del = await json(`/v1/organisms/${wsOrg}/workspace/records/delete`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` },
                body: JSON.stringify({ ws: WS, namespace: 'shared.note', ids: ['p1'] }) });
            assert(del.status === 200, `delete: ${del.status} ${JSON.stringify(del.body).slice(0, 300)}`);
            await visitor!.waitFor(t => domainsSeen(t).filter(d => d === wsDomain()).length > before, 6_000, 'the workspace domain after the delete');
        });

        await test('a share behind a password is not followed, and a visitor naming no workspace hears none', async () => {
            const plain = await openVisitorStream({});
            await plain.waitFor(t => t.includes(':open'), 3_000, 'the :open comment on the plain visitor stream');
            await share({ access: 'password', password: 'sse-salasana-1' });
            await settle();
            const before = domainsSeen(visitor!.text()).filter(d => d === wsDomain()).length;
            await publish('note', 'p2');
            await new Promise(r => setTimeout(r, 31_000));   // the hearing reads the share again after 30 s
            await publish('note', 'p3');
            await settle();
            const after = domainsSeen(visitor!.text()).filter(d => d === wsDomain()).length;
            // p2 may still be heard on the share read before the change; p3, after the 30 s, may not.
            assert(after - before <= 1, `the visitor heard ${after - before} changes behind a password`);
            assert(!domainsSeen(plain.text()).some(d => d.startsWith('workspace:')), `a stream naming no workspace heard: ${JSON.stringify(domainsSeen(plain.text()))}`);
            plain.close();
        });
        (visitor as Stream | null)?.close();

        // F-9e539bd7bc (2026-12-15): `*` is no stand-in for a word outside every wildcard. REST refuses
        // secrets:share to an agent holding `*`, and the stream told the same agent that a secret share
        // changed. On the old source the first test below failed at "the '*' agent heard secret-shares".
        console.log('\nPhase 10: A word outside the wildcard fences its domain for a \'*\' agent, as on REST');
        let wild: Stream | null = null;
        let worded: Stream | null = null;
        let ownerAgain: Stream | null = null;
        await test('an agent holding * without secrets:share does not hear a secret-shares change; the owner does', async () => {
            const wildToken = await deviceAgent(user, A.token, ['*']);
            const wordedToken = await deviceAgent(user, A.token, ['*', 'secrets:share']);
            wild = await openStream(wildToken);
            worded = await openStream(wordedToken);
            ownerAgain = await openStream(A.token);
            for (const s of [wild, worded, ownerAgain]) await s.waitFor(t => t.includes(':open'), 3_000, 'the :open comment');
            // REST: the same '*' agent is refused the word's own read.
            const rest = await json('/v1/vault/device-keys', { headers: { Authorization: `Bearer ${wildToken}` } });
            assert(rest.status === 403, `REST lets the '*' agent read device keys: ${rest.status}`);
            const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
            const reg = await json('/v1/vault/device-keys', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ public_key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, label: 'SSE probe' }),
            });
            assert(reg.status === 201, `device key: ${reg.status} ${JSON.stringify(reg.body)}`);
            await ownerAgain.waitFor(t => domainsSeen(t).includes('secret-shares'), 6_000, 'secret-shares on the owner stream');
            await worded.waitFor(t => domainsSeen(t).includes('secret-shares'), 6_000, 'secret-shares on the agent holding the word');
            await new Promise(r => setTimeout(r, 300));
            assert(!domainsSeen(wild.text()).includes('secret-shares'),
                `the '*' agent heard secret-shares: ${JSON.stringify(domainsSeen(wild.text()))}`);
        });
        await test('the * agent still hears every other domain (a memory write)', async () => {
            const w = await json('/v1/memory', {
                method: 'POST', headers: { Authorization: `Bearer ${A.token}` },
                body: JSON.stringify({ key: 'sse.probe.wild', value: { at: 10 }, visibility: 'private' }),
            });
            assert(w.status === 201, `a new record: ${w.status}`);
            await wild!.waitFor(t => domainsSeen(t).includes('memory'), 6_000, 'memory on the * agent stream');
        });
        (wild as Stream | null)?.close();
        (worded as Stream | null)?.close();
        (ownerAgain as Stream | null)?.close();

        (other as Stream | null)?.close();
        (mine as Stream | null)?.close();
        (app as Stream | null)?.close();
    } finally {
        server.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 500));
        cleanupDb();
    }
    finish();
}

main().catch(err => { console.error(err); process.exit(1); });
