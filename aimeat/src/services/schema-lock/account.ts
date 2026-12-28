/**
 * @file src/services/schema-lock/account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose records a schema lock governs (Core 6.6).
 *
 *   ONE ACCOUNT'S. A lock an ordinary account sets governs the records in that account's own namespaces:
 *   the person's, their agents' and their ecosystem apps'. No other account meets it, reads it or is
 *   refused because of it. Until 2026-12-25 it governed every account's writes to a matching key, so
 *   the first account to lock `notes` decided the shape of everybody's notes, and its name was in the
 *   refusal the others got.
 *
 *   NODE-WIDE. Four kinds of lock govern a key whoever writes it: one under `organism.` (the records of a
 *   shared place, under one id), one under `csm.` (a registered CSM's published schema), the node's own
 *   (its built-in record types) and one the operator sets. Who may set those is
 *   services/schema-lock/rule.ts, as before.
 *
 *   ENFORCEMENT asks the namespace the record is stored in, never who writes it: bob's agent writing to
 *   alice's namespace with her consent is held to alice's lock.
 * @structure accountOfNamespace(identity) · lockAccountFor(keyPattern, owner, isOperator) · isCsmLock(keyPattern) ·
 *   lockCountsFor(keyPattern, owner, isOperator)
 * @usage
 *   const lock = await storage.findApplicableSchema(key, accountOfNamespace(targetGaii));
 *   await storage.setSchema({ ...lock, account: lockAccountFor(pattern, caller.owner, await caller.operator()) });
 * @version-history
 *   v1.1.0 — 2026-12-28 — lockCountsFor(): a node-wide lock an account sets under `csm.` counts in that
 *     account's limits (security review portion 87, F-1; Jouni, 2026-12-28).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { RESERVED_NAMES, localAccountOf } from '../../utils/gaii.js';

/** Namespaces that are no account's, whatever follows the prefix. */
const NO_ACCOUNT = ['ext:', 'schedule:', 'organism:'];

/** The key families whose locks are node-wide whoever sets them. */
const NODE_WIDE_FAMILIES = new Set(['organism', 'csm']);

/**
 * The account of this node a namespace belongs to: `alice` for `alice`, `alice@this-node`,
 * `bot#alice@this-node` and `eco:app#alice@this-node`. Undefined for an extension's or an organism's
 * namespace and for an identity of another node, which only node-wide locks govern.
 */
export function accountOfNamespace(identity: string | null | undefined): string | undefined {
  const s = String(identity ?? '');
  if (!s || NO_ACCOUNT.some(p => s.startsWith(p))) return undefined;
  const name = localAccountOf(s);
  return name && !/[:#/]/.test(name) ? name : undefined;
}

/**
 * The account whose records a lock on `keyPattern` governs when `owner`'s account sets it, or undefined
 * for a node-wide lock. A reserved name (system) is the node itself.
 */
export function lockAccountFor(keyPattern: string, owner: string, isOperator: boolean): string | undefined {
  if (isOperator || NODE_WIDE_FAMILIES.has(keyPattern.split('.')[0]!)) return undefined;
  const account = accountOfNamespace(owner);
  return account && !RESERVED_NAMES.has(account) ? account : undefined;
}

/** Whether a lock on `keyPattern` is one of the `csm.` family: node-wide, and counted with its holder's own. */
export const isCsmLock = (keyPattern: string): boolean => keyPattern.split('.', 1)[0] === 'csm';

/**
 * The account in whose limits a lock on `keyPattern` counts when `owner`'s account sets it: the locks on its
 * own records and, together with them, the node-wide ones it sets under `csm.` (Jouni, 2026-12-28).
 * Undefined for what the operator sets, and for an organism's keys, whose limits are the organism's
 * (services/place/lock-room.ts).
 */
export function lockCountsFor(keyPattern: string, owner: string, isOperator: boolean): string | undefined {
  if (isOperator || !isCsmLock(keyPattern)) return lockAccountFor(keyPattern, owner, isOperator);
  const account = accountOfNamespace(owner);
  return account && !RESERVED_NAMES.has(account) ? account : undefined;
}
