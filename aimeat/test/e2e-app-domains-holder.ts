/**
 * @file test/e2e-app-domains-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who holds an app's own domain, and what a removal leaves behind (services/app-domains/,
 *   security review portion 30). The attack side: a name nobody proved never reaches the certificate
 *   task's removal list, never blocks its real holder, and never makes the node silent on a host it
 *   answers; an operator's suspension stands when the name comes back; a former owner has no control
 *   after a transfer; an approval reaches the request the operator read; the limits hold for adds
 *   made at once; an internal address and the certificate task's own error are not the owner's to read.
 *   The use side, in the same tests: the owner adds, proves, serves and removes a domain, its real
 *   certificate is deleted, the new owner manages a moved domain, and an operator resumes a name.
 *
 *   Self-spawns its own node, with the app origin provisioned and the DNS stand-in set, as
 *   e2e-app-domains does.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-domains-holder
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, fix unit FY1).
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
import { assert, expectRefusal, finish, json, test } from './helpers/harness.js';

// Block 32600, shared with e2e-app-domains: a lane runs one suite at a time (helpers/free-port.ts).
const PORT = String(suitePort(32600, process.env.E2E_BASE ?? `http://localhost:${process.env.AIMEAT_PORT ?? '80'}`));
const NODE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.holder.test';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-domains-holder.db');
const DNS_PATH = resolve(process.cwd(), `test/.test-app-domains-holder-dns-${PORT}.json`);
const SERVER_IP = '192.0.2.10';
const TASK_TOKEN = 'task-token-for-the-holder-suite-0123456789';
const SILENT = 'Nothing is served at this address.';

type Body = Record<string, any>;
type Who = Awaited<ReturnType<typeof registerOwner>>;
const call = (path: string, opts: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}) =>
    json<Body>(NODE + path, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), redirect: 'manual', retry429: false,
        headers: { Accept: 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });

/** Every owner's DNS, as the node's stand-in reads it (src/services/app-domains/internal/dns.ts). */
const dns: Record<string, { a?: string[]; aaaa?: string[]; cname?: string | null; txt?: string[] }> = {};
const writeDns = () => writeFileSync(DNS_PATH, JSON.stringify(dns));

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
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: NODE, AIMEAT_NODE_ID: 'aimeat-local-001-dev',
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true', AIMEAT_ANONYMOUS: 'false',
        AIMEAT_APP_DOMAINS: 'auto', AIMEAT_APP_DOMAINS_IPV4: SERVER_IP, AIMEAT_APP_DOMAINS_MAX_PER_APP: '3', AIMEAT_APP_DOMAINS_MAX_PER_OWNER: '20',
        AIMEAT_APP_DOMAINS_TASK_TOKEN: TASK_TOKEN, AIMEAT_APP_DOMAINS_DNS_FAKE: DNS_PATH,
        AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '10000',
        AIMEAT_RL_BOARDS: '10000', AIMEAT_RL_CATALOGUE: '10000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, NODE, { label: 'the domain holder node' });
}

const server = await startServer();
const stamp = Date.now() % 100000;
let op!: Who;
let alice!: Who;
let bob!: Who;
let carol!: Who;
let dave!: Who;
const page = (text: string) => Buffer.from(`<!DOCTYPE html><html><head><title>${text}</title></head><body><h1>${text}</h1></body></html>`, 'utf8').toString('base64');
async function publish(who: Who, filename: string): Promise<string> {
    const p = await call('/v1/apps', { token: who.token, body: { filename, content: page(`${who.name} ${filename}`), name: filename, description: 'd', category: 'utility', tags: [] } });
    assert(p.status === 201, `publish ${filename}: ${p.status} ${JSON.stringify(p.body.error)}`);
    // Opening the app assigns its label and sends the browser to its own origin, whose page names its stable id.
    await call(`/v1/apps/${who.name}/${filename}?mode=inline`, { token: who.token, headers: { Accept: 'text/html' } });
    const sites = await call('/v1/admin/subdomains', { token: op.token });
    const label = String(sites.body.data.sites.find((s: Body) => s.target === `${who.name}/${filename}`)?.subdomain);
    const html = (await hostRequest(NODE, '/', `${label}.${APP_HOST}:${PORT}`, { headers: { Accept: 'text/html' } })).body;
    const ref = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    return ref ? String((JSON.parse(ref[1]!) as { stable_id?: string }).stable_id ?? '') : '';
}
const add = (who: Who, file: string, body: Body) => call(`/v1/apps/${who.name}/${file}/domains`, { token: who.token, body });
const list = async (who: Who, file: string): Promise<Body[]> => (await call(`/v1/apps/${who.name}/${file}/domains`, { token: who.token })).body.data.domains;
const one = async (who: Who, file: string, domain: string) => (await list(who, file)).find(d => d.domain === domain);
const check = (who: Who, file: string, domain: string) => call(`/v1/apps/${who.name}/${file}/domains/${domain}/check`, { token: who.token, body: {} });
const remove = (who: Who, file: string, domain: string) => call(`/v1/apps/${who.name}/${file}/domains/${domain}`, { token: who.token, method: 'DELETE' });
const admin = (path: string, body?: Body) => call(`/v1/admin/app-domains${path}`, { token: op.token, ...(body ? { body } : {}) });
const at = (host: string) => hostRequest(NODE, '/', `${host}:${PORT}`, { headers: { Accept: 'text/html' } });
const task = (body?: Body) => call('/v1/app-domains/task', { ...(body ? { body } : {}), headers: { Authorization: `Bearer ${TASK_TOKEN}` } });
const txtOf = (d: Body): string => String(d.records.find((r: Body) => r.type === 'TXT').value);
/** The holder puts the records in place, the node checks, and the task gets the certificate. */
async function bringLive(who: Who, file: string, domain: string) {
    dns[domain] = { a: [SERVER_IP], txt: [txtOf((await one(who, file, domain))!)] };
    writeDns();
    const c = await check(who, file, domain);
    assert(c.status === 200, `check ${domain}: ${c.status} ${JSON.stringify(c.body.error)}`);
    const r = await task({ results: [{ domain, outcome: 'issued', expires_at: '2099-03-01T00:00:00.000Z' }] });
    assert(r.status === 200 && r.body.data.applied.issued === 1, `report ${domain}: ${JSON.stringify(r.body)}`);
}
const notices = async (who: Who) => JSON.stringify((await call('/v1/notifications?limit=100', { token: who.token })).body);

try {
    console.log('\n=== Who holds an own domain ===\n');

    await test('setup: an operator, and four owners with an app each', async () => {
        op = await registerOwner(NODE, `hoop${stamp}`);
        assert(op.roles?.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
        [alice, bob, carol, dave] = [await registerOwner(NODE, `alice${stamp}`), await registerOwner(NODE, `bob${stamp}`), await registerOwner(NODE, `carol${stamp}`), await registerOwner(NODE, `dave${stamp}`)];
        for (const who of [alice, bob, carol, dave]) await publish(who, 'shop.html');
        await publish(alice, 'notes.html');
    });

    await test('ATTACK: a domain nobody proved, added and removed, is never on the certificate task\'s removal list', async () => {
        const other = `other-site${stamp}.test`;
        assert((await add(alice, 'shop.html', { domain: other })).status === 201, 'the add itself is allowed');
        const gone = await remove(alice, 'shop.html', other);
        assert(gone.status === 200 && gone.body.data.removed === other, JSON.stringify(gone.body));
        assert(!(await one(alice, 'shop.html', other)), 'still listed');
        const work = await task();
        assert(work.status === 200 && !work.body.data.remove.includes(other), `the task was told to delete the certificate of a name it never got: ${JSON.stringify(work.body.data)}`);
    });

    await test('ATTACK: a report says "issued" for a name nobody proved; it is not served and not listed for removal', async () => {
        const claim = `claim${stamp}.test`;
        assert((await add(alice, 'shop.html', { domain: claim })).status === 201, 'add');
        const r = await task({ results: [{ domain: claim, outcome: 'issued', expires_at: '2099-03-01T00:00:00.000Z' }] });
        assert(r.status === 200 && r.body.data.applied.issued === 0, `applied: ${JSON.stringify(r.body.data)}`);
        const d = await one(alice, 'shop.html', claim);
        assert(d?.state === 'waiting_dns' && d.certificate.status === 'none', JSON.stringify(d?.certificate));
        assert((await remove(alice, 'shop.html', claim)).status === 200, 'remove');
        assert(!(await task()).body.data.remove.includes(claim), 'on the removal list');
    });

    await test('USE: a proven domain is served, and once removed its real certificate is deleted by the task', async () => {
        const own = `own${stamp}.test`;
        assert((await add(alice, 'shop.html', { domain: own })).status === 201, 'add');
        await bringLive(alice, 'shop.html', own);
        const served = await at(own);
        assert(served.status === 200 && served.body.includes(`${alice.name} shop.html`), `served: ${served.status}`);
        assert((await remove(alice, 'shop.html', own)).status === 200, 'remove');
        assert((await task()).body.data.remove.includes(own), 'its certificate is not on the list');
        const silent = await at(own);
        assert(silent.status === 404 && silent.body === SILENT, `after the removal: ${silent.status}`);
        assert((await task({ results: [{ domain: own, outcome: 'removed' }] })).body.data.applied.removed === 1, 'the report');
        assert(!(await task()).body.data.remove.includes(own), 'still listed after the report');
    });

    await test('ATTACK: a name that leads to an address and is not proven does not make the node silent on that host', async () => {
        const alias = `intranet${stamp}.test`;
        dns[alias] = { a: ['10.0.0.7'], cname: `node7.corp${stamp}.test` };
        writeDns();
        const before = await at(alias);
        assert(before.body !== SILENT, `the node answers on its alias: ${before.status}`);
        const r = await add(bob, 'shop.html', { domain: alias });
        assert(r.status === 201 && r.body.data.domain.state === 'waiting_dns', JSON.stringify(r.body));
        const after = await at(alias);
        assert(after.status === before.status && after.body !== SILENT, `one add took the node down on that host: ${after.status} ${after.body.slice(0, 80)}`);
    });

    await test('ATTACK: the check does not show an address of the internal network, nor the name that led to it', async () => {
        const alias = `intranet${stamp}.test`;
        const d = await one(bob, 'shop.html', alias);
        assert(d && d.dns.points_here === false && d.dns.foreign.length === 1, JSON.stringify(d?.dns));
        assert(!JSON.stringify(d).includes('10.0.0.7') && !JSON.stringify(d).includes('corp'), `shown: ${JSON.stringify(d!.dns)}`);
        // USE: a public address elsewhere is named, so the owner can fix the record.
        dns[alias] = { a: ['198.51.100.7'] };
        writeDns();
        const c = await check(bob, 'shop.html', alias);
        assert(c.status === 200 && c.body.data.domain.turn.what.includes('198.51.100.7'), JSON.stringify(c.body.data?.domain?.dns));
        assert((await remove(bob, 'shop.html', alias)).status === 200, 'remove');
    });

    await test('an unproven claim does not keep a domain from its holder, and naming a domain takes no claim away', async () => {
        const name = `shop-of-carol${stamp}.test`;
        assert((await add(bob, 'shop.html', { domain: name })).status === 201, 'bob names it first');
        const refused = await add(carol, 'shop.html', { domain: name });
        expectRefusal(refused, 409, 'DOMAIN_TAKEN');
        assert(await one(bob, 'shop.html', name), 'naming it took bob\'s claim away');
        const token = /aimeat-verify=[0-9a-f]+/.exec(String(refused.body.error.message))?.[0];
        const proof = refused.body.error.details?.proof;
        assert(!!token && proof?.value === token && proof.name === `_aimeat.${name}`, `the refusal does not name the proof: ${JSON.stringify(refused.body.error)}`);
        // Carol holds the domain: only she can write its TXT record.
        dns[name] = { a: [SERVER_IP], txt: [token!] };
        writeDns();
        const mine = await add(carol, 'shop.html', { domain: name });
        assert(mine.status === 201 && mine.body.data.domain.state === 'waiting_certificate', JSON.stringify(mine.body));
        assert(!(await one(bob, 'shop.html', name)) && (await notices(bob)).includes('app_domain_removed'), 'bob still has it, or was not told');
        await bringLive(carol, 'shop.html', name);
        assert((await at(name)).body.includes(`${carol.name} shop.html`), 'carol\'s app is not served');
        // Bob names it again: carol's record still proves it, so it stays hers.
        expectRefusal(await add(bob, 'shop.html', { domain: name }), 409, 'DOMAIN_TAKEN');
        assert((await one(carol, 'shop.html', name))?.state === 'live', 'carol lost it');
    });

    await test('a domain that changed hands goes to the account that proves it now; the earlier one keeps it as long as its own record stands', async () => {
        const name = `moved${stamp}.test`;
        assert((await add(bob, 'shop.html', { domain: name })).status === 201, 'bob adds it');
        await bringLive(bob, 'shop.html', name);
        const bobs = dns[name].txt![0];
        const token = /aimeat-verify=[0-9a-f]+/.exec(String((await add(dave, 'shop.html', { domain: name })).body.error?.message))![0];
        dns[name] = { a: [SERVER_IP], txt: [bobs, token] };
        writeDns();
        expectRefusal(await add(dave, 'shop.html', { domain: name }), 409, 'DOMAIN_TAKEN');
        // Bob's record goes: his address is served on (the decided rule), until another account proves the name.
        dns[name] = { a: [SERVER_IP], txt: [] };
        writeDns();
        assert((await check(bob, 'shop.html', name)).body.data.domain.state === 'live', 'a lost proof record took a served address down');
        dns[name] = { a: [SERVER_IP], txt: [token] };
        writeDns();
        assert((await add(dave, 'shop.html', { domain: name })).status === 201, 'dave proved it');
        await task({ results: [{ domain: name, outcome: 'issued', expires_at: '2099-03-01T00:00:00.000Z' }] });
        assert((await at(name)).body.includes(`${dave.name} shop.html`), 'dave\'s app is not served');
        assert(!(await task()).body.data.remove.includes(name), 'the certificate in use is on the removal list');
    });

    await test('ATTACK: an owner removes a suspended domain and adds it again; it stays suspended until an operator resumes it', async () => {
        const name = `stopped${stamp}.test`;
        assert((await add(alice, 'shop.html', { domain: name })).status === 201, 'add');
        await bringLive(alice, 'shop.html', name);
        assert((await admin(`/${name}/suspend`, { reason: 'A complaint about this page' })).status === 200, 'suspend');
        assert((await remove(alice, 'shop.html', name)).status === 200, 'USE: the owner may remove it');
        const again = await add(alice, 'shop.html', { domain: name });
        assert(again.status === 201 && again.body.data.domain.state === 'suspended', `back without the suspension: ${JSON.stringify(again.body.data?.domain?.state)}`);
        assert(again.body.data.domain.turn.whose === 'operator', JSON.stringify(again.body.data.domain.turn));
        dns[name] = { a: [SERVER_IP], txt: [txtOf(again.body.data.domain)] };
        writeDns();
        assert((await check(alice, 'shop.html', name)).body.data.domain.state === 'suspended', 'the check lifted it');
        assert((await at(name)).status === 404, 'served while suspended');
        const res = await admin(`/${name}/resume`, {});
        assert(res.status === 200 && res.body.data.domain.state === 'waiting_certificate', JSON.stringify(res.body));
        await task({ results: [{ domain: name, outcome: 'issued', expires_at: '2099-03-01T00:00:00.000Z' }] });
        assert((await at(name)).body.includes(`${alice.name} shop.html`), 'USE: not served after the resume');
        // Resumed, it comes back without a suspension.
        assert((await remove(alice, 'shop.html', name)).status === 200, 'remove');
        assert((await add(alice, 'shop.html', { domain: name })).body.data.domain.state !== 'suspended', 'a lifted suspension came back');
        assert((await remove(alice, 'shop.html', name)).status === 200, 'remove');
    });

    await test('the suspension stands for another account too, and an operator lifts one of a name without an address', async () => {
        const name = `stopped-b${stamp}.test`;
        assert((await add(alice, 'shop.html', { domain: name })).status === 201, 'add');
        assert((await admin(`/${name}/suspend`, { reason: 'Written to alice only' })).status === 200, 'suspend');
        assert((await remove(alice, 'shop.html', name)).status === 200, 'remove');
        const bobs = await add(bob, 'shop.html', { domain: name });
        assert(bobs.status === 201 && bobs.body.data.domain.state === 'suspended', JSON.stringify(bobs.body.data?.domain?.state));
        assert(!JSON.stringify(bobs.body).includes('Written to alice only'), 'bob read the reason written to alice');
        // While the name has an address it is one row of the operators' list, with the reason, not two.
        const asRow = (await admin('')).body.data;
        assert(asRow.domains.find((d: Body) => d.domain === name)?.suspended.reason === 'Written to alice only' && !asRow.kept_suspensions.some((k: Body) => k.domain === name), JSON.stringify(asRow.kept_suspensions));
        assert((await remove(bob, 'shop.html', name)).status === 200, 'remove');
        const kept = (await admin('')).body.data.kept_suspensions;
        assert(kept.some((k: Body) => k.domain === name && k.reason === 'Written to alice only'), JSON.stringify(kept));
        const lifted = await admin(`/${name}/resume`, {});
        assert(lifted.status === 200 && lifted.body.data.released === name, JSON.stringify(lifted.body));
        assert((await add(bob, 'shop.html', { domain: name })).body.data.domain.state === 'waiting_dns', 'still suspended');
        assert((await remove(bob, 'shop.html', name)).status === 200, 'remove');
        expectRefusal(await admin(`/${name}/resume`, {}), 404, 'NOT_FOUND');
    });

    await test('a transfer that moves the domains: the new owner manages the domain, the former owner cannot', async () => {
        const file = `game${stamp}.html`;
        const id = await publish(alice, file);
        assert(/^app_/.test(id), `no stable id: ${id}`);
        const name = `game${stamp}.test`;
        assert((await add(alice, file, { domain: name })).status === 201, 'add');
        await bringLive(alice, file, name);
        const offer = await call(`/v1/apps/${id}/transfer`, { token: alice.token, body: { to: dave.name, choices: { domains: 'move' } } });
        assert(offer.status === 201, `offer: ${offer.status} ${JSON.stringify(offer.body.error)}`);
        const acc = await call(`/v1/apps/${id}/transfer/accept`, { token: dave.token, body: {} });
        assert(acc.status === 200 && acc.body.data.failed.length === 0, `accept: ${JSON.stringify(acc.body)}`);
        expectRefusal(await remove(alice, file, name), 404, 'NOT_FOUND');
        const d = await one(dave, file, name);
        assert(d?.owner === dave.name && d.app === `${dave.name}/${file}` && d.state === 'live', JSON.stringify({ owner: d?.owner, app: d?.app, state: d?.state }));
        const served = await at(name);
        assert(served.status === 200 && served.body.includes(file), `the moved domain is not served: ${served.status}`);
        assert((await check(dave, file, name)).status === 200, 'the new owner cannot check it');
        assert((await remove(dave, file, name)).status === 200 && !(await one(dave, file, name)), 'the new owner cannot remove it');
    });

    await test('a removal and a check ask the app in the address, on REST and over MCP', async () => {
        const name = `notes${stamp}.test`;
        assert((await add(alice, 'notes.html', { domain: name })).status === 201, 'add');
        expectRefusal(await remove(alice, 'shop.html', name), 404, 'NOT_FOUND');
        expectRefusal(await check(alice, 'shop.html', name), 404, 'NOT_FOUND');
        const s = await openSession(NODE, (await makeAgent(NODE, alice, ['app:write', 'memory:read'])).token);
        const wrong = await callTool(s, 'aimeat_app_domain_remove', { app: 'shop', domain: name });
        assert(wrong.isError && wrong.text.startsWith('NOT_FOUND'), wrong.text.slice(0, 200));
        assert(await one(alice, 'notes.html', name), 'the refused removal took it away');
        const right = await callTool(s, 'aimeat_app_domain_remove', { app: 'notes', domain: `${name}.` });
        assert(!right.isError && right.data.removed === name, right.text.slice(0, 200));
        assert(!(await one(alice, 'notes.html', name)), 'still listed');
    });

    await test('the certificate task\'s own error is the operators\' to read; the owner reads what to do', async () => {
        const name = `certless${stamp}.test`;
        assert((await add(dave, 'shop.html', { domain: name })).status === 201, 'add');
        dns[name] = { a: [SERVER_IP], txt: [txtOf((await one(dave, 'shop.html', name))!)] };
        writeDns();
        assert((await check(dave, 'shop.html', name)).body.data.domain.state === 'waiting_certificate', 'check');
        const r = await task({ results: [{ domain: name, outcome: 'failed', error: 'Detail: 203.0.113.99 host edge-7 refused' }] });
        assert(r.body.data.applied.failed === 1, JSON.stringify(r.body));
        const mine = await one(dave, 'shop.html', name);
        assert(mine && !JSON.stringify(mine).includes('edge-7'), `the owner reads it: ${JSON.stringify(mine?.certificate)}`);
        assert(mine!.certificate.status === 'failed' && String(mine!.certificate.last_error).includes('CAA'), 'the owner reads nothing to act on');
        const theirs = (await admin('')).body.data.domains.find((d: Body) => d.domain === name);
        assert(theirs.certificate.last_error.includes('edge-7') && JSON.stringify(theirs.history).includes('edge-7'), 'USE: the operator lost the error');
        assert((await remove(dave, 'shop.html', name)).status === 200, 'remove');
    });

    await test('ATTACK: many adds at the same moment do not pass the limit of domains per app', async () => {
        // An owner with no domain yet: the places are all free when the twelve arrive.
        const erin = await registerOwner(NODE, `erin${stamp}`);
        await publish(erin, 'shop.html');
        const names = Array.from({ length: 12 }, (_, i) => `burst${i}-${stamp}.test`);
        const answers = await Promise.all(names.map(domain => add(erin, 'shop.html', { domain })));
        const held = await list(erin, 'shop.html');
        assert(held.length <= 3, `the limit is 3 and the app has ${held.length}`);
        assert(held.length === 3, `USE: the places are used: ${held.length}`);
        const over = answers.find(a => a.status === 409);
        expectRefusal(over!, 409, 'TOO_MANY_DOMAINS');
    });

    await test('an answer of many addresses is kept short, and still decides that the name points elsewhere', async () => {
        const name = `wide${stamp}.test`;
        dns[name] = { a: Array.from({ length: 600 }, (_, i) => `198.51.${100 + Math.floor(i / 250)}.${(i % 250) + 1}`) };
        writeDns();
        const r = await add(dave, 'shop.html', { domain: name });
        const d = r.body.data.domain;
        assert(r.status === 201 && d.dns.points_here === false, JSON.stringify(r.body).slice(0, 200));
        assert(d.dns.a.length <= 20 && d.dns.foreign.length <= 20, `kept ${d.dns.a.length} and ${d.dns.foreign.length}`);
        assert((await remove(dave, 'shop.html', name)).status === 200, 'remove');
    });

    await test('an approval reaches the request the operator read, and no request made after it', async () => {
        const set = await call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path: 'app_domains.policy', value: 'operator' }] } });
        assert(set.status === 200, `config ${set.status}`);
        const name = `asked${stamp}.test`;
        assert((await add(dave, 'shop.html', { domain: name, reason: 'A month of campaign', until: '2098-01-31' })).status === 202, 'ask');
        const read = (await admin('?state=waiting_operator')).body.data.domains.find((d: Body) => d.domain === name);
        assert(read.approval.request_id, `the request has no name: ${JSON.stringify(read.approval)}`);
        // The owner swaps it for one with no end date, after the operator read the list.
        assert((await remove(dave, 'shop.html', name)).status === 200, 'remove');
        assert((await add(dave, 'shop.html', { domain: name, reason: 'For ever, for something else' })).status === 202, 'ask again');
        expectRefusal(await admin(`/${name}/decision`, { decision: 'approve', request_id: read.approval.request_id }), 409, 'REQUEST_CHANGED');
        assert((await one(dave, 'shop.html', name))?.approval.status === 'waiting', 'the refused approval was written');
        const s = await openSession(NODE, (await makeAgent(NODE, op, ['operator:admin', 'memory:read'])).token);
        const stale = await callTool(s, 'aimeat_admin_domain_decide', { domain: name, decision: 'approve', request_id: read.approval.request_id });
        assert(stale.isError && stale.text.startsWith('REQUEST_CHANGED'), stale.text.slice(0, 200));
        const now = (await admin('?state=waiting_operator')).body.data.domains.find((d: Body) => d.domain === name);
        const ok = await callTool(s, 'aimeat_admin_domain_decide', { domain: name, decision: 'approve', request_id: now.approval.request_id });
        assert(!ok.isError && ok.data.domain.approval.status === 'approved', ok.text.slice(0, 200));
        assert((await one(dave, 'shop.html', name))?.approval.status === 'approved', 'USE: the approval was not stored');
    });

    await test('ATTACK: checks in a loop meet a limit of their own, on REST and over MCP together', async () => {
        const name = `asked${stamp}.test`;
        const agent = await makeAgent(NODE, dave, ['app:write', 'memory:read']);
        const path = `/v1/apps/${dave.name}/shop.html/domains/${name}/check`;
        const s = await openSession(NODE, agent.token);
        const first = await callTool(s, 'aimeat_app_domain_check', { app: 'shop', domain: name });
        assert(!first.isError && first.data.domain.domain === name, `USE: one check: ${first.text.slice(0, 200)}`);
        let last = await call(path, { token: agent.token, body: {} });
        assert(last.status === 200, `USE: a second one: ${last.status}`);
        for (let i = 0; i < 30 && last.status === 200; i++) last = await call(path, { token: agent.token, body: {} });
        expectRefusal(last, 429, 'RATE_LIMITED');
        const viaMcp = await callTool(s, 'aimeat_app_domain_check', { app: 'shop', domain: name });
        assert(viaMcp.isError && viaMcp.text.startsWith('RATE_LIMITED'), viaMcp.text.slice(0, 200));
        assert((await one(dave, 'shop.html', name))?.domain === name, 'USE: reading is not limited');
    });
} finally {
    server.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 500));
    cleanup();
}
finish();
