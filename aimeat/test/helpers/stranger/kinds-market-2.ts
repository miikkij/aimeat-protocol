/**
 * @file test/helpers/stranger/kinds-market-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The second half of area "market": packages in the gallery and installed ones, sales
 *   receipts, an app only its owner opens, extensions with what their owner keeps beside the public page,
 *   and the ids whose tools are in this area (a chat instance, a publication, a catalogue action).
 * @structure packageKinds
 * @usage joined to marketKinds in kinds-market.ts
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { makeAgent } from '../mcp-session.js';
import { assert, BASE } from '../harness.js';
import { ON_CLI } from '../surface.js';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

const page = (word: string) => Buffer.from(`<!DOCTYPE html><html><head><title>t</title></head><body>closed content ${word}</body></html>`).toString('base64');
const memoryPart = (w: World, key: string) => ({ id: 'seed', type: 'memory', label: 'Seed', dependencies: [],
    content: JSON.stringify({ entries: [{ key: `${key}.${w.S}`, value: { note: w.word }, visibility: 'private' }] }) });

/** A private package of alice's with one version published, and its group id. */
async function makePackage(w: World, name: string): Promise<string> {
    const p = await w.post('/v1/packages', w.alice.token, { name: `${name}-${w.S}`, description: w.word, category: 'utility', visibility: 'private', status: 'published', components: [memoryPart(w, name)] });
    return p.packageGroupId;
}
const install = (w: World, token: string, group: string) => w.post(`/v1/packages/${encodeURIComponent(group)}/install`, token, { label: `Closed ${w.word}` });
const listing = (w: World, group: string) => ({ packageGroupId: group, title: `Closed listing ${w.word}`, description: `Waits for review ${w.word}`, category: 'utility', tags: ['closed'] });

/** How alice closes an app: only she opens it, or it has a code and is in no listing. */
const CLOSED_BY = { owner: { open_to: 'owner' }, code: { access_code: 'sekret99', listing: 'unlisted' } } as const;
/** A published app of alice's that she then closes. Dave gave feedback on it while it was open. */
async function closedApp(w: World, filename: string, by: keyof typeof CLOSED_BY): Promise<void> {
    await w.post('/v1/apps', w.alice.token, { filename, content: page(w.word), mime_type: 'text/html', name: `Closed ${w.word}`, description: w.word, category: 'utility', toll_morsels: 1 });
    await w.post(`/v1/apps/${filename}`, w.alice.token, { marks: { feedback: 'on' } }, 'PATCH');
    await w.post(`/v1/apps/${w.alice.name}/${filename}/feedback`, w.dave.token, { text: `Closed remark ${w.word}` });
    await w.post(`/v1/apps/${filename}`, w.alice.token, CLOSED_BY[by], 'PATCH');
}

const manifest = (name: string, version = '1.0.0') => JSON.stringify({
    metadata: { name, version, description: 'Adds two numbers', author: 'e2e' },
    actions: [{ id: 'run', method: 'POST', path: '/run', script: 'run' }],
    config: { address: { default: 'none' } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    instances: { supported: true, configSchema: { type: 'object', properties: { place: { type: 'string' } } } },
});
const SCRIPTS = { run: 'export default async function (ctx, input) { return { sum: 2 }; }' };
/** An active extension of alice's, and the name the node gives it. */
async function makeExtension(w: World, name: string): Promise<string> {
    const made = await w.post('/v1/extensions', w.alice.token, { manifest: manifest(name), scripts: SCRIPTS });
    const full: string = made.extension.name;
    await w.post(`/v1/extensions/${encodeURIComponent(full)}/activate`, w.alice.token, {});
    return full;
}
const PUBLIC_PAGE = 'openapi.yaml, GET /v1/extensions/{name}: "No authentication required (Tier 0)." An extension has a public page';
const PUBLIC_INSTANCE = 'routes/extensions/instances.ts: "The instance\'s EXISTENCE is not private: an instance id is a public address." Its config stays private';
const extensionTool = (tool: string) => tool.startsWith('aimeat_extension_') && tool !== 'aimeat_extension_install';

const REDIRECT = 'the answer is a redirect to /v1/apps/{owner}/{filename}, built from the caller\'s own name with no lookup; the target is asked in kinds-core.ts';
/** A guide for alice's app `file`, bound to it. */
const boundSkill = (w: World, file: string, name: string) => `---\nname: ${name}-${w.S}\ndescription: How to use the closed app of the stranger E2E.\nmetadata:\n  binding: "app:${w.alice.name}/${file}"\n---\n\n# Guide\n\nSteps.\n`;
const GUIDE_IS_PUBLIC = 'the guide has a level of its own, and boundSkillLevel (services/skill/publish-gate.ts) made it public: "it is the app\'s operating guide and is written for the app\'s users". The library lists it with its binding';
/** The questions that name an app alice closed.`ext` is what the name is asked with after `prefix-S`. */
function closedAppKind(name: string, prefix: string, ext: string, by: keyof typeof CLOSED_BY): Kind {
    const fromApp = (w: World, id: string, own: string) => ({
        id: own, title: 'From an app', description: 'A starting point', derived_from: { owner: w.alice.name, filename: id }, tier: 'T1',
        reuse_notes: 'Keep the page and change the words.', model: 'claude-opus-5-6',
    });
    return {
        name,
        make: async (w) => {
            const filename = `${prefix}-${w.S}.html`;
            await closedApp(w, filename, by);
            await w.post('/v1/skills', w.alice.token, { skill_md: boundSkill(w, filename, `guide-${prefix}`) });
            return { real: `${prefix}-${w.S}${ext}`, made: `nosuch-${prefix}-${w.S}${ext}`, also: ext ? [`${prefix}-${w.S}`, `nosuch-${prefix}-${w.S}`] : [] };
        },
        under: (p, method) => /^\/v1\/(app-store\/(purchase|license-check)|apps\/(cost|feedback|visitors|visitors\/measurement|me\/\{filename\}.*|\{filename\})|cultivar\/apps\/\{owner\}\/\{app\}|dependencies)$/.test(p)
            || p === '/v1/skills' || (['/v1/appdev/templates', '/v1/packages/compose-set'].includes(p) && method === 'post'),
        params: (w, id) => ({ filename: id, owner: w.alice.name, app: id }),
        query: (w, id) => ({ app: `${w.alice.name}/${id}`, app_id: `${w.alice.name}/${id}`, app_filename: id, app_owner: w.alice.name }),
        fill: (w, id) => ({
            'GET /v1/apps/feedback': { query: { app: id } }, 'GET /v1/skills': { query: { binding: `app:${w.alice.name}/${id}` } },
            'POST /v1/skills': { body: { skill_md: boundSkill(w, id, `from-${prefix}`) } },
            'POST /v1/app-store/purchase': { body: { app_filename: id, app_owner: w.alice.name } },
            'PUT /v1/apps/visitors/measurement': { body: { app_id: `${w.alice.name}/${id}`, on: true } },
            'PATCH /v1/apps/{filename}': { body: { description: 'Another description' } },
            'POST /v1/packages/compose-set': { body: { name: `set-${w.S}`, apps: [id], dry_run: true } },
            'POST /v1/appdev/templates': { body: fromApp(w, id, `from-${w.S}`) },
        }),
        args: (w, props, id, tool) => {
            if (tool === 'aimeat_app_template_propose') return fromApp(w, id, `from-mcp-${w.S}`);
            if (tool === 'aimeat_app_list') return { search: id };
            if (tool === 'aimeat_cultivar_copies') return { app: id, owner: w.alice.name };
            if (tool === 'aimeat_package_compose') return { name: `pack-${w.S}`, apps: [id], visibility: 'private' };
            return /^aimeat_designbook_(keep|adopt)$/.test(tool) ? pick(props, id, ['filename']) : null;
        },
        read: (w) => `/v1/apps/${w.alice.name}/${prefix}-${w.S}.html/legal`,
        designed: by === 'code' ? [{ what: /: GET \/v1\/skills$/, why: GUIDE_IS_PUBLIC }] : [],
        blind: [
            { what: /^GET \/v1\/apps\/me\/\{filename\}\/legal$/, why: REDIRECT },
            { what: /^GET \/v1\/apps\/me\/\{filename\}\/audit$/, why: REDIRECT },
            { what: /^POST \/v1\/apps\/me\/\{filename\}\/audit\/archive$/, why: REDIRECT },
            ...(ext ? [
                { what: /^GET \/v1\/app-store\/license-check$/, why: 'the answer is whether the caller holds a licence, and nobody buys one for an app of her own' },
                { what: /^GET \/v1\/apps\/cost$/, why: 'the answer holds the contracts the caller herself bought for the app, and alice has none' },
            ] : []),
        ],
    };
}

const NOT_LISTED = 'the catalogue holds what is for others to take, and a private package that is not for sale is in it for nobody, its owner included';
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
        errand: { label: { en: Errand }, values: [shopping] }
`;

/** Routes of the gallery only an operator is answered on: security/stranger-questions/market.json. */
const GALLERY_OPERATOR = /^\/v1\/templates\/\{id\}\/(review|approve|reject|suspend|relist|featured)$/;

export const packageKinds: Kind[] = [
    {
        name: 'gallery listing that waits for review',
        make: async (w) => {
            const real: string = (await w.post('/v1/templates', w.alice.token, listing(w, await makePackage(w, 'closed-list')))).listing.id;
            await w.post(`/v1/templates/${real}/review`, w.alice.token, { rating: 5, comment: `Closed review ${w.word}` });
            await w.post(`/v1/templates/${real}/discussion`, w.alice.token, { message: `Closed remark ${w.word}` });
            return { real, made: randomUUID() };
        },
        under: (p, method) => p.startsWith('/v1/templates/{id}') && (!GALLERY_OPERATOR.test(p) || (p.endsWith('/review') && method === 'post')),
        params: (_w, id) => ({ id }),
        fill: () => ({
            'PATCH /v1/templates/{id}': { body: { title: 'Another title' } }, 'POST /v1/templates/{id}/review': { body: { rating: 4, comment: 'Fine.' } },
            'POST /v1/templates/{id}/discussion': { body: { content: 'A question.', message: 'A question.' } },
        }),
        args: () => null, read: (_w, id) => `/v1/templates/${id}`,
    },
    {
        name: 'package proposed for the gallery',
        make: async (w) => {
            const real = await makePackage(w, 'closed-prop');
            return { real, made: real.replace('closed-prop', 'nosuch-prop'), also: [`closed-prop-${w.S}`, `nosuch-prop-${w.S}`] };
        },
        under: (p, method) => (p === '/v1/templates' && method === 'post') || p.startsWith('/v1/package-catalogue') || p === '/v1/package-sales/offer',
        params: () => ({}), query: (w, id) => ({ group_id: id, n: '0', repository: w.nodeId }), body: (w, id) => listing(w, id),
        fill: (_w, id) => ({
            'POST /v1/package-catalogue/buy': { body: { group_id: id } }, 'POST /v1/package-catalogue/auto-renew': { body: { group_id: id, auto_renew: false } },
            'POST /v1/package-catalogue/buy/complete': { body: { group_id: id, purchase: 'x' } },
        }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_package_list' ? { search: id.split('::')[0] } : null), read: (_w, id) => `/v1/packages/${encodeURIComponent(id)}`,
        blind: [
            { what: /^GET \/v1\/package-catalogue$/, why: NOT_LISTED }, { what: /^GET \/v1\/package-catalogue\/picture$/, why: NOT_LISTED },
            { what: /^GET \/v1\/package-sales\/offer$/, why: NOT_LISTED }, { what: /^POST \/v1\/package-catalogue\/buy$/, why: NOT_LISTED },
            { what: /^POST \/v1\/package-catalogue\/buy\/complete$/, why: NOT_LISTED }, { what: /^POST \/v1\/package-catalogue\/auto-renew$/, why: NOT_LISTED },
        ],
    },
    {
        // The name of a cortex is an address of the whole node, so an install under a held name goes to its own place.
        name: 'cortex put under a name another account holds',
        make: async (w) => {
            // The tool asks with names of its own: the routes before it give the free name to whoever is first.
            for (const name of [`held-cx-${w.S}`, `tool-held-cx-${w.S}`]) await w.post('/v1/cortex', w.alice.token, { manifest: cortexManifest(name, w.word) });
            return { real: `held-cx-${w.S}`, made: `free-cx-${w.S}` };
        },
        under: (p, method) => p === '/v1/cortex' && method === 'post', params: () => ({}), body: (_w, id) => ({ manifest: cortexManifest(id, 'x') }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_cortex_install' ? { manifest: cortexManifest(`tool-${id}`, 'x') } : null),
        read: (_w, id) => `/v1/cortex/${id}`,
        designed: [
            { what: /: (POST \/v1\/cortex|aimeat_cortex_install)$/, why: 'ownNameNotice in services/component/address.ts: Stored as "<owner>/<name>", because the plain name is not free for your account. It does not say whose the name is' },
        ],
    },
    {
        // Apart from closedAppKind: alice's own publish makes the made-up name hers, and the writes after it would find it.
        name: 'app published in the name of its owner',
        make: async (w) => {
            await closedApp(w, `closed-pub-app-${w.S}.html`, 'owner');
            return { real: `closed-pub-app-${w.S}.html`, made: `nosuch-pub-app-${w.S}.html` };
        },
        under: (p, method) => p === '/v1/apps' && method === 'post', params: () => ({}),
        body: (w, id) => ({ owner: w.alice.name, filename: id, content: page('x'), mime_type: 'text/html', name: 'Another', description: 'Another' }),
        args: () => null, read: (w, id) => `/v1/apps/${w.alice.name}/${id}/legal`,
    },
    {
        // The published one is asked in kinds-core.ts. A draft is asked by its version, which finds it before its status is read.
        name: 'draft of a private package',
        make: async (w) => {
            const p = await w.post('/v1/packages', w.alice.token, { name: `closed-draft-${w.S}`, description: w.word, category: 'utility', visibility: 'private', status: 'draft', components: [memoryPart(w, 'closed-draft')] });
            const real: string = p.packageGroupId;
            assert(typeof p.version === 'string', `the draft has a version: ${JSON.stringify(p).slice(0, 300)}`);
            w.memo.set('draftVersion', p.version);
            return { real, made: real.replace('closed-draft', 'nosuch-draft'), also: [`closed-draft-${w.S}`, `nosuch-draft-${w.S}`] };
        },
        under: (p) => p === '/v1/packages/{groupId}/install', params: (_w, id) => ({ groupId: id }), body: (w) => ({ version: w.memo.get('draftVersion') ?? 'x' }),
        args: (w, props, id, tool) => (tool === 'aimeat_package_install' ? { ...pick(props, id, ['group_id']), version: w.memo.get('draftVersion') ?? 'x' } : null),
        read: (w, id) => `/v1/packages/${encodeURIComponent(id)}/versions/${w.memo.get('draftVersion') ?? 'x'}`,
    },
    {
        name: 'installed package',
        make: async (w) => {
            const r = await install(w, w.alice.token, await makePackage(w, 'closed-inst'));
            const id: string = r.instance?.id ?? r.instanceId ?? r.id;
            assert(!!id, `the install answers its id: ${JSON.stringify(r).slice(0, 300)}`);
            return { real: id, made: randomUUID() };
        },
        under: (p) => p.startsWith('/v1/instances/{id}'), params: (_w, id) => ({ id }),
        fill: () => ({
            'PATCH /v1/instances/{id}': { body: { label: 'Another label' } }, 'POST /v1/instances/{id}/migration-prompt': { body: { components: ['seed'] } },
            'POST /v1/instances/{id}/apply-migration': { body: { targetVersion: '1.0.0', components: [{ componentId: 'seed', action: 'skip' }] } },
            'POST /v1/instances/{id}/update': { body: { dry_run: true } },
        }),
        args: (_w, props, id, tool) => (/^aimeat_package_(update|fork|instance_set|check_updates)$/.test(tool) ? pick(props, id, ['instance_id']) : null),
        read: (_w, id) => `/v1/instances/${id}`,
        designed: [{ what: /^(person|agent): (GET \/v1\/instances\/\{id\}(\/status)?|POST \/v1\/instances\/\{id\}\/migration-prompt)$/, why: 'OPEN, not by design: another change holds the file. The reason is in Platform Development Notes doc-my4m49ho92pg.' }],
    },
    {
        name: 'package install that waits for its owner',
        make: async (w) => {
            const agent = await makeAgent(BASE, w.alice, ['packages:write', 'memory:read']);
            const r = await install(w, agent.token, await makePackage(w, 'closed-req'));
            assert(typeof r.request_id === 'string', `the install became a request: ${JSON.stringify(r).slice(0, 300)}`);
            return { real: r.request_id, made: r.request_id.replace(/[0-9a-f]/g, (c: string) => ((parseInt(c, 16) + 5) % 16).toString(16)) };
        },
        under: (p) => p.startsWith('/v1/package-install-requests/{id}'), params: (_w, id) => ({ id }), body: () => ({ decision: 'decline' }),
        args: (_w, props, id, tool) => (tool === 'aimeat_package_install_requests' ? pick(props, id, ['request_id']) : null),
        read: (_w, id) => `/v1/package-install-requests/${id}`,
    },
    {
        name: 'receipt of an app sale', inPublic: true,
        make: async (w) => {
            const filename = `sold-${w.S}.html`;
            await w.post('/v1/apps', w.alice.token, { filename, content: page(w.word), mime_type: 'text/html', name: 'Sold', description: 'Sold here', category: 'utility', toll_morsels: 1, license_type: 'lifetime' });
            const real: string = (await w.post('/v1/app-store/purchase', w.dave.token, { app_filename: filename, app_owner: w.alice.name })).transaction_id;
            return { real, made: `${real.slice(0, -12)}${real.slice(-12).split('').reverse().join('')}` };
        },
        under: (p) => p === '/v1/app-store/purchases/{txId}', params: (_w, id) => ({ txId: id }),
        args: () => null, read: (_w, id) => `/v1/app-store/purchases/${id}`,
    },
    // The same questions with the app's whole file name and with the name people use, which the node resolves.
    closedAppKind('app only its owner opens', 'closed-own', '.html', 'owner'),
    closedAppKind('app only its owner opens by its short name', 'closed-short', '', 'owner'),
    // The skill of such an app is public when its publisher names no visibility, so alice is in the lists.
    { ...closedAppKind('app for sale behind a code', 'closed-coded', '.html', 'code'), inPublic: true },
    { ...closedAppKind('app for sale behind a code by its short name', 'closed-coded-short', '', 'code'), inPublic: true },
    {
        // The page of an extension is public by design, so its name is no secret. What its owner keeps
        // beside the page is asked by the kind after the next.
        name: 'extension by its public name', inPublic: true,
        make: async (w) => {
            const real = await makeExtension(w, `closed-ext-${w.S}`);
            return { real, made: real.replace('closed-ext', 'nosuch-ext'), also: [`closed-ext-${w.S}`, `nosuch-ext-${w.S}`] };
        },
        under: (p, method) => /^\/v1\/(extensions\/\{name\}(?!\/instances\/)|ext\/\{extName\}\/\{actionId\}$)/.test(p) && method !== 'put',
        params: (_w, id) => ({ name: id, extName: id, actionId: 'run' }),
        fill: () => ({
            'PATCH /v1/extensions/{name}/actions/{actionId}': { body: { scriptContent: SCRIPTS.run.replace('sum: 2', 'sum: 3') } }, 'PATCH /v1/extensions/{name}/unattended-reader': { body: { authority: 'installer' } },
            'PATCH /v1/extensions/{name}/config': { body: { config: { address: 'elsewhere' } } },'POST /v1/extensions/{name}/instances': { body: { id: 'second', config: { place: 'x' } } },
        }),
        args: (_w, props, id, tool) => (extensionTool(tool) ? { ...pick(props, id, ['name', 'extension_name', 'extension']), ...('action_id' in props ? { action_id: 'run', input: {} } : {}), ...('config' in props ? { config: { address: 'elsewhere' } } : {}) } : null),
        read: (_w, id) => `/v1/extensions/${encodeURIComponent(id)}`,
        designed: [
            { what: /: GET \/v1\/extensions\/\{name\}$/, why: PUBLIC_PAGE },
            { what: /: GET \/v1\/extensions\/\{name\}\/versions$/, why: `${PUBLIC_PAGE}; the versions are the ones the page lists` },
            { what: /: DELETE \/v1\/extensions\/\{name\}$/, why: `${PUBLIC_PAGE}; the refusal tells no more than the page` },
            { what: /: POST \/v1\/extensions\/\{name\}\/activate$/, why: `${PUBLIC_PAGE}; the refusal tells no more than the page` },
            { what: /: POST \/v1\/extensions\/\{name\}\/deactivate$/, why: `${PUBLIC_PAGE}; the refusal tells no more than the page` },
            { what: /: GET \/v1\/extensions\/\{name\}\/actions\/\{actionId\}$/, why: `${PUBLIC_PAGE}; the refusal holds no script and tells no more than the page` },
            { what: /: PATCH \/v1\/extensions\/\{name\}\/actions\/\{actionId\}$/, why: `${PUBLIC_PAGE}; the refusal tells no more than the page` },
            { what: /: GET \/v1\/extensions\/\{name\}\/instances$/, why: `${PUBLIC_PAGE}; the list holds the caller's own instances, none of another account's` },
            { what: /: POST \/v1\/extensions\/\{name\}\/instances$/, why: `${PUBLIC_PAGE}; the refusal tells no more than the page` },
            { what: /: POST \/v1\/ext\/\{extName\}\/\{actionId\}$/, why: 'an active extension runs for any caller; its page names each action' },
            { what: /: aimeat_extension_get$/, why: PUBLIC_PAGE },
            { what: /: aimeat_extension_invoke$/, why: 'an active extension runs for any caller; its page names each action' },
            // The CLI handler of this tool calls the DELETE route above; the node MCP tool answers both the same.
            ...(ON_CLI ? [{ what: /: aimeat_extension_delete$/, why: `${PUBLIC_PAGE}; the refusal tells no more than the page` }] : []),
        ],
    },
    {
        // A name another account holds is kept apart from the caller's own: the caller's goes to its own place.
        name: 'extension put under a name another account holds', inPublic: true,
        make: async (w) => {
            const real = await makeExtension(w, `held-ext-${w.S}`);
            await makeExtension(w, `tool-held-ext-${w.S}`); // the tool's own name, as in the cortex kind above
            return { real, made: real.replace('held-ext', 'free-ext'), also: [`held-ext-${w.S}`, `free-ext-${w.S}`] };
        },
        under: (p, method) => p === '/v1/extensions/{name}' && method === 'put', params: (_w, id) => ({ name: id }),
        body: (_w, id) => ({ manifest: manifest(id, '1.1.0'), scripts: SCRIPTS }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_extension_install' ? { manifest: manifest(`tool-${id}`, '1.1.0'), scripts: SCRIPTS } : null),
        read: (_w, id) => `/v1/extensions/${encodeURIComponent(id)}`,
        designed: [
            { what: /: (PUT \/v1\/extensions\/\{name\}|aimeat_extension_install)$/, why: 'ownNameNotice in services/component/address.ts: Stored as "<owner>/<name>", because the plain name is not free for your account. The name is a public address' },
        ],
    },
    {
        // Two extensions of alice's with the same public page. Only one has settings of hers.
        name: 'settings an owner gave an extension', inPublic: true,
        make: async (w) => {
            const real = await makeExtension(w, `set-ext-${w.S}`);
            const made = await makeExtension(w, `bare-ext-${w.S}`);
            await w.post(`/v1/extensions/${encodeURIComponent(real)}/config`, w.alice.token, { config: { address: `https://${w.word}.example.com` } }, 'PATCH');
            return { real, made, also: [`set-ext-${w.S}`, `bare-ext-${w.S}`] };
        },
        under: (p, method) => p === '/v1/extensions/{name}' && method === 'get', params: (_w, id) => ({ name: id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_extension_get' ? pick(props, id, ['name']) : null),
        read: (_w, id) => `/v1/extensions/${encodeURIComponent(id)}`,
    },
    {
        name: 'copy of an extension', inPublic: true,
        make: async (w) => {
            const ext = await makeExtension(w, `inst-ext-${w.S}`);
            w.memo.set('instanceOf', ext);
            await w.post(`/v1/extensions/${encodeURIComponent(ext)}/instances`, w.alice.token, { id: `closed-${w.S}`, config: { place: w.word } });
            return { real: `closed-${w.S}`, made: `nosuch-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/extensions/{name}/instances/{instanceId}') || p === '/v1/ext/{extName}/{instanceId}/{actionId}',
        params: (w, id) => { const name = w.memo.get('instanceOf') ?? 'x'; return { name, extName: name, instanceId: id, actionId: 'run' }; },
        body: () => ({ config: { place: 'elsewhere' } }),
        args: (w, props, id, tool) => ('instance_id' in props && extensionTool(tool) ? { ...pick(props, w.memo.get('instanceOf') ?? 'x', ['extension_name', 'name']), instance_id: id, action_id: 'run', input: {} } : null),
        read: (w, id) => `/v1/extensions/${encodeURIComponent(w.memo.get('instanceOf') ?? 'x')}/instances/${id}`,
        designed: [
            { what: /: POST \/v1\/ext\/\{extName\}\/\{instanceId\}\/\{actionId\}$/, why: PUBLIC_INSTANCE },
            { what: /: GET \/v1\/extensions\/\{name\}\/instances\/\{instanceId\}\/translations$/, why: PUBLIC_INSTANCE },
            { what: /: aimeat_extension_invoke$/, why: PUBLIC_INSTANCE },
        ],
    },
    {
        name: 'chat instance',
        make: async (w) => {
            const r = await w.post('/v1/chat-instances', w.alice.token, { platform: 'claude', app_name: `Closed ${w.word}` });
            const real: string = r.chat_instance.id;
            return { real, made: real.replace('Closed', 'Nosuch') };
        },
        under: (p) => p === '/v1/chat-instances/{id}', params: (_w, id) => ({ id }), uri: (_w, id) => `aimeat://instances/${encodeURIComponent(id)}`,
        args: (_w, props, id, tool) => (tool === 'aimeat_instance_status' ? pick(props, id, ['instance_id']) : null),
        read: (_w, id) => `/v1/chat-instances/${encodeURIComponent(id)}`,
    },
    {
        name: 'publication for partners',
        make: async (w) => {
            await w.post('/v1/publications', w.alice.token, { id: `closed-pub-${w.S}`, title: `Closed manual ${w.word}`, narrowing: true });
            return { real: `closed-pub-${w.S}`, made: `nosuch-pub-${w.S}` };
        },
        under: (p) => p === '/v1/publications/{id}' || p === '/v1/publications/{id}/feedback', params: (_w, id) => ({ id }), body: () => ({ title: 'Another title' }),
        args: (_w, props, id, tool) => (tool === 'aimeat_publication' ? { ...pick(props, id, ['id']), title: 'Another title' } : null),
        read: () => '/v1/publications',
        designed: [
            { what: /aimeat_publication post$/, why: 'the change is written to the caller\'s own publication of that id, made by the create action before it; its hash covers the time of the change (entryHash in services/federation/publications/store.ts)' },
        ],
    },
];
