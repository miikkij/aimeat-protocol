/**
 * @file test/e2e-app-msc-roles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for an app's roles in Microservices Central services (services/app/msc-roles/),
 *   through the real routes, the MCP tool and an installed extension that calls a stand-in Central on
 *   this machine. The stand-in answers the permissions catalogue for the app's consumer key only, and
 *   records the AIMEAT-Caller claim of every call to /s/books/.
 *
 *   The owner of an organism app links the service and gives roles; a plain member and a stranger
 *   change nothing, and the record reads the same after their refusals. A role the service does not
 *   declare, a role name out of pattern and a person outside the organism are refused. The step that
 *   delivers: a member's call through the extension carries their roles and the organism in the claim
 *   Central receives; their agent's call carries only the roles both hold; a group member's call
 *   carries the group's role. Over MCP the organism's admin reads the status and takes a role away.
 *   A member who leaves the organism carries no roles and no org, and the status shows the grant as
 *   lapsed. Every change is in the app's audit log. Unlinking takes the grants with it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-msc-roles
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now();
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const KEY = 'msc_con_e2e_app_key';
const page = (filename: string) => [
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
  `<meta name="aimeat-app" content="${filename}">`,
  '<title>Books</title></head><body><p>books</p></body></html>',
].join('\n');

/** The claims that reached the stand-in Central, newest last. */
const claims: Array<Record<string, unknown>> = [];
const central = createServer((req, res) => {
  const url = req.url ?? '';
  if (url === '/v1/services/books/permissions' && req.headers.authorization === `Bearer ${KEY}`) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      service: 'books', version: '1.2.0',
      permissions: { 'ledger.read': 'Read the books', 'ledger.write': 'Write entries' },
      roles: { bookkeeper: ['ledger.read', 'ledger.write'], auditor: ['ledger.read'] },
      routes: [{ path: '/ledger', require: 'ledger.read' }],
    }));
    return;
  }
  if (url.startsWith('/s/books/')) {
    const token = String(req.headers['aimeat-caller'] ?? '');
    claims.push(token ? JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown> : {});
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":{"code":"not_found"}}');
});

(async () => {
  console.log('\n── App roles in Central services ──');
  await new Promise<void>((resolve) => central.listen(0, () => resolve()));
  const HOST = `localhost:${(central.address() as AddressInfo).port}`;
  const boss = await registerOwner(BASE, `mrb${stamp}`);
  const admin = await registerOwner(BASE, `mra${stamp}`);
  const mate = await registerOwner(BASE, `mrm${stamp}`);
  const carol = await registerOwner(BASE, `mrc${stamp}`);
  const stranger = await registerOwner(BASE, `mrs${stamp}`);
  const FILE = `books${stamp}.html`;
  const EXT = `mrext${stamp}`;
  let org = '';
  let appId = '';
  const at = (path = '') => `/v1/apps/${appId}/msc-roles${path}`;
  const status = async (token = boss.token) => (await json(at(), { headers: auth(token) })).body?.data;
  const callThrough = async (token: string) => {
    const before = claims.length;
    const r = await json(`/v1/ext/${EXT}/call`, { method: 'POST', headers: auth(token), body: '{}' });
    assert(r.status === 200 && r.body?.data?.status === 200, `the extension call: ${r.status} ${JSON.stringify(r.body)}`);
    assert(claims.length === before + 1, 'one call reached Central');
    return claims[claims.length - 1]!;
  };

  await test('setup: an organism app, a group, and the extension that calls Central', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ name: `Books ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    org = o.body.data.organism?.id ?? o.body.data.id;
    for (const [who, role] of [[admin, 'admin'], [mate, 'member'], [carol, 'member']] as const) {
      const m = await json(`/v1/organisms/${org}/members`, { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ ghii: who.name, role }) });
      assert(m.status === 201, `member ${who.name}: ${m.status} ${JSON.stringify(m.body?.error)}`);
    }
    const g = await json(`/v1/organisms/${org}/groups/auditors`, { method: 'PUT', headers: auth(boss.token), body: JSON.stringify({ name: 'Auditors', members: [carol.name] }) });
    assert(g.status === 200 || g.status === 201, `group: ${g.status} ${JSON.stringify(g.body?.error)}`);
    const p = await json('/v1/apps', { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ filename: FILE, mime_type: 'text/html', content: b64(page(FILE)), name: 'Books', description: 'The books of a team.' }) });
    assert(p.status === 201 || p.status === 200, `publish: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(boss.name)}/${encodeURIComponent(FILE)}?mode=inline`)).text();
    const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    appId = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
    assert(/^app_/.test(appId), `stable id: ${appId}`);
    const bind = await json(`/v1/apps/${appId}/organism`, { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ organism_id: org }) });
    assert(bind.status === 200 && bind.body.data.bound === true, `bind: ${bind.status} ${JSON.stringify(bind.body?.error)}`);

    const script = "export default async function(ctx, input){ var r = await ctx.fetch(ctx.config.MSC_SCHEME + '://' + ctx.config.MSC_HOST + '/s/books/ledger', { attest: true, headers: { authorization: 'Bearer ' + ctx.config.MSC_KEY } }); return { status: r.status }; }";
    const manifest = JSON.stringify({
      metadata: { name: EXT, version: '1.0.0', description: 'Calls a Central service', author: 'e2e' },
      capabilities: ['network'], network: { host_fields: { MSC_HOST: 'required' } },
      config: {
        MSC_HOST: { description: 'Central\'s host' }, MSC_SCHEME: { description: 'http only for localhost' },
        MSC_KEY: { type: 'secret', description: 'The consumer key' }, app: { description: 'The app this extension serves' },
      },
      actions: [{ id: 'call', method: 'POST', path: '/call', script: 'call' }],
    });
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(boss.token), body: JSON.stringify({ manifest, scripts: { call: script } }) });
    assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body?.error)}`);
    const cfg = await json(`/v1/extensions/${EXT}/config`, { method: 'PATCH', headers: auth(boss.token), body: JSON.stringify({ config: { MSC_HOST: HOST, MSC_SCHEME: 'http', MSC_KEY: KEY, app: `${boss.name}/${FILE}` } }) });
    assert(cfg.status === 200, `config: ${cfg.status} ${JSON.stringify(cfg.body?.error)}`);
    assert((await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(boss.token) })).status === 200, 'activate');
  });

  await test('a plain member and a stranger cannot link a service; nothing changed', async () => {
    for (const who of [mate, stranger]) {
      const r = await json(at('/services/books'), { method: 'PUT', headers: auth(who.token), body: JSON.stringify({ extension: EXT }) });
      assert(r.status === 403 && r.body?.error?.code === 'FORBIDDEN', `${who.name} linked: ${r.status} ${r.body?.error?.code}`);
      const read = await json(at(), { headers: auth(who.token) });
      assert(read.status === 403, `${who.name} read the roles: ${read.status}`);
    }
    assert((await status())?.services?.length === 0, 'no service is linked');
  });

  await test('the owner links the service: a wrong extension and a service the key cannot read are refused', async () => {
    const wrongExt = await json(at('/services/books'), { method: 'PUT', headers: auth(boss.token), body: JSON.stringify({ extension: `nosuch${stamp}` }) });
    assert(wrongExt.status === 404 && wrongExt.body?.error?.code === 'EXTENSION_NOT_FOUND', `wrong extension: ${wrongExt.status} ${wrongExt.body?.error?.code}`);
    const unreadable = await json(at('/services/shop'), { method: 'PUT', headers: auth(boss.token), body: JSON.stringify({ extension: EXT }) });
    assert(unreadable.status === 400 && unreadable.body?.error?.code === 'CATALOGUE_NOT_READABLE', `unreadable: ${unreadable.status} ${unreadable.body?.error?.code}`);
    const ok = await json(at('/services/books'), { method: 'PUT', headers: auth(boss.token), body: JSON.stringify({ extension: EXT }) });
    assert(ok.status === 200 && ok.body.data.roles?.bookkeeper, `link: ${ok.status} ${JSON.stringify(ok.body)}`);
    const s = await status();
    assert(s.services.length === 1 && s.services[0].service === 'books' && s.services[0].version === '1.2.0' && s.services[0].roles.auditor, `status: ${JSON.stringify(s.services)}`);
  });

  let agentToken = '';
  let agentGaii = '';
  await test('the owner gives roles; an unknown role, a bad name and an outsider are refused', async () => {
    const give = (body: Record<string, string>, token = boss.token) => json(at('/grants'), { method: 'POST', headers: auth(token), body: JSON.stringify({ service: 'books', ...body }) });
    const unknown = await give({ role: 'manager', person: mate.name });
    assert(unknown.status === 400 && unknown.body?.error?.code === 'UNKNOWN_ROLE' && /bookkeeper/.test(unknown.body.error.message), `unknown: ${JSON.stringify(unknown.body?.error)}`);
    const badName = await give({ role: 'Book Keeper', person: mate.name });
    assert(badName.status === 400 && badName.body?.error?.code === 'INVALID_ROLE', `bad name: ${badName.status} ${badName.body?.error?.code}`);
    const outsider = await give({ role: 'auditor', person: stranger.name });
    assert(outsider.status === 400 && outsider.body?.error?.code === 'NOT_A_MEMBER', `outsider: ${outsider.status} ${outsider.body?.error?.code}`);
    const byMember = await give({ role: 'bookkeeper', person: mate.name }, mate.token);
    assert(byMember.status === 403, `a member gave themself a role: ${byMember.status}`);
    assert((await status()).grants.length === 0, 'the refusals left no grant');

    const agent = await makeAgent(BASE, mate, ['ext:invoke']);
    agentToken = agent.token;
    agentGaii = agent.gaii;
    const bodies: Array<Record<string, string>> = [{ role: 'bookkeeper', person: mate.name }, { role: 'auditor', person: mate.name }, { role: 'auditor', group: 'auditors' }, { role: 'bookkeeper', agent: agentGaii }];
    for (const body of bodies) {
      const r = await give(body);
      assert(r.status === 201 && r.body.data.granted === true, `grant ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    const again = await give({ role: 'auditor', person: mate.name });
    assert(again.status === 200 && again.body.data.granted === false, `a repeat: ${again.status}`);
    assert((await status()).grants.length === 4, 'four grants read back');
  });

  await test('the claim Central receives: the member\'s roles and org, the agent\'s intersection, the group\'s role', async () => {
    const mine = await callThrough(mate.token);
    assert(mine.sub === `${mate.name}@${String(mine.node)}` && mine.org === org
      && JSON.stringify(mine.roles) === JSON.stringify(['books:auditor', 'books:bookkeeper']), `member claim: ${JSON.stringify(mine)}`);
    const agents = await callThrough(agentToken);
    assert(agents.org === org && JSON.stringify(agents.roles) === JSON.stringify(['books:bookkeeper'])
      && (agents.act as { sub?: string })?.sub === agentGaii, `agent claim: ${JSON.stringify(agents)}`);
    const carols = await callThrough(carol.token);
    assert(JSON.stringify(carols.roles) === JSON.stringify(['books:auditor']), `group claim: ${JSON.stringify(carols)}`);
    const owners = await callThrough(boss.token);
    assert(owners.org === org && !('roles' in owners), `the owner holds no role: ${JSON.stringify(owners)}`);
  });

  await test('over MCP the organism\'s admin reads the roles and takes one away', async () => {
    const session = await openSession(BASE, (await makeAgent(BASE, admin, ['app:write'])).token);
    const st = await callTool(session, 'aimeat_app_msc_roles', { action: 'status', app_id: appId });
    assert(!st.isError && st.data.grants?.length === 4 && st.data.organism?.id === org, `status: ${st.text.slice(0, 300)}`);
    const rv = await callTool(session, 'aimeat_app_msc_roles', { action: 'revoke', app_id: appId, service: 'books', role: 'auditor', person: mate.name });
    assert(!rv.isError && rv.data.revoked === true, `revoke: ${rv.text.slice(0, 300)}`);
    const none = await callTool(session, 'aimeat_app_msc_roles', { action: 'revoke', app_id: appId, service: 'books', role: 'auditor', person: mate.name });
    assert(none.isError && /NOT_GRANTED/.test(none.text), `a second revoke: ${none.text.slice(0, 200)}`);
    const after = await callThrough(mate.token);
    assert(JSON.stringify(after.roles) === JSON.stringify(['books:bookkeeper']), `after the revoke: ${JSON.stringify(after)}`);
  });

  await test('a member who leaves the organism carries no roles and no org; the grant reads as lapsed', async () => {
    const out = await json(`/v1/organisms/${org}/members/${mate.name}`, { method: 'DELETE', headers: auth(boss.token) });
    assert(out.status === 200, `remove: ${out.status} ${JSON.stringify(out.body?.error)}`);
    // The extension still answers a signed-in person; the claim it sends names no role and no org.
    const claim = await callThrough(mate.token);
    assert(claim.sub && !('roles' in claim) && !('org' in claim), `a departed member's claim: ${JSON.stringify(claim)}`);
    const s = await status();
    const lapsed = s.grants.filter((x: { person?: string; agent?: string; lapsed?: string }) => (x.person === mate.name || x.agent === agentGaii) && x.lapsed);
    assert(lapsed.length === 2, `lapsed grants: ${JSON.stringify(s.grants)}`);
  });

  await test('every route refuses a stranger and a plain member, and the record reads the same after', async () => {
    const before = JSON.stringify(await status());
    for (const who of [stranger, carol]) {
      const read = await json(`/v1/apps/${appId}/msc-roles`, { headers: auth(who.token) });
      assert(read.status === 403, `${who.name} GET: ${read.status}`);
      const link = await json(`/v1/apps/${appId}/msc-roles/services/books`, { method: 'PUT', headers: auth(who.token), body: JSON.stringify({ extension: EXT }) });
      assert(link.status === 403, `${who.name} PUT: ${link.status}`);
      const unlink = await json(`/v1/apps/${appId}/msc-roles/services/books`, { method: 'DELETE', headers: auth(who.token) });
      assert(unlink.status === 403, `${who.name} DELETE: ${unlink.status}`);
      const grant = await json(`/v1/apps/${appId}/msc-roles/grants`, { method: 'POST', headers: auth(who.token), body: JSON.stringify({ service: 'books', role: 'bookkeeper', person: who.name }) });
      assert(grant.status === 403, `${who.name} grant: ${grant.status}`);
      const revoke = await json(`/v1/apps/${appId}/msc-roles/grants/revoke`, { method: 'POST', headers: auth(who.token), body: JSON.stringify({ service: 'books', role: 'auditor', group: 'auditors' }) });
      assert(revoke.status === 403, `${who.name} revoke: ${revoke.status}`);
    }
    assert(JSON.stringify(await status()) === before, 'the refusals changed nothing');
  });

  await test('every change is in the app\'s audit log; unlinking takes the grants with it', async () => {
    const un = await json(at('/services/books'), { method: 'DELETE', headers: auth(boss.token) });
    assert(un.status === 200 && un.body.data.grants_removed >= 2, `unlink: ${un.status} ${JSON.stringify(un.body)}`);
    const s = await status();
    assert(s.services.length === 0 && s.grants.length === 0, `after unlink: ${JSON.stringify(s)}`);
    const audit = await json(`/v1/apps/${encodeURIComponent(boss.name)}/${encodeURIComponent(FILE)}/audit`, { headers: auth(boss.token) });
    const actions = JSON.stringify(audit.body?.data ?? {});
    for (const a of ['msc.service_linked', 'msc.role_granted', 'msc.role_revoked', 'msc.service_unlinked']) {
      assert(actions.includes(a), `audit has ${a}: ${actions.slice(0, 400)}`);
    }
    const carols = await callThrough(carol.token);
    assert(!('roles' in carols) && carols.org === org, `no roles once unlinked: ${JSON.stringify(carols)}`);
  });

  central.close();
  finish();
})();
