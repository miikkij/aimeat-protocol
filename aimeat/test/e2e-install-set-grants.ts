/**
 * @file e2e-install-set-grants.ts
 * @description An install set records the owner's grant for each app it installs (the purchase is the
 *   approval, Jouni 2026-10-04), the owner's welcome link opens the set's landing app signed in, and
 *   that app then signs in through the silent bridge with no consent screen. Beside it: the visible
 *   consent flow never treats a package-installed app as the owner's own, the authorize route carries
 *   the create-account hint, and the sign-in routes refuse a request from an app.
 * @structure
 *   - Setup: one node with an app origin; a vendor publishes an app package (it declares two scopes)
 *     and an install bundle that lists it
 *   - Phase 1: the plan shows grant_apps and landing; the apply records the grant for the app
 *   - Phase 2: the welcome link opens the landing app, and the app signs in silently with the scopes
 *     it declares; asking for more goes to the consent screen
 *   - Phase 3: a revoke stays revoked when the set is applied again; grant_apps:false records nothing
 *   - Phase 4: the visible flow marks the app package_app and carries prompt=create
 *   - Phase 5: sign-in and registration from an app (app Origin, isolated frame, app Host) answer 403
 *     APP_ORIGIN_SIGN_IN; the node's own callers and the SAML form post are untouched; with the
 *     setting off the same request is let through
 *   - Phase 6: an owner installing a package: someone else's package records no grant unless the
 *     owner chooses grant_apps, the owner's own package approves its app, an agent approves no scope
 *     it lacks, and a grant_apps that is not a boolean is refused
 *   - Phase 7: a repository node R (secaudit 2026-10-10): a real apply refused as NOT_A_BUNDLE links
 *     no peer and pulls nothing (I17); "startup" is a reserved account name; an owner's set install
 *     cannot pull from a peer with package federation off, records the owner's GHII, and adds no
 *     trusted package source (I18)
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-install-set-grants
 * @version-history
 *   2026-12-21 — The served auth library's prelude says whether the node refuses sign-in from an app's
 *     address, with the setting on and off (auth/app-sign-in.js).
 *   2026-12-15 — Rule 2b: a registration refused from the isolated frame or under a reserved name is read
 *     back as no account (its sign-in answers 401).
 *   v1.4.0 — 2026-12-13 — Phase 1: the owner's home state names the landing app as the package's start
 *     (`packageStarts`, services/home/package-starts.ts), and another account's names none.
 *   v1.3.2 — 2026-12-01 — openInBrowser comes from helpers/open-sign-in-link.ts and presses Sign in after the GET, which no longer spends the link.
 *   v1.3.1 — 2026-10-23 — setupOwner and the repository's vendor use setupOperator, mintAgain the
 *     password sign-in; the reserved-name refusal sends a password, so the name is what it refuses.
 *     POST /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-16 —The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.3.0 — 2026-10-10 — Phase 7: a repository node, for secaudit 2026-10-10 I17 and I18.
 *   v1.2.0 — 2026-10-05 — Phase 3: an apply into an account that existed before leaves the operator
 *     trail (operator_acted) in its feed, and the first apply, which created it, leaves none
 *     (secaudit 2026-10, S4).
 *   v1.1.0 — 2026-10-04 — Phase 6: the owner's own install (Jouni: installing it is approving it).
 *   v1.0.0 — 2026-10-04 — Initial.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import type { AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import type { Storage } from '../src/storage/interface.js';
import { setActiveEmailService, type EmailService } from '../src/services/email.js';
import { hostRequest } from './helpers/host-request.js';
import { sign } from '../src/auth/keypair.js';
import { installSetRepositories } from '../src/services/install/set-trust.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { ownerToken, setupOperator, OWNER_PASSWORD } from './helpers/owner-login.js';
import { openInBrowser } from './helpers/open-sign-in-link.js';
import { expectRefusal } from './helpers/harness.js';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

// 28752: no other suite names it.
const PORT = 28752;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const ts = Date.now() % 1000000;
const NODE_ID = `aimeat-test-001-isgrant${ts}`;
const SCOPES = 'memory:read storage:read';

let config: AimeatConfig;
let storage: Storage;
let server: Server;
let adminPw = '';

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function setupOwner(name: string): Promise<string> {
    return (await setupOperator(BASE, adminPw, name)).token;
}

const mails: { to: string; method: string; args: unknown[] }[] = [];
const captureMail = new Proxy({ enabled: true } as Record<string | symbol, unknown>, {
    get: (target, prop) => {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return async (to: string, ...args: unknown[]) => { mails.push({ to, method: prop, args }); return true; };
    },
}) as unknown as EmailService;

/** The sign-in link in the welcome mail to `email`. */
function welcomeLink(email: string): string {
    const m = mails.filter(x => x.to === email && x.method === 'sendRaw').pop();
    assert(!!m, `a welcome mail to ${email}`);
    const text = String(m!.args[2] ?? '');
    const link = /https?:\/\/\S+\/v1\/ghii\/magic-link\/open\?\S+/.exec(text)?.[0];
    assert(!!link, `a sign-in link in the mail: ${text.slice(0, 300)}`);
    return link!;
}


/** The silent bridge as the apex bridge page calls it: the session cookie and the app's origin. */
async function silent(origin: string, scope: string, rt: string) {
    const res = await fetch(`${BASE}/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(scope)}`,
        { headers: { Cookie: `aimeat_rt=${encodeURIComponent(rt)}` } });
    return (await res.json() as any).data as { ok: boolean; error?: string; reason?: string; scope?: string; own?: boolean; grant_id?: string };
}

const APP_HTML = `<!DOCTYPE html><html><head><title>Shop</title><meta name="aimeat-scopes" content="${SCOPES}"></head><body>shop</body></html>`;
const MANIFEST = { objectTypes: [{ name: 'order', schemaRef: 'schema:order@1', namespace: 'orders', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };

let opsToken = '';
let vendorToken = '';
let shopGroup = '';
let setupGroup = '';
const ACME = `acme${ts}`;
const ACME_EMAIL = `acme${ts}@example.org`;
let appTarget = '';
let appOrigin = '';
let acmeRt = '';

const installSet = (extra: Record<string, unknown> = {}) => ({
    spec: 'aimeat.install-set/1',
    bundle: { group_id: setupGroup },
    owner: { name: ACME, email: ACME_EMAIL },
    landing: { group_id: shopGroup, app: 'app-shop' },
    ...extra,
});

console.log('\n=== AIMEAT Install Set Grants E2E ===\n');
console.log('Setup');

await test('Boot a node with an app origin, an operator and a vendor', async () => {
    adminPw = randomBytes(16).toString('base64url');
    process.env.AIMEAT_PORT = String(PORT);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    process.env.AIMEAT_ADMIN_PASSWORD = adminPw;
    process.env.AIMEAT_NODE_ID = NODE_ID;
    process.env.AIMEAT_BASE_URL = BASE;
    ({ config } = loadConfig({}));
    Object.assign(config, {
        port: PORT, nodeId: NODE_ID, baseUrl: BASE, devMode: true, testMode: true, adminPassword: adminPw,
        ...(await ownNodeDb(String(PORT), { memory: true })).config, packagesEnabled: true, packageCreateRole: 'owner',
        appHost: APP_HOST, appOriginEnabled: true, appOriginSignInRefuse: true,
        // Phase 6 makes six accounts through the admin setup routes, which allow five a minute.
        adminAuthRateLimitMax: 100,
    });
    const made = await createServer(config);
    storage = made.storage;
    server = await new Promise<Server>((resolve) => { const s = made.app.listen(PORT, '127.0.0.1', () => resolve(s)); });
    opsToken = await setupOwner(`ops${ts}`);
    vendorToken = await setupOwner(`vendor${ts}`);
    setActiveEmailService(captureMail);
});

await test('The vendor publishes an app package that declares two scopes, and a bundle that lists it', async () => {
    const shop = await json('/v1/packages', {
        method: 'POST', headers: auth(vendorToken),
        body: JSON.stringify({ name: `shop${ts}`, description: 'A shop app', category: 'utility', visibility: 'public',
            components: [{ id: 'app-shop', type: 'app', label: 'Shop', content: APP_HTML, dependencies: [] }] }),
    });
    assert(shop.status === 201, `shop: ${shop.status} ${JSON.stringify(shop.body)}`);
    shopGroup = shop.body.data.packageGroupId;
    const bundle = {
        spec: 'aimeat.install-bundle/1', name: 'Shop setup',
        packages: [{ group_id: shopGroup, mode: 'managed' }],
        organisms: [{ key: 'team', name: 'Team', workspaces: [{ key: 'orders', name: 'Orders', manifest: MANIFEST }] }],
        agents: [],
    };
    const setup = await json('/v1/packages', {
        method: 'POST', headers: auth(vendorToken),
        body: JSON.stringify({ name: `setup${ts}`, description: 'The shop setup', category: 'utility', visibility: 'public',
            components: [{ id: 'install-bundle', type: 'memory', label: 'Install bundle', content: JSON.stringify(bundle), dependencies: [] }] }),
    });
    assert(setup.status === 201, `bundle: ${setup.status} ${JSON.stringify(setup.body)}`);
    setupGroup = setup.body.data.packageGroupId;
});

console.log('\nPhase 1 — The plan and the apply');

await test('A landing app the bundle does not list is refused, naming the field', async () => {
    const r = await json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ landing: { group_id: 'other::x', app: 'app-shop' } }), dry_run: true }) });
    assert(r.status === 400 && /landing/.test(r.body.error?.message ?? ''), `expected 400 on landing: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('The plan says the set records the app grants and names the landing app', async () => {
    const r = await json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: installSet(), dry_run: true }) });
    assert(r.status === 200, `plan: ${r.status} ${JSON.stringify(r.body)}`);
    const plan = r.body.data.plan;
    assert(plan.grant_apps === true, `grant_apps: ${JSON.stringify(plan)}`);
    assert(plan.landing?.group_id === shopGroup && plan.landing?.app === 'app-shop', `landing: ${JSON.stringify(plan.landing)}`);
});

await test('The apply records the owner\'s grant for the installed app, for exactly the scopes it declares', async () => {
    const r = await json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: installSet() }) });
    assert(r.status === 201, `apply: ${r.status} ${JSON.stringify(r.body)}`);
    const grants = r.body.data.record.app_grants ?? {};
    const keys = Object.keys(grants);
    assert(keys.length === 1 && keys[0].startsWith(`${ACME}/`), `one grant for an app of ${ACME}: ${JSON.stringify(grants)}`);
    appTarget = keys[0];
    assert(grants[appTarget].result === 'granted', `granted: ${JSON.stringify(grants[appTarget])}`);
    assert([...grants[appTarget].scopes].sort().join(' ') === SCOPES.split(' ').sort().join(' '), `the declared scopes: ${JSON.stringify(grants[appTarget].scopes)}`);
    const filename = appTarget.slice(appTarget.indexOf('/') + 1);
    assert(r.body.data.record.landing_path === `/v1/apps/${ACME}/${filename}?mode=inline`, `the record names the landing path: ${r.body.data.record.landing_path}`);
    const row = await storage.getAppGrantByOwnerAndApp(ACME, appTarget);
    assert(!!row && !row.revoked, `a live grant row for ${appTarget}`);
});

await test('The owner\'s home names the landing app as the package\'s start, from the install\'s own record', async () => {
    // GET /v1/home/state answers readHomeState for the signed-in owner; read here in-process, so the
    // owner's sign-in cookie, which later tests use, is not rotated by a refresh.
    const { readHomeState } = await import('../src/services/home/state.js');
    const state = await readHomeState(storage, config, ACME);
    const filename = appTarget.slice(appTarget.indexOf('/') + 1);
    assert(state.packageStarts.length === 1, `one start: ${JSON.stringify(state.packageStarts)}`);
    const [start] = state.packageStarts;
    assert(start.package === 'Shop setup' && start.app === filename && start.name === 'Shop', `the start: ${JSON.stringify(start)}`);
    assert(new URL(start.url).hostname.endsWith(APP_HOST), `it opens on the app host: ${start.url}`);
    // Another account has no start: the record is the owner's.
    const ops = await readHomeState(storage, config, `ops${ts}`);
    assert(ops.packageStarts.length === 0, `ops has none: ${JSON.stringify(ops.packageStarts)}`);
});

console.log('\nPhase 2 — The welcome link and the silent sign-in');

await test('The owner\'s welcome link opens the landing app, signed in', async () => {
    const link = welcomeLink(ACME_EMAIL);
    const filename = appTarget.slice(appTarget.indexOf('/') + 1);
    assert(link.includes(`redirect=${encodeURIComponent(`/v1/apps/${ACME}/${filename}?mode=inline`)}`), `the link carries the landing app: ${link}`);
    const opened = await openInBrowser(link);
    assert(opened.status === 302 && !!opened.rt, `opened: ${opened.status} rt=${!!opened.rt}`);
    assert(opened.location === `${BASE}/v1/apps/${ACME}/${filename}?mode=inline`, `lands on the app: ${opened.location}`);
    acmeRt = opened.rt!;
    // The landing address sends the browser on to the app's own origin.
    const hop = await fetch(opened.location, { redirect: 'manual' });
    const to = hop.headers.get('location') ?? '';
    assert(hop.status === 301 && new URL(to).hostname.endsWith(`.${APP_HOST}`), `to the app origin: ${hop.status} ${to}`);
    appOrigin = new URL(to).origin;
});

await test('The installed app signs in silently, with no consent screen, for the scopes it declares', async () => {
    const r = await silent(appOrigin, SCOPES, acmeRt);
    assert(r.ok === true && r.own === false, `silent: ${JSON.stringify(r)}`);
    assert(SCOPES.split(' ').every(s => (r.scope ?? '').split(' ').includes(s)), `scopes: ${r.scope}`);
});

await test('The same app asking for a scope the purchase did not cover goes to the consent screen', async () => {
    const r = await silent(appOrigin, `${SCOPES} memory:write`, acmeRt);
    assert(r.ok === false && r.error === 'consent_required' && r.reason === 'app_updated', `widening: ${JSON.stringify(r)}`);
});

console.log('\nPhase 3 — Revoke, apply again, and a set that records nothing');

await test('A grant the owner revoked stays revoked when the set is applied again', async () => {
    const row = await storage.getAppGrantByOwnerAndApp(ACME, appTarget);
    await storage.updateAppGrant(row!.grantId, { revoked: true });
    const again = await json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: installSet() }) });
    assert(again.status === 201, `apply again: ${again.status} ${JSON.stringify(again.body)}`);
    assert(again.body.data.record.app_grants[appTarget].result === 'granted', `the record keeps the first grant: ${JSON.stringify(again.body.data.record.app_grants)}`);
    assert(!(await storage.getAppGrantByOwnerAndApp(ACME, appTarget)), 'no live grant came back');
    const r = await silent(appOrigin, SCOPES, acmeRt);
    assert(r.ok === false && r.error === 'consent_required', `asks again: ${JSON.stringify(r)}`);
});

await test('An apply into an account that existed before leaves the operator trail in its feed; the first apply, which made it, did not (secaudit 2026-10, S4)', async () => {
    // The first apply created ACME's account, so it welcomed them and wrote no trail; the second apply
    // above was into an account that existed, and the operator acting there is news for its holder.
    const events = await storage.listAccountEvents({ ownerGhii: `${ACME}@${NODE_ID}`, limit: 200 });
    const acted = events.filter((e: any) => e.kind === 'operator_acted' && e.data?.area === 'install-set');
    assert(acted.length === 1, `one operator_acted event for the second apply, got ${acted.length}: ${JSON.stringify(events.map((e: any) => e.kind))}`);
    assert(acted[0].data.action === 'apply' && !!acted[0].data.set && acted[0].data.apps === '1',
        `it names the set and the app given permissions: ${JSON.stringify(acted[0].data)}`);
});

await test('A set with grant_apps:false records no grant', async () => {
    const beta = `beta${ts}`;
    const r = await json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken),
        body: JSON.stringify({ install_set: installSet({ owner: { name: beta, email: `${beta}@example.org` }, grant_apps: false }) }) });
    assert(r.status === 201, `apply: ${r.status} ${JSON.stringify(r.body)}`);
    assert(!r.body.data.record.app_grants, `no app_grants: ${JSON.stringify(r.body.data.record.app_grants)}`);
    assert((await storage.listAppGrantsByOwner(beta)).length === 0, 'no grant rows');
});

console.log('\nPhase 4 — The visible consent flow');

await test('The authorize request marks a package-installed app package_app and carries prompt=create', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const q = new URLSearchParams({
        app: appTarget, response_type: 'code', response_mode: 'web_message', scope: SCOPES, redirect_uri: `${appOrigin}/`,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'create',
    });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const req = /req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1];
    assert(res.status === 302 && !!req, `authorize: ${res.status} ${res.headers.get('location')}`);
    const pending = await json(`/v1/app-grants/request/${req}`);
    assert(pending.body.data.package_app === true, `package_app: ${JSON.stringify(pending.body.data)}`);
    assert(pending.body.data.prompt === 'create', `prompt: ${pending.body.data.prompt}`);
    assert(pending.body.data.app_owner === ACME && pending.body.data.origin_bound === true, 'the owner and the origin binding as before');
});

await test('The authorize request carries prompt=key, and an unknown prompt as none', async () => {
    const requestWith = async (prompt: string) => {
        const verifier = randomBytes(32).toString('base64url');
        const q = new URLSearchParams({
            app: appTarget, response_type: 'code', response_mode: 'web_message', scope: SCOPES, redirect_uri: `${appOrigin}/`,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt,
        });
        const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
        const req = /req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1];
        assert(res.status === 302 && !!req, `authorize ${prompt}: ${res.status} ${res.headers.get('location')}`);
        return (await json(`/v1/app-grants/request/${req}`)).body.data;
    };
    assert((await requestWith('key')).prompt === 'key', 'prompt=key opens the code key field');
    assert((await requestWith('consent')).prompt === null, 'an unknown prompt is none');
});

console.log('\nPhase 5 — No sign-in from an app');

const login = (headers: Record<string, string>) => json('/v1/ghii/login', { method: 'POST', headers, body: JSON.stringify({ username: ACME, password: 'Wrong-pass-1234' }) });
// The install set made this account with the sign-in link and no password, so a request the guard
// lets through is answered by the password route itself: 400 NO_PASSWORD.
const reachedRoute = (r: { status: number; body: any }) => r.status === 400 && r.body.error?.code === 'NO_PASSWORD';

await test('A password sign-in with an app Origin is refused before the password is read', async () => {
    const r = await login({ Origin: `http://shop.${APP_HOST}` });
    assert(r.status === 403 && r.body.error?.code === 'APP_ORIGIN_SIGN_IN', `expected 403 APP_ORIGIN_SIGN_IN: ${r.status} ${JSON.stringify(r.body)}`);
    assert(/AIMEAT\.auth\.signIn\(\)/.test(r.body.error?.message ?? ''), 'the refusal names signIn()');
});

await test('From the isolated frame (Origin: null) registration and refresh are refused too', async () => {
    const reg = await json('/v1/ghii', { method: 'POST', headers: { Origin: 'null' }, body: JSON.stringify({ username: `x${ts}`, display_name: 'x', password: 'Strong-pass-1234' }) });
    assert(reg.status === 403 && reg.body.error?.code === 'APP_ORIGIN_SIGN_IN', `register: ${reg.status} ${JSON.stringify(reg.body)}`);
    const signIn = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `x${ts}`, password: 'Strong-pass-1234' }) });
    assert(signIn.status === 401, `the refused registration made no account: ${signIn.status}`);
    const ref = await json('/v1/auth/refresh', { method: 'POST', headers: { Origin: 'null', 'X-AIMEAT-Refresh': '1', Cookie: `aimeat_rt=${encodeURIComponent(acmeRt)}` } });
    assert(ref.status === 403 && ref.body.error?.code === 'APP_ORIGIN_SIGN_IN', `refresh: ${ref.status} ${JSON.stringify(ref.body)}`);
});

await test('A sign-in that arrives on an app host is refused', async () => {
    const res = await hostRequest(BASE, '/v1/ghii/login', `shop.${APP_HOST}:${PORT}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: ACME, password: 'Wrong-pass-1234' }),
    });
    assert(res.status === 403 && res.json<any>().error?.code === 'APP_ORIGIN_SIGN_IN', `app host: ${res.status} ${res.body.slice(0, 200)}`);
});

await test('The node\'s own callers are untouched: no Origin, the apex Origin, and the SAML form post', async () => {
    const none = await login({});
    assert(reachedRoute(none), `no Origin reaches the password route: ${none.status} ${JSON.stringify(none.body.error)}`);
    const apex = await login({ Origin: BASE });
    assert(reachedRoute(apex), `the apex Origin reaches the password route: ${apex.status} ${JSON.stringify(apex.body.error)}`);
    const acs = await json('/v1/ghii/login/saml/nope/acs', { method: 'POST', headers: { Origin: 'null' }, body: '{}' });
    // The SAML form post is not refused for its origin; the feature is off on the test node.
    expectRefusal(acs, 503, 'FEATURE_DISABLED');
});

await test('With the setting off, the same request from an app is let through (logged only)', async () => {
    config.appOriginSignInRefuse = false;
    try {
        const r = await login({ Origin: `http://shop.${APP_HOST}` });
        assert(reachedRoute(r), `reaches the password route: ${r.status} ${JSON.stringify(r.body.error)}`);
    } finally { config.appOriginSignInRefuse = true; }
});

// The served library follows the node: it refuses the password calls on an app's page, and opens the
// node's own window, only where the node refuses (auth/app-sign-in.js).
await test('The auth library says whether this node refuses, on and off', async () => {
    const lib = async () => (await fetch(`${BASE}/v1/libs/aimeat-auth.js`)).text();
    const on = await lib();
    assert(on.includes('"appSignInRefused":true') && on.includes('APP_ORIGIN_SIGN_IN'), 'with the setting on the prelude says so and the library carries the refusal');
    config.appOriginSignInRefuse = false;
    try {
        assert((await lib()).includes('"appSignInRefused":false'), 'with the setting off the prelude says so');
    } finally { config.appOriginSignInRefuse = true; }
});

console.log('\nPhase 6 — An owner installs a package themselves');

const installPkg = (token: string, group: string, body: Record<string, unknown> = {}) =>
    json(`/v1/packages/${encodeURIComponent(group)}/install`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const appOf = (out: { body: any }) => (out.body.data.installedComponents as any[]).find(c => c.type === 'app').registeredAs as string;

/** An agent of `owner` with exactly `scopes`, and its token. */
async function agentToken(ownerToken: string, owner: string, name: string, scopes: string[]): Promise<string> {
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ name, owner, capabilities: ['memory'], mode: 'interactive', scopes }) });
    assert(reg.status === 201, `agent ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const stamp = new Date().toISOString();
    const signature = await sign(reg.body.data.private_key, gaii + stamp);
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: stamp, signature }) });
    assert(tok.body.ok === true, `agent token ${name}: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.token as string;
}

await test('The dry run of someone else\'s package names what each app asks for, and that the apps will ask', async () => {
    const cara = await setupOwner(`cara${ts}`);
    const r = await installPkg(cara, shopGroup, { dry_run: true });
    assert(r.status === 200, `dry run: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.app_approval?.own_package === false && r.body.data.app_approval?.grant_apps_default === false, `app_approval: ${JSON.stringify(r.body.data.app_approval)}`);
    const app = r.body.data.capabilities.apps[0];
    assert(app && SCOPES.split(' ').every(s => app.scopes.includes(s)), `the app's scopes: ${JSON.stringify(app)}`);
});

await test('Someone else\'s package installed with no choice records no grant: each app asks on its first visit', async () => {
    const owner = `dora${ts}`;
    const token = await setupOwner(owner);
    const r = await installPkg(token, shopGroup);
    assert(r.status === 201 && !r.body.data.app_grants, `install: ${r.status} ${JSON.stringify(r.body.data?.app_grants)}`);
    assert(!(await storage.getAppGrantByOwnerAndApp(owner, `${owner}/${appOf(r)}`)), 'no grant row');
});

await test('Someone else\'s package installed with grant_apps:true approves its app for the declared scopes', async () => {
    const owner = `emil${ts}`;
    const token = await setupOwner(owner);
    const r = await installPkg(token, shopGroup, { grant_apps: true });
    const target = `${owner}/${appOf(r)}`;
    assert(r.status === 201 && r.body.data.app_grants?.[target]?.result === 'granted', `install: ${r.status} ${JSON.stringify(r.body.data?.app_grants)}`);
    const row = await storage.getAppGrantByOwnerAndApp(owner, target);
    assert(!!row && SCOPES.split(' ').every(s => row.scopes.includes(s)), `grant row: ${JSON.stringify(row?.scopes)}`);
});

await test('The owner\'s own package approves its app with no choice given', async () => {
    const owner = `finn${ts}`;
    const token = await setupOwner(owner);
    const pub = await json('/v1/packages', { method: 'POST', headers: auth(token),
        body: JSON.stringify({ name: `mine${ts}`, description: 'My app', category: 'utility', visibility: 'private',
            components: [{ id: 'app-mine', type: 'app', label: 'Mine', content: APP_HTML, dependencies: [] }] }) });
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
    const dry = await installPkg(token, pub.body.data.packageGroupId, { dry_run: true });
    assert(dry.body.data.app_approval?.own_package === true && dry.body.data.app_approval?.grant_apps_default === true, `own dry run: ${JSON.stringify(dry.body.data.app_approval)}`);
    const r = await installPkg(token, pub.body.data.packageGroupId);
    const target = `${owner}/${appOf(r)}`;
    assert(r.status === 201 && r.body.data.app_grants?.[target]?.result === 'granted', `install: ${r.status} ${JSON.stringify(r.body.data?.app_grants)}`);
});

await test('An agent approves no app a scope it does not hold: the app is left to ask', async () => {
    const owner = `gail${ts}`;
    const token = await setupOwner(owner);
    const agent = await agentToken(token, owner, 'installer', ['packages:write', 'packages:install-code', 'memory:read']);
    const r = await installPkg(agent, shopGroup, { grant_apps: true });
    assert(r.status === 201, `install: ${r.status} ${JSON.stringify(r.body)}`);
    const target = `${owner}/${appOf(r)}`;
    const step = r.body.data.app_grants?.[target];
    assert(step?.result === 'skipped' && /storage:read/.test(step.detail ?? ''), `skipped, naming storage:read: ${JSON.stringify(step)}`);
    assert(!(await storage.getAppGrantByOwnerAndApp(owner, target)), 'no grant row');
});

await test('The package sheet names what each app asks for, which the Packages page shows beside the choice', async () => {
    const r = await json(`/v1/packages/${encodeURIComponent(shopGroup)}`, { headers: auth(opsToken) });
    const access = r.body.data?.sheet?.appAccess ?? [];
    assert(r.status === 200 && access.length === 1, `appAccess: ${r.status} ${JSON.stringify(r.body.data?.sheet)}`);
    assert(access[0].declared === true && SCOPES.split(' ').every((s: string) => access[0].scopes.includes(s)), `the declared scopes: ${JSON.stringify(access[0])}`);
});

await test('grant_apps that is not true or false is refused', async () => {
    const r = await installPkg(opsToken, shopGroup, { grant_apps: 'yes' });
    assert(r.status === 400 && /grant_apps/.test(r.body.error?.message ?? ''), `expected 400: ${r.status} ${JSON.stringify(r.body)}`);
});

console.log('\nPhase 7 — A repository the set names (secaudit 2026-10-10, I17 and I18)');

// 28753: the repository node; no other suite names it. Booting it in this process takes over the
// token signing, so the accounts of this node get their tokens minted again (e2e-install-sets.ts).
const R_PORT = 28753;
const R_BASE = `http://127.0.0.1:${R_PORT}`;
const R_ID = `aimeat-test-001-isgrantrepo${ts}`;
let rServer: Server | undefined;
let rAdminPw = '';
let rVendor = '';
let rShop = '';
let rSetup = '';
const rJson = async (path: string, opts: RequestInit = {}) => {
    const res = await fetch(`${R_BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    return { status: res.status, body: await res.json() as any };
};
const mintAgain = (name: string): Promise<string> => ownerToken(BASE, name);
const peersOfN = async () => ((await json('/v1/federation/peers', { headers: auth(opsToken) })).body.data?.peers ?? []) as any[];
const rPublicKey = async () => (await rJson('/.well-known/aimeat')).body.data.public_key as string;
const pullFromR = (token: string, group: string) => json('/v1/federation/packages/pull', { method: 'POST', headers: auth(token), body: JSON.stringify({ group_id: group, node_id: R_ID }) });

await test('Boot a repository node R that serves a public app package and a public bundle that lists it', async () => {
    rAdminPw = randomBytes(16).toString('base64url');
    process.env.AIMEAT_PORT = String(R_PORT);
    process.env.AIMEAT_ADMIN_PASSWORD = rAdminPw;
    process.env.AIMEAT_NODE_ID = R_ID;
    process.env.AIMEAT_BASE_URL = R_BASE;
    const { config: rConfig } = loadConfig({});
    Object.assign(rConfig, {
        port: R_PORT, nodeId: R_ID, baseUrl: R_BASE, devMode: true, testMode: true, adminPassword: rAdminPw,
        ...(await ownNodeDb(String(R_PORT), { memory: true })).config, packagesEnabled: true, packageFederationEnabled: true, packageRepository: true,
        packageCreateRole: 'owner', adminAuthRateLimitMax: 100,
    });
    const made = await createServer(rConfig);
    rServer = await new Promise<Server>((resolve) => { const s = made.app.listen(R_PORT, '127.0.0.1', () => resolve(s)); });
    rVendor = (await setupOperator(R_BASE, rAdminPw, `rvendor${ts}`)).token;
    opsToken = await mintAgain(`ops${ts}`);
    const shop = await rJson('/v1/packages', { method: 'POST', headers: auth(rVendor),
        body: JSON.stringify({ name: `rshop${ts}`, description: 'A shop app', category: 'utility', visibility: 'public',
            components: [{ id: 'app-shop', type: 'app', label: 'Shop', content: APP_HTML, dependencies: [] }] }) });
    assert(shop.status === 201, `shop on R: ${shop.status} ${JSON.stringify(shop.body)}`);
    rShop = shop.body.data.packageGroupId;
    const bundle = { spec: 'aimeat.install-bundle/1', name: 'Repository setup', packages: [{ group_id: rShop, mode: 'managed' }], organisms: [], agents: [] };
    const setup = await rJson('/v1/packages', { method: 'POST', headers: auth(rVendor),
        body: JSON.stringify({ name: `rsetup${ts}`, description: 'The setup', category: 'utility', visibility: 'public',
            components: [{ id: 'install-bundle', type: 'memory', label: 'Install bundle', content: JSON.stringify(bundle), dependencies: [] }] }) });
    assert(setup.status === 201, `bundle on R: ${setup.status} ${JSON.stringify(setup.body)}`);
    rSetup = setup.body.data.packageGroupId;
    // R knows this node, so a signed read from it is answered; this node does not know R yet.
    const nCard = await json('/.well-known/aimeat');
    const add = await rJson('/v1/federation/peers', { method: 'POST', headers: auth(rVendor), body: JSON.stringify({ node_id: NODE_ID, url: BASE, public_key: nCard.body.data.public_key }) });
    assert(add.status === 201, `R adds this node: ${add.status} ${JSON.stringify(add.body)}`);
    const act = await rJson(`/v1/federation/peers/${encodeURIComponent(NODE_ID)}`, { method: 'PUT', headers: auth(rVendor), body: JSON.stringify({ status: 'active', share_catalogue: true }) });
    assert(act.status === 200, `R activates this node: ${act.status} ${JSON.stringify(act.body)}`);
    assert(!(await peersOfN()).some(p => p.node_id === R_ID), 'this node has no link to R yet');
});

await test('I17: a real apply refused as NOT_A_BUNDLE links no repository and pulls no copy', async () => {
    const owner = `trust${ts}`;
    const r = await json('/v1/install-sets/apply', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ install_set: {
        spec: 'aimeat.install-set/1', bundle: { group_id: rShop, node_id: R_ID }, owner: { name: owner, email: `${owner}@example.org` },
        repository: { node_id: R_ID, url: R_BASE, public_key: await rPublicKey() },
    } }) });
    assert(r.status === 400 && r.body.error?.code === 'NOT_A_BUNDLE', `expected 400 NOT_A_BUNDLE: ${r.status} ${JSON.stringify(r.body)}`);
    assert(!(await peersOfN()).some(p => p.node_id === R_ID), `no peer was linked: ${JSON.stringify(await peersOfN())}`);
    assert((await storage.listVersions(`rshop${ts}::${owner}`, 1, 0)).total === 0, 'no copy was pulled');
});

await test('I18: an owner named "startup" cannot register', async () => {
    const reg = await json('/v1/admin/setup/register', { method: 'POST', headers: { 'X-Admin-Password': adminPw }, body: JSON.stringify({ name: 'startup', password: OWNER_PASSWORD }) });
    assert(reg.status === 400 && /reserved/.test(JSON.stringify(reg.body)), `expected 400 reserved: ${reg.status} ${JSON.stringify(reg.body)}`);
    const signIn = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: 'startup', password: OWNER_PASSWORD }) });
    assert(signIn.status === 401, `the refused registration made no account: ${signIn.status}`);
});

const OSCAR = `oscar${ts}`;
const PIA = `pia${ts}`;
let oscarToken = '';
let piaToken = '';
await test('With package federation on, two owners pull the bundle from R, now an active peer', async () => {
    const add = await json('/v1/federation/peers', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ node_id: R_ID, url: R_BASE, public_key: await rPublicKey() }) });
    assert(add.status === 201, `add R: ${add.status} ${JSON.stringify(add.body)}`);
    const act = await json(`/v1/federation/peers/${encodeURIComponent(R_ID)}`, { method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ status: 'active', share_catalogue: true }) });
    assert(act.status === 200, `activate R: ${act.status} ${JSON.stringify(act.body)}`);
    config.packageFederationEnabled = true;
    oscarToken = await setupOwner(OSCAR);
    piaToken = await setupOwner(PIA);
    for (const t of [oscarToken, piaToken]) {
        const p = await pullFromR(t, rSetup);
        assert(p.status === 201, `pull the bundle: ${p.status} ${JSON.stringify(p.body)}`);
    }
});

await test('I18: with package federation off, an owner\'s set install cannot pull its packages from the peer', async () => {
    config.packageFederationEnabled = false;
    try {
        const group = `rsetup${ts}::${PIA}`;
        const dry = await installPkg(piaToken, group, { dry_run: true });
        assert(dry.status === 200 && (dry.body.data.problems as string[]).some(p => p.includes('PACKAGE_FEDERATION_DISABLED')), `the plan names the switch: ${dry.status} ${JSON.stringify(dry.body)}`);
        const r = await installPkg(piaToken, group);
        assert(r.status === 409 && r.body.error?.code === 'CANNOT_INSTALL_SET', `expected 409 CANNOT_INSTALL_SET: ${r.status} ${JSON.stringify(r.body)}`);
        assert((await storage.listVersions(`rshop${ts}::${PIA}`, 1, 0)).total === 0, 'no copy of the app package was pulled');
    } finally {
        config.packageFederationEnabled = true;
    }
});

await test('I18: an owner\'s set install records the owner\'s GHII and adds no trusted package source', async () => {
    const r = await installPkg(oscarToken, `rsetup${ts}::${OSCAR}`);
    assert(r.status === 201 && r.body.data.record?.applied_by === `${OSCAR}@${NODE_ID}`, `install: ${r.status} ${JSON.stringify(r.body.data?.record ?? r.body)}`);
    assert(r.body.data.record.bundle.node_id === R_ID, `the record names R: ${JSON.stringify(r.body.data.record.bundle)}`);
    assert(!(await installSetRepositories(storage)).has(R_ID), 'R is not a trusted package source');
});

rServer?.close();
server.close();
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
