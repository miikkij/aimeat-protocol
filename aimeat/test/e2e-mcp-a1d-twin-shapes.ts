/**
 * @file test/e2e-mcp-a1d-twin-shapes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools of portion 17 against their REST twins, where one shared function now answers
 *   both (coherence remarks 8, 18, 19, 21):
 *     8. aimeat_datamap_get and aimeat_datamap_set keep the refusal's code (`NOT_FOUND: …`,
 *        `FORBIDDEN: …`), as tie and untie do and as the REST route answers it.
 *    18. aimeat_commerce_beneficiary_split_set and _splits answer each split's stored fields and the
 *        REST view's snake_case fields (split_id, provider, pool_percent, arrangement, created_by).
 *    19. aimeat_commerce_beneficiary_approve refuses a `ghii` that is not owner@node with INVALID_INPUT,
 *        as POST /v1/commerce/beneficiary/approvals does, and stores nothing under the bare name; an
 *        approval under a full GHII is still recorded.
 *    21. aimeat_admin_organism_owner_add emits the `organisms` event, as POST
 *        /v1/admin/organisms/:id/ownership does, so the operator's open page refreshes.
 *   The first owner on the runner's emptied database is the operator.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-a1d-twin-shapes
 * @version-history
 *   2026-12-26 — A wait for silence keeps its time (helpers/whole-wait.ts).
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-16 — Initial (portion 17 coherence remarks 8, 18, 19, 21). On the old code: 8a answered
 *     "No app …" without NOT_FOUND, 18a had no split_id, 19a stored the approval under the bare name, and
 *     21a saw no `organisms` event.
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { ON_CLI } from './helpers/surface.js';
import { BASE, assert, json, test, finish } from './helpers/harness.js';
import { wholeWait } from './helpers/whole-wait.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

/** An SSE stream of one owner: the change domains it was told. */
async function openStream(token: string) {
    const t = await json('/v1/events/ticket', { method: 'POST', headers: auth(token) });
    assert(t.status === 200 && t.body.data?.ticket, `ticket: ${t.status} ${JSON.stringify(t.body).slice(0, 200)}`);
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/v1/events?ticket=${t.body.data.ticket}`, { signal: ctrl.signal });
    assert(res.status === 200, `stream ${res.status}`);
    let buf = '';
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) buf += dec.decode(value, { stream: true }); } } catch { /* closed */ } })();
    const domains = () => buf.split('\n').filter(l => l.startsWith('data: ')).flatMap(l => { try { return (JSON.parse(l.slice(6)).domains ?? []) as string[]; } catch { return []; } });
    return {
        async waitFor(domain: string, ms: number): Promise<boolean> {
            const end = Date.now() + ms;
            while (Date.now() < end) { if (domains().includes(domain)) return true; await new Promise(r => setTimeout(r, 50)); }
            return false;
        },
        reset() { buf = ''; },
        close() { ctrl.abort(); },
    };
}

console.log('\n=== MCP tools of portion 17 answer as their REST twins ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let aliceMcp!: McpSession, bobMcp!: McpSession, opMcp!: McpSession, repairMcp!: McpSession;

await test('Setup: the operator, alice and bob, with an agent each', async () => {
    op = await registerOwner(BASE, `fy4op${stamp}`);
    assert(op.roles.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
    alice = await registerOwner(BASE, `fy4alice${stamp}`);
    bob = await registerOwner(BASE, `fy4bob${stamp}`);
    aliceMcp = await openSession(BASE, (await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'commerce:sell', 'exchange:beneficiary'], `fy4ala${stamp}`)).token, 'fy4 alice');
    bobMcp = await openSession(BASE, (await makeAgent(BASE, bob, ['memory:read', 'memory:write'], `fy4boa${stamp}`)).token, 'fy4 bob');
    opMcp = await openSession(BASE, (await makeAgent(BASE, op, ['wallet:read', 'commerce:beneficiary-verify', 'operator:admin'], `fy4opa${stamp}`)).token, 'fy4 operator');
    repairMcp = await openSession(BASE, (await makeAgent(BASE, op, ['operator:organism-repair'], `fy4opr${stamp}`)).token, 'fy4 repair');
});

// ── 8. The data map tools keep the refusal's code ────────────────────────────

const mapApp = () => `${alice.name}/fy4-map-${stamp}.html`;
const ALICE_APP = `fy4-app-${stamp}.html`;
/** A minimal app page of the Atelier track, as e2e-mcp-memory-misc-tools.ts publishes it. */
const APP_PAGE = (filename: string): string => [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<meta name="aimeat-app" content="${filename}">`,
    '<meta name="aimeat-track" content="atelier">',
    '<meta name="aimeat-register" content="genre-nightfloor">',
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css">',
    '</head><body><script src="/v1/libs/aimeat-atelier.js"></' + 'script></body></html>',
].join('\n');

await test('Setup: alice publishes an app', async () => {
    const r = await json('/v1/apps', {
        method: 'POST', headers: auth(alice.token),
        body: JSON.stringify({ filename: ALICE_APP, mime_type: 'text/html', content: Buffer.from(APP_PAGE(ALICE_APP)).toString('base64'), name: 'FY4', description: 'FY4 twin shapes test app.' }),
    });
    assert(r.status === 201, `publish: ${r.status} ${JSON.stringify(r.body?.error)}`);
});

await test('8a. aimeat_datamap_get of an app that does not exist answers NOT_FOUND, as REST answers 404 NOT_FOUND', async () => {
    const r = await callTool(aliceMcp, 'aimeat_datamap_get', { app: mapApp() });
    assert(r.isError && r.text.startsWith('NOT_FOUND:'), `MCP: ${r.text.slice(0, 200)}`);
    const rest = await json(`/v1/datamap/apps/${mapApp()}`, { headers: auth(alice.token) });
    assert(rest.status === 404 && rest.body?.error?.code === 'NOT_FOUND', `REST: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
});

await test('8b. aimeat_datamap_set of another account\'s map answers FORBIDDEN, and alice\'s map stays as it was', async () => {
    const r = await callTool(bobMcp, 'aimeat_datamap_set', { app: `${alice.name}/${ALICE_APP}`, data_map: { spec: 'aimeat.datamap/2', what: 'bob wrote this' } });
    assert(r.offered && r.isError && r.text.startsWith('FORBIDDEN:'), `MCP: ${r.text.slice(0, 200)}`);
    const after = await json(`/v1/datamap/apps/${alice.name}/${ALICE_APP}`, { headers: auth(alice.token) });
    assert(after.status === 200 && after.body.data.app !== undefined && !JSON.stringify(after.body.data).includes('bob wrote this'),
        `alice reads her map after the refusal: ${after.status} ${JSON.stringify(after.body).slice(0, 300)}`);
});

// ── 18. A split answers the REST view's fields beside the stored ones ────────

await test('18a. aimeat_commerce_beneficiary_split_set answers the stored fields and the REST view\'s', async () => {
    const r = await callTool(aliceMcp, 'aimeat_commerce_beneficiary_split_set', {
        ext: `fy4ext${stamp}`, action: 'lookup', pool_percent: 25, beneficiaries: [{ ghii: bob.ghii, weight: 1 }], capability: 'FY4 split',
    });
    assert(!r.isError, `split_set: ${r.text.slice(0, 300)}`);
    const s = r.data.split;
    if (!ON_CLI) assert(s.poolPercent === 25 && s.splitId === s.split_id, `stored fields kept: ${JSON.stringify(s).slice(0, 300)}`);
    assert(typeof s.split_id === 'string' && s.pool_percent === 25 && s.provider === alice.ghii && typeof s.arrangement === 'string' && typeof s.created_by === 'string',
        `the REST view's fields: ${JSON.stringify(s).slice(0, 400)}`);
});

await test('18b. aimeat_commerce_beneficiary_splits lists the same fields as GET /v1/commerce/beneficiary-splits', async () => {
    const r = await callTool(aliceMcp, 'aimeat_commerce_beneficiary_splits', {});
    assert(!r.isError && r.data.count === 1, `splits: ${r.text.slice(0, 300)}`);
    const rest = await json('/v1/commerce/beneficiary-splits', { headers: auth(alice.token) });
    assert(rest.status === 200 && rest.body.data.count === 1, `REST: ${rest.status} ${JSON.stringify(rest.body).slice(0, 200)}`);
    const viaTool = r.data.splits[0];
    for (const [k, v] of Object.entries(rest.body.data.splits[0] as Record<string, unknown>)) {
        assert(sameJson(viaTool[k], v), `field ${k}: MCP ${JSON.stringify(viaTool[k])} REST ${JSON.stringify(v)}`);
    }
    if (!ON_CLI) assert(viaTool.poolPercent === 25, `the stored field stays: ${JSON.stringify(viaTool).slice(0, 200)}`);
});

// ── 19. An approval is recorded under an owner GHII only ─────────────────────

await test('19a. the operator\'s agent records an approval under a bare name: INVALID_INPUT, as REST, and nothing is stored under it', async () => {
    const bare = `fy4carol${stamp}`;
    const r = await callTool(opMcp, 'aimeat_commerce_beneficiary_approve', { ghii: bare, state: 'rejected' });
    assert(r.offered && r.isError && r.text.startsWith('INVALID_INPUT:'), `MCP: ${r.text.slice(0, 200)}`);
    const rest = await json('/v1/commerce/beneficiary/approvals', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ ghii: bare, state: 'rejected' }) });
    assert(rest.status === 400 && rest.body?.error?.code === 'INVALID_INPUT', `REST: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
    const read = await json(`/v1/commerce/beneficiary/approvals?ghii=${encodeURIComponent(bare)}`, { headers: auth(op.token) });
    assert(read.status === 200 && read.body.data.approval === null, `stored under the bare name: ${JSON.stringify(read.body).slice(0, 300)}`);
});

await test('19b. use kept: the operator\'s agent records bob\'s approval under his GHII, and bob reads it', async () => {
    const r = await callTool(opMcp, 'aimeat_commerce_beneficiary_approve', { ghii: bob.ghii, state: 'rejected' });
    assert(!r.isError && r.data.approval?.state === 'rejected', `approve: ${r.text.slice(0, 300)}`);
    const own = await json('/v1/commerce/beneficiary/approvals', { headers: auth(bob.token) });
    assert(own.status === 200 && own.body.data.approval?.state === 'rejected' && own.body.data.ghii === bob.ghii, `bob reads: ${JSON.stringify(own.body).slice(0, 300)}`);
});

// ── 21. The repair tells the open pages ──────────────────────────────────────

await test('21a. aimeat_admin_organism_owner_add emits `organisms`, and bob holds the organism after it', async () => {
    const o = await json('/v1/organisms', {
        method: 'POST', headers: auth(alice.token),
        body: JSON.stringify({ name: `FY4 repair ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' }),
    });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    const orgId = o.body.data.organism.id as string;
    const stream = await openStream(op.token);
    try {
        // The organism's own creation may still be on its way: wait it out, then listen for the repair.
        await wholeWait(() => stream.waitFor('organisms', 1500));
        stream.reset();
        const r = await callTool(repairMcp, 'aimeat_admin_organism_owner_add', { organism_id: orgId, ghii: bob.name });
        assert(!r.isError && (r.data.owners as string[]).includes(bob.name), `repair: ${r.text.slice(0, 300)}`);
        assert(await stream.waitFor('organisms', 5000), 'the operator\'s stream heard no `organisms` after the MCP repair');
    } finally { stream.close(); }
    const view = await json(`/v1/admin/organisms/${orgId}/ownership`, { headers: auth(op.token) });
    assert(view.status === 200 && (view.body.data.owners as string[]).map(String).some(g => g === bob.name || g.startsWith(`${bob.name}@`)),
        `bob holds it: ${JSON.stringify(view.body).slice(0, 300)}`);
});

await test('21b. a missing organism answers NOT_FOUND over MCP, as REST, and no organism appears', async () => {
    const listed = async () => {
        const l = await json('/v1/admin/organisms', { headers: auth(op.token) });
        assert(l.status === 200, `list: ${l.status} ${JSON.stringify(l.body?.error)}`);
        return l.body.data.organisms as Array<{ id: string }>;
    };
    const before = await listed();
    const r = await callTool(repairMcp, 'aimeat_admin_organism_owner_add', { organism_id: `no-such-${stamp}`, ghii: bob.name });
    assert(r.isError && r.text.startsWith('NOT_FOUND:'), `MCP: ${r.text.slice(0, 200)}`);
    const rest = await json(`/v1/admin/organisms/no-such-${stamp}/ownership`, { method: 'POST', headers: auth(op.token), body: JSON.stringify({ ghii: bob.name }) });
    assert(rest.status === 404 && rest.body?.error?.code === 'NOT_FOUND', `REST: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
    const after = await listed();
    assert(after.length === before.length && !after.some(o => o.id === `no-such-${stamp}`), `organisms after the refusals: ${after.length} (before ${before.length})`);
});

finish();
