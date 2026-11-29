/**
 * @file test/e2e-app-join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app joins its signed-in person into an organism that named the app, and takes them
 *   out again: POST /v1/organisms/:id/join and POST /v1/organisms/:id/leave with an app session
 *   holding organism:join, and the organism's join_apps (PUT /v1/organisms/:id).
 *
 *   What it holds: the app needs organism:join, which the person approves on the consent screen
 *   (social:write, whose sentence speaks of boards, is not enough); only the person of the session
 *   joins, never someone else; only an organism that named this app, never another one, the app
 *   maker's own other organisms included (a private one answers as missing); the organism's own
 *   policy decides (open joins at once, approval_required files a request that names the app,
 *   invite_only refuses); a member is told ALREADY_MEMBER; leaving follows the same rule; only the
 *   organism's owners and admins name apps, and only apps the node knows.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-join
 * @version-history
 *   v1.0.0 — 2026-11-29 — Initial.
 */
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { BASE, assert, auth, harness, json } from './helpers/purpose-kit.js';

const h = harness('An app joins its person into an organism that named the app');
const STAMP = Date.now().toString(36);
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

const maker = await registerOwner(BASE, `ajmk${STAMP}`);     // makes the app and runs most organisms
const person = await registerOwner(BASE, `ajps${STAMP}`);    // uses the app
const other = await registerOwner(BASE, `ajot${STAMP}`);     // another account with organisms of its own

const FILE = `appjoin-${STAMP}.html`;
const PLAIN = `appjoin-plain-${STAMP}.html`;
const APP_NAME = `Glide ${STAMP}`;
const page = (scopes: string) => `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scopes}"></head><body><h1>GLIDE</h1></body></html>`;

/** An app session for `who` on the maker's app `file`: the visible consent flow, approved by `who`. */
async function appSession(who: { name: string; token: string }, file: string, scope: string): Promise<{ status: number; token: string; error?: unknown }> {
    const redirect = 'http://localhost:9913/appjoin-callback';
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({ app: `${maker.name}/${file}`, response_type: 'code', scope, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const m = /req=([^&]+)/.exec(res.headers.get('location') ?? '');
    if (!m) return { status: res.status, token: '', error: res.headers.get('location') };
    const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ request_id: decodeURIComponent(m[1]) }) });
    if (con.status !== 200) return { status: con.status, token: '', error: con.body?.error };
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect }) });
    return { status: tok.status, token: tok.body?.data?.access_token ?? '', error: tok.body?.error };
}

async function organism(owner: { token: string }, name: string, join_policy: string, visibility: string): Promise<string> {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name, type: 'community', join_policy, visibility }) });
    assert(o.status === 201, `organism ${name}: ${o.status} ${JSON.stringify(o.body?.error)}`);
    return o.body.data.organism.id as string;
}
const name = (token: string, id: string, apps: string[]) => json(`/v1/organisms/${id}`, { method: 'PUT', headers: auth(token), body: JSON.stringify({ join_apps: apps }) });
const join = (token: string, id: string, body: unknown = {}) => json(`/v1/organisms/${id}/join`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const leave = (token: string, id: string) => json(`/v1/organisms/${id}/leave`, { method: 'POST', headers: auth(token), body: '{}' });
const isMember = async (id: string, who: string) => {
    const r = await json(`/v1/organisms/${id}/members`, { headers: auth(maker.token) });
    return ((r.body?.data?.members ?? []) as Array<{ ghii: string }>).some(m => m.ghii === who || m.ghii.startsWith(`${who}@`));
};

let open = '', approval = '', inviteOnly = '', privateOpen = '', makersOther = '', makersPrivateOther = '', othersOpen = '', othersNaming = '';
let appToken = '', plainToken = '';
const APP_REF = () => `${maker.name}/${FILE}`;

await h.test('setup: the maker publishes two apps and makes six organisms, four naming the app; another account makes two', async () => {
    for (const [file, scopes] of [[FILE, 'memory:read organism:join'], [PLAIN, 'memory:read social:write']]) {
        const pub = await json('/v1/apps', { method: 'POST', headers: auth(maker.token),
            body: JSON.stringify({ filename: file, content: b64(page(scopes)), name: file === FILE ? APP_NAME : `Plain ${STAMP}`, description: 'd', category: 'utility' }) });
        assert(pub.status === 201, `publish ${file}: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    }
    open = await organism(maker, `Pilots ${STAMP}`, 'open', 'public');
    approval = await organism(maker, `Club ${STAMP}`, 'approval_required', 'public');
    inviteOnly = await organism(maker, `Crew ${STAMP}`, 'invite_only', 'public');
    privateOpen = await organism(maker, `Family ${STAMP}`, 'open', 'private');
    makersOther = await organism(maker, `Work ${STAMP}`, 'open', 'public');            // the maker's, never named
    makersPrivateOther = await organism(maker, `Board ${STAMP}`, 'open', 'private');   // the maker's, never named
    othersOpen = await organism(other, `Elsewhere ${STAMP}`, 'open', 'public');       // never named
    othersNaming = await organism(other, `Shared ${STAMP}`, 'open', 'public');        // names the maker's app
    // The open organism names the plain app too, so test 2 is refused for the missing word, not the list.
    const naming: Array<[string, string[]]> = [
        [open, [APP_REF(), `${maker.name}/${PLAIN}`]],
        [approval, [APP_REF()]], [inviteOnly, [APP_REF()]], [privateOpen, [APP_REF()]],
    ];
    for (const [id, apps] of naming) {
        const r = await name(maker.token, id, apps);
        assert(r.status === 200, `name the app on ${id}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    const r = await name(other.token, othersNaming, [APP_REF()]);
    assert(r.status === 200 && JSON.stringify(r.body?.data?.organism?.joinApps) === JSON.stringify([APP_REF()]), `the other account names the app: ${r.status} ${JSON.stringify(r.body?.data?.organism?.joinApps ?? r.body?.error)}`);
});

await h.test('setup checks: join_apps takes only apps the node knows, only from an owner or admin, and an empty list clears it', async () => {
    const unknown = await name(maker.token, makersOther, [`${maker.name}/nothing-${STAMP}.html`]);
    assert(unknown.status === 400 && unknown.body?.error?.code === 'APP_NOT_FOUND', `unknown app ${unknown.status} ${JSON.stringify(unknown.body?.error)}`);
    const byStranger = await name(person.token, makersOther, [APP_REF()]);
    // The organism is public, so a stranger is told 403 rather than "not found".
    assert(byStranger.status === 403, `a stranger names an app: ${byStranger.status} ${JSON.stringify(byStranger.body?.error)}`);
    const set = await name(maker.token, makersOther, [APP_REF()]);
    assert(set.status === 200, `set ${set.status}`);
    const cleared = await name(maker.token, makersOther, []);
    assert(cleared.status === 200 && !(cleared.body?.data?.organism?.joinApps ?? []).length, `clear ${cleared.status} ${JSON.stringify(cleared.body?.data?.organism?.joinApps)}`);
});

await h.test('1. the person approves organism:join for the app on the consent screen', async () => {
    const s = await appSession(person, FILE, 'memory:read organism:join');
    assert(s.status === 200 && !!s.token, `app session with organism:join: ${s.status} ${JSON.stringify(s.error)}`);
    appToken = s.token;
    const p = await appSession(person, PLAIN, 'memory:read social:write');
    assert(p.status === 200 && !!p.token, `plain app session: ${p.status} ${JSON.stringify(p.error)}`);
    plainToken = p.token;
});

await h.test('2. an app without organism:join is refused, social:write or not (403)', async () => {
    const r = await join(plainToken, open);
    assert(r.status === 403, `join without organism:join: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(!(await isMember(open, person.name)), 'the person became a member without organism:join');
});

await h.test("3. the app joins its person into the maker's open organism (201 joined)", async () => {
    const r = await join(appToken, open);
    assert(r.status === 201 && r.body?.data?.status === 'joined', `join ${r.status} ${JSON.stringify(r.body)}`);
    assert(await isMember(open, person.name), 'the person is not a member after joining');
});

await h.test('4. again: 409 ALREADY_MEMBER', async () => {
    const r = await join(appToken, open);
    assert(r.status === 409 && r.body?.error?.code === 'ALREADY_MEMBER', `second join ${r.status} ${JSON.stringify(r.body?.error)}`);
});

await h.test('5. approval_required files a request that names the app (202 pending)', async () => {
    const r = await join(appToken, approval, { message: 'From the app' });
    assert(r.status === 202 && r.body?.data?.status === 'pending', `join ${r.status} ${JSON.stringify(r.body)}`);
    const list = await json(`/v1/organisms/${approval}/join-requests`, { headers: auth(maker.token) });
    const req = ((list.body?.data?.join_requests ?? []) as any[]).find(x => x.ghii === person.name || String(x.ghii).startsWith(`${person.name}@`));
    assert(req?.status === 'pending' && req.via?.kind === 'app' && req.via.ref === `${maker.name}/${FILE}` && req.via.label === APP_NAME, `request: ${JSON.stringify(req)}`);
    assert(!(await isMember(approval, person.name)), 'approval_required let the person in at once');
});

await h.test('6. invite_only refuses (403 INVITE_ONLY)', async () => {
    const r = await join(appToken, inviteOnly);
    assert(r.status === 403 && r.body?.error?.code === 'INVITE_ONLY', `join ${r.status} ${JSON.stringify(r.body?.error)}`);
});

await h.test('7. a private open organism that named the app takes the person (201)', async () => {
    const r = await join(appToken, privateOpen);
    assert(r.status === 201 && r.body?.data?.status === 'joined', `join ${r.status} ${JSON.stringify(r.body)}`);
});

await h.test("8. an organism that did not name the app is refused, the maker's own ones too: public 403 NOT_APPS_ORGANISM, private 404", async () => {
    const own = await join(appToken, makersOther);
    assert(own.status === 403 && own.body?.error?.code === 'NOT_APPS_ORGANISM', `the maker's other organism ${own.status} ${JSON.stringify(own.body?.error)}`);
    assert(!(await isMember(makersOther, person.name)), "the app joined the person into the maker's organism that never named it");
    const ownHidden = await join(appToken, makersPrivateOther);
    assert(ownHidden.status === 404, `the maker's other private organism ${ownHidden.status} ${JSON.stringify(ownHidden.body?.error)}`);
    const foreign = await join(appToken, othersOpen);
    assert(foreign.status === 403 && foreign.body?.error?.code === 'NOT_APPS_ORGANISM', `another account's organism ${foreign.status} ${JSON.stringify(foreign.body?.error)}`);
    assert(!(await isMember(othersOpen, person.name)), 'the app joined the person into an organism that never named it');
});

await h.test("9. another account's organism that named the app takes the person: the organism decides (201)", async () => {
    const r = await join(appToken, othersNaming);
    assert(r.status === 201 && r.body?.data?.status === 'joined', `join ${r.status} ${JSON.stringify(r.body)}`);
});

await h.test('10. leave: the app takes its person out of an organism that named it, never out of one that did not', async () => {
    const own = await leave(appToken, open);
    assert(own.status === 200 && own.body?.data?.left === true, `leave ${own.status} ${JSON.stringify(own.body)}`);
    assert(!(await isMember(open, person.name)), 'still a member after leaving');
    const inPerson = await json(`/v1/organisms/${makersOther}/join`, { method: 'POST', headers: auth(person.token), body: '{}' });
    assert(inPerson.status === 201, `the person joins the maker's other organism in person: ${inPerson.status}`);
    const notNamed = await leave(appToken, makersOther);
    assert(notNamed.status === 403 && notNamed.body?.error?.code === 'NOT_APPS_ORGANISM', `leave where not named ${notNamed.status} ${JSON.stringify(notNamed.body?.error)}`);
    assert(await isMember(makersOther, person.name), 'the app took the person out of an organism that never named it');
    const noScope = await leave(plainToken, privateOpen);
    assert(noScope.status === 403, `leave without organism:join ${noScope.status}`);
});

await h.test("11. the person's own sign-in still joins as before, and an app session never joins anybody but its person", async () => {
    // The session's person is the only one an app can act for: the route reads who joins from the
    // signed session, never from the body.
    const r = await join(appToken, privateOpen, { ghii: maker.name, target_ghii: other.name });
    assert(r.status === 409 && r.body?.error?.code === 'ALREADY_MEMBER', `a body naming others changes nothing: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(!(await isMember(privateOpen, other.name)), 'the body named someone else and they joined');
});

h.finish();
