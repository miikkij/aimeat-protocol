/**
 * @file test/e2e-closed-account-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a closed account made public is gone from every list and address, and is back when the
 *   account opens again (moderation.hide_closed_content on): stored files and the handles made for them,
 *   data packages on every read surface, cortexes and their library files, extensions, library packs,
 *   CSM and MSM services, Design Book parts and Cultivar parts, on REST and MCP.
 *
 *   What the closing does not take: a file or a package shared with an organism or by a consent, a package
 *   and an action somebody holds a contract on, and the check a CSM's schema lock makes on other people's
 *   writes. A moderator's decision against an app takes the app's own pictures with it, and its owner still
 *   reads them. A decision against one file, data package, cortex or extension hides that one alone. The
 *   public memory an extension keeps goes with the extension, and its buyers go on reading it.
 * @structure fixtures · files · data packages · cortexes and extensions · descriptions and parts · the closing ·
 *   what stays · a decided app's pictures · one decision per kind · the setting off
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-closed-account-files
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5, rows 1 and 2).
 */
import { assert, BASE, finish, test, type JsonResponse } from './helpers/harness.js';
import { closeAccount, hideClosed, openAccount, proveClosing, proveDecided, type Look } from './helpers/closed-account.js';
import { ownerToken } from './helpers/owner-login.js';
import { openWorld } from './helpers/stranger/world.js';
import { callTool, mcpRpc } from './helpers/mcp-session.js';
import { catalogueKeyRoot } from '../src/utils/package-catalogue-key.js';

console.log('\n=== CLOSED ACCOUNT E2E (files, data packages, cortexes, extensions, descriptions, parts) ===\n');
const w = await openWorld('cf');
const { S, word, nodeId } = w;
const enc = encodeURIComponent;
const A = w.alice.name;
const b64 = (text: string) => Buffer.from(text).toString('base64');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const AT = enc(w.aliceAt);
const local = (url: string) => url.replace(/^https?:\/\/[^/]+/, '');

type Answer = Pick<JsonResponse, 'status' | 'text'>;
/** Bytes, for a picture and for a part of a file: a served body answers the world's word. */
const bytes = async (path: string, init: RequestInit = {}): Promise<Answer> => {
    const r = await fetch(`${BASE}${path}`, init);
    const body = await r.text();
    return { status: r.status, text: r.ok ? word : body };
};
const mcp = async (tool: string, args: Record<string, unknown>): Promise<Answer> => ({ status: 200, text: (await callTool(w.carolMcp, tool, args)).text });

/** One address, asked with the real name and with a made-up one. */
const at = (name: string, path: (id: string) => string, real: string, made: string, token?: string, shows?: string): Look => ({
    name, ask: () => w.get(path(real), token), missing: () => w.get(path(made), token), names: [[real, made]], ...(shows ? { shows } : {}),
});
const tool = (name: string, toolName: string, args: (id: string) => Record<string, unknown>, real: string, made: string, shows?: string): Look => ({
    name, ask: () => mcp(toolName, args(real)), missing: () => mcp(toolName, args(made)), names: [[real, made]], ...(shows ? { shows } : {}),
});
const list = (name: string, path: string, token?: string, shows?: string): Look => ({ name, ask: () => w.get(path, token), ...(shows ? { shows } : {}) });

const FILE = `tide-${S}.txt`, MEMBERS_FILE = `tide-members-${S}.txt`, ORG_FILE = `tide-org-${S}.txt`, CONSENT_FILE = `tide-consent-${S}.txt`;
const APP = `tide-${S}.html`, NO_APP = `none-${S}.html`;
const PKG = `tide-${S}`, MEMBERS_PKG = `tide-members-${S}`, ORG_PKG = `tide-org-${S}`, SOLD_PKG = `tide-sold-${S}`, NO_PKG = `none-${S}`;
const CORTEX = `tide-cx-${S}`, NO_CORTEX = `none-cx-${S}`;
const EXT = `tide-ext-${S}`, NO_EXT = `none-ext-${S}`, PRICED = `tidepriced${S}`, READER = `reader-${S}`, HOUSE = `house-${S}`, MEM = `tides.now.${S}`;
const CSM = `${A}.tide-csm-${S}`, MEMBERS_CSM = `${A}.tide-members-${S}`, NO_CSM = `${A}.none-csm-${S}`;
const MSM = `tide-msm-${S}`, NO_MSM = `none-msm-${S}`;
const KIT = `tide-kit-${S}`, NO_KIT = `none-kit-${S}`;
const PART = `tide-part-${S}`, NO_PART = `none-part-${S}`;
const looks: Look[] = [];
let organism = '';
let handle = '', goneHandle = '', orgHandle = '';

console.log('Fixtures');
const upload = (key: string, visibility: string) => w.post('/v1/storage', w.alice.token, { key, data: b64(word), mime_type: 'text/plain', visibility });
const mint = async (key: string, token?: string): Promise<string> => {
    const r = await w.get(`/v1/pub/${AT}/${key}?mode=handle`, token);
    assert(r.status === 200, `a handle for ${key}: ${r.status} ${r.text.slice(0, 200)}`);
    return local(r.body.data.download_url);
};

await test('fixture: an organism of alice\'s that dave belongs to', async () => {
    organism = (await w.post('/v1/organisms', w.alice.token, { name: `Harbour ${S}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' })).organism.id;
    await w.post(`/v1/organisms/${organism}/join`, w.dave.token, {});
});

await test('fixture: files, public, for members, for the organism and opened by a consent', async () => {
    await upload(FILE, 'public');
    await upload(MEMBERS_FILE, 'members');
    await upload(ORG_FILE, `organism:${organism}`);
    await upload(CONSENT_FILE, 'public');
    await w.post('/v1/consent', w.alice.token, { recipient: w.dave.ghii, data_pattern: `storage:${CONSENT_FILE}`, purpose: 'e2e' });
    handle = await mint(FILE);
    orgHandle = await mint(ORG_FILE, w.dave.token);
    await upload(`gone-${S}.txt`, 'public');
    goneHandle = await mint(`gone-${S}.txt`);
    await w.post(`/v1/storage/gone-${S}.txt`, w.alice.token, undefined, 'DELETE');
});
const pub = (key: string) => `/v1/pub/${AT}/${key}`;
looks.push(
    at('a public file, signed out', pub, FILE, `none-${S}.txt`),
    at('a public file, to another account', pub, FILE, `none-${S}.txt`, w.bob.token),
    at('a handle of a public file', k => `${pub(k)}?mode=handle`, FILE, `none-${S}.txt`, undefined, 'download_url'),
    at('a file for members', pub, MEMBERS_FILE, `none-${S}.txt`, w.bob.token),
    { name: 'the start of a public file', ask: () => bytes(pub(FILE), { headers: { Range: 'bytes=0-3' } }), missing: () => bytes(pub(`none-${S}.txt`), { headers: { Range: 'bytes=0-3' } }) },
    { name: 'HEAD of a public file', ask: () => bytes(pub(FILE), { method: 'HEAD' }), missing: () => bytes(pub(`none-${S}.txt`), { method: 'HEAD' }) },
    { name: 'a download address made before', ask: () => w.get(handle), missing: () => w.get(goneHandle) },
    tool('aimeat_storage_download of a public file', 'aimeat_storage_download', k => ({ key: k, owner: w.aliceAt, inline: true }), FILE, `none-${S}.txt`),
    tool('aimeat_storage_download of a file for members', 'aimeat_storage_download', k => ({ key: k, owner: w.aliceAt, inline: true }), MEMBERS_FILE, `none-${S}.txt`),
);

const publish = (name: string, visibility: string, n = 1) => w.post('/v1/datapackages', w.alice.token, {
    name, title: `Tides ${word}`, description: `Rows of ${word}`, licenses: [{ name: 'CC-BY-4.0' }], changes: 'New rows.', visibility,
    resources: [{ name: 'rows', rows: [{ n, place: word }] }],
});
await test('fixture: data packages, public, for members, for the organism, and one that is sold', async () => {
    for (const [name, visibility] of [[PKG, 'public'], [MEMBERS_PKG, 'members'], [ORG_PKG, `organism:${organism}`], [SOLD_PKG, 'private']] as const) await publish(name, visibility);
});
const pkg = (rest = '') => (n: string) => `/v1/datapackages/${A}/${n}${rest}`;
const odata = (rest = '') => (n: string) => `/v1/odata/${A}/${n}${rest}`;
for (const [who, token] of [['signed out', undefined], ['to another account', w.bob.token]] as const) {
    looks.push(
        at(`a data package, ${who}`, pkg(), PKG, NO_PKG, token),
        at(`its rows, ${who}`, pkg('/rows/rows'), PKG, NO_PKG, token),
        at(`its rows as OData, ${who}`, odata('/rows'), PKG, NO_PKG, token),
    );
}
looks.push(
    at('its ODPS sheet', pkg('/odps'), PKG, NO_PKG),
    at('its versions', pkg('/versions'), PKG, NO_PKG, undefined, 'sha256'),
    at('its OData service', odata(), PKG, NO_PKG, undefined, 'rows'),
    at('its OData metadata', odata('/$metadata'), PKG, NO_PKG, undefined, 'EntitySet'),
    at('its newest pointer as a file', n => pub(`datapkg/${n}/latest.json`), PKG, NO_PKG, undefined, 'content'),
    at('a data package for members', pkg(), MEMBERS_PKG, NO_PKG, w.bob.token),
    at('its rows', pkg('/rows/rows'), MEMBERS_PKG, NO_PKG, w.bob.token),
    tool('aimeat_datapackage_export', 'aimeat_datapackage_export', n => ({ ref: `pkg:${A}/${n}`, resource: 'rows', format: 'csv' }), PKG, NO_PKG),
    tool('aimeat_datapackage_export of one for members', 'aimeat_datapackage_export', n => ({ ref: `pkg:${A}/${n}`, resource: 'rows', format: 'csv' }), MEMBERS_PKG, NO_PKG),
    {
        name: 'the data package as an MCP resource', names: [[PKG, NO_PKG]],
        ask: async () => ({ status: 200, text: JSON.stringify((await mcpRpc(w.carolMcp, 'resources/read', { uri: `aimeat://datapackage/${A}/${PKG}` })).result ?? '') }),
        missing: async () => ({ status: 200, text: JSON.stringify((await mcpRpc(w.carolMcp, 'resources/read', { uri: `aimeat://datapackage/${A}/${NO_PKG}` })).result ?? '') }),
    },
    list('the DCAT catalogue', '/v1/catalogue/dcat', undefined, PKG),
    list('discovery of data sets, signed out', `/v1/discover?type=dataset&scope=public&q=${word}`, undefined, PKG),
    list('discovery of data sets, to another account', `/v1/discover?type=dataset&scope=public&q=${word}`, w.bob.token, PKG),
    list('the material to reuse', `/v1/reuse/find?q=${word}`, w.bob.token, PKG),
    { name: 'aimeat_discover of data sets', ask: () => mcp('aimeat_discover', { q: word, type: 'dataset', scope: 'public' }), shows: PKG },
);

const cortexManifest = `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${CORTEX}
  namespace: community
  description: "Tides ${word}"
  author: e2e
spec:
  version: "1.0.0"
  components:
    - type: ontology
      name: tides
      description: Tide kinds
      concepts:
        tide:
          label:
            en: ${word}
          values:
            - high
    - type: prompt
      name: guide
      content: |
        Load the script, ${word}.
    - type: lib
      name: tides
      filename: tides.js
      exports: [hello]
      api_surface: "Tides.hello() -> string"
`;
await test('fixture: a public cortex with a prompt, an ontology and a library file', async () => {
    await w.post('/v1/cortex', w.alice.token, { manifest: cortexManifest, libs: { 'tides.js': `window.Tides = { hello: () => "${word}" };` } });
    await w.post(`/v1/cortex/${CORTEX}/activate`, w.alice.token, {});
    await w.post(`/v1/cortex/${CORTEX}/visibility`, w.alice.token, { visibility: 'public' });
});
const cx = (rest = '') => (n: string) => `/v1/cortex/${n}${rest}`;
looks.push(
    list('the cortex list', '/v1/cortex', w.bob.token, CORTEX),
    at('a cortex', cx(), CORTEX, NO_CORTEX, w.bob.token),
    at('its prompts', cx('/prompts'), CORTEX, NO_CORTEX, w.bob.token, 'guide'),
    at('one prompt', cx('/prompts/guide'), CORTEX, NO_CORTEX, w.bob.token),
    at('its ontology', cx('/ontology'), CORTEX, NO_CORTEX, w.bob.token),
    at('its library file, signed out', cx('/libs/tides.js'), CORTEX, NO_CORTEX),
    at('its library file by the owner\'s name', n => `/v1/cortex/${A}/${n}/libs/tides.js`, CORTEX, NO_CORTEX),
    list('the library packs', '/v1/library-packs', undefined, CORTEX),
    at('one library pack', n => `/v1/library-packs/${n}`, CORTEX, NO_CORTEX),
    { name: 'aimeat_cortex_list', ask: () => mcp('aimeat_cortex_list', {}), shows: CORTEX },
    tool('aimeat_cortex_list of one', 'aimeat_cortex_list', n => ({ name: n }), CORTEX, NO_CORTEX),
);

const extension = (name: string, priced: boolean) => JSON.stringify({
    metadata: { name, version: '1.0.0', description: `Tides ${word}`, author: 'e2e' },
    actions: [{ id: 'run', method: 'POST', path: '/run', script: 'run', description: `Reads ${word}`, ...(priced ? { tollMorsels: 1 } : {}) }],
    config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    ...(priced ? {} : { instances: { supported: true, configSchema: { type: 'object', properties: { place: { type: 'string' } } } } }),
});
await test('fixture: a free extension with an instance, and a priced one dave holds a contract on', async () => {
    const scripts = { run: `export default async function (ctx) { await ctx.memory.set('${MEM}', { tide: '${word}' }); return { tide: '${word}' }; }` };
    for (const name of [EXT, PRICED]) {
        await w.post('/v1/extensions', w.alice.token, { manifest: extension(name, name === PRICED), scripts });
        await w.post(`/v1/extensions/${name}/activate`, w.alice.token, {});
    }
    await w.post(`/v1/extensions/${EXT}/instances`, w.alice.token, { id: `pier-${S}`, config: { place: 'pier' } });
    await w.post('/v1/exchange/entitlements', w.dave.token, { ext: PRICED, action: 'run', contract_ref: `c-${S}` });
    for (const path of [EXT, `${EXT}/pier-${S}`]) await w.post(`/v1/ext/${path}/run`, w.alice.token, {});
    await w.post(`/v1/ext/${PRICED}/run`, w.dave.token, {});
    await w.post('/v1/extensions', w.bob.token, {
        manifest: JSON.stringify({
            metadata: { name: READER, version: '1.0.0', description: 'Reads another extension', author: 'e2e' },
            actions: [{ id: 'read', method: 'POST', path: '/read', script: 'read', description: 'Reads a public record' }], limits: { timeout_ms: 5000, max_api_calls: 1 },
        }),
        scripts: { read: `export default async function (ctx, input) { return { found: await ctx.memory.getPublic('ext:' + input.name, '${MEM}') }; }` },
    });
    await w.post(`/v1/extensions/${READER}/activate`, w.bob.token, {});
});
const ext = (rest = '') => (n: string) => `/v1/extensions/${n}${rest}`;
const run = (name: string, token?: string) => w.send(`/v1/ext/${name}/run`, token, {});
/** A public record an extension keeps in its own namespace. */
const extMemory = (rest = '', soft = '') => (n: string) => `/v1/memory/${enc(`ext:${n}${rest}`)}/${MEM}${soft}`;
const copyOf = (n: string) => w.send('/v1/memory/copy', w.bob.token, { source_gaii: `ext:${n}`, key: MEM });
const readBy = (n: string) => w.send(`/v1/ext/${READER}/read`, w.bob.token, { name: n });
looks.push(
    list('the extension list, signed out', '/v1/extensions', undefined, EXT),
    list('the extension list, to another account', '/v1/extensions', w.bob.token, EXT),
    at('an extension, signed out', ext(), EXT, NO_EXT),
    at('an extension, to another account', ext(), EXT, NO_EXT, w.bob.token),
    at('its versions', ext('/versions'), EXT, NO_EXT, w.bob.token, '1.0.0'),
    at('an instance\'s translations', ext(`/instances/pier-${S}/translations`), EXT, NO_EXT, undefined, 'translations'),
    { name: 'its action, to another account', ask: () => run(EXT, w.bob.token), missing: () => run(NO_EXT, w.bob.token), names: [[EXT, NO_EXT]] },
    { name: 'the action of an instance', ask: () => w.send(`/v1/ext/${EXT}/pier-${S}/run`, w.bob.token, {}), missing: () => w.send(`/v1/ext/${NO_EXT}/pier-${S}/run`, w.bob.token, {}), names: [[EXT, NO_EXT]] },
    { name: 'aimeat_extension_list', ask: () => mcp('aimeat_extension_list', {}), shows: EXT },
    tool('aimeat_extension_get', 'aimeat_extension_get', n => ({ name: n }), EXT, NO_EXT),
    tool('aimeat_extension_invoke', 'aimeat_extension_invoke', n => ({ extension_name: n, action_id: 'run', input: {} }), EXT, NO_EXT),
    at('the memory of an extension, signed out', extMemory(), EXT, NO_EXT),
    at('the memory of an extension, to another account', extMemory(), EXT, NO_EXT, w.bob.token),
    at('the memory of an extension, asked softly', extMemory('', '?soft=1'), EXT, NO_EXT),
    at('the memory of an instance', extMemory(`.pier-${S}`), EXT, NO_EXT),
    tool('aimeat_memory_read_public of an extension', 'aimeat_memory_read_public', n => ({ gaii: `ext:${n}`, key: MEM }), EXT, NO_EXT),
    { name: 'a copy of the memory of an extension', ask: () => copyOf(EXT), missing: () => copyOf(NO_EXT), shows: MEM },
    { name: 'the memory of an extension, to another extension', ask: () => readBy(EXT), missing: () => readBy(NO_EXT) },
    list('the public memory of the node', `/v1/memory/discover?prefix=${MEM}`, w.bob.token, `"ext:${EXT}"`),
    list('the public memory of the node, of an instance', `/v1/memory/discover?prefix=${MEM}`, w.bob.token, `ext:${EXT}.pier-${S}`),
    list('discovery of memory', `/v1/discover?scope=public&type=memory&q=${word}`, w.bob.token, `ext:${EXT}`),
);

const csmYaml = (name: string) => `csm: "1.0"\nservice:\n  name: ${name}\n  type: data\n  description: Rows about ${word}\ndata_schema:\n  required:\n    temperature: { type: number }\n`;
const msmYaml = `version: "1.0"
service:
  name: ${MSM}
  description: Tides ${word}
  category: data
auth:
  type: none
actions:
  - id: now
    display_name: The tide now
    description: Reads ${word}.
    endpoint:
      method: GET
      url: https://tides.example.test/now
    input:
      place:
        type: string
        required: true
    output:
      body:
        type: string
`;
const kit = {
    id: KIT, kind: 'kit', title: `Tide look ${word}`, summary: `The look of a harbour, ${word}.`,
    body: { reach: 'node', look: 'editorial', genre: 'genre-pressdrop', tokens: { '--ak-accent': '#1d4ed8/#93c5fd', '--ak-radius': '2px' }, ornament: { set: 'art-deco', palette: 'look' } },
};
const part = {
    part: {
        name: PART, reach: 'node', job: `Adds two tides, ${word}`, use: 'general', use_when: `Two tides are added, ${word}`, not_when: 'The numbers are text',
        entry_points: ['tideAdd(a, b) gives the sum'], needs: ['nothing'], origin: { note: `A harbour app, ${word}` },
    },
    text: 'function tideAdd(a, b) { return a + b; }', run: false,
};
await test('fixture: two CSMs, an MSM, a Design Book kit and a Cultivar part for the whole node', async () => {
    await w.post('/v1/csm', w.alice.token, { yaml: csmYaml(CSM), visibility: 'public' });
    await w.post('/v1/csm', w.alice.token, { yaml: csmYaml(MEMBERS_CSM), visibility: 'members' });
    await w.post('/v1/msm', w.alice.token, { yaml: msmYaml });
    await w.post('/v1/designbook', w.alice.token, kit);
    await w.post(`/v1/designbook/${KIT}/status`, w.operator.token, { status: 'published' });
    await w.post('/v1/cultivar/parts', w.alice.token, part);
    await w.post(`/v1/cultivar/parts/${PART}/status`, w.operator.token, { status: 'offered' });
    const notes = JSON.stringify({
        took: [{ part: 'leiska-dashboard', why: `took ${word}` }], passed: [{ part: 'leiska-work-queue', why: `passed ${word}` }],
        made: [{ name: 'tide-grid', what: 'the tides of a week', why: `made ${word}` }],
    });
    await w.post('/v1/apps', w.alice.token, {
        filename: `notes-${S}.html`, mime_type: 'text/html', name: `Notes ${S}`, description: 'x', listing: 'listed', open_to: 'anyone',
        content: b64(`<!doctype html><title>Notes</title><script type="application/json" id="aimeat-build-notes">${notes}</script>`),
    });
});
const csm = (rest = '') => (n: string) => `/v1/csm/${n}${rest}`;
const book = (rest = '') => (n: string) => `/v1/designbook/${n}${rest}`;
const cultivar = (rest = '') => (n: string) => `/v1/cultivar/parts/${n}${rest}`;
looks.push(
    list('the CSM list, signed out', '/v1/csm', undefined, CSM),
    list('the CSM list, to another account', '/v1/csm', w.bob.token, MEMBERS_CSM),
    at('a CSM', csm(), CSM, NO_CSM),
    at('its versions', csm('/versions'), CSM, NO_CSM, undefined, 'versions'),
    at('its first version', csm('/versions/1'), CSM, NO_CSM, undefined, 'temperature'),
    at('a CSM for members', csm(), MEMBERS_CSM, NO_CSM, w.bob.token),
    at('the schema of its lock', n => `/v1/memory/csm.${n}.x/schema`, CSM, NO_CSM, w.bob.token, 'temperature'),
    list('the list of schema locks', `/v1/schemas?prefix=csm.${A}.`, w.bob.token, CSM),
    tool('aimeat_csm get', 'aimeat_csm', n => ({ action: 'get', name: n }), CSM, NO_CSM),
    { name: 'aimeat_csm list', ask: () => mcp('aimeat_csm', { action: 'list' }), shows: CSM },
    list('the MSM list', '/v1/msm', undefined, MSM),
    at('an MSM', n => `/v1/msm/${n}`, MSM, NO_MSM),
    list('the Design Book, signed out', `/v1/designbook?q=${KIT}`, undefined, word),
    list('the Design Book, to another account', `/v1/designbook?q=${KIT}`, w.bob.token, word),
    list('the Design Book as one page', '/v1/designbook?view=map', undefined, KIT),
    at('a Design Book part, signed out', book(), KIT, NO_KIT),
    at('a Design Book part, to another account', book(), KIT, NO_KIT, w.bob.token),
    at('its preview', book('/preview'), KIT, NO_KIT, undefined, 'editorial'),
    list('why alice\'s app took a part of the node', '/v1/designbook/leiska-dashboard', undefined, `took ${word}`),
    list('what builders passed over and made by hand', '/v1/designbook?view=reasons', undefined, `made ${word}`),
    { name: 'aimeat_designbook_get of the part her app took', ask: () => mcp('aimeat_designbook_get', { id: 'leiska-dashboard' }), shows: `took ${word}` },
    list('discovery of Design Book parts', `/v1/discover?scope=public&q=${word}`, w.bob.token, KIT),
    { name: 'aimeat_designbook_search', ask: () => mcp('aimeat_designbook_search', { q: KIT }), shows: word },
    tool('aimeat_designbook_get', 'aimeat_designbook_get', n => ({ id: n }), KIT, NO_KIT),
    list('the Cultivar parts', '/v1/cultivar/parts', w.bob.token, PART),
    at('a Cultivar part', cultivar(), PART, NO_PART, w.bob.token),
    at('its text', cultivar('/take'), PART, NO_PART, w.bob.token, 'tideAdd'),
    { name: 'aimeat_cultivar_search', ask: () => mcp('aimeat_cultivar_search', { situation: `two tides are added ${word}` }), shows: PART },
    tool('aimeat_cultivar_get', 'aimeat_cultivar_get', n => ({ part: n }), PART, NO_PART),
);

let offering = '';
await test('fixture: dave pays a month of a data package, and alice then opens it to everybody', async () => {
    const sold = await w.post(`/v1/datapackages/${A}/${SOLD_PKG}/exchange`, w.alice.token, {
        model: 'per_month', prices_money: [{ amount: 5_000_000, currency: 'EUR' }], usage_terms: { derivatives: true, resale: false, attribution: true },
    }, 'PUT');
    offering = sold.listing.listed[0].offeringId;
    await w.post('/v1/exchange/entitlements', w.dave.token, { offering_id: offering });
    const read = await w.get(pkg('/rows/rows')(SOLD_PKG), w.dave.token);
    assert(read.status === 200, `the read that pays the month: ${read.status} ${read.text.slice(0, 300)}`);
    await publish(SOLD_PKG, 'public', 2);
});

console.log('\nPhase 1 — the closing');
await test('only an operator closes an account: bob is refused, and alice still works', async () => {
    const r = await w.send(`/v1/admin/owners/${A}/disable`, w.bob.token, {});
    assert(r.status === 403, `bob closed alice: ${r.status} ${r.text.slice(0, 220)}`);
    assert((await w.get('/v1/memory?limit=1', w.alice.token)).status === 200, 'alice does not work any more');
});
await hideClosed(w, true);
await proveClosing(w, looks);

console.log('\nPhase 2 — what the closing does not take');
/** A read or a call that must answer the same while alice's account is closed. */
const kept: Array<{ name: string; ask: () => Promise<Answer>; shows?: string }> = [
    { name: 'a file shared with the organism, to a co-member', ask: () => w.get(pub(ORG_FILE), w.dave.token) },
    { name: 'the download address a co-member made', ask: () => w.get(orgHandle) },
    { name: 'a public file opened to dave by a consent', ask: () => w.get(pub(CONSENT_FILE), w.dave.token) },
    { name: 'a data package shared with the organism, to a co-member', ask: () => w.get(pkg('/rows/rows')(ORG_PKG), w.dave.token) },
    { name: 'a data package dave holds a contract on', ask: () => w.get(pkg('/rows/rows')(SOLD_PKG), w.dave.token) },
    { name: 'the action dave holds a contract on', ask: () => run(PRICED, w.dave.token) },
    { name: 'the memory of the extension dave holds a contract on', ask: () => w.get(extMemory()(PRICED), w.dave.token) },
    { name: 'the memory of an extension the operator installed', ask: () => w.get(extMemory()(HOUSE)) },
];
await test('fixture: the operator installs an extension of their own', async () => {
    await w.post('/v1/extensions', w.operator.token, { manifest: extension(HOUSE, false), scripts: { run: `export default async function (ctx) { await ctx.memory.set('${MEM}', { tide: '${word}' }); return {}; }` } });
    await w.post(`/v1/extensions/${HOUSE}/activate`, w.operator.token, {});
    await w.post(`/v1/ext/${HOUSE}/run`, w.operator.token, {});
});
const lockJudges = async (when: string): Promise<void> => {
    const r = await w.send('/v1/memory', w.bob.token, { key: `csm.${CSM}.reading`, value: { temperature: 'warm' }, visibility: 'private' });
    assert(r.status === 422, `${when}: the lock of a CSM did not judge bob's write: ${r.status} ${r.text.slice(0, 200)}`);
};
for (const k of kept) {
    await test(`open: ${k.name}`, async () => {
        const r = await k.ask();
        assert(r.status < 400 && r.text.includes(k.shows ?? word), `not shown: ${r.status} ${r.text.slice(0, 200)}`);
    });
}
await test('open: a CSM\'s lock judges another account\'s write', () => lockJudges('open'));
await test('the operator closes alice', async () => { await closeAccount(w, A); });
for (const k of kept) {
    await test(`closed: ${k.name} stays`, async () => {
        const r = await k.ask();
        assert(r.status < 400 && r.text.includes(k.shows ?? word), `taken away: ${r.status} ${r.text.slice(0, 200)}`);
    });
}
await test('closed: a CSM\'s lock still judges another account\'s write', () => lockJudges('closed'));
await test('closed: the same action and memory without a contract, and a consented file without the consent, are gone', async () => {
    const [action, file, memory] = [await run(PRICED, w.bob.token), await w.get(pub(CONSENT_FILE), w.bob.token), await w.get(extMemory()(PRICED), w.bob.token)];
    assert(action.status === 404, `the priced action to bob: ${action.status} ${action.text.slice(0, 200)}`);
    assert(memory.status === 404, `the memory of the priced extension to bob: ${memory.status} ${memory.text.slice(0, 200)}`);
    assert(file.status === 404, `the consented file to bob: ${file.status}`);
});
await test('closed: what the node installed itself is still listed', async () => {
    const r = await w.get('/v1/library-packs');
    assert(r.status === 200 && r.body.data.packs.length > 0, `the node's own libraries: ${r.text.slice(0, 200)}`);
});
await test('the operator opens alice', async () => { await openAccount(w, A); });

console.log('\nPhase 3 — a decided app takes its pictures with it');
let alice = '';
await test('fixture: alice signs in again and publishes an app with a screenshot', async () => {
    alice = await ownerToken(BASE, A);
    await w.post('/v1/apps', alice, {
        filename: APP, content: b64(`<!doctype html><title>${word}</title><p>${word}</p>`), mime_type: 'text/html', listing: 'listed', open_to: 'anyone', name: `Tide ${word}`, description: word,
    });
    await w.post(`/v1/apps/${A}/${APP}/screenshot`, alice, { screenshot: PNG, screenshot_mime_type: 'image/png' });
});
const shot = (file: string) => pub(`apps/screenshots/${file}`);
await proveDecided(w, 'app', `${A}/${APP}`, [
    { name: 'the app\'s screenshot, signed out', ask: () => bytes(shot(APP)), missing: () => bytes(shot(NO_APP)) },
    { name: 'the app\'s screenshot, to another account', ask: () => bytes(shot(APP), { headers: { Authorization: `Bearer ${w.bob.token}` } }), missing: () => bytes(shot(NO_APP), { headers: { Authorization: `Bearer ${w.bob.token}` } }) },
    tool('aimeat_storage_download of the screenshot', 'aimeat_storage_download', f => ({ key: `apps/screenshots/${f}`, owner: w.aliceAt }), APP, NO_APP, 'download_url'),
]);
await test('the owner reads the picture of the decided app, and another file of the account stays public', async () => {
    const flag = (await w.post('/v1/flags', w.dave.token, { targetType: 'app', targetId: `${A}/${APP}`, reason: 'inappropriate' })).id;
    await w.post(`/v1/flags/${flag}`, w.operator.token, { status: 'actioned' }, 'PUT');
    const own = await bytes(shot(APP), { headers: { Authorization: `Bearer ${alice}` } });
    assert(own.status === 200, `the owner's own picture: ${own.status} ${own.text.slice(0, 200)}`);
    assert((await bytes(shot(APP))).status === 404, 'the picture is shown to a visitor');
    const other = await w.get(pub(FILE));
    assert(other.status === 200 && other.text.includes(word), `another file of the account: ${other.status}`);
    await w.post(`/v1/flags/${flag}`, w.operator.token, { status: 'dismissed' }, 'PUT');
});

console.log('\nPhase 4 — a decision against one file, extension, cortex or data package hides that one');
const decide = (type: string, id: string, act: 'hide' | 'show') => w.post('/v1/moderation/decisions', w.operator.token, { type, id, act, reason: `Judged by hand ${S}` });
const named = (...names: string[]) => looks.filter(l => names.includes(l.name));
const plain = (text: string, names: Array<[string, string]> = []) => names.reduce((t, [real, made]) => t.split(real).join(made), text)
    .replace(/"(request_id|timestamp|generated_at)":\s*("[^"]*"|\d+)/g, '"$1":0');
const proveSeen = (of: Look[], when: string) => test(`${when}: all ${of.length} looks show it`, async () => {
    const wrong: string[] = [];
    for (const l of of) { const r = await l.ask(); if (r.status >= 400 || !r.text.includes(l.shows ?? word)) wrong.push(`${l.name}: ${r.status} ${r.text.slice(0, 160)}`); }
    assert(!wrong.length, `not shown: ${wrong.join(' · ')}`);
});
/** Gone from each list, and answered as a made-up name at each address. */
const proveGone = (of: Look[], when: string) => test(`${when}: it is gone from all ${of.length} looks`, async () => {
    const wrong: string[] = [];
    for (const l of of) {
        const [r, m] = [await l.ask(), await l.missing?.()];
        if (r.text.includes(l.shows ?? word)) wrong.push(`${l.name} still shows it: ${r.status}`);
        else if (m ? r.status !== m.status || plain(r.text, l.names) !== plain(m.text, l.names) : r.status >= 400) wrong.push(`${l.name}: ${r.status} ${r.text.slice(0, 200)} / ${m?.text.slice(0, 200)}`);
    }
    assert(!wrong.length, wrong.join(' · '));
});
const NOTES = 'why alice\'s app took a part of the node';
const decisions: Array<{ type: string; id: string; looks: Look[]; own: () => Promise<Answer>; other: Look[] }> = [
    {
        type: 'file', id: `${w.aliceAt}::${FILE}`, own: () => w.get(pub(FILE), alice),
        looks: named('a public file, signed out', 'a public file, to another account', 'a handle of a public file', 'the start of a public file', 'HEAD of a public file', 'a download address made before', 'aimeat_storage_download of a public file'),
        other: named('a file for members'),
    },
    {
        type: 'data_package', id: `${w.aliceAt}::${PKG}`, own: () => w.get(pkg('/rows/rows')(PKG), alice),
        looks: looks.slice(looks.findIndex(l => l.name === 'a data package, signed out'), looks.findIndex(l => l.name === 'the cortex list'))
            .filter(l => !['a data package for members', 'its rows', 'aimeat_datapackage_export of one for members'].includes(l.name)),
        other: named('a data package for members'),
    },
    {
        type: 'cortex', id: CORTEX, own: () => w.get(cx()(CORTEX), alice), other: named('a public file, signed out'),
        looks: looks.slice(looks.findIndex(l => l.name === 'the cortex list'), looks.findIndex(l => l.name === 'the extension list, signed out')),
    },
    {
        type: 'extension', id: EXT, own: () => run(EXT, alice), other: named('a public file, signed out'),
        looks: looks.slice(looks.findIndex(l => l.name === 'the extension list, signed out'), looks.findIndex(l => l.name === 'the CSM list, signed out')),
    },
];
for (const d of decisions) {
    await test(`${d.type}: the operator hides it`, async () => {
        assert(d.looks.length > 5 && d.other.length === 1, `the looks were not found: ${d.looks.length}, ${d.other.length}`);
        await decide(d.type, d.id, 'hide');
    });
    await proveGone(d.looks, `${d.type} hidden`);
    await test(`${d.type} hidden: its owner still has it, and the rest of the account is shown`, async () => {
        const [own, other] = [await d.own(), await d.other[0].ask()];
        assert(own.status < 400 && own.text.includes(word), `the owner's own: ${own.status} ${own.text.slice(0, 200)}`);
        assert(other.status < 400 && other.text.includes(word), `${d.other[0].name}: ${other.status} ${other.text.slice(0, 200)}`);
    });
    await test(`${d.type}: the operator shows it again`, async () => { await decide(d.type, d.id, 'show'); });
    await proveSeen(d.looks, `${d.type} shown again`);
}
await test('a decision against the package or the action dave bought does not take it from him', async () => {
    const bought = [['data_package', `${w.aliceAt}::${SOLD_PKG}`], ['extension', PRICED]] as const;
    for (const [type, id] of bought) await decide(type, id, 'hide');
    const [rows, action, bob] = [await w.get(pkg('/rows/rows')(SOLD_PKG), w.dave.token), await run(PRICED, w.dave.token), await run(PRICED, w.bob.token)];
    const memory = await Promise.all([w.dave.token, alice, w.operator.token, w.bob.token].map(t => w.get(extMemory()(PRICED), t)));
    for (const [type, id] of bought) await decide(type, id, 'show');
    assert(memory.map(m => m.status).join() === '200,200,200,404', `its memory to dave, alice, the operator and bob: ${memory.map(m => m.status).join()}`);
    assert(memory.slice(0, 3).every(m => m.text.includes(word)), `its memory: ${memory[0].text.slice(0, 200)}`);
    assert(rows.status === 200 && rows.text.includes(word), `the package: ${rows.status} ${rows.text.slice(0, 200)}`);
    assert(action.status === 200 && action.text.includes(word), `the action: ${action.status} ${action.text.slice(0, 200)}`);
    assert(bob.status === 404, `the action to bob: ${bob.status}`);
});
await test('a decision hides the capability, the listing, the catalogue record and the raw record of the reasons, and stops a new sale', async () => {
    await w.post('/v1/admin/capabilities/aggregate', w.operator.token, {});
    const record = `/v1/memory/${enc(w.aliceAt)}/${enc(`${catalogueKeyRoot(`pkg:${A}/${SOLD_PKG}`)}/manifest`)}`;
    const sale = () => w.send('/v1/commerce/checkout-sessions', w.bob.token, { currency: 'EUR', items: [{ kind: 'ext-call', app: PRICED, tool: 'run', input: {} }] });
    const contract = () => w.send('/v1/exchange/entitlements', w.bob.token, { ext: PRICED, action: 'run', contract_ref: `late-${S}` });
    const places: Array<{ name: string; type: string; id: string; shows: () => Promise<boolean> }> = [
        { name: 'the capability of the extension', type: 'extension', id: PRICED, shows: async () => (await w.get(`/v1/capabilities?search=${PRICED}`)).text.includes(`ext:${PRICED}:run`) },
        { name: 'the capability of the cortex', type: 'cortex', id: CORTEX, shows: async () => (await w.get(`/v1/capabilities?search=${CORTEX}`)).text.includes(`cortex:${CORTEX}`) },
        { name: 'one capability at its address', type: 'extension', id: PRICED, shows: async () => (await w.get(`/v1/capabilities/${enc(`ext:${PRICED}:run`)}`)).status === 200 },
        { name: 'the listing of the data package', type: 'data_package', id: `${w.aliceAt}::${SOLD_PKG}`, shows: async () => (await w.get('/v1/exchange/offerings')).text.includes(`datapkg:${A}/${SOLD_PKG}`) },
        { name: 'the catalogue record of the data package', type: 'data_package', id: `${w.aliceAt}::${SOLD_PKG}`, shows: async () => (await w.get(record)).status === 200 },
        { name: 'the raw record of what builders made', type: 'app', id: `${A}/notes-${S}.html`, shows: async () => (await w.get(`/v1/memory/${enc(`system@${nodeId}`)}/atelier.book.made`)).text.includes(word) },
        { name: 'a checkout of the action', type: 'extension', id: PRICED, shows: async () => (await sale()).status !== 404 },
        { name: 'a new contract on the action', type: 'extension', id: PRICED, shows: async () => (await contract()).status !== 404 },
    ];
    const wrong: string[] = [];
    for (const p of places.slice(0, 7)) if (!await p.shows()) wrong.push(`${p.name} did not show it before`);
    for (const p of places) {
        await decide(p.type, p.id, 'hide');
        if (await p.shows()) wrong.push(`${p.name} still shows it`);
        await decide(p.type, p.id, 'show');
        if (!await p.shows()) wrong.push(`${p.name} did not come back`);
    }
    assert(!wrong.length, wrong.join(' · '));
});
await test('a decision against alice\'s app hides what it said about a part of the node', async () => {
    const [seen] = named(NOTES);
    await w.post('/v1/moderation/decisions', w.operator.token, { type: 'app', id: `${A}/notes-${S}.html`, act: 'hide', reason: `Judged by hand ${S}` });
    const r = await seen.ask();
    await w.post('/v1/moderation/decisions', w.operator.token, { type: 'app', id: `${A}/notes-${S}.html`, act: 'show', reason: `Judged by hand ${S}` });
    assert(r.status === 200 && !r.text.includes(word), `still shown: ${r.status}`);
    const back = await seen.ask();
    assert(back.text.includes(seen.shows!), `not back: ${back.status}`);
});

console.log('\nPhase 5 — the setting is off');
await test('a closed account\'s content stays', async () => {
    await hideClosed(w, false);
    await closeAccount(w, A);
    // A running node reads the setting within five seconds.
    let left: string[] = [];
    for (let i = 0; i < 16; i++) {
        left = [];
        for (const l of looks) {
            const r = await l.ask();
            if (r.status >= 400 || !r.text.includes(l.shows ?? word)) left.push(`${l.name}: ${r.status}`);
        }
        if (!left.length) break;
        await new Promise(r => setTimeout(r, 500));
    }
    assert(!left.length, `gone with the setting off: ${left.join(' · ')}`);
    await openAccount(w, A);
});

assert(!!nodeId, 'the node named itself');
finish();
