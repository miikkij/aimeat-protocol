/**
 * @file test/e2e-signup-optional-email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An optional email at sign-up, on a node without the email gate (decided 2026-11-28,
 *   Jouni): a forgotten password is reset only through a verified email, so the sign-up dialog offers
 *   the field with that one reason (src/static/sdk-libs/auth/modal.js). This suite holds what the
 *   dialog relies on, on the runner's own server, which keeps the gate off:
 *   - with an address, POST /v1/ghii starts the verification (a verification id and a pending
 *     registration code), the person signs in before confirming it ("Confirm later"), the address
 *     waits unconfirmed, a wrong code is refused, and the right one confirms it;
 *   - without an address the account is made exactly as before;
 *   - a malformed address and an address another account has verified are refused before any account
 *     exists, so a second press with a corrected form is a fresh sign-up;
 *   - the served dialog carries the optional field and its words in en, fi and es.
 *
 *   The mailed code cannot be read here (no SMTP on the runner's server), so the right-code leg
 *   confirms a code the suite writes the way the node writes one (helpers/verified-email.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=signup-optional-email
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { ownerSignIn } from './helpers/owner-login.js';
import { markEmailVerified, seedEmailVerification } from './helpers/verified-email.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const PASSWORD = 'OptionalEmail1234';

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
const stamp = () => `${Date.now() % 1_000_000}${Math.floor(Math.random() * 1000)}`;
const register = (username: string, extra: Record<string, unknown> = {}) => json('/v1/ghii', {
  method: 'POST', body: JSON.stringify({ username, display_name: 'Optional Email', password: PASSWORD, locale: 'fi', ...extra }),
});
const me = async (token: string) => (await json('/v1/ghii/me', { headers: { Authorization: `Bearer ${token}` } })).body?.data;

(async () => {
  console.log('\n=== Sign-up with an optional email (gate off) ===\n');

  await test('1. sign-up with an address starts its verification, and the person signs in before confirming', async () => {
    const name = `optmail${stamp()}`;
    const email = `${name}@example.test`;
    const reg = await register(name, { email });
    assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const verificationId = reg.body.data.verification_id;
    assert(typeof verificationId === 'string' && verificationId.length > 0, `a verification id: ${JSON.stringify(verificationId)}`);

    // "Confirm later": without the gate the node takes the sign-in with the address unconfirmed.
    const login = await ownerSignIn(BASE, name, PASSWORD);
    assert(login.status === 200, `sign-in before the code: ${login.status} ${JSON.stringify(login.body?.error)}`);
    const before = await me(login.body.data.token);
    assert(before.notification_email === email, `the address waits on the account: ${JSON.stringify(before.notification_email)}`);
    assert(before.verification_level === 0, `not yet confirmed: ${before.verification_level}`);

    // The code the node mailed: a wrong one is refused against the id the sign-up returned.
    const wrong = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: verificationId, code: '000000' }) });
    assert(wrong.status === 400 && wrong.body.error?.code === 'INVALID_CODE', `wrong code: ${wrong.status} ${JSON.stringify(wrong.body?.error)}`);

    // The right code confirms the address, which is what a password reset needs.
    const seeded = await seedEmailVerification(name, email, '424242');
    const right = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: seeded, code: '424242' }) });
    assert(right.status === 200, `right code: ${right.status} ${JSON.stringify(right.body?.error)}`);
    const after = await me(login.body.data.token);
    assert(after.verification_level >= 1, `confirmed: ${after.verification_level}`);
    assert(after.notification_email === email, `the confirmed address: ${after.notification_email}`);
  });

  await test('2. sign-up without an address works exactly as before', async () => {
    const name = `nomail${stamp()}`;
    const reg = await register(name);
    assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    assert(reg.body.data.verification_id === null, `no verification: ${JSON.stringify(reg.body.data.verification_id)}`);
    assert(reg.body.data.email_sent === false, 'nothing mailed');
    const login = await ownerSignIn(BASE, name, PASSWORD);
    assert(login.status === 200, `sign-in ${login.status}`);
    const d = await me(login.body.data.token);
    assert(!d.notification_email, `no address: ${JSON.stringify(d.notification_email)}`);
  });

  await test('3. a malformed address is refused, and no account is made', async () => {
    const name = `badmail${stamp()}`;
    const reg = await register(name, { email: 'not-an-address' });
    assert(reg.status === 400 && reg.body.error?.code === 'VALIDATION_ERROR', `refused: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const login = await ownerSignIn(BASE, name, PASSWORD);
    assert(login.status === 401, `no account behind the refusal: ${login.status}`);
    // The corrected form goes through as a fresh sign-up.
    const again = await register(name);
    assert(again.status === 201, `the same name without the address: ${again.status} ${JSON.stringify(again.body?.error)}`);
  });

  await test('4. an address another account has verified is refused, and no account is made', async () => {
    const owner = `hasmail${stamp()}`;
    const email = `${owner}@example.test`;
    const first = await register(owner);
    assert(first.status === 201, `first account ${first.status}`);
    await markEmailVerified(owner, email);
    const name = `dupmail${stamp()}`;
    const reg = await register(name, { email: email.toUpperCase() });
    assert(reg.status === 409 && reg.body.error?.code === 'EMAIL_TAKEN', `taken: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const login = await ownerSignIn(BASE, name, PASSWORD);
    assert(login.status === 401, `no account behind the refusal: ${login.status}`);
  });

  await test('5. the served sign-up dialog offers the optional field, with its words in en, fi and es', async () => {
    const res = await fetch(`${BASE}/v1/libs/aimeat-auth.js`);
    assert(res.status === 200, `auth lib ${res.status}`);
    const lib = await res.text();
    for (const piece of ['registerEmailOptionalHint', 'aimeat-em-later', 'errEmailTaken']) {
      assert(lib.includes(piece), `the dialog carries ${piece}`);
    }
    for (const lang of ['en', 'fi', 'es']) {
      const loc = await fetch(`${BASE}/locales/${lang}.json`);
      assert(loc.status === 200, `${lang} ${loc.status}`);
      const modal = (await loc.json() as any).modal ?? {};
      for (const key of ['registerEmailOptionalHint', 'errEmailTaken', 'enterCodeDescOptional', 'confirmLater']) {
        assert(typeof modal[key] === 'string' && modal[key].length > 0, `${lang} modal.${key}`);
      }
    }
  });

  console.log(`\n  ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
