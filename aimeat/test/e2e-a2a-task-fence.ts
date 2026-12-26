/**
 * @file test/e2e-a2a-task-fence.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The A2A methods that answer a task ask the rules the task reads ask (security review
 *   portion 21), at POST /v1/a2a/:owner/:agent:
 *     - message/send with a taskId answers the task, so it asks task:read and the classic task rule
 *       before the turn is written; it answered any task of the account (F-ddd27dc3a2).
 *     - A task stream ends when the request's credential no longer holds; it re-read the task's
 *       existence only and went on for up to 30 minutes (F-2f84610792).
 *     - An AG-UI run (GET /v1/agui/:owner/:agent/:taskId) ends with RUN_ERROR UNAUTHORIZED when its
 *       credential ends (the AG-UI twin of F-2f84610792).
 *     - A Task's history ends at a stopped agent's stop for the agent's own read, as GET
 *       /v1/agents/v2/messages does (coherence C2).
 *   Kept: the creator adds a turn to its own task; a stream whose credential holds hears the task move;
 *   the account holder reads every turn.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=a2a-task-fence
 * @version-history
 *   2026-12-26 — A wait for silence keeps its time (helpers/whole-wait.ts).
 *   2026-12-16 -- Another account's owner is refused 403 on the task, and the turn list is read back.
 *   2026-12-16 -- Initial (F-ddd27dc3a2, F-2f84610792, coherence C2; security review portion 21).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, test, assert, json as harnessJson, finish } from './helpers/harness.js';
import { wholeWait } from './helpers/whole-wait.js';

/** A REST call as `token`. */
const json = (path: string, token: string, opts: RequestInit = {}) =>
    harnessJson(path, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers as Record<string, string> | undefined) } });

let rpcId = 0;
const endpoint = (owner: string, agent: string) => `${BASE}/v1/a2a/${encodeURIComponent(owner)}/${encodeURIComponent(agent)}`;
const rpcInit = (token: string, method: string, params: unknown, signal?: AbortSignal): RequestInit => ({
    method: 'POST', ...(signal ? { signal } : {}),
    headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
});

/** One non-streaming A2A 1.0 JSON-RPC call. */
async function rpc(owner: string, agent: string, token: string, method: string, params: unknown) {
    const res = await fetch(endpoint(owner, agent), rpcInit(token, method, params));
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = { _raw: text }; }
    return { body, result: body?.result, error: body?.error, raw: text };
}

/** An open A2A stream: the data frames so far, and whether the node ended it. */
interface Stream { frames: any[]; ended: boolean; waitFor(n: number, ms: number): Promise<boolean>; close(): void }

async function openStream(owner: string, agent: string, token: string, method: string, params: unknown): Promise<Stream> {
    const ctrl = new AbortController();
    const res = await fetch(endpoint(owner, agent), rpcInit(token, method, params, ctrl.signal));
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const s: Stream = {
        frames: [], ended: false,
        async waitFor(n: number, ms: number) {
            const until = Date.now() + ms;
            while (s.frames.length < n && !s.ended && Date.now() < until) await new Promise(r => setTimeout(r, 50));
            return s.frames.length >= n;
        },
        close() { ctrl.abort(); },
    };
    let buf = '';
    void (async () => {
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                let i: number;
                while ((i = buf.indexOf('\n\n')) >= 0) {
                    const block = buf.slice(0, i);
                    buf = buf.slice(i + 2);
                    for (const line of block.split('\n')) {
                        if (line.startsWith('data:')) { try { s.frames.push(JSON.parse(line.slice(5).trim())); } catch { /* not JSON */ } }
                    }
                }
            }
        } catch { /* aborted */ } finally {
            // A refusal before the stream opens is one JSON-RPC answer, not a server-sent frame.
            if (!s.frames.length && buf.trim()) { try { s.frames.push(JSON.parse(buf)); } catch { /* not JSON */ } }
            s.ended = true;
        }
    })();
    return s;
}

const turnTexts = (task: any): string[] => (task?.history ?? []).map((m: any) => m.parts?.[0]?.text);
const taskOf = (frame: any) => frame?.result?.task ?? frame?.result;

async function run(): Promise<void> {
    console.log('\n🧪 A2A methods that answer a task ask the task rules\n');
    const stamp = Date.now().toString(36);
    const alice = await registerOwner(BASE, `a2f${stamp}`);
    const worker = await makeAgent(BASE, alice, ['*'], 'a2f-worker');
    const creator = await makeAgent(BASE, alice, ['messages:send', 'task:write', 'task:read'], 'a2f-creator');
    // May send turns and holds task:read, but is neither the creator nor the worker of the task.
    const bystander = await makeAgent(BASE, alice, ['messages:send', 'task:read'], 'a2f-bystander');

    const ownerTaskRes = await json('/v1/agents/v2/tasks', alice.token, {
        method: 'POST', body: JSON.stringify({ assignedTo: worker.gaii, input: [{ kind: 'text', text: 'The owner\'s own work.' }] }),
    });
    assert(ownerTaskRes.status === 201, `owner task ${ownerTaskRes.status}: ${JSON.stringify(ownerTaskRes.body?.error)}`);
    const ownerTask = ownerTaskRes.body.data.task.taskId as string;

    /** The turns of a task as the account holder reads them over REST. */
    const ownerTurns = async (taskId: string): Promise<string[]> => {
        const r = await json(`/v1/agents/v2/messages?task_id=${taskId}&limit=200`, alice.token);
        assert(r.status === 200, `owner turn list ${r.status}`);
        return (r.body.data.messages ?? []).map((m: any) => m.parts?.[0]?.text);
    };

    await test('message/send with the taskId of another principal\'s task is refused, naming agent:write, and no turn is written', async () => {
        const r = await rpc(alice.name, worker.name, bystander.token, 'SendMessage', {
            message: { messageId: `b-${stamp}`, role: 'ROLE_USER', taskId: ownerTask, parts: [{ text: 'Let me read this.' }] },
        });
        assert(!!r.error && String(r.error.message).includes('agent:write'), `expected the read rule's refusal, got ${r.raw.slice(0, 300)}`);
        const turns = await ownerTurns(ownerTask);
        assert(!turns.includes('Let me read this.'), `no turn was filed, got ${JSON.stringify(turns)}`);
        const task = await json(`/v1/agents/v2/tasks/${ownerTask}`, alice.token);
        assert(task.status === 200 && task.body.data.task.taskId === ownerTask, `the account holder reads the task, got ${task.status}`);
    });

    await test('another account\'s owner sending a turn to that task is refused with 403 ACCESS_DENIED, and no turn is written', async () => {
        const bob = await registerOwner(BASE, `a2fb${stamp}`);
        const res = await fetch(endpoint(alice.name, worker.name), rpcInit(bob.token, 'SendMessage', {
            message: { messageId: `x-${stamp}`, role: 'ROLE_USER', taskId: ownerTask, parts: [{ text: 'From outside the account.' }] },
        }));
        const body = await res.json().catch(() => null) as any;
        assert(res.status === 403 && body?.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${res.status} ${JSON.stringify(body?.error)}`);
        assert(!(await ownerTurns(ownerTask)).includes('From outside the account.'), 'no turn was filed');
    });

    await test('message/stream with that taskId is refused the same way', async () => {
        const s = await openStream(alice.name, worker.name, bystander.token, 'SendStreamingMessage', {
            message: { messageId: `bs-${stamp}`, role: 'ROLE_USER', taskId: ownerTask, parts: [{ text: 'Stream it to me.' }] },
        });
        await s.waitFor(1, 4000);
        s.close();
        assert(!!s.frames[0]?.error && String(s.frames[0].error.message).includes('agent:write'), `expected the refusal, got ${String(JSON.stringify(s.frames[0])).slice(0, 300)}`);
        assert(!(await ownerTurns(ownerTask)).includes('Stream it to me.'), 'no turn was filed');
    });

    let creatorTask = '';
    await test('kept: the creator makes a task and adds a turn to it with message/send and its taskId', async () => {
        const made = await rpc(alice.name, worker.name, creator.token, 'SendMessage', {
            message: { messageId: `c1-${stamp}`, role: 'ROLE_USER', parts: [{ text: 'First, the plan.' }] },
        });
        creatorTask = made.result?.task?.id as string;
        assert(typeof creatorTask === 'string', `the creator's task: ${made.raw.slice(0, 300)}`);
        const more = await rpc(alice.name, worker.name, creator.token, 'SendMessage', {
            message: { messageId: `c2-${stamp}`, role: 'ROLE_USER', taskId: creatorTask, parts: [{ text: 'Then, the details.' }] },
        });
        const task = more.result?.task;
        assert(!more.error && task?.id === creatorTask, `expected the task back, got ${more.raw.slice(0, 300)}`);
        assert(turnTexts(task).includes('Then, the details.'), `its own new turn is in the history, got ${JSON.stringify(turnTexts(task))}`);
        assert((await ownerTurns(creatorTask)).includes('Then, the details.'), 'the account holder reads the new turn');
    });

    /** A task of a fresh agent, made over A2A; answers the agent and the task id. */
    async function streamerWithTask(tag: string) {
        const agent = await makeAgent(BASE, alice, ['messages:send', 'task:write', 'task:read'], `a2f-${tag}`);
        const made = await rpc(alice.name, worker.name, agent.token, 'SendMessage', {
            message: { messageId: `${tag}-${stamp}`, role: 'ROLE_USER', parts: [{ text: `Work for ${tag}.` }] },
        });
        const id = made.result?.task?.id as string;
        assert(typeof id === 'string', `${tag} task: ${made.raw.slice(0, 300)}`);
        return { agent, id };
    }
    const cancel = async (taskId: string) => {
        const r = await json(`/v1/agents/v2/tasks/${taskId}/cancel`, alice.token, { method: 'POST', body: '{}' });
        assert(r.status === 200, `cancel ${r.status}: ${JSON.stringify(r.body?.error)}`);
    };

    await test('a task stream whose token is revoked sends nothing more and ends when the task next moves', async () => {
        const { agent, id } = await streamerWithTask('revoked');
        const s = await openStream(alice.name, worker.name, agent.token, 'SubscribeToTask', { id });
        assert(await s.waitFor(1, 5000), `the first frame, got ${JSON.stringify(s.frames).slice(0, 300)}`);
        const rv = await harnessJson('/v1/auth/revoke', { method: 'POST', headers: { Authorization: `Bearer ${agent.token}` } });
        assert(rv.status === 200, `revoke ${rv.status}`);
        const after = await json(`/v1/agents/v2/tasks/${id}`, agent.token);
        assert(after.status === 401, `the revoked token is refused on REST, got ${after.status}`);
        await cancel(id);
        await wholeWait(() => s.waitFor(2, 3000));
        s.close();
        assert(s.frames.length === 1, `no frame after the revoke, got ${s.frames.length}: ${JSON.stringify(s.frames.slice(1)).slice(0, 300)}`);
        const owner = await json(`/v1/agents/v2/tasks/${id}`, alice.token);
        assert(owner.status === 200 && owner.body.data.task.status === 'cancelled', `the account holder reads the task cancelled, got ${owner.status} ${owner.body?.data?.task?.status}`);
    });

    await test('kept: a task stream whose token holds hears the task move', async () => {
        const { agent, id } = await streamerWithTask('holds');
        const s = await openStream(alice.name, worker.name, agent.token, 'SubscribeToTask', { id });
        assert(await s.waitFor(1, 5000), 'the first frame');
        await cancel(id);
        await s.waitFor(2, 5000);
        s.close();
        assert(s.frames.length === 2, `a second frame after the cancel, got ${s.frames.length}`);
        assert(taskOf(s.frames[1])?.id === id, `the frame is the task, got ${JSON.stringify(s.frames[1]).slice(0, 200)}`);
    });

    /** Open an AG-UI watch of a task: its events so far, and whether the node ended it. */
    async function aguiWatch(token: string, taskId: string) {
        const ctrl = new AbortController();
        const res = await fetch(`${BASE}/v1/agui/${encodeURIComponent(alice.name)}/${encodeURIComponent(worker.name)}/${taskId}`,
            { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal: ctrl.signal });
        const w = { status: res.status, events: [] as any[], body: null as any, ended: false, close: () => ctrl.abort() };
        if (res.status !== 200) { w.body = await res.json().catch(() => null); w.ended = true; return w; }
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        void (async () => {
            try {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buf += dec.decode(value, { stream: true });
                    let i: number;
                    while ((i = buf.indexOf('\n\n')) >= 0) {
                        const line = buf.slice(0, i); buf = buf.slice(i + 2);
                        if (line.startsWith('data: ')) { try { w.events.push(JSON.parse(line.slice(6))); } catch { /* not JSON */ } }
                    }
                }
            } catch { /* aborted */ } finally { w.ended = true; }
        })();
        return w;
    }
    const waitUntil = async (pred: () => boolean, ms: number) => {
        const until = Date.now() + ms;
        while (!pred() && Date.now() < until) await new Promise(r => setTimeout(r, 50));
        return pred();
    };

    await test('AG-UI: a run whose token is revoked ends with RUN_ERROR UNAUTHORIZED and does not report the task\'s end', async () => {
        const { agent, id } = await streamerWithTask('agui-revoked');
        const w = await aguiWatch(agent.token, id);
        assert(w.status === 200 && await waitUntil(() => w.events.length > 0, 5000), `the run starts, got ${w.status}`);
        const rv = await harnessJson('/v1/auth/revoke', { method: 'POST', headers: { Authorization: `Bearer ${agent.token}` } });
        assert(rv.status === 200, `revoke ${rv.status}`);
        await cancel(id);
        await waitUntil(() => w.ended, 5000);
        w.close();
        const types = w.events.map((e: any) => e.type);
        assert(!types.includes('RUN_FINISHED'), `no RUN_FINISHED after the revoke, got ${JSON.stringify(types)}`);
        assert(w.events.some((e: any) => e.type === 'RUN_ERROR' && e.code === 'UNAUTHORIZED'), `RUN_ERROR UNAUTHORIZED, got ${JSON.stringify(w.events.slice(-1))}`);
        const owner = await json(`/v1/agents/v2/tasks/${id}`, alice.token);
        assert(owner.status === 200 && owner.body.data.task.status === 'cancelled', `the account holder reads it cancelled, got ${owner.body?.data?.task?.status}`);
    });

    await test('kept, AG-UI: the creator\'s run whose token holds reports the task\'s end', async () => {
        const { agent, id } = await streamerWithTask('agui-holds');
        const w = await aguiWatch(agent.token, id);
        assert(w.status === 200, `the run starts, got ${w.status}`);
        await cancel(id);
        await waitUntil(() => w.ended, 6000);
        w.close();
        assert(w.events.some((e: any) => e.type === 'RUN_FINISHED'), `RUN_FINISHED, got ${JSON.stringify(w.events.map((e: any) => e.type))}`);
    });

    await test('a stopped agent\'s own task history leaves out the turns sent to it after its stop, as its REST turn list does', async () => {
        const stop = await json(`/v1/agents/${worker.name}/stop`, alice.token, { method: 'POST', body: '{}' });
        assert(stop.status === 200, `stop ${stop.status}: ${JSON.stringify(stop.body?.error)}`);
        try {
            const turn = await json('/v1/agents/v2/messages', alice.token, {
                method: 'POST', body: JSON.stringify({ to: worker.gaii, taskId: ownerTask, parts: [{ kind: 'text', text: 'Wait, do not send it yet.' }] }),
            });
            assert(turn.status === 201, `owner turn ${turn.status}: ${JSON.stringify(turn.body?.error)}`);
            const rest = await json(`/v1/agents/v2/messages?task_id=${ownerTask}`, worker.token);
            const restTexts = (rest.body?.data?.messages ?? []).map((m: any) => m.parts?.[0]?.text);
            assert(rest.status === 200 && !restTexts.includes('Wait, do not send it yet.'), `REST leaves it out, got ${rest.status} ${JSON.stringify(restTexts)}`);
            const a2a = await rpc(alice.name, worker.name, worker.token, 'GetTask', { id: ownerTask });
            assert(!a2a.error && a2a.result?.id === ownerTask, `the worker reads its task, got ${a2a.raw.slice(0, 200)}`);
            assert(!turnTexts(a2a.result).includes('Wait, do not send it yet.'), `the history leaves it out, got ${JSON.stringify(turnTexts(a2a.result))}`);
            const owner = await rpc(alice.name, worker.name, alice.token, 'GetTask', { id: ownerTask });
            assert(turnTexts(owner.result).includes('Wait, do not send it yet.'), `kept: the account holder reads it, got ${JSON.stringify(turnTexts(owner.result))}`);
        } finally {
            const start = await json(`/v1/agents/${worker.name}/start`, alice.token, { method: 'POST', body: '{}' });
            assert(start.status === 200, `start ${start.status}`);
        }
        const again = await rpc(alice.name, worker.name, worker.token, 'GetTask', { id: ownerTask });
        assert(turnTexts(again.result).includes('Wait, do not send it yet.'), `kept: after its start the worker reads it, got ${JSON.stringify(turnTexts(again.result))}`);
    });
}

run().then(() => finish(), err => { console.error(err); process.exit(1); });
