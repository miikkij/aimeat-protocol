/**
 * @file test/e2e-admin-setup-closed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin password creates the node's FIRST operator and no other (secrets audit
 *   2026-10-09, 1.4). Until then POST /v1/admin/setup/register created an owner with the operator
 *   role for anyone holding the admin password for the life of the process, also on a node that
 *   already had operators, and a node without AIMEAT_ADMIN_PASSWORD wrote its generated password to
 *   stderr. Reading the server log was enough to become an operator.
 *
 *   Runs against a node started with AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR=false, the shipped
 *   setting: the runner lists this suite in ADMIN_SETUP_CLOSED_SUITES (run-e2e-server.ts). Every
 *   other suite runs with the route kept open, because they register several operators per run.
 * @structure
 *   - The first operator registers with the admin password (200) and signs in with the password
 *   - setup/token, the account-key sign-in, answers 410 OWNER_KEY_LOGIN_OFF and names the password sign-in
 *   - A second register with the same password → 410 SETUP_CLOSED, and no owner by that name exists
 *   - A wrong password still gets 401, so the closed state is told only to the password holder
 *   - The route the refusal names works: an ordinary account, then POST /v1/admin/roles/grant
 *   - An ordinary account cannot grant itself the operator role (403)
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts \
 *     --test=e2e-admin-setup-closed
 * @version-history
 *   2026-12-15 — Rule 2b: after the refused self-grant, the account is still refused an operator-only read.
 *   v1.2.1 — 2026-10-24 — The setup page opens on Register before the first operator and on Login after (Jouni, 2026-10-24).
 *   v1.2.0 — 2026-10-23 — setup/token answers 410 OWNER_KEY_LOGIN_OFF from 4.0.0 like POST /v1/auth/token's
 *     owner branch, so the session, TOTP and deactivation cases of v1.1.0 give way to that one refusal;
 *     the wizard's next step is the password sign-in (secaudit2026oct22; Jouni, 2026-10-23).
 *   v1.1.0 — 2026-10-22 — setup/token mints a session-bound token, and refuses a deactivated account
 *     (403) and an account with two-step sign-in armed (secaudit2026oct22).
 *   v1.0.0 — 2026-10-09 — Initial (secrets audit 2026-10-09, 1.4).
 */
import { ownerToken, registerOwner, tokenRoles, OWNER_PASSWORD } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

// /v1/admin/setup/auth, /register and /token share one limiter: five requests per sixty seconds per
// IP (middleware/rate-limit.ts). This suite makes five of them.
function register(name: string, password = ADMIN_PW) {
    return json('/v1/admin/setup/register', {
        method: 'POST',
        headers: { 'X-Admin-Password': password },
        body: JSON.stringify({ name, password: OWNER_PASSWORD }),
    });
}

// ─── State ───
const stamp = Date.now();
const firstName = `setupop${stamp}`;
const secondName = `setupop2${stamp}`;
const wrongPwName = `setupop3${stamp}`;
const plainName = `setupplain${stamp}`;
const selfName = `setupself${stamp}`;

let firstKey = '';
let operatorToken = '';

function op(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${operatorToken}` } };
}

async function ownerNames(): Promise<string[]> {
    const { status, body } = await json('/v1/admin/owners', op());
    assert(status === 200, `GET /v1/admin/owners ${status}: ${JSON.stringify(body)}`);
    return (body.data.owners as any[]).map(o => o.name as string);
}

console.log('\n=== AIMEAT admin setup closes after the first operator (secrets audit 1.4) ===\n');

// The setup page opens on the tab the first visit needs: Register while the node has no operator,
// Login once it has one (Jouni, 2026-10-24).
let adminCookie = '';
async function setupPage(): Promise<string> {
    const res = await fetch(`${BASE}/v1/admin/setup`, { headers: { Cookie: adminCookie } });
    return res.text();
}

await test('Before the first operator, the setup page opens on the Register tab', async () => {
    const auth = await json('/v1/admin/setup/auth', { method: 'POST', headers: { 'X-Admin-Password': ADMIN_PW }, body: '{}' });
    assert(auth.status === 200 && typeof auth.body.session_id === 'string', `setup/auth ${auth.status}: ${JSON.stringify(auth.body)}`);
    adminCookie = `admin_session=${auth.body.session_id}`;
    const html = await setupPage();
    assert(html.includes("switchTab('register')"), 'the page does not open on the Register tab');
});

await test('The first operator registers with the admin password → 200, with the operator role', async () => {
    const { status, body } = await register(firstName);
    assert(status === 200, `register ${status}: ${JSON.stringify(body)}`);
    assert(body.owner?.roles?.includes('operator'), `no operator role: ${JSON.stringify(body.owner)}`);
    firstKey = body.private_key as string;
    operatorToken = await ownerToken(BASE, firstName);
});

// secaudit2026oct22: the wizard's next step is the password sign-in. POST /v1/admin/setup/token
// signed an owner in with the account key after 4.0.0 had removed that sign-in from POST
// /v1/auth/token, past the account's second factor; it answers 410 like that route now.
await test('The setup wizard\'s next step works: the first operator signs in with the password, as the operator', async () => {
    assert(tokenRoles(operatorToken).includes('operator'), `roles: ${JSON.stringify(tokenRoles(operatorToken))}`);
});

await test('Once the node has an operator, the setup page opens on the Login tab', async () => {
    const html = await setupPage();
    assert(html.includes("switchTab('login')") && !html.includes('{{START_TAB}}'), 'the page does not open on the Login tab');
});

await test('setup/token no longer signs in with the account key: 410 OWNER_KEY_LOGIN_OFF, naming the password sign-in', async () => {
    const { status, body } = await json('/v1/admin/setup/token', {
        method: 'POST',
        headers: { 'X-Admin-Password': ADMIN_PW },
        body: JSON.stringify({ owner: firstName, private_key: firstKey }),
    });
    assert(status === 410 && body.error?.code === 'OWNER_KEY_LOGIN_OFF', `setup/token ${status}: ${JSON.stringify(body).slice(0, 300)}`);
    assert(!body.token, 'a refused setup/token handed out a token');
    assert(JSON.stringify(body).includes('/v1/ghii/login'), `the refusal does not name the password sign-in: ${JSON.stringify(body)}`);
});

await test('A second register with the same admin password → 410 SETUP_CLOSED, naming the role grant', async () => {
    const { status, body } = await register(secondName);
    assert(status === 410, `expected 410, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'SETUP_CLOSED', `code ${JSON.stringify(body.error)}`);
    assert(String(body.error?.message ?? '').includes('/v1/admin/roles/grant'),
        `the message does not name the way an operator adds another: ${body.error?.message}`);
    assert(!body.private_key, 'a refused register handed out a private key');
});

await test('And the refused register created no owner by that name', async () => {
    const names = await ownerNames();
    assert(names.includes(firstName), 'the first operator is missing from the list, so the check proves nothing');
    assert(!names.includes(secondName), `an owner ${secondName} exists after the 410`);
});

await test('A wrong admin password still gets 401, not 410: the closed state is told to the password holder only', async () => {
    const { status, body } = await register(wrongPwName, `${ADMIN_PW}-wrong`);
    assert(status === 401, `expected 401, got ${status}: ${JSON.stringify(body)}`);
    assert(!(await ownerNames()).includes(wrongPwName), `an owner ${wrongPwName} exists after the 401`);
});

await test('The route the refusal names works: an ordinary account, then the operator grants the role', async () => {
    const reg = await json('/v1/owners', {
        method: 'POST', body: JSON.stringify({ name: plainName, public_key: 'placeholder' }),
    });
    assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body)}`);
    assert(!(reg.body.data.owner?.roles ?? []).includes('operator'), 'a second owner became operator on sign-up');

    const { status, body } = await json('/v1/admin/roles/grant', op({
        method: 'POST', body: JSON.stringify({ owner: plainName, role: 'operator' }),
    }));
    assert(status === 200, `grant ${status}: ${JSON.stringify(body)}`);

    const owners = await json('/v1/admin/owners', op());
    const row = (owners.body.data.owners as any[]).find(o => o.name === plainName);
    assert(row?.roles?.includes('operator'), `the role did not land: ${JSON.stringify(row?.roles)}`);
});

await test('An ordinary account cannot grant itself the operator role (403)', async () => {
    const plain = await registerOwner(BASE, selfName);
    const selfGrant = await json('/v1/admin/roles/grant', {
        method: 'POST', headers: { Authorization: `Bearer ${plain.token}` },
        body: JSON.stringify({ owner: selfName, role: 'operator' }),
    });
    assert(selfGrant.status === 403, `an ordinary account granted itself the operator role: ${selfGrant.status} ${JSON.stringify(selfGrant.body).slice(0, 200)}`);
    // The role is not stored: the same account is still refused an operator-only read.
    const opRead = await json('/v1/admin/config', { headers: { Authorization: `Bearer ${plain.token}` } });
    assert(opRead.status === 403, `the refused self-grant made the account an operator: ${opRead.status}`);
});
// ─── Summary ───
console.log(`\n--- Results: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
