/**
 * @file test/helpers/board-callback-witness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Holds a board post to "this subscriber is not called". The fan-out is fire-and-forget,
 *   so an empty list after a fixed wait says nothing on a slow machine: a second subscriber with no
 *   filter (the witness) hears the same post, and the callbacks of the subscriber under test are read
 *   only when that one has arrived. The author of a post is not called, so the witness is another
 *   principal than the author.
 * @structure postWithoutCallback
 * @usage await postWithoutCallback({ boardId, author: agentToken, witness: ownerToken, callbacks, post });
 * @version-history
 *   v1.0.0 -- 2027-01-02 -- Initial, for tests 16 and 19 of e2e-board-ttl.
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { assert, json } from './harness.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function postWithoutCallback(o: {
    boardId: string;
    /** Token of the one who posts. */
    author: string;
    /** Token of the second subscriber. */
    witness: string;
    /** What the subscriber under test has received; emptied here before the post. */
    callbacks: unknown[];
    post: { title: string; body: string; category?: string };
}): Promise<void> {
    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
    const heard: string[] = [];
    const server = http.createServer((req, res) => {
        let data = '';
        req.on('data', chunk => { data += chunk; });
        req.on('end', () => {
            try { heard.push(JSON.parse(data).post_id); } catch { heard.push(''); }
            res.writeHead(204).end();
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const sub = await json(`/v1/boards/${o.boardId}/subscribe`, {
            method: 'POST', headers: auth(o.witness),
            body: JSON.stringify({ callback_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/witness` }),
        });
        assert(sub.status === 201, `the witness subscribes: ${sub.status}: ${JSON.stringify(sub.body)}`);
        o.callbacks.length = 0;
        const posted = await json(`/v1/boards/${o.boardId}/posts`, { method: 'POST', headers: auth(o.author), body: JSON.stringify(o.post) });
        assert(posted.status === 201, `status ${posted.status}: ${JSON.stringify(posted.body)}`);
        const postId = posted.body.data.id as string;
        for (let i = 0; i < 40 && !heard.includes(postId); i++) await sleep(250);
        assert(heard.includes(postId), `the witness heard nothing, so the post was not sent out: ${JSON.stringify(heard)}`);
        // The callbacks of one post leave together; this gives the one under test the time to arrive.
        await sleep(500);
        assert(o.callbacks.length === 0, `unexpected webhook: ${JSON.stringify(o.callbacks)}`);
    } finally {
        await json(`/v1/boards/${o.boardId}/subscribe`, { method: 'DELETE', headers: auth(o.witness) });
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
}
