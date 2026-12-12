/**
 * @file test/e2e-memory-bin-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory bin answers to the write path's rules (review in portions, unit M1, 2026-12-12).
 *   Putting a record back is a write, and taking a workflow's record out is the workflow's act, so the
 *   bin asks the same one home each rule has.
 *
 *   Designed use: the owner in person puts back an agent's crew definition and the welcome page switch;
 *   an agent puts back its own ordinary record; an ordinary workspace record is deleted through the
 *   memory route.
 *   Failure modes: an agent putting back its crew definition with a browser site list is refused 403
 *   OWNER_APPROVES_SITES, as its write of the same list is; an agent the publish gate asks about putting
 *   back the welcome page switch is refused 403 PUBLISH_NOT_ALLOWED and the page stays off; the memory
 *   route refuses to delete a workspace workflow's record, 409 WORKFLOW_SPACE, as the workspace's own
 *   record delete does.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-memory-bin-rules
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (review in portions, unit M1).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, assert, auth, harness } from './helpers/purpose-kit.js';

const h = harness('The memory bin answers to the write path\'s rules');
const stamp = Date.now().toString(36);

type Body = Record<string, any>;
async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? auth(token) : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const err = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 300);
const k = (key: string) => encodeURIComponent(key);

const op = await registerOwner(BASE, `mbrop${stamp}`);
const alice = await registerOwner(BASE, `mbralice${stamp}`);
const crewAgentName = `mbrbot${stamp.slice(-5)}`;
const crewAgent = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], crewAgentName);
const asker = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:delete', 'storage:write'], `mbrask${stamp.slice(-5)}`);
const setGate = (value: string) => call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'visibility.publish_gate', value }] });

// ── An agent's crew definition and its browser site list ──────────────────────────────────────────
const crewKey = `crews.registry.${crewAgentName}`;
const crewEnv = (sites: string[]) => ({ version: 1, revision: 1, agent_name: crewAgentName, doc: { agent_name: crewAgentName, browser_domains: sites, agents: [], tasks: [] } });

async function binTheCrewWithASite(): Promise<void> {
    const own = await call('POST', '/v1/memory', crewAgent.token, { key: crewKey, value: crewEnv([]), visibility: 'private' });
    assert(own.status === 201 || own.status === 200, `the agent writes its definition with no site ${err(own)}`);
    const cur = await call('GET', `/v1/memory/${k(crewKey)}?owner_scope=true`, alice.token);
    const set = await call('PUT', `/v1/memory/${k(crewKey)}?owner_scope=true`, alice.token, { value: crewEnv(['example.com']), version: cur.body.data.version });
    assert(set.status === 200, `alice sets a site in person ${err(set)}`);
    const del = await call('DELETE', `/v1/memory/${k(crewKey)}?owner_scope=true`, alice.token);
    assert(del.status === 200, `alice deletes the definition ${err(del)}`);
}

await h.test('1. an agent does not put back its crew definition with a browser site its owner removed (403 OWNER_APPROVES_SITES)', async () => {
    await binTheCrewWithASite();
    const write = await call('POST', '/v1/memory', crewAgent.token, { key: crewKey, value: crewEnv(['example.com']), visibility: 'private' });
    assert(write.status === 403 && write.body.error?.code === 'OWNER_APPROVES_SITES', `the agent's write of the list ${err(write)}`);
    // Before the fix the restore answered 200 and the site was live again.
    const restore = await call('POST', `/v1/memory/${k(crewKey)}/restore`, crewAgent.token, {});
    assert(restore.status === 403 && restore.body.error?.code === 'OWNER_APPROVES_SITES', `the agent's restore ${err(restore)}`);
    const live = await call('GET', `/v1/memory/${k(crewKey)}`, crewAgent.token);
    assert(live.status === 404, `nothing came back: ${live.status}`);
});

await h.test('2. USE: the owner in person puts the crew definition back, site list and all', async () => {
    const restore = await call('POST', `/v1/memory/${k(crewKey)}/restore?owner_scope=true`, alice.token, {});
    assert(restore.status === 200 && restore.body.data.restored === true, `alice's restore ${err(restore)}`);
    const live = await call('GET', `/v1/memory/${k(crewKey)}`, crewAgent.token);
    assert(live.status === 200 && JSON.stringify(live.body.data.value.doc.browser_domains) === '["example.com"]', `the site is back: ${err(live)}`);
});

// ── The welcome page switch ──────────────────────────────────────────────────────────────────────
const anonPortfolio = async () => (await call('GET', `/v1/portfolio/data/${encodeURIComponent(alice.name)}`)).status;

await h.test('3. an agent the publish gate asks about does not put back the welcome page switch (403 PUBLISH_NOT_ALLOWED)', async () => {
    const up = await call('PUT', '/v1/portfolio/upload', alice.token, { html: `<!DOCTYPE html><html><head><title>p</title></head><body><p>page ${stamp}</p></body></html>` });
    assert(up.status === 200, `upload ${err(up)}`);
    const off = await setGate('off');
    assert(off.status === 200, `gate off ${err(off)}`);
    const on = await call('POST', '/v1/memory', asker.token, { key: 'portfolio.config', value: { enabled: true }, visibility: 'owner' });
    assert((on.status === 201 || on.status === 200) && !on.body.data.publish_request, `the agent switches the page on with the gate off ${err(on)}`);
    assert(await anonPortfolio() === 200, 'served');
    const gate = await setGate('agents');
    assert(gate.status === 200, `gate on ${err(gate)}`);
    const del = await call('DELETE', '/v1/memory/portfolio.config?owner_scope=true', alice.token);
    assert(del.status === 200, `alice switches it off by deleting ${err(del)}`);
    assert(await anonPortfolio() === 404, 'off');
    // Before the fix the restore answered 200 and the page was served to anyone again.
    const restore = await call('POST', '/v1/memory/portfolio.config/restore', asker.token, {});
    assert(restore.status === 403 && restore.body.error?.code === 'PUBLISH_NOT_ALLOWED', `the agent's restore ${err(restore)}`);
    assert(await anonPortfolio() === 404, 'the page stays off');
});

await h.test('4. USE: the owner in person puts the switch back, and the page is served', async () => {
    const restore = await call('POST', '/v1/memory/portfolio.config/restore?owner_scope=true', alice.token, {});
    assert(restore.status === 200, `alice's restore ${err(restore)}`);
    assert(await anonPortfolio() === 200, 'served again');
    await setGate('off');
});

await h.test('5. USE: an agent puts back its own ordinary record', async () => {
    const w = await call('POST', '/v1/memory', asker.token, { key: `notes.mbr${stamp}`, value: { text: 'muistiinpano' }, visibility: 'private' });
    assert(w.status === 201, `write ${err(w)}`);
    const d = await call('DELETE', `/v1/memory/${k(`notes.mbr${stamp}`)}`, asker.token);
    assert(d.status === 200, `delete ${err(d)}`);
    const r = await call('POST', `/v1/memory/${k(`notes.mbr${stamp}`)}/restore`, asker.token, {});
    assert(r.status === 200, `restore ${err(r)}`);
});

// ── A workspace workflow's record ────────────────────────────────────────────────────────────────
let orgId = '';
const WS = 'ws1';

await h.test('6. the memory route does not delete a workspace workflow\'s record (409 WORKFLOW_SPACE)', async () => {
    const o = await call('POST', '/v1/organisms', alice.token, { name: `MBR ${stamp}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' });
    assert(o.status === 201, `organism ${err(o)}`);
    orgId = o.body.data.organism.id;
    await call('POST', '/v1/memory', alice.token, { key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Tiimi', createdAt: new Date().toISOString(), createdBy: alice.name }] }, visibility: 'private' });
    const manifest = await call('POST', '/v1/memory', alice.token, {
        key: `organism.${orgId}.w.${WS}.meta.manifest`, visibility: 'private',
        value: {
            manifestVersion: '1.0', id: orgId, name: 'Tiimi', kind: 'project', status: 'active',
            objectTypes: [
                { name: 'workflows', schemaRef: 'schema:workflow@1', namespace: 'shared.workflows', backing: 'memory', writeRole: 'member', cardinality: 'many' },
                { name: 'notes', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', cardinality: 'many' },
            ],
        },
    });
    assert(manifest.status === 201 || manifest.status === 200, `manifest ${err(manifest)}`);
    const wfKey = `organism.${orgId}.w.${WS}.shared.workflows.hyvaksynta.latest`;
    const w = await call('POST', '/v1/memory', alice.token, { key: wfKey, value: { id: 'hyvaksynta', steps: [] }, visibility: 'private' });
    assert(w.status === 201 || w.status === 200, `the record is there ${err(w)}`);
    // Before the fix this answered 200 and left the installed workflow running.
    const d = await call('DELETE', `/v1/memory/${k(wfKey)}`, alice.token);
    assert(d.status === 409 && d.body.error?.code === 'WORKFLOW_SPACE', `delete through the memory route ${err(d)}`);
    assert(String(d.body.error?.message ?? '').includes('/v1/workflows/'), 'the refusal names the workflow route');
    const still = await call('GET', `/v1/memory/${k(wfKey)}`, alice.token);
    assert(still.status === 200, `the record stays: ${still.status}`);
});

await h.test('7. USE: an ordinary record of the same workspace is deleted through the memory route', async () => {
    const key = `organism.${orgId}.w.${WS}.shared.notes.n1.latest`;
    const w = await call('POST', '/v1/memory', alice.token, { key, value: { title: 'n' }, visibility: 'private' });
    assert(w.status === 201 || w.status === 200, `write ${err(w)}`);
    const d = await call('DELETE', `/v1/memory/${k(key)}`, alice.token);
    assert(d.status === 200, `delete ${err(d)}`);
});

h.finish();
