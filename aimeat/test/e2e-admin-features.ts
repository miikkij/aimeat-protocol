/**
 * @file e2e-admin-features.ts
 * @description E2E for the admin-features endpoints: GHII administration, email templates and
 *   sending, the directory and matching runs, push templates, CSM and MSM, genesis peers, and the
 *   node config doors mounted alongside them.
 * @version-history
 *   2026-12-25 — Rule 2b: a refused group send leaves the count of sent mail as it was.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.8.0 — 2026-10-25 — Every setting the node reads is on the Config list (the ones that had no row
 *     until today among them), a secret only as whether it is set; section and q narrow it; a setting
 *     read on every use takes effect at once, one read at start is stored and waits for the restart,
 *     and a secret set on its set_path is never answered back.
 *   v1.7.0 — 2026-10-11 — A number above a recommended range is accepted and applied, and the schema
 *     says which ranges are recommendations and which are limits (rangeKind). A removed database
 *     override is reported as waiting for a restart (restartPending) until the setting is saved again.
 *   v1.6.0 — 2026-10-06 — site.store_soon_code reaches the page's site links with "soon" and leaves with
 *     the restore; a code with a space, over 40 characters or with markup is refused.
 *   v1.5.0 — 2026-10-06 — The store status: site.store_status=soon and a store note reach the page's
 *     site links while the store address and /v1/pricing stay; open restores; a value outside
 *     open|soon and a note over 300 characters are refused.
 *   v1.4.0 — 2026-10-02 — A number setting above the range the Config tab shows is refused (400, not
 *     applied) and its maximum is accepted: moderation.auto_hide_threshold, range 1-100.
 *   v1.3.0 — 2026-09-09 — GET /v1/admin/marketplace left the sweep and lost its test: the route was
 *     deleted with the marketplace storage methods (no writer, no reader).
 *   v1.2.0 — 2026-08-19 — The front-page switch: site.front_page=demo serves the static showroom
 *     at / (Finnish sibling by Accept-Language, JSON bootstrap untouched), classic restores the
 *     SPA, and a value outside classic|demo is refused.
 *   v1.1.0 — 2026-08-16 — E2E quality, admin-features:118. One probe covered one route out of the
 *     thirty-six this file drives, and the gate here is per route rather than router-level, so
 *     thirty-five of them could lose the operator role unnoticed. Two loops now walk every door as a
 *     non-operator owner and as an anonymous caller. The targets are ids that do not exist, because a
 *     gate answers before the lookup: a 404 from one of those rows means the request got past.
 *   v1.0.0 — pre-dates the header standard.
 */
// Run: cd aimeat && pnpm exec tsx test/e2e-admin-features.ts

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  \u2705 ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  \u274C ${name}: ${err.message}`);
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

import { registerOwner, ownerSignIn } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';

// ─── State ───
let ownerToken = '';
let ownerPrivKey = '';
const ownerName = `testadmin${Date.now()}`;

let nonOpToken = '';
let nonOpPrivKey = '';
const nonOpName = `testnonop${Date.now()}`;

function authed(opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${ownerToken}` } };
}

// ─── Setup ───
console.log('\n=== AIMEAT Admin Features E2E Test ===\n');
console.log('Setup \u2014 registering test operator');

await test('Register test owner (auto-operator)', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerPrivKey = owner.privateKey;
    assert(typeof ownerPrivKey === 'string' && ownerPrivKey.length > 0, 'got private key');
});

await test('Get operator token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName);
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    ownerToken = body.data?.token;
    assert(typeof ownerToken === 'string', 'got token');
});

await test('Register non-operator owner', async () => {
    const nonOp = await registerOwner(BASE, nonOpName);
    nonOpPrivKey = nonOp.privateKey;
    assert(typeof nonOpPrivKey === 'string' && nonOpPrivKey.length > 0, 'got private key');
});

await test('Get non-operator token', async () => {
    const { body } = await ownerSignIn(BASE, nonOpName);
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    nonOpToken = body.data?.token;
    assert(typeof nonOpToken === 'string', 'got non-op token');
});

// ─── Auth Guards ───
console.log('\nAuth Guards');

await test('GET /v1/admin/ghii without token \u2192 401', async () => {
    const { status } = await json('/v1/admin/ghii');
    assert(status === 401, `expected 401, got ${status}`);
});

await test('GET /v1/admin/ghii with non-operator token \u2192 403', async () => {
    const { status } = await json('/v1/admin/ghii', {
        headers: { Authorization: `Bearer ${nonOpToken}` },
    });
    assert(status === 403, `expected 403, got ${status}`);
});

/**
 * That one probe was the whole denial story of this file, and it covered one route out of the
 * thirty-six it drives. The gate here is PER ROUTE, not router-level: admin-features.ts spreads
 * `[requireAuth(), requireRole('operator')]` onto each handler one at a time, and the three
 * admin-config routes each carry their own pair. So thirty-five of them could lose the role and this
 * suite would not notice, because every other call goes through authed(), which is the first owner
 * registered on a cleared database and therefore an operator.
 *
 * The targets are ids that do not exist. A gate answers before the lookup, so a 404 from one of these
 * rows is itself a failure: it means the request got past the door and went looking.
 */
const ADMIN_DOORS: Array<{ method: string; path: string; body?: unknown }> = [
    { method: 'GET', path: '/v1/admin/ghii' },
    { method: 'PUT', path: '/v1/admin/ghii/nonexistent%40nowhere', body: { display_name: 'nope' } },
    { method: 'DELETE', path: '/v1/admin/ghii/nonexistent%40nowhere/email' },
    { method: 'DELETE', path: '/v1/admin/ghii/nonexistent%40nowhere' },
    { method: 'PUT', path: '/v1/admin/ghii/nonexistent%40nowhere/cors', body: { origins: ['https://nope.example'] } },
    { method: 'GET', path: '/v1/admin/email/status' },
    { method: 'POST', path: '/v1/admin/email/test', body: { to: 'nobody@example.com' } },
    { method: 'POST', path: '/v1/admin/email/send-group', body: { group: 'nonexistent', subject: 'x', body: 'y' } },
    { method: 'GET', path: '/v1/admin/email/templates' },
    { method: 'POST', path: '/v1/admin/email/templates/seed' },
    { method: 'POST', path: '/v1/admin/email/templates/reset' },
    { method: 'PUT', path: '/v1/admin/email/templates/nonexistent', body: { subject: 'x', body: 'y' } },
    { method: 'DELETE', path: '/v1/admin/email/templates/nonexistent' },
    { method: 'GET', path: '/v1/admin/directory/stats' },
    { method: 'POST', path: '/v1/admin/directory/rebuild' },
    // /v1/admin/matching and /v1/admin/matching/run were here; the engine went on 2026-08-29 and a
    // route that does not exist answers 404 to everyone, which reads as "did not refuse" to a door
    // sweep. The sweep is right to say so — a 404 is not a refusal — and the entries were the stale
    // half.
    { method: 'GET', path: '/v1/admin/push' },
    { method: 'PUT', path: '/v1/admin/push/templates/nonexistent/en', body: { title: 'x', body: 'y' } },
    { method: 'POST', path: '/v1/admin/push/test', body: { ghii: 'nonexistent@nowhere' } },
    { method: 'POST', path: '/v1/admin/push/templates/reset' },
    { method: 'GET', path: '/v1/admin/csm' },
    { method: 'GET', path: '/v1/admin/csm/nonexistent' },
    { method: 'DELETE', path: '/v1/admin/csm/nonexistent' },
    { method: 'GET', path: '/v1/admin/msm' },
    { method: 'GET', path: '/v1/admin/msm/nonexistent' },
    { method: 'PUT', path: '/v1/admin/msm/nonexistent', body: { content: 'x' } },
    { method: 'DELETE', path: '/v1/admin/msm/nonexistent' },
    { method: 'GET', path: '/v1/admin/genesis-peers' },
    { method: 'POST', path: '/v1/admin/genesis-peers/nonexistent/approve' },
    { method: 'POST', path: '/v1/admin/genesis-peers/nonexistent/suspend' },
    { method: 'DELETE', path: '/v1/admin/genesis-peers/nonexistent' },
    { method: 'GET', path: '/v1/admin/app-grants' },
    { method: 'GET', path: '/v1/admin/config' },
    { method: 'PUT', path: '/v1/admin/config', body: { key: 'node.name', value: 'hijacked' } },
    { method: 'DELETE', path: '/v1/admin/config/node.name' },
];

await test(`Every admin door refuses a non-operator owner (${ADMIN_DOORS.length} routes)`, async () => {
    const failures: string[] = [];
    for (const door of ADMIN_DOORS) {
        const { status } = await json(door.path, {
            method: door.method,
            headers: { Authorization: `Bearer ${nonOpToken}` },
            ...(door.body ? { body: JSON.stringify(door.body) } : {}),
        });
        if (status !== 403) failures.push(`${door.method} ${door.path} \u2192 ${status}`);
    }
    assert(failures.length === 0, `these admin doors did not refuse a plain owner: ${failures.join(', ')}`);
});

await test(`Every admin door refuses a caller with no credential (${ADMIN_DOORS.length} routes)`, async () => {
    const failures: string[] = [];
    for (const door of ADMIN_DOORS) {
        const { status } = await json(door.path, {
            method: door.method,
            ...(door.body ? { body: JSON.stringify(door.body) } : {}),
        });
        if (status !== 401) failures.push(`${door.method} ${door.path} \u2192 ${status}`);
    }
    assert(failures.length === 0, `these admin doors answered an anonymous caller: ${failures.join(', ')}`);
});

// ─── GHII ───
console.log('\nGHII');

await test('GET /v1/admin/ghii \u2192 200, has ghii_users array', async () => {
    const { status, body } = await json('/v1/admin/ghii', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.ghii_users), 'ghii_users is an array');
    assert(typeof body.data?.total === 'number', 'has total');
});

// The GHII Users page reads these seven fields off this one list and fetches nothing else, so a
// field quietly leaving the row is a column quietly going blank. login_count is the one the page
// had never shown until the poster face arrived, which is exactly why nothing asserted it.
await test('GET /v1/admin/ghii \u2192 a row carries every field the page reads', async () => {
    const { body } = await json('/v1/admin/ghii', authed());
    const row = (body.data?.ghii_users ?? []).find((u: any) => u.username === nonOpName);
    assert(!!row, `no row for ${nonOpName} in ${body.data?.ghii_users?.length} users`);
    assert(typeof row.ghii === 'string' && row.ghii.includes('@'), `ghii: ${row.ghii}`);
    assert(typeof row.verification_level === 'number', `verification_level: ${row.verification_level}`);
    assert(typeof row.totp_enabled === 'boolean', `totp_enabled: ${row.totp_enabled}`);
    assert(typeof row.login_count === 'number', `login_count: ${row.login_count}`);
    assert(typeof row.created_at === 'string' && row.created_at.length > 0, `created_at: ${row.created_at}`);
    assert('last_login_at' in row, 'last_login_at is absent, so the page cannot tell a dormant account');
    assert('masked_email' in row, 'masked_email is absent, so the mail column cannot render');
    assert('email_verified' in row, 'email_verified is absent, so a confirmed address reads as unconfirmed');
});

// The level is three chips on the page and each one is this write. A level that does not come back
// changed leaves the chip on the sun lying about what the account is.
await test('PUT /v1/admin/ghii level \u2192 the list comes back at the new level', async () => {
    const ghii = `${nonOpName}@${NODE_ID}`;
    const put = await json(`/v1/admin/ghii/${encodeURIComponent(ghii)}`, authed({
        method: 'PUT',
        body: JSON.stringify({ verificationLevel: 2 }),
    }));
    assert(put.status === 200, `PUT ${put.status}: ${JSON.stringify(put.body)}`);
    const after = await json('/v1/admin/ghii', authed());
    const row = (after.body.data?.ghii_users ?? []).find((u: any) => u.username === nonOpName);
    assert(row?.verification_level === 2, `level after write: ${row?.verification_level}`);

    const back = await json(`/v1/admin/ghii/${encodeURIComponent(ghii)}`, authed({
        method: 'PUT',
        body: JSON.stringify({ verificationLevel: 0 }),
    }));
    assert(back.status === 200, `restore ${back.status}`);
});

// secaudit2026oct22 (admin-features.ts put-admin-ghii:returns-stored-identity-row): the answer carried
// the stored identity row, password hash and second-factor material included, to the operator and to
// an operator agent. It now answers with the row the list shows.
await test('PUT /v1/admin/ghii answers with the list row, never the stored credentials', async () => {
    const ghii = `${nonOpName}@${NODE_ID}`;
    const put = await json(`/v1/admin/ghii/${encodeURIComponent(ghii)}`, authed({
        method: 'PUT',
        body: JSON.stringify({ verificationLevel: 1 }),
    }));
    assert(put.status === 200, `PUT ${put.status}: ${JSON.stringify(put.body).slice(0, 200)}`);
    const row = put.body.data?.ghii_user ?? {};
    for (const k of ['passwordHash', 'totpSecret', 'totpBackupCodes', 'totpLastUsedCode', 'notificationEmail', 'googleSub', 'externalIdentities']) {
        assert(!(k in row), `the answer carries ${k}`);
    }
    assert(row.verification_level === 1 && row.username === nonOpName, `the answer is the list row: ${JSON.stringify(row).slice(0, 300)}`);
    await json(`/v1/admin/ghii/${encodeURIComponent(ghii)}`, authed({ method: 'PUT', body: JSON.stringify({ verificationLevel: 0 }) }));
});

await test('PUT /v1/admin/ghii/nonexistent \u2192 404', async () => {
    const { status, body } = await json('/v1/admin/ghii/nonexistent%40nowhere', authed({
        method: 'PUT',
        body: JSON.stringify({ verificationLevel: 1 }),
    }));
    assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
});

await test('PUT /v1/admin/ghii with invalid level \u2192 400', async () => {
    const { status, body } = await json('/v1/admin/ghii/nonexistent%40nowhere', authed({
        method: 'PUT',
        body: JSON.stringify({ verificationLevel: 99 }),
    }));
    assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
});

await test('DELETE /v1/admin/ghii/nonexistent \u2192 404', async () => {
    const { status } = await json('/v1/admin/ghii/nonexistent%40nowhere', authed({
        method: 'DELETE',
    }));
    assert(status === 404, `expected 404, got ${status}`);
});

// ─── Email ───
console.log('\nEmail');

await test('GET /v1/admin/email/status \u2192 200, has enabled field', async () => {
    const { status, body } = await json('/v1/admin/email/status', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data?.enabled === 'boolean', 'has enabled field');
    assert('smtp_host' in body.data, 'has smtp_host field');
    assert(typeof body.data?.smtp_port === 'number', 'has smtp_port field');
    assert(typeof body.data?.confirmation_required === 'boolean', 'has confirmation_required');
});

await test('GET /v1/admin/email/status → says how many people a group send would reach', async () => {
    // The Email page prints this count on the Send button, BEFORE anything is sent. It used to be
    // computable only by sending: the group route counted its own recipients and returned the
    // number afterwards. Both now come from services/email/recipients.ts.
    const { status, body } = await json('/v1/admin/email/status', authed());
    assert(status === 200, `status ${status}`);
    const r = body.data?.recipients;
    assert(r && typeof r === 'object', 'has a recipients block');
    for (const key of ['accounts', 'with_address', 'operators', 'operators_with_address']) {
        assert(typeof r[key] === 'number', `recipients.${key} is a number`);
        assert(r[key] >= 0, `recipients.${key} is not negative`);
    }
    assert(r.with_address <= r.accounts, 'nobody can be reachable without an account');
    assert(r.operators_with_address <= r.operators, 'a reachable operator is an operator');
    assert(r.operators_with_address <= r.with_address, 'a reachable operator is reachable');
});

await test('GET /v1/admin/email/status → says what has been sent, or that nothing counts it', async () => {
    const { status, body } = await json('/v1/admin/email/status', authed());
    assert(status === 200, `status ${status}`);
    const s = body.data?.sent;
    assert(s && typeof s === 'object', 'has a sent block');
    assert(typeof s.counted === 'boolean', 'sent.counted says whether the counter runs at all');
    for (const key of ['total', 'failed', 'retried', 'last_7_days']) {
        assert(typeof s[key] === 'number' && s[key] >= 0, `sent.${key} is a number and not negative`);
    }
    assert(s.by_type && typeof s.by_type === 'object', 'sent.by_type is an object, empty when nothing has been sent');
    // A type absent from by_type has never been sent; a type present must carry a number.
    for (const [type, n] of Object.entries(s.by_type)) {
        assert(typeof n === 'number', `sent.by_type.${type} is a number`);
    }
});

await test('POST /v1/admin/email/send-group → refuses a group that is not one of the two', async () => {
    const sentSoFar = async () => (await json('/v1/admin/email/status', authed())).body.data.sent.total;
    const before = await sentSoFar();
    const { status, body } = await json('/v1/admin/email/send-group', authed({ method: 'POST', body: JSON.stringify({ group: 'everyone-ever', subject: 'x', body: 'y' }) }));
    // The refusal must come before anything is read or sent, and it must name the two words.
    assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
    assert(/operators/.test(body?.error?.message || ''), 'the refusal says which groups exist');
    assert(await sentSoFar() === before, 'a refused group send counted a mail');
});

await test('POST /v1/admin/email/test → sends, or says the node has no SMTP', async () => {
    // This needs a mail server, and the runner deliberately does not configure one: sending real
    // mail from a test suite is not something a run should do by accident. The status endpoint
    // above already told us whether email is on, so read THAT rather than demanding a send the node
    // cannot make. Until 2026-08-14 this asserted 200 unconditionally and was red on every machine
    // without SMTP, which is one of the failures that made a full sweep unreadable: an assertion
    // that can never pass here teaches everyone to ignore the colour.
    const status0 = await json('/v1/admin/email/status', authed());
    const emailOn = status0.body?.data?.enabled === true;

    const { status, body } = await json('/v1/admin/email/test', authed({
        method: 'POST',
        body: JSON.stringify({ to: 'notifications@aimeat.io' }),
    }));

    if (!emailOn) {
        assert(status === 400 && body?.error?.code === 'EMAIL_DISABLED',
            `an unconfigured node must refuse the send and SAY so, got ${status}: ${JSON.stringify(body)}`);
        return;
    }
    assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data?.sent === true, 'sent');
});

// ─── Directory ───
console.log('\nDirectory');

await test('GET /v1/admin/directory/stats \u2192 200, has totalPeople', async () => {
    const { status, body } = await json('/v1/admin/directory/stats', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data?.totalPeople === 'number', 'has totalPeople field');
});

await test('POST /v1/admin/directory/rebuild \u2192 200, has rebuilt field', async () => {
    const { status, body } = await json('/v1/admin/directory/rebuild', authed({
        method: 'POST',
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data?.rebuilt === true, 'rebuilt is true');
    assert(typeof body.data?.stats === 'object', 'has stats');
});

// ─── Matching ───
console.log('\nMatching');

// Two tests stood here until 2026-09-04. The matching ENGINE was removed on 2026-08-29 with the
// developer's explicit go-ahead, after being shown it could not produce a match at all: it required
// a consent whose purpose was the exact string 'matching', so every round scanned zero profiles and
// GET /v1/matches could never return one. Its routes, its scheduler wiring, its email template and
// its table went with it, and matchmaking between profiles is an application on this platform rather
// than part of it. These two outlived the feature and answered 404 for six days.

// ─── Push ───
console.log('\nPush');

await test('GET /v1/admin/push \u2192 200, has enabled field', async () => {
    const { status, body } = await json('/v1/admin/push', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data?.enabled === 'boolean', 'has enabled field');
    assert(typeof body.data?.vapid_configured === 'boolean', 'has vapid_configured');
    assert(typeof body.data?.total_subscriptions === 'number', 'has total_subscriptions');
    assert(Array.isArray(body.data?.subscriptions), 'has subscriptions array');
});

// The Push page draws its trigger list from this field. Without it the page falls back to showing
// four event types as though all four were live, which is what it did before and is wrong on any
// node running the default of two.
await test('GET /v1/admin/push → carries the trigger list the page reads', async () => {
    const { body } = await json('/v1/admin/push', authed());
    const types = body.data?.push_notify_types;
    assert(Array.isArray(types), `push_notify_types is ${typeof types}`);
    assert(types.length > 0, 'push_notify_types is empty, so the page would say nothing sends');
    assert(types.every((x: unknown) => typeof x === 'string' && x.length > 0), `not all strings: ${JSON.stringify(types)}`);
    assert('vapid_public_key' in body.data, 'vapid_public_key is absent, so the page cannot tell one deployed key pair from another');
    // The switch and the effective state are separate fields on purpose: with the switch on and no
    // keys, `enabled` is false, and a page with only that field tells the operator their config
    // says false when it says true.
    assert(typeof body.data?.push_enabled === 'boolean', `push_enabled is ${typeof body.data?.push_enabled}`);
});

// ─── CSM ───
console.log('\nCSM');

await test('GET /v1/admin/csm \u2192 200, has templates array', async () => {
    const { status, body } = await json('/v1/admin/csm', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.templates), 'has templates array');
    assert(typeof body.data?.total === 'number', 'has total');
});

// ─── Genesis Peers ───
console.log('\nGenesis Peers');

await test('GET /v1/admin/genesis-peers \u2192 200, has peers array', async () => {
    const { status, body } = await json('/v1/admin/genesis-peers', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.peers), 'has peers array');
    assert(typeof body.data?.total === 'number', 'has total');
    assert(typeof body.data?.network_stats === 'object', 'has network_stats');
});

await test('POST /v1/admin/genesis-peers/nonexistent/approve \u2192 404', async () => {
    const { status } = await json('/v1/admin/genesis-peers/nonexistent/approve', authed({
        method: 'POST',
    }));
    assert(status === 404, `expected 404, got ${status}`);
});

await test('POST /v1/admin/genesis-peers/nonexistent/suspend \u2192 404', async () => {
    const { status } = await json('/v1/admin/genesis-peers/nonexistent/suspend', authed({
        method: 'POST',
    }));
    assert(status === 404, `expected 404, got ${status}`);
});

await test('DELETE /v1/admin/genesis-peers/nonexistent \u2192 404', async () => {
    const { status } = await json('/v1/admin/genesis-peers/nonexistent', authed({
        method: 'DELETE',
    }));
    assert(status === 404, `expected 404, got ${status}`);
});

// ─── Config Expansion ───
console.log('\nConfig');

await test('GET /v1/admin/config \u2192 200, schema has expected paths', async () => {
    const { status, body } = await json('/v1/admin/config', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data?.schema === 'object', 'has schema');

    // Check for expected config paths
    const schema = body.data.schema;
    assert('email.enabled' in schema, 'schema has email.enabled');
    // matching.enabled left the schema with the engine on 2026-08-29.
    assert('marketplace.enabled' in schema, 'schema has marketplace.enabled');
    assert('push.enabled' in schema, 'schema has push.enabled');
    assert('morsel_policy.welcome_bonus' in schema, 'schema has morsel_policy.welcome_bonus');
    assert('auth.jwt_ttl_seconds' in schema, 'schema has auth.jwt_ttl_seconds');

    // Verify schema entry structure
    const entry = schema['email.enabled'];
    assert(typeof entry.value !== 'undefined', 'entry has value');
    assert(typeof entry.type === 'string', 'entry has type');
    assert(typeof entry.description === 'string', 'entry has description');
    assert(typeof entry.mutable === 'boolean', 'entry has mutable');
    assert(typeof entry.path === 'string', 'entry has path');
});

await test('PUT /v1/admin/config \u2192 update a boolean config', async () => {
    // Read current value
    const { body: getBody } = await json('/v1/admin/config', authed());
    const currentVal = getBody.data.schema['features.extended_features_enabled'].value;

    // Toggle value
    const newVal = !currentVal;
    const { status, body } = await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'features.extended_features_enabled', value: newVal }] }),
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.applied), 'has applied array');
    assert(body.data.applied.length === 1, 'one change applied');
    assert(body.data.applied[0].path === 'features.extended_features_enabled', 'correct path');
    assert(body.data.applied[0].new_value === newVal, 'new value matches');
    assert(body.data.applied[0].old_value === currentVal, 'old value matches');

    // Restore original value
    await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'features.extended_features_enabled', value: currentVal }] }),
    }));
});

await test('PUT /v1/admin/config \u2192 reject invalid path', async () => {
    const { status, body } = await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'nonexistent.invalid.path', value: true }] }),
    }));
    assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === false, 'ok is false');
});

await test('PUT /v1/admin/config \u2192 a number above its stated range is refused, the maximum is accepted', async () => {
    // moderation.auto_hide_threshold shows range 1-100 on the Config tab; its row check only says >= 1.
    const path = 'moderation.auto_hide_threshold';
    const { body: getBody } = await json('/v1/admin/config', authed());
    const entry = getBody.data.schema[path];
    assert(entry && entry.range === '1-100', `schema range for ${path}: ${JSON.stringify(entry)}`);
    assert(entry.rangeKind === 'limit', `an enforced range says it is a limit: ${JSON.stringify(entry)}`);
    const original = entry.value;
    const put = (value: unknown) => json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value }] }) }));
    try {
        const above = await put(101);
        assert(above.status === 400, `101 must be refused, got ${above.status}: ${JSON.stringify(above.body)}`);
        assert(above.body.error?.code === 'INVALID_INPUT', `code ${above.body.error?.code}`);
        assert(JSON.stringify(above.body).includes(`Invalid value for ${path}`), `the refusal names the path: ${JSON.stringify(above.body)}`);
        const after = (await json('/v1/admin/config', authed())).body.data.schema[path].value;
        assert(after === original, `a refused value must not be applied: ${after} vs ${original}`);
        const atMax = await put(100);
        assert(atMax.status === 200, `100 (the maximum) must be accepted, got ${atMax.status}: ${JSON.stringify(atMax.body)}`);
        assert(atMax.body.data.applied?.[0]?.new_value === 100, `applied ${JSON.stringify(atMax.body.data)}`);
    } finally {
        await put(original);
    }
});

await test('PUT /v1/admin/config \u2192 a number above a recommended range is accepted and applied, below the minimum is refused', async () => {
    // Jouni, 2026-10-11: a range is a recommended range, and a larger number is accepted. One quota
    // whose check never had a maximum, and one that refused above 100 until this change.
    const { body: getBody } = await json('/v1/admin/config', authed());
    const cases: Array<[string, string, number]> = [
        ['quota.memory_max_keys_per_agent', '1-100000', 10_000_000],
        ['extensions.max_installed', '1-1000', 5000], // 1-100 until the default rose to 500 (Jouni, 2026-12-21)
    ];
    for (const [path, range, big] of cases) {
        const entry = getBody.data.schema[path];
        assert(entry && entry.range === range, `schema range for ${path}: ${JSON.stringify(entry)}`);
        assert(entry.rangeKind === 'recommended', `${path} says its range is a recommendation: ${JSON.stringify(entry)}`);
        const original = entry.value;
        const put = (value: unknown) => json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value }] }) }));
        try {
            const above = await put(big);
            assert(above.status === 200, `${path}=${big} must be accepted, got ${above.status}: ${JSON.stringify(above.body)}`);
            assert(above.body.data.applied?.[0]?.new_value === big, `applied ${JSON.stringify(above.body.data)}`);
            const after = (await json('/v1/admin/config', authed())).body.data.schema[path].value;
            assert(after === big, `the node runs with the larger value: ${after}`);
            const below = await put(0);
            assert(below.status === 400, `${path}=0 is below the minimum and must be refused, got ${below.status}: ${JSON.stringify(below.body)}`);
            assert(JSON.stringify(below.body).includes(`Invalid value for ${path} (the minimum is 1; ${range} is the recommended range)`), `the refusal names the minimum: ${JSON.stringify(below.body)}`);
            const kept = (await json('/v1/admin/config', authed())).body.data.schema[path].value;
            assert(kept === big, `a refused value must not be applied: ${kept}`);
        } finally {
            await put(original);
        }
    }
});

await test('DELETE /v1/admin/config/{path} \u2192 the schema says the node runs with the removed value until a restart', async () => {
    const path = 'quota.max_apps_per_agent';
    const entryOf = async () => (await json('/v1/admin/config', authed())).body.data.schema[path];
    const put = (value: unknown) => json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value }] }) }));
    const reset = () => json(`/v1/admin/config/${encodeURIComponent(path)}`, authed({ method: 'DELETE' }));

    const saved = await put(777);
    assert(saved.status === 200, `put: ${saved.status} ${JSON.stringify(saved.body)}`);
    const withOverride = await entryOf();
    assert(withOverride.value === 777 && withOverride.source === 'database', `saved: ${JSON.stringify(withOverride)}`);
    assert(withOverride.restartPending === undefined, `a saved value is not waiting for a restart: ${JSON.stringify(withOverride)}`);

    const removed = await reset();
    assert(removed.status === 200, `reset: ${removed.status} ${JSON.stringify(removed.body)}`);
    const afterReset = await entryOf();
    assert(afterReset.value === 777, `the node still runs with the removed value: ${JSON.stringify(afterReset)}`);
    assert(afterReset.source !== 'database', `the source is the layer below: ${JSON.stringify(afterReset)}`);
    assert(afterReset.restartPending === true, `the schema says a restart is pending: ${JSON.stringify(afterReset)}`);

    // Saving the setting again writes the running value, so nothing waits for a restart.
    const again = await put(778);
    assert(again.status === 200, `put again: ${again.status}`);
    assert((await entryOf()).restartPending === undefined, 'a new save ends the pending state');
    await reset();
});

await test('PUT /v1/admin/config \u2192 a list setting saved as text is a list, and the MCP origin check matches an origin whole', async () => {
    // Until 2026-10-11 the text was written into a field the code reads as an array, so
    // allowed.includes(origin) was a substring test: with "https://app.example.com" saved, the
    // origin "https://app.example" (a prefix, and a domain anyone can register) passed.
    const path = 'cors.allowed_origins';
    const entryOf = async () => (await json('/v1/admin/config', authed())).body.data.schema[path];
    const put = (value: unknown) => json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value }] }) }));
    const mcpWithOrigin = async (origin: string) => {
        const r = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: { Origin: origin, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        return { status: r.status, refusedOrigin: (await r.text()).includes('Origin not allowed') };
    };
    const before = await entryOf();
    assert(before.type === 'object' && Array.isArray(before.value), `the schema serves the list as a list: ${JSON.stringify(before)}`);
    try {
        const saved = await put('https://app.example.com, https://second.example');
        assert(saved.status === 200, `a comma-separated text is accepted: ${saved.status} ${JSON.stringify(saved.body)}`);
        const after = await entryOf();
        assert(Array.isArray(after.value) && after.value.length === 2 && after.value[0] === 'https://app.example.com' && after.value[1] === 'https://second.example',
            `the running value is a list of two origins: ${JSON.stringify(after.value)}`);

        const exact = await mcpWithOrigin('https://app.example.com');
        assert(!exact.refusedOrigin, `the saved origin passes the origin check: ${JSON.stringify(exact)}`);
        for (const origin of ['https://app.example', 'https://app.exam', 'https://app.example.co', 'https://other.example']) {
            const r = await mcpWithOrigin(origin);
            assert(r.status === 403 && r.refusedOrigin, `${origin} is not the saved origin and must be refused: ${JSON.stringify(r)}`);
        }

        const asList = await put(['https://app.example.com']);
        assert(asList.status === 200, `a list is accepted: ${asList.status}`);
        const empty = await put('');
        assert(empty.status === 400, `an empty list is refused: ${empty.status} ${JSON.stringify(empty.body)}`);
    } finally {
        await put(before.value);
        await json(`/v1/admin/config/${encodeURIComponent(path)}`, authed({ method: 'DELETE' }));
    }
    const restored = await entryOf();
    assert(sameJson(restored.value, before.value), `restored: ${JSON.stringify(restored.value)}`);
});

await test('PUT /v1/admin/config \u2192 a saved rate limit is enforced on the next requests, without a restart', async () => {
    const path = 'rate_limits.boards';
    const entryOf = async () => (await json('/v1/admin/config', authed())).body.data.schema[path];
    const put = (value: unknown) => json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value }] }) }));
    const burst = async () => {
        const statuses = await Promise.all(Array.from({ length: 12 }, () => fetch(`${BASE}/v1/boards`).then(r => r.status)));
        return statuses.filter(s => s === 429).length;
    };
    const before = await entryOf();
    try {
        assert((await put(1)).status === 200, 'the limit is saved as 1 request per second');
        // The window is one second: twelve requests at once cannot all fit under a limit of 1,
        // whatever multiplier the caller's role gives.
        const refused = await burst();
        assert(refused > 0, `with the limit saved as 1 per second, some of 12 requests at once must be answered 429; got ${refused}`);
    } finally {
        await put(before.value);
        await json(`/v1/admin/config/${encodeURIComponent(path)}`, authed({ method: 'DELETE' }));
    }
    await new Promise(r => setTimeout(r, 1100));
    const refusedAfter = await burst();
    assert(refusedAfter === 0, `with the old limit of ${before.value} back, 12 requests at once all pass; ${refusedAfter} were refused`);
});

await test('GET /v1/admin/config \u2192 the settings read with no row until 2026-10-25 are listed, a secret only as whether it is set, and section narrows the list', async () => {
    const { body } = await json('/v1/admin/config', authed());
    const schema = body.data.schema;
    for (const p of ['usage.hot_days', 'usage.buffer_ms', 'node.log_level', 'security.trust_proxy', 'security.profile', 'auth.access_ttl_seconds',
        'packages.max_size_mb', 'features.capability_publishing', 'storage.sqlite_path', 'storage.database_url_configured', 'setup.admin_password_configured']) {
        assert(p in schema, `the Config list has ${p}`);
    }
    const secret = schema['auth.casdoor_client_secret_configured'];
    assert(secret.type === 'boolean' && typeof secret.value === 'boolean', `a secret shows whether it is set: ${JSON.stringify(secret)}`);
    assert(secret.set_path === 'auth.casdoor_client_secret', `a secret the operator may set names its path: ${JSON.stringify(secret)}`);
    assert(schema['usage.buffer_ms'].appliesAt === 'restart', `a setting read at start says so: ${JSON.stringify(schema['usage.buffer_ms'])}`);
    assert(schema['usage.hot_days'].appliesAt === undefined, `a setting read on every use does not: ${JSON.stringify(schema['usage.hot_days'])}`);
    assert(schema['security.trust_proxy'].editable === false, 'a deployment setting is shown and not changeable here');

    const usage = (await json('/v1/admin/config?section=usage', authed())).body.data.schema;
    const keys = Object.keys(usage);
    assert(keys.length === 7 && keys.every(k => k.startsWith('usage.')), `section=usage lists the seven usage settings: ${JSON.stringify(keys)}`);
    const found = Object.keys((await json('/v1/admin/config?q=tally', authed())).body.data.schema);
    assert(found.length === 1 && found[0] === 'usage.tally_buffer_ms', `q=tally finds the one setting: ${JSON.stringify(found)}`);
});

await test('PUT /v1/admin/config \u2192 a setting read on every use takes effect at once (usage.hot_days reaches the usage status)', async () => {
    const path = 'usage.hot_days';
    const put = (value: unknown) => json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value }] }) }));
    const original = (await json('/v1/admin/config', authed())).body.data.schema[path].value;
    try {
        const saved = await put(33);
        assert(saved.status === 200 && saved.body.data.applied[0].applies === undefined, `saved at once: ${JSON.stringify(saved.body)}`);
        const status = await json('/v1/admin/usage/status', authed());
        assert(status.body.data?.hot_window_days === 33, `the usage status reads the saved window: ${JSON.stringify(status.body.data)}`);
    } finally {
        await put(original);
        await json(`/v1/admin/config/${encodeURIComponent(path)}`, authed({ method: 'DELETE' }));
    }
});

await test('PUT /v1/admin/config \u2192 a setting read at start is stored and waits for the restart; the running value stays', async () => {
    const path = 'usage.buffer_ms';
    const entryOf = async () => (await json('/v1/admin/config', authed())).body.data.schema[path];
    const before = await entryOf();
    try {
        const saved = await json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value: before.value + 5000 }] }) }));
        assert(saved.status === 200, `saved: ${saved.status} ${JSON.stringify(saved.body)}`);
        assert(saved.body.data.applied[0].applies === 'restart', `the answer says it waits for a restart: ${JSON.stringify(saved.body.data.applied)}`);
        assert(String(saved.body.data.note).includes(path) && String(saved.body.data.note).includes('next starts'), `the note names it: ${saved.body.data.note}`);
        const after = await entryOf();
        assert(after.value === before.value, `the node still runs with ${before.value}: ${JSON.stringify(after)}`);
        assert(after.source === 'database' && after.restartPending === true, `stored, waiting for the restart: ${JSON.stringify(after)}`);
        const refused = await json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value: 10 }] }) }));
        assert(refused.status === 400, `a value under the minimum of 1000 is refused: ${refused.status}`);
    } finally {
        await json(`/v1/admin/config/${encodeURIComponent(path)}`, authed({ method: 'DELETE' }));
    }
});

await test('PUT /v1/admin/config \u2192 a secret is set on its set_path, stored, and never answered back', async () => {
    const path = 'auth.casdoor_client_secret';
    const secret = `e2e-casdoor-secret-${Date.now()}`;
    try {
        const saved = await json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes: [{ path, value: secret }] }) }));
        assert(saved.status === 200, `saved: ${saved.status} ${JSON.stringify(saved.body)}`);
        assert(!JSON.stringify(saved.body).includes(secret), 'the answer never carries the secret');
        assert(saved.body.data.applied[0].secret === true && saved.body.data.applied[0].new_value?.configured === true, `answered as configured: ${JSON.stringify(saved.body.data.applied)}`);
        const list = await json('/v1/admin/config', authed());
        assert(!JSON.stringify(list.body).includes(secret), 'the Config list never carries the secret');
        const entry = list.body.data.schema[`${path}_configured`];
        assert(entry.source === 'database' && entry.restartPending === true && entry.canReset === true, `stored, from the next start: ${JSON.stringify(entry)}`);
    } finally {
        await json(`/v1/admin/config/${encodeURIComponent(path)}`, authed({ method: 'DELETE' }));
    }
});

// \u2500\u2500\u2500 The front-page switch (site.front_page) \u2500\u2500\u2500
console.log('\nFront-page switch');

await test('site.front_page: demo serves the showroom at /, classic restores the SPA', async () => {
    const html = async (extra: Record<string, string> = {}) => {
        const r = await fetch(`${BASE}/`, { headers: { Accept: 'text/html', ...extra } });
        return { status: r.status, text: await r.text() };
    };
    const before = await html();
    assert(before.status === 200, `status ${before.status}`);
    assert(!before.text.includes('fd-ribbon'), 'the showroom must not serve before the switch');
    const put = await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'site.front_page', value: 'demo' }] }),
    }));
    assert(put.status === 200, `flip on: ${put.status} ${JSON.stringify(put.body)}`);
    try {
        const on = await html();
        assert(on.text.includes('fd-ribbon'), 'the showroom serves at / when the switch is on');
        const fi = await html({ 'Accept-Language': 'fi-FI,fi;q=0.9' });
        assert(fi.text.includes('Kokeile kaikkea'), 'a Finnish reader gets the Finnish sibling');
        const jsonRoot = await (await fetch(`${BASE}/?format=json`)).json();
        assert(jsonRoot.protocol === 'aimeat', 'the JSON bootstrap is untouched by the switch');
        const putOs = await json('/v1/admin/config', authed({
            method: 'PUT',
            body: JSON.stringify({ changes: [{ path: 'site.front_page', value: 'os' }] }),
        }));
        assert(putOs.status === 200, `flip to os: ${putOs.status} ${JSON.stringify(putOs.body)}`);
        const os = await html();
        assert(os.text.includes('fos-boot'), 'the OS page serves at / when the switch says os');
        const osFi = await html({ 'Accept-Language': 'fi-FI,fi;q=0.9' });
        assert(osFi.text.includes('tekoälyn Linux'), 'a Finnish reader gets the Finnish OS sibling');
    } finally {
        // Flip back whatever happened, so the suite leaves the node as it found it.
        await json('/v1/admin/config', authed({
            method: 'PUT',
            body: JSON.stringify({ changes: [{ path: 'site.front_page', value: 'classic' }] }),
        }));
    }
    const after = await html();
    assert(!after.text.includes('fd-ribbon'), 'classic restores the SPA front');
});

await test('site.front_page: a value outside classic|demo is refused', async () => {
    const { status, body } = await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'site.front_page', value: 'bogus' }] }),
    }));
    assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
});

// ─── The store status (site.store_status) ───
console.log('\nStore status');

await test('site.store_status: soon and a Finnish note reach the page, open restores it', async () => {
    const site = async () => {
        const text = await (await fetch(`${BASE}/`, { headers: { Accept: 'text/html' } })).text();
        const m = text.match(/__SITE=(\{.*?\});/);
        assert(!!m, 'the SPA carries the site links');
        return JSON.parse(m![1]) as Record<string, unknown>;
    };
    const put = (changes: { path: string; value: string }[]) =>
        json('/v1/admin/config', authed({ method: 'PUT', body: JSON.stringify({ changes }) }));
    const before = await site();
    assert(typeof before.store === 'string' && before.store !== '', 'the test env names a store');
    assert(before.storeStatus === 'open', `the default is open, got ${JSON.stringify(before.storeStatus)}`);
    const on = await put([{ path: 'site.store_status', value: 'soon' }, { path: 'site.store_note_fi', value: 'Avaamme kaupan pian.' }, { path: 'site.store_soon_code', value: 'EARLY-20' }]);
    assert(on.status === 200, `flip to soon: ${on.status} ${JSON.stringify(on.body)}`);
    try {
        const soon = await site();
        assert(soon.storeStatus === 'soon', `storeStatus ${JSON.stringify(soon.storeStatus)}`);
        assert(soon.storeNoteFi === 'Avaamme kaupan pian.', `storeNoteFi ${JSON.stringify(soon.storeNoteFi)}`);
        assert(soon.storeSoonCode === 'EARLY-20', `storeSoonCode ${JSON.stringify(soon.storeSoonCode)}`);
        assert(soon.store === before.store, 'the store address stays, so the section keeps its prices');
        // /v1/pricing still leads to the store while it opens soon.
        const pricing = await fetch(`${BASE}/v1/pricing`, { redirect: 'manual' });
        assert(pricing.status === 301, `pricing ${pricing.status}`);
    } finally {
        await put([{ path: 'site.store_status', value: 'open' }, { path: 'site.store_note_fi', value: '' }, { path: 'site.store_soon_code', value: '' }]);
    }
    const after = await site();
    assert(after.storeStatus === 'open' && !('storeNoteFi' in after) && !('storeSoonCode' in after),
        `restored: ${JSON.stringify({ s: after.storeStatus, n: after.storeNoteFi, c: after.storeSoonCode })}`);
});

await test('site.store_status: a value outside open|soon and an over-long note are refused', async () => {
    const bad = await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'site.store_status', value: 'closed' }] }),
    }));
    assert(bad.status === 400, `status value: expected 400, got ${bad.status}: ${JSON.stringify(bad.body)}`);
    const long = await json('/v1/admin/config', authed({
        method: 'PUT',
        body: JSON.stringify({ changes: [{ path: 'site.store_note_en', value: 'x'.repeat(301) }] }),
    }));
    assert(long.status === 400, `long note: expected 400, got ${long.status}: ${JSON.stringify(long.body)}`);
    for (const value of ['EARLY 20', 'X'.repeat(41), '<b>20</b>']) {
        const code = await json('/v1/admin/config', authed({
            method: 'PUT',
            body: JSON.stringify({ changes: [{ path: 'site.store_soon_code', value }] }),
        }));
        assert(code.status === 400, `code ${JSON.stringify(value)}: expected 400, got ${code.status}: ${JSON.stringify(code.body)}`);
    }
});

// ─── Translations ───
console.log('\nTranslations');

await test('GET /v1/admin/translations?lang=en \u2192 200, has overview key', async () => {
    const { status, body } = await json('/v1/admin/translations?lang=en', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data.locale === 'en', `locale is en, got ${body.data.locale}`);
    assert(typeof body.data.translations === 'object', 'has translations');
    assert(typeof body.data.translations.overview === 'string', 'has overview key');
    assert(typeof body.data.translations.mintMorsels === 'string', 'has mintMorsels key');
});

await test('GET /v1/admin/translations?lang=fi \u2192 200, mintMorsels contains Luo', async () => {
    const { status, body } = await json('/v1/admin/translations?lang=fi', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data.locale === 'fi', `locale is fi, got ${body.data.locale}`);
    assert(typeof body.data.translations === 'object', 'has translations');
    // The question is whether ?lang=fi serves FINNISH, not which Finnish. This used to require the
    // word 'Luo' and went red when the string was improved from "Luo murusia" to "Myönnä murusia" —
    // grant, not create, which is what a morsel mint does. A test that freezes one translated word
    // fails every time somebody makes the translation better, which is the opposite of what it is
    // for. So: present, non-empty, and not the English.
    const fi = body.data.translations.mintMorsels;
    assert(typeof fi === 'string' && fi.length > 0, `mintMorsels present in fi, got '${fi}'`);
    const en = await json('/v1/admin/translations?lang=en', authed());
    assert(fi !== en.body.data.translations.mintMorsels,
        `fi must not be the English string, both are '${fi}'`);
});

// ─── MSM Templates ───
console.log('\nMSM Templates');

let msmTemplateYaml = '';

await test('GET /v1/msm/templates → 200, has templates array with total >= 1', async () => {
    const { status, body } = await json('/v1/msm/templates');
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.templates), 'has templates array');
    assert(typeof body.data?.total === 'number', 'has total');
    assert(body.data.total >= 1, `total >= 1, got ${body.data.total}`);
});

await test('GET /v1/msm/templates/weather-pricing → 200, returns YAML content', async () => {
    const res = await fetch(`${BASE}/v1/msm/templates/weather-pricing`);
    assert(res.status === 200, `status ${res.status}`);
    const text = await res.text();
    assert(text.length > 0, 'body is non-empty');
    assert(text.includes('msm:') || text.startsWith('#'), 'body looks like MSM YAML');
    msmTemplateYaml = text;
});

// ─── MSM CRUD ───
console.log('\nMSM CRUD');

await test('POST /v1/msm → 201, register weather-pricing MSM from template YAML', async () => {
    assert(msmTemplateYaml.length > 0, 'template YAML was fetched');
    const { status, body } = await json('/v1/msm', authed({
        method: 'POST',
        body: JSON.stringify({ yaml: msmTemplateYaml }),
    }));
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data?.integration?.name === 'string', 'has name');
    assert(typeof body.data?.integration?.category === 'string', 'has category');
    assert(typeof body.data?.integration?.actions_count === 'number', 'has actions_count');
    assert(body.data.integration.actions_count > 0, `actions_count > 0, got ${body.data.integration.actions_count}`);
});

await test('GET /v1/msm → 200, list includes registered MSM', async () => {
    const { status, body } = await json('/v1/msm');
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.integrations), 'has integrations');
    assert(body.data.integrations.length >= 1, `at least 1 integration, got ${body.data.integrations.length}`);
    const found = body.data.integrations.find((i: any) => i.name === 'OpenWeather Pricing Intelligence');
    assert(found, 'found OpenWeather integration in list');
});

await test('GET /v1/msm/{name} → 200, returns full definition', async () => {
    const { status, body } = await json(`/v1/msm/${encodeURIComponent('OpenWeather Pricing Intelligence')}`);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data?.integration?.name === 'string', 'has name');
    assert(typeof body.data?.integration?.definition === 'object', 'has definition');
    assert(Array.isArray(body.data.integration.definition.actions), 'definition has actions array');
});

// ─── MSM Auth ───
console.log('\nMSM Auth');

await test('POST /v1/msm (no auth) → 401', async () => {
    const { status } = await json('/v1/msm', { method: 'POST', body: JSON.stringify({ yaml: 'msm: "1.0"\nservice:\n  name: "test"\n' }) });
    assert(status === 401, `expected 401, got ${status}`);
    const listed = await json('/v1/msm');
    assert(listed.body.data.integrations.length >= 1 && !listed.body.data.integrations.some((i: any) => i.name === 'test'), 'the refused manifest was stored');
});

await test('DELETE /v1/msm/{name} (non-operator, non-registerer) → 403', async () => {
    const { status } = await json(`/v1/msm/${encodeURIComponent('OpenWeather Pricing Intelligence')}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${nonOpToken}` },
    });
    assert(status === 403, `expected 403, got ${status}`);
});

// ─── MSM Admin ───
console.log('\nMSM Admin');

await test('GET /v1/admin/msm → 200, has integrations array with correct fields', async () => {
    const { status, body } = await json('/v1/admin/msm', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data?.integrations), 'has integrations array');
    assert(typeof body.data?.total === 'number', 'has total');
    if (body.data.integrations.length > 0) {
        const first = body.data.integrations[0];
        assert(typeof first.name === 'string', 'integration has name');
        assert(typeof first.category === 'string', 'integration has category');
        assert(typeof first.auth_type === 'string', 'integration has auth_type');
        assert(typeof first.actions_count === 'number', 'integration has actions_count');
    }
});

// ─── MSM Cleanup ───
console.log('\nMSM Cleanup');

await test('DELETE /v1/msm/{name} (operator) → 200, deleted', async () => {
    const { status, body } = await json(`/v1/msm/${encodeURIComponent('OpenWeather Pricing Intelligence')}`, authed({
        method: 'DELETE',
    }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data?.deleted === true, 'confirmed deleted');
});

// ─── Admin Translations (new MSM-related keys) ───
console.log('\nAdmin Translations (MSM keys)');

// The MSM label this asserts is `msmManagement`, which is what the sidebar renders. It used to
// name `msmLabel`, a second spelling no surface ever read: it was pinned here the day the keys were
// added and nothing noticed when the interface settled on the other one. 2026-09-12.
await test('GET /v1/admin/translations?lang=en → has navEssentials, msmManagement, navApps', async () => {
    const { status, body } = await json('/v1/admin/translations?lang=en', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data.translations === 'object', 'has translations');
    assert(typeof body.data.translations.navEssentials === 'string', 'has navEssentials');
    assert(typeof body.data.translations.msmManagement === 'string', 'has msmManagement');
    assert(typeof body.data.translations.navApps === 'string', 'has navApps');
});

await test('GET /v1/admin/translations?lang=fi → navEssentials equals "Tärkeimmät"', async () => {
    const { status, body } = await json('/v1/admin/translations?lang=fi', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data.translations === 'object', 'has translations');
    assert(
        body.data.translations.navEssentials === 'Tärkeimmät',
        `expected navEssentials = 'Tärkeimmät', got '${body.data.translations.navEssentials}'`,
    );
});

// ─── AI transparency report (TARGET-058 Phase 8) ───
// The Code of Practice documentation duty (Section 2, Commitment 2), answered from the records the
// node holds rather than from a spreadsheet. Proven with a real operator token — the 403 for a
// non-operator lives in e2e-ai-provenance, where a guaranteed non-operator owner exists.
console.log('\nAI transparency report');

await test('GET /v1/admin/ai-transparency-report answers the operator from real data', async () => {
    const { status, body } = await json('/v1/admin/ai-transparency-report', authed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
    const d = body.data;
    assert(typeof d.total === 'number' && typeof d.public_total === 'number', 'no counts');
    assert(typeof d.unlabelled === 'number', 'the one number an operator acts on is missing');
    assert(d.public_total >= d.unlabelled, 'unlabelled cannot exceed the public population it is drawn from');
    assert(Array.isArray(d.trend), 'no trend');
    assert(Array.isArray(d.apps_declaring_generation_with_gap), 'the app-side half is missing');
    // A truncated list with no total beside it reads as the whole story — which is exactly how a
    // compliance report comes to overstate coverage.
    assert(typeof d.unlabelled_detail?.total === 'number', 'the detail list has no honest total');
    assert(d.unlabelled_detail.shown <= d.unlabelled_detail.total, 'shown exceeds total');
    // The sentence that stops a total being read as "everything published on this node".
    assert(String(d.scope.note).includes('UNSTATED'), 'the scope note must say what absence means');
});

await test('...and honours a since_days window', async () => {
    const { status, body } = await json('/v1/admin/ai-transparency-report?since_days=1', authed());
    assert(status === 200, `status ${status}`);
    assert(typeof body.data.scope.since === 'string', 'the window is not reported back');
    const ageMs = Date.now() - Date.parse(body.data.scope.since);
    assert(ageMs > 0 && ageMs < 3 * 86_400_000, `since should be ~1 day ago, got ${body.data.scope.since}`);
});

await test('...and refuses a non-operator owner (403)', async () => {
    const { status } = await json('/v1/admin/ai-transparency-report', {
        headers: { Authorization: `Bearer ${nonOpToken}` },
    });
    assert(status === 403, `non-operator → 403, got ${status}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Delete test operator (cascade)', async () => {
    const { body } = await json(`/v1/owners/${ownerName}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, `delete operator: ${JSON.stringify(body.error)}`);
    assert(body.data?.deleted === true, 'confirmed deleted');
});

await test('Delete non-operator test owner (cascade)', async () => {
    const { body } = await json(`/v1/owners/${nonOpName}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${nonOpToken}` },
    });
    assert(body.ok === true, `delete non-op: ${JSON.stringify(body.error)}`);
    assert(body.data?.deleted === true, 'confirmed deleted');
});

// ─── Summary ───
console.log(`\n--- Results: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
