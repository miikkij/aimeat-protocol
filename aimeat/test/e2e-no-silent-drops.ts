/**
 * @file e2e-no-silent-drops.ts
 * @description E2E for three routes that took part of a request, dropped it without a word and
 *   answered success (pitfall analysis 2026-11-21, registry cluster "silent drops"):
 *   - POST /v1/agents/:name/tasks with a field a task does not take (`tags`): 201, and the answer
 *     names it in `ignored_fields`;
 *   - POST /v1/organisms/:id/workspaces with a records space whose `schemaRef` has no schema under
 *     `schemas`: 201, nothing is locked, and `ignored_fields` names the schemaRef;
 *   - POST /v1/organisms/:id/workspace/records/publish into a space whose strict lock closes a schema
 *     that says additionalProperties: true: the extra field is refused and the refusal says the
 *     strict lock closed it (services/workspace/operations/gate.ts, the batch publish).
 *   Each with the case where nothing was dropped, which must carry no `ignored_fields`.
 *   Seen red first: before the change neither answer had `ignored_fields` and the batch refusal had
 *   no word about the lock.
 * @version-history
 *   2026-12-25 — The second owner meets the private organism as a missing one, 404 (consumer accounts phase 1, row 7).
 *   2026-12-15 — Rule 2b: the stored tasks and the workspace records (published and refused) are read back.
 *   2026-12-13 — Three extra fields in one record are one refusal naming all three, with the workspace's
 *     own remedy (aimeat_workspace_update `schemas`) and no lock mode.
 *   v1.1.0 — 2026-11-21 — The shared harness (test/helpers/harness.ts), and a second owner who is no
 *     member is refused a publish into the strict space.
 *   v1.0.0 — 2026-11-21 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=no-silent-drops

import { BASE, test, assert, json, expectHiddenFromOther, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const short = (b: any) => (b === undefined ? '' : String(JSON.stringify(b)).slice(0, 400));
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

console.log('\n=== AIMEAT No Silent Drops E2E ===\n');

const stamp = Date.now();
const ownerName = `drops${stamp}`;
const AGENT = 'dropper';
let ownerTok = '';
let org = '';

await test('Setup: an owner, one of their agents and an organism', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerTok = owner.token;
    await connectAgentByDevice(BASE, { owner: ownerName, ownerToken: ownerTok, name: AGENT, scopes: ['memory:read'] });
    const made = await json('/v1/organisms', { method: 'POST', headers: auth(ownerTok), body: JSON.stringify({ name: 'Drops org', visibility: 'private' }) });
    assert(made.status === 201, `organism: ${made.status} ${short(made.body)}`);
    org = made.body.data?.id ?? made.body.data?.organism?.id;
    assert(!!org, `no organism id: ${short(made.body)}`);
});

await test('A task create names a field the task does not take', async () => {
    const r = await json(`/v1/agents/${AGENT}/tasks`, {
        method: 'POST', headers: auth(ownerTok),
        body: JSON.stringify({ title: `Sort the inbox ${stamp}`, description: 'by sender', tags: ['inbox'], status: 'draft' }),
    });
    assert(r.status === 201, `create: ${r.status} ${short(r.body)}`);
    assert(JSON.stringify(r.body.data?.ignored_fields) === JSON.stringify(['tags']), `ignored_fields: ${short(r.body.data?.ignored_fields)}`);
    assert(!('tags' in (r.body.data?.task ?? {})), 'the task should not claim to hold tags');
    const t = ((await json(`/v1/agents/${AGENT}/tasks`, { headers: auth(ownerTok) })).body.data?.tasks ?? []).find((x: any) => x.title === `Sort the inbox ${stamp}`);
    assert(t && !(t.tags ?? []).includes('inbox'), `the stored task holds no tags: ${short(t)}`);
});

await test('A task create whose every field is taken carries no ignored_fields', async () => {
    const r = await json(`/v1/agents/${AGENT}/tasks`, {
        method: 'POST', headers: auth(ownerTok),
        body: JSON.stringify({ title: `File the receipts ${stamp}`, description: 'monthly', rules: ['be brief'], status: 'draft' }),
    });
    assert(r.status === 201, `create: ${r.status} ${short(r.body)}`);
    assert(!('ignored_fields' in r.body.data), `unexpected ignored_fields: ${short(r.body.data?.ignored_fields)}`);
    const t = ((await json(`/v1/agents/${AGENT}/tasks`, { headers: auth(ownerTok) })).body.data?.tasks ?? []).find((x: any) => x.title === `File the receipts ${stamp}`);
    assert(t?.description === 'monthly', `the stored task: ${short(t)}`);
});

let ws = '';
// Rule 2b read twin: the workspace's records as the owner reads them, as text to search for an instance id.
const storedRecords = async (): Promise<string> =>
    JSON.stringify((await json(`/v1/organisms/${encodeURIComponent(org)}/workspace/records?ws=${ws}`, { headers: auth(ownerTok) })).body.data?.records ?? []);
await test('A workspace create names a schemaRef that locked nothing, and locks the schema it was given', async () => {
    const r = await json(`/v1/organisms/${encodeURIComponent(org)}/workspaces`, {
        method: 'POST', headers: auth(ownerTok),
        body: JSON.stringify({
            name: 'Drops',
            manifest: { objectTypes: [
                { name: 'deal', namespace: 'deals', schemaRef: 'schema:deal@1', mode: 'records' },
                { name: 'lead', namespace: 'leads', schemaRef: 'schema:lead@1', mode: 'records' },
            ] },
            schemas: { deals: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, title: { type: 'string' } } } },
        }),
    });
    assert(r.status === 201, `create: ${r.status} ${short(r.body)}`);
    ws = r.body.data.ws;
    const ignored = (r.body.data.ignored_fields ?? []).map((f: any) => f.field);
    assert(JSON.stringify(ignored) === JSON.stringify(['manifest.objectTypes[1].schemaRef']), `ignored_fields: ${short(r.body.data.ignored_fields)}`);
    assert(JSON.stringify(r.body.data.schemas_locked) === JSON.stringify(['deals']), `schemas_locked: ${short(r.body.data.schemas_locked)}`);
});

await test('A batch publish under the strict lock refuses the extra field and says the lock closed it', async () => {
    const r = await json(`/v1/organisms/${encodeURIComponent(org)}/workspace/records/publish`, {
        method: 'POST', headers: auth(ownerTok),
        body: JSON.stringify({ ws, namespace: 'deals', records: [
            { id: 'd1', value: { id: 'd1', title: 'Listed only' } },
            { id: 'd2', value: { id: 'd2', title: 'With an extra', colour: 'red' } },
        ] }),
    });
    const results: any[] = r.body.data?.results ?? r.body.error?.details?.results ?? [];
    const ok = results.find(x => x.instance === 'd1');
    const refused = results.find(x => x.instance === 'd2');
    assert(ok?.ok === true, `d1 should publish: ${short(r.body)}`);
    assert(refused?.ok === false && refused.code === 'INVALID', `d2 should be refused: ${short(refused)}`);
    const msg = String(refused.violations?.[0]?.message ?? '');
    assert(msg.includes('"colour"') && msg.includes('strict'), `the refusal should name the field and the strict lock: ${msg}`);
    const recs = await storedRecords();
    assert(recs.includes('"d1"') && !recs.includes('"d2"'), `d1 is stored and d2 is not: ${recs.slice(0, 300)}`);
});

await test('Three extra fields are one refusal that names all three and what a writer can do', async () => {
    const r = await json(`/v1/organisms/${encodeURIComponent(org)}/workspace/records/publish`, {
        method: 'POST', headers: auth(ownerTok),
        body: JSON.stringify({ ws, namespace: 'deals', records: [
            { id: 'd4', value: { id: 'd4', title: 'Three extras', tili: 'a', teksti: 'b', luoja: 'c' } },
        ] }),
    });
    const results: any[] = r.body.data?.results ?? r.body.error?.details?.results ?? [];
    const refused = results.find(x => x.instance === 'd4');
    assert(refused?.ok === false && refused.code === 'INVALID', `d4 should be refused: ${short(refused)}`);
    const extra = (refused.violations ?? []).filter((v: any) => v.schema_rule === 'additionalProperties');
    assert(extra.length === 1, `one refusal for the extra fields: ${short(refused.violations)}`);
    const msg = String(extra[0].message);
    // The first 120 characters carry every name, so an app tool that shortens the answer still shows them.
    assert(['"tili"', '"teksti"', '"luoja"'].every(n => msg.slice(0, 120).includes(n)), `every field named first: ${msg}`);
    assert(msg.includes('aimeat_workspace_update') && !/schemaMode|schema_mode/.test(msg), `what a writer can do, and no lock mode: ${msg}`);
    assert(!(await storedRecords()).includes('"d4"'), 'the refused d4 is not stored');
});

const otherName = `dropsb${stamp}`;
let otherTok = '';
await test('A second owner, not a member, cannot publish into the organism\'s records space', async () => {
    otherTok = (await registerOwner(BASE, otherName)).token;
    const r = await json(`/v1/organisms/${encodeURIComponent(org)}/workspace/records/publish`, {
        method: 'POST', headers: auth(otherTok),
        body: JSON.stringify({ ws, namespace: 'deals', records: [{ id: 'd3', value: { id: 'd3', title: 'Not mine to add' } }] }),
    });
    expectHiddenFromOther(r, 'a non-member publishes a record');
    assert(!(await storedRecords()).includes('"d3"'), 'the refused d3 is not stored');
});

await test('Cleanup: the owners this suite made are gone', async () => {
    const r = await json(`/v1/owners/${ownerName}`, { method: 'DELETE', headers: auth(ownerTok) });
    assert(r.status === 200, `delete: ${r.status} ${short(r.body)}`);
    const o = await json(`/v1/owners/${otherName}`, { method: 'DELETE', headers: auth(otherTok) });
    assert(o.status === 200, `delete the second owner: ${o.status} ${short(o.body)}`);
});

finish();
