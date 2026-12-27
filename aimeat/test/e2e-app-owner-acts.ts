/**
 * @file test/e2e-app-owner-acts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decisions of security review portion 23 on what the app's owner does and a
 *   builder of another account does not (decided 2026-12-17, built in portion 24):
 *     a. A builder's update is not refused for the items only the owner writes (the data map, the
 *        bound skill, the description for AIs): it is published, its answer names them in
 *        next_steps.owner_owes, and the owner gets one notice. A builder is still refused for what a
 *        builder can write (the design spec), and the owner's own update is refused as before.
 *        REST and the node MCP (aimeat_app_publish).
 *     d. A new skill bound to an app the owner opened only to one organism or to signed-in people
 *        takes that audience's level when no level is named, on REST and the node MCP
 *        (aimeat_skill_publish); a named level is kept, and an app open to anyone keeps the public
 *        default.
 *     e. Removing an acceptance criterion, in any status, is the owner's act: a builder's removal of
 *        an evidenced line is refused, and the builder still evidences a line and rewords an
 *        evidenced one; the owner removes a line.
 *   Each refusal is followed by a read that shows nothing changed; each write is read back.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-owner-acts
 * @version-history
 *   2026-12-27 — The page has a data model, which a new app that keeps data must have; the publish makes
 *     its data map from it, so the skill and the description for AIs are what only the owner still owes.
 *   2026-12-23 — The second notice is waited for: the helper returned at the first one found, and the
 *     test was red when the node wrote the second one a moment later.
 *   2026-12-17 — Initial (security review portion 24, fix agent FYD).
 */
import { BASE, assert, expectRefusal, finish, json as harnessJson, test, type JsonResponse } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

/** The harness request, with the caller's bearer token when one is given. */
function json(path: string, opts: RequestInit & { token?: string } = {}): Promise<JsonResponse> {
    const { token, ...rest } = opts;
    return harnessJson(path, { ...rest, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(rest.headers as Record<string, string> | undefined) } });
}

const short = (v: unknown) => String(JSON.stringify(v)).slice(0, 400);
const stamp = Date.now().toString(36).slice(-5);
const SHOP = `own-shop-${stamp}.html`;
const NOSPEC = `own-nospec-${stamp}.html`;
const CRIT = `own-crit-${stamp}.html`;
const ORGAPP = `own-org-${stamp}.html`;
const SIGNED = `own-signed-${stamp}.html`;
const OPEN = `own-open-${stamp}.html`;

let operator: RegisteredOwner;
let alice: RegisteredOwner;
let bob: RegisteredOwner;
let carol: RegisteredOwner;
let erin: RegisteredOwner;
let orgId = '';
let bobSession: McpSession;
let aliceSession: McpSession;

/** A page that keeps data (memory:write) and has an AI part, so an update owes the skill and the face. */
const page = (file: string, word: string) => [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<meta name="aimeat-app" content="${file}">`,
    '<meta name="aimeat-scopes" content="memory:read memory:write">',
    // Its data model, which a new app that keeps data has: a builder writes it, so it is not this suite's subject.
    '<script type="application/json" id="aimeat-model">{"app":"owner-acts","what":"One flag.","usedFor":"Keeping it.","kinds":{"flag":{"label":"Flag","store":"mine","why":"It is the person\'s own.","fields":{"name":{"type":"text","label":"Name"}}}}}</' + 'script><script>window.flags = window.AIMEAT && AIMEAT.data && AIMEAT.data.model();</' + 'script>',
    `<title>${file}</title></head><body><h1>${word}</h1></body></html>`,
].join('\n');
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function publish(token: string, file: string, word: string, extra: Record<string, unknown> = {}): Promise<JsonResponse> {
    return json('/v1/apps', {
        method: 'POST', token,
        body: JSON.stringify({ filename: file, content: b64(page(file, word)), name: `Owner acts ${file}`, description: `An owner-acts fixture ${stamp}.`, roadmap: `The page says ${word}.`, ...extra }),
    });
}
const appPath = (file: string, sub = '') => `/v1/apps/${alice.name}/${file}${sub ? `/${sub}` : ''}`;
const versionCount = async (file: string) => ((await json(appPath(file, 'versions'), { token: alice.token })).body?.data?.versions ?? []).length as number;
const spec = (file: string) => json(appPath(file, 'design-spec'), { method: 'PUT', token: alice.token, body: JSON.stringify({ markdown: '# Design spec\n\n## Purpose\nA shop.\n' }) });

/**
 * Alice's notices of one type naming one app, read until there are `count` of them. The notice is
 * written after the publish answers, so an earlier notice says nothing about the one waited for.
 */
async function noticesAbout(type: string, file: string, count: number): Promise<any[]> {
    const deadline = Date.now() + 15_000;
    for (;;) {
        const n = await json('/v1/notifications?limit=50', { token: alice.token });
        const items = ((n.body?.data?.notifications ?? n.body?.data?.items ?? []) as any[]).filter(x => x.type === type && JSON.stringify(x).includes(file));
        if (items.length >= count || Date.now() > deadline) return items;
        await new Promise(r => setTimeout(r, 100));
    }
}

console.log('\n=== APP OWNER ACTS E2E (portion 23 decisions a, d, e) ===\n');

await test('fixture: the owed gate as production runs it; alice with an organism erin joined; bob a builder; carol outside', async () => {
    operator = await registerOwner(BASE, `oaop${stamp}`);
    assert(operator.roles.includes('operator'), `the first owner on the node is its operator: ${short(operator.roles)}`);
    alice = await registerOwner(BASE, `oaal${stamp}`);
    bob = await registerOwner(BASE, `oabo${stamp}`);
    carol = await registerOwner(BASE, `oaca${stamp}`);
    erin = await registerOwner(BASE, `oaer${stamp}`);
    const on = await json('/v1/admin/config', { method: 'PUT', token: operator.token, body: JSON.stringify({ changes: [{ path: 'apps.owed_on_publish', value: 'refuse' }] }) });
    assert(on.status === 200, `the operator turns the owed gate on: ${on.status} ${short(on.body?.error)}`);
    const o = await json('/v1/organisms', { method: 'POST', token: alice.token, body: JSON.stringify({ name: `Owner acts ${stamp}`, type: 'team', join_policy: 'open', visibility: 'private' }) });
    assert(o.status === 201, `organism: ${o.status} ${short(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', token: erin.token, body: '{}' });
    assert(j.status === 201 && j.body.data?.status === 'joined', `erin joins: ${j.status} ${short(j.body?.error)}`);
    for (const file of [SHOP, NOSPEC, CRIT, ORGAPP, SIGNED, OPEN]) {
        const r = await publish(alice.token, file, 'first');
        assert(r.status === 201, `publish ${file}: ${r.status} ${short(r.body?.error)}`);
    }
    for (const [file, level] of [[SHOP, 'publisher'], [NOSPEC, 'publisher'], [CRIT, 'drafter']] as const) {
        const g = await json(appPath(file, `dev-grants/${bob.name}`), { method: 'PUT', token: alice.token, body: JSON.stringify({ level }) });
        assert(g.status === 200, `bob's right on ${file}: ${g.status} ${short(g.body?.error)}`);
    }
    for (const file of [SHOP, CRIT]) {
        const s = await spec(file);
        assert(s.status === 201, `spec ${file}: ${s.status} ${short(s.body?.error)}`);
    }
    for (const [file, open_to] of [[ORGAPP, `organism:${orgId}`], [SIGNED, 'signed-in']] as const) {
        const s = await json(`/v1/apps/${file}`, { method: 'PATCH', token: alice.token, body: JSON.stringify({ open_to }) });
        assert(s.status === 200, `open_to ${file}: ${s.status} ${short(s.body?.error)}`);
    }
    bobSession = await openSession(BASE, (await makeAgent(BASE, bob, ['memory:read', 'app:read', 'app:write'])).token, 'e2e-oa-bob');
    aliceSession = await openSession(BASE, (await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'app:read', 'app:write'])).token, 'e2e-oa-alice');
});

console.log('\na. A builder\'s update and what only the owner writes');

await test('a: a builder\'s update without the skill and the face is published, names them, and the owner is told', async () => {
    const r = await publish(bob.token, SHOP, 'second', { owner: alice.name });
    assert(r.status === 201, `bob's update goes through: ${r.status} ${short(r.body?.error)}`);
    const owes = r.body.data.next_steps?.owner_owes;
    assert(Array.isArray(owes?.items) && [...owes.items].sort().join() === 'agent_face,bound_skill' && owes.owner_notified === true,
        `the answer names what only the owner writes: ${short(owes)}`);
    assert(await versionCount(SHOP) === 2, 'the owner\'s app has the builder\'s version');
    const told = await noticesAbout('app_owes_owner_items', SHOP, 1);
    assert(told.length === 1, `alice has one notice: ${short(told)}`);
});

await test('a (MCP): a builder\'s agent publishes the same way, and the owner is told again', async () => {
    const r = await callTool(bobSession, 'aimeat_app_publish', { owner: alice.name, filename: SHOP, name: `Owner acts ${SHOP}`, description: `An owner-acts fixture ${stamp}.`, content: page(SHOP, 'third'), roadmap: 'The page says third.' });
    assert(!r.isError, `bob's agent publishes: ${r.text.slice(0, 300)}`);
    assert(await versionCount(SHOP) === 3, 'the owner\'s app has the agent\'s version');
    const told = await noticesAbout('app_owes_owner_items', SHOP, 2);
    assert(told.length === 2, `alice has a second notice: ${short(told)}`);
});

await test('a: a builder is still refused for the design spec, which a builder writes, and nothing is stored', async () => {
    const r = await publish(bob.token, NOSPEC, 'second', { owner: alice.name });
    expectRefusal(r, 422, 'APP_OWES_ITEMS');
    const missing = r.body?.error?.details?.missing ?? r.body?.details?.missing;
    assert(JSON.stringify(missing) === '["design_spec"]', `only the design spec refuses the builder: ${short(missing)}`);
    assert(await versionCount(NOSPEC) === 1, 'no version was stored');
});

await test('a use kept: the owner\'s own update without the skill and the face is refused as before, on REST and MCP', async () => {
    const r = await publish(alice.token, SHOP, 'fourth');
    expectRefusal(r, 422, 'APP_OWES_ITEMS');
    const missing = (r.body?.error?.details?.missing ?? r.body?.details?.missing) as string[];
    assert(missing.includes('agent_face') && missing.includes('bound_skill'), `the owner is told each item: ${short(missing)}`);
    const m = await callTool(aliceSession, 'aimeat_app_publish', { filename: SHOP, name: `Owner acts ${SHOP}`, content: page(SHOP, 'fourth'), roadmap: 'The page says fourth.' });
    // The MCP refusal is the owed gate's sentence (mcp/apps.ts passes the message, not the code).
    assert(m.isError && m.text.includes('is refused until the app has what every app on this node owes') && m.text.includes('the app\'s skill'),
        `the owner's agent is refused: ${m.text.slice(0, 200)}`);
    assert(await versionCount(SHOP) === 3, 'no version was stored');
});

console.log('\nd. A bound skill takes the app\'s audience');

const skillMd = (name: string, file: string) => [
    '---', `name: ${name}`, 'description: How to use the owner-acts app. Use when working inside it.', 'metadata:', `  binding: app:${alice.name}/${file}`, '---', '', '# Guide', '', 'Open it and press the button.', '',
].join('\n');
const readSkill = (name: string, token?: string) => json(`/v1/skills/${name}?scope=user&owner=${alice.name}&manifest_only=true`, token ? { token } : {});
const publishSkill = (name: string, file: string, extra: Record<string, unknown> = {}) =>
    json('/v1/skills', { method: 'POST', token: alice.token, body: JSON.stringify({ skill_md: skillMd(name, file), ...extra }) });

await test('d: a new skill bound to an organism app, no level named, is read by a member and not by an outsider', async () => {
    const name = `oa-org-guide-${stamp}`;
    const r = await publishSkill(name, ORGAPP);
    assert(r.status === 201 && r.body.data.skill.visibility === `organism:${orgId}`, `the skill takes the organism: ${r.status} ${short(r.body.data?.skill?.visibility ?? r.body?.error)}`);
    assert(/organism/.test(String(r.body.data.visibility_default)), `the answer says why: ${short(r.body.data.visibility_default)}`);
    const member = await readSkill(name, erin.token);
    assert(member.status === 200 && member.body.data.skill?.name === name, `erin reads it: ${member.status} ${short(member.body?.error)}`);
    expectRefusal(await readSkill(name, carol.token), 404, 'NOT_FOUND');
    expectRefusal(await readSkill(name), 404, 'NOT_FOUND');
});

await test('d (MCP): the owner\'s agent publishes a bound skill with no level, and it takes the organism too', async () => {
    const name = `oa-org-mcp-${stamp}`;
    const r = await callTool(aliceSession, 'aimeat_skill_publish', { skill_md: skillMd(name, ORGAPP) });
    assert(!r.isError && r.data.skill?.visibility === `organism:${orgId}`, `MCP publish: ${r.text.slice(0, 300)}`);
    expectRefusal(await readSkill(name, carol.token), 404, 'NOT_FOUND');
    assert((await readSkill(name, erin.token)).status === 200, 'erin reads the MCP-published guide');
});

await test('d: a skill bound to a signed-in app takes members: a signed-in outsider reads it, no token does not', async () => {
    const name = `oa-signed-guide-${stamp}`;
    const r = await publishSkill(name, SIGNED);
    assert(r.status === 201 && r.body.data.skill.visibility === 'members', `members: ${r.status} ${short(r.body.data?.skill?.visibility ?? r.body?.error)}`);
    assert((await readSkill(name, carol.token)).status === 200, 'carol, signed in, reads it');
    expectRefusal(await readSkill(name), 404, 'NOT_FOUND');
});

await test('d use kept: a named public level stays public, and an app open to anyone keeps the public default', async () => {
    const named = `oa-org-public-${stamp}`;
    const r = await publishSkill(named, ORGAPP, { visibility: 'public' });
    assert(r.status === 201 && r.body.data.skill.visibility === 'public', `named public: ${r.status} ${short(r.body.data?.skill?.visibility ?? r.body?.error)}`);
    assert((await readSkill(named)).status === 200, 'no token reads the named-public skill');
    const open = `oa-open-guide-${stamp}`;
    const o = await publishSkill(open, OPEN);
    assert(o.status === 201 && o.body.data.skill.visibility === 'public', `open app: ${o.status} ${short(o.body.data?.skill?.visibility ?? o.body?.error)}`);
    assert((await readSkill(open, carol.token)).status === 200, 'carol reads the open app\'s guide');
});

console.log('\ne. Removing a criterion is the owner\'s act');

const LINES = [
    { id: 'empty-state', text: 'An empty list says how to add the first item.', check: 'screenshot' },
    { id: 'phone', text: 'Every screen works at 390 px without sideways scrolling.', check: 'scenario' },
];
const EVIDENCED = { ...LINES[0], status: 'evidenced', evidence: 'The empty list shows the add hint.' };
const setCriteria = (criteria: unknown[], token: string) =>
    json(appPath(CRIT, 'design-spec/criteria'), { method: 'PUT', token, body: JSON.stringify({ criteria }) });
const storedLines = async () => ((await json(appPath(CRIT, 'design-spec'), { token: alice.token })).body?.data?.design_spec?.criteria ?? []) as any[];

await test('e use kept: a builder evidences a line and rewords the evidenced line', async () => {
    const w = await setCriteria(LINES, alice.token);
    assert(w.status === 200 && w.body.data.counts.open === 2, `two open lines: ${w.status} ${short(w.body?.error)}`);
    const ev = await setCriteria([EVIDENCED, LINES[1]], bob.token);
    assert(ev.status === 200 && ev.body.data.counts.evidenced === 1, `bob evidences: ${ev.status} ${short(ev.body?.error)}`);
    const re = await setCriteria([{ ...EVIDENCED, text: 'An empty list says how to add the first item, in one line.' }, LINES[1]], bob.token);
    assert(re.status === 200, `bob rewords the evidenced line: ${re.status} ${short(re.body?.error)}`);
    const back = await storedLines();
    assert(back.length === 2 && back[0].status === 'evidenced' && back[0].text.endsWith('in one line.'), `read back: ${short(back)}`);
});

await test('e attack: a builder may not remove an evidenced line, and the line is still there', async () => {
    const kept = await storedLines();
    expectRefusal(await setCriteria([LINES[1]], bob.token), 403, 'FORBIDDEN');
    const back = await storedLines();
    assert(back.length === 2 && back[0].id === 'empty-state' && back[0].status === 'evidenced' && back[0].text === kept[0].text, `the list is as it was: ${short(back)}`);
});

await test('e use kept: the owner removes the evidenced line', async () => {
    const own = await setCriteria([LINES[1]], alice.token);
    assert(own.status === 200, `alice removes it: ${own.status} ${short(own.body?.error)}`);
    const back = await storedLines();
    assert(back.length === 1 && back[0].id === 'phone', `read back: ${short(back)}`);
});

await test('cleanup: the owed gate back to the runner\'s setting', async () => {
    const off = await json('/v1/admin/config', { method: 'PUT', token: operator.token, body: JSON.stringify({ changes: [{ path: 'apps.owed_on_publish', value: 'warn' }] }) });
    assert(off.status === 200, `warn: ${off.status} ${short(off.body?.error)}`);
    const read = await json('/v1/admin/config', { token: operator.token });
    assert(JSON.stringify(read.body).includes('"warn"'), 'the setting reads warn');
});

finish();
