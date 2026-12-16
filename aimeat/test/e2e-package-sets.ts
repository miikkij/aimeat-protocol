/**
 * @file e2e-package-sets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The set composer and a set installed by its buyer (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e,
 *   section 4; package sale design, phase 4). Apps declare their workspace in an aimeat-workspace block;
 *   compose-set turns them into one package per app and an install bundle; a second owner installs the
 *   set for themselves, and each installed app reads where its workspace was made.
 * @structure
 *   - Phase 1: the declaration at publish: a usable one is stored, a broken one is refused (422)
 *   - Phase 2: the dry run: questions, the workspace joined on its contract, the crew, nothing written
 *   - Phase 3: a quiet mistake (one contract, two manifests) is listed by the dry run and refused for real
 *   - Phase 4: the set is written; composing again adds a version to each package and to the set
 *   - Phase 5: the buyer installs it: plan, install, organisms and workspaces, each app told where its
 *     workspace is, and installing again makes nothing twice
 *   - Phase 6: an agent without organism:write cannot install a set that makes organisms
 *   - Phase 7: a package skill that asks for the set's organism: refused wider values, the approval, the
 *     share once the organism exists, and the owner's later choice kept
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-sets
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the three refused publishes leave the filename off the author's app list.
 *   v1.2.0 — 2026-12-14 — Phase 7: a skill component's `meta.skill.visibility: "organism"` (fourth chat walk C5).
 *   v1.1.0 — 2026-10-10 — Phase 4: a refusal only the write found (an invalid visibility) is refused
 *     before any app package gets a version (secaudit 2026-10-10, I20).
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 4).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}
const authed = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

async function newOwner(name: string): Promise<string> {
    return (await registerOwner(BASE, name)).token;
}
async function newAgent(ownerToken: string, owner: string, name: string, scopes: string[]): Promise<string> {
    const reg = await json('/v1/agents', { method: 'POST', headers: authed(ownerToken), body: JSON.stringify({ name, owner, capabilities: ['memory'], model: 'test-model', scopes }) });
    assert(reg.status === 201, `agent ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: await signMsg(reg.body.data.private_key, gaii + timestamp) }) });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.token as string;
}

const stamp = Date.now() % 1000000;
const author = `setauthor${stamp}`;
const buyer = `setbuyer${stamp}`;
let authorToken = '';
let buyerToken = '';
const SHOP = `sets-shop-${stamp}.html`;
const BACK = `sets-back-${stamp}.html`;
const ODD = `sets-odd-${stamp}.html`;
const SET = `sets-kit-${stamp}`;
const CONTRACT = `acme.orders${stamp}/1`;

const MANIFEST = (type: string) => ({
    objectTypes: [{ name: type, schemaRef: `schema:${type}@1`, namespace: 'orders', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }],
});
const WORKSPACE = (type: string) => ({ workspaces: [{ contract: CONTRACT, name: 'Orders', manifest: MANIFEST(type), schemas: { orders: { type: 'object', properties: { item: { type: 'string' } } } } }] });
const CONFIG = { type: 'object', properties: { shop_name: { type: 'string', title: 'Shop name' }, currency: { type: 'string', default: 'EUR' } }, required: ['shop_name'] };
const CREW = {
    agent_name: 'clerk', readme_md: '# Clerk', process: 'sequential',
    agents: [{ role: 'Clerk', goal: 'Write down orders.', backstory: 'You keep the books.', allow_delegation: false }],
    tasks: [{ id: 'note', description: 'Note the order: {{ctx.prompt}}', expected_output: 'The order.', agent: 'Clerk' }],
};
const page = (title: string, blocks: string[]) => `<!DOCTYPE html><html><head><title>${title}</title>${blocks.join('')}</head><body><h1>${title}</h1></body></html>`;
const block = (id: string, v: unknown) => `<script type="application/json" id="${id}">${typeof v === 'string' ? v : JSON.stringify(v)}</script>`;

async function publish(token: string, filename: string, html: string) {
    return json('/v1/apps', {
        method: 'POST', headers: authed(token),
        body: JSON.stringify({ filename, content: b64(html), name: filename.replace('.html', ''), description: 'A set fixture', category: 'utility', tags: ['sets'] }),
    });
}
const composeSet = (body: Record<string, unknown>) => json('/v1/packages/compose-set', { method: 'POST', headers: authed(authorToken), body: JSON.stringify(body) });
const versionsOf = async (group: string) => (await json(`/v1/packages/${encodeURIComponent(group)}/versions`, { headers: authed(authorToken) })).body.data?.versions?.length ?? 0;

console.log('\n═══ Package sets E2E ═══');
console.log('\nPhase 1 — The workspace declaration at publish');

await test('Register the author and the buyer', async () => {
    authorToken = await newOwner(author);
    buyerToken = await newOwner(buyer);
    assert(!!authorToken && !!buyerToken, 'both tokens');
});

await test('A declaration that is not usable is refused at publish, naming why', async () => {
    const notJson = await publish(authorToken, `sets-bad-${stamp}.html`, page('Bad', [block('aimeat-workspace', '{ not json')]));
    assert(notJson.status === 422 && notJson.body.error?.code === 'APP_WORKSPACE_INVALID' && /not JSON/.test(notJson.body.error?.message), `not JSON: ${notJson.status} ${JSON.stringify(notJson.body)}`);
    const twice = await publish(authorToken, `sets-bad-${stamp}.html`, page('Bad', [block('aimeat-workspace', { workspaces: [WORKSPACE('order').workspaces[0], WORKSPACE('order').workspaces[0]] })]));
    assert(twice.status === 422 && /declared twice/.test(twice.body.error?.message), `a contract twice: ${twice.status} ${JSON.stringify(twice.body)}`);
    const noTypes = await publish(authorToken, `sets-bad-${stamp}.html`, page('Bad', [block('aimeat-workspace', { workspaces: [{ contract: CONTRACT, name: 'Orders', manifest: { objectTypes: [] } }] })]));
    const listed = await json('/v1/apps', { headers: authed(authorToken) });
    assert(listed.status === 200 && !(listed.body.data.apps ?? []).some((a: any) => a.filename === `sets-bad-${stamp}.html`), 'a refused publish is listed');
    assert(noTypes.status === 422 && noTypes.body.error?.code === 'APP_WORKSPACE_INVALID', `a manifest provisioning refuses: ${noTypes.status} ${JSON.stringify(noTypes.body)}`);
});

await test('Three apps publish: the shop (config) and the back office (crew) declare one workspace; a third declares it differently', async () => {
    for (const [f, html] of [
        [SHOP, page('Shop', [block('aimeat-config', CONFIG), block('aimeat-workspace', WORKSPACE('order'))])],
        [BACK, page('Back office', [block('aimeat-crews', [CREW]), block('aimeat-workspace', WORKSPACE('order'))])],
        [ODD, page('Odd', [block('aimeat-workspace', WORKSPACE('invoice'))])],
    ] as const) {
        const r = await publish(authorToken, f, html);
        assert(r.status === 201, `publish ${f}: ${r.status} ${JSON.stringify(r.body)}`);
    }
});

console.log('\nPhase 2 — The dry run');

let bundle: any = null;
await test('The dry run answers the questions, the workspace joined on its contract and the crew, and writes nothing', async () => {
    const r = await composeSet({ name: SET, apps: [SHOP, BACK], title: 'Shop kit', dry_run: true });
    assert(r.status === 200 && r.body.data.dry_run === true && r.body.data.problems.length === 0, `dry run: ${r.status} ${JSON.stringify(r.body)}`);
    const d = r.body.data;
    const q = (d.questions as any[]).find(x => x.field === 'shop_name');
    assert(q?.required === true && q?.component === SHOP && !(d.questions as any[]).some(x => x.field === 'currency' && x.required), `questions: ${JSON.stringify(d.questions)}`);
    bundle = d.bundle;
    assert(bundle.packages.length === 2 && bundle.organisms.length === 1 && bundle.organisms[0].name === 'Shop kit', `bundle: ${JSON.stringify(bundle)}`);
    const ws = bundle.organisms[0].workspaces;
    assert(ws.length === 1 && ws[0].contract === CONTRACT && ws[0].schemas?.orders, `one shared workspace: ${JSON.stringify(ws)}`);
    assert(bundle.agents.length === 1 && bundle.agents[0].agent === 'clerk' && bundle.agents[0].app === BACK, `the crew: ${JSON.stringify(bundle.agents)}`);
    assert(d.not_carried.includes('screenshots') && Array.isArray(d.capabilities.apps) && d.capabilities.apps.length === 2, `not carried and capabilities: ${JSON.stringify({ n: d.not_carried, c: d.capabilities })}`);
    assert(await versionsOf(`${SET}::${author}`) === 0, 'nothing written');
});

await test('Defaults fill a question, and defaults for a field the app does not declare are a problem', async () => {
    const r = await composeSet({ name: SET, apps: [SHOP, BACK], dry_run: true, defaults: { [SHOP]: { shop_name: 'Acme' } } });
    assert(!(r.body.data.questions as any[]).some(x => x.field === 'shop_name'), `answered by the default: ${JSON.stringify(r.body.data.questions)}`);
    const bad = await composeSet({ name: SET, apps: [SHOP, BACK], dry_run: true, defaults: { [SHOP]: { nope: 1 }, [BACK]: { x: 1 } } });
    assert(bad.body.data.problems.length === 2, `two problems: ${JSON.stringify(bad.body.data.problems)}`);
});

console.log('\nPhase 3 — A quiet mistake is refused');

await test('One contract with two manifests is listed by the dry run, and the real call writes nothing', async () => {
    const dry = await composeSet({ name: SET, apps: [SHOP, ODD], dry_run: true });
    assert((dry.body.data.problems as string[]).some(p => p.includes(CONTRACT) && p.includes('different manifests')), `listed: ${JSON.stringify(dry.body.data.problems)}`);
    const real = await composeSet({ name: SET, apps: [SHOP, ODD] });
    assert(real.status === 409 && real.body.error?.code === 'SET_HAS_PROBLEMS', `refused: ${real.status} ${JSON.stringify(real.body)}`);
    assert(await versionsOf(`${SET}::${author}`) === 0 && await versionsOf(`sets-odd-${stamp}::${author}`) === 0, 'nothing written');
});

console.log('\nPhase 4 — The set is written');

const shopGroup = `sets-shop-${stamp}::${author}`;
await test('compose-set writes one package per app and the set; again, a new version of each', async () => {
    const r = await composeSet({ name: SET, apps: [SHOP, BACK], title: 'Shop kit', visibility: 'public', defaults: { [SHOP]: { shop_name: 'Acme' } } });
    assert(r.status === 201 && r.body.data.set.group_id === `${SET}::${author}` && r.body.data.set.new_version === false, `written: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.packages.every((p: any) => p.version && p.new_version === false), `packages: ${JSON.stringify(r.body.data.packages)}`);
    const again = await composeSet({ name: SET, apps: [SHOP, BACK], title: 'Shop kit', visibility: 'public', defaults: { [SHOP]: { shop_name: 'Acme' } } });
    assert(again.status === 201 && again.body.data.set.new_version === true && again.body.data.packages.every((p: any) => p.new_version === true), `again: ${JSON.stringify(again.body.data)}`);
    assert(await versionsOf(shopGroup) === 2 && await versionsOf(`${SET}::${author}`) === 2, 'two versions each');
});

await test('A refusal only the write found is a problem of the plan: no app package gets a version (secaudit 2026-10-10, I20)', async () => {
    // The bundle's own write refused the visibility, after each app's package had been published as
    // a new version (addPackageVersion keeps the group's visibility and never read the value).
    const other = `sets-other-${stamp}`;
    const real = await composeSet({ name: other, apps: [SHOP, BACK], visibility: 'everyone', defaults: { [SHOP]: { shop_name: 'Acme' } } });
    const counts = [await versionsOf(shopGroup), await versionsOf(`sets-back-${stamp}::${author}`), await versionsOf(`${other}::${author}`)];
    assert(counts.join() === '2,2,0', `no app package got a version and no set was written: ${counts.join()} (${real.status} ${real.body.error?.code})`);
    assert(real.status === 409 && real.body.error?.code === 'SET_HAS_PROBLEMS', `refused: ${real.status} ${JSON.stringify(real.body)}`);
    const dry = await composeSet({ name: other, apps: [SHOP, BACK], visibility: 'everyone', defaults: { [SHOP]: { shop_name: 'Acme' } }, dry_run: true });
    assert((dry.body.data?.problems as string[] ?? []).some(p => /visibility/.test(p)), `the dry run lists it: ${dry.status} ${JSON.stringify(dry.body)}`);
});

console.log('\nPhase 5 — The buyer installs the set');

const install = (token: string, body: Record<string, unknown>) =>
    json(`/v1/packages/${encodeURIComponent(`${SET}::${author}`)}/install`, { method: 'POST', headers: authed(token), body: JSON.stringify({ label: 'Kit', ...body }) });
let record: any = null;
await test('The plan names the packages and the organism, and makes nothing', async () => {
    const r = await install(buyerToken, { dry_run: true, organism_names: { main: 'My shop' } });
    assert(r.status === 200 && r.body.data.set === true && r.body.data.packages.length === 2 && r.body.data.problems.length === 0, `plan: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.organisms[0].name === 'My shop', `the buyer's name: ${JSON.stringify(r.body.data.organisms)}`);
    const inst = await json('/v1/instances', { headers: authed(buyerToken) });
    assert(((inst.body.data.instances ?? []) as any[]).length === 0, 'nothing installed');
});

await test('The install makes both packages, the organism and the workspace, and tells each app where it is', async () => {
    const r = await install(buyerToken, { organism_names: { main: 'My shop' } });
    assert(r.status === 201 && r.body.data.set === true, `install: ${r.status} ${JSON.stringify(r.body)}`);
    record = r.body.data.record;
    const org = record.organisms.main;
    assert(org?.id && Object.values(org.workspaces).length === 1, `organism: ${JSON.stringify(record.organisms)}`);
    const wsId = Object.values(org.workspaces)[0] as string;
    const list = await json(`/v1/organisms/${encodeURIComponent(org.id)}/workspaces`, { headers: authed(buyerToken) });
    assert(list.status === 200 && JSON.stringify(list.body).includes(wsId), `the workspace exists: ${list.status} ${JSON.stringify(list.body).slice(0, 400)}`);
    for (const step of Object.values(record.packages) as any[]) {
        const inst = await json(`/v1/instances/${step.instance_id}`, { headers: authed(buyerToken) });
        const app = (inst.body.data.installedComponents as any[]).find(c => c.type === 'app');
        const cfg = await json(`/v1/apps/${buyer}/${encodeURIComponent(app.registeredAs)}/config`);
        const link = cfg.body.data.workspaces?.[CONTRACT];
        assert(link?.organism_id === org.id && link?.workspace_id === wsId, `${app.registeredAs} knows its workspace: ${JSON.stringify(cfg.body.data)}`);
    }
});

await test('Installing the set again makes nothing twice', async () => {
    const r = await install(buyerToken, {});
    assert(r.status === 201 && r.body.data.record.organisms.main.id === record.organisms.main.id && r.body.data.record.runs === 2, `again: ${r.status} ${JSON.stringify(r.body)}`);
    assert(Object.values(r.body.data.record.packages).every((p: any) => p.result === 'present'), `packages present: ${JSON.stringify(r.body.data.record.packages)}`);
});

// Decision 10 of the app catalogue plan (2026-12-03): one organism per key. A second set naming the same
// organism key joins the organism the first one made, and its workspace of the same key is the same one.
// Someone who does not run that organism gets their own (B8).
await test('A second set with the same organism key joins the buyer\'s organism; another person gets their own (B8)', async () => {
    const SET2 = `sets-kit2-${stamp}`;
    const w = await composeSet({ name: SET2, apps: [SHOP, BACK], title: 'Shop kit 2', visibility: 'public', defaults: { [SHOP]: { shop_name: 'Acme' } } });
    assert(w.status === 201, `second set: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const install2 = (token: string) => json(`/v1/packages/${encodeURIComponent(`${SET2}::${author}`)}/install`, { method: 'POST', headers: authed(token), body: JSON.stringify({ label: 'Kit 2' }) });
    const mine = await install2(buyerToken);
    assert(mine.status === 201, `buyer's second set: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
    const org2 = mine.body.data.record.organisms.main;
    assert(org2?.id === record.organisms.main.id, `joined, not a second organism: ${org2?.id} vs ${record.organisms.main.id}`);
    assert(sameJson(org2.workspaces, record.organisms.main.workspaces), `the same workspace: ${JSON.stringify(org2.workspaces)} vs ${JSON.stringify(record.organisms.main.workspaces)}`);
    const theirs = await install2(authorToken);
    assert(theirs.status === 201 && theirs.body.data.record.organisms.main.id !== record.organisms.main.id, `another person's own organism: ${theirs.status} ${JSON.stringify(theirs.body?.data?.record?.organisms ?? theirs.body?.error)}`);
});

console.log('\nPhase 6 — Refusals');

await test('An agent of the buyer without organism:write cannot install a set that makes organisms', async () => {
    const agent = await newAgent(buyerToken, buyer, 'setter', ['packages:write', 'packages:install-code', 'memory:read']);
    const r = await install(agent, {});
    assert(r.status === 403 && r.body.error?.code === 'SCOPE_DENIED' && /organism:write/.test(r.body.error?.message), `refused: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('A stranger cannot compose a set from the author\'s apps', async () => {
    const r = await json('/v1/packages/compose-set', { method: 'POST', headers: authed(buyerToken), body: JSON.stringify({ name: `steal-${stamp}`, apps: [SHOP], dry_run: true }) });
    assert(r.status === 404, `expected 404, got ${r.status}`);
});

console.log('\nPhase 7 — A package skill for the members of the set\'s place (fourth chat walk C5)');

// Corp Pack's staff workspace told every member's AI to load the package's skills, and the install had
// made each of them the owner's alone. A skill component now asks for the organism its set makes.
const GUIDED = `sets-guided-${stamp}`;
const GUIDED_KIT = `sets-guided-kit-${stamp}`;
const TEAM_GUIDE = `team-guide-${stamp}`;
const OWN_GUIDE = `own-guide-${stamp}`;
const GUIDED_APP = `guided-${stamp}.html`;
const skillMd = (name: string) => `---\nname: ${name}\ndescription: How the team uses the guided app, for every member's AI. Use whenever operating the guided app.\n---\n# ${name}\n\nOpen the app and follow its steps.\n`;
const skillComp = (name: string, extra: Record<string, unknown> = {}) => ({
    id: `skill-${name}`, type: 'skill', label: name, content: JSON.stringify({ files: { 'SKILL.md': skillMd(name) } }),
    dependencies: [GUIDED_APP], meta: { skill: { bindsTo: GUIDED_APP, ...extra } },
});
const writePkg = (name: string, components: unknown[]) => json('/v1/packages', {
    method: 'POST', headers: authed(authorToken),
    body: JSON.stringify({ name, description: 'A guided fixture', category: 'utility', visibility: 'public', status: 'published', components }),
});
const kitBundle = (key: string, skillOrganism: string) => ({
    spec: 'aimeat.install-bundle/1', name: 'Guided kit',
    packages: [{ group_id: `${GUIDED}::${author}`, mode: 'managed' }],
    organisms: [{ key, name: 'Crew', workspaces: [{ key: 'notes', name: 'Notes', manifest: MANIFEST(`note${skillOrganism}`) }] }],
    agents: [],
});
const skillOf = async (name: string) => {
    const r = await json(`/v1/skills/${encodeURIComponent(name)}?scope=user`, { headers: authed(buyerToken) });
    return { status: r.status, visibility: (r.body.data?.skill ?? r.body.data)?.visibility as string | undefined };
};

await test('A package write refuses a skill visibility other than "organism": a package never makes a skill public', async () => {
    const r = await writePkg(`sets-public-${stamp}`, [
        { id: GUIDED_APP, type: 'app', label: 'Guided', content: page('Guided', []), dependencies: [] },
        skillComp(`public-guide-${stamp}`, { visibility: 'public' }),
    ]);
    assert(r.status === 400 && String(r.body.error?.message ?? '').includes('SKILL_VISIBILITY'), `refused: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
});

await test('The package with a skill for the members is written, and its sheet names that guide apart', async () => {
    const r = await writePkg(GUIDED, [
        { id: GUIDED_APP, type: 'app', label: 'Guided', content: page('Guided', []), dependencies: [] },
        skillComp(TEAM_GUIDE, { visibility: 'organism', organism: 'crew' }),
        skillComp(OWN_GUIDE),
    ]);
    assert(r.status === 201, `written: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
    const got = await json(`/v1/packages/${encodeURIComponent(`${GUIDED}::${author}`)}`, { headers: authed(buyerToken) });
    const sheet = got.body.data?.sheet ?? got.body.data?.package?.sheet;
    assert(sameJson(sheet?.guidesForMembers, [TEAM_GUIDE]) && sheet?.guides?.length === 2, `the sheet: ${JSON.stringify(sheet).slice(0, 500)}`);
});

await test('A bundle whose package asks for an organism it does not make is refused, naming the key', async () => {
    const r = await writePkg(`sets-guided-bad-${stamp}`, [{ id: 'install-bundle', type: 'memory', label: 'Install bundle', content: JSON.stringify(kitBundle('team', 'a')), dependencies: [] }]);
    const said = String(r.body.error?.message ?? '');
    assert(r.status === 400 && said.includes('"crew"') && said.includes('meta.skill.organism'), `refused: ${r.status} ${JSON.stringify(r.body).slice(0, 600)}`);
});

const kitInstall = (body: Record<string, unknown>) =>
    json(`/v1/packages/${encodeURIComponent(`${GUIDED_KIT}::${author}`)}/install`, { method: 'POST', headers: authed(buyerToken), body: JSON.stringify({ label: 'Guided kit', ...body }) });
let guidedRecord: any = null;
await test('The approval shows it: the package dry run marks the skill, the set plan names the skill and the place', async () => {
    const w = await writePkg(GUIDED_KIT, [{ id: 'install-bundle', type: 'memory', label: 'Install bundle', content: JSON.stringify(kitBundle('crew', 'b')), dependencies: [] }]);
    assert(w.status === 201, `the set: ${w.status} ${JSON.stringify(w.body).slice(0, 500)}`);
    const dry = await json(`/v1/packages/${encodeURIComponent(`${GUIDED}::${author}`)}/install`, { method: 'POST', headers: authed(buyerToken), body: JSON.stringify({ dry_run: true }) });
    const skills = (dry.body.data?.preview ?? dry.body.data)?.capabilities?.skills as any[] | undefined;
    const team = skills?.find(s => s.name === TEAM_GUIDE);
    const own = skills?.find(s => s.name === OWN_GUIDE);
    assert(team?.visible_to?.organism === 'crew' && own && !own.visible_to, `the capabilities: ${dry.status} ${JSON.stringify(skills ?? dry.body).slice(0, 500)}`);
    const plan = await kitInstall({ dry_run: true, organism_names: { crew: 'Our crew' } });
    const named = plan.body.data?.skills_for_members as any[] | undefined;
    assert(named?.length === 1 && named[0].skill === TEAM_GUIDE && named[0].organism === 'crew' && named[0].place === 'Our crew', `the plan: ${plan.status} ${JSON.stringify(plan.body.data ?? plan.body).slice(0, 600)}`);
});

await test('The set install shares that skill with the organism it made, and only that one', async () => {
    const r = await kitInstall({ organism_names: { crew: 'Our crew' } });
    assert(r.status === 201, `install: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
    guidedRecord = r.body.data.record;
    const orgId = guidedRecord.organisms.crew?.id;
    const step = guidedRecord.skills_shared?.[`${GUIDED}::${author}/${TEAM_GUIDE}`];
    assert(!!orgId && step?.result === 'shared' && step.organism_id === orgId, `recorded: ${JSON.stringify(guidedRecord.skills_shared)}`);
    const team = await skillOf(TEAM_GUIDE);
    assert(team.status === 200 && team.visibility === `organism:${orgId}`, `the members' AI may read it: ${JSON.stringify(team)}`);
    const own = await skillOf(OWN_GUIDE);
    assert(own.status === 200 && own.visibility === 'owner', `the other skill stays the owner's: ${JSON.stringify(own)}`);
});

await test('The owner\'s later choice stands: installing the set again does not open the skill again', async () => {
    const closed = await json(`/v1/skills/${encodeURIComponent(TEAM_GUIDE)}`, { method: 'PATCH', headers: authed(buyerToken), body: JSON.stringify({ visibility: 'owner' }) });
    assert(closed.status === 200, `closed: ${closed.status} ${JSON.stringify(closed.body)}`);
    const again = await kitInstall({});
    assert(again.status === 201 && again.body.data.continued === true, `again: ${again.status} ${JSON.stringify(again.body).slice(0, 400)}`);
    const team = await skillOf(TEAM_GUIDE);
    assert(team.visibility === 'owner', `still the owner's: ${JSON.stringify(team)}`);
});

console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
