/**
 * @file src/services/place/workspace-known.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a workspace exists. The organism around it may be public, so knowing the
 *   organism (known-to.ts) says nothing about its workspaces: a person outside it meets a workspace they
 *   may not read as one that is not there, with the same status, code and words.
 *
 *   KNOWN means a relation to the organism (hasRelation: on its rolls in any status, a join request, the
 *   operator, an agent it lists) or a grant to this workspace. Such a caller keeps the refusal that says
 *   why: a member without a role in the workspace still reads who can give one.
 *
 *   Asked where a service has already decided to refuse, never on the way to an answer, so an allowed
 *   call pays nothing for it.
 * @structure workspaceMissingText(ws) · knownWorkspace(storage, config, organismId, ws, who)
 * @usage if (!(await knownWorkspace(storage, config, organismId, ws, caller))) return refuse(404, 'WS_NOT_FOUND', workspaceMissingText(ws));
 * @version-history
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { canReadWorkspaceRecords } from './access.js';
import { hasRelation, type OrganismAsker } from './known-to.js';

/** The sentence a hidden and a missing workspace share. */
export const workspaceMissingText = (ws: string): string =>
  `No manifest for workspace ${ws} — an empty workspace, the wrong id, or no access to it.`;

/** True when this caller may know that the workspace exists. */
export async function knownWorkspace(
  storage: Storage, config: AimeatConfig, organismId: string, ws: string, who: OrganismAsker & { identity?: string },
): Promise<boolean> {
  const organism = await storage.getOrganism(organismId);
  if (await hasRelation(storage, organism, organismId, who)) return true;
  const identity = who.identity || who.principal;
  if (!organism || !identity) return false;
  return canReadWorkspaceRecords(storage, config, organism, who.principal ?? undefined, who.owner ?? undefined, identity, ws);
}
