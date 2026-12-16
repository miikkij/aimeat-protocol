/**
 * @file test/e2e-a2a-task-reads.ts
 * @description The A2A task reads (tasks/get, tasks/list, tasks/resubscribe at POST
 *   /v1/a2a/:owner/:agent) ask the rule their REST twins ask: the word task:read, then the classic task
 *   rule (the task's creator or worker, the account holder in person, an app grant with task:read,
 *   another agent of the same owner with task:read and agent:write). The turns in a task's history are
 *   the ones turnReadScope admits. Until 2026-12-16 these reads asked no word at all, and every
 *   principal of the account read every task of the agent with its whole conversation (Lifecycle
 *   Central decision decision-a2a-task-reads-ask-the-same-rule-as-rest, F-93b62d6a59, coherence C1).
 *
 *   Every refusal is followed by a read as the account holder that shows the task is there and unchanged.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=a2a-task-reads
 * @version-history
 *   2026-12-16 -- The REST twin refuses task:read alone (403) and another owner (404), and a sibling with
 *     task:read and agent:write is refused a task the account holder filed for herself (change-prover).
 *   2026-12-16 -- Initial (security review portion 20, the six decisions of 2026-12-16).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { BASE, test, assert, json as harnessJson, finish } from './helpers/harness.js';

/** A REST call as `token`. */
const json = (path: string, token: string, opts: RequestInit = {}) =>
    harnessJson(path, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers as Record<string, string> | undefined) } });

let rpcId = 0;
/**
 * One A2A 1.0 JSON-RPC call at an agent's endpoint. A streaming method answers server-sent events, so
 * the read stops after `waitMs` and the answer is whatever arrived: a refusal arrives at once, a
 * stream's first frame too.
 */
async function rpc(owner: string, agentName: string, token: string, method: string, params: unknown, waitMs = 4000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), waitMs);
    let text = '';
    try {
        const res = await fetch(`${BASE}/v1/a2a/${encodeURIComponent(owner)}/${encodeURIComponent(agentName)}`, {
            method: 'POST', signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
        });
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            text += dec.decode(value, { stream: true });
            // One JSON-RPC answer, or the first server-sent frame, is enough.
            if (!res.headers.get('content-type')?.includes('event-stream') || text.includes('\n\n')) { void reader.cancel(); break; }
        }
    } catch { /* the wait ended: what arrived is the answer */ } finally { clearTimeout(timer); }
    const frames = text.split('\n').filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5).trim()); } catch { return null; } });
    let body: any = frames.find(Boolean) ?? null;
    if (!body) { try { body = text ? JSON.parse(text) : null; } catch { body = { _raw: text }; } }
    return { body, result: body?.result, error: body?.error, raw: text };
}

async function run(): Promise<void> {
    console.log('\n🧪 A2A task reads ask task:read and the classic task rule\n');
    const stamp = Date.now().toString(36);
    const alice = await registerOwner(BASE, `a2r${stamp}`);
    const worker = await makeAgent(BASE, alice, ['*'], 'a2r-worker');
    // Creates work for the worker and reads its own; no agent:write, so no sibling's tasks.
    const creator = await makeAgent(BASE, alice, ['messages:send', 'task:write', 'task:read'], 'a2r-creator');
    // The list word alone: neither the creator nor the worker of anything.
    const bystander = await makeAgent(BASE, alice, ['task:read'], 'a2r-bystander');
    // The words that already list and remove a sibling's tasks.
    const sibling = await makeAgent(BASE, alice, ['task:read', 'agent:write'], 'a2r-sibling');
    const memReader: McpAgent = await makeAgent(BASE, alice, ['memory:read'], 'a2r-memreader');

    // The creator's task, over A2A, with its first turn.
    const sent = await rpc(alice.name, worker.name, creator.token, 'SendMessage', {
        message: { messageId: `m-${stamp}`, role: 'ROLE_USER', parts: [{ text: 'Summarise the note.' }] },
    });
    const creatorTask = sent.result?.task?.id as string;
    assert(typeof creatorTask === 'string', `the creator's task: ${sent.raw.slice(0, 300)}`);
    // The account holder's own task for the worker, over REST.
    const ownerTaskRes = await json('/v1/agents/v2/tasks', alice.token, {
        method: 'POST', body: JSON.stringify({ assignedTo: worker.gaii, input: [{ kind: 'text', text: 'The owner\'s own work.' }] }),
    });
    assert(ownerTaskRes.status === 201, `owner task ${ownerTaskRes.status}: ${JSON.stringify(ownerTaskRes.body?.error)}`);
    const ownerTask = ownerTaskRes.body.data.task.taskId as string;
    // The account holder adds a turn to the creator's task, addressed to the worker.
    const ownerTurn = await json('/v1/agents/v2/messages', alice.token, {
        method: 'POST', body: JSON.stringify({ to: worker.gaii, taskId: creatorTask, contextId: sent.result.task.contextId, parts: [{ kind: 'text', text: 'Between me and my worker.' }] }),
    });
    assert(ownerTurn.status === 201, `owner turn ${ownerTurn.status}: ${JSON.stringify(ownerTurn.body?.error)}`);

    /** The task as the account holder reads it over REST: it exists and is still working. */
    async function ownerSees(taskId: string): Promise<void> {
        const r = await json(`/v1/agents/v2/tasks/${taskId}`, alice.token);
        assert(r.status === 200 && r.body.data.task.taskId === taskId && r.body.data.task.status === 'working',
            `the account holder reads the task unchanged, got ${r.status} ${r.body?.data?.task?.status}`);
    }

    await test('an agent holding only memory:read is refused tasks/get, naming task:read', async () => {
        const r = await rpc(alice.name, worker.name, memReader.token, 'GetTask', { id: creatorTask });
        assert(!!r.error && String(r.error.message).includes('task:read'), `expected the task:read refusal, got ${r.raw.slice(0, 200)}`);
        await ownerSees(creatorTask);
    });

    await test('an agent holding only memory:read is refused tasks/list and tasks/resubscribe', async () => {
        const list = await rpc(alice.name, worker.name, memReader.token, 'ListTasks', {});
        assert(!!list.error && String(list.error.message).includes('task:read'), `list: ${list.raw.slice(0, 200)}`);
        const sub = await rpc(alice.name, worker.name, memReader.token, 'SubscribeToTask', { id: creatorTask });
        assert(!!sub.error && String(sub.error.message).includes('task:read'), `subscribe: ${sub.raw.slice(0, 200)}`);
        await ownerSees(creatorTask);
    });

    await test('task:read alone does not read another principal\'s task: get and subscribe are refused, naming agent:write', async () => {
        const get = await rpc(alice.name, worker.name, bystander.token, 'GetTask', { id: ownerTask });
        assert(!!get.error && String(get.error.message).includes('agent:write'), `get: ${get.raw.slice(0, 200)}`);
        const sub = await rpc(alice.name, worker.name, bystander.token, 'SubscribeToTask', { id: creatorTask });
        assert(!!sub.error && String(sub.error.message).includes('agent:write'), `subscribe: ${sub.raw.slice(0, 200)}`);
        await ownerSees(ownerTask);
        await ownerSees(creatorTask);
    });

    await test('task:read alone lists only the tasks the caller created: none here', async () => {
        const r = await rpc(alice.name, worker.name, bystander.token, 'ListTasks', {});
        assert(!r.error, `list: ${r.raw.slice(0, 200)}`);
        assert(Array.isArray(r.result?.tasks) && r.result.tasks.length === 0, `expected no task, got ${r.result?.tasks?.length}`);
    });

    await test('the creator reads its own task, and its history holds its own turn and not the account holder\'s', async () => {
        const r = await rpc(alice.name, worker.name, creator.token, 'GetTask', { id: creatorTask });
        assert(!r.error && r.result?.id === creatorTask, `get: ${r.raw.slice(0, 200)}`);
        const texts = (r.result.history ?? []).map((m: any) => m.parts?.[0]?.text);
        assert(texts.includes('Summarise the note.'), `its own turn, got ${JSON.stringify(texts)}`);
        assert(!texts.includes('Between me and my worker.'), `not the account holder's turn, got ${JSON.stringify(texts)}`);
        const owner = await rpc(alice.name, worker.name, alice.token, 'GetTask', { id: creatorTask });
        const ownerTexts = (owner.result?.history ?? []).map((m: any) => m.parts?.[0]?.text);
        assert(ownerTexts.includes('Between me and my worker.') && ownerTexts.includes('Summarise the note.'),
            `the account holder reads both turns, got ${JSON.stringify(ownerTexts)}`);
    });

    await test('the creator lists its own task and not the account holder\'s', async () => {
        const r = await rpc(alice.name, worker.name, creator.token, 'ListTasks', {});
        const ids = (r.result?.tasks ?? []).map((t: any) => t.id);
        assert(ids.includes(creatorTask) && !ids.includes(ownerTask), `expected only the creator's task, got ${JSON.stringify(ids)}`);
    });

    await test('kept: the worker itself, the account holder and a sibling with task:read and agent:write read every task', async () => {
        for (const [who, token] of [['worker', worker.token], ['owner', alice.token], ['sibling', sibling.token]] as const) {
            const get = await rpc(alice.name, worker.name, token, 'GetTask', { id: ownerTask });
            assert(!get.error && get.result?.id === ownerTask, `${who} get: ${get.raw.slice(0, 200)}`);
            const list = await rpc(alice.name, worker.name, token, 'ListTasks', {});
            const ids = (list.result?.tasks ?? []).map((t: any) => t.id);
            assert(ids.includes(creatorTask) && ids.includes(ownerTask), `${who} lists both, got ${JSON.stringify(ids)}`);
        }
    });

    await test('kept: the creator subscribes to its own task and gets the task as it stands first', async () => {
        const r = await rpc(alice.name, worker.name, creator.token, 'SubscribeToTask', { id: creatorTask });
        const task = r.result?.task ?? r.result;
        assert(!r.error && task?.id === creatorTask, `expected the first frame, got ${r.raw.slice(0, 200)}`);
    });

    await test('REST twin: task:read alone is refused another principal\'s task with 403 ACCESS_DENIED', async () => {
        const r = await json(`/v1/agents/v2/tasks/${ownerTask}`, bystander.token);
        assert(r.status === 403 && r.body?.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${r.status} ${JSON.stringify(r.body?.error)}`);
        await ownerSees(ownerTask);
    });

    await test('another owner does not find the task: 404 NOT_FOUND, and the account holder still reads it', async () => {
        const bob = await registerOwner(BASE, `a2rb${stamp}`);
        const r = await json(`/v1/agents/v2/tasks/${ownerTask}`, bob.token);
        assert(r.status === 404 && r.body?.error?.code === 'NOT_FOUND', `expected 404 NOT_FOUND, got ${r.status} ${JSON.stringify(r.body?.error)}`);
        await ownerSees(ownerTask);
    });

    // A v2 task can be assigned to the account holder in person, who is no sibling AGENT: the sibling
    // rule (task-rules.ts mayManageSiblingTasks) does not reach it (security review portion 20,
    // change-prover). Red on the old code: the sibling read the task with 200.
    await test('a task the account holder filed for herself is refused to a sibling with task:read and agent:write', async () => {
        const made = await json('/v1/agents/v2/tasks', alice.token, {
            method: 'POST', body: JSON.stringify({ assignedTo: alice.ghii, input: [{ kind: 'text', text: 'A note to self.' }] }),
        });
        assert(made.status === 201, `self task ${made.status}: ${JSON.stringify(made.body?.error)}`);
        const selfTask = made.body.data.task.taskId as string;
        const get = await json(`/v1/agents/v2/tasks/${selfTask}`, sibling.token);
        assert(get.status === 403 && get.body?.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${get.status} ${JSON.stringify(get.body?.error)}`);
        const list = await json('/v1/agents/v2/tasks', sibling.token);
        const ids = (list.body?.data?.tasks ?? []).map((t: any) => t.taskId);
        assert(list.status === 200 && !ids.includes(selfTask) && ids.includes(ownerTask),
            `the sibling lists the worker's task and not the self task, got ${list.status} ${JSON.stringify(ids)}`);
        const own = await json(`/v1/agents/v2/tasks/${selfTask}`, alice.token);
        assert(own.status === 200 && own.body.data.task.taskId === selfTask && own.body.data.task.assignedTo === alice.ghii,
            `the account holder reads her own task unchanged, got ${own.status}`);
    });

}

run().then(() => finish(), err => { console.error(err); process.exit(1); });
