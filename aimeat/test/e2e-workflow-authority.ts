/**
 * @file test/e2e-workflow-authority.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a workflow does in its owner's name, over REST and MCP (security review
 *   portion 39):
 *     - `fresh` clears a record no step writes only for a caller that may delete it: an agent without the
 *       delete permissions is refused at save and at start and the record stays; an agent that holds them
 *       and the owner in person clear it (F-540bfd58ab);
 *     - an answer to a review question marks the content the person was asked about: content replaced while
 *       the question waited stays unmarked, the answer counts, and the person is told (F-a9a850d003).
 *   Every workflow here is made of questions to a person only, so no agent and no model takes part.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflow-authority
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 600);
const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });

const READS = ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner'];
const DELETES = ['memory:delete', 'memory:write-as-owner'];

let alice: { name: string; token: string };
let reader: McpAgent;    // may save and run workflows and read alice's records, not delete them
let keeper: McpAgent;    // holds the two permissions a delete of alice's records asks
let readerMcp: McpSession;
let keeperMcp: McpSession;

const call = (token: string, method: string, path: string, body?: unknown) =>
  json(path, { method, headers: bearer(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
/** Write alice's record: 201 for a new key, 200 when the key is written over. */
const write = async (key: string, value: unknown, expected = 201): Promise<void> => {
  const r = await call(alice.token, 'POST', '/v1/memory', { key, value, visibility: 'private' });
  assert(r.status === expected, `write ${key}: ${r.status} ${short(r.body)}`);
};
const stored = async (key: string) => call(alice.token, 'GET', `/v1/memory/${key}`);

const question = (action: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: 'ask', description: 'ask', required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }, ...action }, ...extra,
});
/** `fresh` over a record the author named in a check and no step writes. */
const clears = (key: string) => ({
  title: 'Clears', description: 'clears a record before it asks', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', fresh: true,
  steps: [question({}, { success_signal: { kind: 'deterministic', key, op: 'exists' } })],
});

console.log('\n=== What a workflow does in its owner\'s name ===');

await test('setup: alice and two agents of hers', async () => {
  alice = await registerOwner(BASE, `wfauth${STAMP}`);
  reader = await makeAgent(BASE, alice, READS, `reader${STAMP}`);
  keeper = await makeAgent(BASE, alice, [...READS, ...DELETES], `keeper${STAMP}`);
  readerMcp = await openSession(BASE, reader.token);
  keeperMcp = await openSession(BASE, keeper.token);
});

await test('REST: an agent that may not delete does not save a workflow that clears a record, and nothing changes', async () => {
  await write('notes.rest', 'kept');
  const r = await call(reader.token, 'PUT', '/v1/workflows/clear-rest', clears('notes.rest'));
  expectRefusal(r, 403, 'SCOPE_DENIED');
  for (const word of DELETES) assert(short(r.body).includes(word), `the refusal names ${word}: ${short(r.body)}`);
  const def = await call(alice.token, 'GET', '/v1/workflows/clear-rest');
  assert(def.status === 404, `the workflow was not saved: ${def.status}`);
  const rec = await stored('notes.rest');
  assert(rec.status === 200 && rec.body.data.value === 'kept', `the record is there: ${rec.status} ${short(rec.body)}`);
});

await test('MCP: the same agent is refused the same save, and the same definition without fresh saves', async () => {
  const refused = await callTool(readerMcp, 'aimeat_workflow_save', { id: 'clear-mcp', definition: clears('notes.rest') });
  assert(refused.isError && refused.text.includes('memory:delete'), `refused over MCP: ${refused.text.slice(0, 400)}`);
  assert((await call(alice.token, 'GET', '/v1/workflows/clear-mcp')).status === 404, 'nothing was saved over MCP');
  const saved = await callTool(readerMcp, 'aimeat_workflow_save', { id: 'clear-mcp', definition: { ...clears('notes.rest'), fresh: false } });
  assert(!saved.isError, `without fresh it saves: ${saved.text.slice(0, 400)}`);
  assert((await call(alice.token, 'GET', '/v1/workflows/clear-mcp')).status === 200, 'the owner reads the saved workflow');
});

await test('an agent that may not delete does not start the owner\'s workflow that clears, and the record stays', async () => {
  const saved = await call(alice.token, 'PUT', '/v1/workflows/clear-owner', clears('notes.rest'));
  assert(saved.status === 200, `the owner saves it: ${saved.status} ${short(saved.body)}`);
  const r = await call(reader.token, 'POST', '/v1/workflows/clear-owner/run', { mode: 'full' });
  expectRefusal(r, 403, 'SCOPE_DENIED');
  const overMcp = await callTool(readerMcp, 'aimeat_workflow_run', { id: 'clear-owner', mode: 'full' });
  assert(overMcp.isError && overMcp.text.includes('memory:delete'), `refused over MCP: ${overMcp.text.slice(0, 400)}`);
  const rec = await stored('notes.rest');
  assert(rec.status === 200 && rec.body.data.value === 'kept', `the record is there: ${rec.status}`);
});

await test('the owner\'s own start clears the record', async () => {
  const r = await call(alice.token, 'POST', '/v1/workflows/clear-owner/run', { mode: 'full' });
  assert(r.status === 200, `the owner starts it: ${r.status} ${short(r.body)}`);
  assert((await stored('notes.rest')).status === 404, 'the record was cleared');
  const run = await call(alice.token, 'GET', `/v1/workflows/clear-owner/runs/${r.body.data.runId}`);
  assert(run.body.data.steps.ask.state === 'waiting-human', `the run asks its question: ${short(run.body.data?.steps)}`);
});

await test('MCP: an agent that holds the delete permissions saves, starts and clears', async () => {
  await write('notes.mcp', 'old');
  const saved = await callTool(keeperMcp, 'aimeat_workflow_save', { id: 'clear-keeper', definition: clears('notes.mcp') });
  assert(!saved.isError, `saved: ${saved.text.slice(0, 400)}`);
  const run = await callTool(keeperMcp, 'aimeat_workflow_run', { id: 'clear-keeper', mode: 'full' });
  assert(!run.isError, `started: ${run.text.slice(0, 400)}`);
  assert((await stored('notes.mcp')).status === 404, 'the record was cleared');
});

/** Start the review workflow and answer it, with `meanwhile` done while the question waits. */
async function review(key: string, meanwhile: () => Promise<void>): Promise<{ record: any; run: any }> {
  const id = `review-${key.split('.').pop()}`;
  const saved = await call(alice.token, 'PUT', `/v1/workflows/${id}`, {
    title: `Review ${key}`, description: 'a person reads a draft', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [question({ reviews_key: key, answer_to_key: `${key}.answer` })],
  });
  assert(saved.status === 200, `save ${id}: ${saved.status} ${short(saved.body)}`);
  const started = await call(alice.token, 'POST', `/v1/workflows/${id}/run`, { mode: 'full' });
  assert(started.status === 200, `start ${id}: ${started.status} ${short(started.body)}`);
  const runId = started.body.data.runId;
  await meanwhile();
  const answer = await call(alice.token, 'POST', `/v1/workflows/${id}/runs/${runId}/steps/ask/answer`, { picks: ['yes'] });
  assert(answer.status === 200, `the answer is accepted: ${answer.status} ${short(answer.body)}`);
  const mem = await stored(key);
  const run = await call(alice.token, 'GET', `/v1/workflows/${id}/runs/${runId}`);
  assert(run.body.data.steps.ask.state === 'green', `the answer counts: ${short(run.body.data?.steps?.ask)}`);
  return { record: mem.body.meta?.provenance?.record, run: run.body.data };
}

await test('an answer marks the content the person was asked about as reviewed', async () => {
  await write('draft.same', 'the text the person reads');
  const { record, run } = await review('draft.same', async () => undefined);
  assert(record?.humanInvolvement === 'editorial-control', `the review is recorded: ${short(record)}`);
  assert(run.steps.ask.human.reviews?.notMarked === undefined, `nothing says otherwise: ${short(run.steps.ask.human.reviews)}`);
});

await test('content replaced while the question waited is not marked, and the person is told', async () => {
  await write('draft.other', 'the text the person reads');
  const { record, run } = await review('draft.other', () => write('draft.other', 'a text nobody was asked about', 200));
  assert(record?.humanInvolvement !== 'editorial-control', `the new text is not marked as reviewed: ${short(record)}`);
  assert(run.steps.ask.human.reviews?.notMarked === 'changed', `the run says why: ${short(run.steps.ask.human.reviews)}`);
  const inbox = await call(alice.token, 'GET', '/v1/notifications');
  assert(inbox.status === 200 && JSON.stringify(inbox.body.data).includes('workflow_review_not_marked'), `alice is told: ${short(inbox.body)}`);
});

finish();
