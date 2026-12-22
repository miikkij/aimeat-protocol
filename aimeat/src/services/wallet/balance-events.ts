/**
 * @file src/services/wallet/balance-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A change of a morsel balance is told over the live stream, whoever made it.
 *
 *   The wallet domain was fired by hand in four code paths (a mint, the daily allowance, a
 *   settlement, a help session) and not in the thirty others where a balance moves: a post on a
 *   priced board, a paced extension call, an escrow held or returned, a pacing pack. So an open
 *   balance view learned of an allowance and never of a spend, and aimeat-wallet's badge asked the
 *   node again every 30 seconds to make up for it (removed on 2026-12-19).
 *
 *   One place instead of thirty: the three storage methods that move a balance are wrapped once, at
 *   boot, on the storage the node serves with, the way the request memo and the file stores are
 *   installed. A write that moved something fires `wallet` for the account whose balance it is, so
 *   the event reaches that account's own streams and no other. The stream sends at most one frame a
 *   second per connection and a frame holds only the domain name, so a burst of paced calls is one
 *   frame.
 *
 *   THE EVENT WAITS FOR THE COMMIT. Most spends debit inside storage.transaction() with more writes
 *   after the debit (a board post: the ledger row, the provenance record, the post). The stream
 *   sends the first change of a quiet second at once and the page reads the balance at once, so an
 *   event fired at the debit let the page read before the commit: on PostgreSQL, where that read
 *   has its own connection, it read the old balance, and no second event came for the same spend
 *   (proof run 2026-12-19, test/unit/wallet-balance-event-visible.test.ts). So `transaction` is
 *   wrapped too: a balance write inside one is held until the outermost transaction has committed,
 *   and a transaction that fails tells nothing, because nothing moved.
 * @structure BALANCE_WRITES · installBalanceEvents(storage)
 * @usage installBalanceEvents(database)   // server-bootstrap/config-init.ts, once
 * @version-history
 *   v1.1.1 — 2026-12-22 — The transaction's options reach the storage, and a run that is repeated tells
 *     only what its last run moved (security review portion 32).
 *   v1.1.0 — 2026-12-19 — A write inside a transaction is told after the outermost commit, and a
 *     failed transaction tells nothing.
 *   v1.0.0 — 2026-12-19 — Initial.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';

/** The storage methods that move a morsel balance. Each takes the principal first. */
export const BALANCE_WRITES = ['debitBalance', 'creditBalance', 'creditBalanceCapped'] as const;

const INSTALLED = Symbol.for('aimeat.balanceEvents');

/** The principals whose balance moved inside the transaction that is open in this async context. */
const held = new AsyncLocalStorage<Set<string>>();

/**
 * Wrap the balance writes of `storage` so each one that moved something fires the wallet domain
 * for its principal, after the transaction it ran in has committed. Called once at boot; a second
 * call does nothing. `debitBalance` and `creditBalance` answer whether they moved the balance,
 * `creditBalanceCapped` the amount it added: a refused debit and a credit of nothing fire no event.
 */
export function installBalanceEvents(storage: Storage): void {
  const target = storage as unknown as Record<string | symbol, unknown>;
  if (target[INSTALLED]) return;
  for (const name of BALANCE_WRITES) {
    const original = target[name] as ((this: unknown, gaii: string, ...rest: unknown[]) => Promise<boolean | number>) | undefined;
    if (typeof original !== 'function') continue;
    target[name] = function balanceWrite(this: unknown, gaii: string, ...rest: unknown[]): Promise<boolean | number> {
      return original.call(this, gaii, ...rest).then((moved) => {
        if (moved) {
          const open = held.getStore();
          if (open) open.add(gaii); else emitChange('wallet', gaii);
        }
        return moved;
      });
    };
  }
  type Options = Parameters<Storage['transaction']>[1];
  const transaction = target.transaction as (<T>(this: unknown, fn: () => Promise<T>, opts?: Options) => Promise<T>) | undefined;
  if (typeof transaction === 'function') {
    target.transaction = function heldTransaction<T>(this: unknown, fn: () => Promise<T>, opts?: Options): Promise<T> {
      // A transaction inside an open one joins it (storage/interface.ts), so its writes are told
      // with the outermost one.
      if (held.getStore()) return transaction.call(this, fn, opts) as Promise<T>;
      const moved = new Set<string>();
      // A run after a lost deadlock (`againOnDeadlock`) starts from nothing: the first moved nothing.
      const run = (): Promise<T> => { moved.clear(); return fn(); };
      return held.run(moved, () => transaction.call(this, run, opts) as Promise<T>).then((out) => {
        for (const gaii of moved) emitChange('wallet', gaii);
        return out;
      });
    };
  }
  target[INSTALLED] = true;
}
