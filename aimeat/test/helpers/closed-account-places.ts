/**
 * @file test/helpers/closed-account-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What alice makes public in e2e-closed-account-places.ts, and every way a stranger reaches it:
 *   a record, a board with a post, an organism with a shared workspace, a knowledge package, her own profile
 *   and page, a company, an agent with offers, an action, a capability and a skill. The text of each holds
 *   the word of the world, so a list that shows one is found. Live rooms are not here: a closed account's
 *   rooms end with the closing, on every node (services/realtime/manager.ts).
 * @structure Places · makePlaces · memoryLooks · boardLooks · organismLooks · workspaceLooks · knowledgeLooks ·
 *   personLooks · agentLooks · serviceLooks · feedLooks
 * @usage const p = await makePlaces(w); await proveClosing(w, [...memoryLooks(w, p), ...boardLooks(w, p)]);
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5).
 */
import { randomUUID } from 'node:crypto';
import { BASE } from './harness.js';
import { callTool, makeAgent } from './mcp-session.js';
import type { Look } from './closed-account.js';
import type { World } from './stranger/world.js';

export interface Places {
    key: string; agentKey: string;
    board: string; post: string; reply: string; bobBoard: string; guestPost: string; ownPost: string;
    org: string; daveOrg: string; orgBoard: string; orgPost: string; closedOrg: string;
    ws: string; daveWs: string; pkg: string; slug: string; agent: string; agentName: string;
    seller: string; action: string; ownerAction: string; capability: string; skill: string;
}

const enc = encodeURIComponent;
const SPACES = [
    { name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' },
    { name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', mode: 'records' },
];
const PUBLIC_ORG = { type: 'project', join_policy: 'open', visibility: 'public' };

/** A workspace of `token`'s with one published page of theirs, shared with everybody. */
async function sharedWorkspace(w: World, org: string, token: string, name: string): Promise<string> {
    const at = `/v1/organisms/${org}`;
    const { ws } = await w.post(`${at}/workspaces`, token, { name, readme: name, manifest: { objectTypes: SPACES } });
    await page(w, org, ws, token, 'doc-1', name);
    await record(w, org, ws, token, 't1', name);
    await w.post(`${at}/workspace/share?ws=${ws}`, token, { public: true, access: 'open', spaces: { note: true, task: true } }, 'PUT');
    return ws;
}

async function page(w: World, org: string, ws: string, token: string, id: string, text: string): Promise<void> {
    const at = `/v1/organisms/${org}/workspace`;
    await w.post(`${at}/drafts`, token, { ws, space: 'note', id, value: { id, title: `${id} ${text}`, markdown: `# Page\n\n${text}\n` } });
    await w.post(`${at}/records/publish`, token, { ws, namespace: 'shared.notes', instances: [id] });
}

async function record(w: World, org: string, ws: string, token: string, id: string, text: string): Promise<void> {
    const at = `/v1/organisms/${org}/workspace`;
    await w.post(`${at}/drafts`, token, { ws, space: 'task', id, value: { id, title: `${id} ${text}`, note: text } });
    await w.post(`${at}/records/publish`, token, { ws, namespace: 'shared.tasks', instances: [id] });
}

export async function makePlaces(w: World): Promise<Places> {
    const { alice, bob, dave, word, S } = w;
    const agent = w.aliceAgent.gaii;
    const agentAt = `/v1/agents/${enc(agent)}`;
    await w.post('/v1/admin/config', w.operator.token, {
        changes: [{ path: 'features.company_public', value: true }, { path: 'features.capability_publishing', value: 'open' }],
    }, 'PUT');

    // Records: her own, and one of her agent.
    const key = `tide.${S}`, agentKey = `ebb.${S}`;
    await w.post('/v1/memory', alice.token, { key, value: { a: word }, visibility: 'public' });
    await w.post('/v1/memory', w.aliceAgent.token, { key: agentKey, value: { a: word }, visibility: 'public' });

    // Boards: hers with a post and a reply, and bob's with a post of hers and one of his.
    const newBoard = async (token: string, name: string, visibility: string) => (await w.post('/v1/boards', token, { name, description: name, visibility })).id as string;
    const newPost = async (token: string, board: string, title: string) => (await w.post(`/v1/boards/${board}/posts`, token, { title, body: title })).id as string;
    const board = await newBoard(alice.token, `Shore ${word}`, 'public');
    const post = await newPost(alice.token, board, `Shore post ${word}`);
    const bobBoard = await newBoard(bob.token, `Harbour ${S}`, 'public');
    const ownPost = await newPost(bob.token, bobBoard, `Bob writes ${S}`);
    const guestPost = await newPost(alice.token, bobBoard, `Guest post ${word}`);
    const reply = (await w.post(`/v1/boards/${bobBoard}/posts/${ownPost}/replies`, alice.token, { body: `Guest reply ${word}` })).id as string;

    // Organisms: her public one where dave is a member, dave's public one where she is one, and her private one with him.
    const newOrg = async (token: string, name: string, more: object) => (await w.post('/v1/organisms', token, { name, description: name, ...more })).organism.id as string;
    const join = (org: string, token: string, who: string) => w.post(`/v1/organisms/${org}/members`, token, { ghii: who });
    const org = await newOrg(alice.token, `Reef ${word}`, PUBLIC_ORG);
    await join(org, alice.token, dave.name);
    const daveOrg = await newOrg(dave.token, `Dunes ${S}`, PUBLIC_ORG);
    await join(daveOrg, dave.token, alice.name);
    const closedOrg = await newOrg(alice.token, `Inner ${word}`, { type: 'project', join_policy: 'invite_only', visibility: 'private' });
    await join(closedOrg, alice.token, dave.name);
    const orgBoard = await newBoard(alice.token, `Members ${word}`, `organism:${closedOrg}`);
    const orgPost = await newPost(alice.token, orgBoard, `Members post ${word}`);
    await w.post('/v1/memory', alice.token, { key: `organism.${closedOrg}.tide`, value: { a: word }, visibility: `organism:${closedOrg}` });

    // Workspaces: hers, and dave's with a page of hers beside his.
    const ws = await sharedWorkspace(w, org, alice.token, `Reef work ${word}`);
    const daveWs = await sharedWorkspace(w, daveOrg, dave.token, `Dune work ${S}`);
    await w.post(`/v1/organisms/${daveOrg}/workspace-access/grant`, dave.token, { ws: daveWs, grantee: alice.name, role: 'contributor' });
    await page(w, daveOrg, daveWs, alice.token, 'doc-2', `By alice ${word}`);
    await record(w, daveOrg, daveWs, alice.token, 't2', `By alice ${word}`);
    await w.post(`/v1/organisms/${org}/workspace-access/grant`, alice.token, { ws, grantee: dave.name, role: 'viewer' });

    const pkg = (await w.post('/v1/knowledge/import', alice.token, {
        package: { name: `Tides ${word}`, content_type: 'research', links: [], tags: [word], sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 }, entries: [{ key: 'one', title: `One ${word}`, visibility: 'public', value: { a: word } }] },
    })).package_id as string;

    // The person: her words about herself, the member directory, the people directory and her page.
    await w.post('/v1/ghii', alice.token, { display_name: `Alice ${word}`, bio: `Bio ${word}`, directory_listed: true }, 'PUT');
    await w.post('/v1/memory', alice.token, { key: `profile.${alice.name}.location`, value: { country: 'FI', city: `Town ${word}` }, visibility: 'public' });
    await w.post('/v1/consent', alice.token, { recipient: '*', data_pattern: 'profile.*', purpose: 'directory', scope: 'federation' });
    await w.post('/v1/portfolio/upload', alice.token, { html: `<!DOCTYPE html><html><head><title>${word}</title></head><body>${word}</body></html>`, enable: true }, 'PUT');
    const company = (await w.post('/v1/companies', alice.token, { name: `Alice Bakery ${word}` })).company as { id: string; slug: string };
    await w.post(`/v1/companies/${company.id}/public`, alice.token, { public_answers: true, public_facts: {
        time_zone: 'Europe/Helsinki', description: `A bakery ${word}.`, contact: { email: `bakery${S}@example.test`, address: 'Harbour Street 1' },
        opening_hours: { mon: [{ from: '07:00', to: '16:00' }] }, closed_dates: [], services: [], faq: [],
    } }, 'PUT');

    // The agent, what it sells, and what the node lists beside it.
    await w.post(`${agentAt}/tags`, alice.token, { tags: [word] }, 'PATCH');
    await w.post(`${agentAt}/avatar`, alice.token, { emoji: '🦊' }, 'PUT');
    await w.post(`${agentAt}/offers`, alice.token, {
        offers: [{
            id: `offer-${S}`, title: `Look up ${word}`, ask: word, example: 'Look up one thing.', tags: ['research'], visibility: 'public', deliverable: { format: 'document', sample: 'untested' },
            cost: 'cheap', latency: 'minutes', repeatability: 'idempotent', verification: 'deterministic', dataHandling: 'local-only',
        }],
    }, 'PUT');
    const newAction = (token: string, id: string) => w.post('/v1/actions', token, {
        id, display_name: `Sum ${word}`, description: `Sums ${word}`, category: 'utility', tags: [word, `federate:${S}`], federate: true,
        input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 0 },
    });
    const action = `sum-${S}`, ownerAction = `sum-own-${S}`;
    const seller = await makeAgent(BASE, alice, ['work:publish']);
    await newAction(seller.token, action);
    await newAction(alice.token, ownerAction);
    const capability = `cap-${S}`;
    await w.post('/v1/capabilities', alice.token, { id: capability, name: `Tide work ${word}`, summary: `Tide work ${word}`, visibility: 'public', callable: false, status: 'active', usage: word });
    await w.post('/v1/presence/me', alice.token, { visibility: 'everyone' }, 'PUT');
    const skill = `tide-skill-${S}`;
    await w.post('/v1/skills', alice.token, { skill_md: `---\nname: ${skill}\ndescription: A skill of the closed account E2E, ${word}.\n---\n\n# ${skill}\n\nSteps ${word}.\n`, visibility: 'public' });
    await w.post('/v1/admin/directory/rebuild', w.operator.token, {});

    return {
        key, agentKey, board, post, reply, bobBoard, guestPost, ownPost, org, daveOrg, orgBoard, orgPost, closedOrg, ws, daveWs, pkg,
        slug: company.slug, agent, agentName: agent.split('#')[0]!, seller: seller.gaii, action, ownerAction, capability, skill,
    };
}

/** A tool of carol's agent, as an answer a look can read. An error of the tool reads as text and not as a refusal. */
const tool = (w: World, name: string, args: Record<string, unknown>) => async () =>
    ({ status: 200, text: JSON.stringify(await callTool(w.carolMcp, name, args)) });

/** One address, asked signed out and as `other` (bob), beside the same address of a thing that never was. */
function address(w: World, name: string, path: (id: string) => string, real: string, made: string, more: Partial<Look> = {}, other = w.bob.token): Look[] {
    const look = (who: string, token?: string): Look =>
        ({ name: `${name}, ${who}`, ask: () => w.get(path(real), token), missing: () => w.get(path(made), token), names: [[real, made], [enc(real), enc(made)]], ...more });
    return [look('signed out'), look('to another account', other)];
}
const byTool = (w: World, name: string, args: (id: string) => Record<string, unknown>, real: string, made: string, more: Partial<Look> = {}): Look =>
    ({ name, ask: tool(w, name, args(real)), missing: tool(w, name, args(made)), names: [[real, made]], ...more });
const list = (w: World, path: string, name: string, more: Partial<Look> = {}, other = w.bob.token): Look[] => [
    { name: `${name}, signed out`, ask: () => w.get(path), ...more },
    { name: `${name}, to another account`, ask: () => w.get(path, other), ...more },
];
/** A list only a signed-in account reads. */
const inside = (w: World, path: string, name: string, more: Partial<Look> = {}): Look => ({ name, ask: () => w.get(path, w.bob.token), ...more });
const noPerson = (w: World) => `nosuch${w.S}`;

export const memoryLooks = (w: World, p: Places): Look[] => [
    ...address(w, 'a record of hers', k => `/v1/memory/${w.aliceAt}/${k}`, p.key, `none.${w.S}`),
    ...address(w, 'a record of her agent', k => `/v1/memory/${enc(p.agent)}/${k}`, p.agentKey, `none.${w.S}`),
    byTool(w, 'aimeat_memory_read_public', key => ({ gaii: w.aliceAt, key }), p.key, `none.${w.S}`),
    inside(w, `/v1/memory/discover?q=tide.${w.S}`, 'the public records', { shows: p.key }),
    { name: 'the librarian, public scope', ask: () => w.get(`/v1/librarian/search?q=${w.word}&scope=public`, w.bob.token), shows: p.key },
    { name: 'aimeat_discover, public scope', ask: tool(w, 'aimeat_discover', { q: w.word, scope: 'public', limit: 100 }) },
];

export const boardLooks = (w: World, p: Places): Look[] => [
    ...address(w, 'her board', id => `/v1/boards/${id}/posts`, p.board, randomUUID()),
    ...address(w, 'the post on her board', id => `/v1/boards/${id}/posts/${p.post}`, p.board, randomUUID()),
    ...list(w, '/v1/boards', 'the boards'),
    ...list(w, '/v1/catalogue/boards', 'the boards of the catalogue'),
    { name: 'aimeat_board_list', ask: tool(w, 'aimeat_board_list', {}) },
    { name: 'aimeat_catalogue_boards', ask: tool(w, 'aimeat_catalogue_boards', {}) },
    byTool(w, 'aimeat_board_read', board_id => ({ board_id }), p.board, randomUUID()),
];

/** What she wrote on another person's public board. The other account is dave: bob owns the board and still sees it. */
export const guestLooks = (w: World, p: Places): Look[] => [
    ...address(w, 'her post on bob\'s board', id => `/v1/boards/${p.bobBoard}/posts/${id}`, p.guestPost, randomUUID(), {}, w.dave.token),
    ...address(w, 'the replies under her post', id => `/v1/boards/${p.bobBoard}/posts/${id}/replies`, p.guestPost, randomUUID(), { shows: '"replies"' }, w.dave.token),
    ...list(w, `/v1/boards/${p.bobBoard}/posts`, 'the posts of bob\'s board', {}, w.dave.token),
    ...list(w, `/v1/boards/${p.bobBoard}/posts/${p.ownPost}/replies`, 'the replies under bob\'s post', {}, w.dave.token),
    { name: 'aimeat_board_read of bob\'s board', ask: tool(w, 'aimeat_board_read', { board_id: p.bobBoard }) },
];

export const organismLooks = (w: World, p: Places): Look[] => [
    ...address(w, 'her organism', id => `/v1/organisms/${id}`, p.org, randomUUID()),
    ...address(w, 'its members', id => `/v1/organisms/${id}/members`, p.org, randomUUID(), { shows: '"members":[{' }),
    ...list(w, '/v1/organisms?limit=100', 'the organisms'),
    { name: 'aimeat_organism_list', ask: tool(w, 'aimeat_organism_list', {}) },
    byTool(w, 'aimeat_organism_get', organism_id => ({ organism_id }), p.org, randomUUID()),
    byTool(w, 'aimeat_organism_members', organism_id => ({ organism_id }), p.org, randomUUID(), { shows: w.dave.name }),
];
/** Her name on what another person's public organism says of its people. */
export const rosterLooks = (w: World, p: Places): Look[] => [
    inside(w, `/v1/organisms/${p.daveOrg}/members`, 'the members of dave\'s organism', { shows: w.alice.name }),
    inside(w, `/v1/organisms/${p.daveOrg}`, 'dave\'s organism', { shows: w.alice.name }),
    { name: 'aimeat_organism_members of dave\'s organism', ask: tool(w, 'aimeat_organism_members', { organism_id: p.daveOrg }), shows: w.alice.name },
];

const publicAt = (org: string, ws: string, rest = '') => `/v1/organisms/${org}/workspace/public/${rest}?ws=${ws}`;
export const workspaceLooks = (w: World, p: Places): Look[] => {
    const none = randomUUID();
    const doc = (org: string) => `${publicAt(org, p.ws, 'document')}&type=note&id=doc-1`;
    return [
        ...address(w, 'her shared workspace', id => publicAt(id, p.ws, 'documents'), p.org, none),
        ...address(w, 'a page of her shared workspace', doc, p.org, none),
        ...address(w, 'her page in dave\'s shared workspace', id => `${publicAt(p.daveOrg, p.daveWs, 'document')}&type=note&id=${id}`, 'doc-2', 'doc-9'),
        ...list(w, publicAt(p.daveOrg, p.daveWs, 'documents'), 'dave\'s shared workspace'),
        ...address(w, 'the records of her shared workspace', id => `${publicAt(id, p.ws, 'records')}&space=task`, p.org, none),
        ...list(w, `${publicAt(p.daveOrg, p.daveWs, 'records')}&space=task`, 'the records of dave\'s shared workspace'),
    ];
};

export const knowledgeLooks = (w: World, p: Places): Look[] => {
    const none = randomUUID();
    return [
        ...address(w, 'her knowledge package', id => `/v1/knowledge/${id}`, p.pkg, none),
        ...list(w, '/v1/catalogue/knowledge', 'the knowledge of the catalogue'),
        ...list(w, `/v1/catalogue/knowledge?tags=${w.word}`, 'the knowledge of the catalogue, by tag'),
        // aimeat_knowledge_get reads the caller's own account alone; the links tool reads a public package of anybody.
        byTool(w, 'aimeat_knowledge_links', package_id => ({ package_id }), p.pkg, none, { shows: '"isError":false' }),
    ];
};

export const personLooks = (w: World, p: Places): Look[] => {
    const none = noPerson(w);
    return [
        ...address(w, 'her profile', n => `/v1/ghii/${n}@${w.nodeId}`, w.alice.name, none),
        ...address(w, 'her owner record', n => `/v1/owners/${n}`, w.alice.name, none, { shows: '"ok":true' }),
        ...address(w, 'her trust', n => `/v1/owners/${n}@${w.nodeId}/trust`, w.alice.name, none, { shows: '"ok":true' }),
        inside(w, `/v1/ghii/list?q=${w.word}`, 'the member directory'),
        inside(w, `/v1/catalogue/directory?type=people&city=${enc(`Town ${w.word}`)}`, 'the people directory', { shows: w.alice.name }),
        inside(w, '/v1/catalogue/directory?type=organisms&limit=100', 'the organisms of the directory'),
        { name: 'aimeat_catalogue_directory', ask: tool(w, 'aimeat_catalogue_directory', { city: `Town ${w.word}` }), shows: w.alice.name },
        ...address(w, 'her page', n => `/v1/portfolio/data/${n}`, w.alice.name, none),
        ...list(w, '/v1/portfolio/members', 'the people with a page', { shows: w.alice.name }),
        ...address(w, 'her company', s => `/v1/public/companies/${s}`, p.slug, `none-${w.S}`),
        ...address(w, 'her company as text', s => `/v1/public/companies/${s}/llms.txt`, p.slug, `none-${w.S}`),
        inside(w, `/v1/presence/${enc(w.aliceAt)}`, 'her presence', {
            shows: '"status":"offline"', missing: () => w.get(`/v1/presence/${none}@${w.nodeId}`, w.bob.token), names: [[w.alice.name, none]],
        }),
    ];
};

export const agentLooks = (w: World, p: Places): Look[] => {
    const none = `nosuch#${w.aliceAt}`;
    const at = (path: (g: string) => string, name: string, more: Partial<Look> = {}) => address(w, name, g => path(enc(g)), p.agent, none, more);
    const both: Partial<Look> = { names: [[p.agent, none], [enc(p.agent), enc(none)], [p.agentName, 'nosuch']] };
    return [
        ...at(g => `/v1/agents/${g}`, 'her agent', both),
        ...at(g => `/v1/agents/${g}/avatar.svg`, 'the picture of her agent', { ...both, shows: '🦊' }),
        inside(w, `/v1/agents/${enc(p.agent)}/offers`, 'the offers of her agent', { ...both, missing: () => w.get(`/v1/agents/${enc(none)}/offers`, w.bob.token) }),
        ...address(w, 'the A2A card of her agent', n => `/v1/a2a/${w.alice.name}/${n}/agent-card.json`, p.agentName, 'nosuch', both),
        ...address(w, 'the OASF record of her agent', n => `/v1/oasf/${w.alice.name}/${n}`, p.agentName, 'nosuch', both),
        ...list(w, `/v1/catalogue/agents?search=${enc(p.agent)}`, 'the agents of the catalogue', { shows: p.agent }),
        { name: 'aimeat_catalogue_agents', ask: tool(w, 'aimeat_catalogue_agents', { search: p.agent }), shows: p.agent },
        byTool(w, 'aimeat_agent_profile', gaii => ({ gaii }), p.agent, none, { ...both, shows: 'emoji' }),
    ];
};

export const actionLooks = (w: World, p: Places): Look[] => [
    ...address(w, 'the action of her agent', id => `/v1/actions/${enc(p.seller)}/${id}`, p.action, `none-${w.S}`),
    ...address(w, 'the action in the catalogue', id => `/v1/catalogue/${id}`, p.action, `none-${w.S}`),
    ...list(w, `/v1/actions?q=${w.word}`, 'the actions', { shows: p.action }),
    ...list(w, `/v1/catalogue?search=${w.word}`, 'the catalogue', { shows: `"${p.action}"` }),
    ...list(w, '/v1/catalogue/actions', 'the actions of the catalogue', { shows: p.action }),
    { name: 'aimeat_catalogue_search', ask: tool(w, 'aimeat_catalogue_search', { search: w.word }), shows: p.action },
    { name: 'the cross catalogue of the federation', ask: () => w.get('/v1/federation/cross-catalogue'), shows: p.action },
];

export const serviceLooks = (w: World, p: Places): Look[] => [
    ...address(w, 'the action of hers', id => `/v1/actions/${w.aliceAt}/${id}`, p.ownerAction, `none-${w.S}`),
    ...address(w, 'her capability', id => `/v1/capabilities/${id}`, p.capability, `none-${w.S}`),
    ...list(w, `/v1/capabilities?search=${w.word}`, 'the capabilities'),
    { name: 'aimeat_capabilities_list', ask: tool(w, 'aimeat_capabilities_list', { search: w.word }) },
    byTool(w, 'aimeat_capabilities_get', id => ({ id }), p.capability, `none-${w.S}`),
    ...address(w, 'her skill', n => `/v1/skills/${n}?scope=user&owner=${w.alice.name}`, p.skill, `none-${w.S}`),
    ...address(w, 'her skill as a file', n => `/v1/skills/${n}/zip?scope=user&owner=${w.alice.name}`, p.skill, `none-${w.S}`, { shows: 'SKILL.md' }),
    inside(w, `/v1/skills?scope=user&owner=${w.alice.name}`, 'her skills'),
    byTool(w, 'aimeat_skill_get', n => ({ ref: `user:${w.alice.name}/${n}` }), p.skill, `none-${w.S}`),
];

/** The front page's feed. */
export const feedLooks = (w: World): Look[] => list(w, '/v1/public/activity-feed?limit=200', 'the public activity feed');
