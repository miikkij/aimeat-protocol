/**
 * @file test/e2e-app-errors.ts
 * @description E2E for an app's uncaught page errors, counted for its owner. A served app page carries
 *   the error reporter; what the reporter sends to POST /v1/signals/errors is counted into the app's
 *   record with personal data taken out; the owner reads it on REST, their agent through
 *   aimeat_app_manage action `errors` on the node MCP and through the tool's CLI handler run as itself,
 *   and clears it; the owner gets one notice for a new error.
 *
 *   Refusals: another owner reads nothing of the app (404 on REST, NOT_FOUND on MCP) and the record is
 *   unchanged after; an agent without signals:read is refused; no token is 401; a report for an unknown
 *   app, for another node's owner or of the wrong shape counts nothing.
 *
 *   The owner's switch (marks.errorReports): off over REST serves the app without the reporter and counts
 *   no report, and the read says so; another owner cannot switch it back (404) and the switch is read
 *   back unchanged; the owner's agent switches it on over MCP and reports count again.
 *
 *   The context and the overviews: a report's browser, sign-in state, failed loads and offline flag are
 *   read back without the User-Agent; the owner reads every app with errors on REST, the node MCP and the
 *   CLI handler, and another owner's overview holds none of it; the operator reads every app of the node
 *   on REST, MCP and CLI, and a non-operator is refused (403, MCP error), no token 401.
 *
 *   What is the browser's: an in-app browser's script and the ResizeObserver loop notice are not counted,
 *   a versioned library address reads back whole, and the served reporter carries the reload notice.
 *
 *   The operator's mark: the app leaves the operator's list on REST, the node MCP and the CLI handler, the
 *   owner's own list stays, a new error brings it back, a robot's error is apart from a person's, and a
 *   non-operator's mark is refused and changes nothing.
 * @version-history
 *   v1.4.0 — 2026-12-23 — Case 13: the operator's mark and the robots' errors.
 *   v1.3.0 — 2026-12-21 — Case 12: the browser's own errors, the library address, the reload notice.
 *   v1.2.0 — 2026-12-21 — Cases 9 to 11: the report's context, the owner's overview and the operator's.
 *   v1.1.0 — 2026-12-20 — Cases 7 and 8: the owner's per-app switch on REST and the node MCP.
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-errors

import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const APP = 'errors-demo.html';
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

async function makeOwner(prefix: string): Promise<{ name: string; token: string; ghii: string }> {
  const name = `${prefix}${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: name, password: 'ErrorsTest1234' }) });
  assert(reg.status === 201, `registration ${reg.status} ${JSON.stringify(reg.body)}`);
  const tok = await ownerSignIn(BASE, name, 'ErrorsTest1234');
  assert(tok.status === 200, `sign-in ${tok.status}`);
  return { name, token: tok.body.data.token as string, ghii: `${name}@${NODE_ID}` };
}

/** What the reporter sends: text/plain JSON, no credentials. */
async function report(body: Record<string, unknown>): Promise<number> {
  const res = await fetch(`${BASE}/v1/signals/errors`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  return res.status;
}

/** The reply to a report is sent before it is counted; read until the count arrives. */
async function readUntil(token: string, want: (d: any) => boolean): Promise<any> {
  for (let i = 0; i < 20; i++) {
    const r = await json(`/v1/apps/errors?filename=${APP}`, { headers: auth(token) });
    if (r.status === 200 && want(r.body.data)) return r.body.data;
    await new Promise((ok) => setTimeout(ok, 150));
  }
  return (await json(`/v1/apps/errors?filename=${APP}`, { headers: auth(token) })).body.data;
}

console.log('\n=== AIMEAT app errors E2E ===\n');

const owner = await makeOwner('errown');
const stranger = await makeOwner('errstr');
const page = Buffer.from('<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>e</title></head><body><h1>Errors demo</h1></body></html>').toString('base64');
const pub = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ filename: APP, name: 'Errors demo', description: 'errors e2e', content: page }) });
assert(pub.status === 201 || pub.status === 200, `publish ${pub.status} ${JSON.stringify(pub.body).slice(0, 300)}`);

await test('1. a served app page carries the error reporter, addressed to this node', async () => {
  const res = await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`);
  const html = await res.text();
  assert(res.status === 200, `serve ${res.status}`);
  assert(html.includes('<script data-aimeat-errors>'), 'no error reporter in the served page');
  assert(html.includes('/v1/signals/errors') && html.includes(JSON.stringify(owner.ghii)), 'the reporter does not name this node and the owner');
});

await test('2. a report is counted once per distinct error, with personal data taken out, and the owner is told once', async () => {
  const base = { o: owner.ghii, a: APP, k: 'error', s: `${BASE}/v1/apps/${owner.name}/${APP}?token=abc`, l: 7, c: 3 };
  assert(await report({ ...base, m: 'Cannot read x of undefined for bob@example.com', st: 'TypeError\n at f (https://x.example/a.js?k=1:7:3)' }) === 204, 'report status');
  await report({ ...base, m: 'Cannot read x of undefined for bob@example.com' });
  await report({ ...base, k: 'rejection', m: 'Network failed 4111111111111111' });
  const d = await readUntil(owner.token, (x) => x?.total === 3);
  assert(d.total === 3 && d.distinct === 2, `counts: ${JSON.stringify(d).slice(0, 400)}`);
  const first = (d.items as any[]).find(i => i.kind === 'error');
  assert(first.count === 2 && first.message === 'Cannot read x of undefined for <email>', `the error: ${JSON.stringify(first)}`);
  assert(!first.source.includes('token=') && !first.stack.includes('k=1'), 'a query string was kept');
  assert((d.items as any[]).some(i => i.message === 'Network failed <n>'), 'the card number was kept');
  // The notice is written after the count; read until it is there, then that there is one.
  let list: any[] = [];
  for (let i = 0; i < 20 && !list.some(n => n.type === 'app_error'); i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 150));
    list = ((await json('/v1/notifications?limit=20', { headers: auth(owner.token) })).body.data?.notifications ?? []) as any[];
  }
  assert(list.filter(n => n.type === 'app_error').length === 1, `notices: ${JSON.stringify(list.map(n => n.type))}`);
});

await test('3. the owner\'s agent reads it on the node MCP and through the CLI handler run as itself', async () => {
  const agent = await makeAgent(BASE, owner, ['signals:read', 'app:write']);
  const session = await openSession(BASE, agent.token, 'e2e-app-errors');
  const viaMcp = await callTool(session, 'aimeat_app_manage', { action: 'errors', filename: APP });
  assert(!viaMcp.isError && viaMcp.data?.distinct === 2, `MCP read: ${viaMcp.text.slice(0, 300)}`);
  const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_app_manage');
  assert(!!cli, 'aimeat_app_manage is in the CLI dispatch table');
  const viaCli = await cli!.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' }, { action: 'errors', filename: APP }) as any;
  assert(viaCli?.data?.distinct === 2, `CLI read: ${JSON.stringify(viaCli).slice(0, 300)}`);
});

await test('4. another owner reads nothing and changes nothing; no token and a missing permission are refused', async () => {
  expectRefusal(await json(`/v1/apps/errors?filename=${APP}`, { headers: auth(stranger.token) }), 404, 'NOT_FOUND');
  expectRefusal(await json(`/v1/apps/errors?filename=${APP}`, { method: 'DELETE', headers: auth(stranger.token) }), 404, 'NOT_FOUND');
  const strangerAgent = await makeAgent(BASE, stranger, ['signals:read']);
  const s = await openSession(BASE, strangerAgent.token, 'e2e-app-errors-stranger');
  const other = await callTool(s, 'aimeat_app_manage', { action: 'errors', filename: APP });
  assert(other.isError && /NOT_FOUND/.test(other.text), `the stranger's MCP read: ${other.text.slice(0, 200)}`);
  const narrow = await makeAgent(BASE, owner, ['memory:read']);
  expectRefusal(await json(`/v1/apps/errors?filename=${APP}`, { headers: auth(narrow.token) }), 403);
  assert((await json(`/v1/apps/errors?filename=${APP}`)).status === 401, 'no token was let in');
  const still = await readUntil(owner.token, () => true);
  assert(still.distinct === 2, `the record changed after the refusals: ${JSON.stringify(still).slice(0, 200)}`);
});

await test('5. a report for an unknown app, another node\'s owner or of the wrong shape counts nothing', async () => {
  assert(await report({ o: owner.ghii, a: 'no-such-app.html', m: 'x' }) === 204, 'unknown app status');
  await report({ o: `${owner.name}@another-node`, a: APP, m: 'foreign' });
  await report({ o: owner.ghii, a: APP });
  await new Promise((ok) => setTimeout(ok, 300));
  const d = await readUntil(owner.token, () => true);
  assert(d.total === 3 && !(d.items as any[]).some(i => i.message === 'foreign'), `counted something: ${JSON.stringify(d).slice(0, 300)}`);
});

await test('6. the owner clears the list, and a new error shows again', async () => {
  const cleared = await json(`/v1/apps/errors?filename=${APP}`, { method: 'DELETE', headers: auth(owner.token) });
  assert(cleared.status === 200 && cleared.body.data.cleared === 2, `clear ${cleared.status} ${JSON.stringify(cleared.body).slice(0, 200)}`);
  assert((await readUntil(owner.token, (x) => x?.distinct === 0)).distinct === 0, 'the list was not emptied');
  await report({ o: owner.ghii, a: APP, k: 'error', m: 'After the fix', l: 1 });
  const d = await readUntil(owner.token, (x) => x?.distinct === 1);
  assert(d.items[0].message === 'After the fix', `after clear: ${JSON.stringify(d).slice(0, 200)}`);
});

await test('7. the owner switches the app\'s reporter off: no reporter served, no report counted, the read says so', async () => {
  const off = await json(`/v1/apps/${APP}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ marks: { errorReports: false } }) });
  assert(off.status === 200, `switch off ${off.status} ${JSON.stringify(off.body).slice(0, 300)}`);
  const html = await (await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`)).text();
  assert(!html.includes('data-aimeat-errors'), 'the reporter is still served after the switch');
  assert(await report({ o: owner.ghii, a: APP, k: 'error', m: 'While switched off', l: 2 }) === 204, 'report status');
  await new Promise((ok) => setTimeout(ok, 300));
  const d = await readUntil(owner.token, () => true);
  assert(d.collecting?.app === false && d.collecting?.node === true, `collecting: ${JSON.stringify(d.collecting)}`);
  assert(!(d.items as any[]).some(i => i.message === 'While switched off'), `a report was counted while off: ${JSON.stringify(d).slice(0, 300)}`);
});

await test('8. another owner cannot switch it back; the owner\'s agent does over MCP, and reports count again', async () => {
  expectRefusal(await json(`/v1/apps/${APP}`, { method: 'PATCH', headers: auth(stranger.token), body: JSON.stringify({ marks: { errorReports: true } }) }), 404);
  const still = await readUntil(owner.token, () => true);
  assert(still.collecting?.app === false, `another owner changed the switch: ${JSON.stringify(still.collecting)}`);
  const agent = await makeAgent(BASE, owner, ['signals:read', 'app:write']);
  const session = await openSession(BASE, agent.token, 'e2e-app-errors-switch');
  const on = await callTool(session, 'aimeat_app_manage', { action: 'marks', filename: APP, errorReports: true });
  assert(!on.isError && on.data?.marks?.errorReports === true, `MCP switch on: ${on.text.slice(0, 300)}`);
  const html = await (await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`)).text();
  assert(html.includes('data-aimeat-errors'), 'the reporter is not served after switching back on');
  await report({ o: owner.ghii, a: APP, k: 'error', m: 'Back on', l: 3 });
  const d = await readUntil(owner.token, (x) => (x?.items ?? []).some((i: any) => i.message === 'Back on'));
  assert(d.collecting?.app === true && (d.items as any[]).some(i => i.message === 'Back on'), `after switching on: ${JSON.stringify(d).slice(0, 300)}`);
});

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36';

await test('9. a report says the browser, the sign-in state, the failed loads and offline; the owner reads them back', async () => {
  const res = await fetch(`${BASE}/v1/signals/errors`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': CHROME },
    body: JSON.stringify({ o: owner.ghii, a: APP, k: 'error', m: 'AIMEAT is not defined', l: 9, si: 2, off: 1,
      fl: [{ u: `${BASE}/v1/libs/aimeat-auth.js?v=bob@example.com`, s: 0 }, { u: `${BASE}/v1/libs/aimeat-data.js`, s: 502 }] }),
  });
  assert(res.status === 204, `report status ${res.status}`);
  const d = await readUntil(owner.token, (x) => (x?.items ?? []).some((i: any) => i.message === 'AIMEAT is not defined'));
  const item = (d.items as any[]).find(i => i.message === 'AIMEAT is not defined');
  assert(item?.browsers?.['Chrome 131 · Windows · desktop'] === 1, `browsers: ${JSON.stringify(item?.browsers)}`);
  assert(item.who?.owner === 1 && item.offline === 1, `who and offline: ${JSON.stringify(item)}`);
  assert(item.failed_loads?.[0]?.url === `${BASE}/v1/libs/aimeat-auth.js` && item.failed_loads[0].status === 0 && item.failed_loads[1]?.status === 502,
    `failed loads: ${JSON.stringify(item.failed_loads)}`);
  assert(!JSON.stringify(item).includes('Mozilla') && !JSON.stringify(item).includes('bob@'), 'the User-Agent or an address was kept');
});

await test('10. every app of the owner with errors in one read: REST, the node MCP and the CLI handler; another owner sees none of it', async () => {
  const r = await json('/v1/apps/errors', { headers: auth(owner.token) });
  assert(r.status === 200, `overview ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const mine = (r.body.data.apps as any[]).find(a => a.app === APP);
  assert(mine?.owner === owner.name && mine.distinct >= 1 && mine.items[0]?.message === 'AIMEAT is not defined' && !('stack' in mine.items[0]),
    `the owner's overview: ${JSON.stringify(r.body.data).slice(0, 400)}`);
  assert(String(mine.url).includes(`/v1/appcat?app=${encodeURIComponent(`${owner.name}/${APP}`)}&section=errors`), `url: ${mine.url}`);
  const agent = await makeAgent(BASE, owner, ['signals:read']);
  const session = await openSession(BASE, agent.token, 'e2e-app-errors-overview');
  const viaMcp = await callTool(session, 'aimeat_app_manage', { action: 'errors' });
  assert(!viaMcp.isError && (viaMcp.data?.apps ?? []).some((a: any) => a.app === APP), `MCP overview: ${viaMcp.text.slice(0, 300)}`);
  const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_app_manage')!;
  const viaCli = await cli.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' }, { action: 'errors' }) as any;
  assert((viaCli?.data?.apps ?? []).some((a: any) => a.app === APP), `CLI overview: ${JSON.stringify(viaCli).slice(0, 300)}`);
  const theirs = await json('/v1/apps/errors', { headers: auth(stranger.token) });
  assert(theirs.status === 200 && theirs.body.data.apps.length === 0, `the other owner's overview: ${JSON.stringify(theirs.body).slice(0, 300)}`);
  const strangerAgent = await makeAgent(BASE, stranger, ['signals:read']);
  const s = await openSession(BASE, strangerAgent.token, 'e2e-app-errors-overview-stranger');
  const other = await callTool(s, 'aimeat_app_manage', { action: 'errors' });
  assert(!other.isError && (other.data?.apps ?? []).length === 0, `the other owner's MCP overview: ${other.text.slice(0, 300)}`);
});

await test('11. the operator reads every app of the node with errors; a non-operator is refused on REST and MCP', async () => {
  // The first owner of a fresh node is its operator; the second is not.
  const r = await json('/v1/admin/app-errors', { headers: auth(owner.token) });
  assert(r.status === 200, `operator read ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const row = (r.body.data.apps as any[]).find(a => a.app === APP && a.owner === owner.name);
  assert(!!row && row.items.some((i: any) => i.failed_loads?.length === 2), `the operator's view: ${JSON.stringify(r.body.data).slice(0, 400)}`);
  assert(typeof r.body.data.records === 'number' && r.body.data.truncated === false, `records and truncated: ${JSON.stringify(r.body.data).slice(0, 200)}`);
  expectRefusal(await json('/v1/admin/app-errors', { headers: auth(stranger.token) }), 403);
  assert((await json('/v1/admin/app-errors')).status === 401, 'no token was let in');
  const opAgent = await makeAgent(BASE, owner, ['operator:admin']);
  const opSession = await openSession(BASE, opAgent.token, 'e2e-app-errors-operator');
  const viaMcp = await callTool(opSession, 'aimeat_admin_app_errors', {});
  assert(!viaMcp.isError && (viaMcp.data?.apps ?? []).some((a: any) => a.app === APP), `operator MCP: ${viaMcp.text.slice(0, 300)}`);
  const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_admin_app_errors');
  assert(!!cli, 'aimeat_admin_app_errors is in the CLI dispatch table');
  const viaCli = await cli!.handler({ client: new AimeatClient(BASE, opAgent.token), config: {} as never, agentPath: 'e2e' }, { limit: 50 }) as any;
  assert((viaCli?.data?.apps ?? []).some((a: any) => a.app === APP), `operator CLI: ${JSON.stringify(viaCli).slice(0, 300)}`);
  const strangerOp = await makeAgent(BASE, stranger, ['signals:read']);
  const s = await openSession(BASE, strangerOp.token, 'e2e-app-errors-nonop');
  const refused = await callTool(s, 'aimeat_admin_app_errors', {});
  assert(refused.isError, `a non-operator's MCP read was answered: ${refused.text.slice(0, 200)}`);
});

await test('12. the browser\'s own errors are not counted; a versioned library address reads back whole; the page carries the reload notice', async () => {
  // As seen on aimeat.io 2026-12-20 and 21: an in-app browser's script, the ResizeObserver notice, a WebGL failure in three-world.
  await report({ o: owner.ghii, a: APP, k: 'error', m: 'Uncaught Error: Error invoking postMessage: Java object is gone', s: 'iabjs://navigation_performance_logger_android', l: 1, c: 11722,
    st: 'Error: Error invoking postMessage: Java object is gone\nat sendDataToNative (iabjs://navigation_performance_logger_android:1:11722)' });
  await report({ o: owner.ghii, a: APP, k: 'error', m: 'ResizeObserver loop completed with undelivered notifications.', s: `${BASE}/`, l: 0, c: 0 });
  await report({ o: owner.ghii, a: APP, k: 'error', m: 'Uncaught Error: THREE.WebGLRenderer: Error creating WebGL context.', s: `${BASE}/lib/three-world@1.min.js`, l: 4111, c: 24152,
    st: `Error: THREE.WebGLRenderer: Error creating WebGL context.\nat new ff (${BASE}/lib/three-world@1.min.js:4111:24152)` });
  // The WebGL report is the app's and is written after the two before it, so once it is there the others were decided.
  const d = await readUntil(owner.token, (x) => (x?.items ?? []).some((i: any) => /WebGL/.test(i.message)));
  const gl = (d.items as any[]).find(i => /WebGL/.test(i.message));
  assert(gl?.source === `${BASE}/lib/three-world@1.min.js` && gl.stack.includes('three-world@1.min.js:4111:24152'), `the library address: ${JSON.stringify(gl)}`);
  assert(!(d.items as any[]).some(i => /Java object is gone|ResizeObserver loop/.test(i.message)), `a browser's error was counted: ${JSON.stringify(d.items.map((i: any) => i.message))}`);
  const html = await (await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`)).text();
  assert(html.includes('data-aimeat-reload') && html.includes('Lataa sivu uudelleen'), 'the served reporter has no reload notice');
});

await test('13. the operator marks an app as looked at: it leaves the operator\'s list, stays on the owner\'s, and returns with a new error', async () => {
  // An owner who is not the operator, so that the operator's mark lands on another person's record.
  const file = 'review-demo.html';
  const p = await json('/v1/apps', { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ filename: file, name: 'Review demo', description: 'errors e2e', content: page }) });
  assert(p.status === 201, `publish ${p.status}`);
  const send = (m: string, ua: string) => fetch(`${BASE}/v1/signals/errors`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': ua }, body: JSON.stringify({ o: stranger.ghii, a: file, k: 'error', m, l: 1 }) });
  const list = async (): Promise<any> => (await json('/v1/admin/app-errors', { headers: auth(owner.token) })).body.data;
  const rowOf = (d: any) => (d.apps as any[]).find(a => a.app === file && a.owner === stranger.name);
  const until = async (want: (d: any) => boolean): Promise<any> => {
    for (let i = 0; i < 20; i++) { const d = await list(); if (want(d)) return d; await new Promise((ok) => setTimeout(ok, 150)); }
    return list();
  };
  await send('A person met this', CHROME);
  await send('A robot met this', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)');
  const row = rowOf(await until((d) => rowOf(d)?.distinct === 1 && rowOf(d)?.robots?.distinct === 1));
  assert(row?.items?.length === 1 && row.items[0].message === 'A person met this' && row.robots.items[0]?.message === 'A robot met this', `people and robots: ${JSON.stringify(row).slice(0, 500)}`);

  const mark = { owner: stranger.name, app: file, until: row.last_seen };
  expectRefusal(await json('/v1/admin/app-errors/review', { method: 'POST', headers: auth(stranger.token), body: JSON.stringify(mark) }), 403);
  assert((await json('/v1/admin/app-errors/review', { method: 'POST', body: JSON.stringify(mark) })).status === 401, 'no token was let in');
  const plain = await openSession(BASE, (await makeAgent(BASE, stranger, ['signals:read', 'app:write'])).token, 'e2e-app-errors-review-nonop');
  const overMcp = await callTool(plain, 'aimeat_admin_app_errors_review', mark);
  assert(overMcp.isError, 'a non-operator marked it over MCP');
  const kept = await json('/v1/admin/app-errors', { headers: auth(owner.token) });
  assert(kept.status === 200 && rowOf(kept.body.data)?.distinct === 1, 'a refused mark changed the list');
  expectRefusal(await json('/v1/admin/app-errors/review', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ owner: stranger.name, app: 'no-such.html' }) }), 404, 'NOT_FOUND');
  expectRefusal(await json('/v1/admin/app-errors/review', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ owner: stranger.name }) }), 400);
  const still = await json('/v1/admin/app-errors', { headers: auth(owner.token) });
  assert(still.status === 200 && rowOf(still.body.data)?.distinct === 1, 'a refused mark took the app off the list');

  // REST and MCP name the app without its .html ending, as every app field may.
  const bare = { ...mark, app: 'review-demo' };
  const done = await json('/v1/admin/app-errors/review', { method: 'POST', headers: auth(owner.token), body: JSON.stringify(bare) });
  assert(done.status === 200 && done.body.data.app === file && done.body.data.reviewed_at === row.last_seen, `mark ${done.status} ${JSON.stringify(done.body).slice(0, 200)}`);
  const gone = await list();
  assert(!rowOf(gone) && gone.reviewed_apps >= 1, 'the marked app is still on the operator\'s list');
  const theirs = await json(`/v1/apps/errors?filename=${file}`, { headers: auth(stranger.token) });
  assert(theirs.body.data.distinct === 2 && !JSON.stringify(theirs.body.data).includes('reviewed_at'), `the owner's list: ${JSON.stringify(theirs.body.data).slice(0, 300)}`);

  await send('A new one', CHROME);
  const back = rowOf(await until((d) => !!rowOf(d)));
  assert(back?.distinct === 1 && back.items[0].message === 'A new one' && back.robots.distinct === 0, `after a new error: ${JSON.stringify(back).slice(0, 400)}`);

  const opAgent = await makeAgent(BASE, owner, ['operator:admin']);
  const op = await openSession(BASE, opAgent.token, 'e2e-app-errors-review');
  const viaMcp = await callTool(op, 'aimeat_admin_app_errors_review', { ...bare, until: back.last_seen });
  assert(!viaMcp.isError && viaMcp.data?.app === file && !rowOf(await list()), `MCP mark: ${viaMcp.text.slice(0, 200)}`);
  await send('One more', CHROME);
  const again = rowOf(await until((d) => !!rowOf(d)));
  const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_admin_app_errors_review');
  assert(!!cli && !!again, 'the CLI tool or the new error is missing');
  await cli!.handler({ client: new AimeatClient(BASE, opAgent.token), config: {} as never, agentPath: 'e2e' }, { ...mark, until: again.last_seen });
  assert(!rowOf(await list()), 'the CLI mark left the app on the list');
});

finish();
