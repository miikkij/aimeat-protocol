/**
 * @file e2e-totp-lifecycle.ts
 * @description Two-step sign-in from end to end, with codes computed from the secret the server
 *   handed out: arm it, sign in with a code, sign in with a backup code, replace the codes, turn it
 *   off, and sign in normally again.
 *
 *   Why a suite of its own. The TOTP routes shipped in July 2026 and the only coverage was
 *   e2e-phase0.ts, which asks for a setup and then submits '000000' — it proves the refusal and
 *   never once proves a valid code works, so nothing in the repo had ever completed the flow. The
 *   round trip that actually matters, LOGIN with a second factor, was untested on every path: no
 *   caller could send a code, so no test had reason to.
 *
 *   The failure modes are here beside the happy path because each one is a door a person walks into:
 *   a login with no code at all, a wrong code, a backup code used twice, and a backup code that a
 *   regenerate has retired.
 *
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *   test/run-e2e-ci.ts --test=totp-lifecycle
 * @version-history
 *   2026-12-25 — Turning two-step sign-in on signs nobody out, and its answer offers to sign out everywhere.
 *   2026-12-24 — A locked account is not deleted with a correct code either; the operator erases the two
 *     locked accounts at the end (deleting one's own account asks for the code).
 *   2026-10-31 — Thirty wrong codes sent at the same moment: at most the limit is compared, and a
 *     person who mistypes and then types the right code gets in (secaudit2026oct31w2 round 10, W2-10).
 *   2026-10-25 — Wrong codes on DELETE /v1/ghii/totp and POST /v1/ghii/totp/backup-codes count toward
 *     the TOTP lock, and a correct code is refused while it holds (secaudit2026oct22,
 *     totp-code-check-without-lock-or-replay).
 *   v1.1.0 — 2026-09-04 — The operator's reset (DELETE /v1/admin/owners/:name/totp) and its four
 *     refusals, plus the account-event row that tells the person it happened. That door is the one
 *     removal that asks for no code, so who may open it is most of what is asserted here.
 *   v1.0.0 — 2026-09-04 — Initial, with the SPA's two-step sign-in.
 */
import { TOTP, Secret } from 'otpauth';
import { ownerSignIn } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const stamp = Date.now() % 1000000;
// The operator is registered FIRST, because the first owner of a clean suite database becomes one.
const operatorName = `totpop${stamp}`;
const bystanderName = `totpby${stamp}`;
const owner = `totplife${stamp}`;
const PASSWORD = 'TotpLifecycleTest1234';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The code an authenticator app would be showing right now for this secret. */
function codeNow(secret: string, offsetPeriods = 0): string {
    const totp = new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 });
    return totp.generate({ timestamp: Date.now() + offsetPeriods * 30_000 });
}

/**
 * Sign in with the password, plus whatever second factor the caller wants to try.
 *
 * This suite signs in a dozen times and the login door allows 15 a minute per IP, shared with every
 * other suite on the same server, so a 429 here is the shared limiter and not a verdict on the
 * credentials. Wait it out rather than reading it as a failure. The limiter's window is a fixed
 * minute, so the wait has to be measured in seconds, not milliseconds.
 *
 * The second factor arrives as a FUNCTION so a retry recomputes it: a code held across a five-second
 * wait would have aged out of the window, and the retry would then be testing staleness instead of
 * whatever the caller meant to test.
 */
async function login(second: () => Record<string, string> = () => ({})) {
    const attempt = () => json('/v1/ghii/login', {
        method: 'POST', body: JSON.stringify({ username: owner, password: PASSWORD, ...second() }),
    });
    let r = await attempt();
    for (let i = 0; r.status === 429 && i < 13; i++) {
        await new Promise(res => setTimeout(res, 5000));
        r = await attempt();
    }
    return r;
}

/** Register an owner and sign it in with the password (ownerSignIn waits out a 429 from the login limiter). */
async function registerOwner(username: string): Promise<string> {
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: PASSWORD }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: username, password: PASSWORD }) });
    }
    assert(reg.status === 201, `register ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const tok = await ownerSignIn(BASE, username, PASSWORD);
    assert(tok.status === 200, `auth/token ${username}: ${tok.status} ${JSON.stringify(tok.body?.error)}`);
    return tok.body.data.token as string;
}

async function main() {
    console.log('\n=== Two-step sign-in: the whole lifecycle ===\n');

    let ownerToken = '';
    let secret = '';
    let backupCodes: string[] = [];
    let operatorToken = '';
    let bystanderToken = '';

    // The FIRST owner in a clean suite database becomes the operator (self-heal), so it is minted
    // before anything else. The bystander is here to prove the door refuses an ordinary account.
    await test('setup: an operator and a bystander exist', async () => {
        operatorToken = await registerOwner(operatorName);
        bystanderToken = await registerOwner(bystanderName);
        const who = await json('/v1/admin/owners', { headers: auth(operatorToken) });
        assert(who.status === 200, `the first owner is the operator: /v1/admin/owners answered ${who.status}`);
    });

    await test('an account is created and signs in with a password alone', async () => {
        let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: owner, password: PASSWORD }) });
        for (let i = 0; reg.status === 429 && i < 8; i++) {
            await new Promise(r => setTimeout(r, 1500));
            reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: owner, password: PASSWORD }) });
        }
        assert(reg.status === 201, `register: ${reg.status} ${JSON.stringify(reg.body)}`);

        const first = await login();
        assert(first.status === 200, `password-only login: ${first.status} ${JSON.stringify(first.body.error)}`);
        ownerToken = first.body.data.token as string;
        assert(!!ownerToken, 'login returned a session token');
    });

    // Nothing below can pass on a node that has TOTP switched off, and that is a legitimate
    // configuration. Skip rather than fail, the way e2e-phase0 does.
    let armed = false;

    await test('setup hands back a secret, a QR image and the backup codes', async () => {
        const r = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(ownerToken), body: '{}' });
        if (r.status === 503) { console.log('    (two-step sign-in is off on this node, skipping the rest)'); return; }
        assert(r.status === 200, `setup: ${r.status} ${JSON.stringify(r.body.error)}`);
        secret = r.body.data.totp_secret;
        backupCodes = r.body.data.backup_codes ?? [];
        assert(typeof secret === 'string' && secret.length > 0, 'a base32 secret came back');
        assert(String(r.body.data.qr_data_url ?? '').startsWith('data:image/'), 'the QR is a data URL the browser can show');
        assert(String(r.body.data.totp_uri ?? '').startsWith('otpauth://'), 'the otpauth URI is there for a manual entry');
        assert(backupCodes.length >= 1, `backup codes came back (got ${backupCodes.length})`);
    });

    await test('the factor is NOT armed until a real code confirms it', async () => {
        if (!secret) return;
        // The secret exists but setup is unfinished, so the password alone still gets in.
        const half = await login();
        assert(half.status === 200, `an unverified setup must not gate the login yet: ${half.status}`);

        const r = await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ code: codeNow(secret) }) });
        assert(r.status === 200, `verify with a real code: ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(r.body.data.status === 'totp_enabled', `expected totp_enabled, got ${r.body.data.status}`);
        armed = true;
    });

    await test('the security overview now says the factor is on', async () => {
        if (!armed) return;
        const r = await json('/v1/security/overview', { headers: auth(ownerToken) });
        assert(r.status === 200, `overview: ${r.status}`);
        const tf = r.body.data.two_factor;
        assert(!!tf, 'the overview carries two_factor');
        assert(tf.enabled === true, 'two_factor.enabled is true');
        assert(tf.pending === false, 'nothing is left half-finished');
        assert(tf.backup_codes_left === backupCodes.length, `backup_codes_left is ${backupCodes.length}, got ${tf.backup_codes_left}`);
    });

    await test('the password alone is now refused, and says a code is needed', async () => {
        if (!armed) return;
        const r = await login();
        assert(r.status === 401, `expected 401, got ${r.status}`);
        assert(r.body.error?.code === 'TOTP_REQUIRED', `expected TOTP_REQUIRED, got ${r.body.error?.code}`);
    });

    await test('a wrong code is refused without arming a session', async () => {
        if (!armed) return;
        // A code from ten periods ago: correctly formed, well outside the window.
        const r = await login(() => ({ totp_code: codeNow(secret, -10) }));
        assert(r.status === 401, `expected 401, got ${r.status}`);
        assert(r.body.error?.code === 'INVALID_TOTP', `expected INVALID_TOTP, got ${r.body.error?.code}`);
        assert(!r.body.data?.token, 'no session came back');
    });

    await test('the code from the app signs the person in', async () => {
        if (!armed) return;
        const r = await login(() => ({ totp_code: codeNow(secret) }));
        assert(r.status === 200, `expected 200, got ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(!!r.body.data.token, 'a session token came back');
        ownerToken = r.body.data.token as string;
    });

    await test('the same code cannot be replayed', async () => {
        if (!armed) return;
        // Spend a code, then offer the same one again. Whether the first call here signs in or is
        // itself a replay of the previous test's code does not matter: the second call is a reuse
        // of a code the server has seen, and that is what has to be refused.
        const code = codeNow(secret);
        await login(() => ({ totp_code: code }));
        const again = await login(() => ({ totp_code: code }));
        assert(again.status === 401, `a reused code must be refused, got ${again.status}`);
        assert(again.body.error?.code === 'TOTP_REPLAY', `expected TOTP_REPLAY, got ${again.body.error?.code}`);
    });

    await test('a backup code works once, and only once', async () => {
        if (!armed || backupCodes.length < 1) return;
        const code = backupCodes[0];
        const ok = await login(() => ({ backup_code: code }));
        assert(ok.status === 200, `first use of a backup code: ${ok.status} ${JSON.stringify(ok.body.error)}`);
        ownerToken = ok.body.data.token as string;

        const twice = await login(() => ({ backup_code: code }));
        assert(twice.status === 401, `a spent backup code must be refused, got ${twice.status}`);
    });

    await test('replacing the backup codes retires the old ones', async () => {
        if (!armed || backupCodes.length < 2) return;
        const stillUnused = backupCodes[1];
        const r = await json('/v1/ghii/totp/backup-codes', {
            method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ code: codeNow(secret, 1) }),
        });
        assert(r.status === 200, `regenerate: ${r.status} ${JSON.stringify(r.body.error)}`);
        const fresh: string[] = r.body.data.backup_codes ?? [];
        assert(fresh.length === backupCodes.length, `a full set came back (${fresh.length})`);
        assert(!fresh.includes(stillUnused), 'the new set is not the old set');

        const dead = await login(() => ({ backup_code: stillUnused }));
        assert(dead.status === 401, `an unused code from the retired set must be refused, got ${dead.status}`);
        backupCodes = fresh;
    });

    await test('turning it off needs a code, and a wrong one leaves it on', async () => {
        if (!armed) return;
        const refused = await json('/v1/ghii/totp', {
            method: 'DELETE', headers: auth(ownerToken), body: JSON.stringify({ code: codeNow(secret, -10) }),
        });
        assert(refused.status === 401, `expected 401, got ${refused.status}`);

        const still = await login();
        assert(still.body.error?.code === 'TOTP_REQUIRED', 'the factor is still armed after a refused removal');
    });

    await test('a real code turns it off, and the password alone gets in again', async () => {
        if (!armed) return;
        // Removal does not carry the login's replay guard, so the current period's code is fine
        // here even if a login already spent it.
        const r = await json('/v1/ghii/totp', {
            method: 'DELETE', headers: auth(ownerToken), body: JSON.stringify({ code: codeNow(secret) }),
        });
        assert(r.status === 200, `disable: ${r.status} ${JSON.stringify(r.body.error)}`);

        const plain = await login();
        assert(plain.status === 200, `password-only login after removal: ${plain.status} ${JSON.stringify(plain.body.error)}`);
        ownerToken = plain.body.data.token as string;

        const ov = await json('/v1/security/overview', { headers: auth(ownerToken) });
        assert(ov.body.data.two_factor.enabled === false, 'the overview says it is off');
        assert(ov.body.data.two_factor.pending === false, 'the secret is gone, not left pending');
    });

    // ── The operator's reset: what happens when the phone AND the backup codes are gone ──
    //
    // Every assertion here is about who may open this door, because it is the one removal that asks
    // for no code at all. The person is told afterwards, and that record is asserted too: a reset
    // nobody can see is the same as no second factor at all.

    await test('the factor is armed again, for the operator door', async () => {
        if (!armed) return;
        const s = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(ownerToken), body: '{}' });
        assert(s.status === 200, `second setup: ${s.status} ${JSON.stringify(s.body.error)}`);
        secret = s.body.data.totp_secret;
        const v = await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ code: codeNow(secret) }) });
        assert(v.status === 200, `second verify: ${v.status} ${JSON.stringify(v.body.error)}`);
    });

    await test('an ordinary account cannot reset anyone: 403', async () => {
        if (!armed) return;
        const r = await json(`/v1/admin/owners/${owner}/totp`, { method: 'DELETE', headers: auth(bystanderToken) });
        assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body.error)}`);
    });

    await test('nobody at all cannot reset anyone: 401', async () => {
        if (!armed) return;
        const r = await json(`/v1/admin/owners/${owner}/totp`, { method: 'DELETE' });
        assert(r.status === 401, `expected 401, got ${r.status}`);
    });

    await test('the account keeps its factor after both refusals', async () => {
        if (!armed) return;
        const still = await login();
        assert(still.body.error?.code === 'TOTP_REQUIRED', `still armed, got ${still.status} ${still.body.error?.code}`);
    });

    await test('an operator cannot reset THEIR OWN factor: 400', async () => {
        if (!armed) return;
        const r = await json(`/v1/admin/owners/${operatorName}/totp`, { method: 'DELETE', headers: auth(operatorToken) });
        assert(r.status === 400, `expected 400, got ${r.status} ${JSON.stringify(r.body.error)}`);
    });

    await test('an account with no factor has nothing to reset: 400', async () => {
        if (!armed) return;
        const r = await json(`/v1/admin/owners/${bystanderName}/totp`, { method: 'DELETE', headers: auth(operatorToken) });
        assert(r.status === 400, `expected 400, got ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(r.body.error?.code === 'TOTP_NOT_ENABLED', `expected TOTP_NOT_ENABLED, got ${r.body.error?.code}`);
    });

    await test('the operator removes it, and the password alone gets in', async () => {
        if (!armed) return;
        const r = await json(`/v1/admin/owners/${owner}/totp`, { method: 'DELETE', headers: auth(operatorToken) });
        assert(r.status === 200, `reset: ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(r.body.data.two_factor === false, 'the answer says the factor is off');

        const plain = await login();
        assert(plain.status === 200, `password-only login after the reset: ${plain.status} ${JSON.stringify(plain.body.error)}`);
        ownerToken = plain.body.data.token as string;

        const ov = await json('/v1/security/overview', { headers: auth(ownerToken) });
        assert(ov.body.data.two_factor.enabled === false, 'the overview says it is off');
        assert(ov.body.data.two_factor.pending === false, 'the secret is gone, not left pending');
    });

    await test('the person is told, on their own feed, and it names the operator', async () => {
        if (!armed) return;
        const ev = await json('/v1/account/events?limit=50', { headers: auth(ownerToken) });
        assert(ev.status === 200, `events: ${ev.status}`);
        const rows: any[] = ev.body.data.events ?? [];
        const reset = rows.find(e => e.kind === 'two_factor_reset_by_operator');
        assert(!!reset, `the reset is on the feed (kinds seen: ${rows.map(e => e.kind).join(', ')})`);
        assert(reset.data?.operator === operatorName, `it names the operator, got ${reset.data?.operator}`);
        assert(rows.some(e => e.kind === 'two_factor_armed'), 'arming it was recorded too');
        assert(rows.some(e => e.kind === 'two_factor_removed'), 'their own removal was recorded too');
    });

    // secaudit2026oct22 (totp-code-check-without-lock-or-replay): removing the factor and replacing
    // the backup codes checked the code with no failed-attempt count, so a held session could guess
    // codes without limit. Wrong codes on both routes now count toward the sign-in's TOTP lock.
    const locker = `totplock${stamp}`;
    let lockerToken = '';
    await test('wrong codes on removal and on new backup codes count toward the TOTP lock', async () => {
        if (!armed) return;
        lockerToken = await registerOwner(locker);
        const setup = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(lockerToken), body: '{}' });
        assert(setup.status === 200, `setup: ${setup.status}`);
        const lockSecret = setup.body.data.totp_secret as string;
        const armedNow = await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(lockerToken), body: JSON.stringify({ code: codeNow(lockSecret) }) });
        assert(armedNow.status === 200, `verify: ${armedNow.status}`);
        const wrong = codeNow(lockSecret, -10);
        let locked = false;
        for (let i = 0; i < 10 && !locked; i++) {
            const r = i % 2 === 0
                ? await json('/v1/ghii/totp/backup-codes', { method: 'POST', headers: auth(lockerToken), body: JSON.stringify({ code: wrong }) })
                : await json('/v1/ghii/totp', { method: 'DELETE', headers: auth(lockerToken), body: JSON.stringify({ code: wrong }) });
            if (r.status === 429 && r.body.error?.code === 'TOTP_LOCKED') locked = true;
            else assert(r.status === 401 && r.body.error?.code === 'INVALID_TOTP', `wrong code ${i + 1}: ${r.status} ${JSON.stringify(r.body.error)}`);
        }
        assert(locked, 'SECURITY: ten wrong codes on the removal and backup-code routes never locked the factor');
        const during = await json('/v1/ghii/totp', { method: 'DELETE', headers: auth(lockerToken), body: JSON.stringify({ code: codeNow(lockSecret) }) });
        assert(during.status === 429 && during.body.error?.code === 'TOTP_LOCKED', `a correct code during the lock is refused: ${during.status} ${JSON.stringify(during.body.error)}`);
        const ov = await json('/v1/security/overview', { headers: auth(lockerToken) });
        assert(ov.body.data.two_factor.enabled === true, 'the factor is still on');
    });

    // secaudit2026oct31w2 W2-10 (second-factor-compare-before-count): the lock was read from the
    // account record the request had read at its start, and a wrong code was counted only after the
    // compare, so codes sent at the same moment were each compared past the lock. An attempt is now
    // counted before the compare, on the attempts record's version.
    const burster = `totpburst${stamp}`;
    let bursterToken = '';
    let burstSecret = '';
    await test('codes sent at the same moment: at most the limit of them is compared, the rest are refused by the lock', async () => {
        if (!armed) return;
        bursterToken = await registerOwner(burster);
        const setup = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(bursterToken), body: '{}' });
        assert(setup.status === 200, `setup: ${setup.status}`);
        burstSecret = setup.body.data.totp_secret as string;
        const on = await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(bursterToken), body: JSON.stringify({ code: codeNow(burstSecret) }) });
        assert(on.status === 200, `verify: ${on.status}`);
        // Thirty well-formed codes from long-gone periods, all different, none inside the window.
        const wrong = Array.from({ length: 30 }, (_, i) => codeNow(burstSecret, -20 - i));
        const answers = await Promise.all(wrong.map(code => json('/v1/ghii/totp/backup-codes', {
            method: 'POST', headers: auth(bursterToken), body: JSON.stringify({ code }),
        })));
        const codes = answers.map(a => `${a.status} ${a.body.error?.code ?? 'ok'}`);
        const compared = codes.filter(c => c === '401 INVALID_TOTP').length;
        assert(answers.every(a => a.status === 401 || a.status === 429), `every answer is a refusal, no error: ${codes.join(', ')}`);
        // The default limit is 5 wrong codes, and the fifth answers TOTP_LOCKED.
        assert(compared <= 4, `SECURITY: ${compared} codes were compared and answered INVALID_TOTP past the limit of 5: ${codes.join(', ')}`);
        const correct = await json('/v1/ghii/totp/backup-codes', { method: 'POST', headers: auth(bursterToken), body: JSON.stringify({ code: codeNow(burstSecret) }) });
        assert(correct.status === 429 && correct.body.error?.code === 'TOTP_LOCKED', `a correct code after the burst waits for the lock: ${correct.status} ${JSON.stringify(correct.body.error)}`);
    });

    await test('usage: a person who mistypes a code and then types the right one is let through, on every second-factor door', async () => {
        if (!armed) return;
        const typo = await registerOwner(`totptypo${stamp}`);
        const setup = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(typo), body: '{}' });
        const s = setup.body.data.totp_secret as string;
        assert((await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(typo), body: JSON.stringify({ code: codeNow(s) }) })).status === 200, 'armed');
        for (let round = 0; round < 2; round++) {
            const miss = await json('/v1/ghii/totp/backup-codes', { method: 'POST', headers: auth(typo), body: JSON.stringify({ code: codeNow(s, -10 - round) }) });
            assert(miss.status === 401 && miss.body.error?.code === 'INVALID_TOTP', `a mistyped code: ${miss.status} ${JSON.stringify(miss.body.error)}`);
        }
        const fresh = await json('/v1/ghii/totp/backup-codes', { method: 'POST', headers: auth(typo), body: JSON.stringify({ code: codeNow(s) }) });
        assert(fresh.status === 200 && (fresh.body.data.backup_codes ?? []).length > 0, `the right code after two mistakes: ${fresh.status} ${JSON.stringify(fresh.body.error)}`);
        // Four more mistakes count from zero again: the right code cleared the count.
        for (let i = 0; i < 4; i++) {
            const miss = await json('/v1/ghii/totp/backup-codes', { method: 'POST', headers: auth(typo), body: JSON.stringify({ code: codeNow(s, -30 - i) }) });
            assert(miss.status === 401 && miss.body.error?.code === 'INVALID_TOTP', `mistake ${i + 1} after a success: ${miss.status} ${JSON.stringify(miss.body.error)}`);
        }
        const off = await json('/v1/ghii/totp', { method: 'DELETE', headers: auth(typo), body: JSON.stringify({ code: codeNow(s) }) });
        assert(off.status === 200, `the right code removes the factor after four mistakes: ${off.status} ${JSON.stringify(off.body.error)}`);
        const del = await json(`/v1/owners/totptypo${stamp}`, { method: 'DELETE', headers: auth(typo) });
        assert(del.status === 200, `cleanup typo: ${del.status}`);
    });

    await test('turning it on signs nobody out, and the answer offers to sign out everywhere, which then does', async () => {
        if (!armed) return;
        const name = `totpout${stamp}`;
        const here = await registerOwner(name);
        const second = await ownerSignIn(BASE, name, PASSWORD);
        assert(second.status === 200, `a second device signs in: ${second.status}`);
        const elsewhere = second.body.data.token as string;
        const me = async (token: string) => (await json('/v1/ghii/me', { headers: auth(token) })).status;
        const setup = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(here), body: '{}' });
        const s = setup.body.data.totp_secret as string;
        assert(setup.body.data.sign_out_everywhere === undefined, 'a setup nobody confirmed changes no sign-in, so it offers nothing');

        const on = await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(here), body: JSON.stringify({ code: codeNow(s) }) });
        assert(on.status === 200 && on.body.data.status === 'totp_enabled', `on: ${on.status} ${JSON.stringify(on.body.error)}`);
        assert(on.body.data.sign_out_everywhere === 'DELETE /v1/auth/sessions', `the answer offers it: ${JSON.stringify(on.body.data)}`);
        // USE: turning it on alone ends no sign-in.
        assert(await me(here) === 200 && await me(elsewhere) === 200, 'both devices stay signed in');

        const [method, path] = (on.body.data.sign_out_everywhere as string).split(' ');
        const out = await json(path!, { method, headers: auth(here) });
        assert(out.status === 200, `the offered act: ${out.status} ${JSON.stringify(out.body.error)}`);
        assert(await me(here) === 401 && await me(elsewhere) === 401, 'both devices are signed out');
        const bare = await ownerSignIn(BASE, name, PASSWORD);
        assert(bare.status === 401, `the password alone does not sign in any more: ${bare.status}`);
        const del = await json(`/v1/owners/${name}`, { method: 'DELETE', headers: auth(operatorToken) });
        assert(del.status === 200, `cleanup: ${del.status} ${JSON.stringify(del.body)}`);
    });

    // A person deletes their own account with a code, and these two accounts' codes are locked, so the
    // operator erases them.
    await test('the burst account cannot be deleted with a correct code while its codes are locked; the operator erases it', async () => {
        if (!bursterToken) return;
        const own = await json(`/v1/owners/${burster}`, { method: 'DELETE', headers: auth(bursterToken), body: JSON.stringify({ totp_code: codeNow(burstSecret) }) });
        assert(own.status === 429 && own.body.error?.code === 'TOTP_LOCKED', `a correct code during the lock: ${own.status} ${JSON.stringify(own.body.error)}`);
        const still = await json('/v1/ghii/me', { headers: auth(bursterToken) });
        assert(still.status === 200, `the account is there after the refusal: ${still.status}`);
        const b = await json(`/v1/owners/${burster}`, { method: 'DELETE', headers: auth(operatorToken) });
        assert(b.status === 200, `cleanup burster: ${b.status} ${JSON.stringify(b.body)}`);
    });

    await test('the accounts are erased (cleanup)', async () => {
        if (lockerToken) {
            const l = await json(`/v1/owners/${locker}`, { method: 'DELETE', headers: auth(operatorToken) });
            assert(l.status === 200, `cleanup locker: ${l.status} ${JSON.stringify(l.body)}`);
        }
        const r = await json(`/v1/owners/${owner}`, { method: 'DELETE', headers: auth(ownerToken) });
        assert(r.status === 200, `cleanup target: ${r.status} ${JSON.stringify(r.body)}`);
        const b = await json(`/v1/owners/${bystanderName}`, { method: 'DELETE', headers: auth(bystanderToken) });
        assert(b.status === 200, `cleanup bystander: ${b.status}`);
    });

    console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
    if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
