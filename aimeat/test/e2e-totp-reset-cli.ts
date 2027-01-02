/**
 * @file test/e2e-totp-reset-cli.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The only operator of a node loses the phone and the backup codes, and gets back in with
 *   `aimeat totp-reset`, run on the server beside the running node:
 *     - over the network there is no way around the code: the password alone is refused, and the
 *       operator's reset refuses the operator's own account;
 *     - the command takes the second factor off, the running node sees it at the next sign-in, and a
 *       wrong password is still refused;
 *     - the account has the notice, and two-step sign-in can be set up again;
 *     - a name with no account, an account with no second factor and a missing name end with status 1
 *       and change nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-totp-reset-cli
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { TOTP, Secret } from 'otpauth';
import { registerOwner, ownerSignIn, type RegisteredOwner } from './helpers/owner-login.js';
import { runCli } from './helpers/connect-cli.js';
import { serverDbUrl, serverSqlitePath } from './helpers/server-db.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
const call = (method: string, path: string, token: string, body?: unknown) => json<Body>(path, {
    method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

/** The command pointed at the database of the node under test, as an operator runs it on the server. */
function reset(...args: string[]) {
    const url = serverDbUrl();
    const env = url
        ? { AIMEAT_STORAGE: 'postgres-kysely', DATABASE_URL: url }
        : { AIMEAT_STORAGE: 'sqlite', AIMEAT_SQLITE_PATH: serverSqlitePath() };
    return runCli(['totp-reset', ...args], { env, timeoutMs: 90_000 });
}

function codeNow(secret: string): string {
    return new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 }).generate();
}

async function arm(token: string): Promise<void> {
    const setup = await call('POST', '/v1/ghii/totp/setup', token, {});
    assert(setup.status === 200, `setup: ${setup.status} ${JSON.stringify(setup.body?.error)}`);
    const on = await call('POST', '/v1/ghii/totp/verify', token, { code: codeNow(setup.body.data.totp_secret) });
    assert(on.status === 200, `verify: ${on.status} ${JSON.stringify(on.body?.error)}`);
}

console.log('\n=== The only operator gets back in from the server (aimeat totp-reset) ===\n');

let op!: RegisteredOwner;
let plain!: RegisteredOwner;
const signIn = (password: string) => ownerSignIn(BASE, op.name, password);

await test('Setup: the operator has two-step sign-in on, and another account has not', async () => {
    op = await registerOwner(BASE, `trcop${stamp}`);
    plain = await registerOwner(BASE, `trcby${stamp}`);
    await arm(op.token);
});

await test('over the network the password alone is refused, and no operator resets their own account', async () => {
    const bare = await signIn(op.password);
    assert(bare.status === 401 && bare.body.error?.code === 'TOTP_REQUIRED', `password alone: ${bare.status} ${JSON.stringify(bare.body?.error)}`);
    const own = await call('DELETE', `/v1/admin/owners/${op.name}/totp`, op.token);
    assert(own.status === 400 && own.body.error?.code === 'INVALID_INPUT', `own reset: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const other = await call('DELETE', `/v1/admin/owners/${op.name}/totp`, plain.token);
    assert(other.status === 403, `another account resets nobody: ${other.status} ${JSON.stringify(other.body?.error)}`);
    const ev = await call('GET', '/v1/account/events?limit=50', op.token);
    assert(ev.status === 200 && !(ev.body.data.events as Body[]).some(e => e.kind === 'two_factor_reset_by_operator'), `nothing was reset: ${ev.status} ${JSON.stringify(ev.body?.data)}`);
    const again = await signIn(op.password);
    assert(again.status === 401 && again.body.error?.code === 'TOTP_REQUIRED', `the second factor is still on: ${again.status}`);
});

await test('a wrong command changes nothing and ends with status 1', async () => {
    const [nobody, none, unnamed] = await Promise.all([
        reset('--account', `trcgone${stamp}`), reset('--account', plain.name), reset(),
    ]);
    assert(nobody.code === 1 && nobody.stderr.includes('No account found'), `no such account: ${nobody.code} ${nobody.out.slice(-300)}`);
    assert(none.code === 1 && none.stderr.includes('does not use two-step sign-in'), `nothing to reset: ${none.code} ${none.out.slice(-300)}`);
    assert(unnamed.code === 1 && unnamed.stderr.includes('--account'), `no name: ${unnamed.code} ${unnamed.out.slice(-300)}`);
    const still = await signIn(op.password);
    assert(still.body.error?.code === 'TOTP_REQUIRED', `the operator's second factor is still on: ${still.status}`);
});

await test('the command on the server takes it off, and the password signs the operator in', async () => {
    const r = await reset('--account', op.name);
    assert(r.code === 0, `exit ${r.code}: ${r.out.slice(-400)}`);
    const wrong = await signIn(`${op.password}x`);
    assert(wrong.status === 401 && wrong.body.error?.code === 'AUTH_REQUIRED', `a wrong password: ${wrong.status} ${JSON.stringify(wrong.body?.error)}`);
    const back = await signIn(op.password);
    assert(back.status === 200, `the password: ${back.status} ${JSON.stringify(back.body?.error)}`);
    op.token = back.body.data.token;
});

await test('the operator reads the notice, and sets two-step sign-in up again', async () => {
    const ev = await call('GET', '/v1/account/events?limit=50', op.token);
    const row = (ev.body.data?.events ?? []).find((e: Body) => e.kind === 'two_factor_reset_by_operator');
    assert(row?.data?.from === 'server-command-line', `the notice says where it was done: ${JSON.stringify(row)}`);
    await arm(op.token);
    const bare = await signIn(op.password);
    assert(bare.body.error?.code === 'TOTP_REQUIRED', `the new second factor is asked for: ${bare.status}`);
});

finish();
