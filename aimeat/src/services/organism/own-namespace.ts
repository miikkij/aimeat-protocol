/**
 * @file src/services/organism/own-namespace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory namespace an organism holds itself: `organism:<id>`. A record stored under
 *   it belongs to no account. It stays when the member who caused it is deactivated or erased (the
 *   erasure deletes by the account's own identities), and it goes with the organism (the organism
 *   delete removes every `organism.<id>.` key whoever holds it).
 *
 *   WHO WRITES IT. No memory route and no MCP tool resolves a write target to this namespace
 *   (services/write-target.ts answers the caller's own identity or their owner's). The one writer is
 *   services/handover/place.ts: a document a member handed over, the workspace that holds those
 *   documents, and the organism's handover state record.
 *
 *   WHO READS IT. A workspace read lists every holder's rows under the workspace prefix
 *   (services/workspace/content.ts), and `organism:<id>` visibility admits the organism's active
 *   members for a holder that names no account (services/organism/visibility.ts authorStillMember).
 * @structure organismNamespace · isOrganismNamespace
 * @usage const owner = organismNamespace(organism.id);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */

/** The namespace the organism itself holds. */
export function organismNamespace(organismId: string): string {
  return `organism:${organismId}`;
}

/** Is `owner` the namespace this organism holds itself? */
export function isOrganismNamespace(owner: string, organismId: string): boolean {
  return owner === organismNamespace(organismId);
}
