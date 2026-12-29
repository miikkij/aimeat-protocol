/**
 * @file test/e2e-ext-caller-scopes-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The upgrade case of e2e-ext-caller-scopes.ts: what called an extension that reads files or
 *   publishes data packages before the extension asked its caller's permissions keeps working after the
 *   update (services/scope-keep/caller-scope-keep.ts), and what is made after it is asked.
 *
 *   The suite starts its own node twice on one database. On the first start alice publishes an extension
 *   and apps, and bob uses them with apps, agents, an ecosystem app and access tokens that hold ext:invoke
 *   alone, as an earlier version let them. Each program calls both actions in a way the new rule still
 *   allows (a public file, and a release that only checks), so the node records the calls by itself. The
 *   second start runs the once-only step with its record deleted, as a node updated now would.
 *
 *   KEPT (red without the step): the app, a person's second app that loads the call from a cortex library,
 *   the agent on REST and on MCP, the ecosystem app and the access token read bob's file; each publishes a
 *   package, and a reader opens it. An agent that called its owner's own extension publishes through it.
 *   An AI function whose body is such an action publishes in its owner's name, and an agent that ran one
 *   as itself publishes through it (services/ai-functions/caller-words-keep.ts).
 *   REFUSED: an agent and a token that never called it, an app that names no extension, an app and an agent
 *   made after the update with the same shape, and a grant bob narrowed before the update. An agent that
 *   only read a file keeps the reading and may not publish: a recorded call keeps the words of the action
 *   it used (Jouni, 2026-12-28).
 * @structure setup · before the step · the step · kept · refused · told
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-ext-caller-scopes-keep
 * @version-history
 *   v1.2.1 — 2026-12-29 — In the CLI surface lane the tool's call is recorded with its action, so its agent may not publish.
 *   v1.2.0 — 2026-12-28 — The programs use both actions before the update, and one that only read may not publish.
 *   v1.1.0 — 2026-12-25 — AI functions whose body is such an action, in the owner's name and as the caller.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { createStorage } from '../src/storage/storage-factory.js';
import { approveApp } from './helpers/app-grant.js';
import { assert, finish, jsonAt, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownerToken, registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { ON_CLI } from './helpers/surface.js';
import { waitForServer } from './helpers/wait-for-server.js';

const PORT = process.env.E2E_EXT_CALLER_KEEP_PORT ?? '28995';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = 'aimeat-local-001-dev';
const stamp = Date.now().toString(36).slice(-6);
const KEEP_STEP_KEY = 'migrations.extension-caller-scopes.keep';
const EXT = `eckalice${stamp}`;
const OWN = `eckbob${stamp}`;
const LIB = `ecklib${stamp}`;
/** Readable by bob's own agents and ecosystem apps; a private file admits no identity but bob's. */
const FILE_KEY = 'papers/shared.txt';
const FILE_TEXT = `shared-${stamp}`;
const PUBLIC_KEY = 'papers/public.txt';
const PUBLIC_TEXT = `public-${stamp}`;

const json = jsonAt(BASE);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (text: string) => Buffer.from(text).toString('base64');
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 500)}`;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const scripts = {
  fetchfile: 'export default async function(ctx, input){ var f = await ctx.files.read(input.ref); return { base64: f ? f.base64 : null }; }',
  release: `export default async function(ctx, input){
    if (input.check) return { ready: true };
    return await ctx.datapackage.publish({ name: input.name, changes: 'made by an action', visibility: 'public',
      resources: [{ name: 'rows', rows: [{ id: 'r1', n: 1 }], schema: 'infer' }] });
  }`,
};

// ── the node, started twice on one database ──

const db: OwnNodeDb = await ownNodeDb('ext-caller-scopes-keep');
async function startServer(): Promise<ChildProcess> {
  const env = {
    ...process.env, ...db.env,
    AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID, AIMEAT_USAGE_BUFFER_MS: '100',
    AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_GHII: '1000',
    AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
  };
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the extension-caller node' });
}
async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await once(child, 'exit');
    clearTimeout(timer);
  }
  const began = Date.now();
  while (Date.now() - began < 30_000) {
    try { await fetch(`${BASE}/v1/spec`); } catch { return; }
    await sleep(150);
  }
}
async function withStorage<T>(fn: (s: Awaited<ReturnType<typeof createStorage>>) => Promise<T>): Promise<T> {
  const storage = db.provider === 'postgres-kysely'
    ? await createStorage({ provider: 'postgres-kysely', dbUrl: db.dbUrl })
    : await createStorage({ provider: 'sqlite', sqlitePath: db.sqlitePath });
  try { return await fn(storage); }
  finally { await (storage as unknown as { close?: () => unknown }).close?.(); }
}

// ── the programs ──

let alice!: RegisteredOwner, bob!: RegisteredOwner;
interface Grant { access: string; refresh: string; id: string }
const app: Record<string, Grant> = {};
const agent: Record<string, McpAgent> = {};
const eco: Record<string, { access: string; geai: string; privateKey: string }> = {};
const pat: Record<string, string> = {};

async function install(token: string, name: string): Promise<void> {
  const manifest = JSON.stringify({
    metadata: { name, version: '1.0.0', description: 'reads a file and publishes a package for its caller', author: 'e2e' },
    actions: Object.keys(scripts).map(id => ({ id, method: 'POST', path: `/${id}`, script: id })),
    config: { public_access: { default: true } }, limits: { timeout_ms: 10000, max_api_calls: 8 },
  });
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(token), body: JSON.stringify({ manifest, scripts }) });
  assert(inst.status === 201, `install ${name}: ${show(inst)}`);
  const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(token) });
  assert(act.status === 200, `activate ${name}: ${show(act)}`);
}
/** Alice publishes an app that asks for ext:invoke alone, and bob approves it. */
async function appOf(label: string, code: string, head = ''): Promise<void> {
  const filename = `eck-${label}-${stamp}.html`;
  const html = `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="ext:invoke"><script src="/v1/libs/aimeat-auth.js"></script>${head}</head><body><script>${code}</script></body></html>`;
  const r = await json('/v1/apps', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({
    filename, content: b64(html), name: filename, description: 'An app a test acts as', category: 'utility' }) });
  assert(r.status === 201, `publish ${filename}: ${show(r)}`);
  const t = await approveApp(BASE, { app: `${alice.name}/${filename}`, scope: 'ext:invoke', token: bob.token }) as { access_token: string; refresh_token: string; grant_id?: string };
  app[label] = { access: t.access_token, refresh: t.refresh_token, id: t.grant_id ?? '' };
}
async function refreshApp(label: string): Promise<void> {
  const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: app[label].refresh }) });
  assert(tok.status === 200, `refresh ${label}: ${show(tok)}`);
  app[label] = { ...app[label], access: tok.body.data.access_token, refresh: tok.body.data.refresh_token };
}
async function signIn(a: McpAgent): Promise<McpAgent> {
  const timestamp = new Date().toISOString();
  const r = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: a.gaii, timestamp, signature: await sign(a.privateKey, a.gaii + timestamp) }) });
  assert(r.status === 200, `agent token ${a.name}: ${show(r)}`);
  return { ...a, token: r.body.data.token };
}
async function ecosystemApp(label: string): Promise<void> {
  const scopes = ['ext:invoke'];
  const keys = await generateKeyPair();
  const name = `eck${label}${stamp}`;
  const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST',
    body: JSON.stringify({ owner: bob.name, app: name, display_name: 'Caller scopes', public_key: keys.publicKey, scopes }) });
  assert(hello.status === 200, `hello: ${show(hello)}`);
  const ok = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ action: 'approve', scopes }) });
  assert(ok.status === 200, `approve: ${show(ok)}`);
  const tok = await json('/v1/ecosystem-apps/token', { method: 'POST',
    body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
  assert(tok.status === 200 && tok.body.access_token, `eco token: ${show(tok)}`);
  eco[label] = { access: tok.body.access_token, geai: `eco:${name}#${bob.ghii}`, privateKey: keys.privateKey };
}
/** The ecosystem app renews its token with a proof of its pinned key, as one does before the token ends. */
async function renewEco(label: string): Promise<void> {
  const timestamp = new Date().toISOString();
  const { access, geai, privateKey } = eco[label];
  const r = await json('/v1/auth/refresh', { method: 'POST', headers: auth(access), body: JSON.stringify({ timestamp, signature: await sign(privateKey, geai + timestamp) }) });
  assert(r.status === 200, `ecosystem app renewal: ${show(r)}`);
  eco[label].access = r.body.data.token;
}
async function accessToken(label: string): Promise<void> {
  const r = await json('/v1/access/tokens', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ label: `eck-${label}`, scopes: ['ext:invoke'] }) });
  assert(r.status === 201, `access token: ${show(r)}`);
  pat[label] = r.body.data.token as string;
}

// ── the uses ──

const invoke = (token: string, ext: string, action: string, input: unknown) =>
  json(`/v1/ext/${ext}/${action}`, { method: 'POST', headers: auth(token), body: JSON.stringify(input) });
const fileRef = () => ({ ref: `${bob.ghii}/${FILE_KEY}` });
const publicRef = () => ({ ref: `${bob.ghii}/${PUBLIC_KEY}` });

async function reads(token: string, who: string, ext = EXT): Promise<void> {
  const r = await invoke(token, ext, 'fetchfile', fileRef());
  assert(r.status === 200 && r.body?.data?.base64 === b64(FILE_TEXT), `${who} reads the file: ${show(r)}`);
}
async function readsPublic(token: string, who: string, ext = EXT): Promise<void> {
  const r = await invoke(token, ext, 'fetchfile', publicRef());
  assert(r.status === 200 && r.body?.data?.base64 === b64(PUBLIC_TEXT), `${who} reads the public file: ${show(r)}`);
}
/** The release action answers without publishing, so the node records a use of it. */
async function checksRelease(token: string, who: string, ext = EXT): Promise<void> {
  const r = await invoke(token, ext, 'release', { check: true });
  assert(r.status === 200 && r.body?.data?.ready === true, `${who} checks the release: ${show(r)}`);
}
/** The package is made, and bob finds it in his list. */
async function publishes(token: string, who: string, ext = EXT): Promise<void> {
  const name = `eck-${who.replace(/[^a-z]+/g, '-')}-${stamp}`;
  const r = await invoke(token, ext, 'release', { name });
  assert(r.status === 200, `${who} publishes: ${show(r)}`);
  const list = await json('/v1/datapackages', { headers: auth(bob.token) });
  assert(list.status === 200 && JSON.stringify(list.body.data.packages).includes(name), `${who}: bob does not find ${name}: ${show(list)}`);
}
async function refused(token: string, action: 'fetchfile' | 'release', word: string, who: string, ext = EXT): Promise<void> {
  const name = `eck-refused-${who.replace(/[^a-z]+/g, '-')}-${stamp}`;
  const r = await invoke(token, ext, action, action === 'release' ? { name } : fileRef());
  assert(r.status === 403 && r.body?.error?.details?.reason === 'SCOPE_DENIED', `${who}: expected 403 SCOPE_DENIED, got ${show(r)}`);
  assert(decodeURIComponent(r.body.error.message).includes(word), `${who}: the refusal names ${word}: ${r.body.error.message}`);
  assert(!JSON.stringify(r.body).includes(b64(FILE_TEXT)), `${who}: the refusal carries the file`);
  const list = await json('/v1/datapackages', { headers: auth(bob.token) });
  assert(list.status === 200 && !JSON.stringify(list.body.data.packages).includes(name), `${who} left a package: ${show(list)}`);
}

// ── bob's AI functions, whose body is the release action of his own extension ──

const fnRef = (label: string) => `aifn:${bob.name}/eckfn-${label}-${stamp}`;
const fnOf = (label: string, extra: Record<string, unknown> = {}) => ({
  name: `eckfn-${label}-${stamp}`, version: '1.0.0', title: 'Release', summary: 'Publishes a package.',
  input: { type: 'object', properties: { name: { type: 'string' }, check: { type: 'boolean' } } }, output: { type: 'object' },
  body: { kind: 'extension', extension: OWN, action: 'release' }, visibility: { grants: [alice.ghii] }, ...extra,
});
/** It runs in bob's name with one word, and that word is not one the release asks. */
const inBobsName = { runAs: { allowed: ['owner'], default: 'owner', ownerScopes: ['memory:read'] } };
async function functionOf(label: string, extra: Record<string, unknown> = {}): Promise<void> {
  const def = fnOf(label, extra);
  const r = await json('/v1/capabilities', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ name: def.title, summary: def.summary, visibility: 'private', function: def }) });
  assert(r.status === 201, `function ${label}: ${show(r)}`);
}
const runFunction = (token: string, label: string, input: Record<string, unknown>, version?: string) =>
  json(`/v1/capabilities/${encodeURIComponent(fnRef(label))}/invoke`, { method: 'POST', headers: auth(token), body: JSON.stringify({ input, ...(version ? { version } : {}) }) });
const packageNamed = async (name: string) => JSON.stringify((await json('/v1/datapackages', { headers: auth(bob.token) })).body?.data?.packages).includes(name);
async function functionPublishes(token: string, label: string, who: string, version?: string): Promise<void> {
  const name = `eck-fn-${who.replace(/[^a-z]+/g, '-')}-${stamp}`;
  const r = await runFunction(token, label, { name }, version);
  assert(r.status === 200, `${who} runs ${label}: ${show(r)}`);
  assert(await packageNamed(name), `${who}: bob does not find ${name}`);
}
async function functionRefused(token: string, label: string, who: string): Promise<void> {
  const name = `eck-fn-refused-${who.replace(/[^a-z]+/g, '-')}-${stamp}`;
  const r = await runFunction(token, label, { name });
  assert(r.status === 403 && decodeURIComponent(r.body?.error?.message ?? '').includes('storage:write'), `${who} runs ${label}: expected 403 with storage:write, got ${show(r)}`);
  assert(!(await packageNamed(name)), `${who} left a package`);
}

console.log('\n=== The callers of an extension from before the update keep working (services/scope-keep/caller-scope-keep.ts) ===\n');

let server = await startServer();
const CALL = `AIMEAT.data.action('${EXT}', 'fetchfile', { ref }); AIMEAT.data.action('${EXT}', 'release', { name });`;

await test('Setup: two accounts, two extensions, and programs of bob\'s that hold ext:invoke alone', async () => {
  alice = await registerOwner(BASE, `ecka${stamp}`);
  bob = await registerOwner(BASE, `eckb${stamp}`);
  for (const [key, text, visibility] of [[FILE_KEY, FILE_TEXT, 'owner'], [PUBLIC_KEY, PUBLIC_TEXT, 'public']] as const) {
    const put = await json('/v1/storage', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ key, data: b64(text), mime_type: 'text/plain', visibility }) });
    assert(put.status === 201, `store ${key}: ${show(put)}`);
  }
  await install(alice.token, EXT);
  await install(bob.token, OWN);
  const cortex = await json('/v1/cortex', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({
    manifest: JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
      metadata: { name: LIB, namespace: alice.name, description: 'Calls the extension.', author: alice.name, visibility: 'public' },
      spec: { version: '1.0.0', components: [{ type: 'lib', name: 'papers', filename: `${LIB}.js`, exports: ['load'], api_surface: 'Papers.load(ref)' }] } }),
    libs: { [`${LIB}.js`]: `(function(){ window.Papers = { load: function(ref){ ${CALL} } }; })();` } }) });
  assert(cortex.status === 201, `cortex: ${show(cortex)}`);
  const on = await json(`/v1/cortex/${LIB}/activate`, { method: 'POST', headers: auth(alice.token) });
  assert(on.status === 200, `activate the cortex: ${show(on)}`);

  await appOf('early', CALL);
  await appOf('library', 'Papers.load("x");', `<script src="/v1/cortex/${LIB}/libs/${LIB}.js"></script>`);
  await appOf('narrowed', CALL);
  await appOf('other', 'AIMEAT.data.action("something-else", "count", {});');
  for (const name of ['caller', 'reader', 'talker', 'own', 'silent']) agent[name] = await makeAgent(BASE, bob, ['ext:invoke'], `eck${name}${stamp}`);
  await ecosystemApp('early');
  await accessToken('script');
  await accessToken('idle');
  await functionOf('named', inBobsName);
  await functionOf('called');
  for (const name of ['runner', 'idler']) agent[name] = await makeAgent(BASE, bob, ['work:request', 'ai:use'], `eck${name}${stamp}`);
});

await test('Before the update: each program calls the extension, and the node records it', async () => {
  for (const [who, token, ext] of [['the agent', agent.caller.token, EXT], ['the ecosystem app', eco.early.access, EXT],
    ['the access token', pat.script, EXT], ['the agent in its owner\'s extension', agent.own.token, OWN]] as const) {
    await readsPublic(token, who, ext);
    await checksRelease(token, who, ext);
  }
  await readsPublic(agent.reader.token, 'the agent that only reads');
  const m = await callTool(await openSession(BASE, agent.talker.token), 'aimeat_extension_invoke', { extension_name: OWN, action_id: 'fetchfile', input: publicRef() });
  assert(!m.isError && m.text.includes(b64(PUBLIC_TEXT)), `MCP: ${m.text.slice(0, 400)}`);
  const f = await callTool(await openSession(BASE, agent.runner.token), 'aimeat_capabilities_invoke', { id: fnRef('called'), input: { check: true } });
  assert(!f.isError && f.text.includes('ready'), `the function over MCP: ${f.text.slice(0, 400)}`);
});

await test('Without the step the same programs are refused what the earlier version gave them', async () => {
  for (const [who, token] of [['app', app.early.access], ['app with a library', app.library.access], ['agent', agent.caller.token],
    ['ecosystem app', eco.early.access], ['access token', pat.script]] as const) {
    await refused(token, 'fetchfile', 'storage:read', who);
    await refused(token, 'release', 'storage:write', who);
  }
  await refused(agent.own.token, 'release', 'storage:write', 'agent in its owner\'s extension', OWN);
  await functionRefused(bob.token, 'named', 'function in the owner\'s name');
  await functionRefused(agent.runner.token, 'called', 'agent through a function');
});

await test('The node restarts as if updated now, and every program signs in again', async () => {
  const grants = (await json('/v1/app-grants', { headers: auth(bob.token) })).body?.data?.grants as Array<{ grant_id?: string; grantId?: string; app: string }>;
  const mine = grants?.find(g => g.app === `${alice.name}/eck-narrowed-${stamp}.html`);
  assert(!!mine, `bob's grants: ${JSON.stringify(grants).slice(0, 300)}`);
  const narrowed = await json(`/v1/app-grants/${mine!.grant_id ?? mine!.grantId}`, { method: 'PATCH', headers: auth(bob.token), body: JSON.stringify({ scopes: ['ext:invoke'] }) });
  assert(narrowed.status === 200, `narrow: ${show(narrowed)}`);
  await sleep(1500);
  await stopServer(server);
  await withStorage(async s => { await s.deleteMemory(`system@${NODE_ID}`, KEEP_STEP_KEY); });
  server = await startServer();
  alice.token = await ownerToken(BASE, alice.name);
  bob.token = await ownerToken(BASE, bob.name);
  for (const label of Object.keys(app)) await refreshApp(label);
  for (const name of Object.keys(agent)) agent[name] = await signIn(agent[name]);
  await renewEco('early');
  const kept = await withStorage(async s => (await s.getMemory(`system@${NODE_ID}`, KEEP_STEP_KEY))?.value);
  assert(JSON.stringify(kept).includes(`eck-early-${stamp}.html`), `the step's record: ${JSON.stringify(kept)}`);
});

console.log('\nKept');

await test('The app reads the file and publishes, and so does the app that calls through a cortex library', async () => {
  for (const label of ['early', 'library']) {
    await reads(app[label].access, `app ${label}`);
    await publishes(app[label].access, `app ${label}`);
  }
});
await test('The agent does both, on REST and on MCP', async () => {
  await reads(agent.caller.token, 'agent');
  await publishes(agent.caller.token, 'agent');
  const m = await callTool(await openSession(BASE, agent.caller.token), 'aimeat_extension_invoke', { extension_name: EXT, action_id: 'fetchfile', input: fileRef() });
  assert(!m.isError && m.text.includes(b64(FILE_TEXT)), `MCP: ${m.text.slice(0, 400)}`);
});
await test('The ecosystem app and the access token do both', async () => {
  for (const [who, token] of [['ecosystem app', eco.early.access], ['access token', pat.script]] as const) {
    await reads(token, who);
    await publishes(token, who);
  }
});
await test('An agent that called its owner\'s own extension, on REST or over MCP, publishes through it', async () => {
  await publishes(agent.own.token, 'own agent', OWN);
  // It only read, through the tool. The node MCP's usage row does not name the extension, so the call is
  // read as the whole extension; the CLI handler calls over REST, whose row names the action it used.
  if (ON_CLI) await refused(agent.talker.token, 'release', 'storage:write', 'talking agent', OWN);
  else await publishes(agent.talker.token, 'talking agent', OWN);
  // Its own extension never asked it for the read word, so it was not given one for anybody else's.
  await refused(agent.own.token, 'fetchfile', 'storage:read', 'own agent elsewhere');
});
await test('An AI function in its owner\'s name publishes for the owner and for a person it is shared with, and its card says what it has', async () => {
  await functionPublishes(bob.token, 'named', 'function for its owner');
  await functionPublishes(alice.token, 'named', 'function for alice');
  const card = await json(`/v1/capabilities/${encodeURIComponent(fnRef('named'))}`, { headers: auth(bob.token) });
  const { versions, definition } = card.body?.data?.function ?? {};
  assert(JSON.stringify(versions?.[0]?.kept_words) === JSON.stringify(['memory:write', 'storage:write']), `the card: ${show(card)}`);
  assert(JSON.stringify(definition?.runAs?.ownerScopes) === JSON.stringify(['memory:read']), `the definition changed: ${show(card)}`);
});
await test('An agent that ran an AI function as itself publishes through it, on REST and over MCP', async () => {
  await functionPublishes(agent.runner.token, 'called', 'agent through a function');
  const name = `eck-fn-mcp-${stamp}`;
  const m = await callTool(await openSession(BASE, agent.runner.token), 'aimeat_capabilities_invoke', { id: fnRef('called'), input: { name } });
  assert(!m.isError && await packageNamed(name), `MCP: ${m.text.slice(0, 400)}`);
});

console.log('\nRefused, as the new rule says');

await test('A program that never called the extension, an app that names no such extension and a narrowed grant', async () => {
  await refused(agent.silent.token, 'release', 'storage:write', 'silent agent');
  await refused(pat.idle, 'fetchfile', 'storage:read', 'idle token');
  await refused(app.other.access, 'fetchfile', 'storage:read', 'other app');
  await refused(app.narrowed.access, 'fetchfile', 'storage:read', 'narrowed grant');
});
await test('An agent that used the reading action alone reads on, and may not publish', async () => {
  await reads(agent.reader.token, 'reading agent');
  await refused(agent.reader.token, 'release', 'storage:write', 'reading agent');
});
await test('A new app, a new agent, a new ecosystem app and a new token of the same shape', async () => {
  await appOf('late', CALL);
  agent.late = await makeAgent(BASE, bob, ['ext:invoke'], `ecklate${stamp}`);
  await ecosystemApp('late');
  await accessToken('late');
  for (const [who, token] of [['new app', app.late.access], ['new agent', agent.late.token], ['new ecosystem app', eco.late.access], ['new token', pat.late]] as const) {
    await readsPublic(token, who);
    await refused(token, 'fetchfile', 'storage:read', who);
    await refused(token, 'release', 'storage:write', who);
  }
});
await test('An agent that never ran the function, a new function and a new version of the kept one', async () => {
  await functionRefused(agent.idler.token, 'called', 'idle agent');
  await functionOf('late', inBobsName);
  await functionRefused(bob.token, 'late', 'new function');
  const def = fnOf('named', { ...inBobsName, version: '1.1.0' });
  const up = await json(`/v1/capabilities/${encodeURIComponent(fnRef('named'))}`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ function: def }) });
  assert(up.status === 200, `a new version: ${show(up)}`);
  await functionRefused(bob.token, 'named', 'new version');
  await functionPublishes(bob.token, 'named', 'the version from before', '1.0.0');
  // The author names the words, and the new version has them.
  const full = { ...def, version: '1.2.0', runAs: { ...inBobsName.runAs, ownerScopes: ['memory:read', 'memory:write', 'storage:write'] } };
  const named = await json(`/v1/capabilities/${encodeURIComponent(fnRef('named'))}`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ function: full }) });
  assert(named.status === 200, `the words named: ${show(named)}`);
  await functionPublishes(alice.token, 'named', 'the words named');
});
await test('A third start gives the new programs nothing', async () => {
  await stopServer(server);
  server = await startServer();
  await refreshApp('late');
  await refused(app.late.access, 'fetchfile', 'storage:read', 'new app, later start');
  await refused((await signIn(agent.late)).token, 'release', 'storage:write', 'new agent, later start');
  await refused(pat.late, 'fetchfile', 'storage:read', 'new token, later start');
});

console.log('\nTold');

await test('The app\'s author and the programs\' owner see it in their feed', async () => {
  alice.token = await ownerToken(BASE, alice.name);
  bob.token = await ownerToken(BASE, bob.name);
  const kinds = async (token: string) => ((await json('/v1/account/events', { headers: auth(token) })).body?.data?.events as Array<{ kind: string; link?: string }>) ?? [];
  assert((await kinds(alice.token)).some(e => e.kind === 'app_scope_words_kept'), 'alice was not told');
  const his = (await kinds(bob.token)).filter(e => e.kind === 'scope_words_kept').map(e => e.link).sort();
  assert(JSON.stringify(his) === JSON.stringify(['/v1/profile?tab=access', '/v1/profile?tab=agents', '/v1/profile?tab=capabilities']), `bob was told: ${JSON.stringify(his)}`);
});

await stopServer(server);
finish();
