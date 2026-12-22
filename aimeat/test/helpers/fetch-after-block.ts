/**
 * @file test/helpers/fetch-after-block.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Loaded with `--import` in front of every E2E suite (run-e2e-lane.ts). A request made
 *   right after the suite's own process stood still first lets that process read what its connections
 *   received.
 *
 *   THE DEFECT. The node closes an idle keep-alive connection after about 6 seconds (Node's default of
 *   5 and its buffer of 1), and fetch keeps such connections to use again. A suite that writes
 *   hundreds of rows straight into SQLite runs no event loop meanwhile (better-sqlite3 is synchronous
 *   behind the async methods), so it has not read that the node closed them. Its next request goes out
 *   on a closed connection and fails with ECONNRESET (on Linux UND_ERR_SOCKET), which a suite prints as
 *   "fetch failed".
 *   Measured on 2026-12-22 on a busy machine: 9 seconds in e2e-workspace-read-bounded and
 *   e2e-production-size, both red; e2e-notifications was red the same way in a pnpm ready run. After a
 *   block of 7 seconds 97 of 100 requests failed, and none after one turn of the event loop.
 *
 *   WHAT IT DOES NOT HIDE. Nothing is sent twice. A request with no block before it goes out at once,
 *   so a connection the node resets while the suite is running still fails the suite.
 * @structure the last turn of the event loop, kept by a timer · globalThis.fetch
 * @usage node --import tsx --import ./test/helpers/fetch-after-block.ts test/e2e-x.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { setImmediate as nextTurn } from 'node:timers/promises';

const TICK_MS = 100;
/** Longer than this without a turn is a block. Far under the node's limit, over an ordinary pause. */
const BLOCK_MS = 500;

let lastTurn = performance.now();
// unref: a suite that ends when its event loop is empty still ends.
setInterval(() => { lastTurn = performance.now(); }, TICK_MS).unref();

const send = globalThis.fetch;
globalThis.fetch = async (...args: Parameters<typeof fetch>): Promise<Response> => {
    if (performance.now() - lastTurn > BLOCK_MS) {
        // Two turns: the first may end before the loop reads its sockets, the second comes after it.
        await nextTurn();
        await nextTurn();
    }
    return send(...args);
};
