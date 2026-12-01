/**
 * @file test/e2e-app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app on its own domain (services/app-domains/, wish-appille-oma-domain-fqdn).
 *
 *   The designed use: the owner adds a domain they hold to their app, the node shows the two DNS
 *   records, the owner adds them (the suite writes the node's DNS stand-in, app_domains.dns_fake), the
 *   node checks them, the server's certificate task (played by the suite over its token) gets the
 *   certificate, and the app then answers at that address: its page, its sign-in redirect bound to it,
 *   a second address redirecting to the primary one. A DNS record pointing away marks it failing; the
 *   operator suspends and resumes it; the owner removes it and the task is told to delete the
 *   certificate. On a node where an operator approves, the owner asks with a reason and the operator
 *   approves before the DNS is right. All seven MCP tools answer.
 *
 *   The refusals: a reserved name, one of the node's own names, another account's app, a name another
 *   app holds, a request without a reason where an operator approves, a decline without a note, the
 *   task routes without the token, an owner's agent deciding, and a sign-in redirect on the address
 *   for another app.
 *
 *   Self-spawns its own node, with the app origin provisioned and the DNS stand-in set.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-domains
 * @version-history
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

// Block 32600, shared with e2e-app-internet-opening: a lane runs one suite at a time (helpers/free-port.ts).
const PORT = String(suitePort(32600, process.env.E2E_BASE ?? `http://localhost:${process.env.AIMEAT_PORT ?? '80'}`));
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.domains.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-domains.db');
const DNS_PATH = resolve(process.cwd(), `test/.test-app-domains-dns-${PORT}.json`);
const SERVER_IP = '192.0.2.10';
const TASK_TOKEN = 'task-token-for-the-e2e-suite-0123456789';
const APP_TEXT = 'JOULUISA KALENTERI BODY';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
type Body = Record<string, any>;
async function call(path: string, opts: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: Body; headers: Headers }> {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const res = await fetch(BASE + path, {
        method, redirect: 'manual',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    let body: Body;
    try { body = JSON.parse(text) as Body; } catch { body = { _raw: text }; }
    return { status: res.status, body, headers: res.headers };
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** The owner's DNS, as the node's stand-in reads it (src/services/app-domains/dns.ts). */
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
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_APP_DOMAINS: 'auto', AIMEAT_APP_DOMAINS_IPV4: SERVER_IP,
        AIMEAT_APP_DOMAINS_TASK_TOKEN: TASK_TOKEN, AIMEAT_APP_DOMAINS_DNS_FAKE: DNS_PATH,
        AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '10000',
        AIMEAT_RL_BOARDS: '10000', AIMEAT_RL_CATALOGUE: '10000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the app domains node' });
}

async function main() {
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
    const domains = (token: string, f = file, owner = A?.name) => call(`/v1/apps/${owner}/${f}/domains`, { token });
    const add = (token: string, body: Body, f = file, owner = A?.name) => call(`/v1/apps/${owner}/${f}/domains`, { token, body });
    const check = (domain: string) => call(`/v1/apps/${A.name}/${file}/domains/${domain}/check`, { token: A.token, body: {} });
    const at = (host: string, path = '/', accept = 'text/html') => hostRequest(BASE, path, `${host}:${PORT}`, { headers: { Accept: accept } });
    const task = (body?: Body, token = TASK_TOKEN) => call('/v1/app-domains/task', { ...(body ? { body } : {}), headers: { Authorization: `Bearer ${token}` } });
    const tokenOf = async (domain: string) => {
        const d = (await domains(A.token)).body.data.domains.find((x: Body) => x.domain === domain);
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
            op = await registerOwner(BASE, `adop${stamp}`);
            assert(op.roles?.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
            A = await registerOwner(BASE, `ada${stamp}`);
            B = await registerOwner(BASE, `adb${stamp}`);
            for (const [who, f, text] of [[A, file, APP_TEXT], [B, bFile, 'SHOP']] as const) {
                const p = await call('/v1/apps', { token: who.token, body: { filename: f, content: b64(page(text)), name: f, description: 'd', category: 'utility', tags: [] } });
                assert(p.status === 201, `publish ${f}: ${p.status} ${JSON.stringify(p.body.error)}`);
                await call(`/v1/apps/${who.name}/${f}?mode=inline`, { token: who.token, headers: { Accept: 'text/html' } });   // assigns the label
            }
        });

        await test('the owner reads the addresses: self on a public node, ready, none yet', async () => {
            const r = await domains(A.token);
            assert(r.status === 200, `${r.status} ${JSON.stringify(r.body.error)}`);
            const d = r.body.data;
            assert(d.mode === 'self' && d.ready === true && d.may_add_directly === true && d.domains.length === 0, JSON.stringify(d));
            assert(d.ipv4.includes(SERVER_IP) && d.certificates === true, JSON.stringify(d));
        });

        await test('FAILURE: a reserved name, the node\'s own name, another account\'s app', async () => {
            const loc = await add(A.token, { domain: 'calendar.localhost' });
            assert(loc.status === 400 && loc.body.error?.code === 'INVALID_DOMAIN', `localhost: ${loc.status} ${JSON.stringify(loc.body.error)}`);
            const own = await add(A.token, { domain: `x.${APP_HOST}` });
            assert(own.status === 400 && own.body.error?.code === 'DOMAIN_OF_THIS_NODE', `own: ${own.status} ${JSON.stringify(own.body.error)}`);
            assert((await domains(B.token)).status === 404, 'B read A\'s addresses');
            const other = await add(B.token, { domain: `b${stamp}.test` });
            assert(other.status === 404, `B added to A's app: ${other.status}`);
        });

        await test('A adds an address: 201, the TXT and A records to add, the owner\'s turn, the operators told', async () => {
            const r = await add(A.token, { domain: `https://${MAIN.toUpperCase()}/` });
            assert(r.status === 201 && r.body.data.outcome === 'added', `${r.status} ${JSON.stringify(r.body)}`);
            const d = r.body.data.domain;
            assert(d.domain === MAIN && d.state === 'waiting_dns' && d.primary === true && d.turn.whose === 'owner', JSON.stringify(d));
            assert(d.records.some((x: Body) => x.type === 'TXT' && x.name === `_aimeat.${MAIN}` && /^aimeat-verify=[0-9a-f]+$/.test(x.value)), JSON.stringify(d.records));
            assert(d.records.some((x: Body) => x.type === 'A' && x.value === SERVER_IP), JSON.stringify(d.records));
            const n = await call('/v1/notifications?limit=50', { token: op.token });
            assert(JSON.stringify(n.body).includes('app_domain_added'), 'the operator was not told');
            // Nothing answers there yet: neither the app nor the node's own pages and sign-in.
            const page0 = await at(MAIN);
            assert(page0.status === 404 && page0.body === 'Nothing is served at this address.', `before its DNS was right: ${page0.status} ${page0.body.slice(0, 120)}`);
        });

        await test('FAILURE: another app cannot take the address, and A cannot add it twice', async () => {
            const b = await add(B.token, { domain: MAIN }, bFile, B.name);
            assert(b.status === 409 && b.body.error?.code === 'DOMAIN_TAKEN', `${b.status} ${JSON.stringify(b.body.error)}`);
            const again = await add(A.token, { domain: MAIN });
            assert(again.status === 409 && again.body.error?.code === 'DOMAIN_ALREADY_ADDED', `${again.status}`);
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
            const none = await call('/v1/app-domains/task');
            assert(none.status === 404, `no token: ${none.status}`);
            const wrong = await task(undefined, 'another-token-another-token-another');
            assert(wrong.status === 404, `wrong token: ${wrong.status}`);
            const nobody = await call('/v1/app-domains/task', { token: A.token });
            assert(nobody.status === 404, `a person's session: ${nobody.status}`);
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
            const d = (await domains(A.token)).body.data.domains[0];
            assert(d.state === 'live' && d.served === true && d.certificate.expires_at.startsWith('2027-03-01'), JSON.stringify(d));
            const served = await at(MAIN);
            assert(served.status === 200 && served.body.includes(APP_TEXT), `served: ${served.status} ${served.body.slice(0, 200)}`);
            assert((await task()).body.data.keep.includes(MAIN), 'the task does not read its end date');
            const n = await call('/v1/notifications?limit=50', { token: A.token });
            assert(JSON.stringify(n.body).includes('app_domain_live'), 'the owner was not told it is live');
        });

        await test('the app\'s address on the app host still serves it; the address describes itself as its own resource', async () => {
            const sites = await call('/v1/admin/subdomains', { token: op.token });
            const label: unknown = sites.body.data.sites.find((s: Body) => s.target === `${A.name}/${file}`)?.subdomain;
            assert(typeof label === 'string' && label.length > 0, JSON.stringify(sites.body.data).slice(0, 300));
            const r = await hostRequest(BASE, '/', `${label}.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1', 'x-subdomain': label, Accept: 'text/html' } });
            assert(r.status === 200 && r.body.includes(APP_TEXT), `${r.status}`);
            const meta = await at(MAIN, '/.well-known/oauth-protected-resource', 'application/json');
            assert(meta.status === 200 && meta.json<{ resource: string }>().resource.startsWith(`https://${MAIN}`), `${meta.status} ${meta.body.slice(0, 200)}`);
        });

        await test('sign-in: a redirect on the address is bound to this app, and refused for another app', async () => {
            const q = (app: string) => `/v1/app-grants/authorize?app=${encodeURIComponent(app)}&response_type=code&redirect_uri=${encodeURIComponent(`https://${MAIN}/`)}&scope=memory:read&code_challenge=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG&code_challenge_method=S256&state=s`;
            const ok = await call(q(`${A.name}/${file}`));
            assert(ok.status !== 400, `own app refused: ${ok.status} ${JSON.stringify(ok.body.error)}`);
            const bad = await call(q(`${B.name}/${bFile}`));
            assert(bad.status === 400 && bad.body.error?.code === 'INVALID_REDIRECT_URI', `another app: ${bad.status} ${JSON.stringify(bad.body.error)}`);
        });

        await test('a second address redirects to the primary one; set to "site" it serves the app itself', async () => {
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
            const c = await check(WWW);
            const d = c.body.data.domain;
            assert(d.state === 'failing' && d.failing_since && d.turn.whose === 'owner', JSON.stringify(d));
            const n = await call('/v1/notifications?limit=50', { token: A.token });
            assert(JSON.stringify(n.body).includes('app_domain_failing'), 'the owner was not told');
            assert((await at(WWW)).status === 200, 'not served while failing');
        });

        await test('the operator suspends at once, the address stops; resumed, it serves again', async () => {
            const no = await call(`/v1/admin/app-domains/${MAIN}/suspend`, { token: op.token, body: {} });
            assert(no.status === 400 && no.body.error?.code === 'REASON_REQUIRED', `${no.status}`);
            const s = await call(`/v1/admin/app-domains/${MAIN}/suspend`, { token: op.token, body: { reason: 'A complaint to look into' } });
            assert(s.status === 200 && s.body.data.domain.state === 'suspended', JSON.stringify(s.body));
            assert((await at(MAIN)).status === 404, 'answered while suspended');
            const r = await call(`/v1/admin/app-domains/${MAIN}/resume`, { token: op.token, body: {} });
            assert(r.status === 200 && r.body.data.domain.state === 'live', JSON.stringify(r.body.data?.domain?.state));
            assert((await at(MAIN)).body.includes(APP_TEXT), 'not served after the resume');
            const owner = await call(`/v1/admin/app-domains/${MAIN}/suspend`, { token: A.token, body: { reason: 'Myself' } });
            assert(owner.status === 403, `an owner suspended: ${owner.status}`);
        });

        await test('where an operator approves: no reason is refused, a reason asks, approved before the DNS, then it opens', async () => {
            const set = await call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path: 'app_domains.policy', value: 'operator' }] } });
            assert(set.status === 200, `config ${set.status} ${JSON.stringify(set.body.error)}`);
            const none = await add(A.token, { domain: ASKED });
            assert(none.status === 400 && none.body.error?.code === 'REASON_REQUIRED', `${none.status} ${JSON.stringify(none.body.error)}`);
            const r = await add(A.token, { domain: ASKED, reason: 'Customers\' Christmas campaign', until: '2099-01-31' });
            assert(r.status === 202 && r.body.data.outcome === 'requested' && r.body.data.domain.approval.status === 'waiting', JSON.stringify(r.body));
            const q = await call('/v1/admin/app-domains?state=waiting_operator', { token: op.token });
            assert(q.status === 200 && q.body.data.domains.some((d: Body) => d.domain === ASKED) && q.body.data.counts.waiting_operator === 1, JSON.stringify(q.body.data?.counts));
            assert((await call('/v1/admin/app-domains', { token: A.token })).status === 403, 'an owner read the operators\' list');
            const n = await call('/v1/notifications?limit=50', { token: op.token });
            assert(JSON.stringify(n.body).includes('app_domain_requested'), 'the operator was not asked');
            const noNote = await call(`/v1/admin/app-domains/${ASKED}/decision`, { token: op.token, body: { decision: 'decline' } });
            assert(noNote.status === 400 && noNote.body.error?.code === 'NOTE_REQUIRED', `${noNote.status}`);
            const ok = await call(`/v1/admin/app-domains/${ASKED}/decision`, { token: op.token, body: { decision: 'approve' } });
            assert(ok.status === 200 && ok.body.data.domain.approval.status === 'approved' && ok.body.data.domain.state === 'waiting_dns', JSON.stringify(ok.body.data?.domain?.approval));
            await bringLive(ASKED);
            assert((await at(ASKED)).body.includes(APP_TEXT), 'the approved address is not served');
        });

        await test('the seven MCP tools answer, and an owner\'s agent cannot decide', async () => {
            const ownAgent = await makeAgent(BASE, A, ['app:write', 'memory:read']);
            const own = await openSession(BASE, ownAgent.token);
            const opAgent = await makeAgent(BASE, op, ['operator:admin', 'app:write', 'memory:read']);
            const ops = await openSession(BASE, opAgent.token);
            const status = await callTool(own, 'aimeat_app_domain_status', { app: 'calendar' });
            assert(!status.isError && status.data.domains.length === 3, status.text.slice(0, 300));
            const added = await callTool(own, 'aimeat_app_domain_add', { app: 'calendar', domain: `mcp${stamp}.test`, reason: 'Added by the owner\'s AI' });
            assert(!added.isError && added.data.outcome === 'requested', added.text.slice(0, 300));
            const checked = await callTool(own, 'aimeat_app_domain_check', { app: 'calendar', domain: `mcp${stamp}.test` });
            assert(!checked.isError && checked.data.domain.state === 'waiting_dns', checked.text.slice(0, 300));
            const set = await callTool(own, 'aimeat_app_domain_set', { app: 'calendar', others: 'redirect' });
            assert(!set.isError && set.data.domains.every((d: Body) => d.others === 'redirect'), set.text.slice(0, 300));
            const refused = await callTool(own, 'aimeat_admin_domain_decide', { domain: `mcp${stamp}.test`, decision: 'approve' });
            assert(refused.isError, 'an owner\'s agent decided');
            const list = await callTool(ops, 'aimeat_admin_domains', { state: 'waiting_operator' });
            assert(!list.isError && list.data.domains.some((d: Body) => d.domain === `mcp${stamp}.test`), list.text.slice(0, 300));
            const declined = await callTool(ops, 'aimeat_admin_domain_decide', { domain: `mcp${stamp}.test`, decision: 'decline', note: 'Not this one' });
            assert(!declined.isError && declined.data.domain.state === 'declined', declined.text.slice(0, 300));
            const removed = await callTool(own, 'aimeat_app_domain_remove', { app: 'calendar', domain: `mcp${stamp}.test` });
            assert(!removed.isError && removed.data.removed === `mcp${stamp}.test`, removed.text.slice(0, 300));
        });

        await test('the owner removes an address: it stops at once and the task is told to delete its certificate', async () => {
            const r = await call(`/v1/apps/${A.name}/${file}/domains/${WWW}`, { token: A.token, method: 'DELETE' });
            assert(r.status === 200 && r.body.data.removed === WWW, JSON.stringify(r.body));
            assert((await at(WWW)).status === 404, 'answered after removal, while its certificate may still be on the server');
            const w = await task();
            assert(w.body.data.remove.includes(WWW), JSON.stringify(w.body.data));
            const rep = await task({ results: [{ domain: WWW, outcome: 'removed' }] });
            assert(rep.body.data.applied.removed === 1, JSON.stringify(rep.body));
            assert(!(await task()).body.data.remove.includes(WWW), 'still on the removal list');
        });

        await test('deleting the app removes its addresses and hands their certificates to the task', async () => {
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
    console.log(`\n  ${passed} passed, ${failed} failed\n`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
