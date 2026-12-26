/**
 * @file test/e2e-stranger-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "work": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-work.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts.
 *
 *   Carol's agent holds the permissions of the area (WORK_SCOPES), because a refusal for a missing
 *   permission is the same for every id and would prove nothing.
 *   Three questions are asked here and not by a kind, because their answers carry a code of their own that
 *   differs from call to call, or because one action of the tool is the question: work for a private
 *   action, an agent that connects under the name of an unlisted one, and a capability test asked of one.
 * @structure one test per kind · work for a private action · an unlisted agent's name · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-work
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { assert, BASE, finish, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { masked, toolsOf } from './helpers/stranger-pairs.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { setAgentsHidden } from './helpers/stranger/kinds-core.js';
import { otherSideKinds, workKinds } from './helpers/stranger/kinds-work.js';
import { openWorld } from './helpers/stranger/world.js';

/** The permissions the area's routes and tools ask. An agent holds at most 50, so the list is the area's own. */
const WORK_SCOPES = ('memory:read memory:write memory:delete organism:read organism:write organism:invite organism:join organism:rows '
    + 'agent:read agent:write task:read task:write workflow:read workflow:write work:request work:read work:accept work:publish '
    + 'company:read company:write app:write app:manage receivers:read receivers:manage rules:write rules:approve social:read social:write '
    + 'messages:send messages:read contacts:read consent:groups consent:manage catalogue:read exchange:read exchange:write ai:use '
    + 'capability:write ext:invoke connections:read connections:use notifications:send publish:public storage:read storage:write').split(' ');

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: work ===\n');

const w = await openWorld('sw');
w.carolAgent = await makeAgent(BASE, w.carol, WORK_SCOPES);
w.carolMcp = await openSession(BASE, w.carolAgent.token);
w.tools = await toolsOf(w.carolMcp);
await askKinds(w, workKinds.filter((k) => !otherSideKinds.includes(k)));

/** The answer with the ids and the codes of this one call masked. */
const same = (what: string, [real, made]: string[]) => assert(real === made, `${what}:\n        real: ${real}\n        made: ${made}`);

if (w.memo.has('action')) await test('Work for a private action and for a made-up one are one answer', async () => {
    const ids = [w.memo.get('action')!, 'nosuch-action'];
    for (const path of ['/v1/work', '/v1/work/request']) {
        for (const [who, token] of [['person', w.bob.token], ['agent', w.carolAgent.token], ['signed out', undefined]] as const) {
            const answers: string[] = [];
            for (const id of ids) {
                const r = await w.send(path, token, { action_id: id, provider_gaii: w.aliceAt, input: { note: 'x' } });
                assert(r.status === (token ? 404 : 401), `${who} ${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
                answers.push(`${r.status} ${masked(r.text, [...ids, r.body.data?.tracking_code].filter(Boolean))}`);
            }
            same(`${who} ${path}`, answers);
        }
    }
});

await test('An agent that connects under an unlisted agent\'s name is told what a new name is told', async () => {
    await w.post(`/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}/tags`, w.alice.token, { tags: ['unlisted'] }, 'PATCH');
    await setAgentsHidden(w, true);
    const names = [w.aliceAgent.name, `n${w.aliceAgent.name.slice(1).split('').reverse().join('')}`];
    const asked: Array<{ code: string; answer: string }> = [];
    for (const name of names) {
        const r = await w.send('/v1/agents/device-authorize', undefined, { agent_name: name, owner: w.alice.name });
        assert(r.status === 200, `device-authorize ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const { user_code: code, device_code: device } = r.body.data;
        asked.push({ code, answer: masked(r.text, [...names, code, device]) });
    }
    same('POST /v1/agents/device-authorize', asked.map((a) => a.answer));
    const info = (code: string, token?: string) => w.get(`/v1/agents/verify/info/${code}`, token);
    for (const [who, token] of [['person', w.bob.token], ['agent', w.carolAgent.token], ['signed out', undefined]] as const) {
        const answers: string[] = [];
        for (const { code } of asked) {
            const r = await info(code, token);
            assert(r.status === 200 && r.body.data.existing_agent === false, `${who}: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
            answers.push(masked(r.text, [...names, code]).replace(/"expires_in":\d+/, '"expires_in":0'));
        }
        same(`${who}: GET /v1/agents/verify/info`, answers);
    }
    // The control: alice's own session is told that the agent is one she has.
    const own = await info(asked[0]!.code, w.alice.token);
    assert(own.body.data?.existing_agent === true && own.body.data.return_proven === false, `alice: ${own.status} ${JSON.stringify(own.body?.data)}`);
    const fresh = await info(asked[1]!.code, w.alice.token);
    assert(fresh.body.data?.existing_agent === false, `alice, a new name: ${JSON.stringify(fresh.body?.data)}`);

    const tests: string[] = [];
    for (const name of names) {
        const r = await callTool(w.carolMcp, 'aimeat_hello_test', { action: 'request', target_agent_name: `${name}#${w.aliceAt}` });
        assert(r.isError, `carol's agent asked alice's agent for a test: ${r.text}`);
        tests.push(masked(r.text, names));
    }
    same('aimeat_hello_test request', tests);
    // The request makes a task for the agent when it is allowed. Alice, who reads her agent's tasks, has none of carol's.
    const tasks = await w.get(`/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}/tasks?per_page=100`, w.alice.token);
    assert(tasks.status === 200 && !tasks.text.includes(w.carolAgent.gaii), `a refused request left a task: ${tasks.status} ${tasks.text.slice(0, 300)}`);
});

// Bob and carol become members of a team alice is in, so nobody is a stranger to her after this.
await askKinds(w, otherSideKinds);

await askWritesAsOwner(w, workKinds);

finish();
