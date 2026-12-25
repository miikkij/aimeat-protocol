/**
 * @file test/e2e-ext-caller-scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension called by an app, an agent or an ecosystem app gets from ctx.files.read and
 *   ctx.datapackage.publish what that caller's own permissions allow, as the direct routes do
 *   (GET /v1/pub asks storage:read for a file that is not public, POST /v1/datapackages asks
 *   storage:write and memory:write).
 *
 *   Setup: alice publishes an extension and apps; bob uses them and holds a private file, one opened to
 *   his own agents and a public one;
 *   bob also has an extension of his own with the same actions, an app of his own, agents and an
 *   ecosystem app; carol is a third account.
 *
 *   READ   — alice's extension, called for bob: refused without storage:read (app, agent on REST and MCP,
 *            ecosystem app), allowed with it, a public file always, bob in person always, carol never.
 *   OWN    — bob's own extension keeps reading for bob's own agent and bob's own app without the word;
 *            alice's app and an ecosystem app are asked for it there too.
 *   PUBLISH — refused without both words, and bob's package list and the package address show nothing
 *            after it; allowed with both, and an anonymous reader gets the published package.
 *            ctx.datapackage.fail, which writes the package's pointer, is refused the same way.
 *   ROWS   — a private package in bob's own extension: alice's app and an ecosystem app need the word,
 *            bob, his agent and his own app do not; a public package needs none.
 * @structure setup · read · own extension · publish · rows
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ext-caller-scopes
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { assert, expectRefusal, BASE, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { approveApp } from './helpers/app-grant.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const EXT = `ecsalice${stamp}`;
const OWN = `ecsbob${stamp}`;
const PRIVATE_KEY = 'papers/private.txt';
/** Opened by bob to his own agents and ecosystem apps: a private file admits no identity but his own. */
const SHARED_KEY = 'papers/shared.txt';
const PUBLIC_KEY = 'papers/public.txt';
const PRIVATE_TEXT = `private-${stamp}`;
const SHARED_TEXT = `shared-${stamp}`;
const PUBLIC_TEXT = `public-${stamp}`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (text: string) => Buffer.from(text).toString('base64');
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 500)}`;

const scripts = {
  read: `export default async function(ctx, input){
    var f = await ctx.files.read(input.ref);
    return { found: !!f, base64: f ? f.base64 : null };
  }`,
  publish: `export default async function(ctx, input){
    return await ctx.datapackage.publish({ name: input.name, changes: 'made by an action', visibility: input.visibility || 'public',
      resources: [{ name: 'rows', rows: [{ id: 'r1', n: 1 }], schema: 'infer' }] });
  }`,
  rows: `export default async function(ctx, input){
    var p = await ctx.datapackage.open(input.ref);
    var r = await ctx.datapackage.rows(input.ref, 'rows');
    return { opened: !!p, rows: r ? r.rows : null };
  }`,
  fail: `export default async function(ctx, input){
    await ctx.datapackage.fail(input.name, 'the source did not answer');
    return { noted: true };
  }`,
};
const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'reads a file and publishes a package for its caller', author: 'e2e' },
  actions: Object.keys(scripts).map(id => ({ id, method: 'POST', path: `/${id}`, script: id })),
  config: { public_access: { default: true } },
  limits: { timeout_ms: 10000, max_api_calls: 8 },
});

let alice: RegisteredOwner, bob: RegisteredOwner, carol: RegisteredOwner;
/** Alice's app as bob approved it, by the words bob gave it. */
const app: Record<string, string> = {};
let bobsApp = '';
let narrow: McpAgent, reader: McpAgent, writer: McpAgent;
const eco: Record<string, string> = {};

async function install(token: string, name: string): Promise<void> {
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(token), body: JSON.stringify({ manifest: manifest(name), scripts }) });
  assert(inst.status === 201, `install ${name}: ${show(inst)}`);
  const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(token) });
  assert(act.status === 200, `activate ${name}: ${show(act)}`);
}
async function publishApp(owner: RegisteredOwner, filename: string): Promise<string> {
  const r = await json('/v1/apps', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({
    filename, content: b64('<!DOCTYPE html><html><body>app</body></html>'), name: filename, description: 'An app a test acts as', category: 'utility' }) });
  assert(r.status === 201, `publish ${filename}: ${show(r)}`);
  return `${owner.name}/${filename}`;
}
/** One app per word list, so one approval never widens another. */
async function aliceAppFor(label: string, scope: string): Promise<void> {
  const id = await publishApp(alice, `ecs-${label}-${stamp}.html`);
  app[label] = (await approveApp(BASE, { app: id, scope, token: bob.token })).access_token;
}
async function ecosystemFor(label: string, scopes: string[]): Promise<void> {
  const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST',
    body: JSON.stringify({ owner: bob.name, app: `ecs${label}${stamp}`, display_name: 'Caller scopes', public_key: `ecs-key-${label}-${stamp}`, scopes }) });
  assert(hello.status === 200, `hello: ${show(hello)}`);
  const ok = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, { method: 'POST', headers: auth(bob.token),
    body: JSON.stringify({ action: 'approve', scopes }) });
  assert(ok.status === 200, `approve: ${show(ok)}`);
  const tok = await json('/v1/ecosystem-apps/token', { method: 'POST',
    body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
  assert(tok.status === 200 && tok.body.access_token, `eco token: ${show(tok)}`);
  eco[label] = tok.body.access_token as string;
}

const invoke = (token: string, ext: string, action: string, input: unknown) =>
  json(`/v1/ext/${ext}/${action}`, { method: 'POST', headers: auth(token), body: JSON.stringify(input) });
async function invokeMcp(agent: McpAgent, ext: string, action: string, input: unknown): Promise<{ isError: boolean; text: string }> {
  const r = await callTool(await openSession(BASE, agent.token), 'aimeat_extension_invoke', { extension_name: ext, action_id: action, input });
  return { isError: r.isError, text: r.text };
}
const privateRef = () => `${bob.ghii}/${PRIVATE_KEY}`;
const sharedRef = () => `${bob.ghii}/${SHARED_KEY}`;
const publicRef = () => `${bob.ghii}/${PUBLIC_KEY}`;

/** 403 SCOPE_DENIED naming the word, and the file's bytes nowhere in the answer. */
function refusedFor(r: { status: number; body: any }, word: string, who: string): void {
  assert(r.status === 403 && r.body?.error?.details?.reason === 'SCOPE_DENIED', `${who}: expected 403 SCOPE_DENIED, got ${show(r)}`);
  assert(decodeURIComponent(r.body.error.message).includes(word), `${who}: the refusal names ${word}: ${r.body.error.message}`);
  for (const text of [PRIVATE_TEXT, SHARED_TEXT]) assert(!JSON.stringify(r.body).includes(b64(text)), `${who}: the refusal carries the file`);
}
function readOk(r: { status: number; body: any }, text: string, who: string): void {
  assert(r.status === 200 && r.body?.data?.base64 === b64(text), `${who}: expected the file, got ${show(r)}`);
}
/** Bob's packages by name, as bob reads them, and the address an anonymous reader opens. */
async function packageSeen(name: string): Promise<{ listed: boolean; anonymous: number }> {
  const list = await json('/v1/datapackages', { headers: auth(bob.token) });
  assert(list.status === 200, `bob's package list: ${show(list)}`);
  const anonymous = await json(`/v1/datapackages/${bob.name}/${name}`);
  return { listed: JSON.stringify(list.body.data.packages).includes(name), anonymous: anonymous.status };
}

await test('Setup: three accounts, two extensions, apps, agents and ecosystem apps with different permissions', async () => {
  alice = await registerOwner(BASE, `ecsa${stamp}`);
  bob = await registerOwner(BASE, `ecsb${stamp}`);
  carol = await registerOwner(BASE, `ecsc${stamp}`);
  for (const [key, text, visibility] of [[PRIVATE_KEY, PRIVATE_TEXT, 'private'], [SHARED_KEY, SHARED_TEXT, 'owner'], [PUBLIC_KEY, PUBLIC_TEXT, 'public']] as const) {
    const put = await json('/v1/storage', { method: 'POST', headers: auth(bob.token),
      body: JSON.stringify({ key, data: b64(text), mime_type: 'text/plain', visibility }) });
    assert(put.status === 201, `store ${key}: ${show(put)}`);
  }
  await install(alice.token, EXT);
  await install(bob.token, OWN);
  await aliceAppFor('narrow', 'ext:invoke');
  await aliceAppFor('reader', 'ext:invoke storage:read');
  await aliceAppFor('half', 'ext:invoke storage:write');
  await aliceAppFor('writer', 'ext:invoke storage:write memory:write');
  const own = await publishApp(bob, `ecs-own-${stamp}.html`);
  bobsApp = (await approveApp(BASE, { app: own, scope: 'ext:invoke', token: bob.token })).access_token;
  narrow = await makeAgent(BASE, bob, ['ext:invoke'], `ecsn${stamp}`);
  reader = await makeAgent(BASE, bob, ['ext:invoke', 'storage:read'], `ecsr${stamp}`);
  writer = await makeAgent(BASE, bob, ['ext:invoke', 'storage:write', 'memory:write', 'publish:public'], `ecsw${stamp}`);
  await ecosystemFor('narrow', ['ext:invoke']);
  await ecosystemFor('reader', ['ext:invoke', 'storage:read']);
});

console.log('\nctx.files.read in another account\'s extension');

await test('The direct route refuses the same app the same file (the rule the extension follows)', async () => {
  const r = await json(`/v1/pub/${encodeURIComponent(bob.ghii)}/${PRIVATE_KEY}`, { headers: auth(app.narrow) });
  assert(r.status === 403, `expected 403, got ${show(r)}`);
});
await test('An app without storage:read gets no private file through the extension', async () => {
  refusedFor(await invoke(app.narrow, EXT, 'read', { ref: privateRef() }), 'storage:read', 'app');
  refusedFor(await invoke(app.narrow, EXT, 'read', { ref: PRIVATE_KEY }), 'storage:read', 'app, bare key');
});
await test('An agent without storage:read gets none, on REST and on MCP, and the refusal has the one-press address', async () => {
  const r = await invoke(narrow.token, EXT, 'read', { ref: sharedRef() });
  refusedFor(r, 'storage:read', 'agent');
  assert(/\/v1\/allow\?agent=/.test(r.body.error.message), `the one-press address: ${r.body.error.message}`);
  const m = await invokeMcp(narrow, EXT, 'read', { ref: sharedRef() });
  assert(m.isError && m.text.includes('/v1/allow?agent=') && !m.text.includes(b64(SHARED_TEXT)), `MCP: ${m.text.slice(0, 400)}`);
});
await test('An ecosystem app without storage:read gets none', async () => {
  refusedFor(await invoke(eco.narrow, EXT, 'read', { ref: sharedRef() }), 'storage:read', 'ecosystem app');
});
await test('With storage:read the app, the ecosystem app and the agent (REST and MCP) read the file', async () => {
  readOk(await invoke(app.reader, EXT, 'read', { ref: privateRef() }), PRIVATE_TEXT, 'app');
  readOk(await invoke(eco.reader, EXT, 'read', { ref: sharedRef() }), SHARED_TEXT, 'ecosystem app');
  readOk(await invoke(reader.token, EXT, 'read', { ref: sharedRef() }), SHARED_TEXT, 'agent');
  const m = await invokeMcp(reader, EXT, 'read', { ref: sharedRef() });
  assert(!m.isError && m.text.includes(b64(SHARED_TEXT)), `MCP: ${m.text.slice(0, 400)}`);
});
await test('A public file is read without the word, by the app, the agent and the ecosystem app', async () => {
  for (const [who, token] of [['app', app.narrow], ['agent', narrow.token], ['ecosystem app', eco.narrow]] as const) {
    readOk(await invoke(token, EXT, 'read', { ref: publicRef() }), PUBLIC_TEXT, who);
  }
});
await test('Bob in person reads his file through the extension, and carol does not', async () => {
  readOk(await invoke(bob.token, EXT, 'read', { ref: privateRef() }), PRIVATE_TEXT, 'bob');
  const c = await invoke(carol.token, EXT, 'read', { ref: privateRef() });
  // The script does not catch the refused read, so the call ends as the script's own error, which names it.
  expectRefusal(c, 500, 'EXTENSION_ERROR');
  assert(!JSON.stringify(c.body).includes(b64(PRIVATE_TEXT)) && /no_matching_consent/.test(c.body.error?.message ?? ''), `carol: ${show(c)}`);
  // After the refusal the file is as it was: bob opens it directly, and carol still does not.
  const file = `/v1/pub/${encodeURIComponent(bob.ghii)}/${PRIVATE_KEY}`;
  const his = await fetch(`${BASE}${file}`, { headers: { Authorization: `Bearer ${bob.token}` } });
  assert(his.status === 200 && await his.text() === PRIVATE_TEXT, `bob's file after the refusal: ${his.status}`);
  const hers = await json(file, { headers: auth(carol.token) });
  assert(hers.status === 404, `carol on the direct route: ${show(hers)}`);
});

console.log('\nctx.files.read in the caller\'s own extension');

await test('Bob\'s own agent and bob\'s own app read through bob\'s extension without the word, as before', async () => {
  readOk(await invoke(narrow.token, OWN, 'read', { ref: sharedRef() }), SHARED_TEXT, 'own agent');
  readOk(await invoke(bobsApp, OWN, 'read', { ref: privateRef() }), PRIVATE_TEXT, 'own app');
});
await test('Another person\'s app and an ecosystem app are asked for the word there too', async () => {
  refusedFor(await invoke(app.narrow, OWN, 'read', { ref: privateRef() }), 'storage:read', 'alice\'s app');
  refusedFor(await invoke(eco.narrow, OWN, 'read', { ref: sharedRef() }), 'storage:read', 'ecosystem app');
  readOk(await invoke(app.reader, OWN, 'read', { ref: privateRef() }), PRIVATE_TEXT, 'alice\'s app with the word');
});

console.log('\nctx.datapackage.publish and fail');

await test('An app without both words publishes no package, and none is there after it', async () => {
  for (const [label, word] of [['narrow', 'storage:write'], ['half', 'memory:write']] as const) {
    const name = `ecs-${label}-${stamp}`;
    refusedFor(await invoke(app[label], EXT, 'publish', { name }), word, `app ${label}`);
    const seen = await packageSeen(name);
    assert(!seen.listed && seen.anonymous === 404, `app ${label} left a package: ${JSON.stringify(seen)}`);
  }
});
await test('An agent without the words publishes none, on REST and on MCP, in either extension', async () => {
  for (const ext of [EXT, OWN]) {
    const name = `ecs-agent-${ext}`;
    refusedFor(await invoke(narrow.token, ext, 'publish', { name }), 'storage:write', `agent in ${ext}`);
    const m = await invokeMcp(narrow, ext, 'publish', { name });
    assert(m.isError && m.text.includes('/v1/allow?agent='), `MCP in ${ext}: ${m.text.slice(0, 400)}`);
    const seen = await packageSeen(name);
    assert(!seen.listed && seen.anonymous === 404, `the agent left a package: ${JSON.stringify(seen)}`);
  }
});
await test('An ecosystem app without the words publishes none', async () => {
  const name = `ecs-eco-${stamp}`;
  refusedFor(await invoke(eco.reader, EXT, 'publish', { name }), 'storage:write', 'ecosystem app');
  const seen = await packageSeen(name);
  assert(!seen.listed && seen.anonymous === 404, `the ecosystem app left a package: ${JSON.stringify(seen)}`);
});
await test('A failure note is refused the same way and leaves no pointer', async () => {
  const name = `ecs-fail-${stamp}`;
  refusedFor(await invoke(app.narrow, EXT, 'fail', { name }), 'storage:write', 'app');
  const files = await json('/v1/storage?limit=200', { headers: auth(bob.token) });
  assert(files.status === 200 && !JSON.stringify(files.body.data).includes(name), `a pointer was written: ${show(files)}`);
});
await test('With both words the app, the agent and bob in person publish, and anyone reads the package', async () => {
  for (const [who, token] of [['app', app.writer], ['agent', writer.token], ['bob', bob.token]] as const) {
    const name = `ecs-ok-${who}-${stamp}`;
    const r = await invoke(token, EXT, 'publish', { name });
    assert(r.status === 200, `${who}: ${show(r)}`);
    const seen = await packageSeen(name);
    assert(seen.listed && (seen.anonymous === 200 || r.body.data.publishRequest), `${who}: ${JSON.stringify(seen)} ${show(r)}`);
  }
});

console.log('\nctx.datapackage.open and rows in the caller\'s own extension');

await test('Another person\'s app and an ecosystem app read bob\'s private package only with storage:read', async () => {
  const name = `ecs-private-${stamp}`;
  const made = await invoke(bob.token, OWN, 'publish', { name, visibility: 'private' });
  assert(made.status === 200, `bob publishes a private package: ${show(made)}`);
  const ref = { ref: `pkg:${bob.name}/${name}` };
  const read = (r: { status: number; body: any }, who: string) =>
    assert(r.status === 200 && r.body?.data?.opened === true && r.body.data.rows?.[0]?.id === 'r1', `${who}: expected the rows, got ${show(r)}`);
  for (const [who, token] of [['alice\'s app', app.narrow], ['ecosystem app', eco.narrow]] as const) {
    const r = await invoke(token, OWN, 'rows', ref);
    expectRefusal(r, 500, 'EXTENSION_ERROR');
    assert(/Access denied for data package/.test(r.body.error.message) && /storage:read/.test(r.body.error.message) && !JSON.stringify(r.body).includes('r1'), `${who}: ${show(r)}`);
  }
  read(await invoke(app.reader, OWN, 'rows', ref), 'alice\'s app with the word');
  read(await invoke(eco.reader, OWN, 'rows', ref), 'ecosystem app with the word');
  read(await invoke(narrow.token, OWN, 'rows', ref), 'bob\'s own agent, as before');
  read(await invoke(bobsApp, OWN, 'rows', ref), 'bob\'s own app, as before');
  read(await invoke(bob.token, OWN, 'rows', ref), 'bob in person');
  const pub = `ecs-open-${stamp}`;
  assert((await invoke(bob.token, OWN, 'publish', { name: pub })).status === 200, 'bob publishes a public package');
  read(await invoke(app.narrow, OWN, 'rows', { ref: `pkg:${bob.name}/${pub}` }), 'alice\'s app, a public package');
});

finish();
