/**
 * @file test/helpers/stranger/kinds-work-3.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "work", third part: what an account's agents hold (tasks, turns, delivery
 *   targets, proposals), and the calls that name a closed thing in a field instead of the address: an
 *   agent, an organism with a workspace, a private action, a goal, a company's address, an invitation.
 *   Joined in kinds-work.ts.
 * @structure agentKinds · namedKinds
 * @usage import { agentKinds, namedKinds } from './kinds-work-3.js';
 * @version-history
 *   2026-12-26 -- The goal is paused, as the one in kinds-core.ts is, so the node's own sweep does not change it.
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism, setAgentsHidden } from './kinds-core.js';
import type { World } from './world.js';

const memo = (w: World, name: string): string => w.memo.get(name) ?? 'none';
const reversed = (id: string): string => id.split('').reverse().join('');
/** An id of the same form that nobody has. */
const madeUp = (id: string): string => (/^[0-9a-f-]{36}$/.test(id) ? randomUUID() : id.replace(/[^-_]+$/, reversed));
const text = (w: World) => [{ kind: 'text', text: w.word }];

export const agentKinds: Kind[] = [
    {
        name: 'agent-to-agent task',
        make: async (w) => {
            const { task } = await w.post('/v1/agents/v2/tasks', w.alice.token, { assignedTo: w.aliceAgent.gaii, input: text(w), contextId: `ctx-${w.word}` });
            return { real: task.taskId, made: madeUp(task.taskId) };
        },
        under: (p) => p.startsWith('/v1/agents/v2/tasks/{taskId}'),
        params: (_w, id) => ({ taskId: id }),
        args: (_w, props, id, tool) => (/_v2_|telemetry/.test(tool) ? pick(props, id, ['task_id']) : null),
        read: (_w, id) => `/v1/agents/v2/tasks/${id}`,
    },
    {
        name: 'agent-to-agent turn',
        make: async (w) => {
            const { message } = await w.post('/v1/agents/v2/messages', w.alice.token, { to: w.aliceAgent.gaii, parts: text(w), contextId: `ctx-${w.word}` });
            return { real: message.messageId, made: madeUp(message.messageId) };
        },
        under: (p) => p.startsWith('/v1/agents/v2/messages/{messageId}'),
        params: (_w, id) => ({ messageId: id }), args: () => null,
        read: (_w, id) => `/v1/agents/v2/messages/${id}`,
    },
    {
        name: 'conversation of agents',
        make: async (w) => ({ real: `ctx-${w.word}`, made: `ctx-nosuch${w.S}` }),
        under: (p, m) => (p === '/v1/agents/v2/messages' || p === '/v1/agents/v2/tasks') && m === 'get',
        params: () => ({}), query: (_w, id) => ({ context_id: id }),
        args: (_w, props, id, tool) => (/_v2_(task|message)_list/.test(tool) ? pick(props, id, ['context_id']) : null),
        read: (_w, id) => `/v1/agents/v2/messages?context_id=${id}`,
    },
    {
        name: 'delivery target of an agent',
        make: async (w) => {
            const { push_config } = await w.post('/v1/agents/v2/push-config', w.alice.token, { url: `http://127.0.0.1:1/${w.word}`, principal: w.aliceAgent.gaii }, 'PUT');
            return { real: push_config.id, made: madeUp(push_config.id) };
        },
        under: (p) => p.startsWith('/v1/agents/v2/push-config/{id}'),
        params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (/_v2_push_(set|delete)/.test(tool) ? { ...pick(props, id, ['id']), ...pick(props, 'http://127.0.0.1:1/mine', ['url']) } : null),
        read: (w) => `/v1/agents/v2/push-config?principal=${encodeURIComponent(w.aliceAgent.gaii)}`,
    },
    {
        name: 'proposal of an agent',
        make: async (w) => {
            const { proposal } = await w.post('/v1/agents/v2/agent-proposals', w.alice.token, { name: `swprop${w.S}`, purpose: `A closed purpose, ${w.word}.`, scopes: ['memory:read'] });
            return { real: proposal.id, made: madeUp(proposal.id) };
        },
        under: (p) => p.startsWith('/v1/agents/v2/agent-proposals/{id}'),
        params: (_w, id) => ({ id }), args: () => null,
        read: () => '/v1/agents/v2/agent-proposals',
    },
    {
        name: 'task of an agent',
        make: async (w) => {
            const { task } = await w.post(`/v1/agents/${w.aliceAgent.name}/tasks`, w.alice.token, { title: `Closed task ${w.word}`, description: w.word });
            return { real: task.id, made: madeUp(task.id) };
        },
        under: (p) => p.startsWith('/v1/agents/{name}/tasks/{id}'),
        params: (w, id) => ({ name: w.aliceAgent.gaii, id }),
        args: (_w, props, id, tool) => (/^aimeat_task_/.test(tool) ? pick(props, id, ['task_id']) : null),
        read: (w, id) => `/v1/agents/${w.aliceAgent.name}/tasks/${id}`,
    },
    {
        // Named in a field, on a node that hides unlisted agents: visibility.hide_unlisted_agents.
        name: 'unlisted agent, named in a call',
        make: async (w) => {
            await w.post(`/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}/tags`, w.alice.token, { tags: ['unlisted'] }, 'PATCH');
            await setAgentsHidden(w, true);
            return { real: w.aliceAgent.name, made: `n${reversed(w.aliceAgent.name.slice(1))}` };
        },
        under: (p, m) => [
            'post /v1/agents', 'post /v1/agents/v2/agents/{name}/attach', 'post /v1/agents/v2/agents/{name}/move', 'post /v1/agents/v2/migrate',
            'get /v1/agents/v2/messages', 'post /v1/agents/v2/messages', 'put /v1/agents/v2/push-config', 'get /v1/agents/v2/tasks', 'post /v1/agents/v2/tasks',
        ].includes(`${m} ${p}`),
        params: (w, id) => ({ name: `${id}#${w.aliceAt}` }),
        fill: (w, id) => ({
            // A permission the node does not have stops the call after the name was looked up, so no agent is made.
            'POST /v1/agents': { body: { name: id, owner: w.alice.name, scopes: ['nosuch:word'] } },
            'POST /v1/agents/v2/agents/{name}/attach': { params: { name: id } },
            'POST /v1/agents/v2/agents/{name}/move': { params: { name: id } },
            'POST /v1/agents/v2/migrate': { body: { agents: [id] } },
            'GET /v1/agents/v2/messages': { query: { to: `${id}#${w.aliceAt}` } },
            'POST /v1/agents/v2/messages': { body: { to: `${id}#${w.aliceAt}`, parts: [{ kind: 'text', text: 'hello' }] } },
            'PUT /v1/agents/v2/push-config': { body: { url: 'http://127.0.0.1:1/x', principal: `${id}#${w.aliceAt}` } },
            'GET /v1/agents/v2/tasks': { query: { assigned_to: `${id}#${w.aliceAt}` } },
            'POST /v1/agents/v2/tasks': { body: { assignedTo: `${id}#${w.aliceAt}`, input: [{ kind: 'text', text: 'work' }] } },
        }),
        args: (w, props, id, tool) => {
            const at = `${id}#${w.aliceAt}`;
            // Its answers are about carol's agent's own test; "request" is asked in e2e-stranger-work.ts.
            if (tool === 'aimeat_hello_test') return null;
            if (tool === 'aimeat_group_create') return { name: `Group ${w.S}`, members: [{ identifier: at, identifier_type: 'gaii' }] };
            const named = pick(props, at, ['target_agent_name', 'principal', 'assigned_to', 'created_by']);
            return named && { ...named, ...pick(props, { version: 1 } as unknown as string, ['doc']), ...pick(props, 'http://127.0.0.1:1/x', ['url']) };
        },
        read: (w) => `/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}`,
    },
];

/** A workflow of one question to alice, saved in a workspace and published there. */
const question = (w: World, org: string, ws: string) => ({
    title: { en_US: w.word }, description: { en_US: w.word }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{
        id: 'approve', description: { en_US: w.word }, required_to_function: 'none', by: { owner: w.alice.name },
        action: { kind: 'human-input', work: 'approve', question: { prompt: w.word, options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: `organism.${org}.w.${ws}.crm.leads.a1` },
    }],
});
const topic = (w: World) => ({
    type: 'aimeat.handover/v1', title: 'What I know', summary: 'x', status: 'draft', place: null, markdown: `# What I know\n\n${w.S}`,
    sources: [], interviewedAt: '2026-12-26T10:00:00.000Z', decidedAt: null, handedOver: null,
});
const FORM = '/v1/intake/{org}/{ws}/{formId}';
const formRoutes = [`GET ${FORM}`, `POST ${FORM}`, `POST ${FORM}/thread`, `POST ${FORM}/thread/read`, `POST ${FORM}/thread/forget`];
const COMPANY = '/v1/public/companies/{slug}';
const companyRoutes = [`GET ${COMPANY}`, `GET ${COMPANY}/llms.txt`, `GET ${COMPANY}/agent-card.json`, `POST ${COMPANY}/a2a`, `GET ${COMPANY}/slots`, `POST ${COMPANY}/bookings`];
const exactly = (route: string): RegExp => new RegExp(`^${route.replace(/[{}./]/g, '\\$&')}$`);

export const namedKinds: Kind[] = [
    {
        // The organism and its workspace of the intake form kind, with a workflow of its own.
        name: 'closed organism, named in a call',
        make: async (w) => {
            const [org, ws] = [memo(w, 'form.org'), memo(w, 'form.ws')];
            const at = (part: string) => `/v1/workflows/closed-ws-flow${part}?organism=${org}&ws=${ws}`;
            await w.post(at(''), w.alice.token, question(w, org, ws), 'PUT');
            await w.post(at('/publish'), w.alice.token, {});
            for (const who of [w.alice, w.bob, w.carol]) await w.post('/v1/memory', who.token, { key: 'handover.known', value: topic(w), visibility: 'owner' });
            return { real: org, made: randomUUID() };
        },
        under: (p, m) => (p.startsWith('/v1/workflows/{id}') && !p.includes('{runId}') && !p.endsWith('/history/fold') && !p.endsWith('/restore'))
            || ['get /v1/workflows', 'post /v1/agent-stop', 'post /v1/agent-stop/start', 'post /v1/handover/topics/{topic}/decide', 'post /v1/tracked-responses/fill',
                'get /v1/discover', 'get /v1/discover/facets'].includes(`${m} ${p}`),
        params: () => ({ id: 'closed-ws-flow', stepId: 'approve', topic: 'known' }),
        query: (w, id) => ({ organism: id, ws: memo(w, 'form.ws') }),
        fill: (w, id) => ({
            'PUT /v1/workflows/{id}': { body: question(w, id, memo(w, 'form.ws')) },
            'POST /v1/workflows/{id}/fork': { body: { new_id: 'another-ws-flow' } },
            'POST /v1/agent-stop': { body: { reach: 'place', organism_id: id, dry_run: true } },
            'POST /v1/agent-stop/start': { body: { reach: 'place', organism_id: id } },
            'POST /v1/handover/topics/{topic}/decide': { body: { decision: 'hand_over', organism_id: id } },
            'POST /v1/tracked-responses/fill': { body: { organism_id: id, ws: memo(w, 'form.ws'), namespace: 'crm.leads', record_id: 'r1', message: 'Fill it in' } },
            'GET /v1/discover': { query: { organism: id, scope: 'all' } },
            'GET /v1/discover/facets': { query: { organism: id, scope: 'all' } },
        }),
        // The core kind asks every tool with an organism argument; these name the workspace beside it.
        args: (w, props, id, tool) => (tool.includes('workflow') && 'organism' in props
            ? { organism: id, ...pick(props, memo(w, 'form.ws'), ['ws']), ...pick(props, 'closed-ws-flow', ['id', 'workflow_id']), ...pick(props, 'approve', ['step_id']) } : null),
        read: (w, id) => `/v1/workflows/closed-ws-flow?organism=${id}&ws=${memo(w, 'form.ws')}`,
    },
    {
        name: 'organism with an intake form that is off',
        make: async (w) => ({ real: memo(w, 'form.org'), made: randomUUID() }),
        under: (p) => p.startsWith(FORM),
        params: (w, id) => ({ org: id, ws: memo(w, 'form.ws'), formId: 'closed-form' }), args: () => null,
        read: (w, id) => `/v1/intake/forms?organism_id=${id}&ws=${memo(w, 'form.ws')}`,
        blind: formRoutes.map((r) => ({ what: exactly(r), why: 'It is a visitor\'s address with no sign-in: a form that is switched off answers the person who made it 404 too.' })),
    },
    {
        name: 'company without a public page',
        make: async (w) => {
            await w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'features.company_public', value: true }, { path: 'features.company_booking', value: true }] }, 'PUT');
            return { real: `closed-co-${w.S}`, made: `nosuch-co-${w.S}` };
        },
        under: (p) => p.startsWith(COMPANY),
        params: (_w, id) => ({ slug: id }), args: () => null,
        read: (w) => `/v1/companies/${memo(w, 'company')}/public`,
        blind: companyRoutes.map((r) => ({ what: exactly(r), why: 'It answers everybody the same, the company\'s owner included: a company that published no facts has no public address.' })),
    },
    {
        name: 'address of a company',
        make: async (w) => ({ real: `closed-co-${w.S}`, made: `nosuch-co-${w.S}`, also: [`new-co-${w.S}`] }),
        under: (p, m) => (p === '/v1/companies/available' && m === 'get') || (p === '/v1/companies' && m === 'post'),
        params: () => ({}), query: (_w, id) => ({ slug: id }), args: () => null,
        // The company a stranger founds takes another free address, so the question of the free one stays a question.
        fill: (w, id) => ({ 'POST /v1/companies': { body: { name: 'A company', slug: id === `closed-co-${w.S}` ? id : `new-co-${w.S}` } } }),
        read: (w) => `/v1/companies/${memo(w, 'company')}`,
        designed: [
            {
                what: /: GET \/v1\/companies\/available$/,
                why: 'The addresses of companies are one public list of names. services/company/company-service.ts: "the availability check is advisory only".',
            },
            {
                what: /: POST \/v1\/companies$/,
                why: 'services/company/company-service.ts: "The slug is claimed by the unique index, not by a read-then-write check". "A taken name answers 409 SLUG_TAKEN", which says that the name is taken and by nobody.',
            },
        ],
    },
    {
        // Made on a node whose private cortexes keep their parts to the account: cortex.private_parts.
        name: 'action of a private cortex',
        make: async (w) => {
            await w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'cortex.private_parts', value: true }] }, 'PUT');
            const manifest = `apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: closed-act-${w.S}\n  namespace: community\n  description: "${w.word}"\n  author: e2e\nspec:\n  version: "1.0.0"\n`
                + `  components:\n    - type: action\n      name: cook\n      description: "${w.word}"\n      input_schema: { type: object, properties: {} }\n`;
            await w.post('/v1/cortex', w.alice.token, { manifest });
            await w.post(`/v1/cortex/closed-act-${w.S}/activate`, w.alice.token, {});
            await w.post(`/v1/cortex/closed-act-${w.S}/visibility`, w.alice.token, { visibility: 'private' });
            w.memo.set('action', `cortex-closed-act-${w.S}-cook`);
            return { real: `cortex-closed-act-${w.S}-cook`, made: `cortex-nosuch-act-${w.S}-cook`, also: [`closed-act-${w.S}`, `nosuch-act-${w.S}`] };
        },
        // A work request for it answers a tracking code inside an address, so e2e-stranger-work.ts asks that itself.
        under: (p, m) => p === '/v1/actions/{gaii}/{id}' && m === 'get',
        params: (w, id) => ({ gaii: w.aliceAt, id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_invoke' ? pick(props, id, ['capability']) : null),
        read: (w, id) => `/v1/actions/${encodeURIComponent(w.aliceAt)}/${id}`,
    },
    {
        name: 'goal a new goal is part of',
        make: async (w) => {
            const { goal } = await w.post('/v1/goals', w.alice.token, { statement: `A closed goal, ${w.word}.`, works: [{ title: 'one' }], reason: 't' });
            // The minute sweep gives an active goal's open work to a free agent, and a paused one stays as it was made.
            await w.post(`/v1/goals/${goal.id}/actions/pause`, w.alice.token, { reason: 't' });
            return { real: goal.id, made: `goal-${randomUUID()}` };
        },
        under: (p, m) => p === '/v1/goals' && m === 'post',
        params: () => ({}), args: () => null,
        fill: (_w, id) => ({ 'POST /v1/goals': { body: { statement: 'A part of another goal.', parent_goal_id: id, reason: 't' } } }),
        read: (_w, id) => `/v1/goals/${id}`,
    },
    {
        name: 'invitation, by its id',
        make: async (w) => {
            const org = await makeOrganism(w, `Invited ${w.word}`, CLOSED);
            await w.post(`/v1/organisms/${org}/invitations/email`, w.alice.token, { email: `someone-${w.S}@example.com`, message: w.word });
            const { invitations } = (await w.get(`/v1/organisms/${org}/invitations/email`, w.alice.token)).body.data;
            w.memo.set('invite.org', org);
            return { real: invitations[0].id, made: madeUp(invitations[0].id) };
        },
        under: (p) => p.startsWith('/v1/invitations/{token}'),
        params: (_w, id) => ({ token: id }), args: () => null,
        read: (w) => `/v1/organisms/${memo(w, 'invite.org')}/invitations/email`,
        blind: [
            { what: exactly('GET /v1/invitations/{token}'), why: 'The invitation\'s id opens it for the invited person only, and alice, who sent it, is answered 404 as well.' },
            { what: exactly('POST /v1/invitations/{token}/accept'), why: 'The invitation\'s id is accepted by the invited person only, and alice, who sent it, is answered 404 as well.' },
        ],
    },
];
