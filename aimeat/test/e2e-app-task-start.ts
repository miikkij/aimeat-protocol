/**
 * @file test/e2e-app-task-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app the owner granted task:write may start a task that would otherwise wait for the
 *   owner in person (services/task/start-op.ts). The owner sees each such start, and may make an
 *   agent's tasks wait for them also when an app starts them. This suite holds the three things the
 *   2026-11-19 change promises:
 *     1. an app's start of a task the floor held writes an entry with event `task.started_by_app` in the
 *        owner's trail and sends the owner a `task_started_by_app` notification naming the app, the task
 *        and why it waited; a start that waited for nobody in person writes neither;
 *     2. with the agent's `task_start_app_waits` on, the app's start is refused like any other caller's
 *        and the task stays queued, while the owner in person still starts it;
 *     3. the app cannot switch the setting off, the agent cannot set its own, and another owner's
 *        notifications never carry the notice.
 *   The app's start without the setting stays as e2e-app-grants-tasks.ts holds it. Section 3 holds the
 *   same setting on MCP (aimeat_agent_task_start_set sets it and aimeat_agents_list reads it), the
 *   agent's refusal for its own over MCP, and the app's refusal to turn it off.
 *   Section 4 holds the agent's option questions (GET /v1/agents/:name/prompts and the answer route):
 *   an app with task:read sees the ones that belong to a task and no other, one with task:write answers
 *   them once, in the question's conversation and under the app's name, and an app without the word, an
 *   agent, another owner and an app of an owner who keeps the agent's work for themselves are refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-task-start
 * @version-history
 *   v1.2.0 — 2026-12-24 — Section 4: the questions an agent asks about a task, read and answered in an app.
 *   2026-12-15 — Rule 2b: the owner's start and the task-start setting changes read back.
 *   v1.1.1 — 2026-11-19 — On the shared harness (test/helpers/harness.ts); every test as it was.
 *   v1.1.0 — 2026-11-19 — Section 3: the setting over MCP, the agent's own over MCP, the app's off.
 *   v1.0.0 — 2026-11-19 — Initial (feature audit 2026-11-19, item 2.1).
 */
import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const FILENAME = 'task-starter.html';
const APP_NAME = 'Task Starter';
const REDIRECT = 'http://localhost:9922/callback';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

async function agentToken(gaii: string, priv: string): Promise<string> {
  const ts = new Date().toISOString();
  const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(priv, 'base64'))).toString('base64');
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
  assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

interface Owner { name: string; token: string }
interface Agent { name: string; gaii: string; token: string }

async function newOwner(prefix: string): Promise<Owner> {
  const name = `${prefix}${Date.now() % 1000000}`;
  return { name, token: (await registerOwner(BASE, name)).token };
}
async function newAgent(owner: Owner, name: string, scopes: string[]): Promise<Agent> {
  const { status, body } = await json('/v1/agents', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ name, owner: owner.name, capabilities: ['tasks'], scopes }),
  });
  assert(status === 201, `agent ${name} ${status}: ${JSON.stringify(body)}`);
  const gaii = body.data.agent.gaii as string;
  return { name, gaii, token: await agentToken(gaii, body.data.private_key) };
}

const codeVerifier = randomBytes(32).toString('base64url');
const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

/** Publish the app for `owner` and run the app-grant flow for `scopes`; returns the app's token. */
async function grantApp(owner: Owner, scopes: string[]): Promise<string> {
  const pub = await json('/v1/apps', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ filename: FILENAME, content: b64('<!DOCTYPE html><html><body>starter</body></html>'), name: APP_NAME, description: 'starts tasks', category: 'utility' }),
  });
  assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
  const q = new URLSearchParams({
    app: `${owner.name}/${FILENAME}`, response_type: 'code', scope: scopes.join(' '),
    redirect_uri: REDIRECT, state: 'x', code_challenge: codeChallenge, code_challenge_method: 'S256',
  });
  const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
  assert(authz.status === 302, `authorize: ${authz.status}`);
  const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')![1]);
  const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ request_id: rid }) });
  assert(con.status === 200 && con.body.ok, `consent: ${con.status} ${JSON.stringify(con.body)}`);
  const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
  const tok = await json('/v1/app-grants/token', {
    method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: REDIRECT }),
  });
  assert(tok.status === 200 && tok.body.ok, `token: ${tok.status} ${JSON.stringify(tok.body)}`);
  return tok.body.data.access_token;
}

async function createTask(token: string, agent: string, title: string) {
  return json(`/v1/agents/${agent}/tasks`, { method: 'POST', headers: auth(token), body: JSON.stringify({ title, description: title }) });
}
async function startTask(token: string, agent: string, taskId: string) {
  return json(`/v1/agents/${agent}/tasks/${taskId}/start`, { method: 'POST', headers: auth(token) });
}
async function setAppWaits(token: string, agent: string, value: unknown) {
  return json(`/v1/agents/${agent}/task-start`, { method: 'PATCH', headers: auth(token), body: JSON.stringify({ task_start_app_waits: value }) });
}
async function appNotices(token: string, taskId?: string): Promise<any[]> {
  const { body } = await json('/v1/notifications?limit=200', { headers: auth(token) });
  return (body?.data?.notifications ?? []).filter((n: any) => n.type === 'task_started_by_app' && (!taskId || String(n.link ?? '').includes(taskId)));
}
async function trailEvents(token: string, taskId: string): Promise<any[]> {
  const { body } = await json('/v1/build-with-you/trail?limit=500', { headers: auth(token) });
  return (body?.data?.entries ?? []).filter((e: any) => e.event === 'task.started_by_app' && e.target === taskId);
}
async function taskStatus(token: string, agent: string, taskId: string): Promise<string> {
  const { body } = await json(`/v1/agents/${agent}/tasks/${taskId}`, { headers: auth(token) });
  return body?.data?.task?.status;
}

console.log('\n=== An app starts a task that waits for the owner ===\n');

const owner = await newOwner('appstart');
const other = await newOwner('appstranger');
let buyer!: Agent, chat!: Agent, helper!: Agent, appToken = '';

console.log('Setup');
await test('An agent that can spend money, the owner\'s chat AI, and an app granted task:read and task:write', async () => {
  buyer = await newAgent(owner, 'buyer', ['task:read', 'task:write', 'commerce:buy']);
  chat = await newAgent(owner, 'chatai', ['task:read', 'task:write', 'agent:write']);
  helper = await newAgent(owner, 'helper', ['task:read', 'task:write']);
  appToken = await grantApp(owner, ['task:read', 'task:write']);
  assert(!!buyer.token && !!chat.token && !!appToken, 'every token issued');
});

console.log('\n1. The owner sees each start');
let heldId = '';
await test('1a. The app starts a task the floor held: it runs, and the owner\'s trail names the app and the task', async () => {
  const r = await createTask(appToken, 'buyer', 'Buy the paper');
  assert(r.status === 201 && r.body.data.task.status === 'queued', `create ${r.status} ${r.body?.data?.task?.status}`);
  assert(r.body.data.start.waits_because === 'floor', `waits ${JSON.stringify(r.body.data.start)}`);
  heldId = r.body.data.task.id;
  const s = await startTask(appToken, 'buyer', heldId);
  assert(s.status === 200 && s.body.data.task.status === 'active', `start ${s.status} ${JSON.stringify(s.body?.error)}`);
  const events = await trailEvents(owner.token, heldId);
  assert(events.length === 1, `one trail entry, got ${events.length}`);
  assert(events[0].actorKind === 'app' && events[0].actorName === APP_NAME, `actor ${events[0].actorKind} ${events[0].actorName}`);
  assert(String(events[0].detail ?? '').includes(APP_NAME) && String(events[0].detail ?? '').includes('Buy the paper'),
    `detail names the app and the task: ${events[0].detail}`);
});

await test('1b. The owner gets a notification: which app, which task, why it waited, and where the setting is', async () => {
  const notices = await appNotices(owner.token, heldId);
  assert(notices.length === 1, `one notice, got ${notices.length}`);
  const n = notices[0];
  assert(n.i18n?.key === 'task_started_by_app', `key ${n.i18n?.key}`);
  assert(n.i18n?.vars?.app === APP_NAME && n.i18n?.vars?.title === 'Buy the paper', `vars ${JSON.stringify(n.i18n?.vars)}`);
  assert(String(n.title).includes(APP_NAME) && String(n.title).includes('Buy the paper'), `title ${n.title}`);
  assert(String(n.body).length > 0, 'a body that says why it waited');
  assert((n.actions ?? []).some((a: any) => a.kind === 'navigate' && String(a.link).includes('agent=buyer')), `settings button ${JSON.stringify(n.actions)}`);
});

await test('1c. A start of a task that waited for nobody in person writes no entry and no notification', async () => {
  const r = await createTask(appToken, 'helper', 'Sort the notes');
  assert(r.status === 201 && r.body.data.task.status === 'queued', `create ${r.status}`);
  const s = await startTask(appToken, 'helper', r.body.data.task.id);
  assert(s.status === 200, `start ${s.status}`);
  assert((await trailEvents(owner.token, r.body.data.task.id)).length === 0, 'no trail entry');
  assert((await appNotices(owner.token, r.body.data.task.id)).length === 0, 'no notice');
});

await test('1d. Another owner never gets the notice', async () => {
  assert((await appNotices(other.token)).length === 0, 'none for the other owner');
});

console.log('\n2. Wait for me also when an app starts it');
let waitId = '';
await test('2a. The owner turns the setting on, and the agent list says so', async () => {
  const set = await setAppWaits(owner.token, 'buyer', true);
  assert(set.status === 200 && set.body.data.task_start_app_waits === true, `set ${set.status} ${JSON.stringify(set.body)}`);
  const { body } = await json('/v1/agents', { headers: auth(owner.token) });
  const a = (body?.data?.agents ?? []).find((x: any) => x.name === 'buyer');
  assert(a?.task_start_app_waits === true, `list ${JSON.stringify(a?.task_start_app_waits)}`);
  // The setting sits beside task_start and does not change it.
  assert(a?.task_start === null, `task_start untouched: ${a?.task_start}`);
});

await test('2b. The app\'s start is refused and the task stays queued for the owner', async () => {
  const r = await createTask(appToken, 'buyer', 'Buy more paper');
  waitId = r.body.data.task.id;
  const s = await startTask(appToken, 'buyer', waitId);
  assert(s.status === 403 && s.body.error?.code === 'OWNER_MUST_START', `app ${s.status} ${s.body.error?.code}`);
  assert(await taskStatus(owner.token, 'buyer', waitId) === 'queued', 'still queued');
  assert((await trailEvents(owner.token, waitId)).length === 0, 'a refused start is no app start');
});

await test('2c. The owner in person still starts it', async () => {
  const s = await startTask(owner.token, 'buyer', waitId);
  assert(s.status === 200 && s.body.data.task.status === 'active', `owner ${s.status}`);
  assert(await taskStatus(owner.token, 'buyer', waitId) === 'active', 'the owner\'s start does not read back');
});

await test('2d. The owner\'s chat AI may set it over REST, and off again; the agent itself may not', async () => {
  const self = await setAppWaits(buyer.token, 'buyer', false);
  assert(self.status === 403, `agent itself ${self.status}`);
  const waitsOf = async () => ((await json('/v1/agents', { headers: auth(owner.token) })).body?.data?.agents ?? [])
    .find((a: any) => a.name === 'buyer')?.task_start_app_waits;
  assert(await waitsOf() === true, 'the agent\'s refused change moved the setting');
  const off = await setAppWaits(chat.token, 'buyer', false);
  assert(off.status === 200 && off.body.data.task_start_app_waits === false, `chat off ${off.status} ${JSON.stringify(off.body)}`);
  assert(await waitsOf() === false, 'off does not read back');
  const on = await setAppWaits(chat.token, 'buyer', true);
  assert(on.status === 200 && on.body.data.task_start_app_waits === true, `chat on ${on.status}`);
  assert(await waitsOf() === true, 'on does not read back');
});

await test('2e. A value that is not true or false is refused, and a body with neither field still is', async () => {
  const bad = await setAppWaits(owner.token, 'buyer', 'yes');
  // The contract's request check (VALIDATION_ERROR) or the service's own (INVALID_INPUT), whichever reads it first.
  assert(bad.status === 400 && ['VALIDATION_ERROR', 'INVALID_INPUT'].includes(bad.body.error?.code), `bad ${bad.status} ${bad.body.error?.code}`);
  const empty = await json('/v1/agents/buyer/task-start', { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({}) });
  assert(empty.status === 400, `empty ${empty.status}`);
});

await test('2f. Another owner cannot change it', async () => {
  const x = await setAppWaits(other.token, encodeURIComponent(buyer.gaii), false);
  // The agent exists, so the answer is the ownership refusal, not a missing record.
  assert(x.status === 403, `cross-owner ${x.status}`);
  const { body } = await json('/v1/agents', { headers: auth(owner.token) });
  assert((body?.data?.agents ?? []).find((a: any) => a.name === 'buyer')?.task_start_app_waits === true, 'unchanged');
});

console.log('\n3. The same setting from the chat, and who may not change it');
let ai!: Agent;
/** buyer's task_start_app_waits as aimeat_agents_list reads it on `session`. */
async function appWaitsOverMcp(session: Awaited<ReturnType<typeof openSession>>): Promise<unknown> {
  const list = await callTool(session, 'aimeat_agents_list', {});
  assert(!list.isError, `aimeat_agents_list: ${list.text.slice(0, 200)}`);
  const agents = list.data?.agents ?? list.data?.structuredContent?.agents ?? [];
  return agents.find((a: any) => a.name === 'buyer')?.task_start_app_waits;
}

await test('3a. The owner\'s AI turns it off and on over MCP, and its agent list reads each value', async () => {
  ai = await newAgent(owner, 'mcpai', ['agent:read', 'agent:write']);
  const s = await openSession(BASE, ai.token, 'e2e-app-task-start');
  const off = await callTool(s, 'aimeat_agent_task_start_set', { target_agent_name: 'buyer', task_start_app_waits: false });
  assert(!off.isError && off.data.task_start_app_waits === false, `off ${off.text.slice(0, 300)}`);
  assert(await appWaitsOverMcp(s) === false, 'the list reads false');
  const on = await callTool(s, 'aimeat_agent_task_start_set', { target_agent_name: 'buyer', task_start_app_waits: true });
  assert(!on.isError && on.data.task_start_app_waits === true, `on ${on.text.slice(0, 300)}`);
  assert(await appWaitsOverMcp(s) === true, 'the list reads true');
  // task_start is left as it was: only the field the call named changes.
  assert(on.data.task_start === null, `task_start untouched: ${on.data.task_start}`);
});

await test('3b. An agent cannot set its own over MCP: ACCESS_DENIED, and its value stays unset', async () => {
  const s = await openSession(BASE, ai.token, 'e2e-app-task-start-self');
  const self = await callTool(s, 'aimeat_agent_task_start_set', { target_agent_name: 'mcpai', task_start_app_waits: true });
  assert(self.isError && self.offered && /^ACCESS_DENIED: /.test(self.text), `self ${self.text.slice(0, 300)}`);
  const { body } = await json('/v1/agents', { headers: auth(owner.token) });
  assert((body?.data?.agents ?? []).find((a: any) => a.name === 'mcpai')?.task_start_app_waits === false, 'mcpai unchanged');
});

await test('3c. The app cannot turn it off: refused, and the setting stays on', async () => {
  const off = await setAppWaits(appToken, 'buyer', false);
  assert(off.status === 403, `app off ${off.status} ${JSON.stringify(off.body?.error)}`);  const { body } = await json('/v1/agents', { headers: auth(owner.token) });
  assert((body?.data?.agents ?? []).find((a: any) => a.name === 'buyer')?.task_start_app_waits === true, 'still on');
  const s = await startTask(appToken, 'buyer', (await createTask(appToken, 'buyer', 'Buy the ink')).body.data.task.id);
  assert(s.status === 403 && s.body.error?.code === 'OWNER_MUST_START', `the app still waits: ${s.status} ${s.body.error?.code}`);
});

console.log('\n4. What an agent asks about a task');

async function ask(agent: Agent, promptId: string, over: { taskId?: string; allowOther?: boolean } = {}): Promise<any> {
  const { status, body } = await json(`/v1/agents/${agent.name}/messages`, {
    method: 'POST', headers: auth(agent.token),
    body: JSON.stringify({
      direction: 'outbound', content: 'Which colour?', ...(over.taskId ? { linked_task_id: over.taskId } : {}),
      metadata: { prompt: { prompt_id: promptId, question: 'Which colour?', options: ['red', 'blue'], allow_other: over.allowOther ?? true } },
    }),
  });
  assert(status === 201, `ask ${status}: ${JSON.stringify(body)}`);
  return body.data.message;
}
const prompts = (token: string, agent: string, taskId?: string) =>
  json(`/v1/agents/${agent}/prompts${taskId ? `?task_id=${taskId}` : ''}`, { headers: auth(token) });
const answer = (token: string, agent: string, id: string, choice: unknown) =>
  json(`/v1/agents/${agent}/prompts/${id}/answer`, { method: 'POST', headers: auth(token), body: JSON.stringify({ choice }) });
const idsOf = (r: any): string[] => (r.body?.data?.prompts ?? []).map((p: any) => p.message_id);

let taskQ: any, plainQ: any, helpTask = '';
await test('4a. The app lists the question that belongs to a task and not the other; the owner and the agent list both', async () => {
  helpTask = (await createTask(appToken, 'helper', 'Paint the door')).body.data.task.id;
  taskQ = await ask(helper, 'colour', { taskId: helpTask });
  plainQ = await ask(helper, 'private');
  const seen = await prompts(appToken, 'helper');
  assert(seen.status === 200 && sameJson(idsOf(seen), [taskQ.id]), `app ${seen.status} ${JSON.stringify(seen.body)}`);
  const p = seen.body.data.prompts[0];
  assert(p.prompt_id === 'colour' && p.question === 'Which colour?' && p.options.join() === 'red,blue' && p.allow_other === true
    && p.task_id === helpTask && p.thread_id === taskQ.threadId, `the question's fields: ${JSON.stringify(p)}`);
  assert(idsOf(await prompts(appToken, 'helper', helpTask)).length === 1, 'the task\'s own list');
  assert(idsOf(await prompts(appToken, 'helper', '00000000-0000-4000-8000-000000000000')).length === 0, 'another task has none');
  for (const [who, token] of [['owner', owner.token], ['agent', helper.token]] as const) {
    assert(sameJson(idsOf(await prompts(token, 'helper')), [taskQ.id, plainQ.id]), `${who} lists both, oldest first`);
  }
});

await test('4b. Refused, and nothing is answered: the question outside a task, the agent itself, another agent, another owner, an app without the word', async () => {
  const noWord = await grantApp(owner, ['memory:read']);
  const readOnly = await grantApp(owner, ['task:read']);
  // The app cannot answer what it does not see.
  expectRefusal(await answer(appToken, 'helper', plainQ.id, 'red'), 404, 'NOT_FOUND');
  for (const [token, code] of [[helper.token, 'ACCESS_DENIED'], [chat.token, 'ACCESS_DENIED'], [noWord, 'SCOPE_DENIED'], [readOnly, 'SCOPE_DENIED']] as const) {
    expectRefusal(await answer(token, 'helper', taskQ.id, 'red'), 403, code);
  }
  const sibling = await json('/v1/agents/helper/prompts', { headers: auth(chat.token) });
  expectRefusal(sibling, 403, 'ACCESS_DENIED');
  expectRefusal(await json('/v1/agents/helper/prompts', { headers: auth(noWord) }), 403, 'SCOPE_DENIED');
  assert(idsOf(await prompts(readOnly, 'helper')).length === 1, 'task:read lists');
  const theirs = await prompts(other.token, 'helper');
  assert(idsOf(theirs).length === 0, `another owner reads nothing: ${JSON.stringify(theirs.body)}`);
  const full = encodeURIComponent(helper.gaii);
  expectRefusal(await json(`/v1/agents/${full}/prompts`, { headers: auth(other.token) }), 403, 'ACCESS_DENIED');
  expectRefusal(await answer(other.token, full, taskQ.id, 'red'), 403, 'ACCESS_DENIED');
  assert(idsOf(await prompts(owner.token, 'helper')).length === 2, 'both questions are still open');
});

await test('4c. Two answers at the same moment: one is taken, and the agent reads it once, in the question\'s conversation, with the app\'s name', async () => {
  const both = await Promise.all([answer(appToken, 'helper', taskQ.id, 'red'), answer(owner.token, 'helper', taskQ.id, 'red')]);
  assert(both.map(r => r.status).sort().join() === '201,409', `statuses ${both.map(r => r.status).join()}`);
  assert(both.find(r => r.status === 409)!.body.error.code === 'PROMPT_ANSWERED', 'the refusal names the reason');
  const inbox = await json('/v1/agents/helper/messages/inbox', { headers: auth(helper.token) });
  const got = (inbox.body?.data?.messages ?? []).filter((m: any) => m.metadata?.promptAnswer?.promptId === 'colour');
  assert(got.length === 1 && got[0].metadata.promptAnswer.choice === 'red' && got[0].metadata.promptAnswer.isOther === false
    && got[0].threadId === taskQ.threadId && got[0].linkedTaskId === helpTask, `the agent's inbox: ${JSON.stringify(got)}`);
  assert(got[0].metadata.promptAnswer.viaApp === (both[0].status === 201 ? APP_NAME : undefined), `via ${got[0].metadata.promptAnswer.viaApp}`);
  assert(idsOf(await prompts(appToken, 'helper')).length === 0, 'the question is closed');
  assert((await answer(appToken, 'helper', taskQ.id, 'blue')).status === 409, 'a later answer is refused');
});

await test('4d. The app answers by the prompt id in the person\'s own words, only when the question allows it, and the owner reads which app sent it', async () => {
  const strict = await ask(helper, 'size', { taskId: helpTask, allowOther: false });
  const no = await answer(appToken, 'helper', 'size', 'huge');
  assert(no.status === 400, `outside the options: ${no.status}`);
  assert((await answer(appToken, 'helper', 'size', '  ')).status === 400, 'an empty answer');
  assert((await answer(appToken, 'helper', strict.id, 'blue')).status === 201, 'one of the options');
  const open = await ask(helper, 'words', { taskId: helpTask });
  assert((await answer(appToken, 'helper', 'words', 'green, please')).status === 201, 'own words');
  const hist = await json(`/v1/agents/helper/messages?thread_id=${open.threadId}`, { headers: auth(owner.token) });
  const a = (hist.body?.data?.messages ?? []).find((m: any) => m.metadata?.promptAnswer)?.metadata.promptAnswer;
  assert(a?.choice === 'green, please' && a.isOther === true && a.viaApp === APP_NAME, `the owner's page: ${JSON.stringify(a)}`);
});

await test('4e. The app\'s name cannot be written by the sender of a plain message', async () => {
  const q = await ask(helper, 'forged');
  await json('/v1/agents/helper/messages', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ direction: 'inbound', content: 'red', thread_id: q.threadId, metadata: { prompt_answer: { prompt_id: 'forged', choice: 'red', is_other: false, via_app: 'Other App', viaApp: 'Other App' } } }),
  });
  const hist = await json(`/v1/agents/helper/messages?thread_id=${q.threadId}`, { headers: auth(owner.token) });
  const a = (hist.body?.data?.messages ?? []).find((m: any) => m.metadata?.promptAnswer)?.metadata.promptAnswer;
  assert(a?.choice === 'red' && a.viaApp === undefined, `stored ${JSON.stringify(a)}`);
});

await test('4e2. The Messages page\'s own answer and the app\'s answer are one answer, after each other and at the same moment', async () => {
  const pageSends = (q: any, choice: string) => json('/v1/agents/helper/messages', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ direction: 'inbound', content: choice, thread_id: q.threadId, metadata: { prompt_answer: { prompt_id: q.metadata.prompt.promptId, choice, is_other: false } } }),
  });
  const answersIn = async (q: any) => ((await json(`/v1/agents/helper/messages?thread_id=${q.threadId}`, { headers: auth(owner.token) })).body?.data?.messages ?? [])
    .filter((m: any) => m.metadata?.promptAnswer?.promptId === q.metadata.prompt.promptId).map((m: any) => m.metadata.promptAnswer.choice);
  const first = await ask(helper, 'approve', { taskId: helpTask });
  assert((await answer(appToken, 'helper', first.id, 'red')).status === 201, 'the app answers');
  expectRefusal(await pageSends(first, 'blue'), 409, 'PROMPT_ANSWERED');
  assert(sameJson(await answersIn(first), ['red']), `the agent holds one answer: ${await answersIn(first)}`);
  // Another task's question under the same prompt id stays open through all of it.
  const task2 = (await createTask(appToken, 'helper', 'Paint the gate')).body.data.task.id;
  const elsewhere = await ask(helper, 'approve', { taskId: task2 });
  expectRefusal(await pageSends(first, 'blue'), 409, 'PROMPT_ANSWERED');
  assert(sameJson(idsOf(await prompts(appToken, 'helper', task2)), [elsewhere.id]), 'the other task\'s question is open');
  assert((await pageSends(elsewhere, 'blue')).status === 201, 'the page answers the open one');
  expectRefusal(await answer(appToken, 'helper', elsewhere.id, 'red'), 409, 'PROMPT_ANSWERED');
  const race = await ask(helper, 'race', { taskId: helpTask });
  const both = await Promise.all([pageSends(race, 'blue'), answer(appToken, 'helper', race.id, 'red')]);
  assert(both.map(r => r.status).sort().join() === '201,409', `statuses ${both.map(r => r.status).join()}`);
  assert((await answersIn(race)).length === 1, 'one answer is stored');
});

await test('4f. An owner who keeps the agent\'s work for themselves answers in person: the app is refused, the owner is not', async () => {
  const id = (await createTask(appToken, 'buyer', 'Buy the frame')).body.data.task.id;
  const q = await ask(buyer, 'price', { taskId: id });
  const r = await answer(appToken, 'buyer', q.id, 'red');
  assert(r.status === 403 && r.body.error?.code === 'OWNER_ANSWERS', `app ${r.status} ${r.body.error?.code}`);
  assert(idsOf(await prompts(appToken, 'buyer')).length === 1, 'still open, and the app still shows it');
  const mine = await answer(owner.token, 'buyer', q.id, 'red');
  assert(mine.status === 201 && mine.body.data.message.metadata.promptAnswer.viaApp === undefined, `owner ${mine.status}`);
  assert(idsOf(await prompts(owner.token, 'buyer')).length === 0, 'answered');
});

finish();
