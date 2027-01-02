/**
 * @file test/e2e-memory-workspace-visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A memory record written at visibility `workspace` (Core DATA-06), on every surface that
 *   writes one: POST, PUT, PATCH and bulk over REST, and aimeat_memory_write over the node MCP and the CLI.
 *
 *   WHO. alice made the organism and the workspace; bob is a member whom she let into the workspace; carol is
 *   a member of the organism without the workspace; dave is in neither.
 *
 *   WHAT THIS PROVES.
 *   - The record is read by alice and bob, and refused to carol, dave and a caller who is not signed in.
 *   - bob stops reading it when alice takes the workspace from him, and when the record goes private.
 *   - A write that names no workspace, or one of the wrong form, is refused and stores nothing.
 *   - A write that names a workspace and another level, or no level, is refused and changes nothing.
 *   - A rewrite that names no workspace, an import included, keeps the ones the record has.
 *   - A share with a workspace the writer cannot read is stored, and the answer warns; it opens no more
 *     than that workspace.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=memory-workspace-visibility
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (Core DATA-06).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const STAMP = Date.now().toString(36);
const WS = `ws-${STAMP}`;
const bearer = (t?: string): Record<string, string> => (t ? { Authorization: `Bearer ${t}` } : {});
const send = (method: string, path: string, token: string, body?: unknown) =>
  json(path, { method, headers: bearer(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let agent!: McpAgent;
let mcp!: McpSession;
let ref = '';
const ghii = (o: { name: string }) => `${o.name}@${NODE_ID}`;
const key = (name: string) => `wsvis${STAMP}.${name}`;
const readAs = (holder: string, name: string, token?: string) =>
  json(`/v1/memory/${encodeURIComponent(holder)}/${encodeURIComponent(key(name))}`, { headers: bearer(token) });
const decide = (requester: string, decision: 'approve' | 'deny') =>
  send('POST', `/v1/organisms/${ref.split('/')[0]}/workspace-access/decision`, alice.token, { ws: WS, requester, decision });

/** The workspace's members read `value`; carol, dave and a caller without a session get no value. */
async function onlyTheWorkspaceReads(holder: string, name: string, value: unknown): Promise<void> {
  for (const who of [alice, bob]) {
    const r = await readAs(holder, name, who.token);
    assert(r.status === 200 && r.body.data.value === value, `${who.name} reads it: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
  }
  for (const [who, token] of [['carol', carol.token], ['dave', dave.token], ['nobody signed in', undefined]] as const) {
    const r = await readAs(holder, name, token);
    expectRefusal(r, 404, 'NOT_FOUND');
    assert(!JSON.stringify(r.body).includes(String(value)), `the refusal shows ${who} no value: ${JSON.stringify(r.body).slice(0, 300)}`);
  }
}
const absent = async (token: string, name: string): Promise<void> => {
  const r = await json(`/v1/memory/${key(name)}`, { headers: bearer(token) });
  expectRefusal(r, 404, 'NOT_FOUND');
};

console.log('\n=== AIMEAT Memory At Workspace Visibility E2E ===\n');

await test('four people, an organism with one workspace, and bob let into it', async () => {
  alice = await registerOwner(BASE, `alicewv${STAMP}`);
  bob = await registerOwner(BASE, `bobwv${STAMP}`);
  carol = await registerOwner(BASE, `carolwv${STAMP}`);
  dave = await registerOwner(BASE, `davewv${STAMP}`);
  const org = await send('POST', '/v1/organisms', alice.token, { name: 'Shared notes', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' });
  assert(org.status === 201, `organism ${org.status}: ${JSON.stringify(org.body?.error)}`);
  const id = org.body.data.organism.id as string;
  ref = `${id}/${WS}`;
  await send('POST', '/v1/memory', alice.token, {
    key: `organism.${id}.meta.workspaces`, visibility: 'private',
    value: { workspaces: [{ id: WS, name: 'Notes', createdAt: new Date().toISOString(), createdBy: alice.name }] },
  });
  const manifest = await send('POST', '/v1/memory', alice.token, {
    key: `organism.${id}.w.${WS}.meta.manifest`, visibility: 'private',
    value: { manifestVersion: '1.0', id, name: 'Notes', kind: 'project', status: 'active', objectTypes: [{
      name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records',
    }] },
  });
  assert(manifest.status === 201, `manifest ${manifest.status}: ${JSON.stringify(manifest.body?.error)}`);
  for (const who of [bob, carol]) {
    const j = await send('POST', `/v1/organisms/${id}/join`, who.token, {});
    assert(j.status === 201, `join ${j.status}: ${JSON.stringify(j.body?.error)}`);
  }
  await send('POST', `/v1/organisms/${id}/workspace-access`, bob.token, { ws: WS, message: 'please' });
  const ok = await decide(bob.name, 'approve');
  assert(ok.status === 200, `approve ${ok.status}: ${JSON.stringify(ok.body?.error)}`);
  agent = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
  mcp = await openSession(BASE, agent.token);
});

await test('POST: the members of the named workspace read the record, and nobody else', async () => {
  const w = await send('POST', '/v1/memory', alice.token, { key: key('post'), value: 'first words', visibility: 'workspace', workspace_refs: [ref] });
  assert(w.status === 201, `write ${w.status}: ${JSON.stringify(w.body?.error)}`);
  assert(!JSON.stringify(w.body.data.warnings ?? []).includes('NOT_IN_WORKSPACE'), 'the writer reads this workspace, so nothing is warned');
  await onlyTheWorkspaceReads(ghii(alice), 'post', 'first words');
});

await test('a member who loses the workspace loses the record, and gets it back with the workspace', async () => {
  assert((await decide(bob.name, 'deny')).status === 200, 'deny');
  const gone = await readAs(ghii(alice), 'post', bob.token);
  expectRefusal(gone, 404, 'NOT_FOUND');
  assert(!JSON.stringify(gone.body).includes('first words'), 'the refusal shows bob no value');
  assert((await decide(bob.name, 'approve')).status === 200, 'approve');
  await onlyTheWorkspaceReads(ghii(alice), 'post', 'first words');
});

await test('POST: no workspace, or one of the wrong form, is refused and nothing is stored', async () => {
  const none = await send('POST', '/v1/memory', alice.token, { key: key('none'), value: 1, visibility: 'workspace' });
  assert(none.status === 400 && none.body.error.code === 'INVALID_INPUT' && /workspace_refs/.test(none.body.error.message), `no workspace: ${none.status} ${JSON.stringify(none.body?.error)}`);
  for (const bad of ['no-slash', '/ws', 'org/', `${ref} `, 'a/b c/d']) {
    const r = await send('POST', '/v1/memory', alice.token, { key: key('none'), value: 1, visibility: 'workspace', workspace_refs: [ref, bad] });
    expectRefusal(r, 400, 'VALIDATION_ERROR');
  }
  await absent(alice.token, 'none');
});

await test('a workspace named without the level is refused on every write, and nothing is stored or changed', async () => {
  await send('POST', '/v1/memory', alice.token, { key: key('level'), value: 'kept', visibility: 'private' });
  expectRefusal(await send('POST', '/v1/memory', alice.token, { key: key('no-level'), value: 1, workspace_refs: [ref] }), 400, 'INVALID_INPUT');
  expectRefusal(await send('POST', '/v1/memory', alice.token, { key: key('no-level'), value: 1, visibility: 'owner', workspace_ref: ref }), 400, 'INVALID_INPUT');
  expectRefusal(await send('PUT', `/v1/memory/${key('level')}`, alice.token, { value: 'changed', workspace_refs: [ref], version: 1 }), 400, 'INVALID_INPUT');
  const bulk = await send('POST', '/v1/memory/bulk', alice.token, { entries: [{ key: key('no-level'), value: 1, workspace_refs: [ref] }] });
  assert(bulk.body.data.created === 0 && bulk.body.data.failed[0]?.reason.startsWith('INVALID_INPUT'), `bulk: ${JSON.stringify(bulk.body.data)}`);
  await absent(alice.token, 'no-level');
  const kept = await json(`/v1/memory/${key('level')}`, { headers: bearer(alice.token) });
  assert(kept.body.data.value === 'kept' && kept.body.data.visibility === 'private', `unchanged: ${JSON.stringify(kept.body.data)}`);
});

await test('a rewrite and a patch that name no workspace keep the ones the record has', async () => {
  const again = await send('POST', '/v1/memory', alice.token, { key: key('post'), value: 'second words', visibility: 'workspace' });
  assert(again.status === 200, `rewrite ${again.status}: ${JSON.stringify(again.body?.error)}`);
  await onlyTheWorkspaceReads(ghii(alice), 'post', 'second words');
  const put = await send('PUT', `/v1/memory/${key('post')}`, alice.token, { value: 'third words', version: 2 });
  assert(put.status === 200, `put ${put.status}: ${JSON.stringify(put.body?.error)}`);
  await onlyTheWorkspaceReads(ghii(alice), 'post', 'third words');
});

await test('PUT: a private record is opened to the workspace and closed again', async () => {
  await send('POST', '/v1/memory', alice.token, { key: key('put'), value: 'put words', visibility: 'private' });
  const bare = await send('PUT', `/v1/memory/${key('put')}`, alice.token, { visibility: 'workspace', version: 1 });
  assert(bare.status === 400 && bare.body.error.code === 'INVALID_INPUT', `no workspace: ${bare.status} ${JSON.stringify(bare.body?.error)}`);
  expectRefusal(await readAs(ghii(alice), 'put', bob.token), 404, 'NOT_FOUND');
  const open = await send('PUT', `/v1/memory/${key('put')}`, alice.token, { visibility: 'workspace', workspace_ref: ref, version: 1 });
  assert(open.status === 200, `open ${open.status}: ${JSON.stringify(open.body?.error)}`);
  await onlyTheWorkspaceReads(ghii(alice), 'put', 'put words');
  const shut = await send('PUT', `/v1/memory/${key('put')}`, alice.token, { visibility: 'private', version: 2 });
  assert(shut.status === 200, `shut ${shut.status}`);
  expectRefusal(await readAs(ghii(alice), 'put', bob.token), 404, 'NOT_FOUND');
});

await test('PATCH: merges into a workspace record; opens no record by itself, and takes no workspace_refs', async () => {
  await send('POST', '/v1/memory', alice.token, { key: key('patch'), value: { a: 1 }, visibility: 'workspace', workspace_refs: [ref] });
  const merged = await send('PATCH', `/v1/memory/${key('patch')}`, alice.token, { patch: { b: 2 } });
  assert(merged.status === 200, `patch ${merged.status}: ${JSON.stringify(merged.body?.error)}`);
  const r = await readAs(ghii(alice), 'patch', bob.token);
  assert(r.status === 200 && r.body.data.value.b === 2, `bob reads the merge: ${r.status}`);
  const named = await send('PATCH', `/v1/memory/${key('patch')}`, alice.token, { patch: { b: 3 }, workspace_refs: [ref] });
  assert(named.status === 400 && named.body.error.code === 'INVALID_INPUT', `workspace_refs in a patch: ${named.status}`);
  await send('POST', '/v1/memory', alice.token, { key: key('patch2'), value: { a: 1 }, visibility: 'private' });
  const raise = await send('PATCH', `/v1/memory/${key('patch2')}`, alice.token, { patch: { a: 2 }, visibility: 'workspace' });
  assert(raise.status === 400 && raise.body.error.code === 'INVALID_INPUT', `raise without a workspace: ${raise.status}`);
  const kept = await json(`/v1/memory/${key('patch2')}`, { headers: bearer(alice.token) });
  assert(kept.body.data.visibility === 'private' && kept.body.data.value.a === 1, 'the refused patch changed nothing');
});

await test('bulk: an entry names its workspace, one that names none fails, and a rewrite keeps it', async () => {
  const r = await send('POST', '/v1/memory/bulk', alice.token, { entries: [
    { key: key('bulk'), value: 'bulk words', visibility: 'workspace', workspace_refs: [ref] },
    { key: key('bulk-none'), value: 1, visibility: 'workspace' },
    { key: key('bulk-bad'), value: 1, visibility: 'workspace', workspace_refs: ['nope'] },
  ] });
  assert(r.status === 200 && r.body.data.created === 1, `bulk ${r.status}: ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
  assert(r.body.data.failed.length === 2 && r.body.data.failed.every((f: { reason: string }) => f.reason.startsWith('INVALID_INPUT')), `two fail: ${JSON.stringify(r.body.data.failed)}`);
  assert(!r.body.data.warnings, `no warning for a workspace alice reads: ${JSON.stringify(r.body.data.warnings)}`);
  await absent(alice.token, 'bulk-none');
  await absent(alice.token, 'bulk-bad');
  await onlyTheWorkspaceReads(ghii(alice), 'bulk', 'bulk words');
  const again = await send('POST', '/v1/memory/bulk', alice.token, { entries: [{ key: key('bulk'), value: 'bulk again', visibility: 'workspace' }] });
  assert(again.status === 200 && again.body.data.updated === 1, `rewrite ${again.status}: ${JSON.stringify(again.body?.data)}`);
  await onlyTheWorkspaceReads(ghii(alice), 'bulk', 'bulk again');
});

await test('import: a record shared with a workspace stays shared, and a record that is not is never opened by one', async () => {
  await send('POST', '/v1/memory', alice.token, { key: key('imp'), value: 'before', visibility: 'workspace', workspace_refs: [ref] });
  await send('POST', '/v1/memory', alice.token, { key: key('imp-shut'), value: 'before', visibility: 'private' });
  const r = await send('POST', '/v1/memory/import', alice.token, { mode: 'overwrite', entries: [
    { key: key('imp'), value: 'from a backup', visibility: 'workspace' },
    { key: key('imp-shut'), value: 'shut words', visibility: 'workspace' },
    { key: key('imp-new'), value: 'new words', visibility: 'workspace' },
  ] });
  assert(r.status === 200, `import ${r.status}: ${JSON.stringify(r.body?.error)}`);
  await onlyTheWorkspaceReads(ghii(alice), 'imp', 'from a backup');
  for (const name of ['imp-shut', 'imp-new']) {
    expectRefusal(await readAs(ghii(alice), name, bob.token), 404, 'NOT_FOUND');
    const own = await json(`/v1/memory/${key(name)}`, { headers: bearer(alice.token) });
    assert(own.body.data.visibility === 'private', `${name} is stored private: ${own.body.data.visibility}`);
  }
});

for (const [surface, call] of [
  ['node MCP', (args: Record<string, unknown>) => callTool(mcp, 'aimeat_memory_write', args)],
  ['CLI', async (args: Record<string, unknown>) => (await callToolOnCli(mcp, 'aimeat_memory_write', args))!],
] as const) {
  const name = surface === 'CLI' ? 'cli' : 'mcp';
  await test(`aimeat_memory_write over the ${surface}: an agent shares its record with the workspace`, async () => {
    const w = await call({ key: key(name), value: `${name} words`, visibility: 'workspace', workspace_refs: [ref] });
    assert(!w.isError, `write: ${w.text}`);
    await onlyTheWorkspaceReads(agent.gaii, name, `${name} words`);
    const none = await call({ key: key(`${name}-none`), value: 1, visibility: 'workspace' });
    assert(none.isError && /workspace_refs/.test(none.text), `no workspace is refused: ${none.text}`);
    await absent(agent.token, `${name}-none`);
    const level = await call({ key: key(`${name}-none`), value: 1, visibility: 'owner', workspace_refs: [ref] });
    assert(level.isError && /"workspace" only/.test(level.text), `a workspace at another level is refused: ${level.text}`);
    await absent(agent.token, `${name}-none`);
    const patch = await call({ key: key(name), patch: { a: 1 }, workspace_refs: [ref] });
    assert(patch.isError && /takes no workspace_refs/.test(patch.text), `a patch takes none: ${patch.text}`);
  });
}

await test('a share with a workspace the writer cannot read is stored with a warning, and opens to that workspace alone', async () => {
  for (const [name, target] of [['outside', ref], ['nowhere', `${ref.split('/')[0]}/ws-none`]] as const) {
    const w = await send('POST', '/v1/memory', dave.token, { key: key(name), value: `${name} words`, visibility: 'workspace', workspace_refs: [target] });
    assert(w.status === 201, `${name}: ${w.status} ${JSON.stringify(w.body?.error)}`);
    assert(JSON.stringify(w.body.data.warnings ?? []).includes('NOT_IN_WORKSPACE'), `${name} warns: ${JSON.stringify(w.body.data)}`);
    const c = await readAs(ghii(dave), name, carol.token);
    expectRefusal(c, 404, 'NOT_FOUND');
  }
  const b = await readAs(ghii(dave), 'outside', bob.token);
  assert(b.status === 200 && b.body.data.value === 'outside words', `bob reads what was sent to his workspace: ${b.status}`);
  expectRefusal(await readAs(ghii(dave), 'nowhere', bob.token), 404, 'NOT_FOUND');
  const bulk = await send('POST', '/v1/memory/bulk', dave.token, { entries: [{ key: key('outside-bulk'), value: 1, visibility: 'workspace', workspace_refs: [ref] }] });
  assert(JSON.stringify(bulk.body.data.warnings ?? []).includes('NOT_IN_WORKSPACE'), `bulk warns: ${JSON.stringify(bulk.body.data)}`);
  const read = await send('GET', `/v1/organisms/${ref.split('/')[0]}/workspace?ws=${WS}`, dave.token);
  assert(!read.body?.data?.manifest, 'sending gives the writer no way to read the workspace');
});

finish();
