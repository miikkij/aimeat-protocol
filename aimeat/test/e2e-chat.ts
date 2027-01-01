/**
 * @file e2e-chat.ts
 * @description E2E tests for the chat surface: conversations, and the turn stream.
 *
 *   CI has no chat agent configured, and that is most of the point here. A node without one has to
 *   say so plainly on every door rather than offering a box that will never answer, and everything
 *   in front of the agent — who may read a conversation, who may write to one, what happens to a
 *   conversation nobody owns — has to be right whether or not an agent exists.
 *
 *   The turn itself, with a real agent answering and calling tools, is verified by hand against a
 *   running goose; that limitation is stated rather than papered over.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-chat
 * @version-history
 *   2027-01-02 — A starter that is no button id is sent and is not in the marker; the turn on a node
 *     without an agent is held to its one answer.
 *   2026-12-25 — The chat on a node without a chat agent is held to its own answer.
 *   v1.6.1 -- 2026-12-15 -- Rule 2b: the conversation is read after the refused blank turn and holds no turn.
 *   v1.6.0 -- 2026-10-12 -- "Status names WHO PAYS" stores the owner's key on a provider of their own
 *     (PUT /v1/ai/providers/:id and /key, routed first for text) instead of PUT /v1/openrouter/settings,
 *     which node 4.0.0 removes (the 4.0.0 sweep). What it asserts is unchanged.
 *   v1.5.0 — 2026-09-28 — System 2 plan, V5: this node has no shared chat key, so the chat runs on
 *     the node route and the status names the payer /v1/llm would pick: no payer with no key
 *     anywhere, the owner once they store their own key.
 *   v1.4.0 — 2026-08-17 — The first-turn funnel marker: written once with `at`, the starter
 *     dimension lands when a starter button fired the turn, junk starters are dropped at the door,
 *     and a later starter-carrying turn can never rewrite the first record.
 *   v1.3.0 — 2026-08-16 — The status counts reachable devices (the phone nudge reads it).
 *   v1.2.0 — 2026-08-16 — A turn may carry attached pictures: the keys travel, a non-string is
 *     dropped at the door, and the record keeps what was attached.
 *   v1.1.0 — 2026-08-16 — The status names who pays, including for an owner who HAS stored a key.
 *     The page was deciding that for itself and telling the person their own key was being used
 *     while the node's key paid for every turn.
 *   v1.0.0 — 2026-08-16 — initial: status, thread lifecycle, cross-owner refusal, the disabled turn.
 */

import { registerOwner as registerWithPassword } from './helpers/owner-login.js';
import { assert, BASE, expectHiddenFromOther, finish, test } from './helpers/harness.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ownerAName = `chata${Date.now() % 100000}`;
const ownerBName = `chatb${Date.now() % 100000}`;

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

let aToken = ''; let bToken = '';
const aAuthed = (o: RequestInit = {}): RequestInit =>
    ({ ...o, headers: { ...((o.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${aToken}` } });
const bAuthed = (o: RequestInit = {}): RequestInit =>
    ({ ...o, headers: { ...((o.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${bToken}` } });

async function registerOwner(name: string): Promise<string> {
    return (await registerWithPassword(BASE, name)).token;
}

console.log('\n=== Chat E2E Tests ===\n');

let threadId = '';

await test('Setup: two owners', async () => {
    aToken = await registerOwner(ownerAName);
    bToken = await registerOwner(ownerBName);
    assert(!!aToken && !!bToken, 'both tokens issued');
});

await test('Status says whether this node has an agent, and never pretends', async () => {
    const { status, body } = await json('/v1/chat/status', aAuthed());
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(typeof body.data?.enabled === 'boolean', 'enabled is a boolean, not a guess');
    assert(String(body.data?.agent_name).startsWith(`chat#${ownerAName}@`), `names the agent, got ${body.data?.agent_name}`);
    if (!body.data.enabled) assert(!!body.data.note, 'a disabled node explains itself');
    console.log(`     ↳ chat ${body.data.enabled ? 'enabled' : 'not configured'} on this node`);
});

await test('Status names WHO PAYS for a turn, as the gate would decide it', async () => {
    // The page used to work the payer out for itself and got it wrong, so the server says who pays.
    // This node has no shared chat key (AIMEAT_GOOSE_PROVIDER_API_KEY), so the chat runs on the
    // node route: each person's agent calls /v1/llm with their own chat token, and the payer is
    // the one prepareAiCall picks there. 'node' is only the shared key's answer.
    const { body } = await json('/v1/chat/status', aAuthed());
    assert(body.data?.pays !== 'node', `no shared key: the operator's key pays nothing, got ${JSON.stringify(body.data?.pays)}`);
    assert(body.data?.pays !== 'own', `an owner with no key of their own does not pay, got ${JSON.stringify(body.data?.pays)}`);

    // An owner who brings a key pays for their own chat, because the chat's calls reach the gate.
    // The key goes on a provider of their own (PUT /v1/ai/providers/:id and its key). A test call
    // would go to OpenRouter itself, which this suite does not reach, so the owner's routing rule
    // lets the node pick their untested provider (onlyTested false) and puts it first for text.
    const prov = await json('/v1/ai/providers/chat-own', aAuthed({
        method: 'PUT', body: JSON.stringify({ title: 'My OpenRouter', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'openrouter/free', pool: true } } }),
    }));
    assert(prov.status === 200, `add a provider: ${prov.status} ${JSON.stringify(prov.body?.error)}`);
    const put = await json('/v1/ai/providers/chat-own/key', aAuthed({
        method: 'PUT', body: JSON.stringify({ api_key: 'sk-or-e2e-not-a-real-key' }),
    }));
    assert(put.status === 200, `store a key: ${put.status} ${JSON.stringify(put.body?.error)}`);
    const routed = await json('/v1/ai/routing', aAuthed({
        method: 'PUT', body: JSON.stringify({ routing: { defaults: { text: ['chat-own'] }, rules: { onlyTested: false } } }),
    }));
    assert(routed.status === 200, `route text to it: ${routed.status} ${JSON.stringify(routed.body?.error)}`);
    const after = await json('/v1/chat/status', aAuthed());
    assert(after.body.data.has_own_key === true, 'the key is stored');
    assert(after.body.data.pays === 'own', `their own key pays for their chat, got ${after.body.data.pays}`);
    assert(after.body.data.model === 'openrouter/free', `on the model they chose, got ${after.body.data.model}`);
    await json('/v1/ai/providers/chat-own', aAuthed({ method: 'DELETE' }));
    await json('/v1/ai/routing', aAuthed({ method: 'PUT', body: JSON.stringify({ routing: { defaults: { text: [] }, rules: { onlyTested: true } } }) }));
});

await test('A turn with attachments on a node without an agent says so in the stream, and writes nothing', async () => {
    // runChatTurn refuses before it writes anything, so a node with no agent does not collect
    // conversations nobody can answer. What a turn does with its attachment keys on a node that has
    // an agent, and that it drops what is not a key, is in e2e-chat-agent.
    const status = await json('/v1/chat/status', aAuthed());
    assert(status.body.data.enabled === false, 'this suite runs on a node with no chat agent');
    const created = await json('/v1/chat/threads', aAuthed({ method: 'POST', body: JSON.stringify({ title: 'pictures' }) }));
    const id = created.body.data.thread.id;

    const res = await fetch(`${BASE}/v1/chat/threads/${id}/turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(aAuthed().headers as Record<string, string>) },
        body: JSON.stringify({ text: 'what is this?', attachments: ['chat-files/nope.csv', 42, ''] }),
    });
    assert(res.status === 200, `the stream opens with 200, got ${res.status}`);
    const stream = await res.text();
    assert(stream.includes('This node has no chat agent configured.'), `the stream names the reason, got ${stream.slice(0, 300)}`);

    const read = await json(`/v1/chat/threads/${id}`, aAuthed());
    assert(read.status === 200 && read.body.data.thread.turns.length === 0, `the conversation holds no turn: ${read.status} ${JSON.stringify(read.body)}`);
});

await test('Status counts the DEVICES that can be reached, which is what the phone nudge reads', async () => {
    // Zero is what makes the page suggest setting a phone up. It has to come from the node — this
    // browser knows nothing about a phone in somebody's pocket — and it must never read zero because
    // a query failed, which is why the route answers 1 on an error rather than 0.
    const { body } = await json('/v1/chat/status', aAuthed());
    assert(typeof body.data?.push_devices === 'number', `push_devices is a number, got ${JSON.stringify(body.data?.push_devices)}`);
    assert(body.data.push_devices === 0, `a fresh owner has no subscribed device, got ${body.data.push_devices}`);
});

await test('An unauthenticated caller sees nothing', async () => {
    const { status } = await json('/v1/chat/threads');
    assert(status === 401, `unauthenticated is 401, got ${status}`);
});

await test('A conversation can be started, read and listed', async () => {
    const created = await json('/v1/chat/threads', aAuthed({ method: 'POST', body: JSON.stringify({}) }));
    assert(created.status === 201, `create status ${created.status}: ${JSON.stringify(created.body)}`);
    threadId = created.body.data.thread.id;
    assert(!!threadId, 'got an id');
    assert(created.body.data.thread.title === 'New chat', 'starts with a placeholder title');

    const read = await json(`/v1/chat/threads/${threadId}`, aAuthed());
    assert(read.status === 200, `read status ${read.status}`);
    assert(read.body.data.thread.turns.length === 0, 'a new conversation is empty');

    const list = await json('/v1/chat/threads', aAuthed());
    assert(list.body.data.threads.some((t: any) => t.id === threadId), 'it is in the list');
});

await test('Starting a conversation provisions the chat agent as a real agent', async () => {
    // It has to be visible where every other agent is, because that is where its scopes are edited.
    const agents = await json('/v1/agents', aAuthed());
    const names = JSON.stringify(agents.body?.data ?? {});
    assert(names.includes(`chat#${ownerAName}@`), 'the chat agent is listed with the others');
});

await test('The chat agent may do what a connected agent may do', async () => {
    // The permission set is the WHOLE of what separates the person's own chat from the Claude
    // Desktop they connected themselves, because /v1/mcp registers tools against this list. It shipped
    // holding memory read and write and nothing else: an interview that could not publish an app,
    // install a package or create an organism, on the person's own node.
    const { body } = await json('/v1/agents', aAuthed());
    const chat = (body.data?.agents as any[]).find(a => a.gaii === `chat#${ownerAName}@${NODE_ID}`);
    assert(!!chat, 'the chat agent is in the list');
    assert(chat.mode === 'interactive', `it registers as interactive, got ${chat.mode}`);
    assert(Array.isArray(chat.default_scopes) && chat.default_scopes.includes('*'),
        `it holds the interactive profile, got ${JSON.stringify(chat.default_scopes)}`);
});

await test('The owner can narrow the chat agent from the same place as any other', async () => {
    // The point of it being a real agent: one permission model, one editor. What the owner sets here
    // is what the tool surface reads on the next session.
    const patch = await json(`/v1/agents/chat/scopes`, aAuthed({
        method: 'PATCH', body: JSON.stringify({ scopes: ['memory:read'] }),
    }));
    assert(patch.status === 200, `narrowing is accepted, got ${patch.status}: ${JSON.stringify(patch.body?.error)}`);

    const { body } = await json('/v1/agents', aAuthed());
    const chat = (body.data?.agents as any[]).find(a => a.gaii === `chat#${ownerAName}@${NODE_ID}`);
    assert(JSON.stringify(chat.default_scopes) === JSON.stringify(['memory:read']),
        `the owner's choice stands, got ${JSON.stringify(chat.default_scopes)}`);

    // And a later chat does not quietly hand it back. The repair only ever touches the exact list the
    // broken fallback produced, and this is not it.
    const { status } = await json('/v1/chat/status', aAuthed());
    assert(status === 200, `status ${status}`);
    const after = await json('/v1/agents', aAuthed());
    const again = (after.body.data.agents as any[]).find(a => a.gaii === `chat#${ownerAName}@${NODE_ID}`);
    assert(JSON.stringify(again.default_scopes) === JSON.stringify(['memory:read']),
        `it is still the owner's choice, got ${JSON.stringify(again.default_scopes)}`);

    // Put it back, so the suite leaves the account as it found it.
    await json(`/v1/agents/chat/scopes`, aAuthed({ method: 'PATCH', body: JSON.stringify({ scopes: ['*'] }) }));
});

await test('A second owner cannot read the first owner\'s conversation', async () => {
    expectHiddenFromOther(await json(`/v1/chat/threads/${threadId}`, bAuthed()), 'another owner reads the conversation');
});

await test('A second owner\'s list does not contain it', async () => {
    const { body } = await json('/v1/chat/threads', bAuthed());
    assert(!(body.data?.threads ?? []).some((t: any) => t.id === threadId), 'not in their list');
});

await test('A turn needs something to say', async () => {
    const { status, body } = await json(`/v1/chat/threads/${threadId}/turn`,
        aAuthed({ method: 'POST', body: JSON.stringify({ text: '   ' }) }));
    assert(status === 400, `empty text is 400, got ${status}`);
    assert(body.error?.code === 'INVALID_BODY', `code INVALID_BODY, got ${body.error?.code}`);
    const read = await json(`/v1/chat/threads/${threadId}`, aAuthed());
    assert(read.body.data.thread.turns.length === 0, `the refused turn was stored: ${JSON.stringify(read.body.data.thread.turns)}`);
});

await test('A turn on a conversation that does not exist is a 404, not a stream', async () => {
    const { status } = await json('/v1/chat/threads/nope/turn',
        aAuthed({ method: 'POST', body: JSON.stringify({ text: 'hello' }) }));
    assert(status === 404, `unknown conversation is 404, got ${status}`);
});

await test('A turn streams, and says what went wrong when there is no agent', async () => {
    // On a node with no agent the stream opens and carries one error event rather than a 500 or a
    // silent hang: the person asked a question and is owed an answer either way.
    const res = await fetch(`${BASE}/v1/chat/threads/${threadId}/turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aToken}` },
        body: JSON.stringify({ text: 'hello' }),
    });
    assert(res.status === 200, `the stream opens with 200, got ${res.status}`);
    assert((res.headers.get('content-type') ?? '').includes('text/event-stream'), 'it is an event stream');

    const text = await res.text();
    const events = text.split('\n\n').filter((f) => f.startsWith('data:'))
        .map((f) => JSON.parse(f.slice(5).trim()));
    assert(events.length > 0, `at least one event arrived, got ${JSON.stringify(text).slice(0, 200)}`);
    const last = events.at(-1);
    // No suite's node has a chat agent, so the only right answer is the one that says so.
    assert(events.length === 1 && last.kind === 'error' && /no chat agent/.test(String(last.message)),
        `the turn says that the node has no chat agent, got ${JSON.stringify(events).slice(0, 300)}`);
});

await test('The first turn writes the funnel marker once, and only once', async () => {
    // Owner A has sent turns above with no starter button. The write-once marker must exist,
    // record when, and carry no starter — the absence is itself the datum ("typed their own words").
    // Written fire-and-forget off the turn path, so poll briefly like the other funnel suites do.
    const read = async (auth: (o?: RequestInit) => RequestInit) => {
        const { body } = await json('/v1/memory/onboarding.first_chat_turn?soft=1', auth());
        return body.data?.exists === false ? null : body.data?.value ?? null;
    };
    let mark: any = null;
    for (let i = 0; i < 16 && !mark; i++) { mark = await read(aAuthed); if (!mark) await new Promise(r => setTimeout(r, 250)); }
    assert(!!mark, 'the first turn left a marker');
    assert(typeof mark.at === 'string', `the marker records when, got ${JSON.stringify(mark)}`);
    assert(mark.starter === undefined, `no starter button fired it, got ${JSON.stringify(mark.starter)}`);

    // A later turn CARRYING a starter must not rewrite it: write-once is the whole point.
    const res = await fetch(`${BASE}/v1/chat/threads/${threadId}/turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aToken}` },
        body: JSON.stringify({ text: 'once more', starter: 'page' }),
    });
    await res.text();
    const after = await read(aAuthed);
    assert(after.at === mark.at && after.starter === undefined,
        `the marker never changes after the first write, got ${JSON.stringify(after)}`);
});

await test('A starter that is no button id is dropped: the marker is written without it', async () => {
    // Each account's first turn writes its marker once, so each value needs an account of its own.
    for (const [n, starter] of ['<b>page</b>', 'x'.repeat(33)].entries()) {
        const token = await registerOwner(`chatj${n}${Date.now() % 100000}`);
        const headers = { Authorization: `Bearer ${token}` };
        const created = await json('/v1/chat/threads', { method: 'POST', headers, body: '{}' });
        assert(created.status === 201, `the conversation: ${created.status}`);
        const res = await fetch(`${BASE}/v1/chat/threads/${created.body.data.thread.id}/turn`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({ text: 'hello', starter }),
        });
        await res.text();
        assert(res.status === 200, `a bad starter does not stop the turn: ${res.status}`);
        let mark: any = null;
        for (let i = 0; i < 16 && !mark; i++) {
            const { body } = await json('/v1/memory/onboarding.first_chat_turn?soft=1', { headers });
            mark = body.data?.exists === false ? null : body.data?.value ?? null;
            if (!mark) await new Promise(r => setTimeout(r, 250));
        }
        assert(typeof mark?.at === 'string', `the first turn left a marker, got ${JSON.stringify(mark)}`);
        assert(!('starter' in mark), `the value ${JSON.stringify(starter)} is in the marker: ${JSON.stringify(mark)}`);
    }
});

await test('A starter button names itself in the marker', async () => {
    // Owner B's FIRST turn arrives from a starter button — the dimension that answers "do the
    // starters carry their weight" is recorded with it.
    const created = await json('/v1/chat/threads', bAuthed({ method: 'POST', body: JSON.stringify({}) }));
    assert(created.status === 201, `B's conversation: ${created.status}`);
    const bThread = created.body.data.thread.id;
    const res = await fetch(`${BASE}/v1/chat/threads/${bThread}/turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bToken}` },
        body: JSON.stringify({ text: 'put up my page', starter: 'page' }),
    });
    await res.text();
    let mark: any = null;
    for (let i = 0; i < 16 && !mark; i++) {
        const { body } = await json('/v1/memory/onboarding.first_chat_turn?soft=1', bAuthed());
        mark = body.data?.exists === false ? null : body.data?.value ?? null;
        if (!mark) await new Promise(r => setTimeout(r, 250));
    }
    assert(!!mark && mark.starter === 'page', `B's marker carries the starter, got ${JSON.stringify(mark)}`);
    await json(`/v1/chat/threads/${bThread}`, bAuthed({ method: 'DELETE' }));
});

await test('A node that can never answer leaves the conversation clean', async () => {
    // The refusal comes before anything is written. A half-turn recorded against an agent that does
    // not exist would read, later, as a conversation the person had; they did not have it.
    const read = await json(`/v1/chat/threads/${threadId}`, aAuthed());
    assert(read.body.data.thread.turns.length === 0, `no phantom turns, got ${read.body.data.thread.turns.length}`);
    assert(read.body.data.thread.title === 'New chat', 'and nothing renamed it');
});

await test('The agent session can be reset, and the conversation is untouched', async () => {
    const { status } = await json(`/v1/chat/threads/${threadId}/reset`, aAuthed({ method: 'POST' }));
    assert(status === 200, `reset status ${status}`);
    const read = await json(`/v1/chat/threads/${threadId}`, aAuthed());
    assert(read.status === 200, 'the conversation is still there');
});

await test('A second owner cannot reset it', async () => {
    const { status } = await json(`/v1/chat/threads/${threadId}/reset`, bAuthed({ method: 'POST' }));
    assert(status === 404, `another owner gets 404, got ${status}`);
});

await test('A second owner cannot delete it', async () => {
    await json(`/v1/chat/threads/${threadId}`, bAuthed({ method: 'DELETE' }));
    const read = await json(`/v1/chat/threads/${threadId}`, aAuthed());
    assert(read.status === 200, 'it is still there');
});

await test('The owner can delete it', async () => {
    const del = await json(`/v1/chat/threads/${threadId}`, aAuthed({ method: 'DELETE' }));
    assert(del.status === 200, `delete status ${del.status}`);
    const read = await json(`/v1/chat/threads/${threadId}`, aAuthed());
    assert(read.status === 404, 'and it is gone');
});

finish();
