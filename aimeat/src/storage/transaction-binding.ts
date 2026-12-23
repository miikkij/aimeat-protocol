/**
 * @file src/storage/transaction-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which transaction a storage call belongs to, for both providers. The open transaction is
 *   bound to the async context, so a call made inside `Storage.transaction()` joins it without being
 *   handed anything.
 *
 *   An async context outlives the function that made it: a timer or a promise nobody waits for keeps it.
 *   So each binding is marked ended when its `fn` ends, and a call is then judged by where it runs:
 *     - Its own transaction() has ended (a timer that runs later): the call is outside every ended
 *       transaction, and works like any other call.
 *     - Its own transaction() or savepoint() still runs and the one it joined has ended (an inner one
 *       nobody waited for): the call fails. Its first writes went with the outer transaction, and the
 *       rest alone would leave the inner operation half done.
 * @structure class TransactionBinding<H> — current() · run(handle, fn) · join(fn)
 * @usage
 *   const tx = new TransactionBinding<Kysely<DB>>();
 *   if (tx.current()) return tx.join(fn);
 *   return rootDb.transaction().execute(trx => tx.run(trx, fn));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: moved from the two providers, which did not end the binding.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Bound<H> { handle: H; joined: Bound<H> | undefined; ended: boolean }

export class TransactionBinding<H> {
  private readonly context = new AsyncLocalStorage<Bound<H>>();

  /** The handle of the transaction this call is a step of, or undefined outside one. */
  current(): H | undefined {
    return this.innermost()?.handle;
  }

  /** Run `fn` as the transaction of `handle`. */
  run<T>(handle: H, fn: () => Promise<T>): Promise<T> {
    return this.bind({ handle, joined: undefined, ended: false }, fn);
  }

  /** Run `fn` as a step of the transaction that is open here; as it is when none is. */
  join<T>(fn: () => Promise<T>): Promise<T> {
    const outer = this.innermost();
    return outer ? this.bind({ handle: outer.handle, joined: outer, ended: false }, fn) : fn();
  }

  private async bind<T>(bound: Bound<H>, fn: () => Promise<T>): Promise<T> {
    try {
      return await this.context.run(bound, fn);
    } finally {
      bound.ended = true;
    }
  }

  /** The innermost binding that still runs. Throws when a transaction it joined has ended. */
  private innermost(): Bound<H> | undefined {
    let bound = this.context.getStore();
    while (bound?.ended) bound = bound.joined;
    for (let outer = bound?.joined; outer; outer = outer.joined) {
      if (outer.ended) throw new Error('The transaction this step joined has already ended, so the step cannot go on.');
    }
    return bound;
  }
}
