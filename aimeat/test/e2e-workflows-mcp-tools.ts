/**
 * @file test/e2e-workflows-mcp-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workflow tools an agent reaches over the node MCP answer as their REST routes do:
 *   a save answers its version and refuses a stale expected_version; get, versions, preflight, one
 *   run, cancel, rerun, restore, history, fold and delete each answer their own result or their
 *   route's refusal code. An agent that holds workflow:read only reads and changes nothing: every
 *   changing tool is refused, and the workflow and its live run are as they were.
 *
 *   Moved out of e2e-workflows.ts, which was past its length, with no change to what it asserts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workflows-mcp-tools
 * @version-history
 *   2026-12-25 -- It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-14 -- aimeat_workflow_delete read back on the owner's GET /v1/workflows list and the versions tool.
 *   2026-12-14 -- aimeat_workflow_rerun continues a run that ended partial (an input check on a missing key);
 *     the owner reads the same run open again with the rerun on its log; a workflow:read agent is refused and
 *     the run stays partial (Rule 2b, stub scan batch A).
 *   v1.0.0 -- 2026-12-05 -- Initial: the MCP tool test moved from e2e-workflows.ts.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const STAMP = Date.now().toString(36).slice(-6);
const owner = await registerOwner(BASE, `wfmcp${STAMP}`);
const auth = { Authorization: `Bearer ${owner.token}` };

await test('over MCP: versions, one run, preflight, cancel, rerun, restore, history, fold and delete answer as their REST routes do', async () => {
    const bot = await makeAgent(BASE, owner, ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
    const s = await openSession(BASE, bot.token, 'e2e-workflows-mcp-tools');
    const call = async (name: string, args: Record<string, unknown>) => {
        const o = await callTool(s, name, args);
        return { isError: o.isError, raw: o.text, data: o.isError ? null : o.data };
    };
    const id = 'mcp-tools';
    const DEF = {
        title: { en_US: 'MCP tools' }, description: { en_US: 'one human step' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', parallel: true,
        steps: [{
            id: 'gate', description: { en_US: 'Gate' }, required_to_function: 'none',
            action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }] } },
        }],
    };
    try {
        // A save answers its version; a save that names a version the workflow has left is refused.
        const s1 = await call('aimeat_workflow_save', { id, definition: DEF });
        assert(!s1.isError && s1.data.version === 1, `first save: ${s1.raw}`);
        const s2 = await call('aimeat_workflow_save', { id, definition: { ...DEF, maxCostUsd: 0.5 }, expected_version: 1 });
        assert(!s2.isError && s2.data.version === 2, `second save on version 1: ${s2.raw}`);
        const stale = await call('aimeat_workflow_save', { id, definition: DEF, expected_version: 1 });
        assert(stale.isError && stale.raw.startsWith('VERSION_CONFLICT') && stale.raw.includes(onSurface({ mcp: 'current_version: 2', cli: '{"current_version":2}' })), `a stale save: ${stale.raw}`);

        const got = await call('aimeat_workflow_get', { id });
        assert(!got.isError && got.data.version === 2 && got.data.health?.workflowId === id, `get answers version and health: ${got.raw.slice(0, 300)}`);

        const vs = await call('aimeat_workflow_versions', { id });
        assert(!vs.isError && vs.data.current === 2 && vs.data.versions.length === 2 && vs.data.versions[0].change.settings.includes('maxCostUsd'), `versions: ${vs.raw.slice(0, 400)}`);
        const v1 = await call('aimeat_workflow_versions', { id, version: 1 });
        assert(!v1.isError && v1.data.version === 1 && v1.data.definition.maxCostUsd === null, `version 1 whole: ${v1.raw.slice(0, 300)}`);
        const v9 = await call('aimeat_workflow_versions', { id, version: 9 });
        assert(v9.isError && v9.raw.startsWith('NOT_FOUND'), `a version that is not kept: ${v9.raw}`);

        const pre = await call('aimeat_workflow_preflight', { id });
        assert(!pre.isError && Array.isArray(pre.data.steps), `preflight: ${pre.raw.slice(0, 300)}`);

        const run = await call('aimeat_workflow_run', { id, mode: 'full' });
        assert(!run.isError && typeof run.data.runId === 'string', `run: ${run.raw}`);
        const runId = run.data.runId as string;
        const one = await call('aimeat_workflow_run_get', { id, run_id: runId });
        assert(!one.isError && one.data.status === 'waiting-step' && one.data.steps.gate.state === 'waiting-human' && one.data.defVersion === 2, `one run: ${one.raw.slice(0, 300)}`);
        const early = await call('aimeat_workflow_rerun', { id, run_id: runId, step_id: 'gate' });
        assert(early.isError && early.raw.startsWith('RUN_NOT_PARTIAL'), `a live run is not continued: ${early.raw}`);

        // An agent that may only read workflows reads these and changes nothing.
        const reader = await makeAgent(BASE, owner, ['workflow:read']);
        const rs = await openSession(BASE, reader.token, 'e2e-workflows-mcp-tools-reader');
        const readable = await callTool(rs, 'aimeat_workflow_versions', { id });
        assert(!readable.isError && readable.data.current === 2, `a read-only agent reads the versions: ${readable.text.slice(0, 200)}`);
        const changing: Array<[string, Record<string, unknown>]> = [
            ['aimeat_workflow_cancel', { id, run_id: runId }],
            ['aimeat_workflow_rerun', { id, run_id: runId, step_id: 'gate' }],
            ['aimeat_workflow_restore', { id, version: 1 }],
            ['aimeat_workflow_fold', { id }],
            ['aimeat_workflow_delete', { id, with_runs: true }],
        ];
        for (const [name, args] of changing) {
            const o = await callTool(rs, name, args);
            const answered = !o.isError && !o.data?.code && !o.data?.message && !o.data?._text;
            assert(!answered, `${name} answered an agent that holds workflow:read only: ${o.text.slice(0, 200)}`);
        }
        const after = await json(`/v1/workflows/${id}`, { headers: auth });
        assert(after.status === 200 && after.body.data.version === 2, `the refused calls changed nothing: ${after.status} ${after.body?.data?.version}`);
        const stillWaiting = await json(`/v1/workflows/${id}/runs/${runId}`, { headers: auth });
        assert(stillWaiting.body.data.status === 'waiting-step', `the run is still live: ${stillWaiting.body?.data?.status}`);

        const c = await call('aimeat_workflow_cancel', { id, run_id: runId });
        assert(!c.isError && c.data.cancelled === runId, `cancel: ${c.raw}`);
        const c2 = await call('aimeat_workflow_cancel', { id, run_id: runId });
        assert(c2.isError && c2.raw.startsWith('RUN_NOT_CANCELLABLE'), `a second cancel: ${c2.raw}`);
        const none = await call('aimeat_workflow_run_get', { id, run_id: '00000000-0000-4000-8000-000000000000' });
        assert(none.isError && none.raw.startsWith('NOT_FOUND'), `an unknown run: ${none.raw}`);

        const same = await call('aimeat_workflow_restore', { id, version: 2 });
        assert(same.isError && same.raw.startsWith('ALREADY_CURRENT'), `restoring the current version: ${same.raw}`);
        const back = await call('aimeat_workflow_restore', { id, version: 1 });
        assert(!back.isError && back.data.version === 3 && back.data.restored_from === 1, `restore: ${back.raw}`);
        const cur = await json(`/v1/workflows/${id}`, { headers: auth });
        assert(cur.body.data.version === 3 && cur.body.data.maxCostUsd === null, 'the restored definition is the current one');

        const hist = await call('aimeat_workflow_history', { id });
        assert(!hist.isError && hist.data.keeps.runs === 50 && hist.data.foldable === 0 && hist.data.count === 0, `history: ${hist.raw}`);
        const fold = await call('aimeat_workflow_fold', { id });
        assert(!fold.isError && fold.data.folded === 0 && fold.data.dropped === 0, `fold: ${fold.raw}`);

        const del = await call('aimeat_workflow_delete', { id, with_runs: true });
        assert(!del.isError && del.data.deleted === id && del.data.runsDropped === true, `delete: ${del.raw}`);
        const gone = await json(`/v1/workflows/${id}`, { headers: auth });
        assert(gone.status === 404, `the workflow is gone: ${gone.status}`);
        const runGone = await json(`/v1/memory/workflows.run.${id}.${runId}`, { headers: auth });
        assert(runGone.status === 404, `its run went with it: ${runGone.status}`);
        // The owner's workflow list and the agent's version read no longer hold it (Rule 2b, 2026-12-14).
        const listed = await json('/v1/workflows', { headers: auth });
        assert(listed.status === 200 && !JSON.stringify(listed.body.data).includes(`"${id}"`), `the owner's list still holds the deleted workflow: ${JSON.stringify(listed.body.data).slice(0, 300)}`);
        const vsGone = await call('aimeat_workflow_versions', { id });
        assert(vsGone.isError, `the versions of the deleted workflow still answer: ${vsGone.raw.slice(0, 200)}`);
        const del2 = await call('aimeat_workflow_delete', { id });
        assert(del2.isError && del2.raw.startsWith('NOT_FOUND'), `a second delete: ${del2.raw}`);
    } finally {
        await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
    }
});

await test('another owner\'s agent reads none of this owner\'s workflows', async () => {
    const other = await registerOwner(BASE, `wfmco${STAMP}`);
    const theirs = await makeAgent(BASE, other, ['workflow:read', 'workflow:write']);
    const ts = await openSession(BASE, theirs.token, 'e2e-workflows-mcp-tools-other');
    const own = await json('/v1/workflows/fenced', { method: 'PUT', headers: auth, body: JSON.stringify({
        title: { en_US: 'Fenced' }, description: { en_US: 'x' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'g', description: { en_US: 'g' }, required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'x', options: [{ id: 'a', label: 'a' }] } } }],
    }) });
    assert(own.status === 200, `the owner's save: ${own.status} ${JSON.stringify(own.body?.error ?? '')}`);
    try {
        const read = await callTool(ts, 'aimeat_workflow_get', { id: 'fenced' });
        // A workflow is looked up in the caller's own keyspace, so another owner's id is simply not there.
        assert(read.isError === true && /not found/i.test(read.text), `another owner's agent read the workflow: ${read.text.slice(0, 200)}`);
        const del = await callTool(ts, 'aimeat_workflow_delete', { id: 'fenced' });
        assert(del.isError === true, `another owner's agent deleted the workflow: ${del.text.slice(0, 200)}`);
        const still = await json('/v1/workflows/fenced', { headers: auth });
        assert(still.status === 200, `the workflow after the other agent's calls: ${still.status}`);
    } finally {
        await json('/v1/workflows/fenced?withRuns=true', { method: 'DELETE', headers: auth });
    }
});

// Rule 2b, stub scan 2026-12-14: aimeat_workflow_rerun continues a run that ended partial, read back by the
// owner on GET /v1/workflows/:id/runs/:runId. The step fails its input check (a key that is not there),
// so the run ends partial without an agent; the key is written and the run is continued.
await test('over MCP: a run that ended partial is continued from its failed step; a workflow:read agent is refused and the run stays partial', async () => {
    const id = 'mcp-rerun';
    const NEED = `wfmcp.need.${STAMP}`;
    const runOf = async (runId: string) => (await json(`/v1/workflows/${id}/runs/${runId}`, { headers: auth })).body.data;
    const waitFor = async (runId: string, ok: (r: any) => boolean, what: string) => {
        for (let i = 0; i < 40; i++) {
            const r = await runOf(runId);
            if (ok(r)) return r;
            await new Promise(res => setTimeout(res, 250));
        }
        throw new Error(`the run never reached: ${what} (${JSON.stringify((await runOf(runId))?.steps).slice(0, 200)})`);
    };
    const DEF = {
        title: { en_US: 'MCP rerun' }, description: { en_US: 'one human step that needs a key' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', parallel: true,
        steps: [{
            id: 'gate', description: { en_US: 'Gate' }, required_to_function: { kind: 'deterministic', key: NEED, op: 'exists' },
            action: { kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }] } },
        }],
    };
    try {
        const put = await json(`/v1/workflows/${id}`, { method: 'PUT', headers: auth, body: JSON.stringify(DEF) });
        assert(put.status === 200, `save: ${put.status} ${JSON.stringify(put.body?.error)}`);
        const st = await json(`/v1/workflows/${id}/run`, { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
        assert(st.status === 200 && typeof st.body.data.runId === 'string', `run: ${st.status} ${JSON.stringify(st.body?.error ?? st.body?.data)}`);
        const runId = st.body.data.runId as string;
        const partial = await waitFor(runId, r => r.status === 'partial', 'partial');
        assert(partial.steps.gate.state === 'input-red', `the step failed its input check: ${partial.steps.gate.state}`);

        const reader = await makeAgent(BASE, owner, ['workflow:read']);
        const refused = await callTool(await openSession(BASE, reader.token, 'e2e-workflows-rerun-reader'), 'aimeat_workflow_rerun', { id, run_id: runId, step_id: 'gate' });
        assert(refused.isError, `a workflow:read agent continued the run: ${refused.text.slice(0, 200)}`);
        const still = await runOf(runId);
        assert(still.status === 'partial' && !(still.reruns?.length), `the refused call changed the run: ${still.status} ${JSON.stringify(still.reruns)}`);

        const w = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key: NEED, value: 'present', visibility: 'private' }) });
        assert(w.status === 201, `write the key: ${w.status}`);
        const bot = await makeAgent(BASE, owner, ['workflow:read', 'workflow:write', 'memory:read', 'memory:read-as-owner']);
        const go = await callTool(await openSession(BASE, bot.token, 'e2e-workflows-rerun'), 'aimeat_workflow_rerun', { id, run_id: runId, step_id: 'gate' });
        assert(!go.isError && go.data.runId === runId && JSON.stringify(go.data.reset) === '["gate"]', `rerun: ${go.text.slice(0, 300)}`);
        const open = await waitFor(runId, r => r.steps.gate.state === 'waiting-human', 'the gate waits for a person');
        assert(open.status === 'waiting-step' && !open.endedAt && open.reruns?.length === 1 && open.reruns[0].stepId === 'gate',
            `the owner reads the same run open again with the rerun on its log: ${open.status} ${JSON.stringify(open.reruns)}`);
        const runs = await json(`/v1/workflows/${id}/runs`, { headers: auth });
        assert(runs.body.data.runs.filter((x: any) => x.runId === runId).length === 1, 'still one run, not a second one');
    } finally {
        await json(`/v1/workflows/${id}?withRuns=true`, { method: 'DELETE', headers: auth });
        await json(`/v1/memory/${NEED}`, { method: 'DELETE', headers: auth });
    }
});

finish();
