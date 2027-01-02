/**
 * @file test/e2e-app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for an organism's app (services/app/organism-binding/, app space phase 3b, plan
 *   Development doc-mxf3xy0rqvhc), through the real routes and the MCP tool. A binding is refused for
 *   a stranger and for an app owner who is not a member; the app owner's request is accepted by an
 *   admin and not by the owner. Once bound, the responsible person alone cannot give the app away,
 *   unbind it, say who builds it or delete it; an admin builds at the full level, and a member of the
 *   named group builds at its level until they leave the group. The organism gives the app to a member
 *   (the grants people gave it move with it) and refuses a non-member; a member who leaves puts the app
 *   in custody, and giving it to a member ends that. The app space counts against the organism's
 *   ceiling. The responsible person's erasure gives the app to the organism's oldest owner in custody,
 *   who keeps it; deleting the organism unbinds the app, which stays with its holder.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-organism
 * @version-history
 *   2027-01-02 — An app's token reads no organism of an app its person is a co-member of.
 *   2026-12-26 — A stranger who withdraws a request reads that there is none, as one who declines it does (consumer accounts phase 3).
 *   2026-12-25 — A stranger who binds an app to a private organism reads the answer of a missing one (consumer accounts phase 1, row 7).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { appConsent } from './helpers/purpose-kit.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<meta name="aimeat-locales" content="en fi">',
  '<title>Team</title></head><body><p>team</p></body></html>',
].join('\n');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
type Who = { name: string; token: string };

(async () => {
  console.log('\n── Organism app ──');
  const boss = await registerOwner(BASE, `aob${stamp}`);
  const admin = await registerOwner(BASE, `aoa${stamp}`);
  const dev = await registerOwner(BASE, `aod${stamp}`);
  const grp = await registerOwner(BASE, `aog${stamp}`);
  const mate = await registerOwner(BASE, `aom${stamp}`);
  const stranger = await registerOwner(BASE, `aos${stamp}`);
  const FILE = `team${stamp}.html`;
  let org = '';
  let appId = '';
  let strangerApp = '';

  const publish = async (who: Who, f: string) => {
    const r = await json('/v1/apps', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ filename: f, mime_type: 'text/html', content: b64(page(f)), name: 'Team', description: 'An app of a team.' }) });
    assert(r.status === 201, `publish ${f}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(who.name)}/${encodeURIComponent(f)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const id = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(id), `no stable id for ${f}: ${id}`);
    return id;
  };
  const bind = (id: string, path = '') => `/v1/apps/${id}/organism${path}`;
  const status = async (who: Who, id = appId) => (await json(bind(id), { headers: auth(who.token) })).body?.data;
  const writeKey = (who: Who, key: string) => json(`/v1/apps/${appId}/space/keys/${key}`, { method: 'PUT', headers: auth(who.token), body: JSON.stringify({ value: { by: who.name } }) });

  await test('setup: an organism with an admin and three members, a group, and the members\' apps', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ name: `Team ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    org = o.body.data.organism?.id ?? o.body.data.id;
    for (const [who, role] of [[admin, 'admin'], [dev, 'member'], [grp, 'member'], [mate, 'member']] as const) {
      const m = await json(`/v1/organisms/${org}/members`, { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ ghii: who.name, role }) });
      assert(m.status === 201, `member ${who.name}: ${m.status} ${JSON.stringify(m.body?.error)}`);
    }
    const g = await json(`/v1/organisms/${org}/groups/makers`, { method: 'PUT', headers: auth(boss.token), body: JSON.stringify({ name: 'Makers', members: [grp.name] }) });
    assert(g.status === 201, `group: ${g.status} ${JSON.stringify(g.body?.error)}`);
    appId = await publish(dev, FILE);
    strangerApp = await publish(stranger, `own${stamp}.html`);
    assert((await writeKey(dev, 'start')).status === 200, 'the owner writes the space');
  });

  await test('a binding is refused for a stranger and for an app owner who is not a member; a stranger reads no status', async () => {
    const byStranger = await json(`/v1/apps/${appId}/organism`, { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ organism_id: org }) });
    expectHiddenFromOther(byStranger, 'a stranger bound someone\'s app');
    const outsider = await json(bind(strangerApp), { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ organism_id: org }) });
    // The organism is private and the stranger has no relation to it, so the answer is a missing one's.
    expectRefusal(outsider, 404, 'ORGANISM_NOT_FOUND');
    const peek = await json(`/v1/apps/${appId}/organism`, { headers: auth(stranger.token) });
    assert(peek.status === 404, `a stranger read the binding: ${peek.status}`);
    const list = await json(`/v1/organisms/${org}/app-bindings`, { headers: auth(stranger.token) });
    assert(list.status === 404, `a stranger read the organism's apps: ${list.status}`);
  });

  await test('the owner asks, cannot answer the own request, and an admin accepts', async () => {
    const ask = await json(bind(appId), { method: 'POST', headers: auth(dev.token), body: JSON.stringify({ organism_id: org, note: 'ours' }) });
    assert(ask.status === 201 && ask.body.data.request.asked_by === 'app', `request: ${ask.status} ${JSON.stringify(ask.body)}`);
    const self = await json(`/v1/apps/${appId}/organism/accept`, { method: 'POST', headers: auth(dev.token), body: '{}' });
    assert(self.status === 403, `the owner accepted the own request: ${self.status}`);
    const byGrp = await json(`/v1/apps/${appId}/organism/accept`, { method: 'POST', headers: auth(grp.token), body: '{}' });
    assert(byGrp.status === 403, `a plain member accepted: ${byGrp.status}`);
    const declineByStranger = await json(`/v1/apps/${appId}/organism/decline`, { method: 'POST', headers: auth(stranger.token), body: '{}' });
    assert(declineByStranger.status === 404, `a stranger declined: ${declineByStranger.status}`);
    const cancelByStranger = await json(`/v1/apps/${appId}/organism/request`, { method: 'DELETE', headers: auth(stranger.token) });
    expectHiddenFromOther(cancelByStranger, `a stranger withdrew the request: ${cancelByStranger.status}`);
    const cancelByAdmin = await json(`/v1/apps/${appId}/organism/request`, { method: 'DELETE', headers: auth(admin.token) });
    assert(cancelByAdmin.status === 403, `the side that did not ask withdrew it: ${cancelByAdmin.status}`);
    const waiting = await json(`/v1/organisms/${org}/app-bindings`, { headers: auth(boss.token) });
    assert(waiting.body?.data?.requests?.some((r: { app_id: string }) => r.app_id === appId), `the organism sees the request: ${JSON.stringify(waiting.body)}`);
    const acc = await json(bind(appId, '/accept'), { method: 'POST', headers: auth(admin.token), body: '{}' });
    assert(acc.status === 200 && acc.body.data.bound === true, `accept: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    const s = await status(dev);
    assert(s?.organism?.id === org && s.responsible === dev.name, `status: ${JSON.stringify(s)}`);
  });

  await test('the responsible person alone cannot give the app away, unbind it, say who builds it or delete it', async () => {
    const offer = await json(`/v1/apps/${appId}/transfer`, { method: 'POST', headers: auth(dev.token), body: JSON.stringify({ to: mate.name }) });
    assert(offer.status === 403 && offer.body?.error?.code === 'ORGANISM_APP', `offer: ${offer.status} ${offer.body?.error?.code}`);
    const unbind = await json(`/v1/apps/${appId}/organism`, { method: 'DELETE', headers: auth(dev.token) });
    assert(unbind.status === 403 && unbind.body?.error?.code === 'ORGANISM_APP', `unbind: ${unbind.status}`);
    const builders = await json(`/v1/apps/${appId}/organism/builders`, { method: 'PUT', headers: auth(dev.token), body: JSON.stringify({ group: 'makers' }) });
    assert(builders.status === 403, `builders: ${builders.status}`);
    const grant = await json(`/v1/apps/${dev.name}/${FILE}/dev-grants/${stranger.name}`, { method: 'PUT', headers: auth(dev.token), body: JSON.stringify({ level: 'full' }) });
    assert(grant.status === 403 && grant.body?.error?.code === 'ORGANISM_APP', `a build right: ${grant.status} ${grant.body?.error?.code}`);
    const del = await json(`/v1/apps/${encodeURIComponent(FILE)}`, { method: 'DELETE', headers: auth(dev.token) });
    assert(del.status === 403, `delete: ${del.status} ${JSON.stringify(del.body?.error)}`);
    assert((await status(dev))?.organism?.id === org, 'the app is still the organism\'s');
  });

  await test('an admin builds at the full level; the named group builds at its level until a member leaves the group', async () => {
    assert((await writeKey(admin, 'by-admin')).status === 200, 'the admin writes');
    assert((await writeKey(grp, 'before')).status === 403, 'the group builds nothing before it is named');
    const set = await json(`/v1/apps/${appId}/organism/builders`, { method: 'PUT', headers: auth(admin.token), body: JSON.stringify({ group: 'makers', level: 'publisher' }) });
    assert(set.status === 200 && set.body.data.builders?.level === 'publisher', `builders: ${set.status} ${JSON.stringify(set.body?.error)}`);
    const bad = await json(`/v1/apps/${appId}/organism/builders`, { method: 'PUT', headers: auth(admin.token), body: JSON.stringify({ group: 'nosuch' }) });
    assert(bad.status === 400, `an unknown group: ${bad.status}`);
    assert((await writeKey(grp, 'by-group')).status === 200, 'the group member writes the live side as publisher');
    assert((await writeKey(stranger, 'no')).status === 403, 'a stranger writes nothing');
    const out = await json(`/v1/organisms/${org}/groups/makers`, { method: 'PUT', headers: auth(boss.token), body: JSON.stringify({ name: 'Makers', members: [] }) });
    assert(out.status === 200, `group change: ${out.status}`);
    assert((await writeKey(grp, 'after')).status === 403, 'a member who left the group writes nothing');
  });

  await test('the app space counts against the organism\'s ceiling', async () => {
    const u = await json(`/v1/apps/${appId}/space/usage`, { headers: auth(dev.token) });
    assert(u.status === 200 && u.body.data.shared_by?.kind === 'organism' && u.body.data.shared_by.organism_id === org, `usage: ${JSON.stringify(u.body?.data?.shared_by)}`);
  });

  await test('an app\'s token reads no organism of an app its person is a co-member of; the member\'s agent does', async () => {
    const g = await appConsent(`${stranger.name}/own${stamp}.html`, mate.token, 'memory:read');
    assert(g.status === 200 && !!g.token, `grant: ${g.status}`);
    const byApp = await json(bind(appId), { headers: auth(g.token) });
    assert(byApp.status === 404 && !JSON.stringify(byApp.body).includes(org), `an app read the organism: ${byApp.status}`);
    const byAgent = await json(bind(appId), { headers: auth((await makeAgent(BASE, mate, ['memory:read'])).token) });
    assert(byAgent.status === 200 && byAgent.body.data.organism?.id === org, `the member's agent: ${byAgent.status}`);
    assert((await status(mate))?.organism?.id === org, 'the member');
  });

  await test('the organism gives the app to a member with its grants, and refuses a non-member', async () => {
    const g = await appConsent(`${dev.name}/${FILE}`, stranger.token, 'memory:read');
    assert(g.status === 200, `grant: ${g.status}`);
    const toOutsider = await json(`/v1/apps/${appId}/transfer`, { method: 'POST', headers: auth(admin.token), body: JSON.stringify({ to: stranger.name }) });
    assert(toOutsider.status === 409 && toOutsider.body?.error?.code === 'NOT_A_MEMBER', `to a non-member: ${toOutsider.status} ${toOutsider.body?.error?.code}`);
    const offer = await json(`/v1/apps/${appId}/transfer`, { method: 'POST', headers: auth(admin.token), body: JSON.stringify({ to: mate.name }) });
    assert(offer.status === 201 && offer.body.data.offer.keep_organism === org, `offer: ${offer.status} ${JSON.stringify(offer.body)}`);
    const acc = await json(`/v1/apps/${appId}/transfer/accept`, { method: 'POST', headers: auth(mate.token), body: '{}' });
    assert(acc.status === 200 && acc.body.data.app === `${mate.name}/${FILE}`, `accept: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    const s = await status(mate);
    assert(s?.organism?.id === org && s.responsible === mate.name, `still the organism's: ${JSON.stringify(s)}`);
    const grants = await json('/v1/app-grants', { headers: auth(stranger.token) });
    const kept = (grants.body?.data?.grants ?? []).find((x: { app: string; revoked: boolean }) => x.app === `${mate.name}/${FILE}` && !x.revoked);
    assert(!!kept, `the grant did not move with the app: ${JSON.stringify(grants.body?.data?.grants)}`);
  });

  await test('a member who leaves puts the app in custody; giving it to a member ends the custody', async () => {
    const leave = await json(`/v1/organisms/${org}/leave`, { method: 'POST', headers: auth(mate.token), body: '{}' });
    assert(leave.status === 200, `leave: ${leave.status} ${JSON.stringify(leave.body?.error)}`);
    assert((await status(boss))?.custody === 'organism', 'the app waits for a responsible person');
    const byLeaver = await json(`/v1/apps/${appId}/transfer`, { method: 'POST', headers: auth(mate.token), body: JSON.stringify({ to: stranger.name, keep_organism: false }) });
    assert(byLeaver.status === 403, `the leaver took the app: ${byLeaver.status}`);
    const offer = await json(`/v1/apps/${appId}/transfer`, { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ to: dev.name }) });
    assert(offer.status === 201, `offer: ${offer.status} ${JSON.stringify(offer.body?.error)}`);
    const acc = await json(`/v1/apps/${appId}/transfer/accept`, { method: 'POST', headers: auth(dev.token), body: '{}' });
    assert(acc.status === 200, `accept: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    const s = await status(dev);
    assert(s?.custody === null && s.responsible === dev.name, `custody ended: ${JSON.stringify(s)}`);
  });

  await test('an agent reads and refuses through the MCP tool as REST does', async () => {
    const mine = await openSession(BASE, (await makeAgent(BASE, dev, ['memory:read', 'app:write'])).token);
    const st = await callTool(mine, 'aimeat_app_organism', { action: 'status', app_id: appId });
    assert(!st.isError && st.data?.organism?.id === org, `status: ${st.text}`);
    const list = await callTool(mine, 'aimeat_app_organism', { action: 'list', organism_id: org });
    assert(!list.isError && list.data?.apps?.some((a: { app_id: string }) => a.app_id === appId), `list: ${list.text}`);
    const unbind = await callTool(mine, 'aimeat_app_organism', { action: 'unbind', app_id: appId });
    assert(unbind.isError && /ORGANISM_APP/.test(unbind.text), `the responsible person's agent unbound: ${unbind.text}`);
    const other = await openSession(BASE, (await makeAgent(BASE, stranger, ['memory:read', 'app:write'])).token);
    const bindOther = await callTool(other, 'aimeat_app_organism', { action: 'bind', app_id: appId, organism_id: org });
    assert(bindOther.isError, `another person's agent asked: ${bindOther.text}`);
  });

  await test('the responsible person\'s erasure gives the app to the oldest owner in custody, who keeps it', async () => {
    const plan = await json('/v1/me/erasure-plan', { headers: auth(dev.token) });
    const row = (plan.body?.data?.apps ?? []).find((a: { app_id: string }) => a.app_id === appId);
    assert(row?.will === 'organism' && row.organism?.holder === boss.name, `plan: ${JSON.stringify(row)}`);
    const del = await json(`/v1/owners/${dev.name}`, { method: 'DELETE', headers: auth(dev.token), body: JSON.stringify({ apps: { [FILE]: 'delete' } }) });
    assert(del.status === 200, `erase: ${del.status} ${JSON.stringify(del.body?.error)}`);
    assert(/apps_to_organism:1/.test((del.body.data.deletion_log as string[]).join(' ')), `log: ${JSON.stringify(del.body.data.deletion_log)}`);
    const s = await status(boss);
    assert(s?.responsible === boss.name && s.custody === 'organism' && s.organism?.id === org, `held: ${JSON.stringify(s)}`);
    const byAdmin = await json(`/v1/apps/${appId}/organism/keep`, { method: 'POST', headers: auth(admin.token), body: '{}' });
    assert(byAdmin.status === 403, `someone not holding it kept it: ${byAdmin.status}`);
    const keep = await json(`/v1/apps/${appId}/organism/keep`, { method: 'POST', headers: auth(boss.token), body: '{}' });
    assert(keep.status === 200, `keep: ${keep.status} ${JSON.stringify(keep.body?.error)}`);
    assert((await status(boss))?.custody === null, 'the custody ended');
  });

  await test('deleting the organism unbinds the app, which stays with its holder', async () => {
    const d = await json(`/v1/organisms/${org}`, { method: 'DELETE', headers: auth(boss.token) });
    assert(d.status === 200, `delete organism: ${d.status} ${JSON.stringify(d.body?.error)}`);
    const s = await status(boss);
    assert(s?.organism === null && s.responsible === boss.name, `unbound: ${JSON.stringify(s)}`);
    assert((await writeKey(boss, 'mine-now')).status === 200, 'the holder owns it as a personal app');
  });

  finish();
})();
