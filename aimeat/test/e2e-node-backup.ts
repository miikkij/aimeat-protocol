/**
 * @file test/e2e-node-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The backup of the whole server, end to end on the runner's backend: made, downloaded,
 *   put back and carried to a new machine, by a real node that restarts itself
 *   (services/node-backup/, routes/admin/backups.ts, cli/node-backup.ts, src/index.ts).
 *
 *   A restore replaces the database it runs on, so the suite starts nodes of its own, each in a folder
 *   and on a database of its own.
 *
 *     1. The operator makes a backup while the node runs. A member and a visitor get nothing; the
 *        operator's agent makes one too, and cannot take it away, bring, restore or remove one.
 *     2. The download has a password, always.
 *     3. After the backup a record is written and another deleted. The restore asks for the server's
 *        name, the node restarts by itself, and the data is that of the backup. The copy the restore
 *        kept brings the later data back.
 *        Every right bob ended between the backup and the restore stays ended: a sign-in session, an
 *        agent, an access token and the old password. His new password and the session he uses work.
 *        The account carol erased in between is erased again, and nothing opens with it.
 *     4. On a new machine, with an empty database and no settings, `aimeat restore FILE` and
 *        `aimeat start` give the same server: the old session works, the file's bytes are the same, the
 *        sealed secret opens. While a node runs, the command refuses.
 *     5. A file from another server, sent from outside, needs the code from the server's own log.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=node-backup
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=node-backup
 * @version-history
 *   v1.2.0 — 2027-01-02 — Carol erases her account after the backup: the restore does not bring it back, and
 *     neither does a new machine that got the list of erased accounts. Existing assertions unchanged.
 *   v1.0.0 — 2026-12-24 — Initial.
 *   v1.1.0 — 2026-12-25 — Rights ended after the backup stay ended through a restore, and through the
 *     restore of the copy it kept (F-0b9e9fca4a). The command refuses a short password
 *     before a backup over the network, and a damaged file gets one answer. Existing assertions unchanged.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { pinnedEnv } from './run-e2e-server.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { suitePort } from './helpers/free-port.js';
import { makeAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { assert, BASE as RUNNER_BASE, finish, test } from './helpers/harness.js';
import { createStorage } from '../src/storage/storage-factory.js';
import { openPspSecret } from '../src/commerce/psp-secrets.js';

// The blocks of e2e-backup-restore and of another suite: a lane runs one suite at a time.
const PORT = suitePort(31400, RUNNER_BASE);
const PORT_NEW_MACHINE = suitePort(31500, RUNNER_BASE);
const BACKEND = process.env.AIMEAT_DB === 'postgres-kysely' ? 'postgres-kysely' : 'sqlite';
const NODE_ID = `aimeat-nbk-${randomBytes(3).toString('hex')}`;
const KEY = randomBytes(32).toString('hex');
const PASSWORD = 'Backup123456';
const FILE_PASSWORD = 'kopion salasana 1';
const STRIPE_KEY = `sk_test_backup_${randomBytes(6).toString('hex')}`;
const BYTES = randomBytes(300_000);
const dir = mkdtempSync(join(tmpdir(), 'aimeat-node-backup-e2e-'));
const databases: string[] = [];

async function adminQuery(sql: string): Promise<void> {
    const u = new URL(process.env.DATABASE_URL ?? ''); u.pathname = '/postgres'; u.search = '';
    const c = new pg.Client({ connectionString: u.toString(), statement_timeout: 60_000 });
    await c.connect();
    try { await c.query(sql); } finally { await c.end(); }
}

/** One machine: a folder, a database, the variables its start gets, and what the node printed. */
interface Machine { home: string; port: number; base: string; env: Record<string, string | undefined>; args: string[]; dbPath: string; dbUrl: string; log: string; node: ChildProcess | null }

async function machine(name: string, port: number, own: Record<string, string>): Promise<Machine> {
    const home = join(dir, name);
    mkdirSync(home, { recursive: true });
    // An .env in the folder the node starts in, so it does not read the one of the checkout.
    writeFileSync(join(home, '.env'), '# this machine\n');
    let dbUrl = '';
    if (BACKEND === 'postgres-kysely') {
        const u = new URL(process.env.DATABASE_URL ?? '');
        const db = `${u.pathname.slice(1)}_nbk_${name}`;
        await adminQuery(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
        await adminQuery(`CREATE DATABASE "${db}"`);
        databases.push(db);
        u.pathname = `/${db}`;
        dbUrl = u.toString();
    }
    const base = `http://localhost:${port}`;
    const dbPath = join(home, 'node.db');
    const target = { port: String(port), baseUrl: base, dbType: BACKEND, dbPath: BACKEND === 'sqlite' ? dbPath : '', dbUrl, external: false };
    const env: Record<string, string | undefined> = {
        ...process.env, ...pinnedEnv(target as never), AIMEAT_DEV_MODE: 'true', AIMEAT_TEST_MODE: 'true', AIMEAT_LOG_LEVEL: 'warn',
        AIMEAT_NODE_KEY_PATH: join(home, 'node-key.json'), AIMEAT_BACKUP_DIR: join(home, 'backups'), AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
        AIMEAT_NODE_ID: undefined, AIMEAT_ENCRYPTION_KEY: undefined, AIMEAT_BACKUP_PASSWORD: undefined, ...own,
    };
    const args = BACKEND === 'sqlite' ? ['--db', 'sqlite', '--db-path', dbPath] : ['--db', 'postgres-kysely', '--db-url', dbUrl];
    return { home, port, base, env, args, dbPath, dbUrl, log: '', node: null };
}

/** The entry with absolute paths, because each machine starts in a folder of its own. */
const entry = () => nodeEntryArgs().map(a => (/^(src|dist)[\\/]/.test(a) ? resolve(a) : a === 'tsx' ? new URL(import.meta.resolve('tsx')).href : a));

async function start(m: Machine): Promise<void> {
    const child = spawn('node', [...entry(), 'start', ...m.args], { env: m.env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: m.home });
    child.stdout!.on('data', d => { m.log += String(d); });
    child.stderr!.on('data', d => { m.log += String(d); });
    m.node = await waitForServer(child, m.base, { label: `the node in ${m.home}` });
}
async function stop(m: Machine): Promise<void> {
    if (m.node && m.node.exitCode === null && m.node.signalCode === null) {
        m.node.kill('SIGTERM');
        const timer = setTimeout(() => m.node?.kill('SIGKILL'), 10_000);
        await once(m.node, 'exit');
        clearTimeout(timer);
    }
    m.node = null;
    // After a restart the node is a process of its own, which stops when it sees its parent gone.
    for (let i = 0; i < 200; i++) { try { await fetch(`${m.base}/v1/health`); } catch { return; } await new Promise(r => setTimeout(r, 150)); }
    throw new Error(`the node on ${m.port} did not stop`);
}
async function cli(m: Machine, args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
    const child = spawn('node', [...entry(), ...args, ...m.args], { env: { ...m.env, ...env } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: m.home });
    let out = '';
    child.stdout!.on('data', d => { out += String(d); });
    child.stderr!.on('data', d => { out += String(d); });
    const [code] = await once(child, 'close');
    return { code: code as number | null, out };
}

async function call(m: Machine, method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const raw = body instanceof Uint8Array;
    const res = await fetch(`${m.base}${path}`, {
        method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...headers },
        ...(body !== undefined ? { body: raw ? body as never : JSON.stringify(body) } : {}),
    });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : { bytes: Buffer.from(await res.arrayBuffer()) } };
}
const signIn = async (m: Machine, who: string, password = PASSWORD) => (await call(m, 'POST', '/v1/ghii/login', undefined, { username: who, password })).body.data?.token as string;
async function register(m: Machine, who: string): Promise<string> {
    const r = await call(m, 'POST', '/v1/ghii', undefined, { username: who, display_name: who, password: PASSWORD });
    assert(r.status === 201, `register ${who}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return signIn(m, who);
}
const put = (m: Machine, token: string, key: string, note: string) => call(m, 'POST', '/v1/memory', token, { key, value: { note }, visibility: 'private' });
const note = async (m: Machine, token: string, key: string) => (await call(m, 'GET', `/v1/memory/${key}`, token)).body.data?.value?.note as string | undefined;

const view = async (m: Machine, token: string) => (await call(m, 'GET', '/v1/admin/backups', token)).body.data;
/** Until the job is over. Answers the view. */
async function settled(m: Machine, token: string): Promise<any> {
    for (let i = 0; i < 400; i++) { const v = await view(m, token); if (v && !v.running) return v; await new Promise(r => setTimeout(r, 100)); }
    throw new Error('the backup job did not end');
}
/** Until the node has restarted and says how the restore went. */
async function restored(m: Machine, token: string, since: string | undefined): Promise<any> {
    for (let i = 0; i < 600; i++) {
        try {
            const v = await view(m, token);
            if (v?.last_problem) throw new Error(`refused: ${v.last_problem.code} ${v.last_problem.message}`);
            if (v?.last_restore && v.last_restore.at !== since) return v.last_restore;
        } catch (err: any) { if (/^refused/.test(err.message)) throw err; }
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('the node did not come back from the restore');
}

console.log(`\n=== AIMEAT backup of the whole server E2E (${BACKEND}) ===\n`);

const first = await machine('first', PORT, { AIMEAT_NODE_ID: NODE_ID, AIMEAT_ENCRYPTION_KEY: KEY, MY_MODEL_KEY: 'not a setting of .env' });
const second = await machine('second', PORT_NEW_MACHINE, {});
const file = join(dir, 'server.aimeat-backup');
let op = '', member = '', agent = '', backup = '', carol = '';
const NEW_PASSWORD = 'Changed654321';
/** What bob holds at the moment of the backup. He ends all but `member` before the restore. */
const bobs = { session: '', agentGaii: '', agentToken: '', patId: '', pat: '' };
const exchange = (m: Machine, pat: string) => call(m, 'POST', '/v1/auth/token/exchange', pat, {});
/** Every right bob ended is refused, and the password and the session he kept work. */
async function bobsRightsHold(m: Machine, when: string): Promise<void> {
    const out = await call(m, 'GET', '/v1/access/tokens', bobs.session);
    assert(out.status === 401, `${when}: the session bob signed out answers ${out.status}`);
    const asAgent = await call(m, 'GET', '/v1/memory/bob.probe', bobs.agentToken);
    assert(asAgent.status === 401, `${when}: the agent bob removed reads: ${asAgent.status}`);
    const ex = await exchange(m, bobs.pat);
    assert(ex.status === 401, `${when}: the access token bob revoked answers ${ex.status}`);
    const old = await call(m, 'POST', '/v1/ghii/login', undefined, { username: 'bob', password: PASSWORD });
    assert(old.status === 401 && !old.body.data?.token, `${when}: the old password answers ${old.status}`);
    assert(Boolean(await signIn(m, 'bob', NEW_PASSWORD)), `${when}: the password bob has now does not sign in`);
    assert(await note(m, member, 'bob.probe') === 'bob before', `${when}: the session bob kept does not read his record`);
}

/** Carol's account is erased: her session and her password open nothing, and her name is free. */
async function carolIsGone(m: Machine, when: string): Promise<void> {
    const read = await call(m, 'GET', '/v1/memory/carol.probe', carol);
    assert(read.status === 401, `${when}: the session of carol answers ${read.status}`);
    const login = await call(m, 'POST', '/v1/ghii/login', undefined, { username: 'carol', password: PASSWORD });
    assert(login.status === 401 && !login.body.data?.token, `${when}: the password of carol answers ${login.status}`);
    const owners = await call(m, 'GET', '/v1/admin/owners', op);
    assert(owners.status === 200 && JSON.stringify(owners.body.data).includes('"bob"') && !JSON.stringify(owners.body.data).includes('"carol"'), `${when}: the list of accounts: ${owners.status}`);
}

try {
    await test('A node holds a record, a file and a sealed secret', async () => {
        await start(first);
        op = await register(first, 'alice');
        member = await register(first, 'bob');
        assert((await put(first, op, 'ops.probe', 'before')).status === 201, 'the record');
        const f = await call(first, 'POST', '/v1/storage', op, { key: 'ops/probe.bin', data: BYTES.toString('base64'), content_type: 'application/octet-stream', visibility: 'private' });
        assert(f.status === 201, `the file: ${f.status}`);
        const s = await call(first, 'PUT', '/v1/commerce/payout/stripe', op, { secret_key: STRIPE_KEY });
        assert(s.status === 200, `the sealed secret: ${s.status} ${JSON.stringify(s.body?.error)}`);
    });

    await test('Bob has two sessions, an agent and an access token, and each one works', async () => {
        assert((await put(first, member, 'bob.probe', 'bob before')).status === 201, 'the record of bob');
        bobs.session = await signIn(first, 'bob');
        const a = await makeAgent(first.base, { name: 'bob', token: member }, ['memory:read', 'memory:write'], 'helper');
        bobs.agentGaii = a.gaii; bobs.agentToken = a.token;
        const pat = await call(first, 'POST', '/v1/access/tokens', member, { label: 'script', scopes: ['memory:read'] });
        assert(pat.status === 201, `the access token: ${pat.status} ${JSON.stringify(pat.body?.error)}`);
        bobs.patId = pat.body.data.id; bobs.pat = pat.body.data.token;
        assert((await call(first, 'GET', '/v1/access/tokens', bobs.session)).status === 200, 'the second session');
        assert((await put(first, bobs.agentToken, 'helper.probe', 'agent before')).status === 201, 'the agent writes');
        assert(await note(first, bobs.agentToken, 'helper.probe') === 'agent before', 'the agent reads');
        assert((await exchange(first, bobs.pat)).status === 200, 'the access token');
    });

    await test('Carol has an account with a record', async () => {
        carol = await register(first, 'carol');
        assert((await put(first, carol, 'carol.probe', 'carol before')).status === 201, 'the record of carol');
        assert(await note(first, carol, 'carol.probe') === 'carol before', 'carol reads it');
    });

    await test('The operator makes a backup while the node runs, and it is in the list', async () => {
        const r = await call(first, 'POST', '/v1/admin/backups', op, {});
        assert(r.status === 202, `make: ${r.status} ${JSON.stringify(r.body?.error)}`);
        backup = r.body.data.id;
        const v = await settled(first, op);
        assert(v.last_problem === null, `the backup failed: ${JSON.stringify(v.last_problem)}`);
        const b = v.backups.find((x: any) => x.id === backup);
        assert(b?.kind === 'made' && b.node_id === NODE_ID && b.size > BYTES.length, `the list: ${JSON.stringify(v.backups)}`);
    });

    await test('FAILURE: nobody but the operator sees or makes backups', async () => {
        for (const token of [undefined, member]) for (const [m, p] of [['GET', ''], ['POST', ''], ['POST', `/${backup}/download`], ['POST', `/${backup}/restore`], ['DELETE', `/${backup}`], ['POST', '/uploads']]) {
            const r = await call(first, m, `/v1/admin/backups${p}`, token, m === 'GET' ? undefined : { password: FILE_PASSWORD, confirm: NODE_ID });
            assert(r.status === (token ? 403 : 401), `${m} ${p} as ${token ? 'a member' : 'nobody'}: ${r.status}`);
        }
    });

    await test('FAILURE: the operator\'s agent makes a backup and cannot take it away, bring, restore or remove one', async () => {
        agent = (await makeAgent(first.base, { name: 'alice', token: op } as never, ['*', 'operator:admin'], 'keeper')).token;
        assert(Boolean(agent), 'no agent token');
        const made = await call(first, 'POST', '/v1/admin/backups', agent, {});
        assert(made.status === 202, `the agent's backup: ${made.status} ${JSON.stringify(made.body?.error)}`);
        await settled(first, op);
        for (const [m, p] of [['POST', `/${backup}/download`], ['POST', `/${backup}/restore`], ['DELETE', `/${backup}`], ['POST', '/uploads']]) {
            const r = await call(first, m, `/v1/admin/backups${p}`, agent, { password: FILE_PASSWORD, confirm: NODE_ID });
            assert(r.status === 403 && r.body.error?.code === 'PERSON_REQUIRED', `${m} ${p} as the agent: ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
    });

    await test('The download has a password; without one it is refused', async () => {
        const no = await call(first, 'POST', `/v1/admin/backups/${backup}/download`, op, {});
        assert(no.status === 400 && no.body.error?.code === 'PASSWORD_REQUIRED', `without: ${no.status}`);
        const r = await call(first, 'POST', `/v1/admin/backups/${backup}/download`, op, { password: FILE_PASSWORD });
        assert(r.status === 200, `with: ${r.status}`);
        writeFileSync(file, r.body.bytes);
        assert(!r.body.bytes.includes(Buffer.from(KEY)) && r.body.bytes.toString('latin1').includes('"encrypted"'), 'the file is not protected');
    });

    await test('FAILURE: a restore without the server\'s name is refused, and nothing is changed', async () => {
        const r = await call(first, 'POST', `/v1/admin/backups/${backup}/restore`, op, {});
        assert(r.status === 400 && r.body.error?.code === 'CONFIRM_REQUIRED', `${r.status} ${JSON.stringify(r.body?.error)}`);
        assert(await note(first, op, 'ops.probe') === 'before', 'the record');
    });

    await test('After the backup bob signs a session out, removes the agent, revokes the token and changes his password', async () => {
        const out = await call(first, 'POST', '/v1/auth/revoke', bobs.session, {});
        assert(out.status === 200 && out.body.data.revoked === true, `sign out: ${out.status}`);
        const del = await call(first, 'DELETE', '/v1/agents/helper', member);
        assert(del.status === 200, `remove the agent: ${del.status} ${JSON.stringify(del.body?.error)}`);
        const rev = await call(first, 'DELETE', `/v1/access/tokens/${bobs.patId}`, member);
        assert(rev.status === 200, `revoke: ${rev.status} ${JSON.stringify(rev.body?.error)}`);
        const pw = await call(first, 'POST', '/v1/ghii/password/change', member, { current_password: PASSWORD, new_password: NEW_PASSWORD });
        assert(pw.status === 200, `the password: ${pw.status} ${JSON.stringify(pw.body?.error)}`);
        const withNew = await signIn(first, 'bob', NEW_PASSWORD);
        const mine = await call(first, 'GET', '/v1/memory/bob.probe', withNew);
        assert(mine.status === 200, `signed in with the new password, bob reads: ${mine.status}`);
        const removed = await call(first, 'GET', '/v1/memory/bob.probe', bobs.agentToken);
        assert(removed.status === 401, `the removed agent reads: ${removed.status}`);
        await bobsRightsHold(first, 'before the restore');
    });

    await test('After the backup carol erases her account', async () => {
        const r = await call(first, 'DELETE', '/v1/owners/carol', carol, {});
        assert(r.status === 200, `erase: ${r.status} ${JSON.stringify(r.body?.error)}`);
        await carolIsGone(first, 'before the restore');
    });

    let safety = '';
    await test('The restore restarts the node, and the data is that of the backup', async () => {
        assert((await put(first, op, 'ops.later', 'after')).status === 201, 'the later record');
        assert((await call(first, 'DELETE', '/v1/memory/ops.probe', op)).status === 200, 'the delete');
        const r = await call(first, 'POST', `/v1/admin/backups/${backup}/restore`, op, { confirm: NODE_ID });
        assert(r.status === 202 && r.body.data.restarts_itself === true, `restore: ${r.status} ${JSON.stringify(r.body)}`);
        const done = await restored(first, op, undefined);
        assert(done.ok === true && done.asked_by === `alice@${NODE_ID}`, `the result: ${JSON.stringify(done)}`);
        assert(done.erased_again === 1, `the accounts erased again: ${done.erased_again}`);
        safety = done.safety_copy;
        assert(await note(first, op, 'ops.probe') === 'before', 'the deleted record is not back');
        assert(await note(first, op, 'ops.later') === undefined, 'a record written after the backup is there');
    });

    await test('What bob ended after the backup stays ended, and his agent is back as a record without access', async () => {
        await bobsRightsHold(first, 'after the restore');
        const list = await call(first, 'GET', '/v1/access/tokens', member);
        assert(list.status === 200 && !list.body.data.tokens.some((t: any) => t.id === bobs.patId), `the revoked token is in the list: ${list.status}`);
        const agents = await call(first, 'GET', '/v1/agents', member);
        assert(agents.status === 200 && JSON.stringify(agents.body.data).includes(bobs.agentGaii), `the agent of the backup is not in the list: ${agents.status}`);
    });

    await test('The account carol erased after the backup is not back', async () => {
        await carolIsGone(first, 'after the restore');
    });

    await test('The copy the restore kept brings the later data back', async () => {
        const v = await view(first, op);
        assert(v.backups.some((b: any) => b.id === safety && b.kind === 'before-restore'), 'the copy is not in the list');
        const r = await call(first, 'POST', `/v1/admin/backups/${safety}/restore`, op, { confirm: NODE_ID });
        assert(r.status === 202, `restore: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const done = await restored(first, op, v.last_restore.at);
        assert(done.ok === true, `the result: ${JSON.stringify(done)}`);
        assert(await note(first, op, 'ops.later') === 'after' && await note(first, op, 'ops.probe') === undefined, 'the later data is not back');
        await bobsRightsHold(first, 'after the restore of the kept copy');
    });

    await test('FAILURE: a file of another server, sent from outside, waits for the code in the server\'s log', async () => {
        // The mark of this server is taken away, as if the file came from another one.
        rmSync(join(first.home, 'backups', 'origin.key'));
        const outside = { 'X-Forwarded-For': '203.0.113.7' };
        const up = (await call(first, 'POST', '/v1/admin/backups/uploads', op, {})).body.data.upload_id;
        const bytes = readFileSync(file);
        const half = Math.floor(bytes.length / 2);
        for (const [at, end] of [[0, half], [half, bytes.length]]) {
            const p = await call(first, 'PUT', `/v1/admin/backups/uploads/${up}?offset=${at}`, op, new Uint8Array(bytes.subarray(at, end)));
            assert(p.status === 200 && p.body.data.size === end, `part ${at}: ${p.status} ${JSON.stringify(p.body)}`);
        }
        const id = (await call(first, 'POST', `/v1/admin/backups/uploads/${up}/finish`, op, {})).body.data.id;
        const wrong = await call(first, 'POST', `/v1/admin/backups/${id}/restore`, op, { confirm: NODE_ID, password: 'wrong password' }, outside);
        assert(wrong.status === 409 && wrong.body.error?.code === 'WRONG_PASSWORD', `wrong password: ${wrong.status} ${JSON.stringify(wrong.body?.error)}`);
        first.log = '';
        const ask = await call(first, 'POST', `/v1/admin/backups/${id}/restore`, op, { confirm: NODE_ID, password: FILE_PASSWORD }, outside);
        assert(ask.status === 202, `ask: ${ask.status} ${JSON.stringify(ask.body?.error)}`);
        const v = await settled(first, op);
        assert(v.last_problem?.code === 'CODE_REQUIRED' && !v.restore_waiting, `no code was asked: ${JSON.stringify(v.last_problem)}`);
        await call(first, 'POST', `/v1/admin/backups/${id}/restore`, op, { confirm: NODE_ID, password: FILE_PASSWORD, code: 'AAAA-AAAA-AAAA' }, outside);
        assert((await settled(first, op)).last_problem?.code === 'CODE_REQUIRED', 'a guessed code was taken');
        assert(await note(first, op, 'ops.later') === 'after', 'the data changed');
        const code = [...first.log.matchAll(/Restore code: ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/g)].pop()?.[1];
        assert(Boolean(code), 'the code is not in the log');
        const since = v.last_restore?.at;
        await call(first, 'POST', `/v1/admin/backups/${id}/restore`, op, { confirm: NODE_ID, password: FILE_PASSWORD, code }, outside);
        assert((await restored(first, op, since)).ok === true, 'the restore with the code');
        assert(await note(first, op, 'ops.probe') === 'before', 'the data is not the backup\'s');
    });

    await test('FAILURE: the command refuses to restore under a running node', async () => {
        const r = await cli(first, ['restore', file, '--password', FILE_PASSWORD, '--port', String(first.port)]);
        assert(r.code === 1 && /is running on port/.test(r.out), `exit ${r.code}: ${r.out.slice(-400)}`);
    });

    await test('The command makes a backup beside a running node', async () => {
        const out = join(dir, 'by-command.aimeat-backup');
        const r = await cli(first, ['backup', out]);
        assert(r.code === 0 && existsSync(out) && r.out.includes('It holds the whole server'), `exit ${r.code}: ${r.out.slice(-400)}`);
    });

    await test('The command brings the whole server from its address, in a file with a password', async () => {
        const out = join(dir, 'from-afar.aimeat-backup');
        const pat = await call(first, 'POST', '/v1/access/tokens', op, { label: 'backup', grant_operator: true });
        assert(pat.status === 201, `the token: ${pat.status} ${JSON.stringify(pat.body?.error)}`);
        const r = await cli(first, ['backup', out, '--url', first.base], { AIMEAT_OP_TOKEN: pat.body.data.token, AIMEAT_BACKUP_PASSWORD: FILE_PASSWORD });
        assert(r.code === 0 && r.out.includes(`Backup written to ${out}`), `exit ${r.code}: ${r.out.slice(-400)}`);
        const head = readFileSync(out).subarray(0, 600).toString('latin1');
        assert(head.startsWith('AIMEAT-NODE-BACKUP\n') && head.includes('"encrypted"'), `the file: ${head.slice(0, 120)}`);
    });

    await test('FAILURE: a short password makes no backup on the server, and a damaged file gets one answer', async () => {
        const before = (await view(first, op)).backups.map((b: any) => b.id).sort();
        const pat = await call(first, 'POST', '/v1/access/tokens', op, { label: 'short', grant_operator: true });
        const r = await cli(first, ['backup', join(dir, 'short.aimeat-backup'), '--url', first.base], { AIMEAT_OP_TOKEN: pat.body.data.token, AIMEAT_BACKUP_PASSWORD: 'abc-123' });
        assert(r.code === 1 && r.out.includes('at least 8 characters') && !existsSync(join(dir, 'short.aimeat-backup')), `exit ${r.code}: ${r.out.slice(-400)}`);
        const cut = 'aimeat-cut-2026-12-24-000000-aaaa.aimeat-backup';
        writeFileSync(join(first.home, 'backups', cut), readFileSync(file).subarray(0, 40));
        for (const act of ['restore', 'download']) {
            const d = await call(first, 'POST', `/v1/admin/backups/${cut}/${act}`, op, { confirm: NODE_ID, password: FILE_PASSWORD });
            assert(d.status === 422 && d.body.error?.code === 'DAMAGED', `${act}: ${d.status} ${JSON.stringify(d.body?.error)}`);
        }
        rmSync(join(first.home, 'backups', cut));
        const after = await view(first, op);
        assert(sameJson(after.backups.map((b: any) => b.id).sort(), before) &&!after.restore_waiting, 'the list of backups changed');
    });

    await test('On a new machine the file gives the same server: the old session, the file and the sealed secret', async () => {
        await stop(first);
        const no = await cli(second, ['restore', file, '--port', String(second.port)]);
        assert(no.code === 1 && /password/i.test(no.out), `without the password: ${no.code} ${no.out.slice(-300)}`);
        // The list of erased accounts moves with the backup folder; it names nobody.
        const list = readFileSync(join(first.home, 'backups', 'erased-accounts.txt'), 'utf8');
        assert(list.trim().split('\n').length === 1 && !list.includes('carol'), `the list of erased accounts: ${list}`);
        mkdirSync(join(second.home, 'backups'), { recursive: true });
        writeFileSync(join(second.home, 'backups', 'erased-accounts.txt'), list);
        const r = await cli(second, ['restore', file, '--port', String(second.port)], { AIMEAT_BACKUP_PASSWORD: FILE_PASSWORD });
        assert(r.code === 0 && r.out.includes(`this is the server ${NODE_ID}`), `exit ${r.code}: ${r.out.slice(-800)}`);
        assert(/erased after it was made: 1\./.test(r.out), `the command does not say that an account was erased: ${r.out.slice(-800)}`);
        assert(readFileSync(join(second.home, '.env'), 'utf8').includes(KEY), 'the key is not in the .env');
        await start(second);
        await carolIsGone(second, 'on the new machine');
        assert(await note(second, op, 'ops.probe') === 'before', 'the session made on the old machine, or its record, does not work');
        assert(Boolean(await signIn(second, 'bob')), 'bob cannot sign in');
        const f = await call(second, 'GET', '/v1/storage/ops/probe.bin', op);
        assert(f.status === 200 && BYTES.equals(f.body.bytes), `the file: ${f.status}`);
        const st = await createStorage(BACKEND === 'sqlite' ? { provider: 'sqlite', sqlitePath: second.dbPath } : { provider: 'postgres-kysely', dbUrl: second.dbUrl });
        try {
            const psp = await st.getMemory(`alice@${NODE_ID}`, 'commerce.psp');
            assert(openPspSecret({ encryptionKey: KEY, totpSecretEncryptionKey: null }, (psp?.value as { secretKey?: unknown } | undefined)?.secretKey) === STRIPE_KEY, 'the sealed key does not open');
        } finally { await (st as unknown as { close?: () => unknown }).close?.(); }
    });
} finally {
    for (const m of [first, second]) if (m.node) await stop(m).catch(err => console.error(String(err)));
    for (const db of databases) await adminQuery(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(err => console.error(String(err)));
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* the suite's own temporary folder */ }
}

finish();
