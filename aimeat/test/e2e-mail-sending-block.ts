/**
 * @file test/e2e-mail-sending-block.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A block of mail sending (a block_action step of the usage watch) covers every way an
 *   account sends mail out, on a node of its own with email on (a real SMTP sink), because the mail that
 *   arrives, or does not, is what is checked (security review, item 49.4). Each way is used three times:
 *   before the block, where its mail arrives; under the block, where the answer is ACTION_BLOCKED and no
 *   mail arrives; and after it was lifted, where the mail arrives again.
 *     - The ways: POST /v1/outbound/send, the tool aimeat_mail_send, an invitation to this node (REST and
 *       the tool), an invitation to an organism, a code key, an app membership by email (a person in
 *       their own session and an agent), a share link to an outside party, a document to sign by email.
 *     - The block is stored with the two act names a policy row carries, and once with one name alone.
 *     - What the node sends a person about their own account still arrives: the code that proves an
 *       address and the link of a password reset.
 *     - Another account sends as before, and the blocked account reads and writes as before.
 *     - A refused invitation, code key and link leave nothing behind.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mail-sending-block
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 49.4; Jouni, 2026-12-24).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { startFakeSmtp, type FakeSmtp } from './helpers/fake-smtp.js';
import { registerOwner } from './helpers/owner-login.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { markEmailVerified } from './helpers/verified-email.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';

// Its own ports, in the suites' fixed band (scripts/check-suite-ports.ts).
const PORT = 28549;
const SMTP_PORT = 28550;
const BASE = `http://127.0.0.1:${PORT}`;
const stamp = Date.now().toString(36).slice(-5);
const APP = `block${stamp}.html`;
const PKG = `blk${stamp}`;
/** The act a policy row for mail sending carries (steps-policy.ts DEFAULT_STEP_POLICY). */
const BOTH_NAMES = 'POST /v1/outbound/send,aimeat_mail_send';

interface Answer { status: number; body: any; headers: Headers }
async function call(path: string, token: string | null, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Answer> {
    const res = await fetch(`${BASE}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed, headers: res.headers };
}
const said = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 500)}`;

let node: ChildProcess | null = null;
let smtp: FakeSmtp | null = null;
let db: OwnNodeDb;
interface Person { name: string; ghii: string; token: string }
let operator!: Person, alice!: Person, bob!: Person;
let agent!: McpAgent;
let organismId = '';

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT));
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE,
            AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            AIMEAT_OUTBOUND_DAILY_LIMIT: '200',
            // The steps hold only in live mode; the watch itself takes none here, so each block is this suite's.
            AIMEAT_USAGE_WATCH: 'live', AIMEAT_USAGE_WATCH_AUTO_STEPS: '',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(node, BASE, { label: 'the mail block node' });
}

/** What one way answered, in one shape for REST and MCP. */
interface Said { ok: boolean; blocked: boolean; text: string }
const ofRest = (r: Answer, okStatus = 201): Said => ({ ok: r.status === okStatus, blocked: r.status === 403 && r.body?.error?.code === 'ACTION_BLOCKED', text: said(r) });

/** One way an account sends mail to an address outside the node. */
interface Way { label: string; send(to: string, n: string): Promise<Said> }

async function contactOf(token: string, email: string): Promise<string> {
    const r = await call('/v1/outbound/contacts', token, { name: 'Dave', email });
    assert(r.status === 201, `contact ${said(r)}`);
    return r.body.data.contact.id;
}
const outbound = async (token: string, to: string): Promise<Said> =>
    ofRest(await call('/v1/outbound/send', token, { contact_id: await contactOf(token, to), kind: 'transactional', subject: 'Order', body: 'Your order is ready.' }), 200);
async function tool(name: string, args: Record<string, unknown>): Promise<Said> {
    const r = await callTool(await openSession(BASE, agent.token), name, args);
    return { ok: !r.isError, blocked: !!r.isError && r.text.includes('ACTION_BLOCKED'), text: r.text.slice(0, 500) };
}
const member = (token: string) => async (to: string): Promise<Said> => ofRest(await call(`/v1/apps/${alice.name}/${APP}/members`, token, { email: to, role: 'member' }));

const WAYS: Way[] = [
    { label: 'POST /v1/outbound/send', send: to => outbound(alice.token, to) },
    { label: 'the tool aimeat_mail_send', send: async to => tool('aimeat_mail_send', { contact_id: await contactOf(alice.token, to), kind: 'transactional', subject: 'Order', body: 'Your order is ready.' }) },
    { label: 'an invitation to this node', send: async to => ofRest(await call('/v1/contacts/invite', alice.token, { email: to })) },
    { label: 'the tool aimeat_contact_invite', send: to => tool('aimeat_contact_invite', { email: to }) },
    { label: 'an invitation to an organism', send: async to => ofRest(await call(`/v1/organisms/${organismId}/invitations/email`, alice.token, { email: to })) },
    { label: 'a code key', send: async (to, n) => ofRest(await call(`/v1/organisms/${organismId}/invitations/code`, alice.token, { email: to, username: `key${n}${stamp}`, code: `BlockTest-${n}-${stamp}`, display_name: 'Dave' })) },
    { label: 'an app membership, by the owner in person', send: to => member(alice.token)(to) },
    { label: 'an app membership, by the owner\'s agent', send: to => member(agent.token)(to) },
    { label: 'a share link to an outside party', send: async (to, n) => {
        const shared = await call('/v1/parties/share', alice.token, { package: PKG, purpose: 'Reporting', days: 30, name: `party${n}`, kind: 'person' });
        assert(shared.status === 201, `share ${said(shared)}`);
        return ofRest(await call(`/v1/parties/party${n}/invite`, alice.token, { email: to }));
    } },
    { label: 'a document to sign by email', send: async (to) => {
        // The request is made either way; its answer says per address what became of the mail.
        const r = await call('/v1/docsign/requests', alice.token, {
            title: 'Agreement', parties: [alice.ghii], email_parties: [{ email: to, name: 'Dave' }],
            document: { sha256: 'a'.repeat(64), name: 'agreement.pdf', size: 1000, media_type: 'application/pdf' },
        });
        assert(r.status === 201, `docsign ${said(r)}`);
        const mailed = JSON.stringify(r.body.data);
        return { ok: mailed.includes('"sent":true'), blocked: mailed.includes('"sent":false') && mailed.includes('ACTION_BLOCKED'), text: said(r) };
    } },
];

/** Use every way once and collect what went wrong, so one red line names each way that is not held. */
async function every(round: string, check: (w: Way, r: Said, to: string) => Promise<string | null>): Promise<void> {
    const wrong: string[] = [];
    for (const [i, w] of WAYS.entries()) {
        const to = `${round}${i}.${stamp}@example.test`;
        const problem = await check(w, await w.send(to, `${round}${i}`), to);
        if (problem) wrong.push(`${w.label}: ${problem}`);
    }
    assert(wrong.length === 0, wrong.join(' | '));
}
const arrives = async (_w: Way, r: Said, to: string): Promise<string | null> => {
    if (!r.ok) return `answered ${r.text}`;
    try { await smtp!.waitForMail(to, /./, 10_000); return null; } catch { return 'no mail arrived'; }
};

async function block(act: string, account = alice.ghii): Promise<string> {
    const r = await call('/v1/admin/usage-watch/steps', operator.token, { kind: 'block_action', target: { account, act }, reason: 'Many of your messages did not arrive.', hours: 1 });
    assert(r.status === 200 && r.body.data.step.status === 'active', `the block holds: ${said(r)}`);
    return r.body.data.step.id;
}
async function lift(id: string): Promise<void> {
    const r = await call(`/v1/admin/usage-watch/steps/${id}/decide`, operator.token, { decision: 'lift' });
    assert(r.status === 200 && r.body.data.step.status === 'lifted', `lift: ${said(r)}`);
}

async function run(): Promise<void> {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    await startNode();
    console.log('\n=== A block of mail sending covers every way an account sends mail ===\n');

    await test('Setup: the operator, alice with an agent, an app, an organism and a data package, and bob', async () => {
        operator = await registerOwner(BASE, `mbop${stamp}`);
        alice = await registerOwner(BASE, `mbal${stamp}`);
        bob = await registerOwner(BASE, `mbbo${stamp}`);
        agent = await makeAgent(BASE, alice, ['outbound:send', 'connections:use', 'messages:send', 'messages:read', 'exchange:grant', 'memory:read', 'memory:write'], `mbag${stamp}`);
        const app = await call('/v1/apps', alice.token, { filename: APP, name: 'Block test', description: 'x', category: 'utility', content: Buffer.from('<!DOCTYPE html><html><body>app</body></html>').toString('base64') });
        assert(app.status === 201, `app ${said(app)}`);
        const org = await call('/v1/organisms', alice.token, { name: `Block ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'public' });
        assert(org.status === 201, `organism ${said(org)}`);
        organismId = org.body.data.organism.id;
        const pkg = await call('/v1/datapackages', alice.token, { name: PKG, title: 'Prices', changes: 'First version', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1, price: 2 }] }], provenance: { license: 'CC-BY-4.0', attribution: 'Source: alice' } });
        assert(pkg.status === 201, `package ${said(pkg)}`);
    });

    await test('1. Before a block every way sends its mail', () => every('a', arrives));

    let held = '';
    await test('2. Under the block every way answers ACTION_BLOCKED and no mail arrives', async () => {
        held = await block(BOTH_NAMES);
        smtp!.clear();
        await every('b', async (_w, r) => (r.blocked ? null : `answered ${r.text}`));
        await new Promise(res => setTimeout(res, 1500));
        assert(smtp!.inbox.length === 0, `mail left under the block: ${smtp!.inbox.map(m => m.subject).join(', ')}`);
    });

    await test('3. A refused invitation and code key leave nothing behind, and the refusal says why and what to do', async () => {
        const invites = await call(`/v1/organisms/${organismId}/invitations/email`, alice.token);
        assert(invites.status === 200 && !JSON.stringify(invites.body.data).includes(`b4.${stamp}@`), `an invitation was written: ${said(invites)}`);
        const roster = await call(`/v1/apps/${alice.name}/${APP}/members`, alice.token);
        assert(roster.status === 200 && !/b[67]\./.test(JSON.stringify(roster.body.data)), `an app invitation was written: ${said(roster)}`);
        const login = await call('/v1/ghii/login', null, { username: `keyb5${stamp}`, password: `BlockTest-b5-${stamp}` });
        assert(login.status === 401, `the refused code key made an account: ${said(login)}`);
        const again = await call('/v1/contacts/invite', alice.token, { email: `again.${stamp}@example.test` });
        expectRefusal(again, 403, 'ACTION_BLOCKED');
        assert(again.body.error.message.includes('Many of your messages did not arrive.') && again.body.error.message.includes(`/v1/usage-watch/mine/${held}/review`), `the words: ${again.body.error.message}`);
    });

    await test('4. What the node sends a person about their own account arrives under the block', async () => {
        const own = `alice.${stamp}@example.test`;
        const verify = await call('/v1/ghii/email/verify', alice.token, { email: own });
        assert(verify.status === 200, `verify ${said(verify)}`);
        await smtp!.waitForMail(own, /\d{6}/, 10_000);
        await markEmailVerified(alice.name, own, { sqlitePath: db.dbUrl || db.sqlitePath, nodeId: alice.ghii.split('@')[1] });
        smtp!.clear();
        const reset = await call('/v1/ghii/password/reset-request', null, { username: alice.name });
        assert(reset.status === 200, `reset ${said(reset)}`);
        await smtp!.waitForMail(own, /./, 10_000);
    });

    await test('5. The rest of the account works, and another account sends as before', async () => {
        const write = await call('/v1/memory', alice.token, { key: `note.${stamp}`, value: { n: 1 } });
        assert(write.status === 201, `write ${said(write)}`);
        const read = await call(`/v1/memory/note.${stamp}`, alice.token);
        assert(read.status === 200 && read.body.data.value.n === 1, `read ${said(read)}`);
        const to = `bobs.${stamp}@example.test`;
        const r = await outbound(bob.token, to);
        assert(r.ok, `bob sends: ${r.text}`);
        await smtp!.waitForMail(to, /order is ready/, 10_000);
    });

    await test('6. The block lifted, every way sends again', async () => {
        await lift(held);
        await every('c', arrives);
    });

    await test('7. A block with one of the two names alone covers the ways of the other', async () => {
        for (const [act, n] of [['aimeat_mail_send', 'd'], ['POST /v1/outbound/send', 'e']] as const) {
            const id = await block(act);
            try {
                await every(n, async (_w, r) => (r.blocked ? null : `${act}: answered ${r.text}`));
            } finally {
                await lift(id);
            }
        }
    });

    await test('8. A block of another act leaves mail alone', async () => {
        const id = await block('DELETE /v1/memory');
        try {
            const to = `other.${stamp}@example.test`;
            const r = await outbound(alice.token, to);
            assert(r.ok, `alice sends: ${r.text}`);
            await smtp!.waitForMail(to, /order is ready/, 10_000);
        } finally {
            await lift(id);
        }
    });
}

/** A suite that stopped in its setup is red: finish() counts the tests that ran and would answer 0. */
let stopped: Error | null = null;
await run().catch((err: Error) => { stopped = err; console.error(`  ❌ the suite stopped: ${err.message}`); });
(node as ChildProcess | null)?.kill('SIGTERM');
await (smtp as FakeSmtp | null)?.close();
if (stopped) process.exit(1);
finish();
