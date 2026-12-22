/**
 * @file test/e2e-redirect-app-deleted.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's redirect whose app is deleted, over HTTP and MCP (Jouni, 2026-12-22;
 *   services/subdomain/app-redirects.ts).
 *
 *   The operator points an address at an owner's app. The owner deletes the app over MCP: the redirect
 *   stays and still answers 301, every operator reads one notice that names it, and the list over REST
 *   and MCP says since when it leads to nothing. Another owner publishes an app of the same file name
 *   and does not get the address the redirect leads to. The first owner publishes the app again and the
 *   redirect works as before, the mark gone. A redirect the operator points elsewhere loses its mark.
 *   No app answers on the node's own domain at any step.
 *
 *   Runs its own node, with the app origin on: an app has an address of its own only there.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=redirect-app-deleted
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, decision 5).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { hostRequest } from './helpers/host-request.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { suitePort } from './helpers/free-port.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, json, test } from './helpers/harness.js';

// Block 32600, shared with e2e-app-domains: a lane runs one suite at a time (helpers/free-port.ts).
const PORT = String(suitePort(32600, process.env.E2E_BASE ?? `http://localhost:${process.env.AIMEAT_PORT ?? '80'}`));
const NODE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.redirect.test';
const DB_PATH = resolve(process.cwd(), 'test/.test-redirect-app-deleted.db');
const stamp = Date.now() % 100000;

type Body = Record<string, any>;
type Who = Awaited<ReturnType<typeof registerOwner>>;
const call = (path: string, opts: { token?: string; body?: unknown; method?: string } = {}) => json<Body>(NODE + path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), redirect: 'manual',
    headers: { Accept: 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

function cleanup() {
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* the next run deletes it */ }
    }
}
async function startServer(): Promise<ChildProcess> {
    cleanup();
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: NODE, AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true', AIMEAT_ANONYMOUS: 'false',
        AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '10000', AIMEAT_RL_CATALOGUE: '10000',
        AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000', AIMEAT_DEFAULT_AGENT_SCOPES: '*',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, NODE, { label: 'the redirect node' });
}

const server = await startServer();
let op!: Who, alice!: Who, bob!: Who;
const FILE = `calendar${stamp}.html`;
const LABEL = `calendar${stamp}`;
const TEAM = `team${stamp}`;
const TARGET = `http://${LABEL}.${APP_HOST}:${PORT}/`;

const publish = async (who: Who, text: string) => {
    const content = Buffer.from(`<!DOCTYPE html><html><head><title>${text}</title></head><body>${text}</body></html>`).toString('base64');
    const p = await call('/v1/apps', { token: who.token, body: { filename: FILE, content, name: 'Calendar', description: 'd', category: 'utility', tags: [] } });
    assert([200, 201].includes(p.status), `publish: ${show(p)}`);
    await call(`/v1/apps/${who.name}/${FILE}?mode=inline`, { token: who.token });   // gives the app its address
};
const siteOf = async (label: string): Promise<Body | undefined> =>
    ((await call('/v1/admin/subdomains', { token: op.token })).body.data.sites as Body[]).find(s => s.subdomain === label);
const at = (host: string) => hostRequest(NODE, '/', `${host}:${PORT}`, { headers: { Accept: 'text/html' } });
const notices = async (): Promise<Body[]> =>
    ((await call('/v1/notifications?limit=100', { token: op.token })).body.data.notifications as Body[]).filter(n => n.type === 'subdomain_redirect_empty');

try {
    console.log('\n=== An operator\'s redirect whose app is deleted ===\n');

    await test('setup: an operator, alice with a calendar app, and the operator\'s redirect to it', async () => {
        op = await registerOwner(NODE, `rdop${stamp}`);
        assert(op.roles?.includes('operator'), 'the first owner is the operator');
        alice = await registerOwner(NODE, `rdalice${stamp}`);
        bob = await registerOwner(NODE, `rdbob${stamp}`);
        await publish(alice, 'ALICE CALENDAR');
        assert((await siteOf(LABEL))?.target === `${alice.name}/${FILE}`, `alice's address: ${JSON.stringify(await siteOf(LABEL))}`);
        const made = await call('/v1/admin/subdomains', { token: op.token, body: { subdomain: TEAM, kind: 'redirect', target: TARGET } });
        assert(made.status === 201, `redirect: ${show(made)}`);
        const r = await at(`${TEAM}.localhost`);
        assert(r.status === 301 && r.header('location') === TARGET, `the redirect: ${r.status} ${r.header('location')}`);
        assert((await at(`${LABEL}.${APP_HOST}`)).body.includes('ALICE CALENDAR'), 'the app answers at its address');
    });

    await test('alice deletes the app over MCP: the redirect stays, and the operator reads one notice that names it', async () => {
        const s = await openSession(NODE, (await makeAgent(NODE, alice, ['app:write', 'app:manage', 'app:read'])).token, 'rd-alice');
        const out = await callTool(s, 'aimeat_app_delete', { filename: FILE });
        assert(!out.isError, `delete: ${out.text.slice(0, 300)}`);
        const r = await at(`${TEAM}.localhost`);
        assert(r.status === 301 && r.header('location') === TARGET, `the redirect after the delete: ${r.status} ${r.header('location')}`);
        const got = await notices();
        assert(got.length === 1 && String(got[0]!.title).includes(TEAM) && String(got[0]!.body).includes(TARGET), `the notice: ${JSON.stringify(got)}`);
        assert(got[0]!.link === '/v1/admin?tab=subdomains' && got[0]!.i18n?.key === 'subdomain_redirect_empty', `where it leads: ${JSON.stringify(got[0])}`);
    });

    await test('the list says since when it leads to nothing, over REST and to the operator\'s agent; nobody else reads it', async () => {
        const site = await siteOf(TEAM);
        assert(site?.kind === 'redirect' && site.target === TARGET && !Number.isNaN(Date.parse(site.heldSince)), `the row: ${JSON.stringify(site)}`);
        const s = await openSession(NODE, (await makeAgent(NODE, op, ['operator:admin', 'app:read'])).token, 'rd-op');
        const out = await callTool(s, 'aimeat_app_manage', { action: 'subdomain_list' });
        const row = (out.data?.sites as Body[] | undefined)?.find(x => x.subdomain === TEAM);
        assert(row?.kind === 'redirect' && row.heldSince === site.heldSince, `over MCP: ${out.text.slice(0, 300)}`);
        const asBob = await call('/v1/admin/subdomains', { token: bob.token });
        expectRefusal(asBob, 403);
        const changed = await call(`/v1/admin/subdomains/${TEAM}`, { token: alice.token, method: 'PATCH', body: { target: 'https://alice.example/' } });
        expectRefusal(changed, 403);
        assert((await siteOf(TEAM))?.target === TARGET, 'the app\'s owner changed the operator\'s redirect');
    });

    await test('bob publishes an app of the same name and does not get the address the redirect leads to', async () => {
        await publish(bob, 'BOB CALENDAR');
        assert((await siteOf(LABEL))?.target === `${alice.name}/${FILE}`, 'the address is still kept for alice');
        assert(!(await at(`${LABEL}.${APP_HOST}`)).body.includes('BOB CALENDAR'), 'the redirect\'s visitors reach bob\'s app');
    });

    await test('USE: alice publishes the app again, and the redirect works as before', async () => {
        await publish(alice, 'ALICE CALENDAR 2');
        const site = await siteOf(TEAM);
        assert(site?.kind === 'redirect' && !site.heldSince, `the mark: ${JSON.stringify(site)}`);
        assert((await at(`${LABEL}.${APP_HOST}`)).body.includes('ALICE CALENDAR 2'), 'the app answers at its address');
        const onNode = await at(`${LABEL}.localhost`);
        assert(!onNode.body.includes('ALICE CALENDAR 2'), `the app runs on the node's own domain: ${onNode.status}`);
        assert((await notices()).length === 1, 'the republish wrote a notice');
    });

    await test('USE: the operator points the redirect elsewhere, and it is no longer marked', async () => {
        assert((await call(`/v1/apps/${FILE}`, { token: alice.token, method: 'DELETE' })).status === 200, 'alice deletes it again');
        assert(!!(await siteOf(TEAM))?.heldSince, 'marked again');
        const p = await call(`/v1/admin/subdomains/${TEAM}`, { token: op.token, method: 'PATCH', body: { target: 'https://elsewhere.example/' } });
        assert(p.status === 200, `patch: ${show(p)}`);
        const site = await siteOf(TEAM);
        assert(site?.target === 'https://elsewhere.example/' && !site.heldSince, `the row: ${JSON.stringify(site)}`);
        const r = await at(`${TEAM}.localhost`);
        assert(r.status === 301 && r.header('location') === 'https://elsewhere.example/', `the redirect: ${r.status} ${r.header('location')}`);
    });
} finally {
    server.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 500));
    cleanup();
}
finish();
