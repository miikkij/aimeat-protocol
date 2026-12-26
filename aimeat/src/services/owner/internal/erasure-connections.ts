/**
 * @file src/services/owner/internal/erasure-connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two parts of an account's erasure: the accounts the person and their agents connected
 *   elsewhere are deleted here, and the open sockets of the erased account are closed at the commit.
 *   Moved out of services/owner/erasure.ts when that file passed the 800-line limit (code-files.md); the
 *   moves changed nothing.
 * @structure eraseConnectedAccounts(storage, nodeId, principals) · closeOpenConnections(nodeId, name)
 * @usage closeOpenConnections(nodeId, name); // after the erasure's transaction has committed
 * @version-history
 *   2026-12-25 — eraseConnectedAccounts, moved from the step connections of services/owner/erasure.ts.
 *   2026-12-25 — Moved from services/owner/erasure.ts.
 */
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { forgetRemovedDelegations } from '../../connections/delegation-binding.js';
import { nodeContext } from '../../node/context.js';
import { emitAccountErased } from '../../event-bus.js';

/**
 * Outside accounts. Each row holds a SEALED credential to somebody's own Gmail, Outlook or publishing
 * account, addressed by the GHII string, and a deleted username is released for reuse, so a surviving row
 * would hand the next person to register that name the previous person's mailbox. Agents connect their own
 * accounts under their own GAII, so both identities are cleared. The storage call takes the delegations
 * with them. Answers the line for the deletion log, or null when there were none.
 */
export async function eraseConnectedAccounts(storage: Storage, nodeId: string, principals: string[]): Promise<string | null> {
  let n = 0;
  for (const principal of principals) n += await storage.deleteConnectionsByPrincipal(principal);
  // The record beside each delegation names the app that published through the channel.
  if (n) await forgetRemovedDelegations(storage, nodeId);
  return n ? `connections:${n}` : null;
}

/**
 * Live connections, as deactivation closes them (owner-lifecycle.ts), at the commit: they are closed by
 * the account name, and later the name may be somebody else's. Outside the transaction, because closing a
 * socket is not a storage write and cannot roll back. Both also tell the node's other processes.
 *
 * A tunnel socket verified its bearer only at upgrade, and it stays keyed by a GAII the released name
 * produces again: the next account of the name with an agent of the same name had its deliveries pushed to
 * the erased person's connector (secaudit2026nov08b round 15, eraseOwner/tunnel-sockets-not-detached). The
 * open MCP sessions of the account's agents the same way: a 2025-era session forwards notifications by the
 * GAII string. A service does not import src/mcp/, so the session registry hears the event
 * (mcp/session-registry.ts; round 15, eraseOwner/mcp-sessions-not-closed).
 */
export function closeOpenConnections(nodeId: string, name: string): void {
  try {
    nodeContext().tunnel?.closeForOwner(name, 'erased');
  } catch (err) {
    logger.warn('eraseOwner: tunnel close failed', { owner: name, error: String(err) });
  }
  try {
    emitAccountErased(nodeId, name);
  } catch (err) {
    logger.warn('eraseOwner: the MCP sessions of the erased account were not told to close', { owner: name, error: String(err) });
  }
}
