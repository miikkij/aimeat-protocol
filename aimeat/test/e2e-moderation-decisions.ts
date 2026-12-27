/**
 * @file test/e2e-moderation-decisions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A moderator's act against somebody's content is a decision (moderation.binding_decisions): it
 *   needs a reason, its owner reads what happened and why, appeals it once, and does not put the content back
 *   while it stands. Withdrawn, on appeal or by the operator, the content is back. And who moderates: an
 *   account with the moderator role decides reports and reads no admin page, never decides about its own
 *   content or an operator's, and stops at once when the role is taken away.
 *
 *   Off (every node before the setting existed), the same acts work without a reason and the owner may put a
 *   record back: the first phase holds that.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-moderation-decisions
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5, rows 4, 8, 9, 10 and 11).
 */
import { assert, BASE, finish, test } from './helpers/harness.js';
import { approveApp } from './helpers/app-grant.js';
import { closeAccount, hideClosed } from './helpers/closed-account.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { openWorld } from './helpers/stranger/world.js';

console.log('\n=== MODERATION DECISIONS E2E ===\n');
const w = await openWorld('md');
const op = w.operator.token, alice = w.alice.token, bob = w.bob.token;
const REASON = `It copies a bank's sign-in page ${w.S}`;
const enc = encodeURIComponent;
const setting = (path: string, value: unknown) => w.post('/v1/admin/config', op, { changes: [{ path, value }] }, 'PUT');
const short = (r: { status: number; text: string }) => `${r.status} ${r.text.slice(0, 260)}`;
const code = (r: { body?: any }) => r.body?.error?.code;

interface Notice { type: string; title: string; body: string }
const noticesOf = async (token: string): Promise<Notice[]> => {
    const d = (await w.get('/v1/notifications?limit=100', token)).body?.data;
    return (d?.notifications ?? d ?? []) as Notice[];
};
/** The newest notice whose text holds every one of `parts`. */
async function noticed(token: string, ...parts: string[]): Promise<Notice> {
    const all = await noticesOf(token);
    const n = all.find(x => parts.every(p => `${x.title} ${x.body}`.includes(p)));
    assert(n, `no notice with ${JSON.stringify(parts)}: ${JSON.stringify(all.map(x => x.body)).slice(0, 500)}`);
    return n!;
}
const flagIn = (n: Notice): string => /flag-[0-9a-f]{16}/.exec(n.body)?.[0] ?? '';

const remember = (key: string) => w.post('/v1/memory', alice, { key, value: { note: w.word }, visibility: 'public' });
const at = (key: string) => `/v1/admin/memory/${enc(w.aliceAt)}/${enc(key)}`;
const restore = (key: string) => w.send(`/v1/memory/${enc(key)}/restore`, alice, {});
const page = Buffer.from(`<!doctype html><title>${w.word}</title><p>${w.word}</p>`).toString('base64');
const publish = (token: string, filename: string) => w.post('/v1/apps', token, {
    filename, content: page, mime_type: 'text/html', listing: 'listed', open_to: 'anyone', name: filename, description: `An app ${w.word}`,
});
const extension = (name: string) => ({
    manifest: JSON.stringify({
        metadata: { name, version: '1.0.0', description: `Tides ${w.word}`, author: 'e2e' },
        actions: [{ id: 'tide', method: 'POST', path: '/tide', script: 'tide' }], limits: { timeout_ms: 5000, max_api_calls: 1 },
    }),
    scripts: { tide: 'export default async function(){ return { tide: 1 }; }' },
});
let EXT = ''; // The name the node stores it under, ready for an address.

await test('fixture: alice keeps records, publishes apps and installs an extension', async () => {
    for (const k of ['kept.free', 'kept.bound', 'kept.lifted']) await remember(k);
    for (const f of ['one', 'two', 'three']) await publish(alice, `${f}-${w.S}.html`);
    EXT = enc((await w.post('/v1/extensions', alice, extension(`tide-ext-${w.S}`))).extension.name);
});

console.log('\nPhase 1 — the setting is off: nothing changes for a node that never turned it on');
await test('the operator deletes a record without a reason, and its owner restores it', async () => {
    const del = await w.send(at('kept.free'), op, undefined, 'DELETE');
    assert(del.status === 200, `delete: ${short(del)}`);
    const back = await restore('kept.free');
    assert(back.status === 200, `restore: ${short(back)}`);
});
await test('the operator hides an app: its owner is told, with the reason, in words that are true', async () => {
    const r = await w.send(`/v1/admin/apps/${w.alice.name}/one-${w.S}.html/moderate`, op, { hidden: true, reason: REASON });
    assert(r.status === 200, `hide: ${short(r)}`);
    const n = await noticed(alice, 'hidden from other people', REASON);
    assert(n.type === 'flag_actioned' && flagIn(n), `the notice names a flag to appeal: ${JSON.stringify(n)}`);
});
await test('a report upheld on content that stays visible says no word of hiding', async () => {
    const f = await w.post('/v1/flags', bob, { targetType: 'agent', targetId: w.aliceAgent.gaii, reason: 'spam' });
    assert(!('contentOwner' in f), `the reporter is told whose content it is: ${JSON.stringify(f)}`);
    await w.post(`/v1/flags/${f.id}`, op, { status: 'actioned' }, 'PUT');
    const n = await noticed(alice, f.id);
    assert(!/hidden/.test(n.body) && /breaks the rules/.test(n.body), `not true for a visible agent: ${n.body}`);
    await w.post(`/v1/flags/${f.id}`, op, { status: 'dismissed' }, 'PUT');
});
await test('the appeal is accepted: the app shows again and alice hears it', async () => {
    const flag = flagIn(await noticed(alice, 'hidden from other people', REASON));
    const a = await w.post(`/v1/flags/${flag}/appeal`, alice, { reason: 'It is a tide table.' });
    await w.post(`/v1/appeals/${a.id}/review`, op, { decision: 'overturned', note: 'You are right.' });
    const seen = await w.get(`/v1/apps/${w.alice.name}/one-${w.S}.html`);
    assert(seen.status === 200 && seen.text.includes(w.word), `the app is still hidden: ${short(seen)}`);
    await noticed(alice, 'accepted', 'You are right.');
});

console.log('\nPhase 2 — a decision binds');
await setting('moderation.binding_decisions', true);
await hideClosed(w, true);
await new Promise(r => setTimeout(r, 5500)); // A running node reads the hide setting within five seconds.

await test('without a reason every act is refused, and nothing changed', async () => {
    const acts = [
        await w.send(at('kept.bound'), op, undefined, 'DELETE'),
        await w.send(`/v1/admin/apps/${w.alice.name}/two-${w.S}.html/moderate`, op, { hidden: true }),
        await w.send(`/v1/admin/apps/${w.alice.name}/two-${w.S}.html`, op, undefined, 'DELETE'),
        await w.send(`/v1/extensions/${EXT}/deactivate`, op, {}),
        await w.send(`/v1/extensions/${EXT}`, op, undefined, 'DELETE'),
    ];
    for (const r of acts) assert(r.status === 400 && code(r) === 'REASON_REQUIRED', short(r));
    const rec = await w.get(`/v1/memory/${enc('kept.bound')}`, alice);
    assert(rec.status === 200, `the record is gone: ${short(rec)}`);
    const app = await w.get(`/v1/apps/${w.alice.name}/two-${w.S}.html`);
    assert(app.status === 200, `the app is gone: ${short(app)}`);
});
await test('a deleted record: its owner reads why, and does not restore it', async () => {
    const del = await w.send(at('kept.bound'), op, { reason: REASON }, 'DELETE');
    assert(del.status === 200, `delete: ${short(del)}`);
    await noticed(alice, 'was deleted', REASON);
    const r = await restore('kept.bound');
    assert(r.status === 403 && code(r) === 'DECIDED_BY_MODERATOR' && r.text.includes(REASON), `restore: ${short(r)}`);
    const rec = await w.get(`/v1/memory/${enc('kept.bound')}`, alice);
    assert(rec.status === 404, `it came back: ${short(rec)}`);
});
await test('the operator restores a record: the decision goes with it', async () => {
    await w.send(at('kept.lifted'), op, { reason: REASON }, 'DELETE');
    await w.post(`${at('kept.lifted')}/restore`, op, {});
    const rec = await w.get(`/v1/memory/${enc('kept.lifted')}`, alice);
    assert(rec.status === 200, `not restored: ${short(rec)}`);
    const pub = await w.get(`/v1/memory/${enc(w.aliceAt)}/${enc('kept.lifted')}`);
    assert(pub.status === 200 && pub.text.includes(w.word), `restored and still hidden: ${short(pub)}`);
});
await test('a deleted app: alice appeals although it is gone, and the same name does not show it again', async () => {
    const file = `two-${w.S}.html`;
    const del = await w.send(`/v1/admin/apps/${w.alice.name}/${file}`, op, { reason: REASON }, 'DELETE');
    assert(del.status === 200, `delete: ${short(del)}`);
    await publish(alice, file);
    const seen = await w.get(`/v1/apps/${w.alice.name}/${file}`);
    assert(seen.status === 404, `the removed app is up again: ${short(seen)}`);
    const flag = flagIn(await noticed(alice, 'an app) was deleted', REASON));
    const a = await w.post(`/v1/flags/${flag}/appeal`, alice, { reason: 'It was a tide table.' });
    await w.post(`/v1/appeals/${a.id}/review`, op, { decision: 'upheld', note: 'It asked for a password.' });
    await noticed(alice, 'not accepted', 'It asked for a password.');
    const twice = await w.send(`/v1/flags/${flag}/appeal`, alice, { reason: 'Again.' });
    assert(twice.status === 409, `a second appeal: ${short(twice)}`);
});
await test('an extension the operator switched off stays off for its owner, on REST and MCP', async () => {
    const path = `/v1/extensions/${EXT}`;
    await w.post(`${path}/activate`, alice, {});
    const off = await w.send(`${path}/deactivate`, op, { reason: REASON });
    assert(off.status === 200, `deactivate: ${short(off)}`);
    await noticed(alice, 'was switched off', REASON);
    const on = await w.send(`${path}/activate`, alice, {});
    assert(on.status === 403 && code(on) === 'DECIDED_BY_MODERATOR', `the owner switched it on: ${short(on)}`);
    const agent = await makeAgent(BASE, w.alice, ['ext:write', 'ext:invoke']);
    const tool = JSON.stringify(await callTool(await openSession(BASE, agent.token), 'aimeat_extension_activate', { name: decodeURIComponent(EXT) }));
    assert(tool.includes('decided against this content'), `the owner's agent switched it on: ${tool.slice(0, 260)}`);
    const still = await w.get(path, alice);
    assert(still.status === 200 && still.text.includes('"status":"inactive"'), `it is on: ${short(still)}`);
    await w.post(`${path}/activate`, op, {});
    await w.post(`${path}/deactivate`, alice, {});
    await w.post(`${path}/activate`, alice, {});
});

console.log('\nPhase 3 — a moderator');
const newFlag = async (targetType: string, targetId: string, token = bob): Promise<string> =>
    (await w.post('/v1/flags', token, { targetType, targetId, reason: 'inappropriate' })).id;
await test('without the role an account sees no reports', async () => {
    const r = await w.get('/v1/flags', w.dave.token);
    assert(r.status === 403, `dave reads the reports: ${short(r)}`);
});
await test('only an operator gives the role', async () => {
    const r = await w.send('/v1/admin/roles/grant', w.dave.token, { owner: w.dave.name, role: 'moderator' });
    assert(r.status === 403, `dave gave himself the role: ${short(r)}`);
    await w.post('/v1/admin/roles/grant', op, { owner: w.dave.name, role: 'moderator' });
});
await test('the moderator decides a report, and no admin page opens', async () => {
    const id = await newFlag('app', `${w.alice.name}/three-${w.S}.html`);
    const list = await w.get('/v1/flags?per_page=100', w.dave.token);
    assert(list.status === 200 && list.text.includes(id), `the list: ${short(list)}`);
    const no = await w.send(`/v1/flags/${id}`, w.dave.token, { status: 'actioned' }, 'PUT');
    assert(no.status === 400 && code(no) === 'REASON_REQUIRED', `no reason asked: ${short(no)}`);
    const open = await w.get(`/v1/apps/${w.alice.name}/three-${w.S}.html`);
    assert(open.status === 200, `the refused decision hid the app: ${short(open)}`);
    await w.post(`/v1/flags/${id}`, w.dave.token, { status: 'actioned', reason: REASON }, 'PUT');
    const seen = await w.get(`/v1/apps/${w.alice.name}/three-${w.S}.html`);
    assert(seen.status === 404, `the app shows: ${short(seen)}`);
    for (const [method, path, body] of [['GET', '/v1/admin/config'], ['GET', '/v1/admin/owners'], ['POST', `/v1/admin/owners/${w.bob.name}/disable`, {}],
        ['DELETE', `/v1/admin/owners/${w.bob.name}`], ['PUT', '/v1/admin/config', { changes: [] }], ['POST', '/v1/admin/roles/grant', { owner: w.dave.name, role: 'operator' }]] as const) {
        const r = await w.send(path, w.dave.token, body, method);
        assert(r.status === 403, `${method} ${path} opened for a moderator: ${short(r)}`);
    }
    await w.post(`/v1/flags/${id}`, w.dave.token, { status: 'dismissed' }, 'PUT');
});
await test('a moderator decides neither about their own content nor about an operator\'s', async () => {
    await publish(w.dave.token, `dave-${w.S}.html`);
    await publish(op, `op-${w.S}.html`);
    for (const target of [`${w.dave.name}/dave-${w.S}.html`, `${w.operator.name}/op-${w.S}.html`]) {
        const r = await w.send(`/v1/flags/${await newFlag('app', target)}`, w.dave.token, { status: 'dismissed' }, 'PUT');
        assert(r.status === 403 && code(r) === 'OPERATOR_DECIDES', `${target}: ${short(r)}`);
    }
});
await test('a moderator\'s agent needs its own permission, on REST and MCP', async () => {
    const plain = await makeAgent(BASE, w.dave, ['social:write', 'social:read', 'memory:read']);
    const mod = await makeAgent(BASE, w.dave, ['social:read', 'operator:moderate']);
    assert((await w.get('/v1/flags', plain.token)).status === 403, 'an agent without the word reads the reports');
    assert((await w.get('/v1/flags', mod.token)).status === 200, 'an agent with the word does not read them');
    const tool = JSON.stringify(await callTool(await openSession(BASE, mod.token), 'aimeat_admin_flags', { status: 'active' }));
    assert(tool.includes(w.dave.name), `the tool does not list the open reports: ${tool.slice(0, 260)}`);
    const other = await makeAgent(BASE, w.carol, ['operator:moderate']);
    assert((await w.get('/v1/flags', other.token)).status === 403, 'the word alone opens the reports to an account without the role');
});
await test('the role ends at once when an operator takes it', async () => {
    await w.post('/v1/admin/roles/revoke', op, { owner: w.dave.name, role: 'moderator' });
    const r = await w.get('/v1/flags', w.dave.token);
    assert(r.status === 403, `dave still reads the reports: ${short(r)}`);
});

console.log('\nPhase 4 — the account removed for its content takes its apps with it');
await test('an app others use goes to nobody when the operator says delete', async () => {
    await publish(w.carol.token, `bad-${w.S}.html`);
    await approveApp(BASE, { app: `${w.carol.name}/bad-${w.S}.html`, scope: 'memory:read', token: bob });
    const before = await w.get('/v1/me/erasure-plan', w.carol.token);
    assert(before.status === 200 && before.body.data.apps.some((a: { filename: string; will: string }) => a.filename === `bad-${w.S}.html` && a.will === 'operator'), `with no choice the app goes to the operator: ${short(before)}`);
    await closeAccount(w, w.carol.name);
    const bad = await w.send(`/v1/admin/owners/${w.carol.name}`, op, { apps: 'burn' }, 'DELETE');
    assert(bad.status === 400, `an unknown choice: ${short(bad)}`);
    const r = await w.send(`/v1/admin/owners/${w.carol.name}`, op, { apps: 'delete' }, 'DELETE');
    assert(r.status === 200, `erase: ${short(r)}`);
    const all = await w.get('/v1/admin/apps', op);
    assert(!all.text.includes(`bad-${w.S}.html`), `the app lives on: ${short(all)}`);
});

finish();
