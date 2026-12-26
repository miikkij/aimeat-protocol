/**
 * @file test/e2e-agent-task-orderer-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent that ordered a task reads it over REST: GET /v1/agents/{name}/tasks/{id}
 *   and its events answer the agent of the same account whose GAII is the task's `createdBy`, as
 *   aimeat_task_get already did. Reading gives it no report on the work: completing and failing the
 *   task stay with the agent doing it. A sibling agent that did not order the task, and another
 *   owner's agent, read neither the task nor its events (services/agent/task-access.ts mayReadTask).
 *
 *   Starting a waiting task is a separate rule (an agent of the same owner holding task:write may
 *   start it, since 2026-10-02), so it is not asserted here.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-task-orderer-read
 * @version-history
 *   2026-12-26 — Another account's task reads as missing: 404, was 403 (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-13 — Initial (wish-teht-v-n-luonut-agentti-lukee-teht-v-n-my-s-rest-rajapinnall).
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { registerOwner } from './helpers/owner-login.js';

console.log('\n=== The agent that ordered a task reads it ===\n');

const stamp = Date.now();
const SCOPES = ['task:read', 'task:write'];
const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

const alice = await registerOwner(BASE, `orderer${stamp}`);
const bob = await registerOwner(BASE, `ordererb${stamp}`);
const worker = 'workbot';
await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: worker, scopes: SCOPES });
const orderer = (await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'orderbot', scopes: SCOPES })).token;
const bystander = (await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'bystanderbot', scopes: SCOPES })).token;
const bobAgent = (await connectAgentByDevice(BASE, { owner: bob.name, ownerToken: bob.token, name: 'bobbot', scopes: SCOPES })).token;

let taskId = '';
let statusAtStart = '';

await test('an agent gives a sibling agent a task', async () => {
    const made = await json(`/v1/agents/${worker}/tasks`, {
        method: 'POST', ...auth(orderer),
        body: JSON.stringify({ title: 'ordered by a sibling', description: 'the orderer watches it' }),
    });
    assert(made.status === 201, `orderbot gives workbot a task: ${made.status} ${JSON.stringify(made.body.error)}`);
    taskId = made.body.data.task.id;
    statusAtStart = made.body.data.task.status;
    assert(made.body.data.task.createdBy === `orderbot#${alice.ghii}`,
        `the task names its orderer: ${made.body.data.task.createdBy}`);
});

await test('the orderer reads the task it gave, and its events', async () => {
    const detail = await json(`/v1/agents/${worker}/tasks/${taskId}`, auth(orderer));
    assert(detail.status === 200, `the orderer reads the task: ${detail.status} ${JSON.stringify(detail.body.error)}`);
    assert(detail.body.data.task.id === taskId, `the read answered another task: ${detail.body.data.task.id}`);
    const events = await json(`/v1/agents/${worker}/tasks/${taskId}/events`, auth(orderer));
    assert(events.status === 200, `the orderer reads the events: ${events.status} ${JSON.stringify(events.body.error)}`);
});

await test('the orderer can neither complete nor fail the task', async () => {
    const done = await json(`/v1/agents/${worker}/tasks/${taskId}/complete`, {
        method: 'POST', ...auth(orderer), body: JSON.stringify({ message: 'not mine to finish' }),
    });
    expectRefusal(done, 403);
    const fail = await json(`/v1/agents/${worker}/tasks/${taskId}/fail`, {
        method: 'POST', ...auth(orderer), body: JSON.stringify({ reason: 'not mine to fail' }),
    });
    expectRefusal(fail, 403);
    const after = await json(`/v1/agents/${worker}/tasks/${taskId}`, auth(alice.token));
    assert(after.body.data.task.status === statusAtStart, `the refused writes moved the task: ${statusAtStart} → ${after.body.data.task.status}`);
});

await test('a sibling that did not order the task reads neither the task nor its events', async () => {
    const detail = await json(`/v1/agents/${worker}/tasks/${taskId}`, auth(bystander));
    expectRefusal(detail, 403);
    assert(detail.body?.data?.task === undefined, 'the refused read carried the task');
    expectRefusal(await json(`/v1/agents/${worker}/tasks/${taskId}/events`, auth(bystander)), 403);
});

await test('another owner\'s agent reads neither the task nor its events', async () => {
    const whole = encodeURIComponent(`${worker}#${alice.ghii}`);
    const detail = await json(`/v1/agents/${whole}/tasks/${taskId}`, auth(bobAgent));
    expectRefusal(detail, 404);
    assert(detail.body?.data?.task === undefined, 'the refused read carried the task');
    expectRefusal(await json(`/v1/agents/${whole}/tasks/${taskId}/events`, auth(bobAgent)), 404);
});

finish();
