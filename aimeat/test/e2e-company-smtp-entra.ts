/**
 * @file test/e2e-company-smtp-entra.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a company's own sending identity signed in with an Entra ID app registration
 *   (PUT /v1/companies/:id/smtp auth_method entra, services/company/company-smtp.ts;
 *   wish-yrityksen-oma-smtp-ilman-salasanaa-exchange-online-basic-aut):
 *   - a password identity changes to the app registration: switching without a client secret, a
 *     password sent with the entra method and "common" as the tenant are refused, and a read after
 *     them shows nothing changed;
 *   - the saved sign-in reads back with its tenant, client id and mailbox, and never the secret;
 *   - an update without the method keeps it and its secret; going back to a password does not keep
 *     the client secret as a password;
 *   - another owner can neither read nor change it.
 *   The send itself (token request, XOAUTH2 line) is proven against a local token endpoint and SMTP
 *   listener in test/unit/company-smtp-entra.test.ts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=company-smtp-entra
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial; the case was 16b of e2e-companies.ts for one commit.
 */
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const TENANT = 'contoso.onmicrosoft.com';
const CLIENT = '11111111-2222-3333-4444-555555555555';

(async () => {
    console.log('\n── A company\'s own mail server signed in with an Entra app registration ──');
    const alice = await registerOwner(BASE, `smtpentraa${Date.now()}`);
    const bob = await registerOwner(BASE, `smtpentrab${Date.now()}`);
    const A = { Authorization: `Bearer ${alice.token}` };
    const B = { Authorization: `Bearer ${bob.token}` };
    const made = await json('/v1/companies', { method: 'POST', headers: A, body: JSON.stringify({ name: 'Laskutus Oy', slug: `laskutus${Date.now().toString(36)}` }) });
    assert(made.status === 201 || made.status === 200, `company: ${made.status} ${JSON.stringify(made.body?.error)}`);
    const url = `/v1/companies/${made.body.data.company.id}/smtp`;
    const base = { host: '127.0.0.1', port: 1, from_address: 'laskut@perustaja.fi' };
    const read = async (headers = A) => (await json(url, { headers })).body.data?.smtp;
    const put = (body: Record<string, unknown>, headers = A) => json(url, { method: 'PUT', headers, body: JSON.stringify({ ...base, ...body }) });

    await test('setup: a password sign-in', async () => {
        const r = await put({ username: 'smtp-user', password: 'mailbox-password' });
        assert(r.status === 200, `password identity: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const s = await read();
        assert(s?.authMethod === 'password' && s?.passwordSet === true, `stored as a password sign-in: ${JSON.stringify(s)}`);
    });

    await test('refusals: no client secret on the switch, a password with entra, "common" as the tenant; nothing changes', async () => {
        const noSecret = await put({ auth_method: 'entra', entra_tenant_id: TENANT, entra_client_id: CLIENT });
        expectRefusal(noSecret, 400, 'INVALID_SMTP');
        assert(/client_secret/.test(String(noSecret.body.error?.message)), `the refusal names client_secret: ${noSecret.body.error?.message}`);
        expectRefusal(await put({ auth_method: 'entra', entra_tenant_id: TENANT, entra_client_id: CLIENT, password: 'x' }), 400, 'INVALID_SMTP');
        const common = await put({ auth_method: 'entra', entra_tenant_id: 'common', entra_client_id: CLIENT, client_secret: 's' });
        expectRefusal(common, 400, 'INVALID_SMTP');
        assert(/entra_tenant_id/.test(String(common.body.error?.message)), `the refusal names the tenant: ${common.body.error?.message}`);
        const s = await read();
        assert(s?.authMethod === 'password' && s?.passwordSet === true && s?.entraClientId === null, `nothing changed: ${JSON.stringify(s)}`);
    });

    const SECRET = `entra-secret-${Date.now().toString(36)}`;
    await test('the app registration is saved and read back without its secret', async () => {
        const r = await put({ username: 'Laskut@Perustaja.fi', auth_method: 'entra', entra_tenant_id: TENANT, entra_client_id: CLIENT, client_secret: SECRET });
        assert(r.status === 200, `saved: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const got = await json(url, { headers: A });
        const s = got.body.data?.smtp;
        assert(s?.authMethod === 'entra' && s?.entraTenantId === TENANT && s?.entraClientId === CLIENT && s?.username === 'laskut@perustaja.fi' && s?.passwordSet === true,
            `read back as the entra sign-in: ${JSON.stringify(s)}`);
        assert(!JSON.stringify(got.body).includes(SECRET) && !('passwordEnc' in s), 'the client secret is never read back');
    });

    await test('another owner can neither read nor change it', async () => {
        expectHiddenFromOther(await json(url, { headers: B }), "another owner's read of the company's sending identity");
        expectHiddenFromOther(await put({ auth_method: 'password', password: 'taken' }, B), "another owner's write of the company's sending identity");
        const s = await read();
        assert(s?.authMethod === 'entra' && s?.entraClientId === CLIENT, `unchanged: ${JSON.stringify(s)}`);
    });

    await test('an update without the method keeps it; back to a password, the client secret is not kept', async () => {
        const keep = await put({ from_address: 'laskut2@perustaja.fi' });
        assert(keep.status === 200 && keep.body.data.smtp.authMethod === 'entra' && keep.body.data.smtp.passwordSet === true,
            `kept: ${JSON.stringify(keep.body.data?.smtp ?? keep.body.error)}`);
        const back = await put({ auth_method: 'password', username: 'smtp-user' });
        assert(back.status === 200, `back to a password: ${back.status}`);
        const s = await read();
        assert(s?.authMethod === 'password' && s?.passwordSet === false && s?.entraClientId === null && s?.entraTenantId === null,
            `the client secret is not kept as a password: ${JSON.stringify(s)}`);
    });

    finish();
})();
