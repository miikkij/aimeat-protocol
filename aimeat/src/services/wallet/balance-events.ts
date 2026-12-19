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
 *   frame. A debit inside a transaction that later rolls back has already fired: the page reads the
 *   balance again and finds it unchanged, which costs one read and shows nothing wrong.
 * @structure BALANCE_WRITES · installBalanceEvents(storage)
 * @usage installBalanceEvents(database)   // server-bootstrap/config-init.ts, once
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';

/** The storage methods that move a morsel balance. Each takes the principal first. */
export const BALANCE_WRITES = ['debitBalance', 'creditBalance', 'creditBalanceCapped'] as const;

const INSTALLED = Symbol.for('aimeat.balanceEvents');

/**
 * Wrap the balance writes of `storage` so each one that moved something fires the wallet domain
 * for its principal. Called once at boot; a second call does nothing. `debitBalance` and
 * `creditBalance` answer whether they moved the balance, `creditBalanceCapped` the amount it added:
 * a refused debit and a credit of nothing fire no event.
 */
export function installBalanceEvents(storage: Storage): void {
  const target = storage as unknown as Record<string | symbol, unknown>;
  if (target[INSTALLED]) return;
  for (const name of BALANCE_WRITES) {
    const original = target[name] as ((this: unknown, gaii: string, ...rest: unknown[]) => Promise<boolean | number>) | undefined;
    if (typeof original !== 'function') continue;
    target[name] = function balanceWrite(this: unknown, gaii: string, ...rest: unknown[]): Promise<boolean | number> {
      return original.call(this, gaii, ...rest).then((moved) => {
        if (moved) emitChange('wallet', gaii);
        return moved;
      });
    };
  }
  target[INSTALLED] = true;
}
