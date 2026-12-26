/**
 * @file test/helpers/stranger/kinds-market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "market" that people make for others to use: capabilities, Design Book
 *   kits, Cultivar parts, evaluation sets, CSM services, calibration projects, app templates and learned
 *   pitfalls. The kinds of packages, extensions and sales are in kinds-market-2.ts and joined here.
 *   Asked by test/e2e-stranger-market.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/market.json when no kind asks it.
 * @structure makerKinds · marketKinds
 * @usage await askKinds(w, marketKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism } from './kinds-core.js';
import { packageKinds } from './kinds-market-2.js';
import type { World } from './world.js';

const capability = (id: string, word: string) => ({ id, name: `Closed ${word}`, summary: `Closed work ${word}`, visibility: 'owner', callable: false, usage: `Closed usage ${word}` });
const kit = (id: string, word: string) => ({
    id, kind: 'kit', title: `Closed look ${word}`, summary: `The look of one person, ${word}.`,
    body: { reach: 'own', look: 'editorial', genre: 'genre-pressdrop', tokens: { '--ak-accent': '#1d4ed8/#93c5fd', '--ak-radius': '2px' }, ornament: { set: 'art-deco', palette: 'look' } },
});
const PART_TEXT = 'function closedAdd(a, b) { return a + b; }';
const part = (name: string, word: string) => ({
    part: {
        name, job: `Adds two numbers, ${word}`, use: 'general', use_when: `Two numbers are added, ${word}`, not_when: 'The numbers are text',
        entry_points: ['closedAdd(a, b) gives the sum'], needs: ['nothing'], origin: { note: `A closed app, ${word}` },
    },
    text: PART_TEXT, run: false,
});
const evalCases = (word: string) => ({ repeats: 2, cases: [{ id: 'one', prompt: `Say ${word}`, expect: [{ kind: 'contains', value: word }] }] });
const skillMd = (name: string, word: string) => `---\nname: ${name}\ndescription: A skill used by the stranger E2E, ${word}.\n---\n\n# ${name}\n\nSteps.\n`;
const csmYaml = (name: string, word: string) => `csm: "1.0"\nservice:\n  name: ${name}\n  type: data\n  description: Rows about ${word}\ndata_schema:\n  required:\n    temperature: { type: number }\n`;
const appPage = (word: string) => Buffer.from(`<!DOCTYPE html><html><head><title>t</title></head><body>closed content ${word}</body></html>`).toString('base64');
const template = (id: string, w: World, filename: string) => ({
    id, title: `Closed template ${w.word}`, description: `A closed starting point, ${w.word}`, derived_from: { owner: w.alice.name, filename }, tier: 'T1',
    reuse_notes: `Keep the page and change the words, ${w.word}`, model: 'claude-opus-5-6',
});
const proof = (id: string) => ({ subject_type: 'app_template', subject_id: id, model: 'claude-opus-5-6', verdict: 'pass', evidence: 'Built in half the time.' });
const learned = (w: World, slug: string) => ({
    model: 'claude-opus-5-6', category: 'data', title: `Closed trap ${w.word}`, slug, symptom: `The page stays empty, ${w.word}`, resolution: `Wait for the event, ${w.word}`, share: false,
});

const makerKinds: Kind[] = [
    {
        name: 'capability',
        make: async (w) => {
            await w.post('/v1/capabilities', w.alice.token, capability(`closed-cap-${w.S}`, w.word));
            return { real: `closed-cap-${w.S}`, made: `nosuch-cap-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/capabilities/{id}'), params: (_w, id) => ({ id }), body: () => ({ summary: 'Another summary' }),
        fill: () => ({ 'POST /v1/capabilities/{id}/invoke': { body: { input: {} } }, 'POST /v1/capabilities/{id}/telemetry': { body: { duration_ms: 5, status: 'success' } } }),
        args: (_w, props, id, tool) => (tool.startsWith('aimeat_capabilities_') && tool !== 'aimeat_capabilities_create' ? pick(props, id, ['id', 'search']) : null),
        read: (_w, id) => `/v1/capabilities/${id}`,
    },
    {
        name: 'design book kit',
        make: async (w) => {
            await w.post('/v1/designbook', w.alice.token, kit(`closed-kit-${w.S}`, w.word));
            await w.post('/v1/designbook/kits/default', w.alice.token, { kit: `closed-kit-${w.S}` }, 'PUT');
            return { real: `closed-kit-${w.S}`, made: `nosuch-kit-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/designbook/{id}') || p === '/v1/designbook/kits/default', params: (_w, id) => ({ id }),
        body: (_w, id) => ({ kit: id, filename: 'some.html' }), fill: (_w, id) => ({ 'POST /v1/designbook/{id}/status': { body: { status: 'published' } }, 'PUT /v1/designbook/kits/default': { body: { kit: id } } }),
        args: (_w, props, id, tool) => (tool.startsWith('aimeat_designbook_') ? pick(props, id, tool.endsWith('_kit_default') ? ['kit', 'id'] : ['id', 'q']) : null),
        // Not GET /v1/designbook/{id}: its answer to the owner carries a new preview token each time, and the list counts its reads.
        read: () => '/v1/designbook/kits/in-force',
    },
    {
        name: 'cultivar part',
        make: async (w) => {
            await w.post('/v1/cultivar/parts', w.alice.token, part(`closed-part-${w.S}`, w.word));
            return { real: `closed-part-${w.S}`, made: `nosuch-part-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/cultivar/parts/{name}'), params: (_w, id) => ({ name: id }),
        fill: () => ({ 'POST /v1/cultivar/parts/{name}/status': { body: { status: 'offered' } }, 'POST /v1/cultivar/parts/{name}/try': { body: { text: PART_TEXT } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_cultivar_search' ? { situation: id, status: 'draft' } : /^aimeat_cultivar_(get|take|try|status)$/.test(tool) ? { ...pick(props, id, ['part']), ...('text' in props ? { text: PART_TEXT } : {}) } : null),
        read: (_w, id) => `/v1/cultivar/parts/${id}`,
    },
    {
        name: 'evaluation set',
        make: async (w) => {
            await w.post('/v1/skills', w.alice.token, { skill_md: skillMd(`closed-ev-${w.S}`, w.word) });
            const real = `user:${w.alice.name}/closed-ev-${w.S}`;
            await w.post(`/v1/evals/skill/${encodeURIComponent(real)}`, w.alice.token, evalCases(w.word), 'PUT');
            return { real, made: `user:${w.alice.name}/nosuch-ev-${w.S}`, also: [`closed-ev-${w.S}`, `nosuch-ev-${w.S}`] };
        },
        under: (p) => p.startsWith('/v1/evals/{kind}/{name}'), params: (_w, id) => ({ kind: 'skill', name: id }),
        fill: () => ({ 'PUT /v1/evals/{kind}/{name}': { body: evalCases('x') }, 'POST /v1/evals/{kind}/{name}/run': { body: { dry_run: true } } }),
        args: (_w, props, id, tool) => (tool.startsWith('aimeat_eval_') ? {
            ...pick(props, id, ['name']), kind: 'skill', ...('dry_run' in props ? { dry_run: true } : {}), ...('cases' in props ? { cases: evalCases('x').cases } : {}),
        } : null),
        read: (_w, id) => `/v1/evals/skill/${encodeURIComponent(id)}`,
    },
    {
        name: 'CSM service',
        make: async (w) => {
            const real = `${w.alice.name}.closed-csm-${w.S}`;
            await w.post('/v1/csm', w.alice.token, { yaml: csmYaml(real, w.word), visibility: 'private' });
            return { real, made: `${w.alice.name}.nosuch-csm-${w.S}`, also: [`closed-csm-${w.S}`, `nosuch-csm-${w.S}`] };
        },
        under: (p) => p.startsWith('/v1/csm/{name}'), params: (_w, id) => ({ name: id, version: '1' }),
        fill: (w, id) => ({ 'PUT /v1/csm/{name}': { body: { yaml: csmYaml(id, 'x') } }, 'PATCH /v1/csm/{name}': { body: { visibility: 'private' } } }),
        args: (w, props, id, tool) => (tool === 'aimeat_csm' ? { ...pick(props, id, ['name']), yaml: csmYaml(id, 'x'), visibility: 'private', version: 1 } : null),
        read: (_w, id) => `/v1/csm/${id}`,
    },
    {
        name: 'calibration project',
        make: async (w) => {
            const id: string = (await w.post('/v1/calibrator', w.alice.token, { name: `Closed calibration ${w.word}` })).project.projectId;
            await w.post(`/v1/calibrator/${id}/versions`, w.alice.token, { prompt: `Closed prompt ${w.word}`, targetOutput: w.word, changelog: w.word });
            const batch = await w.post(`/v1/calibrator/${id}/batches`, w.alice.token, { promptVersion: 1 });
            w.memo.set('batch', batch.batch?.batchId ?? batch.batchId);
            return { real: id, made: /^[0-9a-f-]{36}$/.test(id) ? randomUUID() : id.split('').reverse().join('') };
        },
        under: (p) => p.startsWith('/v1/calibrator/{id}'), params: (w, id) => ({ id, v: '1', batchId: w.memo.get('batch') ?? 'x' }),
        fill: () => ({
            'POST /v1/calibrator/{id}/versions': { body: { prompt: 'Another prompt', targetOutput: 'x', changelog: 'x' } }, 'POST /v1/calibrator/{id}/batches': { body: { promptVersion: 1 } },
        }),
        args: (w, props, id, tool) => (tool === 'aimeat_calibrator' ? { ...pick(props, id, ['project_id']), batch_id: w.memo.get('batch') ?? 'x', version: 1, prompt: 'Another prompt', target_output: 'x', changelog: 'x' } : null),
        read: (_w, id) => `/v1/calibrator/${id}/detail`,
    },
    {
        name: 'app template of one account',
        make: async (w) => {
            await w.post('/v1/apps', w.alice.token, { filename: `closed-src-${w.S}.html`, content: appPage(w.word), mime_type: 'text/html', name: `Closed ${w.word}`, description: w.word });
            await w.post('/v1/appdev/templates', w.alice.token, template(`closed-tpl-${w.S}`, w, `closed-src-${w.S}.html`));
            await w.post(`/v1/apps/closed-src-${w.S}.html`, w.alice.token, { open_to: 'owner' }, 'PATCH');
            return { real: `closed-tpl-${w.S}`, made: `nosuch-tpl-${w.S}` };
        },
        under: (p) => p.startsWith('/v1/appdev/templates/{id}') || p === '/v1/appdev/proofs', params: (_w, id) => ({ id }),
        fill: (_w, id) => ({ 'PATCH /v1/appdev/templates/{id}': { body: { recipe: null } }, 'POST /v1/appdev/proofs': { body: proof(id) } }),
        args: (_w, props, id, tool) => (/^aimeat_app_template_(get|delete)$/.test(tool) ? pick(props, id, ['id']) : tool === 'aimeat_appdev_proof_attach' ? proof(id) : null),
        read: (_w, id) => `/v1/appdev/templates/${id}`,
    },
    {
        name: 'learned pitfall',
        make: async (w) => {
            await w.post('/v1/appdev/pitfalls/learned', w.alice.token, learned(w, `closed-trap-${w.S}`));
            return { real: `closed-trap-${w.S}`, made: `nosuch-trap-${w.S}` };
        },
        under: (p, method) => p.startsWith('/v1/appdev/pitfalls/learned/{category}') || (p === '/v1/appdev/pitfalls/learned' && method === 'post'),
        params: (_w, id) => ({ category: 'data', slug: id }), body: () => ({ status: 'outdated' }),
        fill: (w, id) => ({ 'POST /v1/appdev/pitfalls/learned': { body: { ...learned(w, `other-trap-${w.S}`), title: 'Another trap', supersedes: `data/${id}` } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_appdev_pitfall_delete' ? { ...pick(props, id, ['slug']), category: 'data' } : null),
        read: (_w) => '/v1/appdev/pitfalls/learned',
    },
    {
        // One address for the whole node: who asks for one that is taken is told to pick another.
        name: 'id another account holds in a list of the whole node',
        make: async (w) => {
            const real = `held-id-${w.S}`;
            // The tools ask with names of their own: the routes before them take the free id.
            for (const id of [real, `tool-${real}`]) {
                await w.post('/v1/capabilities', w.alice.token, capability(id, w.word));
                await w.post('/v1/designbook', w.alice.token, kit(id, w.word));
                await w.post('/v1/cultivar/parts', w.alice.token, part(id, w.word));
            }
            return { real, made: `free-id-${w.S}` };
        },
        under: (p, method) => method === 'post' && ['/v1/capabilities', '/v1/designbook', '/v1/cultivar/parts'].includes(p), params: () => ({}),
        fill: (_w, id) => ({
            'POST /v1/capabilities': { body: capability(id, 'x') }, 'POST /v1/designbook': { body: kit(id, 'x') }, 'POST /v1/cultivar/parts': { body: part(id, 'x') },
        }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_capabilities_create' ? capability(`tool-${id}`, 'x') : tool === 'aimeat_designbook_propose' ? { part: kit(`tool-${id}`, 'x') }
            : tool === 'aimeat_cultivar_offer' ? part(`tool-${id}`, 'x') : null),
        read: (_w, id) => `/v1/capabilities/${id}`,
        blind: [
            { what: /^POST \/v1\/capabilities$/, why: 'both ids are taken when alice asks: bob\'s question before hers made the free one, and the answer is the same for every taken id' },
        ],
        designed: [
            { what: /: POST \/v1\/capabilities$/, why: 'services/capabilities/record.ts CAPABILITY_EXISTS: an id names one capability on the node, and the answer says no more than that it is taken' },
            { what: /: (POST \/v1\/designbook|aimeat_designbook_propose)$/, why: 'services/design-book/service.ts ID_TAKEN: "A part id is a node-wide address — pick another." It does not say whose' },
            { what: /: (POST \/v1\/cultivar\/parts|aimeat_cultivar_offer)$/, why: 'services/cultivar/service.ts NAME_TAKEN: "A part\'s name is its address on this node: pick another." It does not say whose' },
        ],
    },
    {
        name: 'organism named for the kit in force',
        make: async (w) => ({ real: await makeOrganism(w, `Closed look ${w.word}`, CLOSED), made: randomUUID() }),
        under: (p) => p === '/v1/designbook/kits/in-force', params: () => ({}), query: (_w, id) => ({ organism: id }),
        args: () => null, read: (_w, id) => `/v1/organisms/${id}`,
    },
];

export const marketKinds: Kind[] = [...makerKinds, ...packageKinds];
