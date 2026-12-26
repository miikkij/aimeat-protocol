/**
 * @file test/helpers/stranger/kinds-core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fifteen kinds of consumer accounts phase 1: organism, workspace, board, app behind a
 *   code, skill, unlisted agent, memory key, file, package, group of AIMEATs, cortex, data package,
 *   sharing group, goal and knowledge package. Asked by test/e2e-stranger-answers.ts.
 *
 *   Not a kind here, because it is public by design: an extension's page (GET /v1/extensions/:name
 *   answers anyone, installed or not) and a listed agent's card.
 * @structure makeBoard · makeOrganism · setAgentsHidden · coreKinds
 * @usage await askKinds(w, coreKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3): moved out of test/e2e-stranger-answers.ts, and each
 *     kind names where alice reads it.
 */
import { randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

const skillMd = (name: string, word: string) => `---\nname: ${name}\ndescription: A skill used by the stranger E2E, ${word}.\n---\n\n# ${name}\n\nSteps.\n`;
const page = (word: string) => Buffer.from(`<!DOCTYPE html><html><head><title>t</title></head><body>closed content ${word}</body></html>`).toString('base64');
const cortexManifest = (name: string, word: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: community
  description: "${word}"
  author: e2e
spec:
  version: "1.0.0"
  components:
    - type: ontology
      name: errands
      description: Errand kinds
      concepts:
        errand:
          label:
            en: Errand
          values:
            - shopping
`;

/** An organism nobody is told of. */
export const CLOSED = { join_policy: 'invite_only', visibility: 'private' };

/** A board of alice's, and its id. */
export async function makeBoard(w: World, name: string, visibility: string): Promise<string> {
    const made = await w.post('/v1/boards', w.alice.token, { name, visibility });
    return made.board?.id ?? (await w.get('/v1/boards', w.alice.token)).body.data.boards.find((b: any) => b.name === name).id;
}
/** An organism of alice's, and its id. */
export const makeOrganism = async (w: World, name: string, more: Record<string, unknown>): Promise<string> =>
    (await w.post('/v1/organisms', w.alice.token, { name, description: w.word, type: 'project', ...more })).organism.id;
/** The node's switch that hides an unlisted agent from strangers (visibility.hide_unlisted_agents, off by default). */
export const setAgentsHidden = (w: World, value: boolean): Promise<unknown> =>
    w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'visibility.hide_unlisted_agents', value }] }, 'PUT');

const publicOrg = (w: World) => w.memo.get('publicOrg') ?? 'none';

export const coreKinds: Kind[] = [
    {
        name: 'organism',
        make: async (w) => {
            const id = await makeOrganism(w, `Closed ${w.word}`, CLOSED);
            await w.post(`/v1/organisms/${id}/workspaces`, w.alice.token, { name: `Closed work ${w.word}` });
            return { real: id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/organisms/{id}') || p === '/v1/knowledge/organism/{id}',
        params: (_w, id) => ({ id }), query: () => ({ ws: 'main' }), uri: (_w, id) => `aimeat://organisms/${id}`,
        args: (_w, props, id) => pick(props, id, ['organism_id', 'organism', 'org', 'org_id']),
        read: (_w, id) => `/v1/organisms/${id}`,
    },
    {
        name: 'workspace', inPublic: true,
        make: async (w) => {
            const org = await makeOrganism(w, `Listed ${w.S}`, { join_policy: 'open', visibility: 'public', description: 'x' });
            w.memo.set('publicOrg', org);
            const made = await w.post(`/v1/organisms/${org}/workspaces`, w.alice.token, { name: `Closed work ${w.word}` });
            const id: string = made.workspace?.id ?? made.id ?? made.ws;
            return { real: id, made: `ws-${id.slice(3).split('').reverse().join('')}` };
        },
        under: (p) => p.startsWith('/v1/organisms/{id}/workspace') || p.startsWith('/v1/organisms/{id}/comments'),
        params: (w) => ({ id: publicOrg(w) }), query: (_w, id) => ({ ws: id }), body: (_w, id) => ({ ws: id, workspace: id, workspace_id: id }),
        args: (w, props, id) => {
            const a = pick(props, id, ['workspace_id', 'ws', 'workspace']);
            return a && { ...a, ...pick(props, publicOrg(w), ['organism_id', 'organism']) };
        },
        read: (w, id) => `/v1/organisms/${publicOrg(w)}/workspace?ws=${id}`,
    },
    {
        name: 'board',
        make: async (w) => {
            const id = await makeBoard(w, `Closed board ${w.word}`, 'private');
            await w.post(`/v1/boards/${id}/posts`, w.alice.token, { title: w.word, body: w.word });
            return { real: id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/boards/{boardId}'),
        params: (_w, id) => ({ boardId: id }), uri: (_w, id) => `aimeat://boards/${id}`,
        args: (_w, props, id, tool) => pick(props, id, tool.includes('board') ? ['board_id', 'board', 'id'] : ['board_id']),
        read: (_w, id) => `/v1/boards/${id}/posts`,
    },
    {
        name: 'app behind a code',
        make: async (w) => {
            await w.post('/v1/apps', w.alice.token, { filename: `closed-${w.S}.html`, content: page(w.word), mime_type: 'text/html', description: w.word, access_code: 'sekret99' });
            await w.post(`/v1/apps/closed-${w.S}.html`, w.alice.token, { listing: 'unlisted' }, 'PATCH');
            return { real: `closed-${w.S}.html`, made: `nosuch-${w.S}.html`, also: [`closed-${w.S}`, `nosuch-${w.S}`] };
        },
        under: (p) => /^\/v1\/(apps|datamap\/apps)\/\{(owner|appId)\}/.test(p),
        params: (w, id) => ({ owner: w.alice.name, filename: id, appId: `${w.alice.name}/${id}` }),
        body: (_w, id) => ({ filename: id }),
        args: (w, props, id) => ('filename' in props && 'owner' in props ? { filename: id, owner: w.alice.name }
            : pick(props, `${w.alice.name}/${id}`, ['app', 'app_id', 'target', 'binding', 'app_ref'])),
        read: (w, id) => `/v1/apps/${w.alice.name}/${id}/versions`,
        designed: [
            {
                what: /\/(open|access-request|config|ui|legal|icon|membership|products|purchases|parties|members)\b|: GET \S+\/screenshot$/,
                why: 'The address is the key of an app that its owner keeps out of the lists, and a browser at it gets the code page. '
                    + 'The app\'s own page calls these routes for a visitor who gave the code, and the calls carry nothing that says so.',
            },
            { what: /\/(dev-grants|sale-check|compliance)\b/, why: 'They ask the roster\'s one rule (services/app/roster-context.ts), which the app\'s own page reads.' },
            {
                what: /aimeat_app_manage (config_get|members|member_plan_get|products_get|compliance|member_audit|member_me|member_request)$/,
                why: 'The same roster and settings services over MCP: a person who got the address asks for membership through their own AI.',
            },
        ],
    },
    {
        name: 'skill',
        make: async (w) => {
            await w.post('/v1/skills', w.alice.token, { skill_md: skillMd(`closed-skill-${w.S}`, w.word) });
            return { real: `closed-skill-${w.S}`, made: `nosuch-skill-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/skills/{name}'), params: (_w, id) => ({ name: id }), query: (w) => ({ scope: 'user', owner: w.alice.name }),
        args: (w, props, id, tool) => (tool.includes('skill') ? pick(props, `user:${w.alice.name}/${id}`, ['ref', 'name', 'skill']) : null),
        read: (_w, id) => `/v1/skills/${id}`,
    },
    {
        // An agent's address is public by design; a node that wants an unlisted one hidden switches it on.
        name: 'unlisted agent',
        make: async (w) => {
            await w.post(`/v1/agents/${encodeURIComponent(w.aliceAgent.gaii)}/tags`, w.alice.token, { tags: ['unlisted'] }, 'PATCH');
            await setAgentsHidden(w, true);
            return { real: w.aliceAgent.name, made: `n${w.aliceAgent.name.slice(1).split('').reverse().join('')}` };
        },
        under: (p) => /^\/v1\/(agents|agui|oasf|a2a|actions|pub|memory)\/\{(name|gaii|agent|owner)\}/.test(p),
        params: (w, id) => ({ name: `${id}#${w.aliceAt}`, gaii: `${id}#${w.aliceAt}`, owner: w.alice.name, agent: id }),
        args: (w, props, id) => pick(props, `${id}#${w.aliceAt}`, ['agent', 'agent_name', 'target_agent', 'gaii', 'agent_gaii', 'recipient', 'to', 'provider_gaii', 'target_gaii']),
        read: (w, id) => `/v1/agents/${encodeURIComponent(`${id}#${w.aliceAt}`)}`,
    },
    {
        name: 'memory key',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `closed.${w.S}`, value: { a: w.word }, visibility: 'private' });
            return { real: `closed.${w.S}`, made: `nosuch.${w.S}` };
        },
        under: (p) => p === '/v1/memory/{gaii}/{key}' || p === '/v1/pub/{gaii}/{key}' || p.startsWith('/v1/permissions'),
        params: (w, id) => ({ gaii: w.aliceAt, key: id }),
        args: (w, props, id) => { const o = pick(props, w.aliceAt, ['gaii', 'owner', 'agent_gaii']); return 'key' in props && o ? { ...o, key: id } : null; },
        read: (_w, id) => `/v1/memory/${id}`,
    },
    {
        name: 'file',
        make: async (w) => {
            await w.post('/v1/storage', w.alice.token, { key: `closed/${w.S}.txt`, data: Buffer.from(w.word).toString('base64'), mime_type: 'text/plain', visibility: 'private' });
            return { real: `closed/${w.S}.txt`, made: `nosuch/${w.S}.txt` };
        },
        under: (p) => p === '/v1/memory/{gaii}/{key}' || p === '/v1/pub/{gaii}/{key}' || p === '/v1/storage/{key}',
        params: (w, id) => ({ gaii: w.aliceAt, key: id }), query: (w) => ({ owner: w.aliceAt }),
        args: (w, props, id, tool) => {
            if (!/storage|files/.test(tool)) return null;
            const o = pick(props, w.aliceAt, ['owner', 'gaii', 'agent_gaii', 'owner_gaii']);
            return 'key' in props && o ? { ...o, key: id } : pick(props, `file:${w.alice.name}/${id}`, ['ref', 'path']);
        },
        read: (_w, id) => `/v1/storage/${encodeURIComponent(id)}`,
    },
    {
        name: 'package',
        make: async (w) => {
            const p = await w.post('/v1/packages', w.alice.token, { name: `closed-pkg-${w.S}`, description: w.word, category: 'utility', visibility: 'private', status: 'published',
                components: [{ id: 'c', type: 'csm', label: 'C', content: '{"fields":[]}', dependencies: [] }] });
            const real: string = p.packageGroupId;
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : real.replace('closed-pkg', 'nosuch-pkg'), also: [`closed-pkg-${w.S}`, `nosuch-pkg-${w.S}`] };
        },
        under: (p) => p.startsWith('/v1/packages/{groupId}'), params: (_w, id) => ({ groupId: id, version: '1.0.0' }),
        args: (_w, props, id, tool) => (tool.includes('package') && !tool.includes('datapackage') ? pick(props, id, ['package_group_id', 'group_id', 'package', 'id', 'package_id']) : null),
        read: (_w, id) => `/v1/packages/${id}`,
    },
    {
        name: 'group of AIMEATs a package goes to',
        make: async (w) => {
            const real: string = (await w.post('/v1/package-distribution/groups', w.alice.token, { name: `Closed receivers ${w.word}` })).group.id;
            return { real, made: real.split('').reverse().join('') };
        },
        under: (p) => p.startsWith('/v1/package-distribution/groups/{id}'), params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_package_distribution' ? pick(props, id, ['group']) : null),
        read: (_w, id) => `/v1/package-distribution/groups/${id}`,
    },
    {
        name: 'cortex',
        make: async (w) => {
            const n = `closed-cx-${w.S}`;
            await w.post('/v1/cortex', w.alice.token, { manifest: cortexManifest(n, w.word) });
            return { real: n, made: `nosuch-cx-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/cortex/{name}') || p.startsWith('/v1/cortex/{owner}'), params: (w, id) => ({ name: id, owner: w.alice.name, libFile: 'x.js' }),
        args: (_w, props, id, tool) => (tool.includes('cortex') ? pick(props, id, ['name']) : null),
        read: (_w, id) => `/v1/cortex/${id}`,
    },
    {
        name: 'data package',
        make: async (w) => {
            await w.post('/v1/datapackages', w.alice.token, { name: `closed-dp-${w.S}`, changes: 'First.', visibility: 'private', resources: [{ name: 'rows', rows: [{ n: w.word }] }] });
            return { real: `closed-dp-${w.S}`, made: `nosuch-dp-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/datapackages/{owner}') || p.startsWith('/v1/odata/{owner}'), params: (w, id) => ({ owner: w.alice.name, name: id, resource: 'rows' }),
        uri: (w, id) => `aimeat://datapackage/${w.alice.name}/${id}`,
        args: (w, props, id, tool) => (/datapackage|package_/.test(tool) ? pick(props, `${w.alice.name}/${id}`, ['ref', 'package_ref']) : null),
        read: (w, id) => `/v1/datapackages/${w.alice.name}/${id}`,
    },
    {
        name: 'sharing group',
        make: async (w) => ({ real: (await w.post('/v1/groups', w.alice.token, { name: `Closed group ${w.word}`, description: 'x', members: [] })).group.id, made: randomUUID() }),
        under: (p) => p.startsWith('/v1/groups/{id}'), params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => pick(props, id, tool.startsWith('aimeat_group') ? ['group_id', 'id'] : ['group_id']),
        read: (_w, id) => `/v1/groups/${id}`,
    },
    {
        name: 'goal',
        make: async (w) => ({
            real: (await w.post('/v1/goals', w.alice.token, { statement: `A closed goal of one person, ${w.word}.`, works: [{ title: 'one' }], reason: 't' })).goal.id,
            made: `goal-${randomUUID()}`,
        }),
        under: (p) => p.startsWith('/v1/goals/{id}'), params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (tool.includes('goal') ? pick(props, id, ['goal_id', 'id', 'goal']) : null),
        read: (_w, id) => `/v1/goals/${id}`,
    },
    {
        name: 'knowledge package',
        make: async (w) => ({
            real: (await w.post('/v1/knowledge/import', w.alice.token, { package: { name: `closed pack ${w.word}`, content_type: 'document', entries: [{ key: 'f', title: 'F', visibility: 'private', value: { text: `A fact, ${w.word}.` } }] } })).package_id,
            made: randomUUID(),
        }),
        under: (p) => p.startsWith('/v1/knowledge/{id}'), params: (_w, id) => ({ id }), uri: (_w, id) => `aimeat://knowledge/${id}`,
        args: (_w, props, id, tool) => (tool.includes('knowledge') ? pick(props, id, ['package_id', 'id']) : null),
        read: (_w, id) => `/v1/knowledge/${id}`,
    },
];
