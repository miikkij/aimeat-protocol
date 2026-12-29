/**
 * @file operators.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who the operators of this node are.
 *
 *   The question was answered in three places and two of them disagreed with each other:
 *   services/feedback.ts took the FIRST owner holding the role and notified only that one, while
 *   services/federation/book.ts enumerated them all for the node card. On a node with two operators
 *   the first one silently absorbed every blocker report.
 *
 *   It is one question, so it is one function. `support@operators` needs the full list by
 *   definition — the whole point of the address is that the sender does not have to know which
 *   person is on duty — and everything else is better off with the list too.
 * @structure
 *   - activeOperatorNames() / listOperatorGhiis() — every operator of this node, by name and by GHII
 *   - findOperatorGhii() — the first, for a single-recipient notification
 *   - activeOperators(owners) / oldestActiveOperator(owners) — the same rule over account rows
 *   - changeOperatorRole() — gives or takes the role, one change at a time
 *   - keepAnotherOperator() / LastOperatorError — the same rule for an operator who ends an account
 *   - chooseCustodyAccount(owners, setting) — which account holds the apps left to the operator
 * @usage const operators = await listOperatorGhiis(storage, config);
 * @version-history
 *   2026-12-29 — activeOperatorNames, for the compliance report's address list.
 *   2026-12-27 — changeModeratorRole (consumer accounts phase 5).
 *   v1.2.0 — 2026-12-24 — chooseCustodyAccount: the account apps.custody_account names holds the apps while it
 *     is an active operator, and the Security overview says when it is not used (security review, item 45.2).
 *   v1.1.1 — 2026-12-23 — keepAnotherOperator: an operator who deactivates or erases another operator holds
 *     the claim a role change holds. One taking the role from the other while that one ended the first
 *     left the node with none (change-prover, security review portion 45).
 *   v1.1.0 — 2026-12-23 — activeOperators and oldestActiveOperator, for a caller that holds the account
 *     rows (coherence C2), and changeOperatorRole, which reads the operators and writes the role in one
 *     transaction: two operators who revoked each other at once left the node with none (security review
 *     portion 45, F-f51b8df1aa).
 *   v1.0.2 — 2026-12-22 — A deactivated operator account is not listed (security review portion 32,
 *     F-fdc0ad2e38).
 *   v1.0.1 — 2026-10-05 — The operator accounts are found with isOperatorAccount (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-08-11 — Initial, for support@operators; feedback.ts and federation-book.ts fold in.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { MODERATOR_ROLE, isOperatorAccount, oldestOperatorAccount } from '../utils/operator-account.js';

/** What the rule reads of an account row. */
interface OperatorRow { name: string; createdAt?: string | null; roles?: readonly string[] | null; disabledAt?: string | null }

/**
 * The accounts that run this node now, of the rows given.
 *
 * `anonymous` is excluded: it is the placeholder account for unauthenticated activity, and if it
 * ever holds the role, addressing mail to it is not what anyone meant. A deactivated account is
 * excluded too: its owner cannot sign in, so an alert or a support message there reaches nobody.
 */
export function activeOperators<T extends OperatorRow>(owners: readonly T[]): T[] {
  return owners.filter(o => o.name !== 'anonymous' && !o.disabledAt && isOperatorAccount(o));
}

/** The same accounts, read from the store now. */
const activeOperatorAccounts = async (storage: Storage) => activeOperators(await storage.listOwners());

/** The oldest of them (utils/operator-account.ts oldestOperatorAccount), or null when there is none. */
export function oldestActiveOperator<T extends OperatorRow>(owners: readonly T[]): T | null {
  return oldestOperatorAccount(activeOperators(owners));
}

/** Which account holds the apps left to the operator, and why the account the setting names does not. */
export interface CustodyChoice<T> { holder: T | null; named: string | null; reason: 'deactivated' | 'not_operator' | 'no_account' | null }

/**
 * The account an app left to the operator goes to: the one `apps.custody_account` names while it is an
 * active operator, else the oldest active operator, as when the setting names nobody. The app's new
 * holder is the one who gives it on, which a deactivated account cannot do (security review, item 45.2).
 */
export function chooseCustodyAccount<T extends OperatorRow>(owners: readonly T[], setting: string): CustodyChoice<T> {
  const active = activeOperators(owners);
  const holder = active.find(o => o.name === setting);
  if (holder || !setting) return { holder: holder ?? oldestOperatorAccount(active), named: setting || null, reason: null };
  const row = owners.find(o => o.name === setting);
  const reason = !row ? 'no_account' : row.disabledAt ? 'deactivated' : 'not_operator';
  return { holder: oldestOperatorAccount(active), named: setting, reason };
}

/** What changeOperatorRole answers: done, or why the account keeps the role it has. */
export type OperatorRoleChange = 'changed' | 'no-account' | 'has-role' | 'lacks-role' | 'last-operator' | 'own-role';

/**
 * Give the operator role to `owner` or take it from them, asked by the account `caller`.
 *
 * The rows are read and the role is written in one transaction that holds the operator claim
 * (operatorAccountState), so of two such changes at once the second reads what the first wrote. A
 * revoke needs another active operator to remain. That is asked before "your own role": when the
 * target is the only operator, the caller is that account, and "the last operator" is the reason
 * that matters.
 */
export async function changeOperatorRole(
  storage: Storage, action: 'grant' | 'revoke', owner: string, caller: string,
): Promise<OperatorRoleChange> {
  return storage.transaction(async () => {
    await storage.operatorAccountState({ claim: true });
    const record = await storage.getOwner(owner);
    if (!record) return 'no-account';
    if (action === 'grant') {
      if (isOperatorAccount(record)) return 'has-role';
      await storage.updateOwner(owner, { roles: [...record.roles, 'operator'] });
      return 'changed';
    }
    if (!isOperatorAccount(record)) return 'lacks-role';
    if (!(await activeOperatorAccounts(storage)).some(o => o.name !== owner)) return 'last-operator';
    if (caller === owner) return 'own-role';
    await storage.updateOwner(owner, { roles: record.roles.filter(r => r !== 'operator') });
    return 'changed';
  });
}

/**
 * Give the moderator role to `owner` or take it from them (services/moderation/staff.ts). An operator
 * moderates already, so the role is for the other accounts; one that has both keeps moderating when its
 * operator role ends.
 */
export async function changeModeratorRole(storage: Storage, action: 'grant' | 'revoke', owner: string): Promise<OperatorRoleChange> {
  return storage.transaction(async () => {
    // The claim a change of the operator role holds: both write the one list of roles.
    await storage.operatorAccountState({ claim: true });
    const record = await storage.getOwner(owner);
    if (!record) return 'no-account';
    const has = record.roles.includes(MODERATOR_ROLE);
    if (has === (action === 'grant')) return has ? 'has-role' : 'lacks-role';
    await storage.updateOwner(owner, { roles: has ? record.roles.filter(r => r !== MODERATOR_ROLE) : [...record.roles, MODERATOR_ROLE] });
    return 'changed';
  });
}

/** An operator asked to end the account of the only active operator. */
export class LastOperatorError extends Error {
  readonly status = 409;
  readonly code = 'CONFLICT';
  constructor(owner: string) { super(`${owner} is the only active operator of this node, so the account stays as it is. Give the operator role to another account first.`); }
}

/**
 * For an operator's act that ends the account `owner` (a deactivation, an erase), first in its
 * transaction: holds the operator claim until the transaction ends, so a role change or another such act
 * waits, and refuses when `owner` is the last active operator. The caller was an operator when the
 * request was admitted, and may not be one any more. A person's own erasure does not ask this.
 */
export async function keepAnotherOperator(storage: Storage, owner: string): Promise<void> {
  await storage.operatorAccountState({ claim: true });
  const active = await activeOperatorAccounts(storage);
  if (active.length === 1 && active[0]!.name === owner) throw new LastOperatorError(owner);
}

/** Every operator's account name, in name order so the list is stable between calls. */
export async function activeOperatorNames(storage: Storage): Promise<string[]> {
  return (await activeOperatorAccounts(storage)).map(o => o.name).sort();
}

/** Every operator's GHII on this node, in the same order. */
export async function listOperatorGhiis(storage: Storage, config: AimeatConfig): Promise<string[]> {
  return (await activeOperatorNames(storage)).map(name => `${name}@${config.nodeId}`);
}

/** The first operator, for a notification that genuinely has one recipient. Null on a node with
 *  none — which is a real state (a fresh node before its first owner registers), not an error. */
export async function findOperatorGhii(storage: Storage, config: AimeatConfig): Promise<string | null> {
  const operators = await listOperatorGhiis(storage, config);
  return operators[0] ?? null;
}
