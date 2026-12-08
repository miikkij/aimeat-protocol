/**
 * @file test/e2e-app-space-overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a person sees of an app's own space and of an organism's apps (app space
 *   phase 4, plan Development doc-mxf77ak15bjx), through the real routes and the MCP tools. The space's
 *   overview groups its keys and files with who reads each part as the data map declares it, and the
 *   draft side is read by builders only; a stranger and a plain user are refused, and the operator's
 *   read goes in the app's audit log. A read is recorded as the space's last read. The app listing
 *   names the app's stable id and organism; the operator's listing gives each app's space figures.
 *   The person's organisations' apps list an organism's app and an open request, and are empty for a
 *   stranger and an app's own token. An organism's own app list puts the organism's apps first. An agent reads the overview
 *   with aimeat_app_space_usage by_part, and the organisations' apps with aimeat_app_organism list.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-space-overview
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { appConsent } from './helpers/purpose-kit.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Board</title></head><body><p>board</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };
type Group = { name: string; audience: string; count: number };

(async () => {
  console.log('\n── App space overview ──');
  const boss = await registerOwner(BASE, `svb${stamp}`);
  const member = await registerOwner(BASE, `svm${stamp}`);
  const stranger = await registerOwner(BASE, `svs${stamp}`);
  const operator = await setupOperator(BASE, ADMIN_PW, `svop${stamp}`);
  const FILE = `board${stamp}.html`;
  const ASKED = `asked${stamp}.html`;
  let appId = '';
  let askedId = '';
  let org = '';

  const publish = async (who: Who, f: string) => {
    const r = await json('/v1/apps', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(f)), name: 'Board', description: 'A board.' }) });
    assert(r.status === 201 || r.status === 200, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(who.name)}/${encodeURIComponent(f)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const id = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(id), `no stable id for ${f}: ${id}`);
    return id;
  };
  const put = (who: Who, k: string, side = 'live') =>
    json(`/v1/apps/${appId}/space/keys/${encodeURIComponent(k)}`, { method: 'PUT', headers: auth(who.token), body: JSON.stringify({ value: { k }, side }) });
  const overview = (who: Who | null, side = 'live') => json(`/v1/apps/${appId}/space/overview?side=${side}`, { headers: who ? auth(who.token) : {} });

  await test('setup: an app with keys and a file, a data map, an organism that holds it and a member\'s request', async () => {
    appId = await publish(boss, FILE);
    for (const k of ['levels.one', 'levels.two', 'secret.plan']) assert((await put(boss, k)).status === 200, `write ${k}`);
    assert((await put(boss, 'levels.next', 'draft')).status === 200, 'write the draft side');
    const up = await fetch(`${BASE}/v1/apps/${appId}/space/files/art/ship.txt`, { method: 'PUT', headers: { ...auth(boss.token), 'Content-Type': 'text/plain' }, body: 'ship' });
    assert(up.status === 201, `upload: ${up.status} ${await up.text()}`);
    const map = await json(`/v1/datamap/apps/${boss.name}/${FILE}`, {
      method: 'PUT', headers: auth(boss.token),
      body: JSON.stringify({
        spec: 'aimeat.datamap/2', what: 'A board.', usedFor: 'Playing.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
        space: { parts: [{ kind: 'files', prefix: 'art/', audience: 'public' }, { kind: 'keys', prefix: 'levels.', audience: 'public' }] },
      }),
    });
    assert(map.status === 200, `data map: ${map.status} ${JSON.stringify(map.body?.error)}`);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ name: `Board ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    org = o.body.data.organism?.id ?? o.body.data.id;
    const m = await json(`/v1/organisms/${org}/members`, { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ ghii: member.name, role: 'member' }) });
    assert(m.status === 201, `member: ${m.status} ${JSON.stringify(m.body?.error)}`);
    const bind = await json(`/v1/apps/${appId}/organism`, { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ organism_id: org }) });
    assert(bind.status === 200 && bind.body.data.bound === true, `bind at once: ${bind.status} ${JSON.stringify(bind.body)}`);
    askedId = await publish(member, ASKED);
    const ask = await json(`/v1/apps/${askedId}/organism`, { method: 'POST', headers: auth(member.token), body: JSON.stringify({ organism_id: org }) });
    assert(ask.status === 201, `request: ${ask.status} ${JSON.stringify(ask.body?.error)}`);
  });

  await test('the overview groups the keys and files with who reads each part, and the draft side is for builders', async () => {
    const r = await overview(boss);
    assert(r.status === 200, `overview: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data;
    const keys = Object.fromEntries((d.keys as Group[]).map(g => [g.name, [g.count, g.audience]]));
    assert(JSON.stringify(keys.levels) === JSON.stringify([2, 'public']), `levels: ${JSON.stringify(d.keys)}`);
    assert(JSON.stringify(keys.secret) === JSON.stringify([1, 'builders']), `an undeclared part is the builders': ${JSON.stringify(d.keys)}`);
    const art = (d.files as Group[]).find(g => g.name === 'art');
    assert(art?.count === 1 && art.audience === 'public', `files: ${JSON.stringify(d.files)}`);
    assert(d.usage.keys >= 3 && d.limits.app_bytes > 0 && d.shared_by?.kind === 'organism', `usage: ${JSON.stringify({ usage: d.usage, shared: d.shared_by })}`);
    const draft = (await overview(boss, 'draft')).body?.data;
    assert(draft?.side === 'draft' && (draft.keys as Group[]).every(g => g.audience === 'builders') && (draft.keys as Group[]).some(g => g.name === 'levels'), `draft: ${JSON.stringify(draft?.keys)}`);
  });

  await test('a stranger, a plain member and an anonymous caller are refused; the operator\'s read is in the audit log', async () => {
    expectRefusal(await json(`/v1/apps/${appId}/space/overview`, { headers: auth(stranger.token) }), 403);
    expectRefusal(await overview(member), 403);
    const anon = await overview(null);
    assert(anon.status === 401 || anon.status === 403, `anonymous: ${anon.status}`);
    const op = await overview(operator);
    assert(op.status === 200, `operator: ${op.status} ${JSON.stringify(op.body?.error)}`);
    const log = await json(`/v1/apps/${boss.name}/${FILE}/audit`, { headers: auth(boss.token) });
    assert(JSON.stringify(log.body).includes('space.operator_read'), 'the operator read is in the audit log');
  });

  await test('a read is recorded as the space\'s last read', async () => {
    const r = await json(`/v1/apps/${appId}/space/keys/${encodeURIComponent('levels.one')}`, { headers: auth(boss.token) });
    assert(r.status === 200, `read: ${r.status}`);
    const d = (await overview(boss)).body?.data;
    assert(typeof d?.last_read_at === 'string' && typeof d.last_write_at === 'string' && d.unused_at === null, `figures: ${JSON.stringify({ read: d?.last_read_at, write: d?.last_write_at, unused: d?.unused_at })}`);
  });

  await test('the listing names the stable id and organism; the operator\'s listing gives the space figures', async () => {
    const own = await json('/v1/apps?own=true&limit=200', { headers: auth(boss.token) });
    const row = (own.body?.data?.apps ?? []).find((a: { filename: string }) => a.filename === FILE);
    assert(row?.stable_id === appId && row.organism?.id === org && row.organism.manages === true, `own row: ${JSON.stringify(row && { id: row.stable_id, org: row.organism })}`);
    const admin = await json('/v1/admin/apps?limit=1000', { headers: auth(operator.token) });
    assert(admin.status === 200 && admin.body.data.space_limits?.app_bytes > 0, `admin: ${admin.status} ${JSON.stringify(admin.body?.data?.space_limits)}`);
    const arow = (admin.body.data.apps ?? []).find((a: { filename: string; owner?: string }) => a.filename === FILE);
    assert(arow?.space?.keys >= 3 && arow.space.files === 1 && typeof arow.space.last_read_at === 'string', `admin row: ${JSON.stringify(arow?.space)}`);
    const plain = await json('/v1/admin/apps', { headers: auth(stranger.token) });
    expectRefusal(plain, 403);
  });

  await test('the organisations\' apps list the organism\'s app and the open request, and are empty for a stranger', async () => {
    const mine = await json('/v1/me/organism-apps', { headers: auth(boss.token) });
    const one = (mine.body?.data?.organisms ?? []).find((o: { organism: { id: string } }) => o.organism.id === org);
    assert(one?.you_manage === true && one.apps.some((a: { app_id: string }) => a.app_id === appId), `boss: ${JSON.stringify(one)}`);
    assert(one.requests.some((q: { app_id: string; owner: string }) => q.app_id === askedId && q.owner === member.name), `request: ${JSON.stringify(one.requests)}`);
    assert(typeof one.usage?.bytes === 'number' && one.usage.quota_bytes > 0, `usage: ${JSON.stringify(one.usage)}`);
    const theirs = (await json('/v1/me/organism-apps', { headers: auth(member.token) })).body?.data?.organisms?.find((o: { organism: { id: string } }) => o.organism.id === org);
    assert(theirs?.you_manage === false, `a member does not manage: ${JSON.stringify(theirs)}`);
    const none = await json('/v1/me/organism-apps', { headers: auth(stranger.token) });
    assert(none.status === 200 && none.body.data.organisms.length === 0, `stranger: ${JSON.stringify(none.body)}`);
    expectRefusal(await json('/v1/me/organism-apps', {}), 401);
    // An app's own token reads none of the person's organisations, whatever the person granted it.
    const grant = await appConsent(`${boss.name}/${FILE}`, boss.token, 'memory:read');
    assert(grant.status === 200 && !!grant.token, `app grant: ${grant.status} ${JSON.stringify(grant.error)}`);
    const byApp = await json('/v1/me/organism-apps', { headers: auth(grant.token) });
    assert(byApp.status === 403 && byApp.body?.error?.code === 'ACCESS_DENIED', `an app's token read the organisations: ${byApp.status}`);
    expectRefusal(await json(`/v1/organisms/${org}/app-bindings`, { headers: auth(grant.token) }), 404);
    const st = (await json(`/v1/apps/${askedId}/organism`, { headers: auth(boss.token) })).body?.data;
    assert(st?.you?.answers_request === true && st.request?.organism_name, `the admin answers the request: ${JSON.stringify(st?.you)}`);
  });

  await test('the organism\'s own app list puts its apps first', async () => {
    const wall = await json(`/v1/organisms/${org}/apps`, { headers: auth(member.token) });
    assert(wall.status === 200, `wall: ${wall.status} ${JSON.stringify(wall.body?.error)}`);
    const apps = wall.body.data.apps as { filename: string; own?: boolean }[];
    assert(apps[0]?.filename === FILE && apps[0].own === true, `first: ${JSON.stringify(apps.slice(0, 2))}`);
  });

  await test('an agent reads the overview and the organisations\' apps through the MCP tools', async () => {
    const s = await openSession(BASE, (await makeAgent(BASE, boss, ['memory:read', 'app:write'])).token);
    const by = await callTool(s, 'aimeat_app_space_usage', { app_id: appId, by_part: true });
    assert(!by.isError && (by.data?.keys as Group[] | undefined)?.some(g => g.name === 'levels'), `by_part: ${by.text}`);
    const list = await callTool(s, 'aimeat_app_organism', { action: 'list' });
    assert(!list.isError && list.data?.organisms?.some((o: { organism: { id: string } }) => o.organism.id === org), `list: ${list.text}`);
    const other = await openSession(BASE, (await makeAgent(BASE, stranger, ['memory:read', 'app:write'])).token);
    const refused = await callTool(other, 'aimeat_app_space_usage', { app_id: appId, by_part: true });
    assert(refused.isError, `another person's agent read the overview: ${refused.text}`);
  });

  finish();
})();
