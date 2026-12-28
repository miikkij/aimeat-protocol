/**
 * @file e2e-app-data-model.ts
 * @description The data model an app declares in its page, from the first draft to a changed field:
 *   the publish makes the data map from it for a person and for their AI, a draft names the component
 *   and the line a changed field reaches, a model that cannot be read is refused before anything is
 *   written, a map the owner edited is kept, and a stranger reads neither the structure nor the draft.
 *   An app made with Atelier 2 that keeps data and has no model in use is refused from its first publish, for its
 *   owner, their AI and a builder of another account; an app of the first Atelier is never asked for one.
 * @usage pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-app-data-model
 * @version-history
 *   v1.2.0 — 2026-12-28 — The rule is of an app made with Atelier 2 alone; Atelier 2's library, specification and skill are served.
 *   v1.1.0 — 2026-12-27 — A new app without a model: the warning, the refusal, the reason and who reads it
 *     (wish-uusi-atelier-sovellus-tarvitsee-tietomallin-tai-kirjoitetun-).
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { callTool, openSession } from './helpers/mcp-session.js';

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
<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-data.js"></script><script src="/v1/libs/aimeat-atelier-2.js"></script>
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

// ── An app made with Atelier 2 that keeps data and declares no data model ──
// The first owner on the suite's fresh node is its operator. The runner pins the setting to warn.
const BOARD = 'board-things.html';
const WHY = 'The records belong to another service, and this page only sends one text to it.';
const setting = (value: string) => json('/v1/admin/config', { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ changes: [{ path: 'apps.owed_on_publish', value }] }) });
/** The same page with no model, and with the builder's reason when one is given. */
const bare = (file: string, reason?: string) => pageOf(file)
    .replace(/<script type="application\/json" id="aimeat-model">.*?<\/script>\n/, reason ? `<script type="application/json" id="aimeat-build-notes">${JSON.stringify({ no_model: reason })}</script>\n` : '')
    .replace('var model = AIMEAT.data.model();\n', '').replace(/AIMEAT\.atelier\.records.*\n/, '').replace(/function late.*\n/, '');
const structureOf = (file: string, token = owner.token) => json(`/v1/apps/${owner.name}/${file}/structure`, { headers: auth(token) });
const versionsOf = async (file: string) => ((await json(`/v1/apps/${owner.name}/${file}/versions`, { headers: auth(owner.token) })).body?.data?.versions ?? []).length as number;
const missingOf = (r: { body: any }) => (r.body?.error?.details?.missing ?? []) as string[];
const modelHint = (r: { body: any }) => (r.body?.data?.app_hints ?? []).find((h: any) => h.pitfall === 'data-model-missing');

await test('FAILURE: the first publish without a model is refused, whatever reason is written, and nothing is stored', async () => {
    const on = await setting('refuse');
    assert(on.status === 200, `the operator turns the gate on: ${on.status} ${JSON.stringify(on.body?.error)}`);
    for (const page of [bare(BOARD), bare(BOARD, WHY)]) {
        const r = await publish(ai, BOARD, page);
        expectRefusal(r, 422, 'APP_OWES_ITEMS');
        assert(missingOf(r).join() === 'data_model', `the model alone: ${JSON.stringify(missingOf(r))}`);
        assert(/aimeat-model/.test(r.body.error.message) && /not accepted/.test(r.body.error.message), `it says what to write: ${r.body.error.message.slice(0, 400)}`);
    }
    const session = await openSession(BASE, ai, 'e2e-dm-ai');
    const mcp = await callTool(session, 'aimeat_app_publish', { filename: BOARD, name: 'Board', description: 'What was lent.', content: bare(BOARD, WHY) });
    assert(mcp.isError && mcp.text.includes('is not published') && mcp.text.includes('aimeat-model'), `over MCP: ${mcp.text.slice(0, 300)}`);
    const none = await json(`/v1/apps/${owner.name}/${BOARD}/versions`, { headers: auth(owner.token) });
    assert(!(none.body?.data?.versions ?? []).length, 'no version was stored');
});

await test('with its model it is published, and an update that drops the model is refused, for a builder too', async () => {
    const r = await publish(ai, BOARD, pageOf(BOARD));
    assert(r.status === 201 && !modelHint(r), `expected 201, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const spec = await json(`/v1/apps/${owner.name}/${BOARD}/design-spec`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ markdown: '# Design spec: Board\n\n## Purpose\nOne person sees what they lent.\n' }) });
    assert(spec.status === 201, `spec ${spec.status}`);
    const mine = await publish(owner.token, BOARD, bare(BOARD, WHY), { roadmap: 'Second.' });
    expectRefusal(mine, 422, 'APP_OWES_ITEMS');
    assert(missingOf(mine).join() === 'data_model', `the model alone: ${JSON.stringify(missingOf(mine))}`);
    const grant = await json(`/v1/apps/${owner.name}/${BOARD}/dev-grants/${stranger.name}`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'publisher' }) });
    assert(grant.status === 200, `grant ${grant.status}: ${JSON.stringify(grant.body?.error)}`);
    const theirs = await publish(stranger.token, BOARD, bare(BOARD), { owner: owner.name, roadmap: 'Second.' });
    expectRefusal(theirs, 422, 'APP_OWES_ITEMS');
    assert(missingOf(theirs).join() === 'data_model', `the builder can write it, so the builder is asked: ${JSON.stringify(missingOf(theirs))}`);
    assert(await versionsOf(BOARD) === 1, 'no version was stored');
});

await test('an app of the first Atelier keeps data without a model, and nothing asks for one', async () => {
    const old = 'older-things.html';
    const page = bare(old).replace('aimeat-atelier-2.js', 'aimeat-atelier.js');
    const r = await publish(ai, old, page);
    assert(r.status === 201 && !modelHint(r), `it is published with no word of a model: ${r.status} ${JSON.stringify(r.body?.data?.app_hints ?? r.body?.error)}`);
    const again = await publish(ai, old, page, { roadmap: 'Second.' });
    assert(!missingOf(again).includes('data_model'), `nor is its update: ${JSON.stringify(missingOf(again))}`);
    const absent = (await structureOf(old)).body.data?.model_absent;
    assert(!absent || absent.update !== 'refused', `its page tells no refusal: ${JSON.stringify(absent)}`);
});

await test('where the node only warns, the app is published and its structure says what is missing', async () => {
    assert((await setting('warn')).status === 200, 'the setting is written');
    const r = await publish(stranger.token, BOARD, bare(BOARD, WHY), { owner: owner.name, roadmap: 'Drops its model.' });
    assert(r.status === 201 && /declares no data model/.test(modelHint(r)?.message ?? ''), `the warning: ${r.status} ${JSON.stringify(r.body?.data?.app_hints)}`);
    assert((await setting('refuse')).status === 200, 'the setting is written back');
    const s = await structureOf(BOARD);
    const absent = s.body.data?.model_absent;
    assert(s.body.data?.model === null && absent?.reason === WHY && absent.update === 'refused' && absent.unused === false, `the structure: ${JSON.stringify(absent)}`);
    const shown = await json(`/v1/apps/${owner.name}/${BOARD}/versions`, {});
    assert(!JSON.stringify(shown.body).includes('dataModelOwed'), 'a visitor is not told whether the app is held to the rule');
});

await test('FAILURE: somebody with no part in the app reads neither the reason nor the state', async () => {
    const carol = await setupOwner('car');
    const s = await structureOf(BOARD, carol.token);
    expectRefusal(s, 403, 'FORBIDDEN');
    assert(!JSON.stringify(s.body).includes('another service'), 'the refusal carries nothing of the reason');
});

await test('an app that takes a model instead is not asked again, and one that keeps no data never is', async () => {
    const withModel = await publish(ai, BOARD, pageOf(BOARD), { roadmap: 'It has a data model.' });
    assert(withModel.status === 201 && !modelHint(withModel), `with a model: ${withModel.status} ${JSON.stringify(withModel.body?.error)}`);
    assert((await structureOf(BOARD)).body.data.model_absent === null, 'nothing is absent');
    const reads = 'reads-things.html';
    const quiet = await publish(ai, reads, bare(reads).replace('memory:read memory:write memory:delete', 'memory:read'));
    assert(quiet.status === 201 && !modelHint(quiet), `a page that only reads: ${quiet.status} ${JSON.stringify(quiet.body?.data?.app_hints)}`);
    assert((await structureOf(reads)).body.data.model_absent === null && await versionsOf(reads) === 1, 'it is published, and its structure says nothing of a model');
    const off = await setting('warn');
    assert(off.status === 200, 'the setting is written');
    const now = await json('/v1/admin/config', { headers: auth(owner.token) });
    assert(now.body.data.schema['apps.owed_on_publish'].value === 'warn', 'the setting reads back as warn');
});

await test('GET /v1/libs/aimeat-atelier-2.js — the second Atelier has its own library, stylesheet and catalogue row', async () => {
    const [two, one, css, cat] = await Promise.all([
        fetch(`${BASE}/v1/libs/aimeat-atelier-2.js`), fetch(`${BASE}/v1/libs/aimeat-atelier.js`), fetch(`${BASE}/lib/aimeat-atelier-2.css`), fetch(`${BASE}/v1/libs`)]);
    assert(two.ok && css.ok, `served: ${two.status} and ${css.status}`);
    const [src, first] = [await two.text(), await one.text()];
    for (const name of ['modelApp', 'projectsPage', 'aiPage', 'eventsOf', 'records']) assert(new RegExp(`function ${name}\\d*\\(`).test(src), `the second one has ${name}()`);
    // A published app that calls the first form of modelApp() from the first library goes on working.
    assert(/function modelApp\d*\(/.test(first) && !/function projectsPage\d*\(/.test(first), 'the first one keeps modelApp() for the apps that call it, and has none of what is new');
    const row = ((await cat.json() as any).libraries ?? []).find((l: any) => l.name === 'aimeat-atelier-2');
    assert(row?.include?.includes('/lib/aimeat-atelier-2.css') && row.requires?.includes('aimeat-data'), `the catalogue row: ${JSON.stringify(row)?.slice(0, 300)}`);
});

await test('the Atelier 2 specification and its skill are public, and every section the list names is served', async () => {
    const start = await fetch(BASE + '/v1/prompts/build-app-atelier-2?format=txt');
    const text = await start.text();
    assert(start.status === 200 && text.includes('modelApp') && text.length < 20_000, `one short text: ${start.status}, ${text.length} characters`);
    const list = (await (await fetch(BASE + '/v1/prompts/build-app-atelier-2/sections')).json() as any).data;
    assert(String(list.spec_token).startsWith('atelier2-'), `its own token: ${list.spec_token}`);
    for (const s of list.sections) assert((await fetch(`${BASE}/v1/prompts/build-app-atelier-2/sections/${s.id}`)).status === 200, `section ${s.id} is not served`);
    assert((await fetch(BASE + '/v1/prompts/build-app-atelier-2/sections/no-such')).status === 404, 'an unknown section is a 404');
    const skill = await fetch(BASE + '/.well-known/agent-skills/aimeat-app-builder-atelier-2/SKILL.md');
    assert(skill.status === 200 && (await skill.text()).includes('build-app-atelier-2'), `the skill: ${skill.status}`);
});

finish();
