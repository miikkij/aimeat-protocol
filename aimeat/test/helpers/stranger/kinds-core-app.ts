/**
 * @file test/helpers/stranger/kinds-core-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kind "app behind a code" of test/helpers/stranger/kinds-core.ts: an app with an access
 *   code that its owner keeps out of the lists, with something in every part of it. It has
 *   a draft, a plan, a data map, content in its own space, a tool, products, a skill, an agent tied to it,
 *   feedback, a member, an offer to another owner and a request to an organism.
 *
 *   TWO ADDRESSES. Most routes take `owner/filename`; the space, the transfer, the organism and the roles
 *   take the app's own id (`app_` and a UUID), which the page of the app carries.
 *
 *   dave is the person the offer is for, and the organism the request is to is his. He asks nothing here.
 * @structure makeClosedApp · appFill · appArgs · appKinds
 * @usage import { appKinds } from './kinds-core-app.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3): out of kinds-core.ts, and the app has content.
 */
import { assert, BASE } from '../harness.js';
import type { Fill } from '../stranger-pairs.js';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

const page = (word: string) => Buffer.from(`<!DOCTYPE html><html><head><title>t</title></head><body>closed content ${word}</body></html>`).toString('base64');

/** An app id of the right form that no app has. */
const NO_APP_ID = 'app_01890a5d-ac96-774b-bcce-b302099a8057';
const TOOL = 'brief';
const PRODUCTS = [{ id: 'card', title: 'Card', amount: 5_000_000, currency: 'EUR' }];

const dataMap = (w: World) => ({
    spec: 'aimeat.datamap/2', what: w.word, usedFor: 'The stranger E2E.', form: 'static', arrangement: 'The app space.', machinery: [], leaves: [], held: [], elsewhere: [],
    space: {
        parts: [{ kind: 'files', prefix: 'art/', audience: 'members' }, { kind: 'keys', prefix: 'levels.', audience: 'members' }],
        rows: [{ name: 'notes', audience: 'builders', append: 'builders' }],
    },
});

async function makeClosedApp(w: World): Promise<string> {
    const file = `closed-${w.S}.html`;
    const alice = w.alice.token;
    const at = `/v1/apps/${w.alice.name}/${file}`;
    const app = { filename: file, content: page(w.word), mime_type: 'text/html', description: w.word };
    // It is open while dave writes his feedback, and closed from then on.
    await w.post('/v1/apps', alice, app);
    await w.post(`/v1/apps/${file}`, alice, { marks: { feedback: 'on' } }, 'PATCH');
    w.memo.set('appFeedback', (await w.post(`${at}/feedback`, w.dave.token, { text: w.word })).feedback.id);
    await w.post(`/v1/apps/${file}`, alice, { listing: 'unlisted', access_code: 'sekret99' }, 'PATCH');

    const html = await (await fetch(`${BASE}${at}?mode=inline`, { headers: { Authorization: `Bearer ${alice}` } })).text();
    const appId = /"stable_id":\s*"(app_[0-9a-f-]+)"/.exec(html)?.[1] ?? '';
    assert(appId !== '', 'the page of the app carries its id');
    w.memo.set('appId', appId);

    await w.post(`/v1/datamap/apps/${w.alice.name}/${file}`, alice, dataMap(w), 'PUT');
    const space = `/v1/apps/${appId}/space`;
    await w.post(`${space}/keys/levels.one`, alice, { value: { a: w.word } }, 'PUT');
    await w.post(`${space}/files`, alice, { path: 'art/one.txt', content: w.word });
    w.memo.set('appRow', (await w.post(`${space}/rows/notes`, alice, { rows: [{ row_id: 'n1', body: { msg: w.word } }] })).rows?.[0]?.row_id ?? 'n1');

    await w.post(`${at}/structure`, alice, { name: 'Plan', purpose: w.word }, 'PUT');
    await w.post(`${at}/draft`, alice, { content: page(`${w.word} draft`) }, 'PUT');
    // Private: a manifest that the owner publishes as public is hers to publish, and answers anyone.
    await w.post('/v1/memory', alice, {
        key: `apps.${file}.tools`, visibility: 'private',
        value: { version: 1, tools: [{ name: TOOL, description: w.word, inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, outputSchema: { type: 'object' } }] },
    });
    // The people of an app without an account are the operator's to allow; then the owner opens her app to them.
    await w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'consent.party_self_registration', value: 'on' }] }, 'PUT');
    await w.post(`${at}/parties/registration`, alice, { open: true }, 'PUT');
    await w.post(`${at}/products`, alice, { products: PRODUCTS }, 'PUT');
    await w.post('/v1/skills', alice, {
        skill_md: `---\nname: closed-app-skill-${w.S}\ndescription: How the app is used, ${w.word}.\nmetadata:\n  binding: "app:${w.alice.name}/${file}"\n---\n\n# How\n\nSteps.\n`,
        visibility: 'owner',
    });
    await w.post(`/v1/datamap/apps/${w.alice.name}/${file}/agents/${w.aliceAgent.name}`, alice, { made_for: true }, 'PUT');
    await w.post(`${at}/members`, alice, { account: w.dave.name, role: 'member' });

    // dave is offered the app, and his organism is asked to take it: both wait for his answer.
    const org = (await w.post('/v1/organisms', w.dave.token, { name: `Takers ${w.S}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' })).organism.id as string;
    await w.post(`/v1/organisms/${org}/members`, w.dave.token, { ghii: w.alice.name });
    w.memo.set('takers', org);
    await w.post(`/v1/apps/${appId}/organism`, alice, { organism_id: org });
    await w.post(`/v1/apps/${appId}/transfer`, alice, { to: w.dave.name });
    return file;
}

const stableId = (w: World, file: string): string => (file.startsWith('closed-') ? w.memo.get('appId') ?? NO_APP_ID : NO_APP_ID);

/** What an operation on an app is asked with, when the schema's own sample is refused before the app is looked up. */
function appFill(w: World, id: string): Record<string, Fill> {
    const app = '/v1/apps/{owner}/{filename}';
    const space = '/v1/apps/{appId}/space';
    const key = { params: { key: 'levels.one' } };
    const file = { params: { path: 'art/one.txt' } };
    const feedback = { params: { id: w.memo.get('appFeedback') ?? 'none' } };
    return {
        'PUT /v1/datamap/apps/{owner}/{filename}': { body: dataMap(w) },
        'PUT /v1/datamap/apps/{owner}/{filename}/agents/{agent}': { params: { agent: w.aliceAgent.name }, body: { made_for: true } },
        'DELETE /v1/datamap/apps/{owner}/{filename}/agents/{agent}': { params: { agent: w.aliceAgent.name } },
        [`POST ${app}/webmcp/tools/{tool}`]: { params: { tool: TOOL }, body: { input: { q: 'x' } } },
        [`GET ${space}/keys/{key}`]: key,
        [`PUT ${space}/keys/{key}`]: { ...key, body: { value: { a: 'two' } } },
        [`DELETE ${space}/keys/{key}`]: key,
        [`POST ${space}/files`]: { body: { path: 'art/two.txt', content: 'two' } },
        [`GET ${space}/files/{path}`]: file,
        [`PUT ${space}/files/{path}`]: { params: { path: 'art/three.json' }, body: { a: 3 } },
        [`DELETE ${space}/files/{path}`]: file,
        [`POST ${space}/upload-url`]: { body: { path: 'art/four.txt', mime_type: 'text/plain' } },
        [`GET ${space}/rows/{space}`]: { params: { space: 'notes' } },
        [`POST ${space}/rows/{space}`]: { params: { space: 'notes' }, body: { rows: [{ body: { msg: 'two' } }] } },
        [`DELETE ${space}/rows/{space}/{rowId}`]: { params: { space: 'notes', rowId: w.memo.get('appRow') ?? 'n1' } },
        'POST /v1/apps/{appId}/transfer': { body: { to: w.dave.name } },
        'POST /v1/apps/{appId}/organism': { body: { organism_id: w.memo.get('takers') ?? 'none' } },
        'PUT /v1/apps/{appId}/organism/builders': { body: { group: 'builders' } },
        [`POST ${app}/domains`]: { body: { domain: `closed-${w.S}.example.org` } },
        [`POST ${app}/feedback`]: { body: { text: 'A word.' } },
        [`PATCH ${app}/feedback/{id}`]: { ...feedback, body: { status: 'read' } },
        [`POST ${app}/feedback/{id}/roadmap`]: feedback,
        [`DELETE ${app}/feedback/{id}`]: feedback,
        [`GET ${app}/legal/{kind}`]: { params: { kind: 'accessibility' } },
        [`PUT ${app}/products`]: { body: { products: PRODUCTS } },
        // Without the revision the owner's own write for a made-up name starts a plan for an app to come.
        [`PUT ${app}/structure`]: { body: { name: 'Plan', purpose: 'Another.', expected_revision: 1 } },
        [`POST ${app}/membership/guest`]: { body: { role: 'member', email: 'someone@example.com', return_url: 'https://closed.example.org/' } },
        [`POST ${app}/purchases`]: { body: { product: 'card', return_url: 'https://closed.example.org/' } },
        // The owner may start a draft under any name, so each draft says whose it is, and the words replaced are in one of them.
        [`PUT ${app}/draft`]: { body: { content: page(id) } },
        [`POST ${app}/draft/write`]: { body: { content: '<p>the tail</p>', mode: 'append' } },
        [`POST ${app}/draft/replace`]: { body: { old_string: `closed-${w.S}`, new_string: 'another' } },
    };
}

const OWN_ID_TOOLS = /aimeat_app_(space_|transfer|organism|msc_roles)/;

/** What a tool that takes an app is asked with. */
function appArgs(w: World, props: Record<string, any>, id: string, tool: string): Record<string, unknown> | null {
    const ref = `${w.alice.name}/${id}`;
    if (OWN_ID_TOOLS.test(tool)) {
        const more: Record<string, unknown> = { key: 'levels.one', value: 'x', space: 'notes', row_id: 'n1', rows: [{ body: { msg: 'x' } }], organism_id: w.memo.get('takers') ?? 'none', to: w.dave.name };
        return { app_id: stableId(w, id), ...Object.fromEntries(Object.entries(more).filter(([k]) => k in props)) };
    }
    if ('filename' in props && 'owner' in props) return { filename: id, owner: w.alice.name };
    if (tool === 'aimeat_app_tool_invoke') return { owner: w.alice.name, app: id, tool: TOOL, input: { q: 'x' } };
    return pick(props, ref, ['app', 'app_id', 'target', 'binding', 'app_ref']);
}

const appKind: Kind[] = [
    {
        name: 'app behind a code',
        make: async (w) => {
            const real = await makeClosedApp(w);
            return { real, made: `nosuch-${w.S}.html`, also: [`closed-${w.S}`, `nosuch-${w.S}`, stableId(w, real), NO_APP_ID] };
        },
        under: (p) => /^\/v1\/(apps|datamap\/apps)\/\{(owner|appId)\}/.test(p),
        params: (w, id) => ({ owner: w.alice.name, filename: id, appId: stableId(w, id) }),
        fill: appFill,
        args: appArgs,
        read: (w, id) => `/v1/apps/${w.alice.name}/${id}/versions`,
        blind: [
            { what: /^GET \S+\/webmcp$/, why: 'It describes an app that anyone may open; one behind a code answers its owner as a missing one too.' },
            { what: /^POST \S+\/webmcp\/tools\/\{tool\}$/, why: 'It runs a tool from the list the owner published as public, and this app\'s list is private, so it answers its owner as no list too.' },
            { what: /\/(parties\/(me|signout)|party-data(-shared)?\/\{key\})$/, why: 'It is asked with the session of a person without an account; every account\'s own credential gets one 401 before the app is read.' },
            { what: /^POST \S+\/transfer\/(accept|decline)$/, why: 'The person the app is offered to answers the offer, and the owner of the app is told there is no offer to her.' },
            { what: /^(POST|PATCH|DELETE) \S+\/domains\b/, why: 'An own domain is looked up in the DNS, an outside service, and this node has none set up, so there is no domain to name.' },
            { what: /^(POST|DELETE) \S+\/internet-opening$/, why: 'This node shows its content to anyone, so no app of it is opened to the internet, and every app gets that one answer.' },
        ],
        designed: [
            {
                what: /^signed out: GET \/v1\/apps\/\{appId\}\/space\//,
                why: 'services/app-space/access.ts: "a caller without a session gets 401 AUTH_REQUIRED: the app\'s own page reads its space without one for a visitor who gave the code".',
            },
            {
                what: /\/(open|access-request|config|ui|legal|icon|membership|products|purchases|parties|members)\b|: GET \S+\/screenshot$/,
                why: 'The address is the key of an app that its owner keeps out of the lists, and a browser at it gets the code page. '
                    + 'The app\'s own page calls these routes for a visitor who gave the code, and the calls carry nothing that says so.',
            },
            { what: /\/(dev-grants|sale-check|compliance)\b/, why: 'They ask the roster\'s one rule (services/app-rights/roster-context.ts), which the app\'s own page reads.' },
            {
                what: /aimeat_app_manage (config_get|members|member_plan_get|products_get|compliance|member_audit|member_me|member_request)$/,
                why: 'The same roster and settings services over MCP: a person who got the address asks for membership through their own AI.',
            },
        ],
    },
];

/** The same app named without `.html`: only a name that an app has is resolved, and no refusal may show that. */
export const appKinds: Kind[] = [...appKind, {
    ...appKind[0]!,
    name: 'app behind a code, by its short name',
    make: async (w) => ({ real: `closed-${w.S}`, made: `nosuch-${w.S}`, also: [w.memo.get('appId') ?? NO_APP_ID, NO_APP_ID] }),
    // The sign-in of a guest has a limit of a few an hour, which the kind before this one needs.
    under: (p) => /^\/v1\/(apps|datamap\/apps)\/\{owner\}\/\{filename\}/.test(p) && !p.includes('/membership/guest'),
    blind: [...appKind[0]!.blind!, { what: /^(POST|PUT|PATCH|DELETE) /, why: 'The writes spend the app when the kind before this one asks them by its full name.' }],
    designed: appKind[0]!.designed!.filter(d => !d.what.source.includes('appId')),
}];
