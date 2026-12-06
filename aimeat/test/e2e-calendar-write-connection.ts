/**
 * @file test/e2e-calendar-write-connection.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Calendar writing as a connection of its own (services/connections/providers-calendar.ts,
 *   calendar-event.ts, write-history.ts), on a node this suite boots against the calendar stand-in
 *   (scripts/lib/fake-calendar.ts) served from this process. No Google or Microsoft address is called:
 *   AIMEAT_CONNECT_FAKE_BASE_URL points the four calendar providers at the stand-in, which holds the
 *   permissions as the providers do (a read token is refused a write with the provider's own 403).
 *
 *   Designed use: the provider list names google-calendar-write and the Microsoft pair the operator
 *   offers; the owner registers their own Entra app for a provider (the provider configuration routes
 *   GET|PUT|DELETE /v1/connections/clients), connects a read and a write calendar through the
 *   authorization round, writes an event over REST and an agent writes one over MCP (aimeat_invoke on
 *   the write route), the same event asked twice is written once, the history lists what was written,
 *   and the read connection sees the new event.
 *   Failure modes: a read connection has no write resource; an event without a title or with an end
 *   before its start is refused and leaves no history row; an unknown provider, a bad tenant and a
 *   missing secret are refused on the client route; a client a connection was made with cannot be
 *   deleted; another owner neither sees nor writes alice's connection or client; an agent without
 *   connections:use cannot write, and one without connections:write cannot register a client.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-calendar-write-connection
 * @version-history
 *   v1.2.0 — 2026-12-06 — 7b: the MCP tool aimeat_calendar_event_add writes once, records, and refuses a
 *     read connection and an agent without connections:use.
 *   v1.1.0 — 2026-12-06 — 12: a reconnect after the owner registered her own app stores that app on the
 *     connection (it kept the node's client), so the app cannot be deleted while the connection uses it.
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #12, wish-liit-nn-t-yritt-j-n-omiin-ohjelmiin-kalenteri-kirjanpito-ohj).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { BROWSER_START, roundCookie } from './helpers/oauth-round.js';
import { createCalendarStandIn } from '../scripts/lib/fake-calendar.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

// ── The stand-in, on this process ──
let standInOrigin = '';
const calendars = createCalendarStandIn(() => standInOrigin);
const providerCalls: string[] = [];
const standIn = http.createServer((req, res) => {
    void (async () => {
        const url = new URL(req.url ?? '/', standInOrigin);
        providerCalls.push(`${req.method} ${url.pathname}`);
        if (!(await calendars.handle(req, res, url))) { res.writeHead(404); res.end(); }
    })();
});
await new Promise<void>((r) => standIn.listen(0, '127.0.0.1', () => r()));
standInOrigin = `http://127.0.0.1:${(standIn.address() as AddressInfo).port}`;
process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';

console.log('\n=== AIMEAT calendar writing connection E2E ===\n');

const PORT = suitePort(32400, BASE);
const node = await bootNode({
    port: PORT, nodeId: 'aimeat-calendar-001-e2e',
    configure: (c) => {
        c.connectionsEnabled = true;
        c.connectFakeBaseUrl = standInOrigin;
        c.connectGoogleClientId = ''; c.connectGoogleClientSecret = '';
        c.connectGoogleServices = ['google-calendar', 'google-calendar-write'];
        c.connectMicrosoftClientId = ''; c.connectMicrosoftClientSecret = ''; c.connectMicrosoftTenant = 'common';
        c.connectMicrosoftCalendar = ['microsoft-calendar-write'];
        c.connectRedirectUri = `http://127.0.0.1:${PORT}/v1/connections/callback`;
    },
});
const N = node.baseUrl;

const rest = async (path: string, token: string, opts: { body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> => {
    const res = await fetch(`${N}${path}`, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* stays raw */ }
    return { status: res.status, body };
};

/** One authorization round, as the owner's browser makes it: start, Allow at the stand-in, the callback. */
async function connect(token: string, provider: string): Promise<Body> {
    const res = await fetch(`${N}/v1/connections/start`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...BROWSER_START },
        body: JSON.stringify({ provider, mode: 'personal', return_url: '/v1/profile?tab=access' }),
    });
    const start = await res.json() as Body;
    assert(res.status === 200 && start.ok, `start ${provider}: ${res.status} ${JSON.stringify(start.error)}`);
    const authorize = new URL(start.data.authorize_url as string);
    assert(authorize.origin === standInOrigin && authorize.pathname.endsWith('/authorize'), `the round goes to the stand-in: ${authorize}`);
    const approve = new URL(authorize.pathname.replace(/\/authorize$/, '/approve'), standInOrigin);
    for (const k of ['redirect_uri', 'state', 'scope']) approve.searchParams.set(k, authorize.searchParams.get(k) ?? '');
    const allowed = await fetch(approve, { redirect: 'manual' });
    const back = allowed.headers.get('location') ?? '';
    assert(allowed.status === 302 && back.startsWith(`${N}/v1/connections/callback`), `the stand-in sends back: ${allowed.status} ${back}`);
    const cb = await fetch(back, { redirect: 'manual', headers: { Cookie: roundCookie(res) } });
    assert(cb.status === 302, `callback ${provider}: ${cb.status} ${(await cb.text()).slice(0, 200)}`);
    const list = await rest('/v1/connections', token);
    const made = (list.body.data.connections as Body[]).find((c) => c.provider === provider);
    assert(made, `the ${provider} connection is listed: ${JSON.stringify(list.body.data.connections)}`);
    return made;
}

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const EVENT = { title: 'Haircut, Bob', start: `${tomorrow}T10:00:00+02:00`, end: `${tomorrow}T10:45:00+02:00`, place: 'Salon, Main Street 1', note: 'Booked by phone.' };
let alice = { name: '', token: '' }, bob = { name: '', token: '' };
let readConn: Body = {}, writeConn: Body = {}, msConn: Body = {};

await test('Setup: an operator, alice and bob', async () => {
    await registerOwner(N, `calop${stamp}`);
    const a = await registerOwner(N, `calalice${stamp}`); alice = { name: a.name, token: a.token };
    const b = await registerOwner(N, `calbob${stamp}`); bob = { name: b.name, token: b.token };
});

console.log('\nThe providers and the client an owner brings');

await test('1. the provider list names the calendar write providers the operator offers, and the one left out with why', async () => {
    const r = await rest('/v1/connections/providers', alice.token);
    assert(r.status === 200, `providers ${r.status}`);
    const by = Object.fromEntries((r.body.data.providers as Body[]).map((p) => [p.id, p]));
    const shape = (id: string) => JSON.stringify({ n: by[id]?.nodeConfigured, r: by[id]?.resources, w: by[id]?.writes });
    assert(shape('google-calendar-write') === '{"n":true,"r":[],"w":["event"]}', `the Google write provider writes events and reads nothing: ${shape('google-calendar-write')}`);
    assert(shape('google-calendar') === '{"n":true,"r":["events"],"w":[]}', `the Google read provider reads and writes nothing: ${shape('google-calendar')}`);
    assert(shape('microsoft-calendar-write') === '{"n":true,"r":[],"w":["event"]}', `the Microsoft write provider: ${shape('microsoft-calendar-write')}`);
    assert(by['microsoft-calendar']?.nodeConfigured === false, `the read one the operator did not name is listed for an own app only: ${shape('microsoft-calendar')}`);
});

await test('2. the owner registers their own Entra app; the secret never comes back; wrong input is refused by name', async () => {
    const unknown = await rest('/v1/connections/clients', alice.token, { method: 'PUT', body: { provider: 'calendar-nowhere', client_id: 'x', client_secret: 'y' } });
    assert(unknown.status === 404 && unknown.body.error?.code === 'UNKNOWN_PROVIDER', `unknown ${unknown.status} ${JSON.stringify(unknown.body.error)}`);
    const noSecret = await rest('/v1/connections/clients', alice.token, { method: 'PUT', body: { provider: 'microsoft-calendar', client_id: 'app-id' } });
    assert(noSecret.status === 400 && /client_secret/.test(JSON.stringify(noSecret.body.error)), `no secret ${noSecret.status} ${JSON.stringify(noSecret.body.error)}`);
    const tenant = await rest('/v1/connections/clients', alice.token, { method: 'PUT', body: { provider: 'microsoft-calendar', client_id: 'app-id', client_secret: 's', tenant: '../evil' } });
    assert(tenant.status === 400 && tenant.body.error?.code === 'INVALID_TENANT', `bad tenant ${tenant.status}`);
    const ok = await rest('/v1/connections/clients', alice.token, { method: 'PUT', body: { provider: 'microsoft-calendar', client_id: 'alice-entra-app', client_secret: 'alice-entra-SECRET-1', tenant: 'organizations' } });
    assert(ok.status === 200 && !JSON.stringify(ok.body).includes('alice-entra-SECRET-1'), `register ${ok.status} ${JSON.stringify(ok.body).slice(0, 300)}`);
    const list = await rest('/v1/connections/clients', alice.token);
    const mine = (list.body.data.clients as Body[]).find((c) => c.provider === 'microsoft-calendar');
    assert(mine && !JSON.stringify(list.body).includes('alice-entra-SECRET-1'), `listed without the secret: ${JSON.stringify(list.body.data.clients)}`);
});

await test('3. another owner sees no client of alice\'s and cannot delete it; an agent without connections:write cannot register one', async () => {
    const theirs = await rest('/v1/connections/clients', bob.token);
    assert(theirs.status === 200 && (theirs.body.data.clients as Body[]).length === 0, `bob's list: ${JSON.stringify(theirs.body.data?.clients)}`);
    const del = await rest('/v1/connections/clients/microsoft-calendar', bob.token, { method: 'DELETE' });
    assert(del.status === 404, `bob deletes alice's client: ${del.status}`);
    const reader = await makeAgent(N, alice, ['connections:read']);
    const put = await rest('/v1/connections/clients', reader.token, { method: 'PUT', body: { provider: 'google-calendar', client_id: 'x', client_secret: 'y' } });
    assert(put.status === 403, `a reader registers a client: ${put.status}`);
    const gone = await rest('/v1/connections/clients/microsoft-calendar', alice.token, { method: 'DELETE' });
    assert(gone.status === 200 && gone.body.data.deleted === true, `alice deletes her unused client: ${gone.status}`);
});

console.log('\nConnecting and writing');

await test('4. alice connects a read calendar and a write calendar through the round', async () => {
    readConn = await connect(alice.token, 'google-calendar');
    writeConn = await connect(alice.token, 'google-calendar-write');
    assert(readConn.id !== writeConn.id && /alice\.salon@gmail\.example/.test(JSON.stringify(writeConn)), `two connections of the stand-in account: ${JSON.stringify([readConn, writeConn]).slice(0, 300)}`);
    assert(!providerCalls.some((c) => !c.includes('/standin/')), 'nothing but the stand-in was called');
});

let firstLink = '';
await test('5. an event is written once: the second same write answers the first one\'s address', async () => {
    const w = await rest(`/v1/connections/${writeConn.id}/write/event`, alice.token, { body: EVENT });
    assert(w.status === 201 && typeof w.body.data.history_id === 'string' && w.body.data.repeated === false && typeof w.body.data.link === 'string', `write ${w.status} ${JSON.stringify(w.body).slice(0, 300)}`);
    firstLink = w.body.data.link;
    const inserts = providerCalls.filter((c) => c.startsWith('POST') && c.includes('/events')).length;
    const again = await rest(`/v1/connections/${writeConn.id}/write/event`, alice.token, { body: EVENT });
    assert(again.status === 200 && again.body.data.repeated === true && again.body.data.link === firstLink, `the repeat: ${again.status} ${JSON.stringify(again.body.data)}`);
    assert(providerCalls.filter((c) => c.startsWith('POST') && c.includes('/events')).length === inserts, 'the repeat sent nothing to the provider');
});

await test('6. the read connection sees the new event, and the history lists what was written', async () => {
    const r = await rest(`/v1/connections/${readConn.id}/read/events`, alice.token, { body: {} });
    assert(r.status === 200 && JSON.stringify(r.body.data).includes(EVENT.title), `read ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const h = await rest('/v1/connections/attempts', alice.token);
    const rows = (h.body.data.attempts ?? h.body.data.items ?? []) as Body[];
    const row = rows.find((x) => JSON.stringify(x).includes(EVENT.title));
    assert(h.status === 200 && row && row.status === 'done', `the history: ${h.status} ${JSON.stringify(h.body.data).slice(0, 400)}`);
    assert(rows.filter((x) => JSON.stringify(x).includes(EVENT.title)).length === 1, 'one row for the event written once');
});

await test('7. an agent writes an event over MCP through the write route', async () => {
    const agent = await openSession(N, (await makeAgent(N, alice, ['connections:read', 'connections:use', 'route:invoke'])).token, 'calendar-agent');
    const t = await callTool(agent, 'aimeat_invoke', {
        capability: 'route:POST /v1/connections/{id}/write/{resource}',
        input: { path: { id: writeConn.id, resource: 'event' }, body: { ...EVENT, title: 'Colour, Carol', start: `${tomorrow}T12:00:00+02:00`, end: `${tomorrow}T14:00:00+02:00` } },
    });
    assert(!t.isError && /Colour, Carol|history_id/.test(t.text), `aimeat_invoke: ${t.text.slice(0, 400)}`);
    const h = await rest('/v1/connections/attempts', alice.token);
    assert(JSON.stringify(h.body.data).includes('Colour, Carol'), 'the agent\'s event is in the history');
});

await test('7b. an agent adds an event with aimeat_calendar_event_add: written once, in the history, refused without connections:use', async () => {
    const agent = await openSession(N, (await makeAgent(N, alice, ['connections:read', 'connections:use'])).token, 'calendar-chat');
    const event = { connection_id: writeConn.id, title: 'Perm, Dave', start: `${tomorrow}T16:00:00+02:00`, end: `${tomorrow}T17:30:00+02:00`, place: 'Salon' };
    const t = await callTool(agent, 'aimeat_calendar_event_add', event);
    const first = JSON.parse(t.text) as Body;
    assert(!t.isError && first.repeated === false && typeof first.history_id === 'string' && typeof first.link === 'string', `the tool: ${t.text.slice(0, 400)}`);
    const inserts = providerCalls.filter((c) => c.startsWith('POST') && c.includes('/events')).length;
    const again = await callTool(agent, 'aimeat_calendar_event_add', event);
    assert(!again.isError && JSON.parse(again.text).repeated === true && JSON.parse(again.text).link === first.link, `the repeat: ${again.text.slice(0, 300)}`);
    assert(providerCalls.filter((c) => c.startsWith('POST') && c.includes('/events')).length === inserts, 'the repeat sent nothing to the provider');
    const h = await rest('/v1/connections/attempts', alice.token);
    assert(JSON.stringify(h.body.data).includes('Perm, Dave'), 'the event is in the history');
    const viaRead = await callTool(agent, 'aimeat_calendar_event_add', { ...event, connection_id: readConn.id, title: 'Through the read one by chat' });
    assert(viaRead.isError, `a read connection writes over MCP: ${viaRead.text.slice(0, 200)}`);
    const reader = await openSession(N, (await makeAgent(N, alice, ['connections:read'])).token, 'calendar-reader');
    const denied = await callTool(reader, 'aimeat_calendar_event_add', { ...event, title: 'By the chat reader' });
    assert(denied.isError, `an agent without connections:use adds an event: ${denied.text.slice(0, 200)}`);
    const after = JSON.stringify((await rest('/v1/connections/attempts', alice.token)).body.data);
    assert(!after.includes('By the chat reader') && !after.includes('Through the read one by chat'), 'neither refused call landed');
});

await test('8. a Microsoft write calendar connects and writes the same way', async () => {
    msConn = await connect(alice.token, 'microsoft-calendar-write');
    const w = await rest(`/v1/connections/${msConn.id}/write/event`, alice.token, { body: { title: 'Beard trim, Bob', start: `${tomorrow}T15:00:00Z`, end: `${tomorrow}T15:30:00Z` } });
    assert(w.status === 201 && w.body.data.provider === 'microsoft-calendar-write', `ms write ${w.status} ${JSON.stringify(w.body).slice(0, 300)}`);
});

console.log('\nRefusals');

await test('9. a read connection has no write resource; wrong input is refused and leaves no history row', async () => {
    const before = JSON.stringify((await rest('/v1/connections/attempts', alice.token)).body.data);
    const viaRead = await rest(`/v1/connections/${readConn.id}/write/event`, alice.token, { body: { ...EVENT, title: 'Through the read one' } });
    assert(viaRead.status >= 400 && viaRead.status < 500, `write on a read connection: ${viaRead.status} ${JSON.stringify(viaRead.body.error)}`);
    const noTitle = await rest(`/v1/connections/${writeConn.id}/write/event`, alice.token, { body: { start: EVENT.start, end: EVENT.end } });
    assert(noTitle.status === 400, `no title: ${noTitle.status} ${JSON.stringify(noTitle.body.error)}`);
    const backwards = await rest(`/v1/connections/${writeConn.id}/write/event`, alice.token, { body: { title: 'Backwards', start: EVENT.end, end: EVENT.start } });
    assert(backwards.status === 400, `end before start: ${backwards.status} ${JSON.stringify(backwards.body.error)}`);
    const noZone = await rest(`/v1/connections/${writeConn.id}/write/event`, alice.token, { body: { title: 'No zone', start: `${tomorrow}T10:00:00`, end: `${tomorrow}T11:00:00` } });
    assert(noZone.status === 400, `a wall-clock time with no zone: ${noZone.status} ${JSON.stringify(noZone.body.error)}`);
    const after = JSON.stringify((await rest('/v1/connections/attempts', alice.token)).body.data);
    assert(!after.includes('Through the read one') && !after.includes('Backwards') && !after.includes('No zone'), 'no history row for a write that was not tried');
});

await test('10. an agent without connections:use cannot write; another owner neither sees nor writes alice\'s connection', async () => {
    const reader = await makeAgent(N, alice, ['connections:read']);
    const w = await rest(`/v1/connections/${writeConn.id}/write/event`, reader.token, { body: { ...EVENT, title: 'By the reader' } });
    assert(w.status === 403, `reader writes: ${w.status}`);
    const theirs = await rest('/v1/connections', bob.token);
    assert(!JSON.stringify(theirs.body).includes(writeConn.id), 'bob does not see alice\'s connection');
    const bw = await rest(`/v1/connections/${writeConn.id}/write/event`, bob.token, { body: { ...EVENT, title: 'By bob' } });
    assert(bw.status === 404 || bw.status === 403, `bob writes on alice's connection: ${bw.status}`);
    const h = JSON.stringify((await rest('/v1/connections/attempts', alice.token)).body.data);
    assert(!h.includes('By the reader') && !h.includes('By bob'), 'neither landed');
});

await test('11. a provider the node does not offer works with the owner\'s own app, and that app cannot be deleted while the connection stands', async () => {
    const before = await rest('/v1/connections/start', alice.token, { body: { provider: 'microsoft-calendar', mode: 'personal' } });
    assert(before.status === 400, `not offered without an own app: ${before.status} ${JSON.stringify(before.body.error)}`);
    const reg = await rest('/v1/connections/clients', alice.token, { method: 'PUT', body: { provider: 'microsoft-calendar', client_id: 'alice-entra-app', client_secret: 'alice-entra-SECRET-2', tenant: 'organizations' } });
    assert(reg.status === 200, `register ${reg.status} ${JSON.stringify(reg.body.error)}`);
    const own = await connect(alice.token, 'microsoft-calendar');
    const read = await rest(`/v1/connections/${own.id}/read/events`, alice.token, { body: {} });
    assert(read.status === 200, `the own-app connection reads: ${read.status} ${JSON.stringify(read.body).slice(0, 200)}`);
    const del = await rest('/v1/connections/clients/microsoft-calendar', alice.token, { method: 'DELETE' });
    assert(del.status === 409 && del.body.error?.code === 'CLIENT_IN_USE', `delete in use: ${del.status} ${JSON.stringify(del.body.error)}`);
});

await test('12. a reconnect after the owner brought her own app stores that app on the connection, and the app cannot be deleted', async () => {
    const reg = await rest('/v1/connections/clients', alice.token, { method: 'PUT', body: { provider: 'google-calendar-write', client_id: 'alice-google-app', client_secret: 'alice-google-SECRET-3' } });
    assert(reg.status === 200, `register ${reg.status} ${JSON.stringify(reg.body.error)}`);
    const before = await node.storage.getConnection(writeConn.id as string);
    assert(before && before.providerClientId === null, `the connection was made with the node's client: ${before?.providerClientId}`);
    const again = await connect(alice.token, 'google-calendar-write');
    assert(again.id === writeConn.id, `the reconnect repairs the same connection: ${again.id} ${writeConn.id}`);
    const after = await node.storage.getConnection(writeConn.id as string);
    assert(after && typeof after.providerClientId === 'string' && after.providerClientId.length > 0, `the reconnect kept the old client: ${after?.providerClientId}`);
    const del = await rest('/v1/connections/clients/google-calendar-write', alice.token, { method: 'DELETE' });
    assert(del.status === 409 && del.body.error?.code === 'CLIENT_IN_USE', `the own app the connection now uses was deletable: ${del.status} ${JSON.stringify(del.body)}`);
    const w = await rest(`/v1/connections/${writeConn.id}/write/event`, alice.token, { body: { ...EVENT, title: 'After the reconnect', start: `${tomorrow}T12:00:00+02:00`, end: `${tomorrow}T12:30:00+02:00` } });
    assert(w.status === 201, `the reconnected connection writes: ${w.status} ${JSON.stringify(w.body).slice(0, 200)}`);
});

await new Promise<void>((r) => node.server.close(() => r()));
await new Promise<void>((r) => standIn.close(() => r()));
finish();
