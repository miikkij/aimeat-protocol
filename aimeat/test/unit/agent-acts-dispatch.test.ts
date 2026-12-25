/**
 * @file test/unit/agent-acts-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the tools of security review items E1.1 to E1.7 put on the wire from the CLI
 *   dispatch, for each new action: removing an identity, another agent's directives and capability test,
 *   steering its tasks, the permissions its tasks start with, approving a goal, and the lock on the
 *   structure of a memory key. cli-tool-param-forwarding.test.ts holds one action per tool.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-acts-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E1.1 to E1.7).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

/** Runs a tool against a recording client; answers what was sent and what the dispatch itself said. */
async function run(name: string, input: JsonObject): Promise<{ sent: Sent[]; out: unknown }> {
    const sent: Sent[] = [];
    const push = (method: string) => (path: string, body?: unknown) => {
        sent.push({ method, path, ...(body === undefined ? {} : { body }) });
        return Promise.resolve({ ok: true, data: {} } as never);
    };
    const ctx = {
        client: { get: push('GET'), post: push('POST'), put: push('PUT'), patch: push('PATCH'), delete: push('DELETE') },
        config: { agent: 'probe', owner: 'alice', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
    const out = await tool.handler(ctx as never, input);
    return { sent, out };
}

const CASES: Array<[string, JsonObject, Sent]> = [
    ['aimeat_agent_identities', { action: 'remove', system: 'okta', id: 'x1' },
        { method: 'DELETE', path: '/v1/agents/probe/identities', body: { system: 'okta', id: 'x1' } }],
    ['aimeat_agent_identities', { action: 'remove', system: 'okta', id: 'x1', target_agent_name: 'worker' },
        { method: 'DELETE', path: '/v1/agents/worker/identities', body: { system: 'okta', id: 'x1' } }],
    ['aimeat_hello_test', { action: 'request', target_agent_name: 'worker' },
        { method: 'POST', path: '/v1/agents/worker/hello-test/request', body: {} }],
    ['aimeat_agent_description_set', { target_agent_name: 'worker', directives: { purpose: 'Reports' } },
        { method: 'PUT', path: '/v1/agents/worker/directives', body: { purpose: 'Reports' } }],
    ['aimeat_agent_description_set', { target_agent_name: 'worker', reset_directives: true },
        { method: 'DELETE', path: '/v1/agents/worker/directives' }],
    ['aimeat_agent_description_set', { target_agent_name: 'worker', description: '' },
        { method: 'PATCH', path: '/v1/agents/worker/description', body: { description: '' } }],
    ['aimeat_task_start', { task_id: 't/1' }, { method: 'POST', path: '/v1/agents/probe/tasks/t%2F1/start', body: {} }],
    ['aimeat_task_start', { task_id: 't1', action: 'release' }, { method: 'POST', path: '/v1/agents/probe/tasks/t1/queue', body: {} }],
    ['aimeat_task_start', { task_id: 't1', action: 'pause' }, { method: 'POST', path: '/v1/agents/probe/tasks/t1/pause', body: {} }],
    ['aimeat_task_start', { task_id: 't1', action: 'request_changes', message: 'Shorter.' },
        { method: 'POST', path: '/v1/agents/probe/tasks/t1/request-changes', body: { message: 'Shorter.' } }],
    ['aimeat_agent_task_start_set', { target_agent_name: 'worker', task_start_floor: ['wallet:pay'] },
        { method: 'PATCH', path: '/v1/agents/worker/task-start-floor', body: { task_start_floor: ['wallet:pay'] } }],
    ['aimeat_agent_task_start_set', { target_agent_name: 'worker', task_start_floor: null },
        { method: 'PATCH', path: '/v1/agents/worker/task-start-floor', body: { task_start_floor: null } }],
    ['aimeat_goal_set', { action: 'approve', goal_id: 'g1' }, { method: 'POST', path: '/v1/goals/g1/actions/approve', body: {} }],
    ['aimeat_csm', { action: 'lock_get', key: 'recipe.dinner' }, { method: 'GET', path: '/v1/memory/recipe.dinner/schema' }],
    ['aimeat_csm', { action: 'lock_set', key: 'recipe:*', schema: { type: 'object' }, apply_to: 'prefix', schema_mode: 'strict', semantic_context: { properties: {} } },
        { method: 'PUT', path: '/v1/memory/recipe%3A*/schema', body: { schema: { type: 'object' }, apply_to: 'prefix', schema_mode: 'strict', semantic_context: { properties: {} } } }],
    ['aimeat_csm', { action: 'lock_remove', key: 'recipe.dinner', apply_to: 'exact' }, { method: 'DELETE', path: '/v1/memory/recipe.dinner/schema?apply_to=exact' }],
];

describe('the acts an agent does for its owner reach their routes', () => {
    it.each(CASES)('%s %j', async (name, input, expected) => {
        expect((await run(name, input)).sent).toEqual([expected]);
    });

    it.each([
        ['aimeat_task_start', { task_id: 't1', action: 'pause', message: 'x' }],
        ['aimeat_agent_task_start_set', { target_agent_name: 'worker', task_start: 'automatic', task_start_floor: [] }],
        ['aimeat_agent_description_set', { target_agent_name: 'worker', description: 'x', reset_directives: true }],
        ['aimeat_csm', { action: 'lock_set', key: 'recipe.dinner' }],
    ])('%s refuses parameters that do not go together, and sends nothing: %j', async (name, input) => {
        const { sent, out } = await run(name, input as JsonObject);
        expect(sent).toEqual([]);
        expect(out).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });
});
