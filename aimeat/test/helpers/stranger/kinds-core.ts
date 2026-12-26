/**
 * @file test/helpers/stranger/kinds-core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fifteen kinds of consumer accounts phase 1: organism, workspace, board, app behind a
 *   code, skill, unlisted agent, memory key, file, package, group of AIMEATs, cortex, data package,
 *   sharing group, goal and knowledge package. Asked by test/e2e-stranger-answers.ts.
 *
 *   Four of them have so many parts that they are in files of their own: kinds-core-organism.ts (the
 *   organism and the workspace), kinds-core-app.ts and kinds-core-agent.ts.
 *
 *   Not a kind here, because it is public by design: an extension's page (GET /v1/extensions/:name
 *   answers anyone, installed or not) and a listed agent's card.
 * @structure makeBoard · boardKind · skillKind · memoryKind · fileKind · packageKind · receiversKind ·
 *   cortexKind · dataPackageKind · groupKind · goalKind · knowledgeKind · coreKinds
 * @usage await askKinds(w, coreKinds);
 * @version-history
 *   2026-12-26 -- The goal is paused, so the node's own sweep does not change it during a suite.
 *   2026-12-26 -- Each kind has the parts its routes name, so alice's own answer tells her thing from a
 *     made-up one. The organism, the workspace, the app and the agent moved to files of their own.
 *   2026-12-26 -- Initial (consumer accounts phase 3): moved out of test/e2e-stranger-answers.ts, and each
 *     kind names where alice reads it.
 */
import { randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import { agentKinds } from './kinds-core-agent.js';
import { appKinds } from './kinds-core-app.js';
import { CLOSED, makeOrganism, organismKinds } from './kinds-core-organism.js';

/** What the kinds of the other areas make their things with. */
export { setAgentsHidden } from './kinds-core-agent.js';
export { CLOSED, makeOrganism } from './kinds-core-organism.js';
import type { World } from './world.js';

/** The arguments of `more` that the tool has. */
const withParts = (props: Record<string, any>, args: Record<string, unknown> | null, more: Record<string, unknown>): Record<string, unknown> | null =>
    args && { ...Object.fromEntries(Object.entries(more).filter(([k]) => k in props)), ...args };

/** A board of alice's, and its id. */
export async function makeBoard(w: World, name: string, visibility: string): Promise<string> {
    const made = await w.post('/v1/boards', w.alice.token, { name, visibility });
    return made.board?.id ?? (await w.get('/v1/boards', w.alice.token)).body.data.boards.find((b: any) => b.name === name).id;
}

const boardKind: Kind = {
    name: 'board',
    make: async (w) => {
        const id = await makeBoard(w, `Closed board ${w.word}`, 'private');
        const post = async () => (await w.post(`/v1/boards/${id}/posts`, w.alice.token, { title: w.word, body: w.word })).id as string;
        w.memo.set('boardPost', await post());
        // The first post is taken down among the writes, so the delete names another one.
        w.memo.set('boardOtherPost', await post());
        await w.post(`/v1/boards/${id}/posts/${w.memo.get('boardPost')}/replies`, w.alice.token, { body: w.word });
        await w.post(`/v1/boards/${id}/posts/${w.memo.get('boardPost')}/react`, w.alice.token, { reaction: 'like' });
        return { real: id, made: `board-${randomUUID().replace(/-/g, '').slice(0, id.length - 6)}` };
    },
    under: (p) => p.startsWith('/v1/boards/{boardId}'),
    params: (w, id) => ({ boardId: id, postId: w.memo.get('boardPost') ?? 'none' }), uri: (_w, id) => `aimeat://boards/${id}`,
    fill: (w) => ({
        'PATCH /v1/boards/{boardId}/posts/{postId}': { body: { ttl_hours: 24 } },
        'POST /v1/boards/{boardId}/posts/{postId}/react': { body: { reaction: 'heart' } },
        'DELETE /v1/boards/{boardId}/posts/{postId}/react': { query: { reaction: 'heart' } },
        'DELETE /v1/boards/{boardId}/posts/{postId}': { params: { postId: w.memo.get('boardOtherPost') ?? 'none' } },
        'PATCH /v1/boards/{boardId}/members': { body: { add: [`${w.dave.name}@${w.nodeId}`] } },
        'PATCH /v1/boards/{boardId}/rules': { body: { rules: { posting: 'members' } } },
        'PATCH /v1/boards/{boardId}/visibility': { body: { visibility: 'private' } },
    }),
    args: (w, props, id, tool) => withParts(props, pick(props, id, tool.includes('board') ? ['board_id', 'board', 'id'] : ['board_id']),
        { post_id: w.memo.get('boardPost') ?? 'none', emoji: 'heart', body: 'A word.', title: 'A title', add: [`${w.dave.name}@${w.nodeId}`] }),
    read: (_w, id) => `/v1/boards/${id}/posts`,
};

const skillMd = (name: string, word: string) => `---\nname: ${name}\ndescription: A skill used by the stranger E2E, ${word}.\n---\n\n# ${name}\n\nSteps.\n`;

const skillKind: Kind = {
    name: 'skill',
    make: async (w) => {
        await w.post('/v1/skills', w.alice.token, { skill_md: skillMd(`closed-skill-${w.S}`, w.word) });
        return { real: `closed-skill-${w.S}`, made: `nosuch-skill-${w.S}` };
    },
    under: (p) => p.startsWith('/v1/skills/{name}'), params: (_w, id) => ({ name: id }), query: (w) => ({ scope: 'user', owner: w.alice.name }),
    fill: () => ({ 'PATCH /v1/skills/{name}': { body: { visibility: 'owner' } } }),
    args: (w, props, id, tool) => (tool.includes('skill') ? pick(props, `user:${w.alice.name}/${id}`, ['ref', 'name', 'skill']) : null),
    read: (_w, id) => `/v1/skills/${id}`,
};

const memoryKind: Kind = {
    name: 'memory key',
    make: async (w) => {
        const key = `closed.${w.S}`;
        await w.post('/v1/memory', w.alice.token, { key, value: { a: w.word }, visibility: 'private' });
        // dave may read it, so the owner's question who may read it has two answers.
        await w.post('/v1/consent', w.alice.token, { recipient: `${w.dave.name}@${w.nodeId}`, data_pattern: key, purpose: w.word });
        return { real: key, made: `nosuch.${w.S}` };
    },
    under: (p) => p === '/v1/memory/{gaii}/{key}' || p === '/v1/pub/{gaii}/{key}' || p.startsWith('/v1/permissions'),
    params: (w, id) => ({ gaii: w.aliceAt, key: id }),
    fill: (w, id) => ({ 'GET /v1/permissions/check': { query: { key: id, accessor: `${w.dave.name}@${w.nodeId}` } } }),
    args: (w, props, id) => { const o = pick(props, w.aliceAt, ['gaii', 'owner', 'agent_gaii']); return 'key' in props && o ? { ...o, key: id } : null; },
    read: (_w, id) => `/v1/memory/${id}`,
    blind: [
        { what: /^GET \/v1\/permissions\/summary$/, why: 'It names no key: it counts the caller\'s own keys and permissions.' },
        { what: /^GET \/v1\/pub\/\{gaii\}\/\{key\}$/, why: 'It gives public records only, and a private key answers its owner here as a missing one.' },
    ],
};

const fileKind: Kind = {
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
    blind: [{ what: /^GET \/v1\/memory\/\{gaii\}\/\{key\}$/, why: 'It reads memory keys, and a file has none, so its owner is told there is no such key. The kind "memory key" asks this route.' }],
};

const parts = (word: string) => [{ id: 'c', type: 'csm', label: word, content: '{"fields":[]}', dependencies: [] }];
/** Terms an author sells a package on, to other AIMEATs. */
const TERMS = {
    grant: 'payment', price: { amount: 20_000_000, currency: 'EUR' }, updates: { included_days: 2 }, channel: 'stable',
    licence: { spdx: 'LicenseRef-Kit-1.0', terms_url: 'https://example.org/kit-licence' },
    tax: { prices_include_tax: true, category: 'saas' }, support: { email: 'help@example.org', security_email: 'security@example.org' },
};

const packageKind: Kind = {
    name: 'package',
    make: async (w) => {
        const p = await w.post('/v1/packages', w.alice.token, { name: `closed-pkg-${w.S}`, description: w.word, category: 'utility', visibility: 'private', status: 'published', components: parts(w.word) });
        const real: string = p.packageGroupId;
        w.memo.set('packageVersion', p.version);
        const draft = await w.post(`/v1/packages/${encodeURIComponent(real)}/versions`, w.alice.token, { changelog: w.word, status: 'draft', components: parts(w.word) });
        w.memo.set('packageDraft', draft.version);
        await w.post(`/v1/packages/${encodeURIComponent(real)}/offer`, w.alice.token, { terms: TERMS }, 'PUT');
        return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : real.replace('closed-pkg', 'nosuch-pkg'), also: [`closed-pkg-${w.S}`, `nosuch-pkg-${w.S}`] };
    },
    under: (p) => p.startsWith('/v1/packages/{groupId}'), params: (w, id) => ({ groupId: id, version: w.memo.get('packageVersion') ?? '1.0.0' }),
    fill: (w) => ({
        'PUT /v1/packages/{groupId}/offer': { body: { terms: TERMS } },
        'PATCH /v1/packages/{groupId}/status': { body: { status: 'published' } },
        'PATCH /v1/packages/{groupId}/versions/{version}': { body: { status: 'published' } },
        'POST /v1/packages/{groupId}/versions': { body: { changelog: 'Second.', components: parts('two') } },
        // The version that is not published: the tool is asked about the published one.
        'POST /v1/packages/{groupId}/install': { body: { label: 'mine', version: w.memo.get('packageDraft') ?? '1.0.1', dry_run: true } },
    }),
    args: (w, props, id, tool) => (tool.includes('package') && !tool.includes('datapackage')
        ? withParts(props, pick(props, id, ['package_group_id', 'group_id', 'package', 'id', 'package_id']), { version: w.memo.get('packageVersion') ?? '1.0.0' }) : null),
    read: (_w, id) => `/v1/packages/${id}`,
    blind: [{ what: /\/sales\/\{order\}\/refund$/, why: 'It takes a purchase of a package on sale to accounts, and one on sale is listed to anyone. A closed one is not on sale, and its author reads that as for a missing one.' }],
};

const receiversKind: Kind = {
    name: 'group of AIMEATs a package goes to',
    make: async (w) => {
        const real: string = (await w.post('/v1/package-distribution/groups', w.alice.token, { name: `Closed receivers ${w.word}` })).group.id;
        const p = await w.post('/v1/packages', w.alice.token, { name: `goes-out-${w.S}`, description: w.word, category: 'utility', visibility: 'private', status: 'published', components: parts(w.word) });
        w.memo.set('packageGoesOut', p.packageGroupId);
        return { real, made: `dg-${real.slice(3).split('').reverse().join('')}` };
    },
    under: (p) => p.startsWith('/v1/package-distribution/groups/{id}'), params: (w, id) => ({ id, groupId: w.memo.get('packageGoesOut') ?? 'none', nodeId: 'elsewhere-node' }),
    fill: () => ({ 'POST /v1/package-distribution/groups/{id}/members': { body: { node_id: 'elsewhere-node', url: 'https://elsewhere.example.org', public_key: 'A'.repeat(43) } } }),
    args: (w, props, id, tool) => (tool === 'aimeat_package_distribution'
        ? withParts(props, pick(props, id, ['group']), { package: w.memo.get('packageGoesOut') ?? 'none', node_id: 'elsewhere-node' }) : null),
    read: (_w, id) => `/v1/package-distribution/groups/${id}`,
};

const cortexManifest = (name: string, word: string, version: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: community
  description: "${word}"
  author: e2e
spec:
  version: "${version}"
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
    - type: prompt
      name: guide
      content: |
        Load the script, ${word}.
    - type: lib
      name: errands
      filename: errands.js
      exports: [hello]
      api_surface: "Errands.hello() -> string"
    - type: action
      name: run
      description: "${word}"
      input_schema: { type: object, properties: {} }
`;
const cortexLibs = { 'errands.js': 'window.Errands = { hello: () => "hello" };' };

const cortexKind: Kind = {
    name: 'cortex',
    make: async (w) => {
        const n = `closed-cx-${w.S}`;
        // The parts of an active cortex are public by default; a node that wants a private one's closed switches it on.
        await w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'cortex.private_parts', value: true }] }, 'PUT');
        await w.post('/v1/cortex', w.alice.token, { manifest: cortexManifest(n, w.word, '1.0.0'), libs: cortexLibs });
        await w.post(`/v1/cortex/${n}/activate`, w.alice.token, {});
        return { real: n, made: `nosuch-cx-${w.S}` };
    },
    under: (p) => p.startsWith('/v1/cortex/{name}') || p.startsWith('/v1/cortex/{owner}') || p === '/v1/actions/{gaii}/{id}',
    params: (w, id) => ({ name: id, owner: w.alice.name, libFile: 'errands.js', promptName: 'guide', gaii: w.aliceAt, id: `cortex-${id}-run` }),
    fill: (w, id) => ({
        // Without the library's bytes: they are stored for the cortex that is there, and a new one is refused for them.
        'PUT /v1/cortex/{name}': { body: { manifest: cortexManifest(id, w.word, '1.0.1') } },
        'POST /v1/cortex/{name}/visibility': { body: { visibility: 'private' } },
    }),
    args: (_w, props, id, tool) => (tool.includes('cortex') ? pick(props, id, ['name']) : null),
    read: (_w, id) => `/v1/cortex/${id}`,
    designed: [
        {
            what: /: GET \/v1\/cortex\/(\{owner\}\/)?\{name\}\/libs\/\{libFile\}$/,
            why: 'openapi.yaml: "Serve a cortex library file (no auth required) … One address gives everybody the same bytes". A page loads the file of an active cortex as a script, with no credential.',
        },
    ],
};

const dataPackageKind: Kind = {
    name: 'data package',
    make: async (w) => {
        await w.post('/v1/datapackages', w.alice.token, { name: `closed-dp-${w.S}`, changes: 'First.', visibility: 'private', resources: [{ name: 'rows', rows: [{ n: w.word }] }] });
        return { real: `closed-dp-${w.S}`, made: `nosuch-dp-${w.S}` };
    },
    under: (p) => p.startsWith('/v1/datapackages/{owner}') || p.startsWith('/v1/odata/{owner}'), params: (w, id) => ({ owner: w.alice.name, name: id, resource: 'rows' }),
    uri: (w, id) => `aimeat://datapackage/${w.alice.name}/${id}`,
    args: (w, props, id, tool) => (/datapackage|package_/.test(tool) ? pick(props, `${w.alice.name}/${id}`, ['ref', 'package_ref']) : null),
    read: (w, id) => `/v1/datapackages/${w.alice.name}/${id}`,
};

const groupKind: Kind = {
    name: 'sharing group',
    make: async (w) => ({ real: (await w.post('/v1/groups', w.alice.token, { name: `Closed group ${w.word}`, description: 'x', members: [] })).group.id, made: randomUUID() }),
    under: (p) => p.startsWith('/v1/groups/{id}'), params: (_w, id) => ({ id }),
    args: (_w, props, id, tool) => pick(props, id, tool.startsWith('aimeat_group') ? ['group_id', 'id'] : ['group_id']),
    read: (_w, id) => `/v1/groups/${id}`,
};

const goalKind: Kind = {
    name: 'goal',
    make: async (w) => {
        const { goal } = await w.post('/v1/goals', w.alice.token, { statement: `A closed goal of one person, ${w.word}.`, works: [{ title: w.word }], reason: 't' });
        w.memo.set('goalWork', goal.works?.[0]?.id ?? 'none');
        // The minute sweep moves an active goal on by itself, and a paused one stays as it was made.
        await w.post(`/v1/goals/${goal.id}/actions/pause`, w.alice.token, { reason: 't' });
        return { real: goal.id, made: `goal-${randomUUID()}` };
    },
    under: (p) => p.startsWith('/v1/goals/{id}'), params: (w, id) => ({ id, workId: w.memo.get('goalWork') ?? 'none', action: 'pause' }),
    fill: () => ({ 'POST /v1/goals/{id}/works/{workId}/actions/{action}': { params: { action: 'claim' } } }),
    args: (w, props, id, tool) => (tool.includes('goal') ? withParts(props, pick(props, id, ['goal_id', 'id', 'goal']), { work_id: w.memo.get('goalWork') ?? 'none' }) : null),
    read: (_w, id) => `/v1/goals/${id}`,
};

const knowledgeKind: Kind = {
    name: 'knowledge package',
    make: async (w) => {
        const made = await w.post('/v1/knowledge/import', w.alice.token, {
            package: {
                name: `closed pack ${w.word}`, content_type: 'document',
                links: [{ target: `packages/none-${w.S}/manifest`, relation: 'related-to', description: w.word, linked_at: '2026-12-26T10:00:00.000Z' }],
                entries: [{ key: 'f', title: 'F', visibility: 'private', value: { text: `A fact, ${w.word}.` } }],
            },
        });
        w.memo.set('knowledgeOrg', await makeOrganism(w, `Readers ${w.S}`, CLOSED));
        return { real: made.package_id, made: randomUUID() };
    },
    under: (p) => p.startsWith('/v1/knowledge/{id}'), params: (_w, id) => ({ id, entryKey: 'f' }), uri: (_w, id) => `aimeat://knowledge/${id}`,
    fill: (w) => ({
        'POST /v1/knowledge/{id}/link': { body: { target: 'packages/other/manifest', relation: 'related-to', description: 'Another.' } },
        'DELETE /v1/knowledge/{id}/link': { body: { target: 'packages/other/manifest' } },
        'PATCH /v1/knowledge/{id}/entries/{entryKey}/visibility': { body: { visibility: 'owner' } },
        'POST /v1/knowledge/{id}/contribute': { body: { organism_id: w.memo.get('knowledgeOrg') ?? 'none' } },
    }),
    args: (_w, props, id, tool) => (tool.includes('knowledge') ? withParts(props, pick(props, id, ['package_id', 'id']), { entry_key: 'f' }) : null),
    read: (_w, id) => `/v1/knowledge/${id}`,
    blind: [{ what: /^POST \S+\/clone$/, why: 'It copies public packages only, and a closed one answers its owner here as a missing one.' }],
};

export const coreKinds: Kind[] = [
    ...organismKinds, boardKind, ...appKinds, skillKind, ...agentKinds, memoryKind, fileKind, packageKind,
    receiversKind, cortexKind, dataPackageKind, groupKind, goalKind, knowledgeKind,
];
