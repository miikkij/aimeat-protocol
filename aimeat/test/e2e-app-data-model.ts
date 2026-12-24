/**
 * @file e2e-app-data-model.ts
 * @description The data model an app declares in its page, from the first draft to a changed field:
 *   the publish makes the data map from it for a person and for their AI, a draft names the component
 *   and the line a changed field reaches, a model that cannot be read is refused before anything is
 *   written, a map the owner edited is kept, and a stranger reads neither the structure nor the draft.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-data-model
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';

ed.hashes.sha512 = m => new Uint8Array(createHash('sha512').update(m).digest());

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(label: string) {
    const name = `dm${label}${Date.now().toString(36)}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'DM', password: 'DataModel1234' }) });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'DataModel1234');
    assert(tok.status === 200, `login ${tok.status}`);
    return { name, ghii: reg.body.data.ghii.ghii as string, token: tok.body.data.token as string };
}

async function makeAgent(owner: { token: string; name: string }, scopes: string[]): Promise<string> {
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: `dmai${Date.now().toString(36).slice(-5)}`, owner: owner.name, scopes }) });
    assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(gaii + timestamp), Buffer.from(reg.body.data.private_key, 'base64'));
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: Buffer.from(sig).toString('base64') }) });
    assert(tok.status === 200, `agent token ${tok.status}`);
    return tok.body.data.token as string;
}

const LOAN = {
    label: 'Loan', store: 'mine', title: 'thing', personal: true, domains: [], why: 'Each person keeps their own loans.',
    fields: {
        thing: { type: 'text', label: 'Thing', required: true },
        due: { type: 'date', label: 'Due back' },
    } as Record<string, unknown>,
};
/** An app whose one component shows both fields and whose own code reads `due` on a line of its own. */
const pageOf = (file: string, kinds: unknown = { loan: LOAN }) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="aimeat-track" content="atelier"><meta name="aimeat-level" content="proto"><meta name="aimeat-register" content="custom:clean">
<meta name="aimeat-app" content="${file}"><meta name="aimeat-scopes" content="memory:read memory:write memory:delete"><title>Lent</title>
<script type="application/json" id="aimeat-model">${JSON.stringify({ app: 'lent-things', what: 'What was lent and to whom.', usedFor: 'Getting things back.', kinds })}</script>
</head><body><main id="list"></main>
<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-data.js"></script><script src="/v1/libs/aimeat-atelier.js"></script>
<script>
var model = AIMEAT.data.model();
AIMEAT.atelier.records({ target: '#list', from: model.loan, fields: { title: 'thing', end: 'due' } });
function late(l) { return l.due < model.today(); }
</script></body></html>`;
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');

console.log('\n=== AIMEAT app data model E2E ===\n');

let owner: Awaited<ReturnType<typeof setupOwner>>;
let stranger: Awaited<ReturnType<typeof setupOwner>>;
let ai: string;
const APP = 'lent-things.html';
const publish = (token: string, file: string, html: string, extra: Record<string, unknown> = {}) =>
    json('/v1/apps', { method: 'POST', headers: auth(token), body: JSON.stringify({ filename: file, mime_type: 'text/html', name: 'Lent things', description: 'What was lent.', content: b64(html), ...extra }) });
const mapOf = (file: string, token = owner.token) => json(`/v1/datamap/apps/${owner.name}/${file}`, { headers: auth(token) });
const writeDraft = (token: string, html: string) =>
    json(`/v1/apps/${owner.name}/${APP}/draft/write`, { method: 'POST', headers: auth(token), body: JSON.stringify({ content: html, mode: 'replace' }) });

await test('setup: an owner, the owner\'s AI with app:write alone, and a stranger', async () => {
    owner = await setupOwner('own');
    stranger = await setupOwner('str');
    ai = await makeAgent(owner, ['app:write']);
});

await test('FAILURE: a model that cannot be read is refused, says which part, and nothing is published', async () => {
    const r = await publish(owner.token, APP, pageOf(APP, { loan: { ...LOAN, fields: { thing: { type: 'string', label: 'Thing' } } } }));
    expectRefusal(r, 422, 'APP_MODEL_INVALID');
    assert(String(r.body.error.message).includes('fields.thing.type'), JSON.stringify(r.body.error));
    const got = await json(`/v1/apps/${owner.name}/${APP}?mode=inline`, { headers: auth(owner.token) });
    assert(got.status === 404, `the refused app must not exist, got ${got.status}`);
});

await test('a publish by the AI stores the owner\'s data map, made from the model', async () => {
    const r = await publish(ai, APP, pageOf(APP));
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.next_steps?.data_map_present === true, `the answer says the map is there: ${JSON.stringify(r.body.data.next_steps?.data_map)}`);
    const m = await mapOf(APP);
    assert(m.status === 200, `map ${m.status}`);
    const map = m.body.data.data_map;
    assert(map.what === 'What was lent and to whom.', `the map says what the model says: ${JSON.stringify(map).slice(0, 300)}`);
    assert(JSON.stringify(map.held).includes('lent-things.loan') && JSON.stringify(map.held).includes('owner-memory-private'), `each kind is a line with its key and place: ${JSON.stringify(map.held).slice(0, 300)}`);
});

await test('a renamed field in a draft answers the component and the line it reaches, and the live app stays', async () => {
    const same = await writeDraft(ai, pageOf(APP));
    assert(same.status === 200, `draft ${same.status}: ${JSON.stringify(same.body?.error)}`);
    assert(same.body.data.data_model?.changes.length === 0, `the same model changes nothing: ${JSON.stringify(same.body.data.data_model)}`);
    const r = await writeDraft(ai, pageOf(APP, { loan: { ...LOAN, fields: { thing: LOAN.fields.thing, back: { type: 'date', label: 'Back by', was: 'due' } } } }));
    const report = r.body.data.data_model;
    const change = report.changes.find((c: any) => c.change === 'renamed');
    assert(!!change, `the rename is named: ${JSON.stringify(report.changes)}`);
    assert(change.reaches.components.length === 1 && /^records, line \d+: .*end/.test(change.reaches.components[0]), `the component: ${JSON.stringify(change.reaches)}`);
    assert(change.reaches.code.some((l: any) => l.code.includes('l.due <')), `the line of the app's own code: ${JSON.stringify(change.reaches.code)}`);
    assert(report.problems.some((p: string) => p.includes('"due"')), `the place that no longer fits: ${JSON.stringify(report.problems)}`);
    const live = await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`);
    assert((await live.text()).includes('"due"'), 'the published app is unchanged');
});

await test('the structure page names each field and where it is shown', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/structure`, { headers: auth(owner.token) });
    assert(r.status === 200, `structure ${r.status}`);
    const loan = r.body.data.model.kinds.find((k: any) => k.name === 'loan');
    assert(loan.fields.find((f: any) => f.name === 'thing').shown_in[0].component === 'records', JSON.stringify(loan).slice(0, 300));
});

await test('FAILURE: a stranger reads neither the structure nor the draft, and writes no draft', async () => {
    const s = await json(`/v1/apps/${owner.name}/${APP}/structure`, { headers: auth(stranger.token) });
    expectRefusal(s, 403, 'FORBIDDEN');
    const w = await writeDraft(stranger.token, pageOf(APP));
    expectRefusal(w, 403, 'FORBIDDEN');
    assert(!JSON.stringify([s.body, w.body]).includes('data_model') && !JSON.stringify(s.body).includes('Back by'), 'the refusal carries nothing of the model');
});

await test('a map the owner wrote is kept at the next publish', async () => {
    const m = await mapOf(APP);
    const map = m.body.data.data_map;
    const mine = { ...map, usedFor: 'My own words.' };
    const put = await json(`/v1/datamap/apps/${owner.name}/${APP}`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify(mine) });
    assert(put.status === 200, `map write ${put.status}: ${JSON.stringify(put.body?.error)}`);
    await json(`/v1/apps/${owner.name}/${APP}/design-spec`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ markdown: '# Design spec: Lent things\n\n## Purpose\nOne person sees what they lent.\n' }) });
    const again = await publish(owner.token, APP, pageOf(APP), { roadmap: 'The same app once more.' });
    assert(again.status === 201, `second publish ${again.status}: ${JSON.stringify(again.body?.error)}`);
    const after = await mapOf(APP);
    assert(JSON.stringify(after.body.data).includes('My own words.'), 'the owner\'s own map stands');
});

await test('an app without a model publishes as before and gets no map of its own', async () => {
    const plain = 'plain-things.html';
    const r = await publish(owner.token, plain, pageOf(plain).replace(/<script type="application\/json" id="aimeat-model">.*?<\/script>\n/, '').replace('var model = AIMEAT.data.model();\n', ''));
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.data_model === undefined, 'nothing is said of a model');
    const m = await mapOf(plain);
    assert(!m.body.data?.data_map, `no map was made, got ${m.status}: ${JSON.stringify(m.body).slice(0, 300)}`);
});

await test('that app takes a model at its next publish, and the map with it', async () => {
    const plain = 'plain-things.html';
    await json(`/v1/apps/${owner.name}/${plain}/design-spec`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ markdown: '# Design spec: Plain things\n\n## Purpose\nOne person sees what they lent.\n' }) });
    const r = await publish(owner.token, plain, pageOf(plain), { roadmap: 'The app has a data model.' });
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const m = await mapOf(plain);
    assert(m.body.data?.data_map?.what === 'What was lent and to whom.', `the map came from the model: ${JSON.stringify(m.body).slice(0, 300)}`);
});

await test('FAILURE: the map of an app that is closed is not read by someone who may not open it', async () => {
    const plain = 'plain-things.html';
    const stored = () => json(`/v1/memory/${encodeURIComponent(owner.ghii)}/${encodeURIComponent('apps.plain-things.datamap')}`);
    const open = await stored();
    assert(open.status === 200, `the map of an open app is public, got ${open.status}`);
    const patched = await json(`/v1/apps/${plain}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ open_to: 'signed-in' }) });
    assert(patched.status === 200, `settings ${patched.status}: ${JSON.stringify(patched.body?.error)}`);
    const closed = await stored();
    expectRefusal(closed, 404, 'NOT_FOUND');
    assert(!JSON.stringify(closed.body).includes('What was lent'), 'the refusal says nothing of the map');
    const visitor = await json(`/v1/datamap/apps/${owner.name}/${plain}`);
    assert(visitor.status === 404, `a visitor may not open the app, got ${visitor.status}`);
    const member = await mapOf(plain, stranger.token);
    assert(member.body.data?.data_map?.what === 'What was lent and to whom.', `a signed-in person still reads it, got ${member.status}`);
});

finish();
