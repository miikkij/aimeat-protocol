/**
 * @file test/e2e-refusals-ai-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of each calibrator, classification, visibility and data map route that no
 *   suite refused yet. The calibrator is the owner's in person or an agent's that holds the words for
 *   the owner's private records, so an agent without memory:read-as-owner is refused every read and
 *   one without memory:write-as-owner every change, while another owner finds no such project (404).
 *   A classification scan needs memory:write, the visibility settings signals:read or signals:write,
 *   and the tie between an app and an agent is its owner's: another owner is refused with 403 and an
 *   agent without memory:write with 403. Each refusal stands beside the rightful caller's same call
 *   answering 2xx, and a read after a refused write shows the stored state as it was.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-ai-2
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const STAMP = Date.now().toString(36).slice(-6);
const auth = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 400);

let A: RegisteredOwner;          // the owner whose records these are
let B: RegisteredOwner;          // another owner on the same node
let plain: McpAgent;             // A's agent with memory:read and memory:write only
let reader: McpAgent;            // A's agent that reads the owner's private records and writes none
let signalsReader: McpAgent;     // A's agent with signals:read only

let project = '';
let batch = '';

const APP = `tie${STAMP}.html`;
const APP_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Tie probe</title></head><body><h1>Tie probe</h1></body></html>';

const projectOf = async (): Promise<any> => (await json(`/v1/calibrator/${project}`, { headers: auth(A.token) })).body?.data?.project;
const versionCount = async (): Promise<number> => ((await json(`/v1/calibrator/${project}/versions`, { headers: auth(A.token) })).body?.data?.versions ?? []).length;
const batchIds = async (): Promise<string[]> =>
    ((await json(`/v1/calibrator/${project}/batches`, { headers: auth(A.token) })).body?.data?.batches ?? []).map((b: any) => b.batchId as string);
const heldAgents = async (): Promise<string[]> =>
    ((await json(`/v1/datamap/apps/${A.name}/${APP}`, { headers: auth(A.token) })).body?.data?.data_map?.held ?? []).map((r: any) => r.agent as string);

console.log('\n=== Refusals on the calibrator, classification, visibility and data map routes ===\n');

await test('setup: an operator, two owners, three agents of the first, a calibration with a version and a batch', async () => {
    await setupOperator(BASE, ADMIN_PW, `raiop${STAMP}`);   // the node's operator, so A and B are plain owners
    A = await registerOwner(BASE, `raia${STAMP}`);
    B = await registerOwner(BASE, `raib${STAMP}`);
    plain = await makeAgent(BASE, A, ['memory:read', 'memory:write'], `raiplain${STAMP}`);
    reader = await makeAgent(BASE, A, ['memory:read-as-owner'], `raireader${STAMP}`);
    signalsReader = await makeAgent(BASE, A, ['signals:read'], `raisig${STAMP}`);
    const p = await json('/v1/calibrator', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Blueprint prompt' }) });
    assert(p.status === 201, `project: ${p.status} ${short(p.body?.error)}`);
    project = p.body.data.project.projectId;
    const v = await json(`/v1/calibrator/${project}/versions`, {
        method: 'POST', headers: auth(A.token), body: JSON.stringify({ prompt: 'Describe {thing}.', targetOutput: '{}', changelog: 'First' }),
    });
    assert(v.status === 201, `version: ${v.status} ${short(v.body?.error)}`);
    const b = await json(`/v1/calibrator/${project}/batches`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ promptVersion: 1 }) });
    assert(b.status === 201, `batch: ${b.status} ${short(b.body?.error)}`);
    batch = b.body.data.batch.batchId;
});

await test('the calibrator reads: an agent without memory:read-as-owner is refused, another owner finds nothing, the owner reads', async () => {
    const refused = [
        await json('/v1/calibrator/templates', { headers: auth(plain.token) }),
        await json(`/v1/calibrator/${project}/detail`, { headers: auth(plain.token) }),
        await json(`/v1/calibrator/${project}/versions`, { headers: auth(plain.token) }),
        await json(`/v1/calibrator/${project}/versions/1`, { headers: auth(plain.token) }),
        await json(`/v1/calibrator/${project}/batches`, { headers: auth(plain.token) }),
        await json(`/v1/calibrator/${project}/batches/${batch}`, { headers: auth(plain.token) }),
    ];
    for (const [i, r] of refused.entries()) {
        assert(r.status === 403 && r.body?.error?.code === 'ACCESS_DENIED', `read ${i} without memory:read-as-owner: ${r.status} ${short(r.body?.error)}`);
    }
    expectHiddenFromOther(await json(`/v1/calibrator/${project}/detail`, { headers: auth(B.token) }), 'another owner reads the detail');
    // A list is read under the caller's own name, so another owner's list of this id is empty.
    const listB = await json(`/v1/calibrator/${project}/versions`, { headers: auth(B.token) });
    assert(listB.status === 200 && listB.body.data.versions.length === 0, `another owner lists no versions: ${short(listB.body?.data)}`);
    const batchesB = await json(`/v1/calibrator/${project}/batches`, { headers: auth(B.token) });
    assert(batchesB.status === 200 && batchesB.body.data.batches.length === 0, `another owner lists no batches: ${short(batchesB.body?.data)}`);
    expectHiddenFromOther(await json(`/v1/calibrator/${project}/versions/1`, { headers: auth(B.token) }), 'another owner reads a version');
    expectHiddenFromOther(await json(`/v1/calibrator/${project}/batches/${batch}`, { headers: auth(B.token) }), 'another owner reads the batch');

    const own = [
        await json('/v1/calibrator/templates', { headers: auth(A.token) }),
        await json(`/v1/calibrator/${project}/detail`, { headers: auth(A.token) }),
        await json(`/v1/calibrator/${project}/versions`, { headers: auth(A.token) }),
        await json(`/v1/calibrator/${project}/versions/1`, { headers: auth(A.token) }),
        await json(`/v1/calibrator/${project}/batches`, { headers: auth(A.token) }),
        await json(`/v1/calibrator/${project}/batches/${batch}`, { headers: auth(A.token) }),
    ];
    for (const [i, r] of own.entries()) assert(r.status === 200, `the owner's read ${i}: ${r.status} ${short(r.body?.error)}`);
    // The word that reads the owner's private records reads them for an agent too.
    const byReader = await json(`/v1/calibrator/${project}/detail`, { headers: auth(reader.token) });
    assert(byReader.status === 200, `an agent holding memory:read-as-owner reads: ${byReader.status} ${short(byReader.body?.error)}`);
});

await test('the calibrator changes: agents without memory:write-as-owner are refused each, and the project stays as it was', async () => {
    const nameBefore = (await projectOf()).name;
    const versionsBefore = await versionCount();
    const batchesBefore = await batchIds();
    for (const agent of [plain, reader]) {
        const put = await json(`/v1/calibrator/${project}`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ name: 'Taken over' }) });
        assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `${agent.name} renames: ${put.status} ${short(put.body?.error)}`);
        const ver = await json(`/v1/calibrator/${project}/versions`, {
            method: 'POST', headers: auth(agent.token), body: JSON.stringify({ prompt: 'x', targetOutput: '{}', changelog: 'x' }),
        });
        assert(ver.status === 403 && ver.body?.error?.code === 'ACCESS_DENIED', `${agent.name} adds a version: ${ver.status} ${short(ver.body?.error)}`);
        const bat = await json(`/v1/calibrator/${project}/batches`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ promptVersion: 1 }) });
        assert(bat.status === 403 && bat.body?.error?.code === 'ACCESS_DENIED', `${agent.name} adds a batch: ${bat.status} ${short(bat.body?.error)}`);
        const upd = await json(`/v1/calibrator/${project}/batches/${batch}`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ models: [] }) });
        assert(upd.status === 403 && upd.body?.error?.code === 'ACCESS_DENIED', `${agent.name} changes the batch: ${upd.status} ${short(upd.body?.error)}`);
        const delB = await json(`/v1/calibrator/${project}/batches/${batch}`, { method: 'DELETE', headers: auth(agent.token) });
        assert(delB.status === 403 && delB.body?.error?.code === 'ACCESS_DENIED', `${agent.name} deletes the batch: ${delB.status} ${short(delB.body?.error)}`);
        const delP = await json(`/v1/calibrator/${project}`, { method: 'DELETE', headers: auth(agent.token) });
        assert(delP.status === 403 && delP.body?.error?.code === 'ACCESS_DENIED', `${agent.name} deletes the project: ${delP.status} ${short(delP.body?.error)}`);
    }
    expectHiddenFromOther(await json(`/v1/calibrator/${project}`, { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ name: 'Taken over' }) }), 'another owner renames');
    expectHiddenFromOther(await json(`/v1/calibrator/${project}/batches/${batch}`, { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ models: [] }) }), 'another owner changes the batch');

    assert((await projectOf()).name === nameBefore, 'the name is unchanged');
    assert(await versionCount() === versionsBefore, 'no version was added');
    assert(sameJson(await batchIds(), batchesBefore), 'the batches are as they were');

    // The positive controls, in an order that leaves nothing behind.
    const put = await json(`/v1/calibrator/${project}`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ name: 'Blueprint prompt, renamed' }) });
    assert(put.status === 200, `the owner renames: ${put.status} ${short(put.body?.error)}`);
    const ver = await json(`/v1/calibrator/${project}/versions`, {
        method: 'POST', headers: auth(A.token), body: JSON.stringify({ prompt: 'Describe {thing} in full.', targetOutput: '{}', changelog: 'Second' }),
    });
    assert(ver.status === 201, `the owner adds a version: ${ver.status} ${short(ver.body?.error)}`);
    const bat = await json(`/v1/calibrator/${project}/batches`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ promptVersion: 2 }) });
    assert(bat.status === 201, `the owner adds a batch: ${bat.status} ${short(bat.body?.error)}`);
    const upd = await json(`/v1/calibrator/${project}/batches/${batch}`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ models: [] }) });
    assert(upd.status === 200, `the owner changes the batch: ${upd.status} ${short(upd.body?.error)}`);
    const delB = await json(`/v1/calibrator/${project}/batches/${batch}`, { method: 'DELETE', headers: auth(A.token) });
    assert(delB.status === 200, `the owner deletes the batch: ${delB.status} ${short(delB.body?.error)}`);
    const delP = await json(`/v1/calibrator/${project}`, { method: 'DELETE', headers: auth(A.token) });
    assert(delP.status === 200, `the owner deletes the project: ${delP.status} ${short(delP.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/calibrator/${project}`, { headers: auth(A.token) }), 'the deleted project');
});

await test('a classification scan: an agent without memory:write is refused and the labels stay; the owner scans', async () => {
    const key = `refusals.scan.${STAMP}`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key, value: { note: 'call me at 040 1234567' }, visibility: 'private' }) });
    assert(w.status === 201, `record: ${w.status} ${short(w.body?.error)}`);
    const before = await json(`/v1/classification/label?key=${encodeURIComponent(key)}`, { headers: auth(A.token) });
    const r = await json('/v1/classification/scan', { method: 'POST', headers: auth(signalsReader.token), body: JSON.stringify({ keys: [key] }) });
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `scan without memory:write: ${r.status} ${short(r.body?.error)}`);
    const plainReader = await makeAgent(BASE, A, ['memory:read'], `raiscan${STAMP}`);
    const r2 = await json('/v1/classification/scan', { method: 'POST', headers: auth(plainReader.token), body: JSON.stringify({ keys: [key] }) });
    assert(r2.status === 403 && r2.body?.error?.code === 'SCOPE_DENIED', `scan with memory:read only: ${r2.status} ${short(r2.body?.error)}`);
    const after = await json(`/v1/classification/label?key=${encodeURIComponent(key)}`, { headers: auth(A.token) });
    assert(sameJson(after.body?.data, before.body?.data), `the refused scans left the label as it was: ${short(after.body?.data)}`);
    // Classification is off on the runner's node, and turning it on is a node setting, not this suite's
    // subject: the owner's scan passes the gate and reaches the service, which says it is off.
    const own = await json('/v1/classification/scan', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ keys: [key] }) });
    assert(own.status === 409 && own.body?.error?.code === 'CLASSIFICATION_OFF', `the owner scans: ${own.status} ${short(own.body?.error)}`);
});

await test('the visibility settings: an agent without signals:read is refused the reads, one without signals:write the changes', async () => {
    for (const path of ['/v1/visibility/settings', '/v1/visibility/behaviour/settings']) {
        const r = await json(path, { headers: auth(plain.token) });
        assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `${path} without signals:read: ${r.status} ${short(r.body?.error)}`);
        const own = await json(path, { headers: auth(A.token) });
        assert(own.status === 200, `the owner reads ${path}: ${own.status} ${short(own.body?.error)}`);
    }
    const before = (await json('/v1/visibility/behaviour/settings', { headers: auth(A.token) })).body.data;
    const put = await json('/v1/visibility/behaviour/settings', { method: 'PUT', headers: auth(signalsReader.token), body: JSON.stringify({ fixer: !before.fixer }) });
    assert(put.status === 403 && put.body?.error?.code === 'SCOPE_DENIED', `behaviour settings without signals:write: ${put.status} ${short(put.body?.error)}`);
    const sync = await json('/v1/visibility/feed/stripe-sync', { method: 'POST', headers: auth(signalsReader.token), body: JSON.stringify({ check_only: true }) });
    assert(sync.status === 403 && sync.body?.error?.code === 'SCOPE_DENIED', `stripe sync without signals:write: ${sync.status} ${short(sync.body?.error)}`);
    const after = (await json('/v1/visibility/behaviour/settings', { headers: auth(A.token) })).body.data;
    assert(after.fixer === before.fixer && after.updated_at === before.updated_at, `the refused change left the settings as they were: ${short(after)}`);
    const own = await json('/v1/visibility/behaviour/settings', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ fixer: !before.fixer }) });
    assert(own.status === 200 && own.body.data.fixer === !before.fixer, `the owner changes them: ${own.status} ${short(own.body?.error ?? own.body?.data)}`);
    // The owner has no Stripe key on the runner's node, and a real one is out of reach of a test: the
    // owner's sync passes the gate and stops at the payment setup, with that step's own code.
    const ownSync = await json('/v1/visibility/feed/stripe-sync', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ check_only: true }) });
    assert(ownSync.status === 409 && ownSync.body?.error?.code === 'PSP_NOT_CONFIGURED', `the owner's stripe sync: ${ownSync.status} ${short(ownSync.body?.error)}`);
});

await test('the tie between an app and an agent: another owner and an agent without memory:write are refused, the tie stays', async () => {
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ filename: APP, content: Buffer.from(APP_HTML).toString('base64'), mime_type: 'text/html', name: 'Tie probe', description: 'E2E' }),
    });
    assert(pub.status === 201, `publish: ${pub.status} ${short(pub.body?.error)}`);
    const tied = await json(`/v1/datamap/apps/${A.name}/${APP}/agents/${signalsReader.name}`, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ made_for: true }) });
    assert(tied.status === 200, `the owner ties the app: ${tied.status} ${short(tied.body?.error)}`);
    assert((await heldAgents()).includes(signalsReader.name), 'the map names the agent');

    const putB = await json(`/v1/datamap/apps/${A.name}/${APP}/agents/${plain.name}`, { method: 'PUT', headers: auth(B.token), body: '{}' });
    assert(putB.status === 403 && putB.body?.error?.code === 'FORBIDDEN', `another owner ties: ${putB.status} ${short(putB.body?.error)}`);
    const putAgent = await json(`/v1/datamap/apps/${A.name}/${APP}/agents/${plain.name}`, { method: 'PUT', headers: auth(signalsReader.token), body: '{}' });
    assert(putAgent.status === 403 && putAgent.body?.error?.code === 'SCOPE_DENIED', `an agent without memory:write ties: ${putAgent.status} ${short(putAgent.body?.error)}`);
    const delB = await json(`/v1/datamap/apps/${A.name}/${APP}/agents/${signalsReader.name}`, { method: 'DELETE', headers: auth(B.token) });
    assert(delB.status === 403 && delB.body?.error?.code === 'FORBIDDEN', `another owner unties: ${delB.status} ${short(delB.body?.error)}`);
    const delAgent = await json(`/v1/datamap/apps/${A.name}/${APP}/agents/${signalsReader.name}`, { method: 'DELETE', headers: auth(signalsReader.token) });
    assert(delAgent.status === 403 && delAgent.body?.error?.code === 'SCOPE_DENIED', `an agent without memory:write unties: ${delAgent.status} ${short(delAgent.body?.error)}`);

    const held = await heldAgents();
    assert(held.includes(signalsReader.name) && !held.includes(plain.name), `the refused calls left the map as it was: ${short(held)}`);
    const untie = await json(`/v1/datamap/apps/${A.name}/${APP}/agents/${signalsReader.name}`, { method: 'DELETE', headers: auth(A.token) });
    assert(untie.status === 200, `the owner unties: ${untie.status} ${short(untie.body?.error)}`);
    assert(!(await heldAgents()).includes(signalsReader.name), 'the tie is gone');
    await json(`/v1/apps/${APP}`, { method: 'DELETE', headers: auth(A.token) });
});

finish();
