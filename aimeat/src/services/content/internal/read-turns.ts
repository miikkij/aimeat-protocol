/**
 * @file src/services/content/internal/read-turns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose file the content class pipeline loads and reads next. A stored file is held in
 *   memory whole while its technical facts are read (pipeline.ts), and the picture and C2PA readers
 *   have two workers for the whole node (media-read-bounded.ts), so one account that asked for many
 *   files at once filled the memory and the workers for everybody.
 *
 *   THE TURN IS TAKEN BEFORE THE BYTES ARE LOADED, so an inspection that waits holds none of them. At
 *   most PER_ACCOUNT files of one account and PER_NODE of the node are read at a time; when a place
 *   becomes free it goes to the account that has the fewest, in the order they came. A request waits its
 *   turn; past MAX_WAITING_PER_ACCOUNT waiting ones it is refused, and the caller answers 429 with a
 *   time to try again. An automatic read (an arrived file, a scan) is never refused: there is at most
 *   one of each per account.
 *
 *   The turn covers loading and the technical facts alone. The model stages after them have the
 *   account's own AI limits.
 * @structure takeReadTurn · READ_TURN_RETRY_SECONDS · PER_ACCOUNT · PER_NODE · MAX_WAITING_PER_ACCOUNT
 * @usage const release = await takeReadTurn(ownerGhii, { automatic }); if (!release) refuse; try { ... } finally { release(); }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-d1257f001b).
 */

/** How many files of one account are loaded and read at a time. */
export const PER_ACCOUNT = 2;
/** How many files of the whole node are loaded and read at a time. */
export const PER_NODE = 8;
/** How many requests of one account may wait for their turn. */
export const MAX_WAITING_PER_ACCOUNT = 20;
/** What a refused request is told to wait before it asks again. */
export const READ_TURN_RETRY_SECONDS = 10;

interface Waiting { account: string; go: (release: () => void) => void }

// process-local: each process holds its own files in its own memory, which is what these bound; a second process has its own places.
const held = new Map<string, number>();
// process-local: a request waits in the process that received it.
const waiting: Waiting[] = [];
let total = 0;

const heldBy = (account: string): number => held.get(account) ?? 0;

function take(account: string): () => void {
  held.set(account, heldBy(account) + 1);
  total += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    total -= 1;
    const left = heldBy(account) - 1;
    if (left > 0) held.set(account, left); else held.delete(account);
    pump();
  };
}

/** Give the free places to the waiting accounts that have the fewest, the earliest first. */
function pump(): void {
  while (total < PER_NODE) {
    let next = -1;
    for (let i = 0; i < waiting.length; i++) {
      const n = heldBy(waiting[i]!.account);
      if (n < PER_ACCOUNT && (next < 0 || n < heldBy(waiting[next]!.account))) next = i;
    }
    if (next < 0) return;
    const [w] = waiting.splice(next, 1);
    w!.go(take(w!.account));
  }
}

/**
 * A place to load and read one file of `account`. Resolves with the function that gives the place back,
 * or with null when too many requests of the account wait already (never for an automatic read).
 */
export async function takeReadTurn(account: string, opts: { automatic: boolean }): Promise<(() => void) | null> {
  if (total < PER_NODE && heldBy(account) < PER_ACCOUNT) return take(account);
  if (!opts.automatic && waiting.filter((w) => w.account === account).length >= MAX_WAITING_PER_ACCOUNT) return null;
  return new Promise((resolve) => waiting.push({ account, go: resolve }));
}
