/**
 * @file test/e2e-extension-rows-installer-reader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's choice of who an extension reads as when nobody is present reaches its
 *   row reads (F-c96b4c4bc2, coherence review C1).
 *
 *   The owner may set an extension an agent installed to read, unattended, as that agent ('installer')
 *   instead of with the owner's own reach (the default). ctx.files, ctx.datapackage and the AI jobs
 *   of a scheduled run followed the choice; the row calls of ctx.workspace read with the node's system
 *   reader, which shows every row whatever its label. So an organism row labelled away from AI, which
 *   the agent's own attended call is refused, reached the agent's extension on a schedule although the
 *   owner had narrowed it.
 *
 *   Setup: owner A, A's agent holding ext:write and ext:invoke, an organism with classification on and
 *   a row space that names the agent's extension. Two rows: one unlabelled, one labelled "board",
 *   whose audience is A and which AI does not read.
 *     1  USE KEPT: on the default, a scheduled readRows answers both rows, as before.
 *     2  HOLE: with 'installer' set by A in person, the scheduled readRows answers the open row and not
 *        the board row. Red on the old code: the board row came back.
 *     3  The agent's own attended readRows was refused the board row all along.
 *     4  USE KEPT: A widens it back to 'owner', and the scheduled read answers both rows again.
 *   Each run keeps what it read in the extension's own memory (`ext:<name>`, readable by anyone), and the
 *   test reads that record back with GET /v1/memory/ext:<name>/<key>, beside the schedule's own record.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-extension-rows-installer-reader
 * @version-history
 *   2026-12-17 — Initial (security review portion 26, F-c96b4c4bc2).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

let A!: RegisteredOwner;
let agent = { gaii: '', token: '' };
let orgId = '', ws = '';
const EXT = `erirext${stamp}`;
const OPEN_ROW = `ROW-OPEN-${stamp}`;
const BOARD_ROW = `ROW-BOARD-${stamp}`;
const schedules: string[] = [];

const SCRIPTS = {
    ingest: `export default async function(ctx, input){
        return ctx.workspace.appendRows(input.org, input.ws, 'alert', [
            { rowId: 'r-open', body: { severity: 'low', note: '${OPEN_ROW}' } },
            { rowId: 'r-board', body: { severity: 'high', note: '${BOARD_ROW}' } }]);
    }`,
    // Reads the row space and keeps what it saw under `input.as`.
    keep: `export default async function(ctx, input){
        var page = await ctx.workspace.readRows(input.org, input.ws, 'alert', {});
        var notes = (page.rows || []).map(function(r){ return r.body && r.body.note; });
        await ctx.memory.set(input.as, { notes: notes });
        return { notes: notes };
    }`,
};

/** A schedule of `keep` that A makes and fires; the schedule's id. */
async function fireKeep(as: string): Promise<string> {
    const mk = await json('/v1/schedules', { method: 'POST', headers: auth(A.token), body: JSON.stringify({
        name: `keep-${as}-${stamp}`, kind: 'extension', cron: '0 5 * * *', extension_name: EXT, action_id: 'keep', input: { org: orgId, ws, as },
    }) });
    assert(mk.status === 201, `schedule: ${show(mk)}`);
    const id = (mk.body.data.schedule?.id ?? mk.body.data.id) as string;
    schedules.push(id);
    const t = await json(`/v1/schedules/${id}/trigger`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(t.status === 200, `trigger: ${show(t)}`);
    return id;
}
/** The schedule ran once and succeeded, and what its run kept under `as`. */
async function keptBy(id: string, as: string): Promise<string[]> {
    const s = await json(`/v1/schedules/${id}`, { headers: auth(A.token) });
    assert(s.status === 200 && s.body.data.schedule.lastRunResult === 'success' && s.body.data.schedule.runCount === 1, `the run: ${show(s)}`);
    const m = await json(`/v1/memory/ext:${EXT}/${as}`);
    assert(m.status === 200 && Array.isArray(m.body.data?.value?.notes), `what the run kept: ${show(m)}`);
    return m.body.data.value.notes as string[];
}
const authority = async (): Promise<string> => {
    const r = await json(`/v1/extensions/${EXT}/unattended-reader`, { headers: auth(A.token) });
    assert(r.status === 200, `the setting: ${show(r)}`);
    return r.body.data.authority as string;
};
const setAuthority = (value: string) => json(`/v1/extensions/${EXT}/unattended-reader`, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ authority: value }) });

console.log('\n=== The owner\'s "read as installer" choice reaches unattended row reads (F-c96b4c4bc2) ===\n');

await test('Setup: an owner, the agent that installs the extension, an organism with a labelled row', async () => {
    A = await registerOwner(BASE, `erira${stamp}`);
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'rowsinstaller', owner: A.name, capabilities: ['memory'], scopes: ['ext:write', 'ext:invoke'] }) });
    assert(reg.status === 201, `agent: ${show(reg)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(reg.body.data.private_key as string, 'base64'))).toString('base64');
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
    assert(tok.body.ok === true, `agent token: ${show(tok)}`);
    agent = { gaii, token: tok.body.data.token as string };

    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: `Erir Org ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `organism: ${show(o)}`);
    orgId = o.body.data.organism.id;
    const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Rows', manifest: {
        manifestVersion: '1', name: 'Rows', kind: 'project',
        objectTypes: [{ name: 'alert', namespace: 'shared.alert', mode: 'records', backing: 'rows', writeRole: 'member', schemaRef: 'schema:alert@1',
            indexOn: ['severity'], extensions: [`${A.name}/${EXT}`] }],
    } }) });
    assert(w.status === 201, `workspace: ${show(w)}`);
    ws = w.body.data.ws;

    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'installer reader rows e2e', author: 'e2e' },
        actions: Object.keys(SCRIPTS).map(id => ({ id, method: 'POST', path: `/${id}`, script: id })),
        workspace: { read: true, rows: true },
    });
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ manifest, scripts: SCRIPTS }) });
    assert(inst.status === 201, `the agent installs: ${show(inst)}`);
    const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(agent.token), body: '{}' });
    assert(act.status === 200, `activate: ${show(act)}`);
    const ing = await json(`/v1/ext/${EXT}/ingest`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ org: orgId, ws }) });
    assert(ing.status === 200 && ing.body.data?.written === 2, `ingest: ${show(ing)}`);

    const on = await json('/v1/admin/config', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ changes: [{ path: 'classification.mode', value: 'owner' }] }) });
    assert(on.status === 200, `classification on: ${show(on)}`);
    const policy = await json('/v1/classification/policy', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ level: 'organism', organism_id: orgId, policy: {
        enabled: true,
        labels: [{ id: 'board', rank: 25, name: { en: 'Board only', fi: 'Hallitus', es: 'Junta' }, aiVisibility: 'hidden', audience: { people: [A.name] } }],
    } }) });
    assert(policy.status === 200 && policy.body.data.applied === true, `organism policy: ${show(policy)}`);
    const lr = await json('/v1/classification/label', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ kind: 'row', organism_id: orgId, ws, space: 'alert', row_id: 'r-board', label: 'board' }) });
    assert(lr.status === 200 && lr.body.data.applied === true, `label the row: ${show(lr)}`);
});

await test('1. USE KEPT: on the default, a scheduled read answers both rows', async () => {
    assert(await authority() === 'owner', 'the default is the owner\'s reach');
    const id = await fireKeep('seen1');
    const notes = await keptBy(id, 'seen1');
    assert(notes.includes(OPEN_ROW) && notes.includes(BOARD_ROW), `both rows: ${JSON.stringify(notes)}`);
});

await test("2. With 'installer' set, the scheduled read answers the open row and not the board row", async () => {
    const set = await setAuthority('installer');
    assert(set.status === 200, `set: ${show(set)}`);
    assert(await authority() === 'installer', 'the setting reads back');
    const id = await fireKeep('seen2');
    const notes = await keptBy(id, 'seen2');
    assert(notes.includes(OPEN_ROW), `the open row: ${JSON.stringify(notes)}`);
    assert(!notes.includes(BOARD_ROW), `the board row must not reach the agent's run: ${JSON.stringify(notes)}`);
});

await test("3. The agent's own attended read was refused the board row all along", async () => {
    const r = await json(`/v1/ext/${EXT}/keep`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ org: orgId, ws, as: 'seen3' }) });
    assert(r.status === 200, `attended: ${show(r)}`);
    const m = await json(`/v1/memory/ext:${EXT}/seen3`);
    assert(m.status === 200 && Array.isArray(m.body.data?.value?.notes), `what the call kept: ${show(m)}`);
    const notes = m.body.data.value.notes as string[];
    assert(notes.includes(OPEN_ROW) && !notes.includes(BOARD_ROW), `attended: ${JSON.stringify(notes)}`);
});

await test("4. USE KEPT: widened back to 'owner', the scheduled read answers both rows again", async () => {
    const set = await setAuthority('owner');
    assert(set.status === 200, `set: ${show(set)}`);
    assert(await authority() === 'owner', 'the setting reads back');
    const id = await fireKeep('seen4');
    const notes = await keptBy(id, 'seen4');
    assert(notes.includes(OPEN_ROW) && notes.includes(BOARD_ROW), `both rows: ${JSON.stringify(notes)}`);
});

await test('5. An agent of the owner without ext:write may not change the choice; it stays as the owner set it', async () => {
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'rowsreader', owner: A.name, capabilities: ['memory'], scopes: ['memory:read'] }) });
    assert(reg.status === 201, `agent: ${show(reg)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(reg.body.data.private_key as string, 'base64'))).toString('base64');
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
    assert(tok.body.ok === true, `agent token: ${show(tok)}`);
    const r = await json(`/v1/extensions/${EXT}/unattended-reader`, { method: 'PATCH', headers: auth(tok.body.data.token as string), body: JSON.stringify({ authority: 'installer' }) });
    assert(r.status === 403, `a read-only agent sets the choice: ${show(r)}`);
    assert(await authority() === 'owner', 'the owner\'s choice is unchanged');
});

await test('Cleanup: the schedules go', async () => {
    for (const id of schedules) await json(`/v1/schedules/${id}`, { method: 'DELETE', headers: auth(A.token) });
});

finish();
