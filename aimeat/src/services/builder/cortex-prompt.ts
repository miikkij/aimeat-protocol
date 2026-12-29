/**
 * @file src/services/builder/cortex-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The canonical "build a cortex" prompt, served at GET /v1/prompts/build-cortex. The
 *   Extensions tab used to carry a 4 600-character copy of this in its own JavaScript, so it could
 *   not say what the node had learned since (versions, the dependency map, the upsert door) and it
 *   told the reader to install through a menu path that no longer exists. One text in the node:
 *   the tab, an agentic coder, a skill and llms.txt read the same words.
 * @structure buildCortexPrompt(config, opts) → { full, body }
 * @usage const { full } = buildCortexPrompt(config, { owner, lang, idea });
 * @version-history
 *   v1.1.2 — 2026-12-29 — A fix is a new patch version, and other code under a kept version is refused 409
 *     VERSION_EXISTS (the text had told builders to keep the version, which the node refuses).
 *   v1.1.1 — 2026-12-25 — A name another account holds is installed as `<account>/<name>`, which page the bare
 *     address serves it in, and the full extension name in a library.
 *   v1.1.0 — 2026-12-19 — ADDITIVE: how an operator adds a third-party library to the node's own
 *     shelf (spec.shelf, the licence fields, asset files, a .wasm; services/cortex-record/library.ts).
 *   v1.0.1 — 2026-10-25 — ADDITIVE: the owner is part of a cortex's address too (`owner`, `full_name`,
 *     `/v1/cortex/<account>/<name>/libs/<file>`); the bare address keeps working (owner namespaces
 *     wish, secaudit2026oct22; reworded 2026-10-26 when the owner became additive).
 *   v1.0.0 — 2026-09-03 — Initial: the tab's text moved here, plus versions, pinning and the map.
 */
import type { AimeatConfig } from '../../config.js';

export interface CortexPromptOpts {
  owner?: string;
  lang?: string;
  idea?: string;
}

function manifestSection(owner: string): string {
  return [
    '## The manifest',
    '',
    'A cortex is one YAML file that bundles reusable building blocks an app loads in the browser:',
    'libraries (JavaScript with a documented API), prompts (instructions for the AI that builds on',
    'it), schemas (a JSON Schema locked to a memory key pattern), seed data (records written on',
    'activation), board templates and ontologies. Apps take a cortex into use with a script tag.',
    '',
    '```yaml',
    'apiVersion: cortex.aimeat.org/v1',
    'kind: Extension',
    'metadata:',
    '  name: my-cortex            # unique, lowercase, hyphens',
    `  namespace: ${owner}        # the owner's namespace`,
    '  description: "What this gives an app"',
    `  author: ${owner}`,
    '  tags: [tag1, tag2]',
    'spec:',
    '  version: "1.0.0"           # semver; every install and update keeps this version',
    '  license: MIT',
    '  components:',
    '    - type: lib',
    '      name: my-cortex.js',
    '      filename: my-cortex.js',
    '      exports: [getData, setData, search]',
    '      api_surface: |',
    '        AIMEAT.myCortex.getData({ id }) — Get one item. Returns { id, name, value } or null',
    '        AIMEAT.myCortex.setData({ id, name, value }) — Save one. Returns the saved item',
    '        AIMEAT.myCortex.search({ query }) — Search. Returns Item[]',
    '    - type: prompt',
    '      name: my-assistant',
    '      content: |',
    '        Available API: AIMEAT.myCortex.getData({ id }) — Returns { id, name, value } …',
    '    - type: schema',
    '      name: my-item',
    '      key_pattern: "mycortex.items.*"',
    '      apply_to: prefix',
    '      schema: { type: object, properties: { id: { type: string }, name: { type: string } }, required: [id, name] }',
    '    - type: seed-data',
    '      entries:',
    '        - key: mycortex.index',
    '          value: []',
    '```',
    '',
    'Required: apiVersion, kind, metadata.name, metadata.namespace, spec.version, spec.components',
    '(each with a type). A schema needs name and key_pattern; a lib needs name and filename, and its',
    'api_surface must describe every function with parameter names, types and return shapes, because',
    'that text is what an AI reads to use the library. Seed-data keys must not collide with a schema',
    'key_pattern.',
    '',
    '### A third-party library for the node\'s own shelf (operator only)',
    '',
    'An operator adds a third-party browser library (a chart library, a game engine, a WebAssembly',
    'build) to the running node as a cortex. Put `shelf: node` under `spec`, with the licence the',
    'person gave you: `license` (for example MIT), `copyright` (the holder) and `source` (the https',
    'address the files came from). Ask the person for the licence and the holder before you add one:',
    'without both the library is listed as licence unknown, and the operator answers for it. The node',
    'refuses `shelf: node` from anyone but an operator (403).',
    '',
    'The entry script is a lib component as above. Every other file is a lib component with',
    '`asset: true` and no exports: a stylesheet (.css), a worker script (.js, .mjs), JSON, or a',
    'WebAssembly module (.wasm). The address serves each with the content type of its extension. In',
    'the inline libs map a .wasm is base64 text; in a ZIP it is the file as it is. One file of such a',
    'library may be as large as the node\'s file size limit (quota.storage_max_file_size_mb), and the',
    'operator\'s upload address takes a ZIP of three such files. Put the major version in the name',
    '(`chartlib-v4`): a new major version is a new library. A type: prompt component is the guide an',
    'AI reads before it uses the library, so write how to load it, the main calls with their',
    'arguments, and what goes wrong. `GET /v1/library-packs` then lists it with scope `node` and',
    '`added: true`, its licence facts, its files and the apps that load it.',
    '',
  ].join('\n');
}

function librarySection(): string {
  return [
    '## The library',
    '',
    'A lib file is plain browser JavaScript that attaches to `window.AIMEAT`:',
    '',
    '```js',
    '(function (A) {',
    '  A.myCortex = {',
    '    async getData({ id }) { return A.data.get(`mycortex.items.${id}`); },',
    '    async setData(item) { await A.data.set(`mycortex.items.${item.id}`, item); return item; },',
    '  };',
    '})(window.AIMEAT = window.AIMEAT || {});',
    '```',
    '',
    'Read and write the user\'s data through `AIMEAT.data`; read an extension\'s public data with',
    '`AIMEAT.data.getPublic(\'ext:<name>\', key)`; call a server extension with',
    '`session.fetch(\'/v1/ext/<name>@<version>/<action>\', { method: \'POST\', body })`. A cortex never',
    'reaches `/v1/ext/` internals or `/v1/memory/ext:` directly.',
    '',
  ].join('\n');
}

function installSection(url: string): string {
  return [
    '## Installing and updating',
    '',
    '```bash',
    `curl -X POST ${url}/v1/cortex -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\`,
    `  -d '{"manifest":"<yaml>","libs":{"my-cortex.js":"<js>"}}'`,
    `curl -X POST ${url}/v1/cortex/{name}/activate -H "Authorization: Bearer $TOKEN"`,
    '```',
    '',
    `Updating: \`PUT ${url}/v1/cortex/{name}\` with the new manifest and libs replaces in place, keeps the`,
    'name, and re-runs activation for an active cortex. In chat the same acts are aimeat_cortex_install',
    'and aimeat_cortex_activate. An installed cortex that is never activated serves nothing.',
    '',
    'An app loads it with a script tag:',
    '',
    '```html',
    `<script src="${url}/v1/cortex/{name}@{version}/libs/my-cortex.js"></script>`,
    '```',
    '',
    '**Its owner is part of its address too.** The install answer gives `name`, your `owner` account and',
    '`full_name` (`<account>/<name>`), and the exact address of every lib (`lib_urls`). The bare address',
    `\`${url}/v1/cortex/<name>/libs/<file>\` keeps working; \`${url}/v1/cortex/<account>/<name>/libs/<file>\``,
    'is the exact one. When another account holds or has removed a cortex of the same name, yours is',
    'installed as `<account>/<name>` and only that exact address serves it; the answer says so. In a page its',
    'owner publishes after that, the bare address is served as the exact one. A page published before goes on',
    'loading what it loaded until its author writes the exact address.',
    '',
    'A library that calls an extension writes the extension\'s full name (`<account>/<name>`). A call does not',
    'say which library it came from, so a plain name there can reach another account\'s extension.',
    '',
  ].join('\n');
}

function versionsSection(url: string): string {
  return [
    '## Versions, pinning and who uses what',
    '',
    'Every install and `PUT` keeps a snapshot under `spec.version`. The bare address',
    '`/v1/cortex/{name}/libs/{file}` serves the latest and is never cached;',
    '`/v1/cortex/{name}@{version}/libs/{file}` serves that kept version and is cacheable for good. An app',
    'built against one version keeps loading it after the cortex changes. The rule, the same as for',
    'extensions: a kept version never changes its code. A fix is a new patch version (1.2.0 becomes',
    '1.2.1); other code uploaded under a version already kept is refused with 409 VERSION_EXISTS. A',
    'change that would break an app is a NEW minor or major version, and each app decides when to',
    'move. When you write a script tag, pin the version you',
    `tested against. \`GET ${url}/v1/cortex/{name}/versions\` lists the kept ones.`,
    '',
    `Before building, read \`GET ${url}/v1/dependencies\`: every cortex and extension on this node and`,
    'which apps use them, read from the published source at publish and install time, never written',
    'by hand. Reuse what exists; extend it with a new version rather than a copy. `GET /v1/cortex`',
    'has the same as `used_by` on every row.',
    '',
  ].join('\n');
}

function taskSection(): string {
  return [
    '## Your task',
    '',
    'Ask the user what the cortex should give an app. Then design the manifest with the components it',
    'needs, write the library if apps need code, document every function in api_surface, and give',
    'the complete YAML and JS ready to install. Install and activate it when the user says so, and',
    'load it in one app with a pinned version to prove it works.',
    '',
  ].join('\n');
}

export function buildCortexPrompt(config: AimeatConfig, opts: CortexPromptOpts = {}): { full: string; body: string } {
  const url = config.baseUrl || 'https://aimeat.io';
  const owner = opts.owner || 'your-account';
  const lang = opts.lang || 'en';
  const body = [
    '# Build an AIMEAT cortex',
    '',
    'A cortex is a browser-side building block an app loads with a script tag: a library with a',
    'documented API, a prompt for the AI that builds on it, and optionally a schema and seed data.',
    'Several apps can load the same cortex; a cortex can call a server extension.',
    '',
    `Node: ${url}`,
    `Owner: ${owner}`,
    '',
    manifestSection(owner),
    librarySection(),
    installSection(url),
    versionsSection(url),
    taskSection(),
  ].join('\n');
  const full = [
    lang && lang !== 'en' ? `Write the cortex's own user-facing text in ${lang}. These instructions stay in English.` : '',
    opts.idea ? `What it should give an app: ${opts.idea}\n` : '',
    body,
  ].filter(Boolean).join('\n');
  return { full, body };
}
