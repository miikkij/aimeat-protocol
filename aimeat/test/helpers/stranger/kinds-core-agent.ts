/**
 * @file test/helpers/stranger/kinds-core-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds "unlisted agent" and "card of an unlisted agent" of test/helpers/stranger/kinds-core.ts, on a node that hides an
 *   unlisted agent from strangers: an agent with a card, a private offer, a skill, a schedule, two tasks,
 *   messages in both directions, an open question to its owner, a memory key and a place to work in.
 *
 *   TWO NAMES. A stranger names the agent by its full address (`helper#alice@node`). Many of the owner's
 *   own routes find it by its short name among the caller's agents, so those are asked with the short
 *   name: with the full address they answer the owner as they answer for an agent she does not have.
 * @structure makeUnlistedAgent · makeCardedAgent · agentFill · agentKinds
 * @usage import { agentKinds, setAgentsHidden } from './kinds-core-agent.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3): out of kinds-core.ts, and the agent has content.
 */
import { assert, BASE } from '../harness.js';
import { openDaemon, until } from '../enrol-daemon.js';
import { makeAgent } from '../mcp-session.js';
import type { Fill } from '../stranger-pairs.js';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism } from './kinds-core-organism.js';
import type { World } from './world.js';

/** The node's switch that hides an unlisted agent from strangers (visibility.hide_unlisted_agents, off by default). */
export const setAgentsHidden = (w: World, value: boolean): Promise<unknown> =>
    w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'visibility.hide_unlisted_agents', value }] }, 'PUT');

const enc = encodeURIComponent;
const SKILL = 'closed-agent-skill';
/** Linked and unlinked by the writes, beside the one the agent keeps: a link may name an agent to come. */
const OTHER_SKILL = 'closed-agent-other';
const OFFER = 'closed-offer';
const KEY = 'closed.agent.note';
/** An id no task and no message has: the owner reads her own under any agent's name. */
const NO_TASK = '3f0c1f9e-6a1d-4c53-9d0b-5a4f7a1c2e88';

/** The routes that need an agent with a card of its own (the second kind), and those the kinds of a file, a key and a cortex ask. */
const CARD = /^\/v1\/agents\/\{gaii\}\/(card(\/extended|\/info)?|jwks\.json)$/;

const offers = (word: string) => ({
    offers: [{
        id: OFFER, title: 'Look something up', ask: word, example: 'Look up one thing.', tags: ['contract.research-results'],
        cost: 'cheap', latency: 'minutes', repeatability: 'idempotent', verification: 'deterministic', dataHandling: 'local-only',
        requirements: [{ need: 'organism membership', fix: 'join' }], consequences: [{ type: 'delegates-to-agent', dynamic: true }],
        deliverable: { format: 'document', location: { space: 'shared.research-results', visibility: 'workspace' }, sample: 'untested' },
    }],
});
const schedule = (word: string) => ({
    kind: 'agent_task', cron: '0 7 * * *', timezone: 'Europe/Helsinki', display_name: 'Each morning', purpose: word,
    task_template: { title: 'Morning', description: word },
});

async function makeUnlistedAgent(w: World): Promise<string> {
    const { gaii, name, token } = w.aliceAgent;
    const alice = w.alice.token;
    const at = `/v1/agents/${name}`;
    await w.post(`/v1/agents/${enc(gaii)}/tags`, alice, { tags: ['unlisted'] }, 'PATCH');
    await setAgentsHidden(w, true);

    w.memo.set('agentName', name);
    await w.post(`${at}/avatar`, alice, { emoji: '🦊' }, 'PUT');
    await w.post(`${at}/offers`, alice, offers(w.word), 'PUT');
    for (const skill of [SKILL, OTHER_SKILL]) await w.post('/v1/skills', alice, { skill_md: `---\nname: ${skill}-${w.S}\ndescription: What the agent does, ${w.word}.\n---\n\n# What\n\nSteps.\n` });
    await w.post(`${at}/skills`, alice, { ref: `user:${w.alice.name}/${SKILL}-${w.S}` });
    await w.post(`${at}/schedules`, alice, schedule(w.word));
    await w.post('/v1/memory', token, { key: KEY, value: { a: w.word }, visibility: 'private' });

    const task = async (title: string) => (await w.post(`${at}/tasks`, alice, { title, description: w.word, status: 'queued', todos: [{ id: 't1', order: 1, title: w.word, environment: 'agent' }], allow_duplicate: true })).task;
    const first = await task(`One ${w.word}`);
    w.memo.set('agentTask', first.id);
    w.memo.set('agentTodo', first.todos?.[0]?.id ?? 'none');
    await w.post(`${at}/messages`, alice, { content: w.word, direction: 'inbound' });
    const asked = await w.post(`${at}/messages`, token, {
        content: w.word, direction: 'outbound', metadata: { prompt: { prompt_id: 'which', question: w.word, options: ['one', 'two'] } },
    });
    w.memo.set('agentPrompt', asked.message?.id ?? asked.id);

    const org = await makeOrganism(w, `Desk ${w.S}`, CLOSED);
    w.memo.set('agentOrg', org);
    w.memo.set('agentWs', (await w.post(`/v1/organisms/${org}/workspaces`, alice, { name: w.word })).ws);
    await w.post(`${at}/workplace`, alice, { organism_id: org, workspace_id: w.memo.get('agentWs') }, 'PUT');
    return name;
}

/** An agent with a key and a signed card, which a computer of alice's takes on. It is unlisted too. */
async function makeCardedAgent(w: World): Promise<string> {
    const alice = w.alice.token;
    const name = `k${w.S}card`;
    const install = `st-${w.S}`;
    const seat = await makeAgent(BASE, w.alice, ['*'], `seat${w.S}`);
    const daemon = await openDaemon(BASE, seat.token, { owner: w.alice.name, nodeId: w.nodeId, installId: install, installName: 'Computer', runModes: 'spawn' });
    try {
        await until('the connector is listed', async () => (await w.get('/v1/agents/v2/connectors', alice)).body?.data?.connectors?.some((c: any) => c.id === install));
        const { proposal } = await w.post('/v1/agents/v2/agent-proposals', alice, {
            name, purpose: w.word, scopes: ['memory:read'], connector: install, run_mode: 'spawn',
            crew_def: {
                agent_name: 'placeholder', agents: [{ role: 'Keeper', goal: 'keep', backstory: 'You keep notes.', allow_delegation: false, tools: ['memory'] }],
                tasks: [{ id: 'keep', description: 'Keep this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Keeper' }],
            },
        });
        const taken = await w.post(`/v1/agents/v2/agent-proposals/${proposal.id}/approve`, alice, {});
        assert(taken.attached === true, `the computer took the agent on: ${JSON.stringify(taken)}`);
    } finally {
        daemon.close();
    }
    for (const gaii of [`${name}#${w.aliceAt}`, seat.gaii]) await w.post(`/v1/agents/${enc(gaii)}/tags`, alice, { tags: ['unlisted'] }, 'PATCH');
    await setAgentsHidden(w, true);
    return name;
}

/** What an operation on an agent is asked with: the short name where the owner's own agents are searched by it, a body, a part's id. */
function agentFill(w: World, id: string): Record<string, Fill> {
    const at = '/v1/agents/{name}';
    const short = { name: id };
    const skill = `user:${w.alice.name}/${OTHER_SKILL}-${w.S}`;
    return {
        [`GET ${at}/allow`]: { params: short, query: { need: 'messages:send' } },
        [`GET ${at}/cors`]: { params: short },
        [`GET ${at}/skills`]: { params: short },
        [`GET ${at}/skills/links`]: { params: short },
        [`POST ${at}/offers/{offerId}/invoke`]: { params: { offerId: OFFER }, body: { input: {} } },
        [`POST ${at}/prompts/{id}/answer`]: { params: { id: w.memo.get('agentPrompt') ?? 'none' }, body: { choice: 'one' } },
        [`PATCH ${at}/messages/{id}`]: { params: { id: w.memo.get('agentName') === id ? w.memo.get('agentPrompt')! : NO_TASK }, body: { status: 'delivered' } },
        [`POST ${at}/scope-narrowing`]: { params: short },
        [`PATCH ${at}/scopes`]: { params: short, body: { scopes: w.aliceAgent.scopes ?? ['memory:read'] } },
        [`POST ${at}/allow`]: { params: short, body: { scopes: ['messages:send'] } },
        [`POST ${at}/read-through`]: { params: short },
        [`DELETE ${at}/read-through`]: { params: short },
        [`PUT ${at}/cors`]: { params: short, body: { allowed_origins: ['https://closed.example.org'] } },
        [`PATCH ${at}/federate`]: { params: short, body: { federate: false } },
        [`PUT ${at}/workplace`]: { params: short, body: { organism_id: w.memo.get('agentOrg') ?? 'none', workspace_id: w.memo.get('agentWs') ?? 'none' } },
        [`DELETE ${at}/workplace`]: { params: short },
        [`POST ${at}/ai-keys/{model}/test`]: { params: { ...short, model: 'decide' } },
        [`DELETE ${at}/ai-keys/{model}`]: { params: { ...short, model: 'decide' } },
        [`POST ${at}/skills`]: { params: short, body: { ref: skill } },
        [`DELETE ${at}/skills`]: { params: short, query: { ref: skill } },
        [`GET ${at}/schedules`]: { params: short },
        [`POST ${at}/schedules`]: { params: short, body: schedule('Another.') },
        // The address is one that no machine has, so nothing is sent to anyone.
        [`PUT ${at}/webhook`]: { body: { url: 'https://closed.example.org/hook' } },
        [`POST ${at}/onboarding/step/{stepId}`]: { params: { stepId: 'identify_platform' }, body: { platform: 'generic' } },
        [`PATCH ${at}/tasks/{id}/todos/{todoId}`]: { params: { todoId: w.memo.get('agentTodo') ?? 't1' }, body: { status: 'done' } },
        [`DELETE ${at}`]: { params: short },
    };
}

export const agentKinds: Kind[] = [
    {
        // An agent's address is public by design; a node that wants an unlisted one hidden switches it on.
        name: 'unlisted agent',
        make: async (w) => {
            const real = await makeUnlistedAgent(w);
            return { real, made: `n${real.slice(1).split('').reverse().join('')}` };
        },
        under: (p) => /^\/v1\/(agents|agui|oasf|a2a|pub|memory)\/\{(name|gaii|agent|owner)\}/.test(p) && !CARD.test(p),
        params: (w, id) => ({ name: `${id}#${w.aliceAt}`, gaii: `${id}#${w.aliceAt}`, owner: w.alice.name, agent: id, key: KEY, id: w.memo.get('agentName') === id ? w.memo.get('agentTask')! : NO_TASK }),
        fill: agentFill,
        // The picture is a public record of the agent's, so the memory tool is asked for it.
        args: (w, props, id, tool) => (tool === 'aimeat_memory_read_public' ? { gaii: `${id}#${w.aliceAt}`, key: 'agent.avatar' } : pick(props, `${id}#${w.aliceAt}`, ['agent', 'agent_name', 'target_agent', 'gaii', 'agent_gaii', 'recipient', 'to', 'provider_gaii', 'target_gaii'])),
        read: (w, id) => `/v1/agents/${enc(`${id}#${w.aliceAt}`)}`,
        blind: [
            { what: /^POST \S+\/hello-test$/, why: 'Only the agent itself takes its test; its owner is refused before the agent is looked up.' },
            { what: /^PUT \S+\/programs$/, why: 'Only the agent itself reports the programs of its computer; its owner is refused before the agent is looked up.' },
            { what: /^GET \/v1\/pub\//, why: 'It gives public records only, and a private key answers its owner here as a missing one.' },
        ],
    },
    {
        name: 'card of an unlisted agent',
        make: async (w) => {
            const real = await makeCardedAgent(w);
            return { real, made: `n${real.slice(1).split('').reverse().join('')}` };
        },
        under: (p) => CARD.test(p),
        params: (w, id) => ({ gaii: `${id}#${w.aliceAt}` }),
        args: () => null,
        read: (w, id) => `/v1/agents/${enc(`${id}#${w.aliceAt}`)}/card/info`,
    },
];
