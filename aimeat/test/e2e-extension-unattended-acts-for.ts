/**
 * @file test/e2e-extension-unattended-acts-for.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension run an agent starts with nobody present reads as that agent, as the same
 *   agent's direct call does (coherence review C2, the owner's decision).
 *
 *   The owner's own extension reads a file named in its input. The owner's agent holds ext:invoke and
 *   task:write, and not storage:read. Its direct call of the action is refused the owner's private
 *   file. A schedule the agent makes for the same action read the file with the owner's reach, because
 *   the unattended run judged the read against the owner unless the owner had set 'installer', and the
 *   owner installed this extension in person.
 *     1  The agent's direct call is refused the private file (the twin).
 *     2  The agent's schedule of the same action is refused it too. Red on the code before the change
 *        (2026-12-17 and again 2026-12-18): the run read the file, size 18.
 *     3  USE KEPT: the owner's own schedule of the same action reads it.
 *   Each run keeps what it learned in the extension's own memory (`ext:<name>`, readable by anyone), and
 *   the test reads that record back with GET /v1/memory/ext:<name>/<key>, beside the schedule's record.
 *   A schedule saved before the change keeps the owner's reach: test/unit/extension-acts-for-keep.test.ts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-extension-unattended-acts-for
 * @version-history
 *   2026-12-18 — On the shared harness; every write and refusal is followed by a read.
 *   2026-12-17 — Initial (security review portion 26, coherence review C2).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test, type JsonResponse } from './helpers/harness.js';

const stamp = Date.now().toString(36).slice(-6);

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
function call(method: 'GET' | 'POST' | 'DELETE', path: string, token?: string, body?: unknown): Promise<JsonResponse<Body>> {
    return json<Body>(path, {
        method,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
}
const show = (r: JsonResponse<Body>) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

const EXT = `eafext${stamp}`;
const FILE_KEY = `private/eaf-${stamp}.txt`;
const FILE_TEXT = 'alice private note';
let A!: RegisteredOwner;
let G!: McpAgent;
let ref = '';

const SCRIPTS = {
    // Reads the file named in the input and keeps what it learned under `input.as`.
    probe: `export default async function(ctx, input){
        var out;
        try { var got = await ctx.files.read(input.ref); out = got ? { ok: true, size: got.size } : { ok: true, size: null }; }
        catch (e) { out = { ok: false, message: String(e && e.message || e) }; }
        await ctx.memory.set(input.as, out);
        return out;
    }`,
};

/** What a run kept under `as`, read back from the extension's own memory. */
async function kept(as: string): Promise<{ ok: boolean; size?: number | null; message?: string }> {
    const m = await call('GET', `/v1/memory/ext:${EXT}/${as}`);
    assert(m.status === 200 && typeof m.body.data?.value?.ok === 'boolean', `what the run kept: ${show(m)}`);
    return m.body.data.value;
}

/** A schedule of `probe` made and fired by `token`, read back as run once and successfully, then deleted; its id. */
async function scheduledProbe(token: string, as: string): Promise<string> {
    const mk = await call('POST', '/v1/schedules', token, {
        name: `probe-${as}-${stamp}`, kind: 'extension', cron: '0 5 * * *', extension_name: EXT, action_id: 'probe', input: { ref, as },
    });
    assert(mk.status === 201, `schedule: ${show(mk)}`);
    const id = (mk.body.data.schedule?.id ?? mk.body.data.id) as string;
    const t = await call('POST', `/v1/schedules/${id}/trigger`, token, {});
    assert(t.status === 200, `trigger: ${show(t)}`);
    const s = await call('GET', `/v1/schedules/${id}`, A.token);
    assert(s.status === 200 && s.body.data.schedule.lastRunResult === 'success' && s.body.data.schedule.runCount === 1, `the run: ${show(s)}`);
    const del = await call('DELETE', `/v1/schedules/${id}`, A.token);
    assert(del.status === 200, `delete: ${show(del)}`);
    return id;
}
/** The deleted schedule is gone. */
async function gone(id: string): Promise<void> {
    const g = await call('GET', `/v1/schedules/${id}`, A.token);
    assert(g.status === 404, `the schedule is still there: ${show(g)}`);
}

console.log('\n=== An agent\'s unattended extension run reads as the agent (coherence review C2) ===\n');

await test('Setup: the owner\'s extension, a private file, an agent with ext:invoke and task:write', async () => {
    A = await registerOwner(BASE, `eafa${stamp}`);
    const put = await call('POST', '/v1/storage', A.token, { key: FILE_KEY, data: Buffer.from(FILE_TEXT).toString('base64'), mime_type: 'text/plain', visibility: 'private' });
    assert(put.status === 201, `storage: ${show(put)}`);
    ref = `${A.ghii}/${FILE_KEY}`;
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'acts for e2e', author: 'e2e' },
        actions: Object.keys(SCRIPTS).map(id => ({ id, method: 'POST', path: `/${id}`, script: id })),
    });
    const inst = await call('POST', '/v1/extensions', A.token, { manifest, scripts: SCRIPTS });
    assert(inst.status === 201, `install: ${show(inst)}`);
    const act = await call('POST', `/v1/extensions/${EXT}/activate`, A.token, {});
    assert(act.status === 200, `activate: ${show(act)}`);
    G = await makeAgent(BASE, A, ['ext:invoke', 'task:write']);
});

await test("1. The agent's direct call is refused the owner's private file", async () => {
    const r = await call('POST', `/v1/ext/${EXT}/probe`, G.token, { ref, as: 'direct' });
    assert(r.status === 200 && r.body.data?.ok === false, `direct: ${show(r)}`);
    const got = await kept('direct');
    assert(got.ok === false, `the direct call read the file: ${JSON.stringify(got)}`);
});

await test("2. The agent's schedule of the same action is refused it too", async () => {
    const id = await scheduledProbe(G.token, 'agentrun');
    const probe = await kept('agentrun');
    assert(probe.ok === false, `the agent's unattended run read the owner's private file: ${JSON.stringify(probe)}`);
    await gone(id);
});

await test("2b. The agent may not widen its unattended reach: the owner's reader choice refuses it", async () => {
    const before = await call('GET', `/v1/extensions/${EXT}/unattended-reader`, A.token);
    assert(before.status === 200, `the setting: ${show(before)}`);
    const r = await json<Body>(`/v1/extensions/${EXT}/unattended-reader`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${G.token}` }, body: JSON.stringify({ authority: 'owner' }) });
    assert(r.status === 403, `the agent changes the owner's choice: ${show(r)}`);
    const after = await call('GET', `/v1/extensions/${EXT}/unattended-reader`, A.token);
    assert(after.status === 200 && after.body.data.authority === before.body.data.authority, `the choice changed: ${show(after)}`);
});

await test("3. USE KEPT: the owner's own schedule reads it", async () => {
    const id = await scheduledProbe(A.token, 'ownerrun');
    const probe = await kept('ownerrun');
    assert(probe.ok === true && probe.size === FILE_TEXT.length, `the owner's run: ${JSON.stringify(probe)}`);
    await gone(id);
});

finish();
