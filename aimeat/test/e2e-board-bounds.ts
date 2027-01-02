/**
 * @file test/e2e-board-bounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one person can put on a board and what one read of it answers, on REST and over the
 *   node MCP (security review portion 32).
 *
 *   WHAT THIS PROVES.
 *   - The replies under a post come a page at a time, on REST and in aimeat_board_read, and every reply is
 *     reached through the cursor once. One account's 61st reply in a minute is refused; another's goes through.
 *   - One person gives a post at most 20 different marks, and marks given at the same moment are all kept.
 *   - A post's lifetime, a reader list and the numbers a read takes have a limit, and what is inside it works.
 *   - A writer that says what it accepts to pay is not charged more; one that says nothing is posted as before.
 *   - The pre_board_post hook is asked for a reply, told which post it answers, and its refusal holds.
 *   - Replies under a post that readers have hidden are hidden with it, and go when it is deleted.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=board-bounds
 * @version-history
 *   2027-01-02 — The new names of a post's pacing (toll_morsels, max_toll_morsels, PACING_CHANGED) on REST, the
 *     node MCP and the CLI tool, and the old ones with their Deprecation headers (Core PACE-11).
 *   v1.0.0 — 2026-12-22 — Initial (F-b4ba54b93d, F-ea477821ed, F-53b220ffae, F-80bfd9c132, F-f1025f0931,
 *     F-c533ab8e8f, F-26f9607327, F-b74aa5bba3, F-6f00d84816, F-9b0e5ccff8, F-c9d42048da).
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const STAMP = Date.now().toString(36);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const send = (method: string, path: string, token: string, body?: unknown) =>
    json(path, { method, headers: bearer(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }), retry429: false });
const read = (path: string, token?: string) => json(path, token ? { headers: bearer(token) } : {});

// The first owner on the runner's emptied database is the operator.
let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let agent!: McpAgent;
let mcp!: McpSession;
let board = '';
let post = '';

const newBoard = async (token: string, fields: Record<string, unknown>): Promise<string> => {
    const r = await send('POST', '/v1/boards', token, { name: `bb-${Math.random().toString(36).slice(2, 10)}`, ...fields });
    assert(r.status === 201, `board ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return r.body.data.id;
};
const newPost = async (boardId: string, token: string, fields: Record<string, unknown> = {}): Promise<string> => {
    const r = await send('POST', `/v1/boards/${boardId}/posts`, token, { title: 'A notice', body: 'The text of it.', ...fields });
    assert(r.status === 201, `post ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return r.body.data.id;
};
const reply = (token: string, text: string, to = post, on = board) => send('POST', `/v1/boards/${on}/posts/${to}/replies`, token, { body: text });
const postIds = async (boardId: string, token?: string): Promise<string[]> => {
    const r = await read(`/v1/boards/${boardId}/posts?limit=100`, token);
    assert(r.status === 200, `posts ${r.status}`);
    return (r.body.data.posts as any[]).map(p => p.id);
};

console.log('\n=== What one person puts on a board, and what one read answers ===\n');

await test('setup: a public board that is free to post on, and one post', async () => {
    op = await registerOwner(BASE, `opbb${STAMP}`);
    alice = await registerOwner(BASE, `alicebb${STAMP}`);
    bob = await registerOwner(BASE, `bobbb${STAMP}`);
    carol = await registerOwner(BASE, `carolbb${STAMP}`);
    dave = await registerOwner(BASE, `davebb${STAMP}`);
    agent = await makeAgent(BASE, alice, ['social:read', 'social:write'], 'bb-agent');
    mcp = await openSession(BASE, agent.token, 'board-bounds');
    board = await newBoard(alice.token, { visibility: 'public', rules: { post_cost: 0 } });
    post = await newPost(board, alice.token);
    assert((await postIds(board)).includes(post), 'the post is on the board');
});

const written: string[] = [];
await test('one account writes 60 replies in a minute; the next is refused, and another account still writes', async () => {
    for (let i = 0; i < 60; i++) {
        const r = await reply(dave.token, `dave ${i}`);
        assert(r.status === 201, `reply ${i}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        written.push(r.body.data.id);
    }
    const over = await reply(dave.token, 'dave, one too many');
    expectRefusal(over, 429, 'RATE_LIMITED');
    assert(Number(over.headers.get('retry-after')) > 0, 'the wait is named');
    for (let i = 0; i < 45; i++) {
        const r = await reply(carol.token, `carol ${i}`);
        assert(r.status === 201, `reply ${i}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        written.push(r.body.data.id);
    }
});

await test('REST: the replies come a page of 100 at a time, and the cursor reaches each of them once', async () => {
    const path = `/v1/boards/${board}/posts/${post}/replies`;
    const first = await read(path);
    assert(first.status === 200 && first.body.data.replies.length === 100, `first page: ${first.status}, ${first.body?.data?.replies?.length}`);
    assert(typeof first.body.data.cursor === 'string', 'the answer says more follow');
    const second = await read(`${path}?cursor=${first.body.data.cursor}`);
    assert(second.body.data.replies.length === 5 && second.body.data.cursor === undefined, `second page: ${second.body.data.replies.length}, ${second.body.data.cursor}`);
    const ids = [...first.body.data.replies, ...second.body.data.replies].map((r: any) => r.id);
    assert(sameJson(ids, written), 'every reply, oldest first, once');
    const small = await read(`${path}?limit=7`);
    assert(small.body.data.replies.length === 7, `limit 7: ${small.body.data.replies.length}`);
});

await test('MCP: aimeat_board_read with post_id reads the same pages', async () => {
    const first = await callTool(mcp, 'aimeat_board_read', { board_id: board, post_id: post });
    assert(!first.isError && first.data.replies?.length === 100, `first page: ${first.text.slice(0, 200)}`);
    const second = await callTool(mcp, 'aimeat_board_read', { board_id: board, post_id: post, cursor: first.data.cursor });
    const ids = [...first.data.replies, ...second.data.replies].map((r: any) => r.id);
    assert(sameJson(ids, written), 'the same replies as REST');
    const posts = await callTool(mcp, 'aimeat_board_read', { board_id: board });
    // The node MCP tool answers the list, its CLI handler the route's { posts } (the CLI surface lane).
    const listed = Array.isArray(posts.data) ? posts.data : posts.data?.posts;
    assert(listed?.[0]?.id === post, `without post_id the posts as before: ${posts.text.slice(0, 200)}`);
});

await test('marks: 20 different ones per person on a post, the 21st is refused, and taking one back makes room', async () => {
    const at = `/v1/boards/${board}/posts/${post}/react`;
    const marks = Array.from({ length: 20 }, (_, i) => `m${i}`);
    const given = await Promise.all(marks.map(reaction => send('POST', at, bob.token, { reaction })));
    assert(given.every(r => r.status === 200), `given: ${given.map(r => r.status).join(' ')}`);
    const held = async () => Object.entries((await read(`/v1/boards/${board}/posts/${post}`)).body.data.reactions as Record<string, string[]>)
        .filter(([, who]) => who.includes(bob.ghii)).map(([m]) => m).sort();
    assert(sameJson(await held(), [...marks].sort()), `all twenty kept: ${JSON.stringify(await held())}`);
    expectRefusal(await send('POST', at, bob.token, { reaction: 'm20' }), 409, 'REACTION_LIMIT');
    assert(!(await held()).includes('m20'), 'the refused one is not there');
    const back = await send('DELETE', `${at}?reaction=m0`, bob.token);
    assert(back.status === 200, `taken back: ${back.status}`);
    const again = await send('POST', at, bob.token, { reaction: 'm20' });
    assert(again.status === 200 && (await held()).includes('m20'), `room again: ${again.status}`);
});

await test('a post lives at most a year, and a reader list holds at most 500 names', async () => {
    const long = await send('POST', `/v1/boards/${board}/posts`, alice.token, { title: 'Too long', body: 'x', ttl_hours: 8761 });
    expectRefusal(long, 400, 'VALIDATION_ERROR');
    const ok = await newPost(board, alice.token, { title: 'A year', ttl_hours: 8760 });
    const extended = await send('PATCH', `/v1/boards/${board}/posts/${ok}`, alice.token, { ttl_hours: 9000 });
    expectRefusal(extended, 400, 'VALIDATION_ERROR');
    const live = (await read(`/v1/boards/${board}/posts/${ok}`)).body.data;
    assert(Date.parse(live.ttl_expires_at) < Date.now() + 8761 * 3600_000, `expiry: ${live.ttl_expires_at}`);

    const shared = await newBoard(alice.token, { visibility: 'shared' });
    const names = Array.from({ length: 500 }, (_, i) => `person${i}@elsewhere`);
    const full = await send('PATCH', `/v1/boards/${shared}/members`, alice.token, { add: names });
    assert(full.status === 200 && full.body.data.allowed_gaiis.length === 500, `500 names: ${full.status}`);
    expectRefusal(await send('PATCH', `/v1/boards/${shared}/members`, alice.token, { add: ['onemore@elsewhere'] }), 409, 'MEMBER_LIMIT');
    const swap = await send('PATCH', `/v1/boards/${shared}/members`, alice.token, { add: ['onemore@elsewhere'], remove: [names[0]] });
    assert(swap.status === 200 && swap.body.data.allowed_gaiis.includes('onemore@elsewhere') && !swap.body.data.allowed_gaiis.includes(names[0]), 'a change that leaves room is taken');
});

await test('the price: a writer that names the most it pays is refused a higher one, and nothing is charged', async () => {
    const priced = await newBoard(alice.token, { visibility: 'public', rules: { post_cost: 1 } });
    const at = `/v1/boards/${priced}/posts`;
    const raised = await send('PATCH', `/v1/boards/${priced}/rules`, alice.token, { rules: { post_cost: 3 } });
    assert(raised.status === 200, `rules ${raised.status}`);
    const over = await send('POST', at, bob.token, { title: 'For one', body: 'x', max_cost: 1 });
    expectRefusal(over, 409, 'PRICE_CHANGED');
    const price = Number(/costs (\d+) morsels/.exec(over.body.error.message)?.[1]);
    assert(price >= 3, `the answer names the price that holds: ${over.body.error.message}`);
    assert((await postIds(priced)).length === 0, 'nothing was posted');
    const tool = await callTool(mcp, 'aimeat_board_post', { board_id: priced, title: 'For one', body: 'x', max_cost: 1 });
    assert(tool.isError && /PRICE_CHANGED/.test(tool.text), `aimeat_board_post: ${tool.text}`);
    const accepted = await newPost(priced, bob.token, { max_cost: price });
    const silent = await newPost(priced, bob.token);
    const there = await postIds(priced);
    assert(there.includes(accepted) && there.includes(silent), 'the accepted price and no price at all are both posted');
});

await test('the pacing under its own names: toll_morsels sets it, max_toll_morsels limits it, and more is 409 PACING_CHANGED', async () => {
    const paced = await newBoard(alice.token, { visibility: 'public', rules: { toll_morsels: 1 } });
    const at = `/v1/boards/${paced}/posts`;
    const raised = await send('PATCH', `/v1/boards/${paced}/rules`, alice.token, { rules: { toll_morsels: 3 } });
    assert(raised.status === 200 && raised.body.data.rules.toll_morsels === 3, `rules: ${JSON.stringify(raised.body?.data)}`);
    assert(raised.headers.get('deprecation') === null, 'the new name is not deprecated');
    const before = (await read('/v1/wallet', bob.token)).body.data?.balance;
    const over = await send('POST', at, bob.token, { title: 'For one', body: 'x', max_toll_morsels: 1 });
    expectRefusal(over, 409, 'PACING_CHANGED');
    const toll = Number(/takes (\d+) morsels/.exec(over.body.error.message)?.[1]);
    assert(toll >= 3, `the answer names the amount that holds: ${over.body.error.message}`);
    const tool = await callTool(mcp, 'aimeat_board_post', { board_id: paced, title: 'For one', body: 'x', max_toll_morsels: 1 });
    assert(tool.isError && /PACING_CHANGED/.test(tool.text), `aimeat_board_post: ${tool.text}`);
    assert((await postIds(paced)).length === 0, 'nothing was posted');
    assert((await read('/v1/wallet', bob.token)).body.data?.balance === before, 'and no pacing was taken');
    const accepted = await newPost(paced, bob.token, { max_toll_morsels: toll });
    assert((await postIds(paced)).includes(accepted), 'the accepted amount is posted');
    const after = (await read('/v1/wallet', bob.token)).body.data?.balance;
    assert(typeof before === 'number' && before - after === toll, `the post took ${toll}: ${before} -> ${after}`);
});

await test('the old names still work on REST, and the answer says they go', async () => {
    const kept = await newBoard(alice.token, { visibility: 'public', rules: { toll_morsels: 0 } });
    const set = await send('PATCH', `/v1/boards/${kept}/rules`, alice.token, { rules: { post_cost: 2 } });
    assert(set.status === 200, `rules ${set.status}`);
    assert(set.headers.get('deprecation') === 'true' && /^\d+\.\d+\.\d+$/.test(set.headers.get('x-aimeat-removed-in') ?? ''), 'the headers name the release that removes it');
    assert(set.body.data.rules.toll_morsels === 2 && set.body.data.rules.post_cost === 2, `both names: ${JSON.stringify(set.body.data.rules)}`);
    const listed = ((await read('/v1/boards')).body.data.boards as any[]).find(b => b.id === kept);
    assert(listed?.rules?.toll_morsels === 2, `a reader sees the new name: ${JSON.stringify(listed?.rules)}`);
});

await test('replies under a post that readers have hidden are hidden with it, and the keeper still reads them', async () => {
    const reported = await newPost(board, bob.token, { title: 'Reported' });
    const under = await reply(bob.token, 'under the reported one', reported);
    assert(under.status === 201, `reply ${under.status}`);
    for (let i = 0; i < 5; i++) {
        const who = i === 0 ? carol : i === 1 ? dave : await registerOwner(BASE, `rep${i}bb${STAMP}`);
        const f = await send('POST', '/v1/flags', who.token, { targetType: 'board_post', targetId: reported, reason: 'spam', description: 'raised by the board bounds suite' });
        assert(f.status === 201, `flag ${i}: ${f.status} ${JSON.stringify(f.body?.error)}`);
    }
    const id = under.body.data.id;
    for (const path of [`/v1/boards/${board}/posts/${reported}`, `/v1/boards/${board}/posts/${reported}/replies`, `/v1/boards/${board}/posts/${id}`]) {
        expectRefusal(await read(path, carol.token), 403, 'HIDDEN');
    }
    expectRefusal(await reply(op.token, 'an answer to a hidden post', reported), 403, 'HIDDEN');
    const keeper = await read(`/v1/boards/${board}/posts/${reported}/replies`, alice.token);
    assert(keeper.status === 200 && keeper.body.data.replies.length === 1 && keeper.body.data.replies[0].id === id, `the keeper reads them: ${keeper.status}`);

    const gone = await send('DELETE', `/v1/boards/${board}/posts/${reported}`, bob.token);
    assert(gone.status === 200, `delete ${gone.status}`);
    expectRefusal(await read(`/v1/boards/${board}/posts/${id}`, alice.token), 404, 'NOT_FOUND');
});

await test('the pre_board_post hook is asked for a reply, with the post it answers, and its refusal holds', async () => {
    const asked: any[] = [];
    let allow = false;
    const hook = createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => { raw += c.toString(); });
        req.on('end', () => {
            asked.push(JSON.parse(raw));
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ allowed: allow, reason: 'no words like that here' }));
        });
    });
    await new Promise<void>(r => hook.listen(0, '127.0.0.1', r));
    const provider = await makeAgent(BASE, op, ['*'], 'bb-hook');
    try {
        const action = await send('POST', '/v1/actions', provider.token, {
            id: `bb-hook-${STAMP}`, display_name: 'Board check', description: 'Reads what is posted', input_schema: { type: 'object' },
            output_schema: { type: 'object' }, pricing: { toll_morsels: 0 }, webhook_url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/check`,
        });
        assert(action.status === 201, `action ${action.status}: ${JSON.stringify(action.body?.error)}`);
        const bound = await send('PUT', '/v1/admin/hooks/pre_board_post', op.token, { actions: [`bb-hook-${STAMP}`] });
        assert(bound.status === 200, `hook ${bound.status}: ${JSON.stringify(bound.body?.error)}`);

        const refused = await reply(alice.token, 'a reply the hook refuses');
        expectRefusal(refused, 403, 'HOOK_REJECTED');
        const context = JSON.stringify(asked[asked.length - 1]);
        assert(context.includes('"reply_to"') && context.includes(post), `the hook was told it is a reply: ${context}`);
        const held = await read(`/v1/boards/${board}/posts/${post}/replies?cursor=${written[written.length - 1]}`);
        assert(held.body.data.replies.length === 0, 'the refused reply is not stored');

        allow = true;
        const taken = await reply(alice.token, 'a reply the hook lets through');
        assert(taken.status === 201, `allowed: ${taken.status} ${JSON.stringify(taken.body?.error)}`);
        const p = await newPost(board, alice.token, { title: 'A post is asked too' });
        assert((await postIds(board)).includes(p) && !JSON.stringify(asked[asked.length - 1]).includes('"reply_to"'), 'a post is asked without reply_to');
    } finally {
        const off = await send('PUT', '/v1/admin/hooks/pre_board_post', op.token, { actions: [] });
        hook.closeAllConnections();
        hook.close();
        assert(off.status === 200, `hook off ${off.status}`);
        const bound = (await read('/v1/admin/hooks', op.token)).body.data.extension_hooks.pre_board_post;
        assert(bound.length === 0, `nothing is bound any more: ${JSON.stringify(bound)}`);
    }
});

finish();
