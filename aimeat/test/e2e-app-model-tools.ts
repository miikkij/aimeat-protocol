/**
 * @file test/e2e-app-model-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app tools a data model gives (services/app-model-tools/): a publish writes them into the
 *   app's manifest, and a call lists, saves, moves, proposes and deletes the caller's own records on the
 *   caller's own rights, on REST, the node MCP and the CLI. The refusals beside it: another account
 *   without a grant for the app, with a narrower grant, and with a grant but outside the workspace; an
 *   agent without the permission word; a kind only a person writes; a record that breaks the model.
 * @structure model and page; publish; own records; row table; workspace records; another account; republish, fork
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-model-tools
 * @version-history
 *   v1.1.0 — 2026-12-26 — One answer of each person under an id the app gives to everybody (security review portion 82).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { assert, BASE, countFailure, finish, json, test } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { approveApp } from './helpers/app-grant.js';

const stamp = randomBytes(4).toString('hex'), APP = `mt${stamp}`, FILE = `${APP}.html`, WS = 'ws-model-tools';
interface Person { name: string; token: string }
interface Answer { ok: boolean; code: string; data: any; text: string }
const people: Person[] = [];

const api = (path: string, token?: string, method = 'GET', body?: unknown) => json(path, {
  method, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
async function makePerson(prefix: string): Promise<Person> {
  const name = prefix + stamp, password = 'ModelTools1234';
  const made = await api('/v1/ghii', undefined, 'POST', { username: name, display_name: name, password });
  assert(made.status === 201, `register ${made.status}`);
  const login = await ownerSignIn(BASE, name, password);
  assert(login.status === 200, `sign in ${login.status}`);
  const person = { name, token: login.body.data.token as string };
  people.push(person);
  return person;
}

const step = (id: string, label: string, from: string, to: string, more = {}) => ({ id, label, from, to, ...more });
const kinds = {
  task: { label: 'Task', store: 'mine', personal: false, why: 'To remember what to do', tools: ['list', 'save', 'remove'],
    fields: { name: { type: 'text', label: 'Task', required: true }, done: { type: 'yesno', label: 'Done' }, due: { type: 'date', label: 'Due' }, note: { type: 'longtext', label: 'Note' }, photo: { type: 'picture', label: 'Photo' } } },
  firm: { label: 'Company', store: 'team', rows: true, personal: false, why: 'To know whom the team works with', title: 'name', tools: ['list', 'save', 'remove'],
    fields: { name: { type: 'text', label: 'Name', required: true } } },
  deal: { label: 'Deal', store: 'team', rows: { by: ['state'] }, personal: false, why: 'To see what is coming', title: 'name', writers: ['person', 'agent'],
    tools: ['list', 'save', 'move', 'remove', 'propose'],
    conditions: { big: { label: 'Big', when: { value: { over: 1000 } } } },
    fields: {
      name: { type: 'text', label: 'Deal', required: true }, firm: { type: 'ref', to: 'firm', label: 'Company' }, value: { type: 'money', label: 'Value', currency: 'EUR' },
      state: { type: 'choice', label: 'State', default: 'open', options: { open: 'Open', won: 'Won', lost: 'Lost' },
        moves: [step('win', 'Won', 'open', 'won', { set: { closed: 'now' } }), step('lose', 'Lost', 'open', 'lost', { ask: ['reason'] })] },
      reason: { type: 'text', label: 'Reason', required: true, when: { state: 'lost' } }, closed: { type: 'datetime', label: 'Closed', readonly: true },
    } },
  memo: { label: 'Memo', store: 'team', personal: false, why: 'To agree on things', writers: ['person'], tools: ['list', 'save', 'remove'],
    fields: { name: { type: 'text', label: 'Memo', required: true } } },
  praise: { label: 'Praise', store: 'public', personal: false, why: 'To thank in public', tools: ['list', 'save'],
    fields: { name: { type: 'text', label: 'Praise', required: true } } },
};
const SCOPES = 'memory:read memory:write memory:delete organism:read organism:write organism:rows';
const page = (its: object) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Model tools</title><meta name="aimeat-scopes" content="${SCOPES}">
<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-data.js"></script>
<script type="application/json" id="aimeat-model">${JSON.stringify({ app: APP, what: 'Tasks, deals and memos that a test keeps.', usedFor: 'To try every tool a data model gives.', kinds: its })}</script></head><body><p>Model tools</p><script>const m = AIMEAT.data.model(); m.task.load();</script></body></html>`;
const publish = (person: Person, its: object) => api('/v1/apps', person.token, 'POST', {
  filename: FILE, content: Buffer.from(page(its)).toString('base64'), name: 'Model tools', description: 'An app whose data model gives its tools', category: 'utility',
});

const rest = (owner: Person, token: string, file = FILE) => async (tool: string, input: object = {}): Promise<Answer> => {
  const r = await api(`/v1/apps/${owner.name}/${file}/webmcp/tools/${tool}`, token, 'POST', { input });
  return { ok: r.status === 200, code: r.body?.error?.code ?? '', data: r.body?.data?.result, text: `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}` };
};
const overTool = (owner: Person, session: McpSession, run: typeof callTool) => async (tool: string, input: object = {}): Promise<Answer> => {
  const r = await run(session, 'aimeat_app_tool_invoke', { owner: owner.name, app: FILE, tool, input });
  const code = r.isError ? (/^([A-Z][A-Z0-9_]+):/.exec(r.text)?.[1] ?? '') : '';
  return { ok: !r.isError, code, data: r.data?.result, text: r.text };
};
const cli: typeof callTool = async (session, name, args) => {
  const answer = await callToolOnCli(session, name, args ?? {});
  assert(answer, `the CLI has no ${name}`);
  return answer;
};
const refused = (a: Answer, code: string, what: string) => assert(!a.ok && a.code === code, `${what}: wanted ${code}, got ${a.text}`);

console.log(`App tools of a data model at ${BASE}`);
try {
  const alice = await makePerson('mta'), bob = await makePerson('mtb');
  const scopes = ['exchange:write', 'ext:invoke', 'memory:read', 'memory:write', 'memory:delete', 'organism:read', 'organism:write', 'organism:rows'];
  // The two words a person gives an agent that keeps their private records for them.
  const asOwner = ['memory:read-as-owner', 'memory:write-as-owner'];
  const claude = await makeAgent(BASE, alice, [...scopes, ...asOwner]), worker = await makeAgent(BASE, alice, scopes), reader = await makeAgent(BASE, alice, ['exchange:write', 'ext:invoke', 'memory:read', 'memory:read-as-owner']);
  const bobs = await makeAgent(BASE, bob, [...scopes, ...asOwner]);
  const session = await openSession(BASE, claude.token);
  const person = rest(alice, alice.token), mcp = overTool(alice, session, callTool), onCli = overTool(alice, session, cli);
  const surfaces: [string, (t: string, i?: object) => Promise<Answer>][] = [['REST', rest(alice, claude.token)], ['MCP', mcp], ['CLI', onCli]];
  let workspace = { organism_id: '', ws: WS };

  await test('a publish writes the tools of the model and names them', async () => {
    const r = await publish(alice, kinds);
    assert(r.status === 201, `publish ${r.status} ${JSON.stringify(r.body.error)}`);
    const said = r.body.data.data_model;
    assert(said?.problems?.length === 0, `problems ${JSON.stringify(said?.problems)}`);
    assert(said.tools.includes('deal_move') && said.tools.length === 16, `named ${JSON.stringify(said.tools)}`);
    const m = await api(`/v1/memory/${encodeURIComponent(claude.gaii.slice(claude.gaii.indexOf('#') + 1))}/apps.${FILE}.tools`);
    const tools = m.body?.data?.value?.tools ?? [];
    assert(tools.length === 16 && tools.every((t: any) => t.description && t.inputSchema), `manifest ${m.status} ${tools.length}`);
  });

  await test('a person and their agent save into the same records, on every surface', async () => {
    const mine = await person('task_save', { name: 'Call the plumber' });
    assert(mine.ok && mine.data.added && mine.data.record.id, mine.text);
    for (const [name, call] of surfaces) {
      const made = await call('task_save', { name: `From ${name}`, due: 'today' });
      assert(made.ok && /^\d{4}-\d\d-\d\d$/.test(made.data.record.due), `${name} ${made.text}`);
      const changed = await call('task_save', { id: mine.data.record.id, note: `seen by ${name}` });
      assert(changed.ok && !changed.data.added && changed.data.record.name === 'Call the plumber', `${name} change ${changed.text}`);
    }
    const all = await person('task_list', { sort: 'name' });
    assert(all.ok && all.data.total === 4 && all.data.records[0].note === 'seen by CLI', all.text);
    const found = await mcp('task_list', { q: 'plumber' });
    assert(found.data.count === 1 && found.data.total === 4, found.text);
    const stored = await api(`/v1/memory?prefix=${APP}.`, alice.token);
    const entry = stored.body.data.items.find((i: any) => i.key.includes('task'));
    assert(entry && JSON.stringify(entry.value).includes('From MCP'), 'the records stand in the person\'s own memory');
  });

  await test('what breaks the model is refused with the field, on every surface', async () => {
    for (const [name, call] of surfaces) {
      const empty = await call('task_save', { done: true });
      refused(empty, 'INVALID_RECORD', `${name} no name`);
      assert(empty.text.includes('name'), empty.text);
      refused(await call('task_save', { id: 'no-such', name: 'x' }), 'RECORD_NOT_FOUND', `${name} unknown record`);
      refused(await call('task_save', { name: 'x', color: 'red' }), 'INVALID_INPUT', `${name} unknown field`);
      refused(await call('task_list', { where: { color: 'red' } }), 'INVALID_FILTER', `${name} unknown filter`);
    }
    assert((await person('task_list')).data.total === 4, 'a refused save stored nothing');
  });

  await test('a long text is cut in a list and whole when the record is read', async () => {
    const long = 'a word '.repeat(200).trim();
    const made = await person('task_save', { name: 'Long', note: long });
    const listed = await person('task_list', { q: 'long' });
    assert(listed.data.records[0].cut?.[0] === 'note' && listed.data.records[0].note.length < 500, listed.text.slice(0, 300));
    const whole = await person('task_list', { id: made.data.record.id });
    assert(whole.data.records[0].note === long, 'whole');
  });

  await test('an agent without the permission word reads and does not write or delete', async () => {
    const limited = rest(alice, reader.token);
    assert((await limited('task_list')).ok, 'reads');
    const no = await limited('task_save', { name: 'Sneaked in' });
    assert(!no.ok && /^403/.test(no.text), no.text);
    assert(!(await person('task_list', { q: 'sneaked' })).data.count, 'nothing was stored');
  });

  await test('a deletion takes one record', async () => {
    const it = (await person('task_list', { q: 'from cli' })).data.records[0];
    const gone = await mcp('task_remove', { id: it.id });
    assert(gone.ok && gone.data.title === 'From CLI', gone.text);
    assert((await person('task_list')).data.total === 4, 'the others stay');
    refused(await mcp('task_remove', { id: it.id }), 'RECORD_NOT_FOUND', 'twice');
  });

  await test('a deleted record takes its own picture along, and leaves one that another record shows', async () => {
    const files = [`${APP}-task-one.png`, `${APP}-task-two.png`], ids: string[] = [];
    for (const key of files) {
      const up = await api('/v1/storage', alice.token, 'POST', { key, data: Buffer.from('picture').toString('base64'), mime_type: 'image/png', visibility: 'owner' });
      assert(up.status < 300, `upload ${up.status} ${JSON.stringify(up.body.error)}`);
    }
    for (const photo of [files[0], files[1], files[1]]) {
      const id = (await person('task_save', { name: 'With a photo' })).data.record.id as string;
      const set = await api(`/v1/memory/${APP}.task`, alice.token, 'PATCH', { patch: { items: { [id]: { photo } } } });
      assert(set.status === 200, `photo ${set.status}`);
      ids.push(id);
    }
    const there = async (key: string) => (await api(`/v1/storage/${key}`, alice.token)).status === 200;
    refused(await person('task_save', { id: ids[0], photo: files[1] }), 'INVALID_INPUT', 'a picture is not set by a tool');
    assert((await person('task_remove', { id: ids[0] })).ok && !(await there(files[0]!)), 'its own picture is gone');
    assert((await person('task_remove', { id: ids[1] })).ok && await there(files[1]!), 'the shared picture stays');
    assert((await person('task_remove', { id: ids[2] })).ok && !(await there(files[1]!)), 'until the last record that shows it goes');
  });

  await test('a shared kind says that no workspace is chosen, and takes one named in the call', async () => {
    refused(await person('deal_list'), 'WORKSPACE_NOT_CHOSEN', 'not chosen');
    const o = await api('/v1/organisms', alice.token, 'POST', { name: `Tools ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism ${o.status}`);
    workspace = { organism_id: o.body.data.organism.id, ws: WS };
    const space = (name: string, backing: string) => ({ name, schemaRef: `schema:${name}@1`, namespace: `shared.${name}`, backing, writeRole: 'member', mode: 'records', ...(name === 'deal' ? { indexOn: ['state'] } : {}) });
    const m = await api('/v1/memory', alice.token, 'POST', { key: `organism.${workspace.organism_id}.w.${WS}.meta.manifest`, visibility: 'private',
      value: { manifestVersion: '1', id: workspace.organism_id, name: 'Tools', kind: 'workspace', status: 'active', objectTypes: [space('firm', 'rows'), space('deal', 'rows'), space('memo', 'memory')] } });
    assert(m.status < 300, `manifest ${m.status} ${JSON.stringify(m.body.error)}`);
    const named = await mcp('firm_save', { name: 'Acme', workspace });
    assert(named.ok, named.text);
    assert((await api('/v1/memory', alice.token, 'POST', { key: `${APP}.workspace`, value: { orgId: workspace.organism_id, wsId: WS }, visibility: 'private' })).status < 300, 'choose');
    const chosen = await mcp('firm_list');
    assert(chosen.data?.total === 1, `the chosen workspace is read without being named: ${chosen.text}`);
    const colleague = rest(alice, worker.token);
    refused(await colleague('firm_list'), 'WORKSPACE_NEEDED', 'an agent that may not read the private choice');
    assert((await colleague('firm_list', { workspace })).data?.total === 1, 'and names the workspace');
    const asked = await colleague('task_save', { name: 'Not mine to write' });
    assert(!asked.ok && asked.text.includes('/v1/allow'), `and is told where the person allows the rest: ${asked.text}`);
  });

  await test('a row table is saved, asked and moved step by step, on every surface', async () => {
    for (const [name, call] of surfaces) {
      const made = await call('deal_save', { name: `Deal ${name}`, firm: 'acme', value: 1500.5 });
      assert(made.ok && made.data.record.state === 'open' && made.data.record.names.firm === 'Acme', `${name} ${made.text}`);
      const id = made.data.record.id as string, origin = made.data.record.origin;
      assert(origin?.by === 'agent' && origin.who === claude.gaii, `${name} says who wrote it: ${JSON.stringify(origin)}`);
      refused(await call('deal_save', { id, state: 'won' }), 'TAKE_THE_STEP', `${name} a step by saving`);
      refused(await call('deal_move', { id, step: 'lose' }), 'INVALID_RECORD', `${name} a reason is needed`);
      const won = await call('deal_move', { id, step: 'win' });
      assert(won.ok && won.data.record.state === 'won' && won.data.record.closed, `${name} ${won.text}`);
      refused(await call('deal_move', { id, step: 'win' }), 'STEP_NOT_OPEN', `${name} twice`);
      const again = await call('deal_list', { where: { state: 'won' }, condition: 'big', q: name.toLowerCase() });
      assert(again.ok && again.data.count === 1 && again.data.records[0].value === 1500.5, `${name} ${again.text}`);
    }
    const rows = await api(`/v1/organisms/${workspace.organism_id}/workspace/rows/deal?ws=${WS}`, alice.token);
    assert(rows.body.data.rows.length === 3 && rows.body.data.rows.every((r: any) => r.data?.state === 'won' || r.value?.state === 'won' || JSON.stringify(r).includes('"won"')), `rows ${JSON.stringify(rows.body.data.rows[0])}`);
    refused(await person('deal_save', { name: 'x', firm: 'Nobody' }), 'INVALID_RECORD', 'an unknown company');
  });

  await test('a proposal waits for a person and is in no list', async () => {
    const asked = await mcp('deal_propose', { records: [{ name: 'Maybe', value: 10 }], source: 'a mail' });
    assert(asked.ok && asked.data.proposed === 1, asked.text);
    assert((await person('deal_list')).data.total === 3, 'not among the deals');
    const waiting = await person('deal_list', { waiting: true });
    assert(waiting.data.count === 1 && waiting.data.records[0].name === 'Maybe', waiting.text);
    refused(await mcp('deal_save', { id: waiting.data.records[0].id, name: 'Accepted by itself' }), 'RECORD_NOT_FOUND', 'an agent does not accept its own proposal');
  });

  await test('a record that others point at is not deleted', async () => {
    const id = (await person('firm_list')).data.records[0].id;
    refused(await person('firm_remove', { id }), 'INVALID_RECORD', 'in use');
    assert((await person('firm_list')).data.total === 1, 'still there');
  });

  await test('a kind only a person writes refuses the agent and takes the person', async () => {
    for (const [name, call] of surfaces) refused(await call('memo_save', { name: 'By an agent' }), 'WRITER_NOT_ALLOWED', name);
    const made = await person('memo_save', { name: 'We agreed' });
    assert(made.ok, made.text);
    assert((await mcp('memo_list')).data.records[0].name === 'We agreed', 'the agent reads it');
    const gone = await person('memo_remove', { id: made.data.record.id });
    assert(gone.ok && (await person('memo_list')).data.total === 0, `and the person deletes it: ${gone.text}`);
  });

  await test('another account gets nothing before its person has allowed the app', async () => {
    const other = await openSession(BASE, bobs.token);
    for (const call of [rest(alice, bob.token), rest(alice, bobs.token), overTool(alice, other, callTool), overTool(alice, other, cli)]) {
      refused(await call('task_list'), 'APP_NOT_APPROVED', 'list');
      refused(await call('task_save', { name: 'x' }), 'APP_NOT_APPROVED', 'save');
      refused(await call('deal_list', { workspace }), 'APP_NOT_APPROVED', 'shared');
    }
  });

  await test('with a grant it reaches its own records only, as far as the grant goes', async () => {
    const his = rest(alice, bobs.token);
    await approveApp(BASE, { app: `${alice.name}/${FILE}`, scope: 'memory:read', token: bob.token });
    const list = await his('task_list');
    assert(list.ok && list.data.total === 0, `alice's tasks are not bob's: ${list.text}`);
    refused(await his('task_save', { name: 'x' }), 'APP_NOT_APPROVED', 'a reading grant does not write');
    await approveApp(BASE, { app: `${alice.name}/${FILE}`, scope: SCOPES, token: bob.token });
    const made = await his('task_save', { name: 'Bob\'s own' });
    assert(made.ok, made.text);
    assert((await his('task_list')).data.total === 1 && !(await person('task_list', { q: 'bob' })).data.count, 'kept apart');
    const outside = await his('deal_list', { workspace });
    assert(!outside.ok && /^40[34]/.test(outside.text), `not a member: ${outside.text}`);
    const wrote = await his('deal_save', { name: 'Planted', workspace });
    assert(!wrote.ok && (await person('deal_list')).data.total === 3, `not a member writes: ${wrote.text}`);
  });

  await test('public records are read by all and changed by their writer', async () => {
    const mine = await person('praise_save', { name: 'Thank you' });
    assert(mine.ok, mine.text);
    const his = rest(alice, bobs.token), seen = await his('praise_list');
    assert(seen.ok && seen.data.records.some((r: any) => r.name === 'Thank you'), seen.text);
    const changed = await his('praise_save', { id: mine.data.record.id, name: 'Changed by another' });
    assert(!changed.ok, changed.text);
    assert((await person('praise_list')).data.records[0].name === 'Thank you', 'unchanged');
  });

  await test('an id the app gives to everybody holds one answer of each person', async () => {
    const his = rest(alice, bobs.token), under = { shared_id: 'poll1' };
    const first = await person('praise_save', { ...under, name: 'Alice answers' });
    const second = await his('praise_save', { ...under, name: 'Bob answers' });
    assert(first.ok && first.data.added && second.ok && second.data.added, `${first.text} ${second.text}`);
    const changed = await his('praise_save', { ...under, name: 'Bob answers again' });
    assert(changed.ok && changed.data.added === false, changed.text);
    const names = (await person('praise_list', under)).data.records.map((r: any) => r.name).sort();
    assert(names.join() === 'Alice answers,Bob answers again', names.join());
    const hers = (await his('praise_list', under)).data.records.find((r: any) => r.name === 'Alice answers').id;
    const planted = await his('praise_save', { shared_id: hers, name: 'Planted' });
    assert(!planted.ok && planted.text.startsWith('403'), planted.text);
    assert((await person('praise_list', under)).data.records.some((r: any) => r.name === 'Alice answers'), 'unchanged');
  });

  await test('the owner\'s own tools stay beside the model\'s, and the model\'s take no price', async () => {
    const put = (tools: object[]) => api(`/v1/commerce/app-tools/${FILE}`, alice.token, 'PUT', { tools });
    const priced = await put([{ name: 'task_list', action_id: `model:${FILE}:task:list`, tollMorsels: 5 }]);
    assert(priced.status === 400 && priced.body.error.code === 'INVALID_TOOL_MANIFEST', `priced ${priced.status}`);
    const own = await put([{ name: 'ask_us', description: 'Ask the makers' }]);
    assert(own.status < 300 && own.body.data.tools.length === 17, `${own.status} ${JSON.stringify(own.body.error ?? own.body.data.tools.length)}`);
    assert((await person('task_list')).ok, 'still called');
  });

  await test('the tools follow the model at the next publish, and a tool that is gone is not called', async () => {
    const rest_ = Object.fromEntries(Object.entries(kinds).filter(([name]) => name !== 'praise'));
    const r = await publish(alice, { ...rest_, task: { ...kinds.task, tools: ['list'] } });
    assert(r.status < 300, `publish ${r.status} ${JSON.stringify(r.body.error)}`);
    const m = await api(`/v1/memory/apps.${FILE}.tools`, alice.token);
    const names = m.body.data.value.tools.map((t: any) => t.name);
    assert(names.includes('ask_us') && names.includes('task_list') && !names.includes('task_save') && !names.includes('praise_list'), names.join());
    const gone = await person('task_save', { name: 'x' });
    assert(!gone.ok && /^404/.test(gone.text), gone.text);
  });

  await test('a fork offers the tools under its own name, on its own data', async () => {
    const f = await api(`/v1/apps/${alice.name}/${FILE}/fork`, alice.token, 'POST', { new_filename: `fork${FILE}` });
    assert(f.status < 300, `fork ${f.status} ${JSON.stringify(f.body.error)}`);
    const name = f.body.data.filename ?? `fork${FILE}`;
    const m = await api(`/v1/memory/apps.${name}.tools`, alice.token);
    const tools = m.body?.data?.value?.tools ?? [];
    assert(tools.length > 0 && tools.every((t: any) => t.action_id.startsWith(`model:${name}:`)), JSON.stringify(tools.map((t: any) => t.action_id)));
    assert((await rest(alice, alice.token, name)('task_list')).ok, 'called');
  });
} catch (e) { countFailure(); console.error(`Setup failed: ${(e as Error).message}`); } finally {
  for (const p of people.reverse()) await test(`cleanup ${p.name.slice(0, 3)}`, async () => {
    assert((await api(`/v1/owners/${p.name}`, p.token, 'DELETE')).status === 200, 'owner cleanup');
  });
}
finish();
