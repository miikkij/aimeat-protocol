/**
 * @file test/e2e-stranger-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What somebody without access is told of a closed thing: exactly what they are told of a
 *   thing that does not exist. For every kind one closed thing is made by alice, and strangers ask the
 *   node about it and about an id nobody has: bob in person, carol's agent over REST and over MCP, and
 *   a caller signed out. The questions are read from openapi.yaml and from the session's own tool list
 *   (test/helpers/stranger-pairs.ts), so a route or a tool added later is asked too. The two answers
 *   must be equal once the ids are masked.
 *
 *   What a question may still tell apart is listed on its kind with the reason (`designed`), and an
 *   entry that no longer differs fails the test, so the list cannot outlive its reason.
 *
 *   Not a pair here, because it is public by design: an extension's page (GET /v1/extensions/:name
 *   answers anyone, installed or not) and a listed agent's card.
 *
 *   The second half holds what must go on working: the refusal that says why to a member, the
 *   permission an owner's own agent lacks, a listed organism, an invitation, a public board, the code
 *   page in a browser, a listed app behind a code, a room by its link, and an unlisted agent by its
 *   address on a node that has not switched the hiding on.
 * @structure setup · kinds · one test per kind · designed uses
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-stranger-answers
 *   STRANGER_KINDS=board,skill keeps to those kinds while developing.
 * @version-history
 *   2026-12-25 -- Initial (consumer accounts phase 1, row 7).
 */
import { randomUUID } from 'node:crypto';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { contract, mcpPairs, operationsUnder, resourcePair, restPairs, toolsOf, told, type Difference } from './helpers/stranger-pairs.js';

const S = String(Date.now()).slice(-7);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = (path: string, token: string | undefined, body?: unknown, method = 'POST') =>
    json(path, { method, headers: token ? bearer(token) : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = (path: string, token?: string) => json(path, token ? { headers: bearer(token) } : {});
/** A setup call: it must succeed, and answers its data. */
const post = async (path: string, token: string, body: unknown, method = 'POST') => {
    const r = await send(path, token, body, method);
    assert(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data;
};
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 260)}`;

console.log('\n=== What a stranger is told of a closed thing and of a made-up one ===\n');

const operator = await registerOwner(BASE, `sto${S}`);
/** The node's switch that hides an unlisted agent from strangers (visibility.hide_unlisted_agents, off by default). */
const setHidden = (value: boolean) => post('/v1/admin/config', operator.token, { changes: [{ path: 'visibility.hide_unlisted_agents', value }] }, 'PUT');
const alice: RegisteredOwner = await registerOwner(BASE, `sta${S}`);
const bob = await registerOwner(BASE, `stb${S}`);
const carol = await registerOwner(BASE, `stc${S}`);
const dave = await registerOwner(BASE, `std${S}`);
const nodeId = (await json('/v1/info')).body?.node ?? '';
// Every permission the pairs' tools ask, so a missing one is never what makes two answers alike.
const scopes = ('memory:read memory:write memory:delete skills:write storage:read storage:write catalogue:read social:read social:write '
    + 'messages:send messages:read contacts:read knowledge:read packages:write packages:publish packages:read agent:read organism:rows '
    + 'task:read task:write workflow:read workflow:write work:request ai:use ext:invoke mcp:use provenance:write share:manage exchange:read '
    + 'exchange:write secrets:manage publish:public organism:read organism:invite organism:join organism:write finance:read signals:read '
    + 'company:read company:write app:write consent:groups consent:manage cortex:write').split(' ');
const aliceAgent: McpAgent = await makeAgent(BASE, alice, scopes);
const carolAgent: McpAgent = await makeAgent(BASE, carol, scopes);
const carolMcp: McpSession = await openSession(BASE, carolAgent.token);
const doc = contract();
const tools = await toolsOf(carolMcp);

const skillMd = (name: string) => `---\nname: ${name}\ndescription: A skill used by the stranger E2E.\n---\n\n# ${name}\n\nSteps.\n`;
const page = Buffer.from('<!DOCTYPE html><html><head><title>t</title></head><body>closed content</body></html>').toString('base64');
const cortexManifest = (name: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: community
  description: "x"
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
/** A board of alice's, and its id. */
const makeBoard = async (name: string, visibility: string): Promise<string> => {
    const made = await post('/v1/boards', alice.token, { name, visibility });
    return made.board?.id ?? (await get('/v1/boards', alice.token)).body.data.boards.find((b: any) => b.name === name).id;
};
const makeOrganism = async (name: string, more: Record<string, unknown>): Promise<string> =>
    (await post('/v1/organisms', alice.token, { name, description: 'x', type: 'project', ...more })).organism.id;
const CLOSED = { join_policy: 'invite_only', visibility: 'private' };

interface Kind {
    name: string;
    /** Make the closed thing; answer its id, an id of the same form nobody has, and other forms to mask. */
    make: () => Promise<{ real: string; made: string; also?: string[] }>;
    /** The operations of the contract that take the kind, and the parameters that name it. */
    under: (path: string, method: string) => boolean;
    params: (id: string) => Record<string, string>;
    query?: (id: string) => Record<string, string>;
    body?: (id: string) => Record<string, unknown>;
    /** The tool arguments that name the kind, or null when the tool does not take it. */
    args: (props: Record<string, any>, id: string, tool: string) => Record<string, unknown> | null;
    /** The address of the kind's MCP resource, when it has one. */
    uri?: (id: string) => string;
    /** What tells the two apart on purpose, and why. */
    designed?: Array<{ what: RegExp; why: string }>;
}
let publicOrg = '';
const pick = (props: Record<string, any>, id: string, names: string[]) => {
    const out: Record<string, unknown> = {};
    for (const n of names) if (n in props) out[n] = id;
    return Object.keys(out).length ? out : null;
};
const aliceAt = `${alice.name}@${nodeId}`;

const kinds: Kind[] = [
    {
        name: 'organism',
        make: async () => {
            const id = await makeOrganism(`Closed ${S}`, CLOSED);
            await post(`/v1/organisms/${id}/workspaces`, alice.token, { name: 'Closed work' });
            return { real: id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/organisms/{id}') || p === '/v1/knowledge/organism/{id}',
        params: (id) => ({ id }), query: () => ({ ws: 'main' }), uri: (id) => `aimeat://organisms/${id}`,
        args: (props, id) => pick(props, id, ['organism_id', 'organism', 'org', 'org_id']),
    },
    {
        name: 'workspace',
        make: async () => {
            publicOrg = await makeOrganism(`Listed ${S}`, { join_policy: 'open', visibility: 'public' });
            const w = await post(`/v1/organisms/${publicOrg}/workspaces`, alice.token, { name: 'Closed work' });
            const id: string = w.workspace?.id ?? w.id ?? w.ws;
            return { real: id, made: `ws-${id.slice(3).split('').reverse().join('')}` };
        },
        under: (p) => p.startsWith('/v1/organisms/{id}/workspace') || p.startsWith('/v1/organisms/{id}/comments'),
        params: () => ({ id: publicOrg }), query: (id) => ({ ws: id }), body: (id) => ({ ws: id, workspace: id, workspace_id: id }),
        args: (props, id) => {
            const a = pick(props, id, ['workspace_id', 'ws', 'workspace']);
            return a && { ...a, ...pick(props, publicOrg, ['organism_id', 'organism']) };
        },
    },
    {
        name: 'board',
        make: async () => ({ real: await makeBoard(`Closed board ${S}`, 'private'), made: randomUUID() }),
        under: (p) => p.startsWith('/v1/boards/{boardId}'),
        params: (id) => ({ boardId: id }), uri: (id) => `aimeat://boards/${id}`,
        args: (props, id, tool) => pick(props, id, tool.includes('board') ? ['board_id', 'board', 'id'] : ['board_id']),
    },
    {
        name: 'app behind a code',
        make: async () => {
            await post('/v1/apps', alice.token, { filename: `closed-${S}.html`, content: page, mime_type: 'text/html', description: 'x', access_code: 'sekret99' });
            await post(`/v1/apps/closed-${S}.html`, alice.token, { listing: 'unlisted' }, 'PATCH');
            return { real: `closed-${S}.html`, made: `nosuch-${S}.html`, also: [`closed-${S}`, `nosuch-${S}`] };
        },
        under: (p) => /^\/v1\/(apps|datamap\/apps)\/\{(owner|appId)\}/.test(p),
        params: (id) => ({ owner: alice.name, filename: id, appId: `${alice.name}/${id}` }),
        body: (id) => ({ filename: id }),
        args: (props, id) => ('filename' in props && 'owner' in props ? { filename: id, owner: alice.name }
            : pick(props, `${alice.name}/${id}`, ['app', 'app_id', 'target', 'binding', 'app_ref'])),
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
        make: async () => { await post('/v1/skills', alice.token, { skill_md: skillMd(`closed-skill-${S}`) }); return { real: `closed-skill-${S}`, made: `nosuch-skill-${S}` }; },
        under: (p) => p.startsWith('/v1/skills/{name}'), params: (id) => ({ name: `user:${alice.name}/${id}` }),
        args: (props, id, tool) => (tool.includes('skill') ? pick(props, `user:${alice.name}/${id}`, ['ref', 'name', 'skill']) : null),
    },
    {
        // An agent's address is public by design; a node that wants an unlisted one hidden switches it on.
        name: 'unlisted agent',
        make: async () => {
            await post(`/v1/agents/${encodeURIComponent(aliceAgent.gaii)}/tags`, alice.token, { tags: ['unlisted'] }, 'PATCH');
            await setHidden(true);
            return { real: aliceAgent.name, made: `n${aliceAgent.name.slice(1).split('').reverse().join('')}` };
        },
        under: (p) => /^\/v1\/(agents|agui|oasf|a2a|actions|pub|memory)\/\{(name|gaii|agent|owner)\}/.test(p),
        params: (id) => ({ name: `${id}#${aliceAt}`, gaii: `${id}#${aliceAt}`, owner: alice.name, agent: id }),
        args: (props, id) => pick(props, `${id}#${aliceAt}`, ['agent', 'agent_name', 'target_agent', 'gaii', 'agent_gaii', 'recipient', 'to', 'provider_gaii', 'target_gaii']),
    },
    {
        name: 'memory key',
        make: async () => { await post('/v1/memory', alice.token, { key: `closed.${S}`, value: { a: 1 }, visibility: 'private' }); return { real: `closed.${S}`, made: `nosuch.${S}` }; },
        under: (p) => p === '/v1/memory/{gaii}/{key}' || p === '/v1/pub/{gaii}/{key}' || p.startsWith('/v1/permissions'),
        params: (id) => ({ gaii: aliceAt, key: id }),
        args: (props, id) => { const o = pick(props, aliceAt, ['gaii', 'owner', 'agent_gaii']); return 'key' in props && o ? { ...o, key: id } : null; },
    },
    {
        name: 'file',
        make: async () => {
            await post('/v1/storage', alice.token, { key: `closed/${S}.txt`, data: Buffer.from('x').toString('base64'), mime_type: 'text/plain', visibility: 'private' });
            return { real: `closed/${S}.txt`, made: `nosuch/${S}.txt` };
        },
        under: (p) => p === '/v1/memory/{gaii}/{key}' || p === '/v1/pub/{gaii}/{key}' || p === '/v1/storage/{key}',
        params: (id) => ({ gaii: aliceAt, key: id }), query: () => ({ owner: aliceAt }),
        args: (props, id, tool) => {
            if (!/storage|files/.test(tool)) return null;
            const o = pick(props, aliceAt, ['owner', 'gaii', 'agent_gaii', 'owner_gaii']);
            return 'key' in props && o ? { ...o, key: id } : pick(props, `file:${alice.name}/${id}`, ['ref', 'path']);
        },
    },
    {
        name: 'package',
        make: async () => {
            const p = await post('/v1/packages', alice.token, { name: `closed-pkg-${S}`, description: 'x', category: 'utility', visibility: 'private', status: 'published',
                components: [{ id: 'c', type: 'csm', label: 'C', content: '{"fields":[]}', dependencies: [] }] });
            const real: string = p.packageGroupId;
            return { real, made: /^[0-9a-f-]{36}$/.test(real) ? randomUUID() : real.replace('closed-pkg', 'nosuch-pkg'), also: [`closed-pkg-${S}`, `nosuch-pkg-${S}`] };
        },
        under: (p) => p.startsWith('/v1/packages/{groupId}'), params: (id) => ({ groupId: id, version: '1.0.0' }),
        args: (props, id, tool) => (tool.includes('package') && !tool.includes('datapackage') ? pick(props, id, ['package_group_id', 'group_id', 'package', 'id', 'package_id']) : null),
    },
    {
        name: 'group of AIMEATs a package goes to',
        make: async () => {
            const real: string = (await post('/v1/package-distribution/groups', alice.token, { name: 'Closed receivers' })).group.id;
            return { real, made: real.split('').reverse().join('') };
        },
        under: (p) => p.startsWith('/v1/package-distribution/groups/{id}'), params: (id) => ({ id }),
        args: (props, id, tool) => (tool === 'aimeat_package_distribution' ? pick(props, id, ['group']) : null),
    },
    {
        name: 'cortex',
        make: async () => { const n = `closed-cx-${S}`; await post('/v1/cortex', alice.token, { manifest: cortexManifest(n) }); return { real: n, made: `nosuch-cx-${S}` }; },
        under: (p) => p.startsWith('/v1/cortex/{name}') || p.startsWith('/v1/cortex/{owner}'), params: (id) => ({ name: id, owner: alice.name, libFile: 'x.js' }),
        args: (props, id, tool) => (tool.includes('cortex') ? pick(props, id, ['name']) : null),
    },
    {
        name: 'data package',
        make: async () => {
            await post('/v1/datapackages', alice.token, { name: `closed-dp-${S}`, changes: 'First.', visibility: 'private', resources: [{ name: 'rows', rows: [{ n: 1 }] }] });
            return { real: `closed-dp-${S}`, made: `nosuch-dp-${S}` };
        },
        under: (p) => p.startsWith('/v1/datapackages/{owner}') || p.startsWith('/v1/odata/{owner}'), params: (id) => ({ owner: alice.name, name: id, resource: 'rows' }),
        uri: (id) => `aimeat://datapackage/${alice.name}/${id}`,
        args: (props, id, tool) => (/datapackage|package_/.test(tool) ? pick(props, `${alice.name}/${id}`, ['ref', 'package_ref']) : null),
    },
    {
        name: 'sharing group',
        make: async () => ({ real: (await post('/v1/groups', alice.token, { name: 'Closed group', description: 'x', members: [] })).group.id, made: randomUUID() }),
        under: (p) => p.startsWith('/v1/groups/{id}'), params: (id) => ({ id }),
        args: (props, id, tool) => pick(props, id, tool.startsWith('aimeat_group') ? ['group_id', 'id'] : ['group_id']),
    },
    {
        name: 'goal',
        make: async () => ({ real: (await post('/v1/goals', alice.token, { statement: 'A closed goal of one person.', works: [{ title: 'one' }], reason: 't' })).goal.id, made: `goal-${randomUUID()}` }),
        under: (p) => p.startsWith('/v1/goals/{id}'), params: (id) => ({ id }),
        args: (props, id, tool) => (tool.includes('goal') ? pick(props, id, ['goal_id', 'id', 'goal']) : null),
    },
    {
        name: 'knowledge package',
        make: async () => ({
            real: (await post('/v1/knowledge/import', alice.token, { package: { name: 'closed pack', content_type: 'document', entries: [{ key: 'f', title: 'F', visibility: 'private', value: { text: 'A fact.' } }] } })).package_id,
            made: randomUUID(),
        }),
        under: (p) => p.startsWith('/v1/knowledge/{id}'), params: (id) => ({ id }), uri: (id) => `aimeat://knowledge/${id}`,
        args: (props, id, tool) => (tool.includes('knowledge') ? pick(props, id, ['package_id', 'id']) : null),
    },
];

/** Tools whose answer is about the caller's own past calls, so it changes from one call to the next. */
const ABOUT_THE_CALLER = new Set(['aimeat_trail_list', 'aimeat_appdev_pitfall_report']);

const only = process.env.STRANGER_KINDS?.split(',');
for (const k of kinds) {
    if (only && !only.includes(k.name)) continue;
    await test(`A closed one and a made-up one are one answer: ${k.name}`, async () => {
        const ids = await k.make();
        const ops = operationsUnder(doc, k.under);
        assert(ops.length > 0, 'the contract has no operation for this kind');
        const found: Difference[] = [];
        const strangers = [['person', bob.token], ['agent', carolAgent.token], ['signed out', undefined]] as const;
        for (const [who, token] of strangers) {
            const d = await restPairs(ops, { ...ids, params: k.params, ...(k.query ? { query: k.query } : {}), ...(k.body ? { body: k.body } : {}), ...(token ? { token } : {}) });
            found.push(...d.map((x) => ({ ...x, what: `${who}: ${x.what}` })));
        }
        const r = await mcpPairs(carolMcp, tools, { ...ids, args: (t, id) => k.args(t.inputSchema.properties ?? {}, id, t.name), skip: (n) => ABOUT_THE_CALLER.has(n) });
        found.push(...r.differences.map((x) => ({ ...x, what: `agent over MCP: ${x.what}` })));
        if (k.uri) found.push(...await resourcePair(carolMcp, k.uri, ids));
        const open = found.filter((d) => !k.designed?.some((x) => x.what.test(d.what)));
        console.log(`    ${ops.length} operations by three strangers, ${r.asked} tool questions, ${open.length} differences, ${found.length - open.length} by design`);
        assert(open.length === 0, told(open));
        for (const x of k.designed ?? []) assert(found.some((d) => x.what.test(d.what)), `nothing differs any more for ${x.what}: take the exception away`);
    });
}

/** The designed uses beside the pairs. Left out when STRANGER_KINDS names kinds, because they use what every kind made. */
async function whatGoesOn(): Promise<void> {
    console.log('\n--- What must go on answering as it did');

    await test('An app behind a code: the address gives a browser the code page, the code gives the app, and an API caller learns nothing', async () => {
        const at = `/v1/apps/${alice.name}/closed-${S}.html`;
        const browser = await fetch(`${BASE}${at}`, { headers: { Accept: 'text/html' } });
        const html = await browser.text();
        assert(browser.status === 403 && /name="code"|access code/i.test(html), `the code page: ${browser.status} ${html.slice(0, 200)}`);
        const wrong = await get(`${at}?code=nope`, bob.token);
        assert(wrong.status === 404 && wrong.body.error?.code === 'NOT_FOUND', `a wrong code over the API: ${show(wrong)}`);
        const right = await fetch(`${BASE}${at}?code=sekret99`, { headers: bearer(carol.token) });
        assert(right.status === 200 && (await right.text()).includes('closed content'), `the right code: ${right.status}`);
        const own = await get(`${at}/versions`, alice.token);
        assert(own.status === 200 && own.body.data.total === 1, `the owner's versions: ${show(own)}`);
        for (const [who, token] of [['bob', bob.token], ['carol', carol.token], ['nobody', undefined]] as const) {
            const list = await get(`/v1/apps?limit=200&q=closed-${S}`, token);
            assert(list.status === 200 && !JSON.stringify(list.body.data).includes(`closed-${S}`), `${who} finds it in the list`);
        }
        // A listed app is named by its owner's own choice, so its refusal still says what it needs.
        await post(`/v1/apps/closed-${S}.html`, alice.token, { listing: 'listed' }, 'PATCH');
        const listed = await get(at, bob.token);
        assert(listed.status === 403 && listed.body.error?.code === 'ACCESS_DENIED', `a listed one says what it needs: ${show(listed)}`);
        assert((await get(`${at}/versions`, bob.token)).status === 200, 'a listed one gives its versions');
    });

    await test('A room: its id is the invitation, so whoever holds it reads it, and no list gives it', async () => {
        const id = (await post('/v1/realtime/rooms', alice.token, { app_type: `st${S}`, name: 'closed', is_public: false })).id as string;
        for (const [who, token] of [['bob', bob.token], ['carol', carol.token], ['nobody', undefined]] as const) {
            const held = await get(`/v1/realtime/rooms/${id}`, token);
            assert(held.status === 200 && held.body.data?.is_public === false, `${who} with the link: ${show(held)}`);
            const list = await get(`/v1/realtime/rooms?app_type=st${S}`, token);
            assert(list.status === 200 && !JSON.stringify(list.body.data).includes(id), `${who} finds it in the list: ${show(list)}`);
        }
        assert((await get(`/v1/realtime/rooms/${randomUUID()}`, bob.token)).status === 404, 'a made-up room');
        assert((await send(`/v1/realtime/rooms/${id}`, bob.token, undefined, 'DELETE')).status === 403, 'only its maker ends it');
        assert((await get(`/v1/realtime/rooms/${id}`, bob.token)).status === 200, 'and it is still there');
    });

    await test('A private organism: an invited person sees it, a member reads why an act is refused, two strangers meet nothing', async () => {
        const id = await makeOrganism(`Team ${S}`, CLOSED);
        const at = `/v1/organisms/${id}`;
        await post(`${at}/invitations`, alice.token, { invitee: dave.name });
        const names = async (token: string) => (await get('/v1/organisms/invitations/mine', token)).body.data.invitations.map((i: any) => i.organism.name);
        assert((await names(dave.token)).join() === `Team ${S}`, 'the invited person reads the invitation with its name');
        assert((await names(bob.token)).length === 0 && (await names(carolAgent.token)).length === 0, 'and nobody else does');
        await post(`${at}/invitations/accept`, dave.token, {});
        const member = await send(at, dave.token, { name: 'Mine now' }, 'PUT');
        assert(member.status === 403, `a member without the right reads why: ${show(member)}`);
        for (const [who, token] of [['bob', bob.token], ['carol', carolAgent.token]] as const) {
            const r = await send(at, token, { name: 'Mine now' }, 'PUT');
            assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `${who}: ${show(r)}`);
        }
        assert((await get(at, dave.token)).body.data.organism.name === `Team ${S}`, 'nobody changed it');
        // The operator knows it is there: the refusal is the organism's own, and shows no content.
        const { ws } = await post(`${at}/workspaces`, alice.token, { name: 'Closed work' });
        for (const part of ['workspace', 'workspace/index', 'workspace/overview']) {
            const seen = await get(`${at}/${part}?ws=${ws}`, operator.token);
            assert(seen.status === 403 && seen.body.error?.code === 'ACCESS_DENIED', `the operator at ${part}: ${show(seen)}`);
            assert((await get(`${at}/${part}?ws=${ws}`, bob.token)).status === 404, `bob at ${part}`);
        }
    });

    await test('A public organism shows itself, and says who may do what', async () => {
        for (const token of [bob.token, carolAgent.token]) {
            const seen = await get(`/v1/organisms/${publicOrg}`, token);
            assert(seen.status === 200 && seen.body.data.organism?.id === publicOrg, `a stranger reads it: ${show(seen)}`);
            const act = await send(`/v1/organisms/${publicOrg}`, token, { name: 'Mine now' }, 'PUT');
            assert(act.status === 403, `a stranger reads why they may not change it: ${show(act)}`);
        }
        assert((await get(`/v1/organisms/${publicOrg}`, alice.token)).body.data.organism.name === `Listed ${S}`, 'nobody changed it');
    });

    await test('The owner\'s own agent without the permission reads which one it needs', async () => {
        const id = await makeOrganism(`Own ${S}`, CLOSED);
        const narrow = await makeAgent(BASE, alice, ['memory:read', 'organism:read'], `stnarrow${S}`);
        const rest = await send(`/v1/organisms/${id}`, narrow.token, { name: 'x' }, 'PUT');
        assert(rest.status === 403 && rest.body.error?.code === 'SCOPE_DENIED' && JSON.stringify(rest.body.error).includes('organism:'), `its owner's organism: ${show(rest)}`);
        const board = await makeBoard(`Own board ${S}`, 'private');
        const write = await send(`/v1/boards/${board}/posts`, narrow.token, { title: 'x', body: 'x' });
        assert(write.status === 403 && JSON.stringify(write.body.error).includes('social:write'), `its owner's board: ${show(write)}`);
        assert((await get(`/v1/boards/${board}/posts`, alice.token)).body.data.posts.length === 0, 'nothing was posted');
    });

    await test('A public board names itself to two strangers and to a caller signed out', async () => {
        const id = await makeBoard(`Open board ${S}`, 'public');
        for (const token of [bob.token, carolAgent.token, undefined]) {
            const r = await get(`/v1/boards/${id}/posts`, token);
            assert(r.status === 200, `the posts of a public board: ${show(r)}`);
        }
        for (const token of [bob.token, carol.token]) {
            const act = await send(`/v1/boards/${id}`, token, undefined, 'DELETE');
            assert(act.status === 403, `a stranger reads that it is not theirs to delete: ${show(act)}`);
        }
        assert((await get(`/v1/boards/${id}/posts`, alice.token)).status === 200, 'the board is still there');
    });

    await test('An unlisted agent: hidden from a stranger, open to a contact, and with the switch off its address answers as before', async () => {
        const at = `/v1/agents/${encodeURIComponent(aliceAgent.gaii)}`;
        const card = `/v1/a2a/${alice.name}/${aliceAgent.name}/agent-card.json`;
        assert((await get(at, bob.token)).status === 404 && (await get(card)).status === 404, 'hidden from bob and from a caller signed out');
        assert((await get(at, alice.token)).status === 200, 'its owner reads it');
        // Saving it tells nothing and opens nothing, and its presence is that of an address nobody has.
        const saved = await send('/v1/contacts', bob.token, { contact_id: aliceAgent.gaii });
        assert(saved.status === 404 && (await get(at, bob.token)).status === 404, `bob saves it: ${show(saved)}`);
        assert((await get('/v1/contacts', bob.token)).body.data.contacts.every((c: any) => c.contact_id !== aliceAgent.gaii), 'and it is not in his book');
        const near = (await get(`/v1/presence/${encodeURIComponent(aliceAgent.gaii)}`, bob.token)).body.data;
        assert(near.status === 'offline' && near.since === null, `its presence: ${JSON.stringify(near)}`);
        await post('/v1/contacts', alice.token, { contact_id: `${bob.name}@${nodeId}` });
        assert((await get(at, bob.token)).status === 200, 'a contact of the owner reads it');
        assert((await get(at, carolAgent.token)).status === 404, 'carol does not');
        // Off is the code default, which every node that ran before this version has.
        await setHidden(false);
        for (const token of [bob.token, carolAgent.token]) assert((await get(at, token)).status === 200, 'the address answers whoever has it');
        assert((await get(card)).status === 200, 'and so does its public card');
        const profile = await callTool(carolMcp, 'aimeat_agent_profile', { gaii: aliceAgent.gaii });
        assert(!profile.isError && profile.text.includes(aliceAgent.name), `the profile over MCP: ${profile.text.slice(0, 200)}`);
    });
}
if (!only) await whatGoesOn();

finish();
