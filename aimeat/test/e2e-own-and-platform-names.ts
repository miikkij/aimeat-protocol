/**
 * @file aimeat/test/e2e-own-and-platform-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two accounts and the platform each hold an extension and a browser library of one name
 *   (services/component-address/address.ts, name-context.ts, app-name-context.ts; Jouni, 2026-12-25). The suite
 *   runs once with the setting extensions.component_names at 'shared' (the default) and once at 'own'.
 *
 *   FAILED BEFORE: a second account's install of a held name was refused, so an app could not bring an
 *   extension of a name somebody else had; and a plain name in an app was read for its visitor.
 *
 *   USES THAT STAY, the larger half of the suite: what was installed before the change (a record with no
 *   `nameSince`, which is how the earlier code stored it) goes on answering its own app, another account's
 *   app, a workflow, a schedule, a capability, an app tool, an installed package and a pinned library
 *   address after two other accounts install the same name; a redeploy of it updates it; a copied and a
 *   moved app go on reaching what they were written against.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-own-and-platform-names
 * @version-history
 *   v1.2.0 — 2026-12-26 — An app that moved goes on calling its author's own beside the platform's, and one
 *     account does not install one library under its plain and its full name.
 *   v1.1.0 — 2026-12-26 — The lists and the details answer `owner`, `full_name` and `stored_name`, and the
 *     operator switches off and removes one of two of a name while the other stays.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Kysely } from 'kysely';
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';
import { approveApp } from './helpers/app-grant.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';

type Mode = 'shared' | 'own';
type Person = Pick<RegisteredOwner, 'name' | 'token' | 'ghii'>;
type Answer = Awaited<ReturnType<typeof json<any>>>;

const stamp = Date.now().toString(36).slice(-6);
const q = encodeURIComponent;
const short = (v: unknown) => JSON.stringify(v).slice(0, 300);
const send = (who: Person | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    json(path, { method, headers: { ...(who ? { Authorization: `Bearer ${who.token}` } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ok = (r: Answer, what: string): Answer => { assert(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${short(r.body)}`); return r; };

// ── What the three install ──
const extManifest = (name: string, version: string) => JSON.stringify({
    metadata: { name, version, description: 'own and platform names e2e', author: 'e2e' },
    actions: [
        { id: 'who', method: 'POST', path: '/who', script: 'who', public: true },
        { id: 'mark', method: 'POST', path: '/mark', script: 'mark' },
    ],
    limits: { timeout_ms: 5000, max_api_calls: 5 },
});
const extScripts = (who: string) => ({
    who: `export default async function(){ return { who: '${who}' }; }`,
    mark: `export default async function(ctx){
        await ctx.memory.set('mark', { who: '${who}' });
        await ctx.files.write('mark.txt', '${Buffer.from(`file of ${who}`).toString('base64')}', { mime: 'text/plain' });
        return { who: '${who}' };
    }`,
});
const cxManifest = (name: string, version: string) => ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, '  namespace: community',
    '  visibility: public', 'spec:', `  version: "${version}"`, '  components:', '    - type: lib', '      name: v.js', '      filename: v.js', '      exports: [who]', ''].join('\n');

/** Installs the extension `name` and activates it, and answers what the install said. */
async function installExt(by: Person, name: string, says = by.name, version = '1.0.0', method: 'POST' | 'PUT' = 'POST'): Promise<any> {
    const body = { manifest: extManifest(name.split('/').pop()!, version), scripts: extScripts(says) };
    const r = ok(await send(by, method, method === 'POST' ? '/v1/extensions' : `/v1/extensions/${q(name)}`, body), `${by.name} installs ${name}`);
    const full = r.body.data.extension.full_name as string;
    ok(await send(by, 'POST', `/v1/extensions/${q(full)}/activate`, {}), `${by.name} activates ${full}`);
    return r.body.data;
}
async function installLib(by: Person, name: string, version = '1.0.0'): Promise<any> {
    const r = ok(await send(by, 'POST', '/v1/cortex', { manifest: cxManifest(name, version), libs: { 'v.js': `window.WHO = '${by.name}';` } }), `${by.name} installs the library ${name}`);
    ok(await send(by, 'POST', `/v1/cortex/${q(`${by.name}/${name}`)}/activate`, {}), `${by.name} activates the library ${name}`);
    return r.body.data;
}

// ── The apps, and what a name in one reaches ──
const page = (ext: string, lib?: string) => '<!doctype html><html><head><title>x</title>'
    + (lib ? `<script src="/v1/cortex/${lib}/libs/v.js"></script>` : '')
    + `</head><body><script>AIMEAT.data.action('${ext}', 'who');</script></body></html>`;
async function publish(by: Person, filename: string, ext: string, lib?: string): Promise<string> {
    ok(await send(by, 'POST', '/v1/apps', { filename, content: Buffer.from(page(ext, lib)).toString('base64'), name: filename, description: 'names e2e', category: 'utility' }), `publish ${filename}`);
    return `${by.name}/${filename}`;
}
const from = (app: string): Record<string, string> => ({ Referer: `${BASE}/v1/apps/${app}` });
const whoOf = (r: Answer): string => /"who":"([^"]+)"/.exec(JSON.stringify(r.body))?.[1] ?? `${r.status} ${r.body?.error?.code ?? ''}`;
/** Who answers the plain name `name`, called from `app` by `visitor` (null: nobody signed in). */
const inApp = async (app: string, name: string, visitor: Person | null) => whoOf(await send(visitor, 'POST', `/v1/ext/${name}/who`, {}, from(app)));
const direct = async (who: Person, name: string) => whoOf(await send(who, 'POST', `/v1/ext/${name}/who`, {}));
/** The library address in the served page, and whose bytes it gives. */
async function libraryOf(app: string): Promise<{ src: string; who: string }> {
    const html = await (await fetch(`${BASE}/v1/apps/${app}?mode=inline`)).text();
    const src = /src="([^"]*\/v1\/cortex\/[^"]+\/libs\/v\.js)"/.exec(html)?.[1] ?? '';
    const js = await fetch(new URL(src, BASE));
    return { src, who: /WHO = '([^']+)'/.exec(await js.text())?.[1] ?? String(js.status) };
}

// ── The node's own database: a record as the code before the change stored it ──
const provider = (process.env.AIMEAT_DB ?? 'memory') as StorageProvider;
assert(provider === 'sqlite' || provider === 'postgres-kysely', `this suite writes the node's database, and the backend is ${provider}`);
const storage = await createStorage(provider === 'sqlite' ? { provider, sqlitePath: pinnedSqlitePath() } : { provider, dbUrl: serverDbUrl() });
/** Takes the date a record got its name off, which is all that sets it apart from one stored before. */
async function asBefore(kind: 'extension' | 'cortex', name: string): Promise<void> {
    if (provider === 'sqlite') {
        const db = (storage as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): { changes: number } } } }).db;
        const done = db.prepare(`UPDATE ${kind === 'extension' ? 'extensions' : 'cortex_extensions'} SET nameSince = NULL WHERE name = ?`).run(name);
        assert(done.changes === 1, `no stored ${kind} ${name}`);
        return;
    }
    const db = (storage as unknown as { db: Kysely<any> }).db;
    const done = await db.updateTable(kind === 'extension' ? 'Extension' : 'CortexExtension').set({ nameSince: null }).where('name', '=', name).executeTakeFirst();
    assert(Number(done.numUpdatedRows) === 1, `no stored ${kind} ${name}`);
}

console.log('\n=== Own and platform names of extensions and libraries ===\n');

const op: Person = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `opnop${stamp}`);
const ann: Person = await registerOwner(BASE, `opnann${stamp}`);
const bea: Person = await registerOwner(BASE, `opnbea${stamp}`);
const carol: Person = await registerOwner(BASE, `opncarol${stamp}`);
const setNaming = async (value: Mode) => ok(await send(op, 'PUT', '/v1/admin/config', { changes: [{ path: 'extensions.component_names', value }] }), `set ${value}`);

/** Waits for a workflow run to end and answers its one step. */
async function ranStep(id: string): Promise<any> {
    const started = ok(await send(op, 'POST', `/v1/workflows/${id}/run`, { mode: 'full' }), 'run the workflow');
    const runId = started.body.data.run?.runId ?? started.body.data.runId;
    for (let i = 0; i < 60; i++) {
        const run = (await send(op, 'GET', `/v1/workflows/${id}/runs/${runId}`)).body.data;
        const state = run?.run ?? run;
        if (state && !['running', 'waiting-step'].includes(state.status)) return state.steps.ask;
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error('the workflow run did not end');
}

async function part(mode: Mode): Promise<void> {
    console.log(`\n── extensions.component_names: ${mode} ──`);
    const OLD = `old${mode}${stamp}`, OLDANN = `oldann${mode}${stamp}`, OLDLIB = `oldlib${mode}${stamp}`;
    const N = `weather${mode}${stamp}`, LIB = `skylib${mode}${stamp}`, PAIR = `pair${mode}${stamp}`, HELD = `held${mode}${stamp}`;
    const f = (name: string) => `${name}-${mode}.html`;
    const all: Array<[string, Person | null]> = [['nobody', null], ['ann', ann], ['bea', bea], ['carol', carol], ['the operator', op]];
    let oldOpApp = '', oldAnnApp = '', pkgApp = '', schedule = '', annOld = '', annNew = '', beaNew = '';

    await setNaming('shared');
    await test('before the change: an extension and a library with a plain name, and everything that names them', async () => {
        await installExt(op, OLD); await asBefore('extension', OLD);
        await installExt(ann, OLDANN); await asBefore('extension', OLDANN);
        await installLib(op, OLDLIB); await asBefore('cortex', OLDLIB);
        oldOpApp = await publish(op, f('opsown'), OLD, OLDLIB);
        oldAnnApp = await publish(ann, f('annsold'), OLD, OLDLIB);
        ok(await send(op, 'POST', '/v1/admin/capabilities/aggregate', {}), 'aggregate');
        ok(await send(op, 'POST', '/v1/capabilities', { id: `cap-${OLD}`, name: 'Old who', summary: 'says who', visibility: 'private',
            source: { type: 'extension', ref: `ext:${OLD}:who` }, callable: true, usage: 'Call it.' }), 'the capability');
        ok(await send(op, 'POST', '/v1/memory', { key: `apps.${f('opsown')}.tools`, visibility: 'public',
            value: { version: 1, tools: [{ name: 'who', description: 'says who', action_id: `ext:${OLD}:who`, inputSchema: { type: 'object' } }] } }), 'the app tool');
        ok(await send(op, 'PUT', `/v1/workflows/wf-${mode}`, { title: { en_US: 'who' }, description: { en_US: 'who' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
            steps: [{ id: 'ask', description: { en_US: 'ask' }, required_to_function: 'none', success_signal: { kind: 'deterministic', key: `who.${mode}`, op: 'nonempty' },
                action: { kind: 'extension', extension: OLD, action: 'who', result_to_key: `who.${mode}` } }] }), 'the workflow');
        const made = ok(await send(op, 'POST', '/v1/schedules', { name: `mark-${mode}`, kind: 'extension', cron: '0 6 * * *', extension_name: OLD, action_id: 'mark' }), 'the schedule');
        schedule = made.body.data.schedule?.id ?? made.body.data.id;
        const pkg = ok(await send(ann, 'POST', '/v1/packages/compose', { name: `pack-${mode}-${stamp}`, apps: [f('annsold')], description: 'An app that calls the platform', category: 'utility' }), 'compose');
        ok(await send(ann, 'PATCH', `/v1/packages/${q(pkg.body.data.packageGroupId)}`, { visibility: 'public' }), 'make it public');
        const installed = ok(await send(carol, 'POST', `/v1/packages/${q(pkg.body.data.packageGroupId)}/install`, { label: `copy ${mode}` }), 'carol installs the package');
        pkgApp = `${carol.name}/${installed.body.data.installedComponents.find((c: any) => c.type === 'app').registeredAs}`;
    });

    await setNaming(mode);
    await test('two other accounts install the same names, each as their own, and neither learns of the other', async () => {
        for (const who of [ann, bea]) {
            const other = who === ann ? bea : ann;
            // The first with POST, the second with PUT: both were refused.
            const got = await installExt(who, OLD, who.name, '1.0.0', who === ann ? 'POST' : 'PUT');
            assert(got.extension.full_name === `${who.name}/${OLD}` && got.extension.name === OLD, `${who.name}: ${short(got.extension)}`);
            assert(short(got.warnings).includes(`${who.name}/${OLD}`), `the answer says where it is: ${short(got.warnings)}`);
            assert(!JSON.stringify(got).includes(other.name), `the answer names ${other.name}`);
            const lib = await installLib(who, OLDLIB);
            assert(!JSON.stringify(lib).includes(other.name), `the library's answer names ${other.name}`);
            const reads = await send(who, 'GET', `/v1/extensions/${q(`${who.name}/${OLD}`)}`);
            assert(reads.body.data?.extension?.full_name === `${who.name}/${OLD}`, `${who.name} reads their own: ${reads.status}`);
        }
        // By its exact address one account's extension refuses the other.
        const exact = await send(bea, 'PUT', `/v1/extensions/${q(`${ann.name}/${OLD}`)}`, { manifest: extManifest(OLD, '9.9.9'), scripts: extScripts('bea') });
        expectRefusal(exact, 403);
        const kept = await send(ann, 'GET', `/v1/extensions/${q(`${ann.name}/${OLD}`)}`);
        assert(kept.body.data.extension.version === '1.0.0', `ann's version after it: ${kept.body.data.extension.version}`);
    });

    await test('the old extension goes on answering its own app, another account\'s app and an installed package, for everybody', async () => {
        for (const [who, visitor] of all) {
            for (const app of [oldOpApp, oldAnnApp, pkgApp]) {
                const got = await inApp(app, OLD, visitor);
                assert(got === op.name, `${app} for ${who}: ${got}`);
            }
        }
        const bare = await direct(carol, OLD), exact = await direct(carol, q(`${op.name}/${OLD}`));
        assert(bare === op.name && exact === op.name, `a direct call: ${bare}, ${exact}`);
    });

    await test('and its capability, app tool, workflow and schedule', async () => {
        for (const id of [`cap-${OLD}`, `ext:${OLD}:who`]) {
            const got = whoOf(await send(op, 'POST', `/v1/capabilities/${q(id)}/invoke`, { input: {} }));
            assert(got === op.name, `the capability ${id}: ${got}`);
        }
        const tool = whoOf(await send(bea, 'POST', `/v1/apps/${oldOpApp}/webmcp/tools/who`, { input: {} }));
        assert(tool === op.name, `the app tool, called by bea: ${tool}`);
        const step = await ranStep(`wf-${mode}`);
        const value = (await send(op, 'GET', `/v1/memory/who.${mode}`)).body.data?.value;
        assert(step.state === 'green' && value?.who === op.name, `the workflow: ${step.state} ${short(value)}`);
        const run = ok(await send(op, 'POST', `/v1/schedules/${schedule}/trigger`, {}), 'trigger the schedule');
        assert(run.body.data.schedule.lastRunResult === 'success', `the schedule: ${short(run.body.data.schedule)}`);
        const memory = whoOf(await json(`/v1/memory/ext:${OLD}/mark`));
        assert(memory === op.name, `what the schedule wrote, read by its plain name: ${memory}`);
    });

    await test('and its library: the plain, the pinned and the exact address, and the pages that load it', async () => {
        for (const address of [OLDLIB, `${OLDLIB}@1.0.0`, `${op.name}/${OLDLIB}`]) {
            const res = await fetch(`${BASE}/v1/cortex/${address}/libs/v.js`);
            const text = await res.text();
            assert(res.status === 200 && text.includes(op.name), `${address}: ${res.status} ${text.slice(0, 80)}`);
        }
        for (const app of [oldOpApp, oldAnnApp, pkgApp]) {
            const got = await libraryOf(app);
            // An installed package brings its own copy of the library, and its app loads that copy.
            const src = app === pkgApp ? got.src : `/v1/cortex/${OLDLIB}/libs/v.js`;
            assert(got.src === src && got.who === op.name, `${app}: ${short(got)}`);
        }
    });

    await test('a redeploy of an old extension with a plain name updates it and makes no copy', async () => {
        const up = await installExt(ann, OLDANN, `${ann.name}-2`, '1.1.0', 'PUT');
        assert(up.extension.name === OLDANN && !up.warnings, `the update: ${short(up)}`);
        assert(await storage.getExtension(`${ann.name}/${OLDANN}`) === null, 'the update made a second record');
        const got = await direct(carol, OLDANN);
        assert(got === `${ann.name}-2`, `the plain name after the update: ${got}`);
        expectRefusal(await send(ann, 'POST', '/v1/extensions', { manifest: extManifest(OLDANN, '1.2.0'), scripts: extScripts('x') }), 409);
    });

    await test('an app made before its owner\'s own install keeps the platform\'s; one made after has its owner\'s, for every visitor', async () => {
        await installExt(op, N); await installLib(op, LIB);
        annOld = await publish(ann, f('before'), N, LIB);
        for (const who of [ann, bea]) { await installExt(who, N); await installLib(who, LIB); }
        annNew = await publish(ann, f('after'), N, LIB);
        beaNew = await publish(bea, f('after'), N, LIB);
        ok(await send(ann, 'POST', '/v1/apps', { filename: f('before'), content: Buffer.from(page(N, LIB) + '<!-- 2 -->').toString('base64'), name: 'again', description: 'names e2e', category: 'utility' }), 'republish');
        for (const [who, visitor] of all) {
            for (const [app, expected] of [[annOld, op.name], [annNew, ann.name], [beaNew, bea.name]] as const) {
                const got = await inApp(app, N, visitor);
                assert(got === expected, `${app} for ${who}: ${got}`);
            }
        }
        // An app's own session says which app it is without the page's address.
        for (const [app, expected] of [[annNew, ann.name], [beaNew, bea.name]] as const) {
            for (const visitor of [bea, carol]) {
                const grant = await approveApp(BASE, { app, scope: 'ext:invoke', token: visitor.token });
                const got = await direct({ ...visitor, token: grant.access_token }, N);
                assert(got === expected, `${app} by its own session for ${visitor.name}: ${got}`);
            }
        }
        const plain = await direct(carol, N);
        assert(plain === op.name, `an account that has none has the platform's: ${plain}`);
    });

    await test('its library, the extension\'s memory and its files follow the same name', async () => {
        for (const [app, src, expected] of [[annOld, LIB, op.name], [annNew, `${ann.name}/${LIB}`, ann.name], [beaNew, `${bea.name}/${LIB}`, bea.name]] as const) {
            const got = await libraryOf(app);
            assert(got.src === `/v1/cortex/${src}/libs/v.js` && got.who === expected, `the library in ${app}: ${short(got)}`);
        }
        for (const who of [op, ann, bea]) ok(await send(who, 'POST', `/v1/ext/${q(`${who.name}/${N}`)}/mark`, {}), `${who.name} writes a mark`);
        for (const [app, expected] of [[annOld, op.name], [annNew, ann.name], [beaNew, bea.name]] as const) {
            for (const [who, visitor] of all) {
                const got = whoOf(await send(visitor, 'GET', `/v1/memory/ext:${N}/mark`, undefined, from(app)));
                assert(got === expected, `ext:${N} in ${app} for ${who}: ${got}`);
            }
        }
        // ann opens bea's app: its extension writes a file for ann, and the app reads that one, not her own extension's.
        const wrote = whoOf(await send(ann, 'POST', `/v1/ext/${N}/mark`, {}, from(beaNew)));
        assert(wrote === bea.name, `bea's app ran ${wrote}`);
        const inBeas = await send(ann, 'GET', `/v1/storage/${q(`ext/${N}/mark.txt`)}`, undefined, from(beaNew));
        const inAnns = await send(ann, 'GET', `/v1/storage/${q(`ext/${N}/mark.txt`)}`, undefined, from(annNew));
        assert(inBeas.text === `file of ${bea.name}` && inAnns.text === `file of ${ann.name}`, `the files: ${inBeas.text.slice(0, 120)} / ${inAnns.text.slice(0, 120)}`);
    });

    await test('a capability and an app tool made after the own install are the owner\'s too', async () => {
        ok(await send(ann, 'POST', '/v1/capabilities', { id: `cap-${N}`, name: 'Own who', summary: 'says who', visibility: 'private',
            source: { type: 'extension', ref: `ext:${N}:who` }, callable: true, usage: 'Call it.' }), 'the capability');
        const got = whoOf(await send(ann, 'POST', `/v1/capabilities/${q(`cap-${N}`)}/invoke`, { input: {} }));
        assert(got === ann.name, `the capability: ${got}`);
        ok(await send(op, 'POST', '/v1/admin/capabilities/aggregate', {}), 'aggregate');
        for (const [app, expected] of [[f('after'), ann.name]] as const) {
            ok(await send(ann, 'POST', '/v1/memory', { key: `apps.${app}.tools`, visibility: 'public',
                value: { version: 1, tools: [{ name: 'who', description: 'says who', action_id: `ext:${N}:who`, inputSchema: { type: 'object' } }] } }), 'the app tool');
            const tool = whoOf(await send(bea, 'POST', `/v1/apps/${ann.name}/${app}/webmcp/tools/who`, { input: {} }));
            assert(tool === expected, `the tool of ${app}, called by bea: ${tool}`);
        }
    });

    await test('a name only two accounts hold: each has their own, and a third is told of neither', async () => {
        const first = await installExt(ann, PAIR), second = await installExt(bea, PAIR);
        const stored = async (name: string) => (await storage.getExtension(name))?.installedBy ?? null;
        assert(await stored(PAIR) === (mode === 'shared' ? ann.name : null), `the plain name: ${await stored(PAIR)}`);
        assert(await stored(`${bea.name}/${PAIR}`) === bea.name, 'bea has her own');
        assert(!JSON.stringify(second).includes(ann.name) && !JSON.stringify(first).includes(bea.name), 'an install answer names the other holder');
        const r = await send(carol, 'POST', `/v1/ext/${PAIR}/who`, {});
        if (mode === 'shared') assert(whoOf(r) === ann.name, `the first holder keeps the plain name: ${whoOf(r)}`);
        else expectRefusal(r, 404);
        const detail = await send(carol, 'GET', `/v1/extensions/${PAIR}`);
        assert(!r.text.includes(bea.name) && !detail.text.includes(bea.name), 'carol is told of bea');
        if (mode === 'own') assert(!r.text.includes(ann.name) && !detail.text.includes(ann.name), 'carol is told of ann');
        // The page of an app made after is its owner's either way.
        const app = await publish(bea, f('pair'), PAIR);
        for (const [who, visitor] of all) assert(await inApp(app, PAIR, visitor) === bea.name, `bea's app for ${who}: ${await inApp(app, PAIR, visitor)}`);
    });

    await test('a copied app and a moved one go on reaching what they were written against', async () => {
        // bea holds the name first, so nothing but the app's own history leads to ann's.
        await installExt(bea, `${bea.name}/${HELD}`, bea.name, '1.0.0', 'PUT');
        await installExt(ann, `${ann.name}/${HELD}`, ann.name, '1.0.0', 'PUT');
        const app = await publish(ann, f('goes'), HELD);
        ok(await send(ann, 'PATCH', `/v1/apps/${f('goes')}`, { forkable: true }), 'allow copies');
        ok(await send(carol, 'POST', `/v1/apps/${app}/fork`, { new_filename: f('copy') }), 'carol copies it');
        const id = (await storage.getAppIdentityByName(ann.name, f('goes')))!.appId;
        ok(await send(ann, 'POST', `/v1/apps/${id}/transfer`, { to: carol.name }), 'offer the app');
        ok(await send(carol, 'POST', `/v1/apps/${id}/transfer/accept`, {}), 'carol takes it');
        for (const [who, visitor] of all.filter(([, p]) => p !== bea)) {
            for (const file of [f('copy'), f('goes')]) {
                const got = await inApp(`${carol.name}/${file}`, HELD, visitor);
                assert(got === ann.name, `${file} for ${who}: ${got}`);
            }
        }
    });

    await test('an app made after its author\'s own install goes on calling the author\'s when it moves to another account', async () => {
        const app = f('gift');
        await publish(ann, app, N, LIB);
        const id = (await storage.getAppIdentityByName(ann.name, app))!.appId;
        ok(await send(ann, 'POST', `/v1/apps/${id}/transfer`, { to: carol.name }), 'offer the app');
        ok(await send(carol, 'POST', `/v1/apps/${id}/transfer/accept`, {}), 'carol takes it');
        for (const [who, visitor] of all) {
            const got = await inApp(`${carol.name}/${app}`, N, visitor);
            assert(got === ann.name, `${app} for ${who}: ${got}`);
        }
        const lib = await libraryOf(`${carol.name}/${app}`);
        assert(lib.who === ann.name, `its library: ${short(lib)}`);
        const plain = await direct(carol, N);
        assert(plain === op.name, `outside the app the plain name stays the platform's: ${plain}`);
    });

    await test('an account that holds a library under the plain name does not install it again under the full one', async () => {
        const full = `${op.name}/${LIB}`;
        const install = (by: Person, name: string) => send(by, 'POST', '/v1/cortex', { manifest: cxManifest(name, '2.0.0'), libs: { 'v.js': "window.WHO = 'twice';" } });
        for (const name of [LIB, full]) {
            const again = await install(op, name);
            assert(again.status === 409 && String(again.body.error?.message).includes('already installed'), `${name}: ${again.status} ${short(again.body)}`);
        }
        const listed = ok(await send(op, 'GET', '/v1/cortex?limit=500'), 'the operator\'s list').body.data;
        const mine = (listed.extensions ?? listed.items ?? listed).filter((c: any) => c.full_name === full);
        assert(mine.length === 1 && mine[0].version === '1.0.0', `one record under ${full}: ${short(mine)}`);
        for (const address of [LIB, full]) {
            const js = await (await fetch(`${BASE}/v1/cortex/${address}/libs/v.js`)).text();
            assert(js.includes(op.name), `${address} keeps its bytes: ${js.slice(0, 80)}`);
        }
    });

    await test('the lists and the details say which is whose and what each is stored under; the operator acts on one and the other stays', async () => {
        // bea first, then the operator: with 'shared' the plain name is hers, with 'own' it is the operator's.
        const TWO = `two${mode}${stamp}`, TWOLIB = `twolib${mode}${stamp}`;
        for (const who of [bea, op]) { await installExt(who, TWO); await installLib(who, TWOLIB); }
        const plain = mode === 'shared' ? bea : op;
        const storedBy = (who: Person, name: string) => (who === plain ? name : `${who.name}/${name}`);
        const extRows = (await send(op, 'GET', '/v1/extensions')).body.data.extensions.filter((e: any) => e.name === TWO);
        const libRows = (await send(op, 'GET', '/v1/cortex')).body.data.extensions.filter((e: any) => String(e.name).endsWith(TWOLIB));
        assert(extRows.length === 2 && libRows.length === 2, `the rows: ${extRows.length} and ${libRows.length}`);
        for (const who of [bea, op]) {
            const ext = { owner: who.name, full_name: `${who.name}/${TWO}`, stored_name: storedBy(who, TWO) };
            const lib = { owner: who.name, full_name: `${who.name}/${TWOLIB}`, stored_name: storedBy(who, TWOLIB) };
            const same = (row: any, want: typeof ext) => Object.entries(want).every(([k, v]) => row?.[k] === v);
            assert(extRows.some((r: any) => same(r, ext)), `the extension list for ${who.name}: ${short(extRows)}`);
            // The cortex list goes on answering the stored name as `name`.
            assert(libRows.some((r: any) => same(r, lib) && r.name === lib.stored_name), `the library list for ${who.name}: ${short(libRows)}`);
            const detail = (await send(op, 'GET', `/v1/extensions/${q(ext.full_name)}`)).body.data.extension;
            const libDetail = (await send(op, 'GET', `/v1/cortex/${q(lib.full_name)}`)).body.data;
            assert(same(detail, ext) && detail.name === TWO, `the detail of ${ext.full_name}: ${short(detail)}`);
            assert(same(libDetail, lib) && libDetail.name === TWOLIB, `the detail of ${lib.full_name}: ${short(libDetail)}`);
        }
        // A scheduler job and the memory area carry the stored name.
        const hers = storedBy(bea, TWO);
        const job = ok(await send(bea, 'POST', '/v1/schedules', { name: `two-${mode}`, kind: 'extension', cron: '0 6 * * *', extension_name: `${bea.name}/${TWO}`, action_id: 'mark' }), 'the schedule');
        const named = job.body.data.schedule?.extensionName ?? job.body.data.extensionName;
        assert(named === hers, `the job names ${named}, and the extension is stored as ${hers}`);
        ok(await send(bea, 'POST', `/v1/ext/${q(`${bea.name}/${TWO}`)}/mark`, {}), 'bea writes a mark');
        assert(whoOf(await json(`/v1/memory/${q(`ext:${hers}`)}/mark`)) === bea.name, `the memory area ext:${hers}`);

        const state = async (kind: 'extensions' | 'cortex', who: Person, name: string) => {
            const r = await send(op, 'GET', `/v1/${kind}/${q(`${who.name}/${name}`)}`);
            return r.status === 200 ? (r.body.data.extension ?? r.body.data).status : r.status;
        };
        for (const [kind, name] of [['extensions', TWO], ['cortex', TWOLIB]] as const) {
            ok(await send(op, 'POST', `/v1/${kind}/${q(`${bea.name}/${name}`)}/deactivate`, {}), `switch off bea's ${kind}`);
            assert(await state(kind, bea, name) === 'inactive' && await state(kind, op, name) === 'active', `after the switch: ${await state(kind, bea, name)}, ${await state(kind, op, name)}`);
            ok(await send(op, 'DELETE', `/v1/${kind}/${q(`${bea.name}/${name}`)}`), `remove bea's ${kind}`);
            assert(await state(kind, bea, name) === 404 && await state(kind, op, name) === 'active', `after the remove: ${await state(kind, bea, name)}, ${await state(kind, op, name)}`);
        }
    });

    if (mode === 'own') {
        await test('a free name: an account always gets its own, and the operator the plain one', async () => {
            const FREE = `free${stamp}`;
            const mine = await installExt(carol, FREE);
            assert(mine.extension.full_name === `${carol.name}/${FREE}` && await storage.getExtension(FREE) === null, `carol's: ${short(mine.extension)}`);
            await installExt(op, FREE);
            assert((await storage.getExtension(FREE))?.installedBy === op.name, 'the operator has the plain name');
            const got = [await direct(carol, FREE), await direct(bea, FREE)];
            assert(got[0] === carol.name && got[1] === op.name, `carol's own calls and bea's: ${got.join(', ')}`);
        });
    }
}

try {
    await part('shared');
    await part('own');
} finally {
    await setNaming('shared');
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
}
finish();
