/**
 * @file test/e2e-app-space-adopt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the adopt tool (app space phase 5, plan Development doc-mxfvxpnn5qqn): an app
 *   built before the app space loads its data from an agent's public storage and its art from the
 *   owner's, and names a file of another person. The plan finds the two own sources and the
 *   aimeat-assets manifest, lists the other person's file as not taken and writes nothing. The copy
 *   writes the live side, declares the folders public, copies the manifest with its addresses
 *   rewritten, writes a draft of the page with the new addresses (and the space library before
 *   aimeat-assets, which reads the space's manifest through it) and leaves the originals; a signed-out
 *   reader then reads the copied file. A stranger, a collaborator and an agent without app:write are
 *   refused. The release is refused while the published page names a source, and after the draft is
 *   published it deletes the originals and the old manifest key. The agent path runs through
 *   aimeat_app_space_adopt.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space-adopt
 * @version-history
 *   v1.1.0 — 2026-12-14 — The MCP tool runs copy and release on a second app, not only the plan: a
 *     signed-out reader reads the copy, the original is gone after the release, and an agent without
 *     app:write copies nothing.
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const enc = encodeURIComponent;

(async () => {
  console.log('\n── App space adopt ──');
  const owner = await registerOwner(BASE, `ado${stamp}`);
  const stranger = await registerOwner(BASE, `ads${stamp}`);
  const helper = await registerOwner(BASE, `adh${stamp}`);
  const agent = await makeAgent(BASE, owner, ['storage:write', 'app:write', 'memory:write', 'memory:read'], `adag${stamp.toString(36).slice(-5)}`);
  const readOnlyAgent = await makeAgent(BASE, owner, ['memory:read'], `adro${stamp.toString(36).slice(-5)}`);
  const SLUG = `demo${stamp}`;
  const FILE = `${SLUG}.html`;
  const DATA_BASE = `/v1/pub/${enc(agent.gaii)}/${SLUG}/data/`;
  const ART_BASE = `/v1/pub/${enc(owner.ghii)}/${SLUG}/art/`;
  const FOREIGN = `/v1/pub/${enc(stranger.ghii)}/shared/logo.png`;
  let appId = '';

  const store = (token: string, key: string, text: string, mime = 'application/json') => json('/v1/storage', {
    method: 'POST', headers: auth(token),
    body: JSON.stringify({ key, data: b64(text), mime_type: mime, visibility: 'public' }),
  });
  const page = (dataBase: string, artBase: string) => [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<meta name="aimeat-app" content="${FILE}">`,
    `<meta name="demo-data-base" content="${dataBase}">`,
    '<title>Demo</title></head><body>',
    `<img src="${artBase}ship.svg" alt="ship"><img src="${FOREIGN}" alt="logo">`,
    '<script src="/v1/libs/aimeat-assets.js"></script>',
    `<script>const ART = '${artBase}';</script>`,
    '</body></html>',
  ].join('\n');
  const publish = async (html: string) => {
    const r = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: FILE, mime_type: 'text/html', content: b64(html), name: 'Demo', description: 'An app built the old way.' }) });
    assert(r.status === 201 || r.status === 200, `publish: ${r.status} ${JSON.stringify(r.body?.error)}`);
  };
  const adopt = (token: string, method = 'GET', path = '', body?: unknown) =>
    json(`/v1/apps/${appId}/space/adopt${path}`, { method, headers: auth(token), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  await test('setup: an app that loads data from an agent\'s storage and art from the owner\'s, with a manifest', async () => {
    for (const [k, v] of [['galaxy.json', '{"stars":3}'], ['crew/captain.json', '{"name":"Ada"}']]) {
      const up = await store(agent.token, `${SLUG}/data/${k}`, v);
      assert(up.status === 201 || up.status === 200, `agent upload ${k}: ${up.status} ${JSON.stringify(up.body?.error)}`);
    }
    const art = await store(owner.token, `${SLUG}/art/ship.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
    assert(art.status === 201 || art.status === 200, `owner upload: ${art.status} ${JSON.stringify(art.body?.error)}`);
    const foreign = await store(stranger.token, 'shared/logo.png', 'png', 'image/png');
    assert(foreign.status === 201 || foreign.status === 200, `stranger upload: ${foreign.status}`);
    const manifest = await json('/v1/memory', {
      method: 'POST', headers: auth(owner.token),
      body: JSON.stringify({ key: `${SLUG}.assets`, value: { base: ART_BASE, images: { ship: `${ART_BASE}ship.svg` } }, visibility: 'public' }),
    });
    assert(manifest.status === 200 || manifest.status === 201, `manifest: ${manifest.status} ${JSON.stringify(manifest.body?.error)}`);
    await publish(page(DATA_BASE, ART_BASE));
    const html = await (await fetch(`${BASE}/v1/apps/${enc(owner.name)}/${enc(FILE)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    appId = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(appId), `stable id: ${appId}`);
    const collab = await json(`/v1/apps/${enc(owner.name)}/${enc(FILE)}/members`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ ghii: helper.ghii, level: 'full' }) });
    void collab;
  });

  await test('the plan finds the two own sources and the manifest, does not take another person\'s file, and writes nothing', async () => {
    const r = await adopt(owner.token);
    assert(r.status === 200, `plan: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data;
    const prefixes = (d.sources as Array<{ from: { prefix: string; principal: string }; to: { folder: string }; files: number; audience: string }>);
    const data = prefixes.find(s => s.from.principal === agent.gaii);
    const art = prefixes.find(s => s.from.principal === owner.ghii);
    assert(data?.from.prefix === `${SLUG}/data/` && data.to.folder === 'data/' && data.files === 2 && data.audience === 'public', `agent source: ${JSON.stringify(data)}`);
    assert(art?.from.prefix === `${SLUG}/art/` && art.to.folder === 'art/' && art.files === 1, `owner source: ${JSON.stringify(art)}`);
    assert(d.manifest?.key === `${SLUG}.assets`, `manifest: ${JSON.stringify(d.manifest)}`);
    assert((d.not_taken as Array<{ principal: string }>).some(n => n.principal === stranger.ghii), `not taken: ${JSON.stringify(d.not_taken)}`);
    assert((d.page_changes as Array<{ from: string; to: string }>).some(c => c.from === DATA_BASE && c.to === `/v1/apps/${appId}/space/files/data/`), `page changes: ${JSON.stringify(d.page_changes)}`);
    const files = await json(`/v1/apps/${appId}/space/files`, { headers: auth(owner.token) });
    assert(files.status === 200 && files.body.data.items.length === 0, `the plan wrote nothing: ${JSON.stringify(files.body?.data?.items)}`);
  });

  await test('a stranger, a collaborator, an anonymous caller and an agent without app:write are refused', async () => {
    const plan = await json(`/v1/apps/${appId}/space/adopt`, { headers: auth(stranger.token) });
    assert(plan.status === 403, `a stranger reads the plan: ${plan.status}`);
    const release = await json(`/v1/apps/${appId}/space/adopt/release`, { method: 'POST', headers: auth(helper.token), body: '{}' });
    assert(release.status === 403, `a collaborator releases: ${release.status}`);
    const reservedKey = await json(`/v1/apps/${appId}/space/keys/adopt.sources`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ value: { sources: [] } }) });
    assert(reservedKey.status === 403 && reservedKey.body?.error?.code === 'RESERVED_KEY', `the adopt record is the node's: ${reservedKey.status} ${JSON.stringify(reservedKey.body?.error)}`);
    expectRefusal(await adopt(stranger.token), 403);
    expectRefusal(await adopt(helper.token, 'POST', '', {}), 403);
    const anon = await json(`/v1/apps/${appId}/space/adopt`, { method: 'POST', body: '{}' });
    assert(anon.status === 401, `anonymous: ${anon.status}`);
    expectRefusal(await adopt(readOnlyAgent.token, 'POST', '', {}), 403);
  });

  await test('the copy writes the live side, declares the folders public, rewrites the manifest and drafts the page', async () => {
    const r = await adopt(owner.token, 'POST', '', {});
    assert(r.status === 200, `copy: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data;
    assert(d.copied === 3 && d.more === false && !d.stopped, `copied: ${JSON.stringify(d)}`);
    assert(d.manifest?.to === 'assets' && d.draft?.written === true && d.draft.replacements >= 3, `manifest and draft: ${JSON.stringify({ m: d.manifest, dr: d.draft })}`);
    const anon = await fetch(`${BASE}/v1/apps/${appId}/space/files/data/crew/captain.json`);
    assert(anon.status === 200 && (await anon.text()).includes('Ada'), `a signed-out reader reads the copy: ${anon.status}`);
    const manifest = await json(`/v1/apps/${appId}/space/keys/assets`);
    assert(manifest.status === 200 && JSON.stringify(manifest.body.data.value).includes(`/v1/apps/${appId}/space/files/art/ship.svg`), `manifest: ${JSON.stringify(manifest.body)}`);
    const draft = await json(`/v1/apps/${enc(owner.name)}/${enc(FILE)}/draft`, { headers: auth(owner.token) });
    const text = Buffer.from(String(draft.body?.data?.content ?? ''), 'base64').toString('utf8');
    assert(text.includes(`/v1/apps/${appId}/space/files/data/`) && text.includes(`/v1/apps/${appId}/space/files/art/ship.svg`)
      && !text.includes(DATA_BASE) && text.includes(FOREIGN), `draft: ${draft.status} ${text.slice(0, 600)}`);
    // The page loads aimeat-assets, which reads the space's manifest through AIMEAT.appSpace.
    assert(/aimeat-app-space\.js"><\/script>\s*<script src="\/v1\/libs\/aimeat-assets\.js"/.test(text), `the draft loads the space library before aimeat-assets: ${text.slice(0, 900)}`);
    const original = await fetch(`${BASE}${DATA_BASE}galaxy.json`);
    assert(original.status === 200, `the original stays: ${original.status}`);
    const again = await adopt(owner.token, 'POST', '', {});
    assert(again.status === 200 && again.body.data.copied === 0 && again.body.data.skipped === 3, `a second copy skips: ${JSON.stringify(again.body?.data)}`);
  });

  await test('the release is refused while the published page names a source, and then deletes the originals', async () => {
    const early = await adopt(owner.token, 'POST', '/release', {});
    expectRefusal(early, 409);
    assert(early.body?.error?.code === 'STILL_NAMED', `code: ${JSON.stringify(early.body?.error)}`);
    const draft = await json(`/v1/apps/${enc(owner.name)}/${enc(FILE)}/publish-draft`, { method: 'POST', headers: auth(owner.token), body: '{}' });
    assert(draft.status === 200 || draft.status === 201, `publish the draft the copy wrote: ${draft.status} ${JSON.stringify(draft.body?.error)}`);
    const r = await adopt(owner.token, 'POST', '/release', {});
    assert(r.status === 200, `release: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.deleted === 3 && r.body.data.kept.length === 0 && r.body.data.manifest_removed === `${SLUG}.assets`, `released: ${JSON.stringify(r.body.data)}`);
    const gone = await fetch(`${BASE}${DATA_BASE}galaxy.json`);
    assert(gone.status === 404, `the original is gone: ${gone.status}`);
    const foreign = await fetch(`${BASE}${FOREIGN}`);
    assert(foreign.status === 200, `another person's file stays: ${foreign.status}`);
    const copy = await fetch(`${BASE}/v1/apps/${appId}/space/files/data/galaxy.json`);
    assert(copy.status === 200, `the copy stays: ${copy.status}`);
  });

  await test('the agent plans with aimeat_app_space_adopt', async () => {
    const s = await openSession(BASE, agent.token, 'e2e-adopt');
    const a = await callTool(s, 'aimeat_app_space_adopt', { app_id: appId, action: 'plan' });
    assert(!a.isError, `plan: ${a.text.slice(0, 300)}`);
    const d = JSON.parse(a.text);
    assert(Array.isArray(d.sources) && d.sources.length === 0, `nothing is left outside the space: ${a.text.slice(0, 300)}`);
    const bad = await callTool(s, 'aimeat_app_space_adopt', { app_id: appId, action: 'move' });
    assert(bad.isError && /action/.test(bad.text), `a wrong action: ${bad.text.slice(0, 200)}`);
  });

  await test('over MCP the agent copies a second app\'s data into its space and releases the original once the draft is published; an agent without app:write copies nothing', async () => {
    const slug = `moon${stamp}`;
    const file = `${slug}.html`;
    const dataBase = `/v1/pub/${enc(agent.gaii)}/${slug}/data/`;
    const up = await store(agent.token, `${slug}/data/moon.json`, '{"phase":"full"}');
    assert(up.status === 201 || up.status === 200, `agent upload: ${up.status} ${JSON.stringify(up.body?.error)}`);
    const html = ['<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">', `<meta name="aimeat-app" content="${file}">`,
      `<meta name="demo-data-base" content="${dataBase}">`, '<title>Moon</title></head><body><p>moon</p></body></html>'].join('\n');
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: file, mime_type: 'text/html', content: b64(html), name: 'Moon', description: 'A second app built the old way.' }) });
    assert(pub.status === 201 || pub.status === 200, `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const served = await (await fetch(`${BASE}/v1/apps/${enc(owner.name)}/${enc(file)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(served);
    const id = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(id), `stable id: ${id}`);
    const copied = `${BASE}/v1/apps/${id}/space/files/data/moon.json`;

    const ro = await openSession(BASE, readOnlyAgent.token, 'e2e-adopt-ro');
    const refused = await callTool(ro, 'aimeat_app_space_adopt', { app_id: id, action: 'copy' });
    assert(refused.isError, `an agent without app:write copied: ${refused.text.slice(0, 200)}`);
    const none = await json(`/v1/apps/${id}/space/files`, { headers: auth(owner.token) });
    assert(none.status === 200 && none.body.data.items.length === 0, `the refused copy wrote nothing: ${JSON.stringify(none.body?.data?.items)}`);

    const s = await openSession(BASE, agent.token, 'e2e-adopt-copy');
    const copy = await callTool(s, 'aimeat_app_space_adopt', { app_id: id, action: 'copy' });
    assert(!copy.isError && JSON.parse(copy.text).copied === 1, `copy: ${copy.text.slice(0, 300)}`);
    const read = await fetch(copied);
    assert(read.status === 200 && (await read.text()).includes('full'), `a signed-out reader reads the copy: ${read.status}`);
    const early = await callTool(s, 'aimeat_app_space_adopt', { app_id: id, action: 'release' });
    assert(early.isError && early.text.includes('STILL_NAMED'), `the release waits for the published page: ${early.text.slice(0, 200)}`);
    assert((await fetch(`${BASE}${dataBase}moon.json`)).status === 200, 'the refused release deleted nothing');
    const draft = await json(`/v1/apps/${enc(owner.name)}/${enc(file)}/publish-draft`, { method: 'POST', headers: auth(owner.token), body: '{}' });
    assert(draft.status === 200 || draft.status === 201, `publish the draft the copy wrote: ${draft.status} ${JSON.stringify(draft.body?.error)}`);
    const rel = await callTool(s, 'aimeat_app_space_adopt', { app_id: id, action: 'release' });
    assert(!rel.isError && JSON.parse(rel.text).deleted === 1, `release: ${rel.text.slice(0, 300)}`);
    assert((await fetch(`${BASE}${dataBase}moon.json`)).status === 404, 'the original is gone');
    assert((await fetch(copied)).status === 200, 'the copy stays');
  });

  finish();
})();
