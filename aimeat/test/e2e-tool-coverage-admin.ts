/**
 * @file test/e2e-tool-coverage-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator tools on the node MCP, each run to its result and read back by the reader who needs
 *   it (Rule 2b, stub scan 2026-12-14):
 *     1. aimeat_admin_mint: the operator's agent holding operator:admin credits morsels to an agent; the
 *        agent's owner reads the new balance on GET /v1/wallet. The operator's agent without the word and
 *        another owner's wildcard agent are refused and the balance is read unchanged.
 *     2. aimeat_admin_totp_reset: an owner arms two-step sign-in; the same two agents are refused and the
 *        owner's factor is read still on; the operator's agent removes it, and the owner reads it off on
 *        GET /v1/security/overview, signs in with the password alone and reads the reset, naming the
 *        operator, on the account feed.
 *     3. aimeat_seo_status: the operator sets the site name; the operator's agent reads that name in the
 *        status; the agent without operator:admin is refused.
 *   The operator is made through the admin setup route, as e2e-help.ts does.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-tool-coverage-admin
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (stub scan batch A: aimeat_admin_mint, aimeat_admin_totp_reset, aimeat_seo_status).
 */
import { TOTP, Secret } from 'otpauth';
import { registerOwner, setupOperator, ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, auth, harness, json } from './helpers/purpose-kit.js';

const h = harness('Operator tools run to their result');
const STAMP = Date.now().toString(36);
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

const op = await setupOperator(BASE, ADMIN_PW, `tcop${STAMP}`);
const alice = await registerOwner(BASE, `tcalice${STAMP}`);
const bob = await registerOwner(BASE, `tcbob${STAMP}`);
const carol = await registerOwner(BASE, `tccarol${STAMP}`);
const opAdmin = await makeAgent(BASE, op, ['operator:admin'], `tcopadmin${STAMP}`);
const opReader = await makeAgent(BASE, op, ['memory:read'], `tcopread${STAMP}`);
const aliceWild = await makeAgent(BASE, alice, ['*'], `tcalicewild${STAMP}`);
const bobAgent = await makeAgent(BASE, bob, ['memory:read'], `tcbobai${STAMP}`);

const adminSession = await openSession(BASE, opAdmin.token, 'tc-admin');
const readerSession = await openSession(BASE, opReader.token, 'tc-op-reader');
const wildSession = await openSession(BASE, aliceWild.token, 'tc-alice-wild');

const get = (token: string, path: string) => json(path, { headers: auth(token) });
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
const balance = async (token: string) => {
    const r = await get(token, '/v1/wallet');
    assert(r.status === 200, `wallet ${err(r)}`);
    return Number(r.body.data.balance ?? 0);
};
const codeNow = (secret: string) => new TOTP({ secret: Secret.fromBase32(secret), algorithm: 'SHA1', digits: 6, period: 30 }).generate();
const twoFactor = async (token: string) => {
    const r = await get(token, '/v1/security/overview');
    assert(r.status === 200, `security overview ${err(r)}`);
    return r.body.data.two_factor as { enabled: boolean; pending: boolean };
};

await h.test('1. aimeat_admin_mint: the operator\'s agent credits bob\'s agent and bob reads the balance; two refused callers change nothing', async () => {
    const before = await balance(bob.token);
    for (const [who, session] of [['the operator\'s agent without operator:admin', readerSession], ['another owner\'s wildcard agent', wildSession]] as const) {
        const refused = await callTool(session, 'aimeat_admin_mint', { gaii: bobAgent.gaii, amount: 40 });
        assert(refused.isError, `${who} minted: ${refused.text.slice(0, 200)}`);
    }
    assert(await balance(bob.token) === before, 'the refused mints credited nothing');
    const minted = await callTool(adminSession, 'aimeat_admin_mint', { gaii: bobAgent.gaii, amount: 25 });
    assert(!minted.isError && minted.data.minted === 25, `mint ${minted.text.slice(0, 300)}`);
    const after = await balance(bob.token);
    assert(after - before === 25, `bob reads the 25 morsels in his wallet: ${before} -> ${after}`);
});

await h.test('2. aimeat_admin_totp_reset: carol\'s factor survives two refused callers; the operator\'s agent removes it and carol reads it off, signs in with the password and reads the feed', async () => {
    const setup = await json('/v1/ghii/totp/setup', { method: 'POST', headers: auth(carol.token), body: '{}' });
    assert(setup.status === 200, `setup ${err(setup)}`);
    const verify = await json('/v1/ghii/totp/verify', { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ code: codeNow(setup.body.data.totp_secret) }) });
    assert(verify.status === 200 && verify.body.data.status === 'totp_enabled', `verify ${err(verify)}`);
    assert((await twoFactor(carol.token)).enabled === true, 'carol reads her factor on');

    for (const [who, session] of [['the operator\'s agent without operator:admin', readerSession], ['another owner\'s wildcard agent', wildSession]] as const) {
        const refused = await callTool(session, 'aimeat_admin_totp_reset', { name: carol.name });
        assert(refused.isError, `${who} reset carol's factor: ${refused.text.slice(0, 200)}`);
    }
    assert((await twoFactor(carol.token)).enabled === true, 'the refused resets left the factor on');
    const guarded = await ownerSignIn(BASE, carol.name);
    assert(guarded.body?.error?.code === 'TOTP_REQUIRED', `the password alone is not enough yet: ${err(guarded)}`);

    const reset = await callTool(adminSession, 'aimeat_admin_totp_reset', { name: carol.name });
    assert(!reset.isError && reset.data.two_factor === false && reset.data.ghii === carol.ghii, `reset ${reset.text.slice(0, 300)}`);
    const plain = await ownerSignIn(BASE, carol.name);
    assert(plain.status === 200 && typeof plain.body.data?.token === 'string', `carol signs in with the password alone: ${err(plain)}`);
    const token = plain.body.data.token as string;
    const tf = await twoFactor(token);
    assert(tf.enabled === false && tf.pending === false, `carol reads the factor off and the secret gone: ${JSON.stringify(tf)}`);
    const ev = await get(token, '/v1/account/events?limit=50');
    const row = (ev.body.data?.events ?? []).find((e: any) => e.kind === 'two_factor_reset_by_operator');
    assert(row && row.data?.operator === op.name, `carol's feed names the operator: ${JSON.stringify(row ?? ev.body).slice(0, 300)}`);
});

await h.test('3. aimeat_seo_status: the operator\'s agent reads the site name the operator set; the agent without operator:admin is refused', async () => {
    const name = `Coverage node ${STAMP}`;
    const set = await json('/v1/admin/config', { method: 'PUT', headers: auth(op.token), body: JSON.stringify({ changes: [{ path: 'seo.site_name', value: name }] }) });
    assert(set.status === 200, `set the site name ${err(set)}`);
    try {
        const refused = await callTool(readerSession, 'aimeat_seo_status', {});
        assert(refused.isError, `the agent without operator:admin read the status: ${refused.text.slice(0, 200)}`);
        const s = await callTool(adminSession, 'aimeat_seo_status', {});
        assert(!s.isError && s.data.identity?.site_name === name, `the status names the site: ${s.text.slice(0, 300)}`);
        assert(typeof s.data.sitemap?.url === 'string' && s.data.sitemap.url.endsWith('/sitemap.xml'), `the sitemap address: ${JSON.stringify(s.data.sitemap)}`);
    } finally {
        await json('/v1/admin/config/seo.site_name', { method: 'DELETE', headers: auth(op.token) });
    }
});

h.finish();
