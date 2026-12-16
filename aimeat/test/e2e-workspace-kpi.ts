/**
 * @file e2e-workspace-kpi.ts
 * @description Tests the measurability KPI rollup (Phase B) + the overview surface (Phase C) of the
 *   organism-measurability convention. A workspace manifest declares objectives[] with KPIs whose
 *   source is `{from:'records',...}`; GET /v1/organisms/:id/workspace/overview resolves each KPI's
 *   `current` from the workspace's OWN published records (sum / count + equality filter), excludes
 *   drafts, and falls back to the declared `current` for a string-recipe source. The structured
 *   objectives ride in the JSON response and the KPI lines appear in the Markdown.
 *   Design: docs/internal/2026-06-23-organism-measurability-design.md.
 *   Also the organism's own objectives (organism.<id>.meta.manifest) on GET /v1/organisms/:id and
 *   the organism overview, an objective's level/serves/until in both overviews, and the workspace
 *   manifest version lock (expected_version, 409 VERSION_CONFLICT).
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.3.0 — 2026-12-15 — G1 to G4: an organism manifest that declares spaces refuses a write that drops
 *     them (in person, node MCP, CLI handler) and keeps them through the patch form and the policy write;
 *     test 13 first removes the manifest test 9 wrote, which declares a space.
 *   v1.2.0 — 2026-12-15 — Tests 13 to 19: the organism manifest holds objectives alone, written in person,
 *     over the node MCP and through the CLI handler, refused to a member and another owner, still held to
 *     the field rules; a KPI whose equals is a list of conditions (items 4 and 5 of
 *     wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin).
 *   v1.1.0 — 2026-11-21 — Organism objectives, level/serves/until, expected_version (tests 8 to 12 and
 *     the organism-objectives SECURITY test; red before the change: no surface returned them).
 *   v1.0.0 — 2026-06-23 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workspace-kpi

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() as any : { _raw: await res.text() } };
}
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { sameJson } from './helpers/same-json.js';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function mkOwner(name: string) {
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: name, password: 'WsKpi1234' }) });
    const tk = await ownerSignIn(BASE, name, 'WsKpi1234');
    return tk.body.data.token as string;
}

console.log('\n=== AIMEAT Workspace KPI Rollup E2E ===\n');
let creator = '', creatorTok = '', orgId = '';
const WS = 'ws-kpi1', root = () => `organism.${orgId}.w.${WS}`;
const findKpi = (objs: any[], name: string) => objs.flatMap((o: any) => o.kpis).find((k: any) => k.name === name);
const writeMem = (key: string, value: unknown) => json('/v1/memory', { method: 'POST', headers: auth(creatorTok), body: JSON.stringify({ key, value, visibility: 'private' }) });

await test('Setup creator + org + workspace (manifest with objectives + records)', async () => {
    creator = `wskpi${Date.now()}`;
    creatorTok = await mkOwner(creator);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(creatorTok), body: JSON.stringify({ name: 'Cabin Org', type: 'project', join_policy: 'open', visibility: 'public' }) });
    orgId = o.body.data.organism.id;

    const manifest = {
        manifestVersion: '1.0', id: orgId, name: 'Build my cabin', kind: 'project', status: 'active',
        objectTypes: [
            { name: 'costs', schemaRef: 'schema:costs@1', namespace: 'shared.costs', mode: 'records', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, servesObjective: 'the-cabin' },
            { name: 'locations', schemaRef: 'schema:locations@1', namespace: 'shared.locations', mode: 'records', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, servesObjective: 'the-cabin' },
        ],
        objectives: [{
            id: 'the-cabin', statement: 'A year-round cabin under 80 000 €, within 2 h', why: 'No mortgage-sized build', status: 'active',
            kpis: [
                { name: 'total-build-cost', kind: 'cost', unit: 'EUR', target: { op: '<', value: 80000 },
                  source: { from: 'records', space: 'costs', agg: 'sum', field: 'quote_eur' } },
                { name: 'viable-locations', kind: 'outcome', unit: 'count', target: { op: '>=', value: 2 },
                  source: { from: 'records', space: 'locations', agg: 'count', equals: { field: 'status', value: 'viable' } } },
                { name: 'build-quality', kind: 'quality', unit: '%', target: { op: '>=', value: 90 },
                  source: 'eyeballed at each milestone', current: 88 },
                { name: 'unresolvable', kind: 'cost', unit: 'EUR', target: { op: '<', value: 1 },
                  source: { from: 'records', space: 'does-not-exist', agg: 'sum', field: 'x' } },
            ],
        }],
    };
    const m = await writeMem(`${root()}.meta.manifest`, manifest);
    assert(m.status === 200 || m.status === 201, `manifest write ${m.status}: ${JSON.stringify(m.body)}`);
    await writeMem(`organism.${orgId}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Build my cabin', createdBy: creator, createdAt: new Date().toISOString() }] });

    // Published cost records (bare keys = published; .draft must be EXCLUDED from the sum).
    await writeMem(`${root()}.shared.costs.c1`, { item: 'Foundation', quote_eur: 11000, status: 'quoted' });
    await writeMem(`${root()}.shared.costs.c2`, { item: 'Frame', quote_eur: 30000, status: 'quoted' });
    await writeMem(`${root()}.shared.costs.c3`, { item: 'Roof', quote_eur: 25000, status: 'quoted' });
    await writeMem(`${root()}.shared.costs.c4.draft`, { item: 'Sauna', quote_eur: 99999, status: 'draft' });   // draft → excluded
    // Locations: 2 viable + 1 ruled out.
    await writeMem(`${root()}.shared.locations.l1`, { name: 'Plot A', status: 'viable' });
    await writeMem(`${root()}.shared.locations.l2`, { name: 'Plot B', status: 'viable' });
    await writeMem(`${root()}.shared.locations.l3`, { name: 'Plot C', status: 'ruled-out' });
});

let objectives: any[] = [];
await test('1. overview returns the objectives with resolved KPIs', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, { headers: auth(creatorTok) });
    assert(r.status === 200 && r.body.data.readable, `overview ${r.status}: ${JSON.stringify(r.body)}`);
    objectives = r.body.data.objectives;
    assert(Array.isArray(objectives) && objectives.length === 1 && objectives[0].id === 'the-cabin', `objectives: ${JSON.stringify(objectives)}`);
});

await test('2. sum KPI computes from published records and EXCLUDES the draft', async () => {
    const k = findKpi(objectives, 'total-build-cost');
    assert(!!k, 'total-build-cost present');
    assert(k.current === 66000, `expected 66000 (11k+30k+25k, draft 99999 excluded), got ${k.current}`);
    assert(k.computed === true, 'computed flag set for a records source');
});

await test('3. count KPI with an equality filter counts only matching records', async () => {
    const k = findKpi(objectives, 'viable-locations');
    assert(k.current === 2 && k.computed === true, `expected 2 viable, got ${k.current} (computed=${k.computed})`);
});

await test('4. string-recipe KPI keeps its declared current (not computed)', async () => {
    const k = findKpi(objectives, 'build-quality');
    assert(k.current === 88 && k.computed === false, `expected declared 88/uncomputed, got ${k.current}/${k.computed}`);
});

await test('5. a records KPI pointing at a missing space resolves to null', async () => {
    const k = findKpi(objectives, 'unresolvable');
    assert(k.current === null && k.computed === false, `expected null/uncomputed, got ${k.current}/${k.computed}`);
});

await test('6. markdown renders an Objectives block with the KPI lines', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}&format=md`, { headers: auth(creatorTok) });
    const md = r.body._raw as string;
    assert(/Objectives/.test(md), 'markdown has an Objectives heading');
    assert(/total-build-cost/.test(md) && /66000/.test(md), `markdown shows the computed cost: ${md.slice(0, 400)}`);
    assert(/viable-locations/.test(md), 'markdown shows the count KPI');
});

await test('7. a newer .latest overrides a bare write for the same instance (published value wins)', async () => {
    // c2 had quote_eur 30000 as a bare write; publish a .latest correcting it to 20000 → sum drops by 10k.
    await writeMem(`${root()}.shared.costs.c2.latest`, { item: 'Frame', quote_eur: 20000, status: 'quoted' });
    const r = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, { headers: auth(creatorTok) });
    const k = findKpi(r.body.data.objectives, 'total-build-cost');
    assert(k.current === 56000, `expected 56000 (11k + 20k(.latest) + 25k), got ${k.current}`);
});

// ── The organism's own objectives and the manifest version lock
// (wish-suunta-n-kyviin-organismin-manifestin-tavoitteet-ja-tasot-yl) ──

await test('8. without an organism manifest the read and the overview show no organism objectives, and no error', async () => {
    const g = await json(`/v1/organisms/${orgId}`, { headers: auth(creatorTok) });
    assert(g.status === 200, `GET organism ${g.status}: ${JSON.stringify(g.body?.error)}`);
    assert(Array.isArray(g.body.data.objectives) && g.body.data.objectives.length === 0, `objectives without a manifest: ${JSON.stringify(g.body.data.objectives)}`);
    const o = await json(`/v1/organisms/${orgId}/overview`, { headers: auth(creatorTok) });
    assert(o.status === 200 && Array.isArray(o.body.data.objectives) && o.body.data.objectives.length === 0, `overview ${o.status}: ${JSON.stringify(o.body.data?.objectives)}`);
    assert(!/Organism objectives/.test(o.body.data.markdown), 'no Organism objectives block without a manifest');
});

const ORG_OBJECTIVE = {
    id: 'year-round', statement: 'Live at the cabin all year', status: 'active',
    level: 'main', until: '2027-06-30', serves: [{ organism: 'family-org', objective: 'more-time-outdoors' }],
    kpis: [
        { name: 'org-build-cost', kind: 'cost', unit: 'EUR', target: { op: '<', value: 80000 },
          source: { from: 'records', ws: WS, space: 'costs', agg: 'sum', field: 'quote_eur' } },
        { name: 'org-nights', kind: 'outcome', unit: 'nights', source: 'counted by hand', current: 3 },
    ],
};

await test('9. the organism manifest\'s objectives reach the organism read with level, serves, until and a computed KPI', async () => {
    // A full envelope with objectTypes, which the organism manifest may carry (held to a workspace
    // manifest's field rules); since 2026-12-15 objectives alone are enough (test 13).
    const w = await writeMem(`organism.${orgId}.meta.manifest`, {
        manifestVersion: '1.0', id: orgId, name: 'Cabin Org', kind: 'project', status: 'active',
        objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', mode: 'document', backing: 'memory', writeRole: 'member' }],
        objectives: [ORG_OBJECTIVE],
    });
    assert(w.status === 200 || w.status === 201, `organism manifest write ${w.status}: ${JSON.stringify(w.body?.error)}`);
    const g = await json(`/v1/organisms/${orgId}`, { headers: auth(creatorTok) });
    const o = g.body.data.objectives?.[0];
    assert(o && o.id === 'year-round' && o.level === 'main' && o.until === '2027-06-30', `organism objective: ${JSON.stringify(o)}`);
    assert(o.serves?.[0]?.organism === 'family-org' && o.serves[0].objective === 'more-time-outdoors', `serves: ${JSON.stringify(o.serves)}`);
    const cost = o.kpis.find((k: any) => k.name === 'org-build-cost');
    assert(cost.current === 56000 && cost.computed === true, `the KPI named the workspace's costs: ${JSON.stringify(cost)}`);
    const nights = o.kpis.find((k: any) => k.name === 'org-nights');
    assert(nights.current === 3 && nights.computed === false, `declared KPI: ${JSON.stringify(nights)}`);
});

await test('10. the organism overview opens with the organism objectives, in the answer and in the Markdown', async () => {
    const r = await json(`/v1/organisms/${orgId}/overview`, { headers: auth(creatorTok) });
    assert(r.status === 200, `overview ${r.status}`);
    assert(r.body.data.objectives?.[0]?.level === 'main', `overview objectives: ${JSON.stringify(r.body.data.objectives)}`);
    const md = r.body.data.markdown as string;
    assert(/## Organism objectives/.test(md) && /Live at the cabin all year/.test(md), `markdown block: ${md.slice(0, 500)}`);
    assert(/main · until 2027-06-30/.test(md) && /serves: family-org \/ more-time-outdoors/.test(md), `level, until and serves in the Markdown: ${md.slice(0, 600)}`);
    assert(md.indexOf('Organism objectives') < md.indexOf('## Build my cabin'), 'the organism objectives come before the workspaces');
});

let manifestVersion = 0;
await test('11. the workspace index answers manifest_version, and a stale expected_version is refused 409 with nothing written', async () => {
    const idx = await json(`/v1/organisms/${orgId}/workspace/index?ws=${WS}`, { headers: auth(creatorTok) });
    assert(idx.status === 200 && typeof idx.body.data.manifest_version === 'number', `index ${idx.status}: manifest_version ${idx.body.data?.manifest_version}`);
    manifestVersion = idx.body.data.manifest_version;
    const manifest = idx.body.data.manifest;
    const changed = { ...manifest, objectives: manifest.objectives.map((o: any) => ({ ...o, level: 'important' })) };
    const stale = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { method: 'PUT', headers: auth(creatorTok), body: JSON.stringify({ manifest: changed, expected_version: manifestVersion - 1 }) });
    assert(stale.status === 409 && stale.body.error?.code === 'VERSION_CONFLICT', `stale version: ${stale.status} ${JSON.stringify(stale.body.error)}`);
    const after = await json(`/v1/organisms/${orgId}/workspace/index?ws=${WS}`, { headers: auth(creatorTok) });
    assert(after.body.data.manifest_version === manifestVersion, `the refused update wrote the manifest: ${after.body.data.manifest_version} != ${manifestVersion}`);
    assert(after.body.data.manifest.objectives[0].level === undefined, `the refused level landed: ${after.body.data.manifest.objectives[0].level}`);
});

await test('12. the current expected_version updates the manifest, and the workspace overview passes level, serves and until', async () => {
    const idx = await json(`/v1/organisms/${orgId}/workspace/index?ws=${WS}`, { headers: auth(creatorTok) });
    const manifest = idx.body.data.manifest;
    const changed = { ...manifest, objectives: manifest.objectives.map((o: any) => ({ ...o, level: 'important', until: '2026-12-31', serves: [{ organism: orgId, objective: 'year-round' }] })) };
    const ok = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { method: 'PUT', headers: auth(creatorTok), body: JSON.stringify({ manifest: changed, expected_version: manifestVersion }) });
    assert(ok.status === 200 && ok.body.data.manifest_version === manifestVersion + 1, `update ${ok.status}: ${JSON.stringify(ok.body.data ?? ok.body.error)}`);
    const r = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, { headers: auth(creatorTok) });
    const o = r.body.data.objectives[0];
    assert(o.level === 'important' && o.until === '2026-12-31' && o.serves?.[0]?.objective === 'year-round', `workspace objective: ${JSON.stringify(o)}`);
    assert(/important · until 2026-12-31/.test(r.body.data.markdown) && new RegExp(`serves: ${orgId} / year-round`).test(r.body.data.markdown), `workspace Markdown: ${String(r.body.data.markdown).slice(0, 500)}`);
});

await test('SECURITY. the organism objectives: a member without the workspace gets the declared value only, a visitor gets none', async () => {
    const memberTok = await mkOwner(`kpiorg${Date.now()}`);
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(memberTok), body: '{}' });
    assert(j.status === 200 || j.status === 201, `join ${j.status}`);
    const g = await json(`/v1/organisms/${orgId}`, { headers: auth(memberTok) });
    const cost = g.body.data.objectives?.[0]?.kpis?.find((k: any) => k.name === 'org-build-cost');
    assert(cost && cost.computed === false && cost.current === null, `the KPI was computed from a workspace the member may not read: ${JSON.stringify(cost)}`);
    const visitor = await mkOwner(`kpivis${Date.now()}`);
    const v = await json(`/v1/organisms/${orgId}`, { headers: auth(visitor) });
    assert(v.status === 200 && v.body.data.objectives === undefined, `a visitor read the objectives of a public organism: ${JSON.stringify(v.body.data?.objectives)}`);
});

await test('SECURITY. the KPI numbers are gated: a member without the workspace, and a non-member', async () => {
    // Test 1 asserts `readable` and then trusts it. Every call in this suite is the creator's, so no
    // non-member and no member-without-a-workspace-grant is ever refused. Change
    // `objectives: readable ? summary.objectives : []` to `objectives: summary.objectives` in
    // GET /v1/organisms/:id/workspace/overview and — this organism is join_policy 'open' — anyone who
    // joins reads the cost and location KPI values of a gated workspace.
    const memberName = `kpimem${Date.now()}`;
    const memberTok = await mkOwner(memberName);
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(memberTok), body: '{}' });
    assert(j.status === 200 || j.status === 201, `join ${j.status}: ${JSON.stringify(j.body?.error)}`);

    const r = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, { headers: auth(memberTok) });
    assert(r.status === 200, `a member may ask: ${r.status}`);
    assert(r.body.data.readable === false, `the member has no grant on this workspace: ${r.body.data.readable}`);
    assert(Array.isArray(r.body.data.objectives) && r.body.data.objectives.length === 0,
        `the KPI objectives were served to an ungranted member: ${JSON.stringify(r.body.data.objectives)}`);
    // The markdown rendering is the same data by another door.
    const md = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}&format=md`, { headers: auth(memberTok) });
    const text = JSON.stringify(md.body ?? {});
    assert(!text.includes('66000') && !text.includes('the-cabin'),
        `the markdown carried the KPI numbers: ${text.slice(0, 200)}`);

    // And a complete stranger does not get as far as asking.
    const outsiderTok = await mkOwner(`kpiout${Date.now()}`);
    const out = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, { headers: auth(outsiderTok) });
    assert(out.status === 403 || out.status === 404, `a non-member read the overview: ${out.status}`);
});

// ── The organism's own manifest holds objectives alone, and a KPI counts records that meet several
// conditions (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin, items 4 and 5) ──

const orgKey = () => `organism.${orgId}.meta.manifest`;
const orgObjectiveIds = async (tok: string): Promise<string[]> => {
    const g = await json(`/v1/organisms/${orgId}`, { headers: auth(tok) });
    assert(g.status === 200, `GET organism ${g.status}: ${JSON.stringify(g.body?.error)}`);
    return (g.body.data.objectives ?? []).map((o: any) => o.id);
};
const objective = (id: string, statement: string) => ({ id, statement, status: 'active', level: 'main', kpis: [{ name: `${id}-k`, kind: 'outcome', unit: 'count', source: 'counted by hand', current: 1 }] });
let kpiMember = '', kpiMemberTok = '', creatorAgentTok = '', creatorMcp!: McpSession;

await test('13. the creator in person writes the organism manifest with objectives alone; the creator and a member read them', async () => {
    // Test 9 wrote this organism's manifest with an objectType, and a write may not drop a declared
    // space (tests G1 to G4). The creator removes that record first, so the organism's manifest
    // declares no space, as an organism made since workspaces exist has none.
    const del = await json(`/v1/memory/${encodeURIComponent(orgKey())}`, { method: 'DELETE', headers: auth(creatorTok) });
    assert(del.status === 200, `remove the manifest of test 9: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const w = await writeMem(orgKey(), { objectives: [objective('only-goals', 'Goals without a workspace envelope')] });
    assert(w.status === 200 || w.status === 201, `organism manifest of objectives alone: ${w.status} ${JSON.stringify(w.body?.error)}`);
    assert((await orgObjectiveIds(creatorTok)).includes('only-goals'), 'the creator does not read the objective');
    kpiMember = `kpiman${Date.now()}`;
    kpiMemberTok = await mkOwner(kpiMember);
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(kpiMemberTok), body: '{}' });
    assert(j.status === 200 || j.status === 201, `join ${j.status}`);
    assert((await orgObjectiveIds(kpiMemberTok)).includes('only-goals'), 'a member does not read the organism objective');
});

await test('14. the creator\'s agent writes it over the node MCP (aimeat_memory_write); aimeat_organism_get reads the objective back', async () => {
    const agent = await makeAgent(BASE, { name: creator, token: creatorTok }, ['memory:read', 'memory:write', 'organism:read', 'organism:write']);
    creatorAgentTok = agent.token;
    creatorMcp = await openSession(BASE, creatorAgentTok, 'kpi-creator');
    const w = await callTool(creatorMcp, 'aimeat_memory_write', { key: orgKey(), value: { objectives: [objective('via-mcp', 'Written by the creator\'s agent')] } });
    assert(!w.isError, `MCP write: ${w.text.slice(0, 300)}`);
    const g = await callTool(creatorMcp, 'aimeat_organism_get', { organism_id: orgId });
    assert(!g.isError && JSON.stringify(g.data).includes('via-mcp'), `aimeat_organism_get: ${g.text.slice(0, 300)}`);
    assert((await orgObjectiveIds(kpiMemberTok)).includes('via-mcp'), 'the member does not read the objective the agent wrote');
});

await test('15. the creator\'s agent writes it through the CLI handler; the creator reads the objective back', async () => {
    const tool = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_memory_write');
    assert(!!tool, 'aimeat_memory_write is not in the CLI dispatch table');
    const r = await tool!.handler({ client: new AimeatClient(BASE, creatorAgentTok), config: {} as never, agentPath: 'e2e' },
        { key: orgKey(), value: { objectives: [objective('via-cli', 'Written through the CLI')] } }) as any;
    assert(r.ok === true, `CLI write: ${JSON.stringify(r).slice(0, 300)}`);
    assert((await orgObjectiveIds(creatorTok)).includes('via-cli'), 'the creator does not read the objective written through the CLI');
});

await test('16. a member who is not an admin, and another owner, are refused the organism manifest; the objectives stay', async () => {
    const before = await orgObjectiveIds(creatorTok);
    const m = await json('/v1/memory', { method: 'POST', headers: auth(kpiMemberTok), body: JSON.stringify({ key: orgKey(), value: { objectives: [objective('by-member', 'A member tries')] }, visibility: 'private' }) });
    assert(m.status === 403, `a member wrote the organism manifest: ${m.status} ${JSON.stringify(m.body?.error)}`);
    const otherTok = await mkOwner(`kpiother${Date.now()}`);
    const o = await json('/v1/memory', { method: 'POST', headers: auth(otherTok), body: JSON.stringify({ key: orgKey(), value: { objectives: [objective('by-other', 'Another owner tries')] }, visibility: 'private' }) });
    assert(o.status === 403 || o.status === 404, `another owner wrote the organism manifest: ${o.status} ${JSON.stringify(o.body?.error)}`);
    const after = await orgObjectiveIds(creatorTok);
    assert(sameJson(after, before), `the objectives changed: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    assert(!after.includes('by-member') && !after.includes('by-other'), 'a refused objective landed');
});

await test('17. the schema still holds: a bad objective in the organism manifest is refused 422, and a workspace manifest still needs its envelope', async () => {
    const before = await orgObjectiveIds(creatorTok);
    const bad = await writeMem(orgKey(), { objectives: [{ id: 'no-statement', status: 'someday' }] });
    assert(bad.status === 422, `a bad objective was accepted: ${bad.status} ${JSON.stringify(bad.body?.error)}`);
    assert(sameJson(await orgObjectiveIds(creatorTok), before), 'the refused manifest changed the objectives');
    const idx = await json(`/v1/organisms/${orgId}/workspace/index?ws=${WS}`, { headers: auth(creatorTok) });
    const version = idx.body.data.manifest_version;
    const ws = await writeMem(`${root()}.meta.manifest`, { objectives: [objective('ws-only', 'No envelope')] });
    assert(ws.status === 422, `a workspace manifest without its envelope was accepted: ${ws.status}`);
    const after = await json(`/v1/organisms/${orgId}/workspace/index?ws=${WS}`, { headers: auth(creatorTok) });
    assert(after.body.data.manifest_version === version && Array.isArray(after.body.data.manifest?.objectTypes), 'the refused workspace manifest was written');
});

const WS2 = 'ws-kpi-findings', root2 = () => `organism.${orgId}.w.${WS2}`;
await test('18. a KPI whose equals is a list counts only the records that meet every condition; the one-condition form still counts', async () => {
    const manifest = {
        manifestVersion: '1.0', id: orgId, name: 'Findings', kind: 'project', status: 'active',
        objectTypes: [{ name: 'findings', schemaRef: 'schema:findings@1', namespace: 'shared.findings', mode: 'records', backing: 'memory', writeRole: 'member', cardinality: 'many' }],
        objectives: [{ id: 'safe', statement: 'No open high findings', status: 'active', kpis: [
            { name: 'open-high', kind: 'quality', unit: 'count', source: { from: 'records', space: 'findings', agg: 'count', equals: [{ field: 'status', value: 'open' }, { field: 'severity', value: 'high' }] } },
            { name: 'open-any', kind: 'quality', unit: 'count', source: { from: 'records', space: 'findings', agg: 'count', equals: { field: 'status', value: 'open' } } },
            { name: 'open-high-cost', kind: 'cost', unit: 'EUR', source: { from: 'records', space: 'findings', agg: 'sum', field: 'cost', equals: [{ field: 'status', value: 'open' }, { field: 'severity', value: 'high' }] } },
            { name: 'no-conditions', kind: 'quality', unit: 'count', source: { from: 'records', space: 'findings', agg: 'count', equals: [] } },
        ] }],
    };
    const m = await writeMem(`${root2()}.meta.manifest`, manifest);
    assert(m.status === 200 || m.status === 201, `manifest ${m.status}: ${JSON.stringify(m.body?.error)}`);
    await writeMem(`organism.${orgId}.meta.workspaces`, { workspaces: [
        { id: WS, name: 'Build my cabin', createdBy: creator, createdAt: new Date().toISOString() },
        { id: WS2, name: 'Findings', createdBy: creator, createdAt: new Date().toISOString() },
    ] });
    const rows: Array<[string, string, string, number]> = [['f1', 'open', 'high', 100], ['f2', 'open', 'high', 50], ['f3', 'open', 'low', 7], ['f4', 'closed', 'high', 900], ['f5', 'closed', 'low', 1]];
    for (const [id, status, severity, cost] of rows) await writeMem(`${root2()}.shared.findings.${id}`, { id, status, severity, cost });
    const r = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS2}`, { headers: auth(creatorTok) });
    assert(r.status === 200 && r.body.data.readable, `overview ${r.status}`);
    const objs = r.body.data.objectives;
    const k = (n: string) => findKpi(objs, n);
    assert(k('open-high').current === 2 && k('open-high').computed === true, `open and high: ${JSON.stringify(k('open-high'))}`);
    assert(k('open-any').current === 3, `the one-condition form: ${JSON.stringify(k('open-any'))}`);
    assert(k('open-high-cost').current === 150, `sum over open and high: ${JSON.stringify(k('open-high-cost'))}`);
    assert(k('no-conditions').current === 5, `an empty list counts every record: ${JSON.stringify(k('no-conditions'))}`);
    // The node MCP overview answers Markdown: one line per KPI, `- <name>: <current> <unit>`.
    const ov = await callTool(creatorMcp, 'aimeat_workspace_overview', { organism_id: orgId, ws: WS2 });
    assert(!ov.isError, `aimeat_workspace_overview: ${ov.text.slice(0, 300)}`);
    assert(/- open-high: 2 count/.test(ov.text) && /- open-any: 3 count/.test(ov.text), `the MCP overview's KPI lines: ${ov.text.slice(0, 600)}`);
});

await test('19. on the organism manifest a KPI with a list of conditions is computed for the creator and not for a member without the workspace', async () => {
    const w = await writeMem(orgKey(), { objectives: [{ id: 'org-safe', statement: 'No open high findings anywhere', status: 'active', kpis: [
        { name: 'org-open-high', kind: 'quality', unit: 'count', source: { from: 'records', ws: WS2, space: 'findings', agg: 'count', equals: [{ field: 'status', value: 'open' }, { field: 'severity', value: 'high' }] } },
    ] }] });
    assert(w.status === 200 || w.status === 201, `organism manifest ${w.status}: ${JSON.stringify(w.body?.error)}`);
    const read = async (tok: string) => (await json(`/v1/organisms/${orgId}`, { headers: auth(tok) })).body.data.objectives?.[0]?.kpis?.[0];
    const mine = await read(creatorTok);
    assert(mine?.current === 2 && mine.computed === true, `the creator's KPI: ${JSON.stringify(mine)}`);
    const theirs = await read(kpiMemberTok);
    assert(theirs && theirs.computed === false && theirs.current === null, `a member without the workspace got the number: ${JSON.stringify(theirs)}`);
});

// ── An older organism keeps its only workspace's manifest at organism.<id>.meta.manifest, objectTypes
// included. A goals-only write there would replace the record and the spaces would vanish from view,
// so a write that drops a declared space is refused, and the patch form keeps them. ──

let legacyId = '';
const legacyKey = () => `organism.${legacyId}.meta.manifest`;
const LEGACY_TYPES = [
    { name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', mode: 'document', backing: 'memory', writeRole: 'member' },
    { name: 'tasks', schemaRef: 'schema:tasks@1', namespace: 'shared.tasks', mode: 'records', backing: 'memory', writeRole: 'member', cardinality: 'many' },
];
/** The creator's own copy of the legacy manifest: its spaces (namespaces) and its objective ids. */
const legacyStored = async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(legacyKey())}`, { headers: auth(creatorTok) });
    assert(r.status === 200, `read the legacy manifest: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const v = r.body.data.value ?? {};
    return { spaces: (v.objectTypes ?? []).map((o: any) => o.namespace).sort(), objectives: (v.objectives ?? []).map((o: any) => o.id), policy: v.policy };
};
const orgObjectiveIdsOf = async (id: string): Promise<string[]> => ((await json(`/v1/organisms/${id}`, { headers: auth(creatorTok) })).body.data.objectives ?? []).map((o: any) => o.id);
let ownerScopeTok = '', ownerScopeMcp!: McpSession;
const cliWrite = (tok: string, input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_memory_write');
    assert(!!tool, 'aimeat_memory_write is not in the CLI dispatch table');
    return tool!.handler({ client: new AimeatClient(BASE, tok), config: {} as never, agentPath: 'e2e' }, input) as Promise<any>;
};

await test('G1. setup: an organism whose own manifest declares two spaces, as an older organism\'s does', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(creatorTok), body: JSON.stringify({ name: 'Legacy Org', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `organism ${o.status}`);
    legacyId = o.body.data.organism.id;
    const w = await writeMem(legacyKey(), { manifestVersion: '1.0', id: legacyId, name: 'Legacy Org', kind: 'project', status: 'active', objectTypes: LEGACY_TYPES });
    assert(w.status === 200 || w.status === 201, `legacy manifest ${w.status}: ${JSON.stringify(w.body?.error)}`);
    assert(JSON.stringify((await legacyStored()).spaces) === JSON.stringify(['shared.notes', 'shared.tasks']), 'the two spaces do not read back');
    const agent = await makeAgent(BASE, { name: creator, token: creatorTok }, ['memory:read', 'memory:write', 'memory:write-as-owner', 'organism:read', 'organism:write']);
    ownerScopeTok = agent.token;
    ownerScopeMcp = await openSession(BASE, ownerScopeTok, 'kpi-owner-scope');
});

await test('G2. an objectives-only write is refused 422 in person, over the node MCP and through the CLI handler; the spaces read back unchanged', async () => {
    const goals = { objectives: [objective('dropped', 'Would drop the spaces')] };
    const rest = await writeMem(legacyKey(), goals);
    assert(rest.status === 422, `in person: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
    const v = rest.body.error?.details?.violations?.[0];
    assert(v?.schema_rule === 'organism_manifest_spaces_kept' && /objectTypes/.test(v.message) && /patch/.test(v.message), `the refusal says what to send: ${JSON.stringify(v)}`);
    assert(JSON.stringify(v.params?.dropped_spaces) === JSON.stringify(['shared.notes', 'shared.tasks']), `dropped spaces named: ${JSON.stringify(v.params)}`);
    const one = await writeMem(legacyKey(), { manifestVersion: '1.0', id: legacyId, name: 'Legacy Org', kind: 'project', status: 'active', objectTypes: [LEGACY_TYPES[0]] });
    assert(one.status === 422, `dropping one of two spaces: ${one.status}`);
    const mcp = await callTool(ownerScopeMcp, 'aimeat_memory_write', { key: legacyKey(), value: goals, owner_scope: true });
    assert(mcp.isError && /organism_manifest_spaces_kept|SCHEMA_VALIDATION_FAILED/.test(mcp.text), `node MCP: ${mcp.text.slice(0, 300)}`);
    const ownCopy = await callTool(creatorMcp, 'aimeat_memory_write', { key: legacyKey(), value: goals });
    assert(ownCopy.isError, `node MCP, the agent's own copy, which would count as the newest: ${ownCopy.text.slice(0, 300)}`);
    const cli = await cliWrite(ownerScopeTok, { key: legacyKey(), value: goals, owner_scope: true });
    assert(cli.ok === false && cli.error?.code === 'SCHEMA_VALIDATION_FAILED', `CLI: ${JSON.stringify(cli).slice(0, 300)}`);
    const after = await legacyStored();
    assert(JSON.stringify(after.spaces) === JSON.stringify(['shared.notes', 'shared.tasks']) && after.objectives.length === 0, `the record changed: ${JSON.stringify(after)}`);
    assert(!(await orgObjectiveIdsOf(legacyId)).includes('dropped'), 'a refused objective reached the organism read');
});

await test('G3. the patch form adds objectives and keeps the spaces: in person, over the node MCP and through the CLI handler', async () => {
    const rest = await json(`/v1/memory/${encodeURIComponent(legacyKey())}`, { method: 'PATCH', headers: auth(creatorTok), body: JSON.stringify({ patch: { objectives: [objective('by-patch', 'Added with a patch')] } }) });
    assert(rest.status === 200, `PATCH in person: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
    let s = await legacyStored();
    assert(JSON.stringify(s.spaces) === JSON.stringify(['shared.notes', 'shared.tasks']) && s.objectives.includes('by-patch'), `after the REST patch: ${JSON.stringify(s)}`);
    assert((await orgObjectiveIdsOf(legacyId)).includes('by-patch'), 'the organism read does not show the patched objective');
    const mcp = await callTool(ownerScopeMcp, 'aimeat_memory_write', { key: legacyKey(), patch: { objectives: [objective('by-mcp-patch', 'Patched over MCP')] }, owner_scope: true });
    assert(!mcp.isError, `node MCP patch: ${mcp.text.slice(0, 300)}`);
    s = await legacyStored();
    assert(JSON.stringify(s.spaces) === JSON.stringify(['shared.notes', 'shared.tasks']) && s.objectives.includes('by-mcp-patch'), `after the MCP patch: ${JSON.stringify(s)}`);
    const cli = await cliWrite(ownerScopeTok, { key: legacyKey(), patch: { objectives: [objective('by-cli-patch', 'Patched through the CLI')] }, owner_scope: true });
    assert(cli.ok === true, `CLI patch: ${JSON.stringify(cli).slice(0, 300)}`);
    s = await legacyStored();
    assert(JSON.stringify(s.spaces) === JSON.stringify(['shared.notes', 'shared.tasks']) && s.objectives.includes('by-cli-patch'), `after the CLI patch: ${JSON.stringify(s)}`);
    assert((await orgObjectiveIdsOf(legacyId)).includes('by-cli-patch'), 'the organism read does not show the objective patched through the CLI');
});

await test('G4. the whole record with its objectTypes is written, and the node\'s own policy write keeps the spaces', async () => {
    const whole = await writeMem(legacyKey(), { manifestVersion: '1.0', id: legacyId, name: 'Legacy Org', kind: 'project', status: 'active', objectTypes: LEGACY_TYPES, objectives: [objective('whole', 'Sent whole')] });
    assert(whole.status === 200 || whole.status === 201, `the whole record: ${whole.status} ${JSON.stringify(whole.body?.error)}`);
    const pol = await json(`/v1/organisms/${legacyId}`, { method: 'PUT', headers: auth(creatorTok), body: JSON.stringify({ agent_policy: { level: 'L2' } }) });
    assert(pol.status === 200 || pol.status === 202, `the policy write: ${pol.status} ${JSON.stringify(pol.body?.error)}`);
    const s = await legacyStored();
    assert(JSON.stringify(s.spaces) === JSON.stringify(['shared.notes', 'shared.tasks']) && s.objectives.includes('whole'), `after the policy write: ${JSON.stringify(s)}`);
    assert(s.policy?.agentAutonomy === 'L2', `the policy did not land: ${JSON.stringify(s.policy)}`);
});

await test('Cleanup', async () => {
    await json(`/v1/owners/${creator}`, { method: 'DELETE', headers: auth(creatorTok) });
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);
