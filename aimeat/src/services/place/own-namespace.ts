/**
 * @file src/services/place/own-namespace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory namespace an organism holds itself: `organism:<id>`. A record stored under
 *   it belongs to no account. It stays when the member who caused it is deactivated or erased (the
 *   erasure deletes by the account's own identities), and it goes with the organism (the organism
 *   delete removes every `organism.<id>.` key whoever holds it).
 *
 *   WHO WRITES IT. No memory route and no MCP tool resolves a write target to this namespace
 *   (services/record/write-target.ts answers the caller's own identity or their owner's). The writers are
 *   services/handover/internal/place.ts (a document a member handed over, the workspace that holds those
 *   documents, the organism's handover state record), the rebuild of a lost workspace
 *   (services/workspace/operations/lost-workspaces.ts), the workspace meta writer,
 *   which writes where the registry copy is held (services/workspace/meta.ts), and
 *   services/workspace/place-held.ts, which gives the organism what a member wrote into its
 *   workspaces when the member's account is erased or the member leaves.
 *
 *   WHO READS IT. A workspace read lists every holder's rows under the workspace prefix
 *   (services/workspace-read/content.ts), and `organism:<id>` visibility admits the organism's active
 *   members for a holder that names no account (services/place/visibility.ts authorStillMember).
 *
 *   THE WRITER OF A ROW THE ORGANISM HOLDS. A workspace row's holder used to say who wrote it. A row
 *   the organism holds names no account, so the writer is kept in one tag, `written-by:<identity>`:
 *   the member's identity while the account lives, the erasure pseudonym after it is erased
 *   (storage/erased-party.ts). recordWriter() is the one reader.
 * @structure organismNamespace · isOrganismNamespace · isAnOrganismNamespace · workspaceHolder ·
 *   WRITTEN_BY_TAG · writtenByTag · recordWriter · withoutWriterTag
 * @usage const owner = organismNamespace(organism.id);
 *   const holder = workspaceHolder(registration.record.ownerGaii, registration.creator, config.nodeId);
 * @version-history
 *   v1.1.1 — 2026-12-07 — Workspace provisioning no longer writes here: the maker holds a new
 *     workspace, and a departure or an erasure moves it (services/workspace/provision.ts v1.9.0).
 *   v1.1.0 — 2026-12-05 — workspaceHolder(): the identity a workspace's meta records and role grants
 *     are held under. The writer tag of a row the organism holds (a workspace and its content stay
 *     when the writer's account is erased or the writer leaves).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */

const PREFIX = 'organism:';

/** The namespace the organism itself holds. */
export function organismNamespace(organismId: string): string {
  return `${PREFIX}${organismId}`;
}

/** Is `owner` the namespace this organism holds itself? */
export function isOrganismNamespace(owner: string, organismId: string): boolean {
  return owner === organismNamespace(organismId);
}

/** Is `owner` the own namespace of some organism? An account identity never starts with this prefix. */
export function isAnOrganismNamespace(owner: string): boolean {
  return owner.startsWith(PREFIX);
}

/**
 * The identity a workspace's meta records and its role grants are held under: the organism's own
 * namespace when the registry copy that lists the workspace is the organism's, else the GHII of the
 * account that registered it. `registryOwner` is the holder of that registry copy and `creator` the
 * creator it names (services/place/meta-read.ts WorkspaceRegistration).
 */
export function workspaceHolder(registryOwner: string, creator: string, nodeId: string): string {
  return isAnOrganismNamespace(registryOwner) ? registryOwner : `${creator}@${nodeId}`;
}

/** The tag that names the writer of a row the organism holds. */
export const WRITTEN_BY_TAG = 'written-by:';

/** The writer tag for one identity (or the erasure pseudonym). */
export function writtenByTag(writer: string): string {
  return `${WRITTEN_BY_TAG}${writer}`;
}

/**
 * Who wrote a workspace row: its holder, or for a row the organism holds the writer its tag names.
 * A row the organism holds with no tag answers the organism's namespace, which names no account.
 */
export function recordWriter(record: { ownerGaii: string; tags?: string[] | null }): string {
  if (!isAnOrganismNamespace(record.ownerGaii)) return record.ownerGaii;
  const tag = (record.tags ?? []).find(t => t.startsWith(WRITTEN_BY_TAG));
  return tag ? tag.slice(WRITTEN_BY_TAG.length) : record.ownerGaii;
}

/** The tags a new write carries forward: every tag but the writer tag, which named the earlier writer. */
export function withoutWriterTag(tags: string[] | null | undefined): string[] {
  return (tags ?? []).filter(t => !t.startsWith(WRITTEN_BY_TAG));
}
