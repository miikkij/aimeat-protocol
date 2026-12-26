/**
 * @file test/e2e-work-delivery-metadata.ts
 * @description What a provider adds about a delivery (`metadata`) is stored with it and read by the
 *   requester. POST /v1/work/:tc/deliver and aimeat_work_deliver have taken the field since the work
 *   exchange was built (2026-02-25), and no surface stored it until 2026-12-14
 *   (wish-field-reach-poikkeusten-248-rivi-l-pi-ja-testit-stub-skannau).
 *
 *   The claims, each separate:
 *     1. Delivered over REST with metadata, the requester reads it on GET /v1/work/:tc and in its sent list.
 *     2. Delivered over the node MCP tool with metadata, the requester reads it the same way.
 *     3. Metadata over 16 kB is refused before anything is settled: the item stays accepted.
 *     4. An owner who is not a party reads nothing of the item (404).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=work-delivery-metadata
 * @version-history
 *   2026-12-26 — An outsider gets the 404 of a missing item, was 403 (consumer accounts phase 3).
 *   2026-12-14 — Initial, with the stored metadata.
 */
import { BASE, test, assert, json, finish, expectHiddenFromOther } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, mcpRpc, openSession } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);
const ACTION = `wdm-${STAMP}`;
const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { 'Content-Type': 'application/json', ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });

console.log('\n=== Work delivery metadata E2E ===\n');

// The first owner on the runner's emptied database is the operator, who mints the requester's pacing.
const op = await registerOwner(BASE, `wdmop${STAMP}`);
const reqOwner = await registerOwner(BASE, `wdmrq${STAMP}`);
const provOwner = await registerOwner(BASE, `wdmpv${STAMP}`);
const stranger = await registerOwner(BASE, `wdmst${STAMP}`);
const requester = await makeAgent(BASE, { name: reqOwner.name, token: reqOwner.token }, ['*'], 'asker');
const provider = await makeAgent(BASE, { name: provOwner.name, token: provOwner.token }, ['*'], 'doer');
const outsider = await makeAgent(BASE, { name: stranger.name, token: stranger.token }, ['*'], 'nosy');

/** Ask the provider for one work item and have it accepted; answers its tracking code. */
async function acceptedItem(): Promise<string> {
    const submitted = await json('/v1/work', auth(requester.token, {
        method: 'POST', body: JSON.stringify({ action_id: ACTION, provider_gaii: provider.gaii, input: { text: 'probe' }, ttl_hours: 24 }),
    }));
    assert(submitted.status === 201, `work submit: ${submitted.status} ${JSON.stringify(submitted.body.error)}`);
    const tc = submitted.body.data.tracking_code as string;
    const accepted = await json(`/v1/work/${tc}/accept`, auth(provider.token, { method: 'POST' }));
    assert(accepted.status === 200, `accept: ${accepted.status} ${JSON.stringify(accepted.body.error)}`);
    return tc;
}

await test('Setup: the provider publishes an action and the requester has pacing to ask with', async () => {
    const publish = await json('/v1/actions', auth(provider.token, {
        method: 'POST', body: JSON.stringify({
            id: ACTION, display_name: 'Metadata probe', description: 'A delivery that carries metadata',
            input_schema: { type: 'object', properties: { text: { type: 'string' } } },
            output_schema: { type: 'object', properties: { result: { type: 'string' } } },
            pricing: { toll_morsels: 5 },
        }),
    }));
    assert(publish.status === 201, `publish action: ${publish.status} ${JSON.stringify(publish.body.error)}`);
    const mint = await json('/v1/admin/mint', auth(op.token, { method: 'POST', body: JSON.stringify({ gaii: requester.gaii, amount: 100 }) }));
    assert(mint.status === 200, `mint: ${mint.status} ${JSON.stringify(mint.body.error)}`);
});

const META = { model: 'probe-model-1', sources: ['https://example.org/a'], note: 'checked twice' };
/** The same JSON whatever the key order: PostgreSQL's jsonb stores an object's keys in its own order. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));

await test('1. REST: the delivery\'s metadata is stored, and the requester reads it on the item and in its sent list', async () => {
    const tc = await acceptedItem();
    const d = await json(`/v1/work/${tc}/deliver`, auth(provider.token, { method: 'POST', body: JSON.stringify({ output: { result: 'done' }, metadata: META }) }));
    assert(d.status === 200 && canon(d.body.data.metadata) === canon(META), `deliver: ${d.status} ${JSON.stringify(d.body.data ?? d.body.error)}`);
    const item = await json(`/v1/work/${tc}`, auth(requester.token));
    assert(item.status === 200 && item.body.data.status === 'delivered' && canon(item.body.data.metadata) === canon(META),
        `the requester's read: ${JSON.stringify(item.body.data).slice(0, 400)}`);
    const sent = await json('/v1/work/sent', auth(requester.token));
    const row = (sent.body.data.items as any[]).find(w => w.tracking_code === tc);
    assert(canon(row?.metadata) === canon(META), `the sent list: ${JSON.stringify(row).slice(0, 300)}`);
});

await test('2. MCP: aimeat_work_deliver stores the metadata, and the requester reads it', async () => {
    const tc = await acceptedItem();
    const s = await openSession(BASE, provider.token, 'e2e-work-delivery-metadata');
    const r = await mcpRpc(s, 'tools/call', { name: 'aimeat_work_deliver', arguments: { tracking_code: tc, output: { result: 'mcp' }, metadata: { model: 'probe-model-2' } } });
    assert(r.result?.isError !== true, `MCP deliver: ${JSON.stringify(r.result ?? r.error).slice(0, 300)}`);
    const item = await json(`/v1/work/${tc}`, auth(requester.token));
    assert(item.body.data.status === 'delivered' && item.body.data.metadata?.model === 'probe-model-2', `the requester's read: ${JSON.stringify(item.body.data).slice(0, 300)}`);
});

let openTc = '';

await test('3. Metadata over 16 kB is refused before anything is settled: the item stays accepted', async () => {
    openTc = await acceptedItem();
    const big = { blob: 'x'.repeat(17 * 1024) };
    const d = await json(`/v1/work/${openTc}/deliver`, auth(provider.token, { method: 'POST', body: JSON.stringify({ output: { result: 'big' }, metadata: big }) }));
    assert(d.status === 400 && d.body.error?.code === 'INVALID_INPUT', `oversize: ${d.status} ${JSON.stringify(d.body.error)}`);
    const item = await json(`/v1/work/${openTc}`, auth(requester.token));
    assert(item.body.data.status === 'accepted' && item.body.data.metadata === undefined && item.body.data.output == null,
        `the refused delivery changed the item: ${JSON.stringify(item.body.data).slice(0, 300)}`);
});

await test('4. An owner who is not a party reads nothing of the item (404)', async () => {
    const r = await json(`/v1/work/${openTc}`, auth(outsider.token));
    expectHiddenFromOther(r, 'another account');
    assert(r.body.error?.code === 'NOT_FOUND' && r.body.data === undefined, `outsider: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const deliver = await json(`/v1/work/${openTc}/deliver`, auth(outsider.token, { method: 'POST', body: JSON.stringify({ output: { result: 'x' }, metadata: { model: 'hijack' } }) }));
    expectHiddenFromOther(deliver, `outsider delivers: ${deliver.status}`);
    const item = await json(`/v1/work/${openTc}`, auth(requester.token));
    assert(item.body.data.status === 'accepted' && item.body.data.metadata === undefined, 'the outsider changed the item');
});

finish();
