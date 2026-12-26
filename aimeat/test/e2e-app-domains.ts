/**
 * @file test/e2e-app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app on its own domain (services/app-domains/, wish-appille-oma-domain-fqdn).
 *
 *   The designed use: the owner adds a domain they hold to their app, the node shows the two DNS
 *   records, the owner adds them (the suite writes the node's DNS stand-in, app_domains.dns_fake), the
 *   node checks them, the server's certificate task (played by the suite over its token) gets the
 *   certificate, and the app then answers at that domain: its page, its protected-resource address,
 *   its sign-in redirect bound to it, a second domain redirecting to the primary one. A DNS record
 *   pointing away marks it failing; the operator suspends and resumes it; the owner removes it and the
 *   task is told to delete the certificate. On a node where an operator approves, the owner asks with
 *   a reason and the operator approves before the DNS is right. All seven MCP tools answer.
 *
 *   The refusals: every route without a sign-in, the operator routes for an owner, a reserved name, one
 *   of the node's own names, another account's app, a name another app holds, a request without a
 *   reason where an operator approves, a decline without a note, the task routes without the token, an
 *   owner's agent deciding, a sign-in redirect on the domain for another app, and a known domain that
 *   is not served answering 404 instead of the node's own pages.
 *
 *   Self-spawns its own node, with the app origin provisioned and the DNS stand-in set.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-domains
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.2.0 — 2026-12-14 — aimeat_app_domain_remove read back: gone from the owner's list, the status tool and the operator's list; another owner's agent is refused.
 *   v1.1.0 — 2026-12-01 — On the shared harness; every route's refusal named; unserved domains answer 404.
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostRequest } from './helpers/host-request.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { suitePort } from './helpers/free-port.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { assert, expectRefusal, finish, json, test } from './helpers/harness.js';

// Block 32600, shared with e2e-app-internet-opening: a lane runs one suite at a time (helpers/free-port.ts).
const PORT = String(suitePort(32600, process.env.E2E_BASE ?? `http://localhost:${process.env.AIMEAT_PORT ?? '80'}`));
const NODE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.domains.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-domains.db');
const DNS_PATH = resolve(process.cwd(), `test/.test-app-domains-dns-${PORT}.json`);
const SERVER_IP = '192.0.2.10';
const TASK_TOKEN = 'task-token-for-the-e2e-suite-0123456789';
const APP_TEXT = 'JOULUISA KALENTERI BODY';

type Body = Record<string, any>;
const auth = (token?: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
/** One request to this suite's own node; redirects are returned, not followed. */
const call = (path: string, opts: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}) =>
    json<Body>(NODE + path, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), redirect: 'manual',
        headers: { Accept: 'application/json', ...auth(opts.token), ...opts.headers },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** The owner's DNS, as the node's stand-in reads it (src/services/app-domains/internal/dns.ts). */
const dns: Record<string, { a?: string[]; aaaa?: string[]; cname?: string | null; txt?: string[] }> = {};
function writeDns() { writeFileSync(DNS_PATH, JSON.stringify(dns)); }

function cleanup() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm', DNS_PATH]) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* the next run deletes it */ }
    }
}

async function startServer(): Promise<ChildProcess> {
    cleanup();
    writeDns();
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: NODE, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        // A request without a sign-in is refused, as on a production node, not taken as the anonymous visitor.
        AIMEAT_ANONYMOUS: 'false',
        AIMEAT_APP_DOMAINS: 'auto', AIMEAT_APP_DOMAINS_IPV4: SERVER_IP,
        AIMEAT_APP_DOMAINS_TASK_TOKEN: TASK_TOKEN, AIMEAT_APP_DOMAINS_DNS_FAKE: DNS_PATH,
        AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '10000',
        AIMEAT_RL_BOARDS: '10000', AIMEAT_RL_CATALOGUE: '10000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, NODE, { label: 'the app domains node' });
}

const server = await startServer();
const stamp = Date.now() % 100000;
let op!: Awaited<ReturnType<typeof registerOwner>>;
let A!: Awaited<ReturnType<typeof registerOwner>>;
let B!: Awaited<ReturnType<typeof registerOwner>>;
const file = 'calendar.html';
const bFile = 'shop.html';
const MAIN = `jouluisa${stamp}.test`;
const WWW = `www.jouluisa${stamp}.test`;
const ASKED = `kalenteri${stamp}.test`;
const page = (text: string) => `<!DOCTYPE html><html><head><title>Calendar</title></head><body><h1>${text}</h1></body></html>`;
const domainsOf = (token: string) => call(`/v1/apps/${A.name}/${file}/domains`, { token });
const add = (token: string, body: Body) => call(`/v1/apps/${A.name}/${file}/domains`, { token, body });
const check = (domain: string) => call(`/v1/apps/${A.name}/${file}/domains/${domain}/check`, { token: A.token, body: {} });
const at = (host: string, path = '/', accept = 'text/html') => hostRequest(NODE, path, `${host}:${PORT}`, { headers: { Accept: accept } });
const task = (body?: Body, token = TASK_TOKEN) => call('/v1/app-domains/task', { ...(body ? { body } : {}), headers: { Authorization: `Bearer ${token}` } });
const tokenOf = async (domain: string) => {
    const d = (await domainsOf(A.token)).body.data.domains.find((x: Body) => x.domain === domain);
    return String(d.records.find((r: Body) => r.type === 'TXT').value).replace('aimeat-verify=', '');
};
/** The owner adds the records; the node checks; the task gets the certificate. */
const bringLive = async (domain: string) => {
    dns[domain] = { a: [SERVER_IP], txt: [`aimeat-verify=${await tokenOf(domain)}`] };
    writeDns();
    const c = await check(domain);
    assert(c.status === 200, `check ${domain}: ${c.status} ${JSON.stringify(c.body.error)}`);
    const r = await task({ results: [{ domain, outcome: 'issued', expires_at: '2027-03-01T00:00:00.000Z' }] });
    assert(r.status === 200 && r.body.data.applied.issued === 1, `report ${domain}: ${r.status} ${JSON.stringify(r.body)}`);
};

try {
    console.log('\n=== An app on its own domain ===\n');

    await test('setup: an operator, owner A with a calendar app on its own app address, owner B with a shop', async () => {
        op = await registerOwner(NODE, `adop${stamp}`);
        assert(op.roles?.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
        A = await registerOwner(NODE, `ada${stamp}`);
        B = await registerOwner(NODE, `adb${stamp}`);
        for (const [who, f, text] of [[A, file, APP_TEXT], [B, bFile, 'SHOP']] as const) {
            const p = await call('/v1/apps', { token: who.token, body: { filename: f, content: b64(page(text)), name: f, description: 'd', category: 'utility', tags: [] } });
            assert(p.status === 201, `publish ${f}: ${p.status} ${JSON.stringify(p.body.error)}`);
            await call(`/v1/apps/${who.name}/${f}?mode=inline`, { token: who.token, headers: { Accept: 'text/html' } });   // assigns the label
        }
    });

    await test('FAILURE: every route asks for a sign-in, and the operator routes refuse an owner', async () => {
        assert((await call(`/v1/apps/${A.name}/${file}/domains`)).status === 401, 'refused with 401');
        assert((await call(`/v1/apps/${A.name}/${file}/domains`, { method: 'POST', body: { domain: 'x.example.com' } })).status === 401, 'refused with 401');
        assert((await call(`/v1/apps/${A.name}/${file}/domains`, { method: 'PATCH', body: { others: 'site' } })).status === 401, 'refused with 401');
        assert((await call(`/v1/apps/${A.name}/${file}/domains/x.example.com/check`, { method: 'POST', body: {} })).status === 401, 'refused with 401');
        assert((await call(`/v1/apps/${A.name}/${file}/domains/x.example.com`, { method: 'DELETE' })).status === 401, 'refused with 401');
        assert((await call('/v1/admin/app-domains', { token: A.token })).status === 403, 'refused with 403');
        assert((await call('/v1/admin/app-domains/x.example.com/decision', { token: A.token, method: 'POST', body: { decision: 'approve' } })).status === 403, 'refused with 403');
        assert((await call('/v1/admin/app-domains/x.example.com/suspend', { token: A.token, method: 'POST', body: { reason: 'Myself' } })).status === 403, 'refused with 403');
        assert((await call('/v1/admin/app-domains/x.example.com/resume', { token: A.token, method: 'POST', body: {} })).status === 403, 'refused with 403');
        assert((await call('/v1/admin/app-domains/x.example.com', { token: A.token, method: 'DELETE' })).status === 403, 'refused with 403');
    });

    await test('the owner reads the domains: self on a public node, ready, none yet', async () => {
        const r = await domainsOf(A.token);
        assert(r.status === 200, `${r.status} ${JSON.stringify(r.body.error)}`);
        const d = r.body.data;
        assert(d.mode === 'self' && d.ready === true && d.may_add_directly === true && d.domains.length === 0, JSON.stringify(d));
        assert(d.ipv4.includes(SERVER_IP) && d.certificates === true && /\/$/.test(d.app_url), JSON.stringify(d));
    });

    await test('FAILURE: a reserved name, the node\'s own name, another account\'s app', async () => {
        expectRefusal(await add(A.token, { domain: 'calendar.invalid' }), 400, 'INVALID_DOMAIN');
        expectRefusal(await add(A.token, { domain: `x.${APP_HOST}` }), 400, 'DOMAIN_OF_THIS_NODE');
        expectRefusal(await domainsOf(B.token), 404, 'NOT_FOUND');
        expectRefusal(await add(B.token, { domain: `b${stamp}.test` }), 404, 'NOT_FOUND');
    });

    await test('A adds a domain: 201, the TXT and A records to add, the owner\'s turn, the operators told; the app does not answer there yet', async () => {
        const r = await add(A.token, { domain: `https://${MAIN.toUpperCase()}/` });
        assert(r.status === 201 && r.body.data.outcome === 'added', `${r.status} ${JSON.stringify(r.body)}`);
        const d = r.body.data.domain;
        assert(d.domain === MAIN && d.state === 'waiting_dns' && d.primary === true && d.turn.whose === 'owner', JSON.stringify(d));
        assert(d.records.some((x: Body) => x.type === 'TXT' && x.name === `_aimeat.${MAIN}` && /^aimeat-verify=[0-9a-f]+$/.test(x.value)), JSON.stringify(d.records));
        assert(d.records.some((x: Body) => x.type === 'A' && x.value === SERVER_IP), JSON.stringify(d.records));
        const n = await call('/v1/notifications?limit=50', { token: op.token });
        assert(JSON.stringify(n.body).includes('app_domain_added'), 'the operator was not told');
        const page0 = await at(MAIN);
        // Until 2026-12-22 this read 404: a claimed name that led nowhere was silent. Decided 2026-12-22 (Jouni):
        // an unproven name never makes the node silent on that host, so it answers as it answers a name
        // nobody claimed. The claim serves no app there.
        const unclaimed = await at(`nobody${stamp}.test`);
        assert(page0.status === unclaimed.status && page0.body !== 'Nothing is served at this address.' && !page0.body.includes(APP_TEXT),
            `before its DNS was right: ${page0.status} (an unclaimed name: ${unclaimed.status}) ${page0.body.slice(0, 120)}`);
    });

    await test('FAILURE: another app cannot take the domain, and A cannot add it twice', async () => {
        expectRefusal(await call(`/v1/apps/${B.name}/${bFile}/domains`, { token: B.token, body: { domain: MAIN } }), 409, 'DOMAIN_TAKEN');
        expectRefusal(await add(A.token, { domain: MAIN }), 409, 'DOMAIN_ALREADY_ADDED');
    });

    await test('a pointing record elsewhere is seen and named; the owner\'s turn stays', async () => {
        dns[MAIN] = { a: ['198.51.100.7'], txt: [`aimeat-verify=${await tokenOf(MAIN)}`] };
        writeDns();
        const c = await check(MAIN);
        const d = c.body.data.domain;
        assert(c.status === 200 && d.state === 'waiting_dns' && d.dns.txt === true && d.dns.points_here === false, JSON.stringify(d.dns));
        assert(d.dns.foreign.includes('198.51.100.7') && d.turn.what.includes('198.51.100.7'), d.turn.what);
    });

    await test('FAILURE: the certificate task routes answer 404 without the token or with another', async () => {
        expectRefusal(await call('/v1/app-domains/task'), 404, 'NOT_FOUND');
        expectRefusal(await task(undefined, 'another-token-another-token-another'), 404, 'NOT_FOUND');
        expectRefusal(await call('/v1/app-domains/task', { token: A.token }), 404, 'NOT_FOUND');
    });

    await test('the records right: the node\'s turn, the task is asked for the certificate, then live and served', async () => {
        dns[MAIN] = { a: [SERVER_IP], txt: [`aimeat-verify=${await tokenOf(MAIN)}`] };
        writeDns();
        const c = await check(MAIN);
        assert(c.body.data.domain.state === 'waiting_certificate' && c.body.data.domain.turn.whose === 'node', JSON.stringify(c.body.data.domain.turn));
        const work = await task();
        assert(work.status === 200 && work.body.data.issue.includes(MAIN), JSON.stringify(work.body.data));
        const r = await task({ results: [{ domain: MAIN, outcome: 'issued', expires_at: '2027-03-01T00:00:00.000Z' }] });
        assert(r.status === 200 && r.body.data.applied.issued === 1, JSON.stringify(r.body));
        const d = (await domainsOf(A.token)).body.data.domains[0];
        assert(d.state === 'live' && d.served === true && d.certificate.expires_at.startsWith('2027-03-01'), JSON.stringify(d));
        const served = await at(MAIN);
        assert(served.status === 200 && served.body.includes(APP_TEXT), `served: ${served.status} ${served.body.slice(0, 200)}`);
        assert((await task()).body.data.keep.includes(MAIN), 'the task does not read its end date');
        const n = await call('/v1/notifications?limit=50', { token: A.token });
        assert(JSON.stringify(n.body).includes('app_domain_live'), 'the owner was not told it is live');
    });

    await test('the app\'s address on the app host still serves it; the domain describes itself as its own resource', async () => {
        const sites = await call('/v1/admin/subdomains', { token: op.token });
        const label: unknown = sites.body.data.sites.find((s: Body) => s.target === `${A.name}/${file}`)?.subdomain;
        assert(typeof label === 'string' && label.length > 0, JSON.stringify(sites.body.data).slice(0, 300));
        const r = await hostRequest(NODE, '/', `${label}.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': label, Accept: 'text/html' } });
        assert(r.status === 200 && r.body.includes(APP_TEXT), `${r.status}`);
        const meta = await at(MAIN, '/.well-known/oauth-protected-resource', 'application/json');
        assert(meta.status === 200 && meta.json<{ resource: string }>().resource.startsWith(`https://${MAIN}`), `${meta.status} ${meta.body.slice(0, 200)}`);
    });

    await test('sign-in: a redirect on the domain is bound to this app, and refused for another app', async () => {
        const q = (app: string) => `/v1/app-grants/authorize?app=${encodeURIComponent(app)}&response_type=code&redirect_uri=${encodeURIComponent(`https://${MAIN}/`)}&scope=memory:read&code_challenge=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG&code_challenge_method=S256&state=s`;
        const ok = await call(q(`${A.name}/${file}`));
        assert(ok.status === 302 && String(ok.headers.get('location')).includes('/v1/app-grant?req='), `own app: ${ok.status} ${JSON.stringify(ok.body)}`);
        expectRefusal(await call(q(`${B.name}/${bFile}`)), 400, 'INVALID_REDIRECT_URI');
    });

    await test('a second domain redirects to the primary one; set to "site" it serves the app itself', async () => {
        const r = await add(A.token, { domain: WWW });
        assert(r.status === 201 && r.body.data.domain.primary === false, JSON.stringify(r.body));
        await bringLive(WWW);
        const red = await at(WWW, '/path?x=1');
        assert(red.status === 301 && red.header('location') === `https://${MAIN}/path?x=1`, `${red.status} ${red.header('location')}`);
        const set = await call(`/v1/apps/${A.name}/${file}/domains`, { token: A.token, method: 'PATCH', body: { others: 'site' } });
        assert(set.status === 200 && set.body.data.domains.every((d: Body) => d.others === 'site'), JSON.stringify(set.body));
        const own = await at(WWW);
        assert(own.status === 200 && own.body.includes(APP_TEXT), `site: ${own.status}`);
    });

    await test('DNS pointing away: failing at once, the owner told, still served', async () => {
        dns[WWW] = { a: ['198.51.100.7'] };
        writeDns();
        const d = (await check(WWW)).body.data.domain;
        assert(d.state === 'failing' && d.failing_since && d.turn.whose === 'owner', JSON.stringify(d));
        const n = await call('/v1/notifications?limit=50', { token: A.token });
        assert(JSON.stringify(n.body).includes('app_domain_failing'), 'the owner was not told');
        assert((await at(WWW)).status === 200, 'not served while failing');
    });

    await test('the operator suspends at once and the domain answers 404; resumed, it serves again', async () => {
        expectRefusal(await call(`/v1/admin/app-domains/${MAIN}/suspend`, { token: op.token, body: {} }), 400, 'REASON_REQUIRED');
        const s = await call(`/v1/admin/app-domains/${MAIN}/suspend`, { token: op.token, body: { reason: 'A complaint to look into' } });
        assert(s.status === 200 && s.body.data.domain.state === 'suspended', JSON.stringify(s.body));
        assert((await at(MAIN)).status === 404, 'answered while suspended');
        const r = await call(`/v1/admin/app-domains/${MAIN}/resume`, { token: op.token, body: {} });
        assert(r.status === 200 && r.body.data.domain.state === 'live', JSON.stringify(r.body.data?.domain?.state));
        assert((await at(MAIN)).body.includes(APP_TEXT), 'not served after the resume');
    });

    await test('where an operator approves: no reason is refused, a reason asks, approved before the DNS, then it opens', async () => {
        const set = await call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path: 'app_domains.policy', value: 'operator' }] } });
        assert(set.status === 200, `config ${set.status} ${JSON.stringify(set.body.error)}`);
        expectRefusal(await add(A.token, { domain: ASKED }), 400, 'REASON_REQUIRED');
        const r = await add(A.token, { domain: ASKED, reason: 'Customers\' Christmas campaign', until: '2099-01-31' });
        assert(r.status === 202 && r.body.data.outcome === 'requested' && r.body.data.domain.approval.status === 'waiting', JSON.stringify(r.body));
        const q = await call('/v1/admin/app-domains?state=waiting_operator', { token: op.token });
        assert(q.status === 200 && q.body.data.domains.some((d: Body) => d.domain === ASKED) && q.body.data.counts.waiting_operator === 1, JSON.stringify(q.body.data?.counts));
        const n = await call('/v1/notifications?limit=50', { token: op.token });
        assert(JSON.stringify(n.body).includes('app_domain_requested'), 'the operator was not asked');
        expectRefusal(await call(`/v1/admin/app-domains/${ASKED}/decision`, { token: op.token, body: { decision: 'decline' } }), 400, 'NOTE_REQUIRED');
        const ok = await call(`/v1/admin/app-domains/${ASKED}/decision`, { token: op.token, body: { decision: 'approve' } });
        assert(ok.status === 200 && ok.body.data.domain.approval.status === 'approved' && ok.body.data.domain.state === 'waiting_dns', JSON.stringify(ok.body.data?.domain?.approval));
        await bringLive(ASKED);
        assert((await at(ASKED)).body.includes(APP_TEXT), 'the approved domain is not served');
    });

    await test('the seven MCP tools answer, and an owner\'s agent cannot decide', async () => {
        const ownAgent = await makeAgent(NODE, A, ['app:write', 'memory:read']);
        const own = await openSession(NODE, ownAgent.token);
        const opAgent = await makeAgent(NODE, op, ['operator:admin', 'app:write', 'memory:read']);
        const ops = await openSession(NODE, opAgent.token);
        const status = await callTool(own, 'aimeat_app_domain_status', { app: 'calendar' });
        assert(!status.isError && status.data.domains.length === 3, status.text.slice(0, 300));
        const added = await callTool(own, 'aimeat_app_domain_add', { app: 'calendar', domain: `mcp${stamp}.test`, reason: 'Added by the owner\'s AI' });
        assert(!added.isError && added.data.outcome === 'requested', added.text.slice(0, 300));
        const checked = await callTool(own, 'aimeat_app_domain_check', { app: 'calendar', domain: `mcp${stamp}.test` });
        assert(!checked.isError && checked.data.domain.state === 'waiting_dns', checked.text.slice(0, 300));
        const set = await callTool(own, 'aimeat_app_domain_set', { app: 'calendar', others: 'redirect' });
        assert(!set.isError && set.data.domains.every((d: Body) => d.others === 'redirect'), set.text.slice(0, 300));
        const refused = await callTool(own, 'aimeat_admin_domain_decide', { domain: `mcp${stamp}.test`, decision: 'approve' });
        // Without operator:admin the tool is not the agent's to call (SCOPE_DENIED); with it, an owner is refused (FORBIDDEN).
        assert(refused.isError && onSurface({ mcp: /^(SCOPE_DENIED|FORBIDDEN): /, cli: /^ACCESS_DENIED: Node operator required/ }).test(refused.text), refused.text.slice(0, 200));
        const list = await callTool(ops, 'aimeat_admin_domains', { state: 'waiting_operator' });
        assert(!list.isError && list.data.domains.some((d: Body) => d.domain === `mcp${stamp}.test`), list.text.slice(0, 300));
        const declined = await callTool(ops, 'aimeat_admin_domain_decide', { domain: `mcp${stamp}.test`, decision: 'decline', note: 'Not this one' });
        assert(!declined.isError && declined.data.domain.state === 'declined', declined.text.slice(0, 300));
        const removed = await callTool(own, 'aimeat_app_domain_remove', { app: 'calendar', domain: `mcp${stamp}.test` });
        assert(!removed.isError && removed.data.removed === `mcp${stamp}.test`, removed.text.slice(0, 300));
    });

    await test('over MCP a removed domain is gone from the owner\'s list, the status tool and the operator\'s list; another owner\'s agent cannot remove it', async () => {
        const GONE = `gone${stamp}.test`;
        const own = await openSession(NODE, (await makeAgent(NODE, A, ['app:write', 'memory:read'])).token);
        const other = await openSession(NODE, (await makeAgent(NODE, B, ['app:write', 'memory:read'])).token);
        const added = await callTool(own, 'aimeat_app_domain_add', { app: 'calendar', domain: GONE, reason: 'To be removed by the owner\'s AI' });
        assert(!added.isError, added.text.slice(0, 300));
        // Refusal: B's agent names B's own app and A's domain, and then A's app; both are not found, and A keeps the domain.
        const viaShop = await callTool(other, 'aimeat_app_domain_remove', { app: 'shop', domain: GONE });
        assert(viaShop.isError && /NOT_FOUND/.test(viaShop.text), viaShop.text.slice(0, 200));
        const viaCal = await callTool(other, 'aimeat_app_domain_remove', { app: 'calendar', domain: GONE });
        assert(viaCal.isError, viaCal.text.slice(0, 200));
        assert((await domainsOf(A.token)).body.data.domains.some((d: Body) => d.domain === GONE), 'the refused remove took A\'s domain away');
        const removed = await callTool(own, 'aimeat_app_domain_remove', { app: 'calendar', domain: GONE });
        assert(!removed.isError && removed.data.removed === GONE, removed.text.slice(0, 300));
        // Read-back on the three places the domain was listed.
        const rest = await domainsOf(A.token);
        assert(rest.status === 200 && !rest.body.data.domains.some((d: Body) => d.domain === GONE), `owner's list: ${JSON.stringify(rest.body.data.domains.map((d: Body) => d.domain))}`);
        const status = await callTool(own, 'aimeat_app_domain_status', { app: 'calendar' });
        assert(!status.isError && !status.data.domains.some((d: Body) => d.domain === GONE), status.text.slice(0, 300));
        const admin = await call('/v1/admin/app-domains', { token: op.token });
        assert(admin.status === 200 && !admin.body.data.domains.some((d: Body) => d.domain === GONE), JSON.stringify(admin.body.data.domains.map((d: Body) => d.domain)));
        const again = await callTool(own, 'aimeat_app_domain_remove', { app: 'calendar', domain: GONE });
        assert(again.isError && /NOT_FOUND/.test(again.text), `a second remove: ${again.text.slice(0, 200)}`);
    });

    await test('the owner removes a domain: it answers 404 at once and the task is told to delete its certificate', async () => {
        const r = await call(`/v1/apps/${A.name}/${file}/domains/${WWW}`, { token: A.token, method: 'DELETE' });
        assert(r.status === 200 && r.body.data.removed === WWW, JSON.stringify(r.body));
        assert((await at(WWW)).status === 404, 'answered after removal, while its certificate may still be on the server');
        const w = await task();
        assert(w.body.data.remove.includes(WWW), JSON.stringify(w.body.data));
        const rep = await task({ results: [{ domain: WWW, outcome: 'removed' }] });
        assert(rep.body.data.applied.removed === 1, JSON.stringify(rep.body));
        assert(!(await task()).body.data.remove.includes(WWW), 'still on the removal list');
    });

    await test('deleting the app removes its domains and hands their certificates to the task', async () => {
        const del = await call(`/v1/apps/${file}`, { token: A.token, method: 'DELETE' });
        assert(del.status === 200, `delete ${del.status} ${JSON.stringify(del.body.error)}`);
        const list = await call('/v1/admin/app-domains', { token: op.token });
        assert(!list.body.data.domains.some((d: Body) => d.owner === A.name), JSON.stringify(list.body.data.domains.map((d: Body) => d.domain)));
        assert((await at(MAIN)).status === 404, 'answered after the app was deleted');
        const w = await task();
        assert(w.body.data.remove.includes(MAIN) && w.body.data.remove.includes(ASKED), JSON.stringify(w.body.data));
    });
} finally {
    server.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 500));
    cleanup();
}
finish();
