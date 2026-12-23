/**
 * @file test/e2e-invitation-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an invitation may send, and to whom (security review portion 37). It runs its own
 *   node with email on (a real SMTP sink), because the mails are what is counted. Each limit stands
 *   beside the use it must not break:
 *     - the code that accepts an emailed invitation: five mails an hour to one address, whatever
 *       invitation asks, and fifteen wrong codes a day for one invitation, over every code sent; the
 *       refusal says when to try again, and the password still makes the account;
 *     - named invitations and direct adds share a count of their own, apart from emailed ones;
 *     - a person who blocked the inviter gets no notice and no mail, and the inviter's answer is the
 *       usual one;
 *     - the inviter is not told the language of the account behind an address, and the mail is still
 *       written in it;
 *     - of several invitations to one address at once, one is made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=invitation-limits
 * @version-history
 *   2026-12-22 — Initial (security review portion 37: F-80d93dcdcb, F-c841b36b8c, F-cd8bb6df68,
 *     F-edc6abb451, F-0595825264, F-e6dba3cfc2).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { startFakeSmtp, type FakeSmtp } from './helpers/fake-smtp.js';
import { registerOwner } from './helpers/owner-login.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { markEmailVerified } from './helpers/verified-email.js';
import { test, assert, finish } from './helpers/harness.js';

const PORT = Number(process.env.E2E_INVITATION_LIMITS_PORT ?? 28638);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'Invite-Limits-9x';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Every request comes from its own documentation address, so no limit per client address answers in
// place of the limit a test asks for. The node trusts loopback as a proxy (AIMEAT_TRUST_PROXY below).
let clientSeq = 0;
const asClient = () => ({ 'X-Forwarded-For': `198.51.100.${(++clientSeq % 250) + 1}` });

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any; headers: Headers }> {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...asClient(), ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers };
}
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const post = (path: string, token: string | null, body: unknown) =>
    json(path, { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify(body) });

let node: ChildProcess | null = null;
let nodeLog = '';
let smtp: FakeSmtp | null = null;
const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-invitelimits-'));
let db: OwnNodeDb;
let nodeId = '';

async function startNode(): Promise<void> {
    db = await ownNodeDb(String(PORT), { sqlitePath: join(dbDir, 'limits.db') });
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE,
            AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            AIMEAT_TRUST_PROXY: 'loopback',
            AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
            AIMEAT_RL_INVITE_NAME: '20',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    node.stdout?.on('data', c => { nodeLog += c.toString(); });
    node.stderr?.on('data', c => { nodeLog += c.toString(); });
    await waitForServer(node, BASE, { label: 'the invitation-limits node' });
}

async function stopAll(): Promise<void> {
    if (node) { node.kill(); node = null; }
    if (smtp) { await smtp.close(); smtp = null; }
    await sleep(300);
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS will get it */ }
}

console.log('\n=== What an invitation may send, and to whom ===\n');

const stamp = Date.now().toString(36);
interface Person { name: string; token: string; email: string }
interface Admin extends Person { org: string }

async function person(label: string): Promise<Person> {
    const name = `il${label}${stamp}`;
    const { token } = await registerOwner(BASE, name, { displayName: label });
    return { name, token, email: `${name}@aimeat.test` };
}
/** An account with a proven address, so an invitation to that address finds it. */
async function known(label: string): Promise<Person> {
    const p = await person(label);
    await markEmailVerified(p.name, p.email, { sqlitePath: db.dbUrl || db.sqlitePath, nodeId });
    return p;
}
async function organism(token: string, name: string): Promise<string> {
    const o = await post('/v1/organisms', token, { name, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism ${o.status}: ${JSON.stringify(o.body?.error)}`);
    return o.body.data.organism.id;
}
/** Somebody with an organism of their own: an invitation limit counts per account, so each test takes a new one. */
async function admin(label: string): Promise<Admin> {
    const p = await person(label);
    return { ...p, org: await organism(p.token, `${label}'s place`) };
}
const inviteEmail = (by: Admin, email: string, more: Record<string, unknown> = {}) =>
    post(`/v1/organisms/${by.org}/invitations/email`, by.token, { email, orgRole: 'member', ...more });
async function link(by: Admin, email: string): Promise<string> {
    const r = await inviteEmail(by, email);
    assert(r.status === 201, `invite ${email}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return new URL(r.body.data.accept_url).searchParams.get('token') ?? '';
}
const accept = (token: string, body: Record<string, unknown>) => post(`/v1/invitations/${token}/accept`, null, body);
async function codeFor(token: string, email: string): Promise<string> {
    smtp!.clear();
    const r = await accept(token, { request_code: true });
    assert(r.status === 200 && r.body.data.sent === true, `request_code ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return /\b(\d{6})\b/.exec((await smtp!.waitForMail(email, /\b\d{6}\b/)).text)![1];
}
/** 429 of the code way: named, with a time in the header, in the details and in words. */
function overCodeLimit(r: { status: number; body: any; headers: Headers }): void {
    assert(r.status === 429 && r.body.error?.code === 'RATE_LIMITED', `expected 429 RATE_LIMITED, got ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    assert(r.body.error.details?.limit === 'invite_code', `which limit: ${JSON.stringify(r.body.error)}`);
    assert(Number(r.headers.get('retry-after')) > 0 && r.body.error.details.retry_after_sec > 0, `when: ${r.headers.get('retry-after')}`);
    assert(/in \d+ (minute|hour)/.test(r.body.error.message) && /password/.test(r.body.error.message), `the words: ${r.body.error.message}`);
}
const noticesOf = async (p: Person, type: string): Promise<any[]> => {
    const r = await json('/v1/notifications', { headers: auth(p.token) });
    assert(r.status === 200, `notifications ${r.status}`);
    return (r.body.data.notifications as any[]).filter(n => n.type === type);
};

async function run() {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    await startNode();
    await test('setup: the operator', async () => {
        const op = await person('op');
        const me = await json('/v1/ghii/me', { headers: auth(op.token) });
        nodeId = String(me.body?.data?.ghii).split('@')[1];
        assert(me.status === 200 && !!nodeId, `the node's id: ${me.status} ${JSON.stringify(me.body?.data)}`);
    });

    await test('1. One address gets five codes an hour, whichever invitation asks; the sixth is refused with a time, and the password still opens the invitation', async () => {
        const [alice, bob] = [await admin('alice1'), await admin('bob1')];
        const email = `many1${stamp}@aimeat.test`;
        const [first, second] = [await link(alice, email), await link(bob, email)];
        for (let i = 0; i < 5; i++) await codeFor(i % 2 ? second : first, email);
        smtp!.clear();
        overCodeLimit(await accept(second, { request_code: true }));
        await sleep(500);
        assert(smtp!.mailTo(email).length === 0, `the refused request mailed ${smtp!.mailTo(email).length}`);
        const other = `other1${stamp}@aimeat.test`;
        await codeFor(await link(alice, other), other);   // another address has a count of its own
        const joined = await accept(second, { username: `ilmany1${stamp}`, password: PASSWORD });
        assert(joined.status === 200 && joined.body.data.created_account === true, `the password way: ${joined.status} ${JSON.stringify(joined.body?.error)}`);
    });

    await test('2. One invitation takes fifteen wrong codes a day over every code sent; then a right one is refused too, and the password still opens it', async () => {
        const alice = await admin('alice2');
        const email = `guess2${stamp}@aimeat.test`;
        const token = await link(alice, email);
        const username = `ilguess2${stamp}`;
        let right = '';
        for (const guesses of [4, 4, 4, 3]) {   // one code takes five, so the fourth still has room for the right one
            right = await codeFor(token, email);
            const wrong = right === '000000' ? '111111' : '000000';
            for (let i = 0; i < guesses; i++) {
                const r = await accept(token, { username, code: wrong });
                assert(r.status === 400 && r.body.error?.code === 'INVALID_CODE', `a wrong code: ${r.status} ${JSON.stringify(r.body?.error)}`);
            }
        }
        overCodeLimit(await accept(token, { username, code: right }));
        smtp!.clear();
        overCodeLimit(await accept(token, { request_code: true }));
        await sleep(300);
        assert(smtp!.mailTo(email).length === 0, 'a code was mailed that the invitation would not take');
        const look = await json(`/v1/invitations/${token}`);
        assert(look.status === 200 && look.body.data.invitation.registered === false, `still open, and nothing made: ${look.status} ${JSON.stringify(look.body?.data ?? look.body?.error)}`);
        const joined = await accept(token, { username, password: PASSWORD });
        assert(joined.status === 200 && joined.body.data.created_account === true, `the password way: ${joined.status} ${JSON.stringify(joined.body?.error)}`);
    });

    await test('3. Named invitations and direct adds share one count (20 on this node): over it both are refused and nothing is made, and an emailed invitation still goes', async () => {
        const [alice, bob, carol] = [await admin('alice3'), await known('bob3'), await person('carol3')];
        for (let i = 0; i < 19; i++) {
            const sent = await post(`/v1/organisms/${alice.org}/invitations`, alice.token, { invitee: bob.name });
            assert(sent.status === 201, `invitation ${i + 1}: ${sent.status} ${JSON.stringify(sent.body?.error)}`);
            const back = await json(`/v1/organisms/${alice.org}/invitations/${bob.name}`, { method: 'DELETE', headers: auth(alice.token) });
            assert(back.status === 200, `withdraw ${i + 1}: ${back.status}`);
        }
        const twentieth = await post(`/v1/organisms/${alice.org}/members`, alice.token, { ghii: carol.name });
        assert(twentieth.status === 201, `the twentieth, a direct add: ${twentieth.status} ${JSON.stringify(twentieth.body?.error)}`);
        // Somebody who is no admin there invites nobody, and is told so and nothing about the count.
        for (const [what, r] of [
            ['named', await post(`/v1/organisms/${alice.org}/invitations`, carol.token, { invitee: bob.name })],
            ['emailed', await post(`/v1/organisms/${alice.org}/invitations/email`, carol.token, { email: `no3${stamp}@aimeat.test`, orgRole: 'member' })],
        ] as const) assert(r.status === 403, `${what} by a plain member: expected 403, got ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        const before = (await noticesOf(bob, 'organism_invitation')).length;
        for (const [what, r] of [
            ['named', await post(`/v1/organisms/${alice.org}/invitations`, alice.token, { invitee: bob.name })],
            ['added', await post(`/v1/organisms/${alice.org}/members`, alice.token, { ghii: bob.name })],
        ] as const) assert(r.status === 429 && r.body.error?.code === 'RATE_LIMITED', `${what}: expected 429 RATE_LIMITED, got ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        const members = await json(`/v1/organisms/${alice.org}/members`, { headers: auth(alice.token) });
        assert(!(members.body.data.members as any[]).some(m => m.ghii === bob.name), 'bob was added');
        assert((await noticesOf(bob, 'organism_invitation')).length === before, 'bob got a notice from a refused invitation');
        const emailed = await inviteEmail(alice, `third3${stamp}@aimeat.test`);
        assert(emailed.status === 201, `emailed: ${emailed.status} ${JSON.stringify(emailed.body?.error)}`);
    });

    await test('4. A person who blocked the inviter gets no notice and no mail, named or emailed, and the inviter cannot tell', async () => {
        const [alice, bob, carol] = [await admin('alice4'), await known('bob4'), await known('carol4')];
        const block = await post(`/v1/messages/contacts/${encodeURIComponent(`${alice.name}@${nodeId}`)}/block`, bob.token, {});
        assert(block.status === 200, `block ${block.status}: ${JSON.stringify(block.body?.error)}`);
        smtp!.clear();
        const [toBob, toCarol] = [await inviteEmail(alice, bob.email), await inviteEmail(alice, carol.email)];
        assert(toBob.status === 201 && toCarol.status === 201, `both answer 201: ${toBob.status} ${toCarol.status}`);
        const shape = (r: any) => JSON.stringify({ sent: r.body.data.email_sent, locale: r.body.data.email_locale, note: r.body.data.language_note, keys: Object.keys(r.body.data).sort() });
        assert(shape(toBob) === shape(toCarol) && toBob.body.data.email_sent === true, `the answers differ: ${shape(toBob)} / ${shape(toCarol)}`);
        await smtp!.waitForMail(carol.email, /v1\/invite\?token=/);
        assert(smtp!.mailTo(bob.email).length === 0, 'the blocked inviter\'s mail went out');

        const other = await organism(alice.token, 'Second place');
        for (const who of [bob, carol]) {
            const r = await post(`/v1/organisms/${other}/invitations`, alice.token, { invitee: who.name });
            assert(r.status === 201 && r.body.data.status === 'invited', `named ${who.name}: ${r.status}`);
        }
        assert((await noticesOf(carol, 'organism_invitation')).length === 2, 'carol gets both notices');
        assert((await noticesOf(bob, 'organism_invitation')).length === 0, 'bob got a notice from the person he blocked');
        const mine = await json('/v1/organisms/invitations/mine', { headers: auth(bob.token) });
        assert((mine.body.data.invitations as any[]).some(i => i.organism.id === other), 'the invitation itself stands, for bob to find');
    });

    await test('5. The answer names no language the inviter did not choose, and the mail is still in the recipient\'s own', async () => {
        const [alice, bob] = [await admin('alice5'), await known('bob5')];
        const fi = await json('/v1/ghii', { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ locale: 'fi' }) });
        assert(fi.status === 200, `bob's language ${fi.status}: ${JSON.stringify(fi.body?.error)}`);
        smtp!.clear();
        const [toBob, toNobody] = [await inviteEmail(alice, bob.email), await inviteEmail(alice, `nobody5${stamp}@aimeat.test`)];
        assert(toBob.status === 201 && toNobody.status === 201, `${toBob.status} ${toNobody.status}`);
        assert(toBob.body.data.email_locale === toNobody.body.data.email_locale, `the answer tells them apart: ${toBob.body.data.email_locale} / ${toNobody.body.data.email_locale}`);
        assert(typeof toBob.body.data.language_note === 'string' && toBob.body.data.language_note === toNobody.body.data.language_note, 'both say how the language is chosen');
        const mail = await smtp!.waitForMail(bob.email, /v1\/invite\?token=/);
        assert(/Sinut on kutsuttu/.test(mail.subject), `the mail is in Finnish: ${mail.subject}`);
        const chosen = await inviteEmail(alice, `es5${stamp}@aimeat.test`, { locale: 'es' });
        assert(chosen.body.data.email_locale === 'es' && chosen.body.data.language_note === undefined, `a chosen language is named: ${JSON.stringify(chosen.body.data.email_locale)}`);
    });

    await test('6. Of several invitations to one address at once one is made, and one mail goes out', async () => {
        const alice = await admin('alice6');
        const email = `once6${stamp}@aimeat.test`;
        smtp!.clear();
        const all = await Promise.all([1, 2, 3, 4, 5].map(() => inviteEmail(alice, email)));
        const codes = all.map(r => `${r.status} ${r.body.error?.code ?? ''}`.trim()).sort().join(', ');
        assert(codes === ['201', ...Array(4).fill('409 ALREADY_INVITED')].join(', '), `the answers: ${codes}`);
        const list = await json(`/v1/organisms/${alice.org}/invitations/email`, { headers: auth(alice.token) });
        assert((list.body.data.invitations as any[]).filter(i => i.email === email).length === 1, `listed: ${JSON.stringify(list.body.data.invitations)}`);
        await smtp!.waitForMail(email, /v1\/invite\?token=/);
        await sleep(500);
        assert(smtp!.mailTo(email).length === 1, `${smtp!.mailTo(email).length} mails`);
    });
}

try {
    await run();
} catch (err) {
    await test('the run reached its end', () => { throw new Error(`${(err as Error).message}\n${nodeLog.slice(-3000)}`); });
} finally {
    await stopAll();
}
finish();
