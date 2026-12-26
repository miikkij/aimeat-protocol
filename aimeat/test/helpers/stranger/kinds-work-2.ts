/**
 * @file test/helpers/stranger/kinds-work-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "work", second part: workflows and their runs, schedules, tracked
 *   responses, receivers, work requests, learned rules and intake forms. Joined in kinds-work.ts.
 * @structure flowKinds
 * @usage import { flowKinds } from './kinds-work-2.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { makeAgent } from '../mcp-session.js';
import { BASE } from '../harness.js';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism } from './kinds-core.js';
import type { World } from './world.js';

const memo = (w: World, name: string): string => w.memo.get(name) ?? 'none';
const reversed = (id: string): string => id.split('').reverse().join('');

/** A workflow that writes one record and then asks its owner. */
const definition = (w: World) => ({
    title: { en_US: w.word }, description: { en_US: w.word }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [
        { id: 'ok', description: { en_US: w.word }, required_to_function: 'none',
            action: { kind: 'human-input', question: { prompt: w.word, options: [{ id: 'yes', label: w.word }] }, answer_to_key: `closed.answer.${w.S}` } },
    ],
});
const isRun = (p: string) => p.startsWith('/v1/workflows/{id}/runs/{runId}');

const workflowKinds: Kind[] = [
    {
        // The run is named beside the closed workflow, and beside a workflow of the stranger's own with the same id.
        name: 'workflow run', inPublic: true,
        make: async (w) => {
            const flow = `closed-runs-${w.S}`;
            w.memo.set('runs.flow', flow);
            for (const who of [w.alice, w.bob, w.carol]) await w.post(`/v1/workflows/${flow}`, who.token, definition(w), 'PUT');
            const run = await w.post(`/v1/workflows/${flow}/run`, w.alice.token, { mode: 'full', target: 'live' });
            return { real: run.runId, made: reversed(run.runId) };
        },
        under: isRun,
        params: (w, id) => ({ id: memo(w, 'runs.flow'), runId: id, stepId: 'ok' }),
        fill: () => ({ 'POST /v1/workflows/{id}/runs/{runId}/steps/{stepId}/answer': { body: { picks: ['yes'] } } }),
        args: (w, props, id, tool) => (tool.includes('workflow') && 'run_id' in props
            ? { run_id: id, ...pick(props, memo(w, 'runs.flow'), ['id', 'workflow_id']), ...pick(props, 'ok', ['step_id']) } : null),
        read: (w, id) => `/v1/workflows/${memo(w, 'runs.flow')}/runs/${id}`,
    },
    {
        name: 'workflow',
        make: async (w) => {
            const id = `closed-flow-${w.S}`;
            await w.post(`/v1/workflows/${id}`, w.alice.token, definition(w), 'PUT');
            await w.post(`/v1/workflows/${id}`, w.alice.token, { ...definition(w), description: { en_US: `Again ${w.word}` } }, 'PUT');
            const run = await w.post(`/v1/workflows/${id}/run`, w.alice.token, { mode: 'full', target: 'live' });
            w.memo.set('flow', id);
            w.memo.set('flow.run', run.runId);
            return { real: id, made: `nosuch-flow-${w.S}` };
        },
        // A publish and a consent are of a workspace's workflow (kinds-work-3.ts); a run is a kind of its own.
        under: (p) => p.startsWith('/v1/workflows/{id}') && !isRun(p) && !/\/(publish|consent)$/.test(p),
        params: (w, id) => ({ id, stepId: 'ok', version: '1', runId: memo(w, 'flow.run') }),
        fill: (w, id) => ({
            // The version nobody has read, so that the call never makes a workflow of the made-up id.
            'PUT /v1/workflows/{id}': { body: definition(w), query: { expected_version: '99' } },
            'POST /v1/workflows/{id}/run': { body: { mode: 'signals-only' } },
            'POST /v1/workflows/{id}/fork': { body: { new_id: `copy-${id}` } },
            'POST /v1/workflows/{id}/runs/{runId}/steps/{stepId}/answer': { body: { picks: ['yes'] } },
        }),
        args: (w, props, id, tool) => (tool.includes('workflow') && ('id' in props || 'workflow_id' in props)
            ? { ...pick(props, id, ['id', 'workflow_id']), ...pick(props, memo(w, 'flow.run'), ['run_id']), ...pick(props, 'ok', ['step_id']), ...('definition' in props ? { definition: definition(w) } : {}) }
            : null),
        read: (_w, id) => `/v1/workflows/${id}`,
    },
    {
        name: 'schedule',
        make: async (w) => {
            const { schedule } = await w.post('/v1/schedules', w.alice.token, { kind: 'ai', cron: '0 8 1 1 *', display_name: `Closed schedule ${w.word}`, prompt: w.word, purpose: w.word });
            return { real: schedule.id, made: /^[0-9a-f-]{36}$/.test(schedule.id) ? randomUUID() : reversed(schedule.id) };
        },
        under: (p) => p.startsWith('/v1/schedules/{id}'),
        params: (_w, id) => ({ id }),
        fill: () => ({ 'PATCH /v1/schedules/{id}': { body: { display_name: 'Mine now' } } }),
        args: (_w, props, id, tool) => (tool.includes('schedule') ? pick(props, id, ['schedule_id']) : null),
        read: (_w, id) => `/v1/schedules/${id}`,
    },
];

const answerKinds: Kind[] = [
    {
        name: 'tracked response',
        make: async (w) => {
            const { message } = await w.post('/v1/messages', w.dave.token, { to: w.aliceAt, body: `A report ${w.word}` });
            await w.post('/v1/memory', w.alice.token, { key: `closed.bug.${w.S}`, value: { status: 'open', resolution: w.word }, visibility: 'private' });
            const { trackedResponse } = await w.post('/v1/tracked-responses', w.alice.token, {
                message_id: message.id, title: `Closed ${w.word}`, watch: { key: `closed.bug.${w.S}`, condition: { field: 'status', equals: 'done' } },
                response: { mode: 'approve', template: w.word },
            });
            w.memo.set('message', message.id);
            return { real: trackedResponse.id, made: `${trackedResponse.id.slice(0, 3)}${reversed(trackedResponse.id.slice(3))}` };
        },
        under: (p) => p.startsWith('/v1/tracked-responses/{id}'),
        params: (_w, id) => ({ id }), args: () => null,
        read: (_w, id) => `/v1/tracked-responses/${id}`,
    },
    {
        name: 'message a tracked response is made from',
        make: async (w) => ({ real: memo(w, 'message'), made: randomUUID() }),
        under: (p, m) => p === '/v1/tracked-responses' && m === 'post',
        params: () => ({}), args: () => null,
        fill: (w, id) => ({ 'POST /v1/tracked-responses': { body: { message_id: id, title: 'x', watch: { key: `closed.bug.${w.S}`, condition: { field: 'status', equals: 'done' } } } } }),
        read: () => '/v1/messages/inbox',
    },
];

const receiverKinds: Kind[] = [
    {
        name: 'receiver',
        make: async (w) => {
            const name = `closed-in-${w.S}`;
            await w.post('/v1/receivers', w.alice.token, { name, display_name: w.word, description: w.word, target: { key: `closed.in.${w.S}` } });
            return { real: name, made: `nosuch-in-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/receivers/{name}') || p.startsWith('/v1/receive/{owner}/{name}'),
        params: (w, id) => ({ name: id, owner: w.alice.name, sub: 'one' }),
        fill: () => ({
            'POST /v1/receivers/{name}/decide': { body: { decision: 'approve' } },
            'PATCH /v1/receivers/{name}': { body: { display_name: 'Mine now' } },
        }),
        args: (_w, props, id, tool) => (tool === 'aimeat_receiver' ? pick(props, id, ['name']) : null),
        read: (_w, id) => `/v1/receivers/${id}`,
        blind: [{ what: /^\w+ \/v1\/receive\/\{owner\}/, why: 'The receiver\'s own key is the credential there. A session is none, the owner\'s included, so alice is answered 401 as well.' }],
    },
];

const orderKinds: Kind[] = [
    {
        // Between an agent of alice's and an agent of dave's; the strangers are neither.
        name: 'work request',
        make: async (w) => {
            const provider = await makeAgent(BASE, w.dave, ['work:publish', 'work:accept', 'work:read', 'agent:read'], `swprov${w.S}`);
            const buyer = await makeAgent(BASE, w.alice, ['work:request', 'work:read'], `swbuy${w.S}`);
            const object = { type: 'object', properties: { text: { type: 'string' } } };
            await w.post('/v1/actions', provider.token, { id: `sw-action-${w.S}`, display_name: 'Work', description: 'Work', input_schema: object, output_schema: object, pricing: { toll_morsels: 1 } });
            const order = async () => (await w.post('/v1/work/request', buyer.token, { action_id: `sw-action-${w.S}`, provider_gaii: provider.gaii, input: { text: w.word } })).tracking_code as string;
            const tc = await order();
            await w.post(`/v1/work/${tc}/accept`, provider.token, {});
            await w.post(`/v1/work/${tc}/deliver`, provider.token, { output: { text: w.word } });
            await w.post(`/v1/work/${tc}/dispute`, buyer.token, { reason: w.word });
            w.memo.set('buyer.token', buyer.token);
            return { real: tc, made: `${tc.slice(0, -6)}${tc.slice(-6) === 'zzzzzz' ? 'yyyyyy' : 'zzzzzz'}` };
        },
        under: (p) => p.startsWith('/v1/work/{tc}'),
        params: (_w, id) => ({ tc: id }),
        fill: () => ({
            'POST /v1/work/{tc}/deliver': { body: { output: { text: 'mine' } } },
            'POST /v1/work/{tc}/redeliver': { body: { output: { text: 'mine' } } },
        }),
        args: (_w, props, id) => pick(props, id, ['tracking_code']),
        read: (_w, id) => `/v1/work/${id}/dispute`,
    },
    {
        name: 'learned rule',
        make: async (w) => {
            const rule = await w.post('/v1/learned-rules', w.alice.token, { text: `Closed rule ${w.word}`, when: w.word, why: w.word, cases: [{ asked: w.word, wrong: w.word, right: w.word }] });
            return { real: rule.id, made: `lr_${reversed(rule.id.slice(3))}` };
        },
        under: (p) => p.startsWith('/v1/learned-rules/{id}'),
        params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_learned_rule' ? pick(props, id, ['id']) : null),
        read: (_w, id) => `/v1/learned-rules/${id}`,
    },
];

const space = (name: string, namespace: string) => ({ name, namespace, mode: 'records', backing: 'memory', writeRole: 'member', versioned: false, schemaRef: `schema:${name}@1` });

/** A closed organism's workspace with one record space, whose schema holds the word. */
async function makeRecords(w: World): Promise<{ org: string; ws: string }> {
    const org = await makeOrganism(w, `Form people ${w.word}`, CLOSED);
    const { ws } = await w.post(`/v1/organisms/${org}/workspaces`, w.alice.token, {
        name: `Closed records ${w.word}`,
        manifest: { manifestVersion: '1', name: w.word, kind: 'project', objectTypes: [space('lead', 'crm.leads')] },
        schemas: { 'crm.leads': { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' }, nimi: { type: 'string', description: w.word } } } },
    });
    w.memo.set('form.org', org);
    w.memo.set('form.ws', ws);
    return { org, ws };
}
const formOf = (id: string) => ({ namespace: 'crm.leads', form_id: id, allowed_fields: ['nimi'], title: 'x', enabled: false });

const formKinds: Kind[] = [
    {
        name: 'organism an intake form is in',
        make: async (w) => {
            const { org, ws } = await makeRecords(w);
            await w.post('/v1/intake/forms', w.alice.token, { ...formOf('closed-form'), title: w.word, organism_id: org, ws });
            return { real: org, made: randomUUID() };
        },
        under: (p) => p === '/v1/intake/forms',
        params: () => ({}), query: (w, id) => ({ organism_id: id, ws: memo(w, 'form.ws'), form_id: 'closed-form' }), args: () => null,
        fill: (w, id) => ({ 'POST /v1/intake/forms': { body: { ...formOf('other-form'), organism_id: id, ws: memo(w, 'form.ws') } } }),
        read: (w, id) => `/v1/intake/forms?organism_id=${id}&ws=${memo(w, 'form.ws')}`,
    },
];

export const flowKinds: Kind[] = [...workflowKinds, ...answerKinds, ...receiverKinds, ...orderKinds, ...formKinds];
