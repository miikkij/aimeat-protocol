/**
 * @file test/e2e-cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for Cultivar, the registry of parts harvested from apps that settled in real use
 *   (routes/cultivar/cultivar.ts, services/cultivar/, the dependency map's 'part' edges and the
 *   publish answer). The part is a real one: a ZIP reader in two versions, with its 24 promises
 *   (test/fixtures/cultivar/).
 *   - an offer with half a card is refused and stores nothing; a whole one stores version 1 under
 *     the name its text gives it, and a second text becomes version 2 beside it;
 *   - THE NODE COMPUTES what a version keeps: version 2 keeps all 13 promises of version 1, and
 *     version 1 fails 10 of version 2's 24. On a node with no browser the answer says the promises
 *     did not run, in words, and never that they passed;
 *   - a part of reach "own" is a missing part to another owner; its name is still taken;
 *   - a situation in plain words finds the part, and one for something else does not;
 *   - taking a version answers the text between its two marks, and with `from` what the newer
 *     version keeps of the one the app holds;
 *   - an app that holds version 1 between the marks: the publish answer and the app's page say
 *     which version, "as taken", and that a newer one is offered; a changed line without a reason
 *     is said in the publish answer and refuses nothing; with a reason the page shows the reason;
 *   - the changed copy is held to the promises of the version it took, and the one it breaks is named;
 *   - another owner reads neither the app's parts nor changes the part; an agent without
 *     memory:write offers nothing; nobody signed in reaches any route; the token anonymous mode
 *     mints is refused;
 *   - a part for the whole node waits for the operator, who offers it; only then another owner
 *     reads and takes it; its offerer may not offer it to the node themselves;
 *   - the operator's health view lists the part, the app that holds it and the app behind the
 *     urgent version; an owner who is not the operator is refused it, and the node-wide queue;
 *   - two apps that marked one job in their own code (`cultivar:wrote`) light each other's sign;
 *     the search offers the job's name to a builder who can see it, and to nobody else; a copy that
 *     carries the first app's sentence is no pair with it; the sign ends with the other app;
 *   - a promise the node's machine cannot judge counts neither as kept nor as broken;
 *   - a part an app holds is not removed, only retired; once the app is gone it is removed whole;
 *   - the seven MCP tools answer what the routes answer.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cultivar
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, assert, expectRefusal, finish, json, skip, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { openSession, callTool } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const fx = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cultivar');
const V1 = fs.readFileSync(path.join(fx, 'zip-read.v1.part.txt'), 'utf8');
const V2 = fs.readFileSync(path.join(fx, 'zip-read.v2.part.txt'), 'utf8');
const SCRIPT = fs.readFileSync(path.join(fx, 'zip-read.promises.txt'), 'utf8');
const FIXTURES = JSON.parse(fs.readFileSync(path.join(fx, 'zip-read.fixtures.json'), 'utf8')) as Record<string, string>;
const H1 = '968b68544a2f';
const H2 = 'e8da9eadd86d';
const stamp = Date.now().toString(36).slice(-6);
const PART = `zip-read-${stamp}`;
const APP = `zippeek${stamp}.html`;

const card = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  job: 'Lists the files inside a ZIP archive that is already in memory, and gives one file\'s bytes',
  use: 'general',
  use_when: 'A person opens or attaches a ZIP and the app shows what is in it, reads documents out of it, or checks its files',
  not_when: 'The archive is larger than fits in memory, is encrypted, or was written as ZIP64',
  entry_points: ['zipEntries(bytes) gives a list of { name, method, csize, usize, lho }, or null', 'zipRead(bytes, entry, { max }?) gives a promise of the file\'s bytes'],
  needs: ['DataView, TextDecoder, DecompressionStream("deflate-raw"), Blob'],
  origin: { note: 'A document reader app, the block from ZIP_MAGIC_EOCD to the end of zipRead, taken as it stood' },
  ...extra,
});

/** A page that holds the part between its two marks, the way a builder pastes it. */
const page = (code: string, reason = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Zip peek</title></head><body><h1>Zip peek</h1><input type="file" id="f"><p id="out"></p>
<script>
  /* cultivar:begin ${PART} ${H1} */
${reason ? `  /* cultivar:changed ${reason} */\n` : ''}${code.split('\n').map((l) => `  ${l}`).join('\n')}
  /* cultivar:end ${PART} */
  document.getElementById('f').addEventListener('change', async function (e) {
    var list = zipEntries(new Uint8Array(await e.target.files[0].arrayBuffer())) || [];
    document.getElementById('out').textContent = list.map(function (x) { return x.name; }).join(', ');
  });
</script></body></html>`;
const CHANGED = V1.replace('if (eocd < 0) return null;', 'if (eocd < 0) return [];');
const REASON = 'This app shows an empty list for a file that is not a ZIP, so zipEntries answers [] there.';

(async () => {
  console.log('\n── Cultivar: parts harvested from settled apps, copied between two marks ──');
  const operator = await setupOperator(BASE, ADMIN_PW, `cultop${stamp}`);
  const alice = await registerOwner(BASE, `culta${stamp}`);
  const bob = await registerOwner(BASE, `cultb${stamp}`);
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const get = (p: string, token = alice.token) => json(p, { headers: as(token) });
  const post = (p: string, body: unknown, token = alice.token) => json(p, { method: 'POST', headers: as(token), body: JSON.stringify(body) });
  const del = (p: string, token = alice.token) => json(p, { method: 'DELETE', headers: as(token) });
  const publish = (html: string, roadmap: string) => post('/v1/apps', { filename: APP, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Zip peek', description: 'Shows what is inside a ZIP.', roadmap });
  const partAt = `/v1/cultivar/parts/${PART}`;
  /** Whether this node could run the promises: a browser on the machine, and a free slot. */
  let ran = false;
  // A test of what the node computed is skipped, and counted as skipped, on a machine with no browser.
  const needsRun = (): void => { if (!ran) skip('this node has no headless browser, so the promises did not run'); };
  const needsNoRun = (): void => { if (ran) skip('this node has a browser and ran the promises'); };

  await test('an offer with half a card is refused, and nothing is stored', async () => {
    const r = await post('/v1/cultivar/parts', { part: { name: PART, job: 'Reads a ZIP' }, text: V1 });
    expectRefusal(r, 422, 'CARD_INCOMPLETE');
    assert(String(r.body?.error?.message).includes('part.not_when'), `the missing fields are named: ${r.body?.error?.message}`);
    expectRefusal(await post('/v1/cultivar/parts', { part: card(PART, { libs: ['https://example.com/x.js'] }), text: V1 }), 422, 'LIB_NOT_SERVED');
    expectRefusal(await post('/v1/cultivar/parts', { part: card(PART), text: V1, surprise: true }), 400);
    assert((await get(partAt)).status === 404, 'a refused offer leaves no part');
  });

  await test('the first offer stores version 1 under the name its text gives it, and the node runs its promises', async () => {
    const r = await post('/v1/cultivar/parts', { part: card(PART), text: V1, what: 'The origin app\'s code as it stood', promises: { script: SCRIPT, fixtures: FIXTURES } });
    assert(r.status === 201 && r.body.data.version.hash === H1 && r.body.data.version.version === 1 && r.body.data.new_version === true, `offer: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    assert(r.body.data.reach === 'own' && r.body.data.status === 'offered', `own reach is offered to its owner at once: ${JSON.stringify(r.body.data)}`);
    const g = await get(partAt);
    const p = g.body.data.part.versions[0].promises;
    assert(p.standing !== 'failed', `the promises did not fail: ${JSON.stringify(p)}`);
    ran = p.standing === 'held';
    console.log(ran ? '    (this node has a browser: the promises ran)' : `    (the promises did not run on this node: ${String(p.not_run ?? '').slice(0, 120)})`);
  });

  await test('with a browser on the node: version 1 keeps its 13 promises, and the part is "tried"', async () => {
    needsRun();
    const part = (await get(partAt)).body.data.part;
    assert(part.versions[0].promises.own.passed === 13 && part.versions[0].promises.own.of === 13 && part.stage === 'tried', `13 of 13, tried: ${JSON.stringify(part.versions[0].promises)}, stage ${part.stage}`);
  });

  await test('with no browser on the node: the card says in words why the promises did not run, and claims nothing', async () => {
    needsNoRun();
    const part = (await get(partAt)).body.data.part;
    assert(String(part.versions[0].promises.not_run ?? '').length > 20 && part.stage === 'read', `the reason, and stage "read": ${JSON.stringify(part.versions[0].promises)}, stage ${part.stage}`);
    assert(!/keeps all/.test(part.computed.join(' ')), `nothing is claimed for a run that did not happen: ${JSON.stringify(part.computed)}`);
  });

  await test('a second text is version 2 beside version 1; the same text again is no new version', async () => {
    const r = await post('/v1/cultivar/parts', { part: { name: PART }, text: V2, what: 'Keeps all 13 promises and adds 11', urgent: 'Version 1 ends in a program error on a damaged archive.' });
    assert(r.status === 200 && r.body.data.version.hash === H2 && r.body.data.version.version === 2 && r.body.data.new_version === true, `offer v2: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const again = await post('/v1/cultivar/parts', { part: { name: PART }, text: `\r\n${V2.split('\n').map((l) => (l ? `    ${l}  ` : l)).join('\r\n')}\r\n`, run: false });
    assert(again.status === 200 && again.body.data.version.hash === H2 && again.body.data.new_version === false, `the same text, indented and with other line ends, is the same version: ${JSON.stringify(again.body?.data)}`);
    const g = await get(partAt);
    assert(g.body.data.part.versions.length === 2 && g.body.data.part.versions[0].hash === H1, `both versions stay: ${JSON.stringify(g.body.data.part.versions.map((v: any) => v.hash))}`);
  });

  await test('the node computes that version 2 keeps all 13 promises of version 1, and that version 1 fails 10 of version 2\'s 24', async () => {
    needsRun();
    const g = await get(partAt);
    const [v1, v2] = g.body.data.part.versions;
    const said = g.body.data.part.computed.join(' ');
    assert(v2.promises.own.passed === 24 && v2.promises.own.of === 24, `version 2 keeps its 24: ${JSON.stringify(v2.promises)}`);
    assert(v1.promises.held_to_newest.passed === 14 && v1.promises.held_to_newest.of === 24, `version 1 held to version 2's promises: ${JSON.stringify(v1.promises)}`);
    assert(said.includes('Version 2 keeps all 13 promises of version 1') && said.includes('Version 1 fails 10 of the 24 promises'), `said in sentences: ${said}`);
    assert(g.body.data.part.promises.count === 24 && g.body.data.part.take.hash === H2, `24 promises, and version 2 is the one to take: ${JSON.stringify(g.body.data.part.take)}`);
    const up = await get(`${partAt}/take?from=${H1}`);
    assert(up.body.data.update.keeps.passed === 13 && up.body.data.update.keeps.of === 13, `an app on version 1 is told the update keeps its 13: ${JSON.stringify(up.body.data.update.keeps)}`);
    const health = await get('/v1/admin/cultivar', operator.token);
    const row = health.body.data.parts.find((x: any) => x.name === PART);
    assert(row.promises.passed === 24 && row.promises.of === 24, `the operator's view says the same: ${JSON.stringify(row.promises)}`);
  });

  await test('a part of reach "own" is a missing part to another owner, and its name is still taken', async () => {
    assert((await get(partAt, bob.token)).status === 404, 'another owner reads no card');
    assert((await get(`${partAt}/take`, bob.token)).status === 404, 'and takes no version');
    const list = await get('/v1/cultivar/parts', bob.token);
    assert(list.status === 200 && !list.body.data.parts.some((p: any) => p.name === PART), 'and does not see it listed');
    expectRefusal(await post('/v1/cultivar/parts', { part: card(PART), text: V1 }, bob.token), 409, 'NAME_TAKEN');
  });

  await test('a situation in plain words finds the part; one for something else does not', async () => {
    const hit = await get(`/v1/cultivar/parts?situation=${encodeURIComponent('read the files inside a ZIP a person attached')}`);
    const row = hit.body.data.parts.find((p: any) => p.name === PART);
    assert(hit.status === 200 && row && row.not_when && row.take.hash === H2, `found, with its "do not use when": ${JSON.stringify(hit.body?.data).slice(0, 300)}`);
    const miss = await get(`/v1/cultivar/parts?situation=${encodeURIComponent('show a sales result to an audience with force')}`);
    assert(miss.status === 200 && !miss.body.data.parts.some((p: any) => p.name === PART), `not found for another situation: ${JSON.stringify(miss.body?.data.parts.map((p: any) => p.name))}`);
    assert((await get('/v1/cultivar/parts?use=showpiece')).body.data.parts.every((p: any) => p.name !== PART), 'the kind of use filters');
    expectRefusal(await get('/v1/cultivar/parts?use=everything'), 400, 'UNKNOWN_USE');
  });

  await test('taking a version answers the text between its two marks, and with `from` what the newer one keeps', async () => {
    const one = await get(`${partAt}/take?version=1`);
    assert(one.status === 200 && one.body.data.copy.startsWith(`/* cultivar:begin ${PART} ${H1} */`) && one.body.data.copy.endsWith(`/* cultivar:end ${PART} */`), `the copy stands between its marks: ${String(one.body?.data?.copy).slice(0, 80)}`);
    assert(one.body.data.newest === false && typeof one.body.data.not_when === 'string', 'it says it is not the newest, and when not to use the part');
    const up = await get(`${partAt}/take?from=${H1}`);
    assert(up.status === 200 && up.body.data.version.hash === H2 && up.body.data.update.from.version === 1 && up.body.data.update.urgent[0].version === 2, `the update: ${JSON.stringify(up.body?.data?.update)}`);
    expectRefusal(await get(`${partAt}/take?version=9`), 404, 'VERSION_NOT_FOUND');
  });

  await test('an app that holds version 1 between the marks: the publish answer and its page say version 1, as taken, and that a newer one is offered', async () => {
    const p = await publish(page(V1), 'First version.');
    assert(p.status === 201, `publish: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const step = p.body.data.next_steps?.cultivar;
    assert(step?.holds?.[0]?.part === PART && step.holds[0].state === 'as-taken' && step.holds[0].update?.version === 2, `the publish answer: ${JSON.stringify(step)}`);
    assert(step.notes.some((n: string) => n.includes('version 2 is offered') && n.includes('marked urgent')), `the offered update is said: ${JSON.stringify(step.notes)}`);
    const a = await get(`/v1/cultivar/apps/${alice.name}/${APP}`);
    const row = a.body.data.holds[0];
    assert(a.status === 200 && row.part === PART && row.taken.version === 1 && row.state === 'as-taken' && row.update.version === 2 && row.why === null, `the app's parts: ${JSON.stringify(a.body?.data ?? a.body?.error)}`);
    assert(a.body.data.sign.state === 'growing', `a new app is growing: ${JSON.stringify(a.body.data.sign)}`);
    const own = await get(`/v1/cultivar/apps/-/${APP.replace(/\.html$/, '')}`);
    assert(own.status === 200 && own.body.data.holds.length === 1, 'the app is also found by its name without .html, under the caller\'s own account');
    const card1 = await get(partAt);
    assert(card1.body.data.part.held_by.apps === 1 && card1.body.data.part.versions[0].held_by_apps === 1, `the card counts the app: ${JSON.stringify(card1.body.data.part.held_by)}`);
  });

  await test('a line of the copy changed without a reason is said in the publish answer, and the publish goes through', async () => {
    const p = await publish(page(CHANGED), 'A file that is not a ZIP shows an empty list.');
    assert(p.status === 201, `the publish is not refused: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const step = p.body.data.next_steps.cultivar;
    assert(step.holds[0].state === 'changed-without-reason', `the state: ${JSON.stringify(step.holds[0])}`);
    assert(step.notes.some((n: string) => n.includes('gives no reason') && n.includes('cultivar:changed')), `the note says what to add: ${JSON.stringify(step.notes)}`);
    assert((await get(partAt)).body.data.part.held_by.changed_without_a_reason === 1, 'and the card counts it');
  });

  await test('with a reason the app\'s page shows the reason', async () => {
    const p = await publish(page(CHANGED, REASON), 'The changed copy says why.');
    assert(p.status === 201 && p.body.data.next_steps.cultivar.holds[0].state === 'changed', `publish: ${p.status} ${JSON.stringify(p.body?.data?.next_steps?.cultivar ?? p.body?.error)}`);
    assert(!p.body.data.next_steps.cultivar.notes.some((n: string) => n.includes('gives no reason')), 'no note about a missing reason');
    const a = await get(`/v1/cultivar/apps/${alice.name}/${APP}`);
    assert(a.body.data.holds[0].state === 'changed' && a.body.data.holds[0].why === REASON && a.body.data.holds[0].taken.hash === H1, `the reason: ${JSON.stringify(a.body.data.holds[0])}`);
    const c = (await get(partAt)).body.data.part.held_by;
    assert(c.changed_with_a_reason === 1 && c.changed_without_a_reason === 0, `the card: ${JSON.stringify(c)}`);
  });

  await test('the changed copy is held to the promises of the version it took, and the one it breaks is named', async () => {
    needsRun();
    const t = await post(`${partAt}/try`, { text: CHANGED, taken: H1 });
    assert(t.status === 200, `try: ${t.status} ${JSON.stringify(t.body?.error)}`);
    const d = t.body.data;
    assert(d.ran === true && d.promises.passed === 12 && d.promises.of === 13 && d.failed[0].name === 'bytes that are not a ZIP give null', `12 of 13, and the broken one is named: ${JSON.stringify(d).slice(0, 500)}`);
    assert(d.added_later.of === 11, `the 11 later promises are counted apart: ${JSON.stringify(d.added_later)}`);
    const whole = await post(`${partAt}/try`, { text: V2 });
    assert(whole.body.data.promises.passed === 24 && whole.body.data.text.version === 2, `version 2 held to every promise: ${JSON.stringify(whole.body.data).slice(0, 300)}`);
    expectRefusal(await post(`${partAt}/try`, { text: '   \n  ' }), 422, 'TEXT_EMPTY');
  });

  await test('the page the promises run on reaches no address: not the node\'s own routes, not an outside one', async () => {
    needsRun();
    // The promise script is the part author's, and `try` runs it on another account's text. So the
    // page must have nowhere to send that text. This script tries three ways and says what happened.
    const node = `http://127.0.0.1:${new URL(BASE).port}`;
    const probe = `promise(1, 'probe', async function () {
      function load(src) { return new Promise(function (done) { var s = document.createElement('script'); s.onload = function () { done('loaded'); }; s.onerror = function () { done('refused'); }; s.src = src; document.head.appendChild(s); }); }
      // A script this node really serves, which this part's card does not name under libs.
      var out = [await load('${node}/lib/three.min.js?leak=1'), await load('https://example.com/leak.js')];
      try { await fetch('${node}/v1/build'); out.push('fetched'); } catch (e) { out.push('refused'); }
      out.push(typeof probeTarget === 'function' ? 'part-loaded' : 'part-missing');
      throw new Error(out.join(','));
    });`;
    const name = `probe-${stamp}`;
    const o = await post('/v1/cultivar/parts', { part: card(name), text: 'function probeTarget() { return 1; }', promises: { script: probe } });
    assert(o.status === 201, `offer: ${o.status} ${JSON.stringify(o.body?.error)}`);
    const t = await post(`/v1/cultivar/parts/${name}/try`, { text: 'function probeTarget() { return 2; }' });
    assert(t.status === 200 && t.body.data.ran === true && t.body.data.failed[0].note === 'refused,refused,refused,part-loaded', `every request was refused, and the part itself loaded: ${JSON.stringify(t.body?.data ?? t.body?.error).slice(0, 400)}`);
    assert((await del(`/v1/cultivar/parts/${name}`)).status === 200, 'cleaned up');
  });

  await test('another owner reads neither the app\'s parts nor the queue of the node, and changes nothing about the part', async () => {
    const theirs = await get(`/v1/cultivar/apps/${alice.name}/${APP}`, bob.token);
    assert(theirs.status === 404, `another owner's app answers like a missing one: ${theirs.status}`);
    const st = await post(`${partAt}/status`, { status: 'retired' }, bob.token);
    assert(st.status === 404, `status by another owner: ${st.status}`);
    assert((await del(partAt, bob.token)).status === 404, 'remove by another owner');
    assert((await post(`${partAt}/try`, { text: V1 }, bob.token)).status === 404, 'try by another owner');
    const q = await get('/v1/cultivar/queue?node=true', bob.token);
    assert(q.status === 403 && q.body?.error?.code === 'OPERATOR_ONLY', `the node-wide queue: ${q.status} ${JSON.stringify(q.body?.error)}`);
    const health = await get('/v1/admin/cultivar', bob.token);
    assert(health.status === 403, `the registry's health is the operator's: ${health.status}`);
  });

  await test('nobody signed in reaches any route', async () => {
    const body = JSON.stringify({ part: card(`anon-${stamp}`), text: V1 });
    assert((await json('/v1/cultivar/parts')).status === 401, 'list');
    assert((await json('/v1/cultivar/parts', { method: 'POST', body })).status === 401, 'offer');
    assert((await json(`/v1/cultivar/parts/${PART}`)).status === 401, 'card');
    assert((await json(`/v1/cultivar/parts/${PART}`, { method: 'DELETE' })).status === 401, 'remove');
    assert((await json(`/v1/cultivar/parts/${PART}/take`)).status === 401, 'take');
    assert((await json(`/v1/cultivar/parts/${PART}/status`, { method: 'POST', body: JSON.stringify({ status: 'retired' }) })).status === 401, 'status');
    assert((await json(`/v1/cultivar/parts/${PART}/try`, { method: 'POST', body: JSON.stringify({ text: V1 }) })).status === 401, 'try');
    assert((await json(`/v1/cultivar/apps/${alice.name}/${APP}`)).status === 401, 'app');
    assert((await json('/v1/cultivar/queue')).status === 401, 'queue');
    assert((await json('/v1/admin/cultivar')).status === 401, 'health');
  });

  await test('the token anonymous mode mints reads and offers nothing', async () => {
    const minted = await json('/v1/auth/anonymous', { method: 'POST' });
    if (minted.status !== 200) { console.log(`    (anonymous mode is off on this node: ${minted.status}; nothing to mint)`); return; }
    const h = { Authorization: `Bearer ${minted.body.data.token}` };
    const r = await json('/v1/cultivar/parts', { headers: h });
    assert(r.status === 403, `list with the minted token: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const o = await json('/v1/cultivar/parts', { method: 'POST', headers: h, body: JSON.stringify({ part: card(`anon-${stamp}`), text: V1 }) });
    assert(o.status === 403, `offer with the minted token: ${o.status} ${JSON.stringify(o.body?.error)}`);
  });

  await test('over MCP an agent of the owner finds the part, reads it, takes it, reads the app\'s copies and tries a text', async () => {
    const bot = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'cultbot', scopes: ['memory:read', 'memory:write', 'app:read'] });
    const s = await openSession(BASE, bot.token, 'cultivar');
    const found = await callTool(s, 'aimeat_cultivar_search', { situation: 'read the files inside a ZIP a person attached' });
    assert(!found.isError && found.data.parts.some((p: any) => p.name === PART), `search: ${found.text.slice(0, 300)}`);
    const got = await callTool(s, 'aimeat_cultivar_get', { part: PART });
    assert(!got.isError && got.data.part.versions.length === 2, `get: ${got.text.slice(0, 300)}`);
    const took = await callTool(s, 'aimeat_cultivar_take', { part: PART, from: H1 });
    assert(!took.isError && took.data.version.hash === H2 && took.data.copy.includes(`cultivar:begin ${PART} ${H2}`), `take: ${took.text.slice(0, 300)}`);
    const copies = await callTool(s, 'aimeat_cultivar_copies', { app: APP });
    assert(!copies.isError && copies.data.holds[0].why === REASON, `copies: ${copies.text.slice(0, 300)}`);
    const tried = await callTool(s, 'aimeat_cultivar_try', { part: PART, text: V2 });
    assert(!tried.isError && typeof tried.data.ran === 'boolean' && tried.data.part === PART, `try: ${tried.text.slice(0, 300)}`);
    const queue = await callTool(s, 'aimeat_cultivar_search', { view: 'queue' });
    assert(!queue.isError && queue.data.scope === 'own' && queue.data.behind_urgent.some((b: any) => b.part === PART && b.holds.version === 1), `the queue names the copy behind the urgent version: ${queue.text.slice(0, 400)}`);
    const health = await callTool(s, 'aimeat_cultivar_search', { view: 'health' });
    assert(health.isError && health.text.startsWith('OPERATOR_ONLY'), `the health view is refused to an agent of an owner who is not the operator: ${health.text.slice(0, 200)}`);
    const missing = await callTool(s, 'aimeat_cultivar_get', { part: `no-such-${stamp}` });
    assert(missing.isError && missing.text.startsWith('NOT_FOUND'), `a missing part: ${missing.text.slice(0, 200)}`);
  });

  await test('an agent without memory:write offers nothing and changes no status', async () => {
    const reader = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'cultreader', scopes: ['memory:read'] });
    const r = await json('/v1/cultivar/parts', { method: 'POST', headers: as(reader.token), body: JSON.stringify({ part: { name: PART }, what: 'x' }) });
    assert(r.status === 403, `offer without memory:write: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const st = await json(`/v1/cultivar/parts/${PART}/status`, { method: 'POST', headers: as(reader.token), body: JSON.stringify({ status: 'retired' }) });
    assert(st.status === 403, `status without memory:write: ${st.status}`);
    const rm = await json(`/v1/cultivar/parts/${PART}`, { method: 'DELETE', headers: as(reader.token) });
    assert(rm.status === 403, `remove without memory:write: ${rm.status}`);
    const s = await openSession(BASE, reader.token, 'cultivar-reader');
    const offer = await callTool(s, 'aimeat_cultivar_offer', { part: { name: PART }, what: 'x' });
    assert(offer.isError, `the offer tool is refused over MCP: ${offer.text.slice(0, 200)}`);
    const status = await callTool(s, 'aimeat_cultivar_status', { part: PART, status: 'retired' });
    assert(status.isError, `the status tool is refused over MCP: ${status.text.slice(0, 200)}`);
    assert((await get(partAt)).body.data.part.status === 'offered', 'and the part is as it was');
  });

  await test('a part for the whole node waits for the operator; its offerer may not offer it to the node themselves', async () => {
    const wide = await post('/v1/cultivar/parts', { part: { name: PART, reach: 'node' }, run: false });
    assert(wide.status === 200 && wide.body.data.reach === 'node' && wide.body.data.status === 'proposed', `widening the reach asks the operator: ${JSON.stringify(wide.body?.data ?? wide.body?.error)}`);
    assert((await get(partAt, bob.token)).status === 404, 'a proposed part is still missing to others');
    const self = await post(`${partAt}/status`, { status: 'offered' });
    assert(self.status === 403 && self.body?.error?.code === 'OPERATOR_OFFERS', `the offerer cannot offer to the node: ${self.status} ${JSON.stringify(self.body?.error)}`);
    const offered = await post(`${partAt}/status`, { status: 'offered' }, operator.token);
    assert(offered.status === 200 && offered.body.data.status === 'offered' && offered.body.data.previous === 'proposed', `the operator offers it: ${JSON.stringify(offered.body?.data ?? offered.body?.error)}`);
    const theirs = await get(partAt, bob.token);
    assert(theirs.status === 200 && theirs.body.data.part.stage === 'offered', `now another owner reads it: ${theirs.status}`);
    const taken = await get(`${partAt}/take`, bob.token);
    assert(taken.status === 200 && taken.body.data.version.hash === H2, `and takes the version to take: ${JSON.stringify(taken.body?.data?.version)}`);
    const urgent = await post(`${partAt}/status`, { urgent: { version: 2, why: '' } }, bob.token);
    assert(urgent.status === 403 && urgent.body?.error?.code === 'NOT_ALLOWED', `a reader marks nothing urgent: ${urgent.status} ${JSON.stringify(urgent.body?.error)}`);
  });

  await test('the operator\'s health view lists the part, the app that holds it and the app behind the urgent version', async () => {
    const h = await get('/v1/admin/cultivar', operator.token);
    assert(h.status === 200, `health: ${h.status} ${JSON.stringify(h.body?.error)}`);
    const row = h.body.data.parts.find((p: any) => p.name === PART);
    assert(row && row.held_by.apps === 1 && row.versions_in_use[0].version === 1 && row.versions_in_use[0].apps === 1, `the part's row: ${JSON.stringify(row)}`);
    assert(row.has_promises === true, `the row says the part has promises, whether or not they ran: ${JSON.stringify(row)}`);
    assert(h.body.data.behind_urgent.some((b: any) => b.app === `${alice.name}/${APP}` && b.part === PART && b.urgent.version === 2), `behind the urgent version: ${JSON.stringify(h.body.data.behind_urgent)}`);
    assert(Array.isArray(h.body.data.queue) && Array.isArray(h.body.data.same_job), 'the queue and the pairs are lists');
    const q = await get('/v1/cultivar/queue?node=true', operator.token);
    assert(q.status === 200 && q.body.data.scope === 'node', `the operator reads the node's queue: ${q.status}`);
    // The same two lists through the parts route, which is how the search tool reaches them.
    const viaView = await get('/v1/cultivar/parts?view=health', operator.token);
    assert(viaView.status === 200 && viaView.body.data.parts.some((p: any) => p.name === PART), `view=health for the operator: ${viaView.status}`);
    const own = await get('/v1/cultivar/parts?view=queue');
    assert(own.status === 200 && own.body.data.scope === 'own', `view=queue is the caller's own: ${own.status}`);
    const refused = await get('/v1/cultivar/parts?view=health', bob.token);
    assert(refused.status === 403 && refused.body?.error?.code === 'OPERATOR_ONLY', `view=health for another owner: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    expectRefusal(await get('/v1/cultivar/parts?view=everything'), 400, 'UNKNOWN_VIEW');
  });

  await test('a promise the node\'s machine cannot judge counts neither as kept nor as broken, and the card names it', async () => {
    needsRun();
    const name = `judge-${stamp}`;
    const script = `promise(1, 'adds two numbers', function () { assert.equal(addTwo(2, 3), 5); });
promise(1, 'answers within one frame', function () { cannotJudge('this machine has no graphics card'); });`;
    const offered = await post('/v1/cultivar/parts', {
      part: card(name, { job: 'Adds two numbers', use_when: 'An app adds two numbers a person typed', not_when: 'The numbers are money', entry_points: ['addTwo(a, b) gives the sum'], needs: ['Nothing'] }),
      text: 'function addTwo(a, b) { return a + b; }\n', promises: { script },
    });
    assert(offered.status === 201, `offered: ${offered.status} ${JSON.stringify(offered.body?.error)}`);
    const part = (await get(`/v1/cultivar/parts/${name}`)).body.data.part;
    const own = part.versions[0].promises.own;
    assert(own.passed === 1 && own.of === 1, `one promise judged, and kept: ${JSON.stringify(part.versions[0].promises)}`);
    assert(part.stage === 'tried', `the part is tried on what could be judged: ${part.stage}`);
    const said = part.computed.join(' ');
    assert(said.includes('keeps all 1 of its promises') && said.includes('could not be judged') && said.includes('answers within one frame (this machine has no graphics card)'),
      `the card says which promise was not judged and why: ${said}`);
    const taken = await get(`/v1/cultivar/parts/${name}/take`);
    assert(taken.status === 200 && taken.body.data.version.version === 1, `the version is the one handed out: ${taken.status} ${JSON.stringify(taken.body?.data?.version ?? taken.body?.error)}`);
    assert((await del(`/v1/cultivar/parts/${name}`)).status === 200, 'cleaned up');
  });

  await test('two apps that marked one job in their own code: each app\'s sign names the other, the search offers the name, a copy is no pair', async () => {
    const A = `suma${stamp}.html`;
    const B = `sumb${stamp}.html`;
    const C = `sumc${stamp}.html`;
    const JOB = `invoice-total-${stamp}`;
    const SENTENCE_A = 'Adds up the rows of an invoice and shows the total under them.';
    const SENTENCE_B = 'Sums the price column of an invoice table while the person edits it.';
    const marked = (title: string, line: string): string => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><table id="t"></table>
<script>
  ${line}
  function total(rows) { return rows.reduce(function (s, r) { return s + r.price; }, 0); }
</script></body></html>`;
    const put = (filename: string, html: string) => post('/v1/apps', { filename, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: filename, description: 'An invoice with a total.', roadmap: 'First version.' });
    assert((await put(A, marked('A', `/* cultivar:wrote ${JOB} ${SENTENCE_A} */`))).status === 201, 'the first app is published');
    const alone = await get(`/v1/cultivar/apps/${alice.name}/${A}`);
    assert(alone.status === 200 && alone.body.data.sign.state === 'growing', `one app alone is growing: ${JSON.stringify(alone.body?.data?.sign ?? alone.body?.error)}`);

    // The builder of the second app searches first, and the search offers the name the first app used.
    const search = await get(`/v1/cultivar/parts?situation=${encodeURIComponent('add up the rows of an invoice')}`);
    const offered = search.body.data.written_by_hand.find((j: any) => j.job === JOB);
    assert(offered && offered.apps.length === 1 && offered.apps[0] === `${alice.name}/${A}`, `the search lists the marked job with its app: ${JSON.stringify(search.body.data.written_by_hand)}`);
    const bobSearch = await get(`/v1/cultivar/parts?situation=${encodeURIComponent('add up the rows of an invoice')}`, bob.token);
    assert(!bobSearch.body.data.written_by_hand.some((j: any) => j.job === JOB), 'another owner, who shares nothing with the app, is not offered the job');

    assert((await put(B, marked('B', `/* cultivar:wrote ${JOB} ${SENTENCE_B} */`))).status === 201, 'the second app is published with the same job name');
    const a = await get(`/v1/cultivar/apps/${alice.name}/${A}`);
    const same = a.body.data.sign.facts.same_job;
    assert(a.body.data.sign.state === 'same-job' && same?.[0]?.app === `${alice.name}/${B}` && same[0].name === JOB && same[0].what === SENTENCE_B && same[0].mine === SENTENCE_A,
      `the first app's sign names the second, the job and both sentences: ${JSON.stringify(a.body.data.sign)}`);
    const own = await get('/v1/cultivar/queue');
    assert([A, B].every((f) => own.body.data.queue.some((q: any) => q.app === `${alice.name}/${f}` && q.sign.state === 'same-job')), `both apps are in their owner's queue: ${JSON.stringify(own.body.data.queue)}`);
    const h = await get('/v1/admin/cultivar', operator.token);
    const pairs = h.body.data.same_job.filter((p: any) => p.job === JOB);
    assert(pairs.length === 1 && pairs[0].a === `${alice.name}/${A}` && pairs[0].what_b === SENTENCE_B, `the operator sees the pair once, with its job: ${JSON.stringify(h.body.data.same_job)}`);
    assert(!('in_many_apps' in h.body.data), 'the health view lists no look pieces from the Design Book\'s notes');
    assert(!(await get('/v1/cultivar/queue', bob.token)).body.data.queue.length, 'another owner\'s queue has neither app');

    // A copy of the first app carries its sentence byte for byte: one writing copied, no new pair.
    assert((await put(C, marked('C', `/* cultivar:wrote ${JOB} ${SENTENCE_A} */`))).status === 201, 'a copy of the first app is published');
    const c = await get(`/v1/cultivar/apps/${alice.name}/${C}`);
    assert(c.body.data.sign.state === 'same-job' && c.body.data.sign.facts.same_job.every((m: any) => m.app !== `${alice.name}/${A}`),
      `the copy pairs with the second app, which wrote the job itself, and never with the app it was copied from: ${JSON.stringify(c.body.data.sign)}`);

    assert((await del(`/v1/apps/${B}`)).status === 200, 'the second app is deleted');
    const after = await get(`/v1/cultivar/apps/${alice.name}/${A}`);
    assert(after.body.data.sign.state === 'growing', `with the second app gone the first app and its copy light nothing: ${JSON.stringify(after.body.data.sign)}`);
    assert((await del(`/v1/apps/${A}`)).status === 200 && (await del(`/v1/apps/${C}`)).status === 200, 'cleaned up');
  });

  await test('a part an app holds is not removed, only retired; once the app is gone it is removed whole', async () => {
    expectRefusal(await del(partAt), 409, 'PART_IN_USE');
    const retired = await post(`${partAt}/status`, { status: 'retired' });
    assert(retired.status === 200 && retired.body.data.status === 'retired', `retire: ${JSON.stringify(retired.body?.data ?? retired.body?.error)}`);
    expectRefusal(await get(`${partAt}/take`, bob.token), 409, 'NOT_OFFERED');
    const a = await get(`/v1/cultivar/apps/${alice.name}/${APP}`);
    assert(a.body.data.holds[0].retired === true && a.body.data.holds[0].update === null, `the app keeps its copy, and nothing is offered for it: ${JSON.stringify(a.body.data.holds[0])}`);
    expectRefusal(await post('/v1/cultivar/parts', { part: { name: PART }, text: `${V2}\n// more` }), 409, 'PART_RETIRED');
    const gone = await del(`/v1/apps/${APP}`);
    assert(gone.status === 200, `the app is deleted: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    assert((await get(partAt)).body.data.part.held_by.apps === 0, 'with the app gone no app holds the part');
    const removed = await del(partAt);
    assert(removed.status === 200 && removed.body.data.removed === true && removed.body.data.versions === 2, `removed whole: ${JSON.stringify(removed.body?.data ?? removed.body?.error)}`);
    assert((await get(partAt)).status === 404, 'the card is gone');
    const back = await post('/v1/cultivar/parts', { part: card(PART), text: V1, run: false }, bob.token);
    assert(back.status === 201, `and the name is free again: ${back.status} ${JSON.stringify(back.body?.error)}`);
    assert((await del(partAt, bob.token)).status === 200, 'cleaned up');
  });

  finish();
})().catch((err) => { console.error(err); process.exit(1); });
