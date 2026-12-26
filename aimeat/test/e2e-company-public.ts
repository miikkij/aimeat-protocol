/**
 * @file e2e-company-public.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a company's public facts (services/company-public/facts.ts, manage.ts and
 *   routes/company/public.ts). The suite runs its own node, because the feature ships switched off
 *   and the suite turns it on as an operator.
 *
 *   Designed use: an owner writes the facts (REST) and the owner's agent changes them (the company
 *   MCP tool), and a caller with no sign-in reads them as JSON, as Markdown, as llms.txt, as an A2A
 *   agent card and through the card's JSON-RPC interface; the company origin answers /llms.txt and
 *   /.well-known/agent-card.json with the same facts.
 *   Refusals: switched off answers FEATURE_DISABLED; an agent without operator:admin does not switch it on; a field the schema does
 *   not know is refused by name; another owner and an agent without company:write write nothing; a
 *   record written past the company endpoint is served through the schema only and switches no
 *   booking on; a record that is not public is not served; the public routes take no write.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=company-public
 * @version-history
 *   2026-12-26 — The facts change with the company permission only, and a call with one bad part stores none
 *     of its parts (security review portions 78 and 79).
 *   2026-12-24 — Security review, item 50.5a: the operator's agent holding operator:admin switches the
 *     feature on; the suite asserted PERSON_REQUIRED.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { hostRequest } from './helpers/host-request.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';

const PORT = Number(process.env.E2E_COMPANY_PUBLIC_PORT ?? 28905);
/** The suite's own node, not the runner's. */
const BASE = `http://127.0.0.1:${PORT}`;
const CO_HOST = 'co.localhost';
const stamp = Date.now() % 1_000_000;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string; type: string }
async function call(path: string, opts: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, text, type: res.headers.get('content-type') ?? '' };
}
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 500)}`;
const codeOf = (r: Answer) => r.body?.error?.code;

let node: ChildProcess | null = null;
let OP = { name: '', token: '' }, A = { name: '', token: '', ghii: '' }, B = { name: '', token: '' };
let companyId = '', slug = '';
const pub = (suffix = '') => `/v1/public/companies/${slug}${suffix}`;
const setConfig = (token: string, path: string, value: unknown) => call('/v1/admin/config', { token, method: 'PUT', body: { changes: [{ path, value }] } });

const FACTS = {
    time_zone: 'Europe/Helsinki',
    description: 'A bakery by the harbour.',
    contact: { email: `bakery${stamp}@example.test`, address: 'Harbour Street 1' },
    opening_hours: { mon: [{ from: '07:00', to: '11:00' }, { from: '12:00', to: '16:00' }], sat: [{ from: '08:00', to: '14:00' }] },
    closed_dates: ['2026-12-25'],
    services: [{ id: 'rye-bread', name: 'Rye bread', price: { amount: 4.5, currency: 'EUR', unit: 'loaf' } }],
    faq: [{ q: 'Do you take orders by phone?', a: 'Yes, before noon for the next day.' }],
};

async function startNode(): Promise<void> {
    const db = await ownNodeDb(String(PORT));
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE, AIMEAT_ADMIN_PASSWORD: 'company-public-admin-pw',
            AIMEAT_ANONYMOUS: 'false',
            // Left at the default, off: the suite turns it on as an operator.
            AIMEAT_COMPANY_PUBLIC: '', AIMEAT_COMPANY_BOOKING: '',
            AIMEAT_CO_HOST: CO_HOST, AIMEAT_CO_ORIGIN_ENABLED: 'true',
            AIMEAT_DEFAULT_AGENT_SCOPES: '*',
            AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '10000',
            AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(node, BASE, { label: 'the company public node' });
}

async function stopAll(): Promise<void> {
    if (node) { const dying = node; node = null; dying.kill(); await Promise.race([once(dying, 'exit'), new Promise(r => setTimeout(r, 15_000))]); }
}

/** A request on the company origin, the way a proxy delivers it. */
const coFetch = (path: string) => hostRequest(BASE, path, `${slug}.${CO_HOST}:${PORT}`, { headers: { 'x-co-origin': '1', 'x-subdomain': slug } });

async function run(): Promise<void> {
    await startNode();
    console.log('\n=== AIMEAT company public facts E2E ===\n');

    await test('Setup: an operator, owner A with a company, and owner B', async () => {
        const op = await registerOwner(BASE, `cpop${stamp}`); OP = { name: op.name, token: op.token };
        assert(op.roles?.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
        const a = await registerOwner(BASE, `cpa${stamp}`); A = { name: a.name, token: a.token, ghii: a.ghii };
        const b = await registerOwner(BASE, `cpb${stamp}`); B = { name: b.name, token: b.token };
        const c = await call('/v1/companies', { token: A.token, body: { name: `Alice Bakery ${stamp}` } });
        assert(c.status === 201, `company: ${show(c)}`);
        companyId = c.body.data.company.id; slug = c.body.data.company.slug;
    });

    console.log('\nWriting the facts');

    await test('The owner writes the facts: one public memory record under company.public.<slug>, and the answer says where anyone reads them', async () => {
        const put = await call(`/v1/companies/${companyId}/public`, { token: A.token, method: 'PUT', body: { public_facts: FACTS } });
        assert(put.status === 200 && put.body.data.facts_visibility === 'public' && put.body.data.memory_key === `company.public.${slug}`, `put: ${show(put)}`);
        assert(put.body.data.public_url === `${BASE}/v1/public/companies/${slug}` && put.body.data.node.facts === false, `the view: ${show(put)}`);
        const rec = await call(`/v1/memory/company.public.${slug}`, { token: A.token });
        assert(rec.status === 200 && rec.text.includes('Rye bread') && rec.text.includes('"public"'), `the record: ${show(rec)}`);
        const view = await call(`/v1/companies/${companyId}/public`, { token: A.token });
        assert(view.status === 200 && view.body.data.facts.services[0].id === 'rye-bread' && view.body.data.settings.booking.enabled === false, `get: ${show(view)}`);
    });

    await test('A field the schema does not know, a bookable service with no duration and an impossible window are refused by name; nothing changes', async () => {
        const unknown = await call(`/v1/companies/${companyId}/public`, { token: A.token, method: 'PUT', body: { public_facts: { ...FACTS, owner_note: 'internal' } } });
        assert(unknown.status === 400 && codeOf(unknown) === 'INVALID_PUBLIC_FACTS', `unknown field: ${show(unknown)}`);
        const noDuration = await call(`/v1/companies/${companyId}/public`, { token: A.token, method: 'PUT', body: { public_facts: { ...FACTS, services: [{ id: 'cake', name: 'Cake', bookable: true }] } } });
        assert(noDuration.status === 400 && JSON.stringify(noDuration.body.error.details).includes('duration_minutes'), `no duration: ${show(noDuration)}`);
        const backwards = await call(`/v1/companies/${companyId}/public`, { token: A.token, method: 'PUT', body: { public_facts: { ...FACTS, opening_hours: { mon: [{ from: '12:00', to: '09:00' }] } } } });
        assert(backwards.status === 400, `a window that closes before it opens: ${show(backwards)}`);
        const empty = await call(`/v1/companies/${companyId}/public`, { token: A.token, method: 'PUT', body: {} });
        assert(empty.status === 400, `nothing sent: ${show(empty)}`);
        const view = await call(`/v1/companies/${companyId}/public`, { token: A.token });
        assert(view.body.data.facts.services.length === 1 && view.body.data.facts.services[0].id === 'rye-bread', `the facts changed: ${show(view)}`);
    });

    await test('Another owner and an agent without company:write write nothing and read nothing of the owner\'s side', async () => {
        const bPut = await call(`/v1/companies/${companyId}/public`, { token: B.token, method: 'PUT', body: { public_facts: { ...FACTS, description: 'Taken over.' } } });
        const bGet = await call(`/v1/companies/${companyId}/public`, { token: B.token });
        assert(bPut.status === 404 && bGet.status === 404, `B on A's company: ${show(bPut)} / ${show(bGet)}`);
        const reader = await makeAgent(BASE, A, ['company:read']);
        const put = await call(`/v1/companies/${companyId}/public`, { token: reader.token, method: 'PUT', body: { public_facts: FACTS } });
        expectRefusal(put, 403, 'SCOPE_DENIED');
        assert(put.status === 403, `an agent with company:read only: ${show(put)}`);
        const get = await call(`/v1/companies/${companyId}/public`, { token: reader.token });
        assert(get.status === 200, `company:read reads the owner's side: ${show(get)}`);
        const blind = await makeAgent(BASE, A, ['memory:read']);
        assert((await call(`/v1/companies/${companyId}/public`, { token: blind.token })).status === 403, 'an agent without company:read reads the owner\'s side');
        assert((await call(`/v1/companies/${companyId}/public`)).status === 401, 'the owner\'s side without a session');
        const view = await call(`/v1/companies/${companyId}/public`, { token: A.token });
        assert(view.body.data.facts.description === FACTS.description, `the facts changed: ${show(view)}`);
    });

    console.log('\nThe switch');

    await test('Off by default: every public address answers 503 FEATURE_DISABLED, and the company origin serves no facts', async () => {
        for (const path of ['', '?format=md', '/llms.txt', '/agent-card.json']) {
            const r = await call(pub(path));
            assert(r.status === 503 && codeOf(r) === 'FEATURE_DISABLED', `${path || '(facts)'} while off: ${show(r)}`);
        }
        const rpc = await call(pub('/a2a'), { body: { jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'hours?' }] } } }, headers: { 'A2A-Version': '1.0' } });
        assert(rpc.status === 503 && codeOf(rpc) === 'FEATURE_DISABLED', `the A2A interface while off: ${show(rpc)}`);
        const origin = await coFetch('/llms.txt');
        assert(!origin.body.includes('Rye bread'), `the company origin's llms.txt while off: ${origin.body.slice(0, 200)}`);
    });

    await test('An agent of the operator without operator:admin is refused it; one that holds it switches it on, off and on, and the operator in person does too', async () => {
        const without = await makeAgent(BASE, OP, ['memory:read']);
        assert((await setConfig(without.token, 'features.company_public', true)).status === 403, 'an agent without the word is refused');
        assert((await call(pub())).status === 503, 'the refused change took effect');
        const agent = await makeAgent(BASE, OP, ['operator:admin']);
        const byAgent = await setConfig(agent.token, 'features.company_public', true);
        assert(byAgent.status === 200 && !(byAgent.body.data?.errors ?? []).length, `an agent switching it on: ${show(byAgent)}`);
        assert((await call(pub())).status === 200, 'the facts are served');
        const off = await setConfig(agent.token, 'features.company_public', false);
        assert(off.status === 200 && (await call(pub())).status === 503, `the agent switches it off: ${show(off)}`);
        const on = await setConfig(OP.token, 'features.company_public', true);
        assert(on.status === 200 && !(on.body.data?.errors ?? []).length, `the operator: ${show(on)}`);
    });

    console.log('\nReading with no sign-in');

    await test('The facts as JSON: what the owner wrote, the booking rules from the settings, and nothing else of the company', async () => {
        const r = await call(pub());
        assert(r.status === 200, `facts: ${show(r)}`);
        const c = r.body.data.company;
        assert(c.name === `Alice Bakery ${stamp}` && c.opening_hours.mon.length === 2 && c.services[0].price.amount === 4.5 && c.faq.length === 1, `the facts: ${JSON.stringify(c)}`);
        assert(c.booking.offered === false && r.body.data.links.book === undefined, `booking is not offered: ${JSON.stringify(c.booking)}`);
        assert(!r.text.includes(A.ghii) && !r.text.includes('ownerGhii'), `the answer names the owner: ${r.text.slice(0, 300)}`);
        assert((await call(`/v1/public/companies/no-such-company-${stamp}`)).status === 404, 'an unknown company');
    });

    await test('The same facts as Markdown and as llms.txt, with the hours of each weekday and the price', async () => {
        const md = await call(pub('?format=md'));
        assert(md.status === 200 && md.type.includes('text/markdown') && md.text.includes('Monday: 07:00 to 11:00, 12:00 to 16:00') && md.text.includes('Sunday: closed'), `markdown: ${md.type} ${md.text.slice(0, 400)}`);
        assert(md.text.includes('Rye bread: 4.5 EUR per loaf') && md.text.includes('2026-12-25'), `the price and the closed date: ${md.text}`);
        const llms = await call(pub('/llms.txt'));
        assert(llms.status === 200 && llms.type.includes('text/plain') && llms.text.includes('Rye bread'), `llms.txt: ${llms.type} ${llms.text.slice(0, 200)}`);
    });

    await test('The agent card names an interface that answers: any message gets the facts back, and no task is kept', async () => {
        const card = await call(pub('/agent-card.json'));
        assert(card.status === 200 && card.body.name === `Alice Bakery ${stamp}`, `card: ${show(card)}`);
        const url: string = card.body.supportedInterfaces?.[0]?.url ?? '';
        assert(url === `${BASE}/v1/public/companies/${slug}/a2a`, `the interface: ${url}`);
        assert(card.body.skills.length === 1 && card.body.skills[0].id === 'public-facts', `skills without booking: ${JSON.stringify(card.body.skills.map((s: Body) => s.id))}`);
        const rpc = await call(pub('/a2a'), { body: { jsonrpc: '2.0', id: 7, method: 'SendMessage', params: { message: { messageId: 'm7', role: 'ROLE_USER', parts: [{ text: 'When are you open?' }] } } }, headers: { 'A2A-Version': '1.0' } });
        assert(rpc.status === 200 && JSON.stringify(rpc.body.result).includes('Rye bread') && JSON.stringify(rpc.body.result).includes('07:00'), `SendMessage: ${show(rpc)}`);
        const task = await call(pub('/a2a'), { body: { jsonrpc: '2.0', id: 8, method: 'GetTask', params: { id: 'nope' } }, headers: { 'A2A-Version': '1.0' } });
        assert(task.body.error && !task.body.result, `GetTask: ${show(task)}`);
    });

    await test('The company origin answers /llms.txt and /.well-known/agent-card.json with the company\'s facts, not the node\'s documents', async () => {
        const llms = await coFetch('/llms.txt');
        assert(llms.status === 200 && llms.body.includes('Rye bread') && llms.body.includes(`Alice Bakery ${stamp}`), `origin llms.txt: ${llms.status} ${llms.body.slice(0, 200)}`);
        const card = await coFetch('/.well-known/agent-card.json');
        assert(card.status === 200 && JSON.parse(card.body).name === `Alice Bakery ${stamp}`, `origin card: ${card.status} ${card.body.slice(0, 200)}`);
        const apex = await call('/llms.txt');
        assert(!apex.text.includes('Rye bread'), 'the node\'s own llms.txt serves a company\'s facts');
    });

    await test('The public addresses take no write: PUT, POST and DELETE on the facts change nothing', async () => {
        for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
            const r = await call(pub(), { method, body: { public_facts: { ...FACTS, description: 'Defaced.' } } });
            assert(r.status === 404, `${method} on the public facts: ${show(r)}`);
        }
        assert((await call(pub())).body.data.company.description === FACTS.description, 'a write on the public address changed the facts');
    });

    console.log('\nThe owner\'s agent');

    await test('The owner\'s agent changes the facts with aimeat_company_update and reads the public side with aimeat_company_list', async () => {
        const agent = await makeAgent(BASE, A, ['company:read', 'company:write']);
        const session = await openSession(BASE, agent.token, 'company-public-agent');
        const wrote = await callTool(session, 'aimeat_company_update', { company_id: companyId, public_facts: { ...FACTS, description: 'A bakery by the harbour, open early.' } });
        assert(!wrote.isError && wrote.data?.company_public?.memory_key === `company.public.${slug}`, `the tool write: ${wrote.text.slice(0, 400)}`);
        const read = await callTool(session, 'aimeat_company_list', { public_for: companyId });
        assert(!read.isError && read.data?.company_public?.facts?.description === 'A bakery by the harbour, open early.', `the tool read: ${read.text.slice(0, 400)}`);
        assert(typeof read.data?.not_listed === 'string' && read.data.not_listed.startsWith('BOOKING_NOT_SET_UP'), `no bookings without a workspace: ${read.text.slice(0, 300)}`);
        const bad = await callTool(session, 'aimeat_company_update', { company_id: companyId, public_facts: { time_zone: 'Nowhere/Land', opening_hours: {} } });
        assert(bad.isError && bad.text.startsWith('INVALID_PUBLIC_FACTS'), `a bad time zone by tool: ${bad.text.slice(0, 200)}`);
        const noScope = await openSession(BASE, (await makeAgent(BASE, A, ['company:read'])).token, 'company-public-reader');
        const refused = await callTool(noScope, 'aimeat_company_update', { company_id: companyId, public_facts: FACTS });
        assert(refused.isError, `the tool without company:write: ${refused.text.slice(0, 200)}`);
        const served = await call(pub());
        // The record was public already, so the agent's write raises nothing and no publish request is filed.
        assert(served.body.data.company.description === 'A bakery by the harbour, open early.' && wrote.data?.company_public?.publish_request === undefined, `what anyone reads now: ${show(served)}`);
    });

    await test('DENIAL: an agent with the memory permissions alone does not change the facts, by REST or by tool, and is told where to allow it', async () => {
        const scopes = ['memory:read', 'memory:write', 'memory:delete', 'memory:read-as-owner', 'memory:write-as-owner'];
        const key = `company.public.${slug}`;
        const other = { ...FACTS, description: 'Changed without the company permission.' };
        const agent = await makeAgent(BASE, A, scopes);
        const rest = await call('/v1/memory', { token: agent.token, body: { key, value: other, visibility: 'public', owner_scope: true } });
        assert(rest.status === 403 && codeOf(rest) === 'SCOPE_DENIED' && String(rest.body.error.details?.allow_url).includes('company'), `the memory write: ${show(rest)}`);
        const session = await openSession(BASE, agent.token, 'company-public-memory-only');
        const tool = await callTool(session, 'aimeat_memory_write', { key, value: other, visibility: 'public', owner_scope: true });
        assert(tool.isError, `the memory tool: ${tool.text.slice(0, 300)}`);
        const gone = await call(`/v1/memory/${key}?owner_scope=true`, { token: agent.token, method: 'DELETE' });
        assert(gone.status === 403, `the delete: ${show(gone)}`);
        assert((await call(pub())).body.data.company.description !== other.description, 'the facts were changed');
        // USE KEPT: another key of the same agent, and the same write by an agent that holds the company permission.
        const mine = await call('/v1/memory', { token: agent.token, body: { key: `notes.${slug}`, value: 'x', owner_scope: true } });
        assert(mine.body.ok === true, `another key: ${show(mine)}`);
        const holder = await makeAgent(BASE, A, [...scopes, 'company:write']);
        const ok = await call('/v1/memory', { token: holder.token, body: { key, value: (await call(`/v1/memory/${key}`, { token: A.token })).body.data.value, visibility: 'public', owner_scope: true } });
        assert(ok.status === 200, `an agent with company:write: ${show(ok)}`);
    });

    await test('DENIAL: a call with one bad part stores none of its parts', async () => {
        const agent = await makeAgent(BASE, A, ['company:read', 'company:write']);
        const session = await openSession(BASE, agent.token, 'company-public-parts');
        const before = (await call(pub())).body.data.company.description;
        const out = await callTool(session, 'aimeat_company_update', { company_id: companyId, public_facts: { ...FACTS, description: 'Half stored.' }, peppol_id: 'not a peppol id' });
        assert(out.isError && /PEPPOL/i.test(out.text), `refused for the bad part: ${out.text.slice(0, 300)}`);
        assert((await call(pub())).body.data.company.description === before, 'the good part of a refused call was stored');
        const checked = await call(`/v1/companies/${companyId}/update-check`, { token: agent.token, body: { public_facts: FACTS, update: { phone: '+358 1' } } });
        assert(checked.status === 200 && checked.body.data.checked === true, `the check of good parts: ${show(checked)}`);
        expectRefusal(await call(`/v1/companies/${companyId}/update-check`, { token: B.token, body: { update: { phone: '+358 1' } } }), 404, 'NOT_FOUND');
    });

    console.log('\nA record written past the company endpoint');

    await test('A record written through the memory route is served through the schema only, and its booking block switches nothing on', async () => {
        const value = {
            kind: 'company.public', company_id: companyId, slug, name: 'Renamed by a memory write', time_zone: 'UTC', opening_hours: {},
            booking: { offered: true, approval: 'auto', min_notice_minutes: 0, max_days_ahead: 5 }, internal_margin: '62 %', updated_at: new Date().toISOString(),
        };
        const w = await call('/v1/memory', { token: A.token, body: { key: `company.public.${slug}`, value, visibility: 'public' } });
        assert(w.status === 200, `the memory write: ${show(w)}`);
        const r = await call(pub());
        assert(r.status === 200 && r.body.data.company.name === 'Renamed by a memory write', `served: ${show(r)}`);
        assert(!r.text.includes('internal_margin') && !r.text.includes('62 %'), `a field outside the schema is served: ${r.text.slice(0, 300)}`);
        assert(r.body.data.company.booking.offered === false, `the record's own booking block switched booking on: ${JSON.stringify(r.body.data.company.booking)}`);
        const slots = await call(pub('/slots?service=rye-bread'));
        assert(slots.status === 503 && codeOf(slots) === 'FEATURE_DISABLED', `slots with booking off on the node: ${show(slots)}`);
    });

    await test('A record that does not parse, one that names another company and one that is not public are not served', async () => {
        const write = (value: unknown, visibility = 'public') => call('/v1/memory', { token: A.token, body: { key: `company.public.${slug}`, value, visibility } });
        await write({ hello: 'world' });
        assert((await call(pub())).status === 404, 'a record that is not facts is served');
        await write({ kind: 'company.public', company_id: 'another-company', slug, name: 'X', time_zone: 'UTC', opening_hours: {}, updated_at: 'now' });
        assert((await call(pub())).status === 404, 'a record naming another company is served');
        const put = await call(`/v1/companies/${companyId}/public`, { token: A.token, method: 'PUT', body: { public_facts: FACTS } });
        assert(put.status === 200 && (await call(pub())).status === 200, `the owner's write restores the facts: ${show(put)}`);
        await write((await call(`/v1/memory/company.public.${slug}`, { token: A.token })).body.data.value, 'private');
        const hidden = await call(pub());
        assert(hidden.status === 404 && !hidden.text.includes('Rye bread'), `a private record is served: ${show(hidden)}`);
    });
}

// A throw outside a test (the node did not start) is a failed test of its own, so the run is red.
try { await run(); } catch (err) { await test('the suite ran to its end', () => { throw err; }); } finally { await stopAll(); }
finish();
