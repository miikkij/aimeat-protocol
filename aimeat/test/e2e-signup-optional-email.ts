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
 *   - a malformed address is refused before any account exists, so a second press with a corrected
 *     form is a fresh sign-up; an address another account has verified gets the answer a fresh one
 *     gets (F-fb2e87eb74), and the new account's own profile shows it unconfirmed, as a fresh one,
 *     while signing in with the address stays its holder's (security review, item 37.4);
 *   - the served dialog carries the optional field and its words in en, fi and es;
 *   - another account cannot confirm the address with its verification id and code (hidden as
 *     missing), cannot read the identity credential (403), does not see the address on the public
 *     profile, and changes only its own address; the person then confirms with the same code;
 *   - the dialog's code field is a verification code for a new account and a reset code for a
 *     forgotten password.
 *
 *   The mailed code cannot be read here (no SMTP on the runner's server), so the right-code leg
 *   confirms a code the suite writes the way the node writes one (helpers/verified-email.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=signup-optional-email
 * @version-history
 *   2026-12-24 — Test 4: the new account's own profile reads the same with a taken address as with a
 *     free one; it asserted that the profile had no address (item 37.4; Jouni, 2026-12-24).
 *   2026-12-23 — Test 7: the two code fields of the dialog have a label each, in en, fi and es.
 *   2026-12-15 — Test 6: a second account is refused the first account's address (check:denial-coverage).
 *   2026-12-15 — Test 4: a taken address is answered as a fresh one, on the developer's decision of
 *     that day (F-fb2e87eb74).
 *   v1.0.1 — 2026-11-28 — On the shared harness (helpers/harness.ts), as check:suite-hygiene asks.
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { BASE, test, assert, json, finish, expectRefusal, expectHiddenFromOther } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { markEmailVerified, seedEmailVerification } from './helpers/verified-email.js';
import { sameJson } from './helpers/same-json.js';

const PASSWORD = 'OptionalEmail1234';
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

  await test('4. an address another account has verified gets the answer a fresh one gets, on the new account\'s own profile too', async () => {
    const owner = `hasmail${stamp()}`;
    const email = `${owner}@example.test`;
    const first = await register(owner);
    assert(first.status === 201, `first account ${first.status}`);
    await markEmailVerified(owner, email);
    const name = `dupmail${stamp()}`;
    const reg = await register(name, { email: email.toUpperCase() });
    // Assertion changed on the developer's decision of 2026-12-15 (F-fb2e87eb74): registration does not tell whether an address has an account
    assert(reg.status === 201 && typeof reg.body.data?.verification_id === 'string', `answered as a fresh address: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const login = await ownerSignIn(BASE, name, PASSWORD);
    assert(login.status === 200, `the new account signs in: ${login.status}`);
    const made = await me(login.body.data.token);
    // Assertion changed on the developer's decision of 2026-12-24 (item 37.4): it asserted no address
    // on the profile, which told the person who typed it that another account holds it.
    const freshName = `freshmail${stamp()}`;
    assert((await register(freshName, { email: `${freshName}@example.test` })).status === 201, 'a fresh address registers');
    const freshLogin = await ownerSignIn(BASE, freshName, PASSWORD);
    const fresh = await me(freshLogin.body.data.token);
    assert(made.notification_email === email, `the typed address waits on the account: ${JSON.stringify(made.notification_email)}`);
    assert(made.verification_level === 0 && fresh.verification_level === 0, `neither is confirmed: ${made.verification_level}, ${fresh.verification_level}`);
    assert(sameJson(Object.keys(made).sort(), Object.keys(fresh).sort()), `the two profiles have the same fields: ${Object.keys(made)} / ${Object.keys(fresh)}`);
    // The sign-in answer about the account is the same too.
    const facts = (d: any) => JSON.stringify(Object.keys(d).sort());
    assert(facts(login.body.data) === facts(freshLogin.body.data), `the two sign-ins answer the same fields: ${facts(login.body.data)} / ${facts(freshLogin.body.data)}`);
    // The holder's address is untouched, still proved and still the holder's.
    const holder = await me((await ownerSignIn(BASE, owner, PASSWORD)).body.data.token);
    assert(holder.notification_email === email && holder.verification_level >= 1, `the holder keeps it: ${holder.notification_email} level ${holder.verification_level}`);
    // A code against the new account's verification id confirms nothing.
    const guess = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: reg.body.data.verification_id, code: '000000' }) });
    expectRefusal(guess, 400, 'INVALID_CODE');
    assert((await me(login.body.data.token)).verification_level === 0, 'still unconfirmed');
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

  await test('6. another account cannot confirm, read or take the address a sign-up gave, and the person still confirms it', async () => {
    const alice = `alicemail${stamp()}`;
    const email = `${alice}@example.test`;
    const reg = await register(alice, { email });
    assert(reg.status === 201, `alice registers ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const aliceLogin = await ownerSignIn(BASE, alice, PASSWORD);
    assert(aliceLogin.status === 200, `alice signs in ${aliceLogin.status}`);
    const aliceToken = aliceLogin.body.data.token;
    const aliceGhii = (await me(aliceToken)).ghii;
    const bob = `bobmail${stamp()}`;
    assert((await register(bob)).status === 201, 'bob registers');
    const bobLogin = await ownerSignIn(BASE, bob, PASSWORD);
    assert(bobLogin.status === 200, `bob signs in ${bobLogin.status}`);
    const asBob = { Authorization: `Bearer ${bobLogin.body.data.token}` };

    // Bob holds alice's verification id and its right code, and still cannot confirm her address.
    const seeded = await seedEmailVerification(alice, email, '535353');
    const confirm = await json('/v1/ghii/email/confirm', { method: 'POST', headers: asBob, body: JSON.stringify({ verification_id: seeded, code: '535353' }) });
    expectHiddenFromOther(confirm, 'bob confirming alice\'s address');
    // Nor read the credential that names her verified identity.
    const credential = await json(`/v1/ghii/${encodeURIComponent(aliceGhii)}/credential`, { headers: asBob });
    expectRefusal(credential, 403, 'ACCESS_DENIED');
    // Her public profile, read as bob, does not carry the address.
    const pub = await json(`/v1/ghii/${encodeURIComponent(aliceGhii)}`, { headers: asBob });
    assert(pub.status === 200 && !('notification_email' in (pub.body?.data ?? {})), `no address on the public profile: ${JSON.stringify(pub.body?.data)}`);
    // An address bob writes on his own account does not move alice's.
    const own = await json('/v1/ghii', { method: 'PUT', headers: asBob, body: JSON.stringify({ notification_email: `${bob}@example.test` }) });
    assert(own.status === 200, `bob sets his own address: ${own.status} ${JSON.stringify(own.body?.error)}`);

    // Nothing of alice's changed, and the code bob sent was not spent: she confirms with it.
    const still = await me(aliceToken);
    assert(still.notification_email === email && still.verification_level === 0, `alice unchanged: ${still.notification_email} level ${still.verification_level}`);
    const right = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: seeded, code: '535353' }) });
    assert(right.status === 200, `alice confirms: ${right.status} ${JSON.stringify(right.body?.error)}`);
    const after = await me(aliceToken);
    assert(after.verification_level >= 1 && after.notification_email === email, `alice confirmed: level ${after.verification_level} ${after.notification_email}`);
  });

  await test('7. the served dialog names the emailed code of a new account a verification code, and the reset\'s a reset code', async () => {
    const lib = await (await fetch(`${BASE}/v1/libs/aimeat-auth.js`)).text();
    // The word each field is drawn with: field(i.<key>||"<English>",'<input id="<id>" …').
    const keyOf = (id: string) => new RegExp(`\\.(\\w+)\\s*\\|\\|\\s*["'][^"']*["'],\\s*["'\`]<input id=\\\\?"${id}`).exec(lib)?.[1];
    assert(keyOf('aimeat-fpw-code') === 'codeLabel', `the reset field reads modal.${keyOf('aimeat-fpw-code')}`);
    assert(keyOf('aimeat-em-code') === 'verificationCodeLabel', `the verification field reads modal.${keyOf('aimeat-em-code')}`);
    const words: Record<string, [string, string]> = {
      en: ['Reset code', 'Verification code'],
      fi: ['Palautuskoodi', 'Vahvistuskoodi'],
      es: ['Código de restablecimiento', 'Código de verificación'],
    };
    for (const [lang, [reset, verification]] of Object.entries(words)) {
      const modal = (await (await fetch(`${BASE}/locales/${lang}.json`)).json() as any).modal ?? {};
      assert(modal.codeLabel === reset, `${lang} reset label: ${modal.codeLabel}`);
      assert(modal.verificationCodeLabel === verification, `${lang} verification label: ${modal.verificationCodeLabel}`);
    }
  });

  finish();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
