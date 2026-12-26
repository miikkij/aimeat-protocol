/**
 * @file e2e-app-dev-grant.ts
 * @description The development right: the owner saying who, other than themselves, may build one of
 *   their apps: the grant, the refusals around it, and the rung actually reaching their catalogue.
 *
 *   The last group is the point of the file: a rung actually reaching somebody else's catalogue, and
 *   every edge around it. A publish that names an owner lands in THEIR bucket and not the caller's,
 *   a rung that stops short is refused with the rung it holds named, the price is refused whatever
 *   the rung, and a revoked right stops the next call. The owner publishing their own app is
 *   asserted in the same group, because that is the path every other app on the node still takes.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-dev-grant
 * @version-history
 *   2026-12-26 — The same right given again sends no second notice, a changed level does, for one app and for
 *     all of them; a person who blocked the owner gets the right and no notice (security review portion 80).
 *   2026-12-25 — Rule 2b: the refused publish makes no version, and the refused screenshots leave none.
 *   2026-12-15 — Rule 2b: the owner's draft is read after the drafter's write and refused publish, and
 *     after the refused crafted-segment draft.
 *   v1.5.0 — 2026-10-25 — The consent request names the builder who published the live version
 *     (published_by_other), and the owner's own next version names nobody (secaudit2026oct22,
 *     own-app-silent-ignores-publisher-and-owner-narrowing).
 *   v1.4.1 — 2026-10-11 — The delegate refusal is read for "pacing amount" (it asserted "price", the old
 *     morsel price model; a morsel is pacing, not a price).
 *   v1.4.0 — 2026-09-24 — A6-6: a builder's frame-token request is refused before any other check.
 *   v1.3.0 — 2026-09-24 — A6-5: revoking a pure builder's right takes the roster row it made, so
 *     they no longer read as a member on their own standing or on the owner's roster.
 *   v1.2.0 — 2026-09-14 — A builder's PATCH that is refused leaves the fields before the refusal
 *     alone. It landed the rename and then answered 403 on the reviewer's name.
 *   v1.1.0 — 2026-09-08 — Phase 3: the doors accept a target owner, so the suite stops asserting
 *     that the right reaches nothing and starts asserting what it reaches.
 *   v1.0.0 — 2026-09-08 — Initial.
 */
import { assert, BASE, finish, json, test } from './helpers/harness.js';


const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(label: string) {
    const name = `dg${label}${Date.now().toString(36)}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'DG', password: 'DgTest1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1200));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'DG', password: 'DgTest1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'DgTest1234' }) });
    assert(tok.status === 200, `login ${tok.status}`);
    return { name, token: tok.body.data.token as string };
}

const html = (s: string) => Buffer.from(`<!doctype html><meta name="viewport" content="width=device-width"><h1>${s}</h1>`).toString('base64');

async function publish(token: string, filename: string, body: string, extra: Record<string, unknown> = {}) {
    return json('/v1/apps', {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ filename, name: 'Dev grant demo', description: 'dev grant e2e', content: html(body), ...extra }),
    });
}

console.log('\n=== AIMEAT app development right E2E ===\n');

let owner: Awaited<ReturnType<typeof setupOwner>>;
let builder: Awaited<ReturnType<typeof setupOwner>>;
let stranger: Awaited<ReturnType<typeof setupOwner>>;
const APP = 'devgrant-demo.html';
const grantPath = (o: string, who: string) => `/v1/apps/${o}/${APP}/dev-grants/${who}`;

await test('setup: an owner publishes an app; two other accounts exist', async () => {
    owner = await setupOwner('own');
    builder = await setupOwner('bld');
    stranger = await setupOwner('str');
    const pub = await publish(owner.token, APP, 'v1');
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
});

// ── Giving it ─────────────────────────────────────────────────────────────────────────────────────

await test('the owner invites somebody to build the app', async () => {
    const r = await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'publisher' }),
    });
    assert(r.status === 200, `grant ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.level === 10, `publisher is rung 10 (got ${r.body.data.level})`);
    assert(r.body.data.carries.includes('publish'), 'a publisher may publish');
    assert(!r.body.data.carries.includes('operate'), 'and may not touch how the app is offered');
});

await test('the roster of builders names them, and says what no rung ever carries', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/dev-grants`, { headers: auth(owner.token) });
    assert(r.status === 200, `list ${r.status}`);
    assert(r.body.data.grants.length === 1, `one builder (got ${r.body.data.grants.length})`);
    assert(r.body.data.grants[0].account === builder.name, 'and it is the one who was invited');
    assert(r.body.data.levels.length === 3, 'the three rungs are published rather than hardcoded by clients');
    assert(Array.isArray(r.body.data.never) && r.body.data.never.length === 3,
        'and the three acts no rung carries are named out loud');
});

await test('the person invited is told, in words that say what they may do', async () => {
    const bell = (await json('/v1/notifications', { headers: auth(builder.token) })).body.data.notifications as any[];
    const note = (bell ?? []).find(n => n.type === 'app_dev_grant');
    assert(!!note, 'the builder has a notification about it');
    assert(String(note.body).includes('publish'), `it says what they may do (got "${note.body}")`);
});

const bellOf = async (who: { token: string }): Promise<number> =>
    ((await json('/v1/notifications', { headers: auth(who.token) })).body.data.notifications as any[]).filter(n => n.type === 'app_dev_grant').length;
const give = (path: string, level: string) => json(path, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level }) });

await test('the same right given again rings no second time, a changed level does', async () => {
    const before = await bellOf(builder);
    for (let i = 0; i < 3; i++) assert((await give(grantPath(owner.name, builder.name), 'publisher')).status === 200, 'the right is given again');
    assert(await bellOf(builder) === before, `the same right rang: ${before} -> ${await bellOf(builder)}`);
    assert((await give(grantPath(owner.name, builder.name), 'drafter')).status === 200, 'a lower rung');
    assert((await give(grantPath(owner.name, builder.name), 'publisher')).status === 200, 'and back');
    assert(await bellOf(builder) === before + 2, `each change is told: ${before} -> ${await bellOf(builder)}`);
});

await test('a person who blocked the owner gets the right over every app and no notice', async () => {
    const blocked = await setupOwner('blk');
    const node = String((await json('/v1/ghii/me', { headers: auth(owner.token) })).body.data?.ghii ?? '').split('@')[1];
    assert(!!node, 'the node id');
    const block = await json(`/v1/messages/contacts/${encodeURIComponent(`${owner.name}@${node}`)}/block`, { method: 'POST', headers: auth(blocked.token), body: '{}' });
    assert(block.status === 200, `block ${block.status}: ${JSON.stringify(block.body?.error)}`);
    const all = `/v1/app-dev-grants/${blocked.name}`;
    const r = await give(all, 'drafter');
    assert(r.status === 200 && r.body.data.granted === true, `the right stands: ${r.status}`);
    assert(await bellOf(blocked) === 0, 'the notice went to a person who blocked its sender');
    assert((await json(all, { method: 'DELETE', headers: auth(owner.token) })).body.data.revoked === true, 'taken back');
});

// ── Refusing it ───────────────────────────────────────────────────────────────────────────────────

await test('a stranger cannot see who may build somebody else\'s app', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/dev-grants`, { headers: auth(stranger.token) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('a stranger cannot invite anybody to build it either', async () => {
    const r = await json(grantPath(owner.name, stranger.name), {
        method: 'PUT', headers: auth(stranger.token), body: JSON.stringify({ level: 'full' }),
    });
    assert(r.status === 403, `expected 403, got ${r.status}`);
    const after = await json(`/v1/apps/${owner.name}/${APP}/dev-grants`, { headers: auth(owner.token) });
    assert(after.body.data.grants.length === 1, 'and nothing was written by the attempt');
});

await test('a builder cannot pass the right on to somebody else', async () => {
    // The one act that would turn a grant into a key nobody can trace. A builder is not the owner,
    // so the same refusal covers it: there is no rung that admits this door.
    const r = await json(grantPath(owner.name, stranger.name), {
        method: 'PUT', headers: auth(builder.token), body: JSON.stringify({ level: 'drafter' }),
    });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('a name nobody answers to is refused rather than stored', async () => {
    const r = await json(grantPath(owner.name, 'nobodyhere9999'), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'full' }),
    });
    assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('so is a grant on an app that does not exist', async () => {
    const r = await json(`/v1/apps/${owner.name}/no-such-app.html/dev-grants/${builder.name}`, {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'full' }),
    });
    assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('a rung that is not a rung is refused, and the answer names the real ones', async () => {
    const r = await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'owner' }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    assert(String(r.body.error?.message).includes('full'), 'the refusal names the levels that exist');
});

await test('the owner cannot grant it to themselves', async () => {
    const r = await json(grantPath(owner.name, owner.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'full' }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

// ── Across every app ──────────────────────────────────────────────────────────────────────────────

await test('an owner can open all their apps to one person, in one place', async () => {
    const r = await json(`/v1/app-dev-grants/${builder.name}`, {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'drafter' }),
    });
    assert(r.status === 200, `blanket grant ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const list = await json('/v1/app-dev-grants', { headers: auth(owner.token) });
    assert(list.status === 200, `blanket list ${list.status}`);
    assert(list.body.data.grants.length === 1, `one blanket grant (got ${list.body.data.grants.length})`);
    assert(list.body.data.grants[0].grantee === builder.name, 'and it names the right person');
    const told = await bellOf(builder);
    assert((await give(`/v1/app-dev-grants/${builder.name}`, 'drafter')).status === 200, 'the same right again');
    assert(await bellOf(builder) === told, 'the same right over every app rang a second time');
});

await test('somebody else\'s blanket list is their own, never yours', async () => {
    const list = await json('/v1/app-dev-grants', { headers: auth(builder.token) });
    assert(list.status === 200, `list ${list.status}`);
    // The builder HOLDS a grant; they have GIVEN none. This door answers what you have given.
    assert(list.body.data.grants.length === 0, `nothing given by the builder (got ${list.body.data.grants.length})`);
});

await test('and it can be taken back in one act', async () => {
    const r = await json(`/v1/app-dev-grants/${builder.name}`, { method: 'DELETE', headers: auth(owner.token) });
    assert(r.status === 200 && r.body.data.revoked === true, `revoke ${r.status}`);
    const list = await json('/v1/app-dev-grants', { headers: auth(owner.token) });
    assert(list.body.data.grants.length === 0, 'the list is empty afterwards');
});

// ── Taking it back ────────────────────────────────────────────────────────────────────────────────

await test('the right comes off without taking the membership with it', async () => {
    // The person is made an ordinary member first, so the revoke has something to leave behind.
    const m = await json(`/v1/apps/${owner.name}/${APP}/members`, {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ account: builder.name, role: 'subscriber' }),
    });
    assert(m.status === 200, `approve ${m.status}: ${JSON.stringify(m.body?.error)}`);

    const r = await json(grantPath(owner.name, builder.name), { method: 'DELETE', headers: auth(owner.token) });
    assert(r.status === 200 && r.body.data.revoked === true, `revoke ${r.status}`);

    const grants = await json(`/v1/apps/${owner.name}/${APP}/dev-grants`, { headers: auth(owner.token) });
    assert(grants.body.data.grants.length === 0, 'nobody may build it now');
    const roster = await json(`/v1/apps/${owner.name}/${APP}/members`, { headers: auth(owner.token) });
    const still = (roster.body.data.members as any[]).find(x => x.owner === builder.name);
    assert(!!still && still.role === 'subscriber', 'and they are still a member of it');
});

// A6-5. A pure builder's roster row carries nothing but the right: no role, no offerings, no term.
// Revoking stripped the right and kept the row, so the ex-builder still read as a live member of
// the app, on their own standing and on the owner's roster. The row goes with the right now; the
// test above holds the other half, a real membership surviving the same revoke.
await test('a pure builder\'s right comes off with the row it made', async () => {
    const pure = await setupOwner('pur');
    const g = await json(grantPath(owner.name, pure.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'drafter' }),
    });
    assert(g.status === 200, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    const before = await json(`/v1/apps/${owner.name}/${APP}/members`, { headers: auth(owner.token) });
    assert((before.body.data.members as any[]).some(x => x.owner === pure.name),
        'while they hold the right, the roster lists them (so the check below is not vacuous)');

    const r = await json(grantPath(owner.name, pure.name), { method: 'DELETE', headers: auth(owner.token) });
    assert(r.status === 200 && r.body.data.revoked === true, `revoke ${r.status}`);

    const me = await json(`/v1/apps/${owner.name}/${APP}/members/me`, { headers: auth(pure.token) });
    assert(me.status === 200, `members/me ${me.status}`);
    assert(me.body.data.member === null,
        `no membership is left behind: ${JSON.stringify(me.body.data.member)}`);
    const roster = await json(`/v1/apps/${owner.name}/${APP}/members`, { headers: auth(owner.token) });
    const still = (roster.body.data.members as any[]).find(x => x.owner === pure.name);
    assert(!still, `and the roster no longer lists them: ${JSON.stringify(still)}`);
});

await test('a role change at the roster door does not quietly revoke the right', async () => {
    await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'full' }),
    });
    const m = await json(`/v1/apps/${owner.name}/${APP}/members`, {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ account: builder.name, role: 'editor' }),
    });
    assert(m.status === 200, `role change ${m.status}`);
    const grants = await json(`/v1/apps/${owner.name}/${APP}/dev-grants`, { headers: auth(owner.token) });
    assert(grants.body.data.grants.length === 1, 'the right is still there after the role changed');
    assert(grants.body.data.grants[0].levelName === 'full', 'and it is still the rung that was given');
});

// -- Building somebody else's app ------------------------------------------------------------------

await test('the owner still publishes their own app exactly as before', async () => {
    const before = await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) });
    const n = (before.body.data.versions as any[]).length;
    const pub = await publish(owner.token, APP, 'v2', { roadmap: 'A second version, for the version count.' });
    assert(pub.status === 201, `re-publish ${pub.status}`);
    const after = await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) });
    assert((after.body.data.versions as any[]).length === n + 1, "a version was added to the owner's own app");
});

await test("a full right publishes INTO the owner's catalogue, not the builder's own", async () => {
    const before = await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) });
    const n = (before.body.data.versions as any[]).length;

    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({
            filename: APP, owner: owner.name, name: 'Dev grant demo',
            description: 'published by the builder', content: html('from the builder'),
            roadmap: 'The builder published this one.',
        }),
    });
    assert(pub.status === 201, `delegated publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);

    const after = await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) });
    assert((after.body.data.versions as any[]).length === n + 1, "the OWNER's app gained the version");
    const mine = await json(`/v1/apps/${builder.name}/${APP}`, {});
    assert(mine.status === 404, `and nothing landed in the builder's own catalogue (got ${mine.status})`);
});

await test("the consent request names the builder who published the live version, and the owner's own next version clears it", async () => {
    const ask = async () => {
        const redirect = `${BASE}/v1/apps/${owner.name}/${APP}`;
        const q = new URLSearchParams({ app: `${owner.name}/${APP}`, response_type: 'code', scope: 'memory:read', redirect_uri: redirect, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
        const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
        const id = /req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1];
        assert(res.status === 302 && !!id, `authorize ${res.status}`);
        return (await json(`/v1/app-grants/request/${id}`)).body.data;
    };
    const byBuilder = await ask();
    assert(typeof byBuilder.published_by_other === 'string' && byBuilder.published_by_other.startsWith(builder.name),
        `the builder is named (got ${byBuilder.published_by_other})`);
    const pub = await publish(owner.token, APP, 'v3 by the owner', { roadmap: 'The owner published this one.' });
    assert(pub.status === 201, `owner re-publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    assert((await ask()).published_by_other === null, 'the owner\'s own version names nobody');
});

await test("the builder writes the owner's draft through the path that names them", async () => {
    const w = await json(`/v1/apps/${owner.name}/${APP}/draft/write`, {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({ content: '<p>a line from the builder</p>', mode: 'append' }),
    });
    assert(w.status === 200, `draft write ${w.status}: ${JSON.stringify(w.body?.error)}`);
    const read = await json(`/v1/apps/${owner.name}/${APP}/draft`, { headers: auth(owner.token) });
    assert(read.status === 200, 'and the owner can read the draft that resulted');
});

await test('a stranger with no right is refused, and the app is untouched', async () => {
    const before = await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) });
    const n = (before.body.data.versions as any[]).length;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(stranger.token),
        body: JSON.stringify({ filename: APP, owner: owner.name, name: 'x', description: 'x', content: html('nope') }),
    });
    assert(pub.status === 403, `expected 403, got ${pub.status}`);
    const after = await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) });
    assert((after.body.data.versions as any[]).length === n, 'no version was added by the attempt');
});

await test('a name nobody answers to is a 404, not a new catalogue', async () => {
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({ filename: APP, owner: 'nobodyhere9999', name: 'x', description: 'x', content: html('nope') }),
    });
    assert(pub.status === 404, `expected 404, got ${pub.status}`);
});

await test('a drafter may write the draft and may not publish it', async () => {
    const set = await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'drafter' }),
    });
    assert(set.status === 200, `narrow to drafter ${set.status}`);

    const w = await json(`/v1/apps/${owner.name}/${APP}/draft/write`, {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({ content: '<p>still allowed</p>', mode: 'append' }),
    });
    assert(w.status === 200, `draft write ${w.status}`);

    const pub = await json(`/v1/apps/${owner.name}/${APP}/publish-draft`, {
        method: 'POST', headers: auth(builder.token), body: JSON.stringify({}),
    });
    assert(pub.status === 403, `expected 403 on publish-draft, got ${pub.status}`);
    assert(String(pub.body.error?.message).includes('drafter'), 'and the refusal names the rung they hold');
    const draft = await json(`/v1/apps/${owner.name}/${APP}/draft`, { headers: auth(owner.token) });
    const text = Buffer.from(String(draft.body.data?.content ?? ''), 'base64').toString('utf8');
    assert(draft.status === 200 && text.includes('still allowed'), 'the drafter\'s write is in the draft, which the refused publish left in place');
});

// A6-6. Who may frame the app is the owner's call, and no rung carries it. The frame-token door let
// this drafter through its authorisation: on this node, which has no app origin, the answer was the
// 409 of the check after it, and on a node with one it was a grant for the Origin the request named.
// e2e-app-origin proves that half; this one proves the refusal comes first, on both backends.
await test('a builder cannot mint a frame grant for the app', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/frame-token`, {
        method: 'POST', headers: { ...auth(builder.token), Origin: 'http://evil.example' }, body: '{}',
    });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
});

await test('no rung carries what the app costs', async () => {
    await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'full' }),
    });
    const versions = async () => (await json(`/v1/apps/${owner.name}/${APP}/versions`, { headers: auth(owner.token) })).body.data.versions.length as number;
    const n = await versions();
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({
            filename: APP, owner: owner.name, name: 'Dev grant demo', description: 'x',
            content: html('priced'), price_morsels: 500,
        }),
    });
    assert(pub.status === 403, `expected 403, got ${pub.status}`);
    // The 3.x price_morsels is the app's pacing amount (2026-10-11), and the refusal names it so.
    assert(String(pub.body.error?.message).toLowerCase().includes('pacing amount'), 'and it says why');
    assert((await versions()) === n, 'the refused publish made a version');
});

await test('a publisher may not touch how the app is offered', async () => {
    await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'publisher' }),
    });
    // `parked` is not presentation: it decides whether anybody can reach the app at all.
    const patch = await json(`/v1/apps/${APP}`, {
        method: 'PATCH', headers: auth(builder.token),
        body: JSON.stringify({ owner: owner.name, parked: true }),
    });
    assert(patch.status === 403, `expected 403, got ${patch.status}`);

    const rename = await json(`/v1/apps/${APP}`, {
        method: 'PATCH', headers: auth(builder.token),
        body: JSON.stringify({ owner: owner.name, description: 'renamed by the builder' }),
    });
    assert(rename.status === 200, `but a description IS presentation (got ${rename.status})`);
});

// REFUSE BEFORE THE FIRST WRITE. PATCH walks the body field by field and writes each one as it
// reaches it; the reviewer's name is read near the end, and is the one field no delegate may set
// whatever their rung. So a builder's PATCH carrying a description AND an author wrote the
// description and then answered 403 — a refused request that had already half happened.
// Invariant 14. Found by the AI triage of 2026-09-13.
await test('a builder\'s refused PATCH leaves the fields before the refusal alone', async () => {
    const grant = await json(grantPath(owner.name, builder.name), {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'full' }),
    });
    assert(grant.status === 200, `the builder needs the full rung for this: ${grant.status}`);
    const describedNow = async () => {
        const list = await json('/v1/apps?own=true&limit=200', { headers: auth(owner.token) });
        assert(list.status === 200, `reading the catalogue back: ${list.status}`);
        const row = (list.body.data.apps as Array<Record<string, any>>).find(a => a.filename === APP);
        assert(!!row, `${APP} is not in its owner's own catalogue`);
        return row!.manifest?.description as string;
    };
    const wasDescription = await describedNow();

    const patch = await json(`/v1/apps/${APP}`, {
        method: 'PATCH', headers: auth(builder.token),
        body: JSON.stringify({ owner: owner.name, description: 'the builder got this far', author: 'Somebody Real' }),
    });
    assert(patch.status === 403, `the reviewer's name is never a delegate's to set: ${patch.status} ${JSON.stringify(patch.body?.error)}`);
    assert(String(patch.body.error?.message).includes('account holder'),
        `and the refusal must be the reviewer rule, not the rung: ${JSON.stringify(patch.body?.error)}`);

    const nowDescription = await describedNow();
    assert(nowDescription === wasDescription,
        `a refused PATCH must change nothing: description went "${wasDescription}" → "${nowDescription}"`);
});

await test('taking the right back stops the next publish', async () => {
    const r = await json(grantPath(owner.name, builder.name), { method: 'DELETE', headers: auth(owner.token) });
    assert(r.status === 200, `revoke ${r.status}`);
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({ filename: APP, owner: owner.name, name: 'x', description: 'x', content: html('after revoke') }),
    });
    assert(pub.status === 403, `expected 403 after revoke, got ${pub.status}`);
});

await test('a blanket right reaches an app that has no roster row of its own', async () => {
    const OTHER = 'devgrant-second.html';
    const made = await publish(owner.token, OTHER, 'second app');
    assert(made.status === 201, `publish second app ${made.status}`);

    const before = await json(`/v1/apps/${owner.name}/${OTHER}/versions`, { headers: auth(owner.token) });
    const n = (before.body.data.versions as any[]).length;

    await json(`/v1/app-dev-grants/${builder.name}`, {
        method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'publisher' }),
    });
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(builder.token),
        body: JSON.stringify({
            filename: OTHER, owner: owner.name, name: 'Second', description: 'x',
            content: html('blanket'), roadmap: 'Reached through the blanket right.',
        }),
    });
    assert(pub.status === 201, `blanket publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const after = await json(`/v1/apps/${owner.name}/${OTHER}/versions`, { headers: auth(owner.token) });
    assert((after.body.data.versions as any[]).length === n + 1, "the owner's second app gained the version");
});

// TWO SPELLINGS OF "WHOSE APP IS THIS", AND THE DOOR OPENED ON THE WRONG ONE. Each of these doors
// looks the app up with `segment.split('@')[0]` and then asks resolveAppTarget whether the caller
// may act on it — and resolveAppTarget read the same segment as a PRINCIPAL, so everything after a
// `#` was the owner. `owner@x#stranger` therefore found the OWNER's app and compared equal to
// caller `stranger`, which is the "your own app" branch: no grant looked up, no refusal possible.
// Reproduced on 2026-09-13 against a sandbox node: the plain path answered 403 and this one 200.
await test('a crafted owner segment cannot make somebody else\'s app read as your own', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const crafted = encodeURIComponent(`${owner.name}@x#${stranger.name}`);

    // The honest path first, so the test proves the refusal is not simply always-on.
    const plain = await json(`/v1/apps/${owner.name}/${APP}/screenshot`, {
        method: 'POST', headers: auth(stranger.token),
        body: JSON.stringify({ screenshot: png, screenshot_mime_type: 'image/png' }),
    });
    assert(plain.status === 403, `the plain path must refuse a stranger, got ${plain.status}`);

    const shot = await json(`/v1/apps/${crafted}/${APP}/screenshot`, {
        method: 'POST', headers: auth(stranger.token),
        body: JSON.stringify({ screenshot: png, screenshot_mime_type: 'image/png' }),
    });
    assert(shot.status === 404 && shot.body?.error?.code === 'NOT_FOUND',
        `the crafted segment wrote a screenshot onto ${owner.name}'s app: ${shot.status} ${JSON.stringify(shot.body?.data ?? shot.body?.error)}`);
    const picture = await fetch(`${BASE}/v1/apps/${owner.name}/${APP}/screenshot`);
    assert(picture.status === 404, `the owner's app has a screenshot after both refusals: ${picture.status}`);

    // The same segment through a draft door, because the fix belongs to every door that asks
    // resolveAppTarget and not to the one that was found first.
    const draft = await json(`/v1/apps/${crafted}/${APP}/draft`, {
        method: 'PUT', headers: auth(stranger.token),
        body: JSON.stringify({ content: html('taken') }),
    });
    assert(draft.status === 400 && draft.body?.error?.code === 'INVALID_INPUT',
        `the crafted segment wrote a draft onto ${owner.name}'s app: ${draft.status}`);
    const ownerDraft = await json(`/v1/apps/${owner.name}/${APP}/draft`, { headers: auth(owner.token) });
    const ownerText = Buffer.from(String(ownerDraft.body.data?.content ?? ''), 'base64').toString('utf8');
    assert(!ownerText.includes('taken'), `the owner's draft does not hold the refused content: ${ownerDraft.status}`);
});

finish();
