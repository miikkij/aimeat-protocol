/**
 * @file src/services/workflow/about-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record a waiting question is about (`about_key`), for a caller who may read it. The list of
 *   waiting questions costs workflow:read, and the record is the owner's or the workspace's, so its content is
 *   given by the record's own rule: a personal workflow's record to a caller who reads the owner's records as the
 *   owner, or to whom its visibility shows it (services/owner-scope/scope-read.ts); a workspace workflow's record to a
 *   caller who reads the workspace. Everybody else gets the question with the key.
 * @structure readAboutRecord()
 * @usage const stored = await readAboutRecord({ storage, config }, caller, input);
 * @version-history
 *   v1.0.1 -- 2026-12-24 -- A record read as the owner is noted for the person's feed line (security review, item 49.5).
 *   v1.0.0 -- 2026-12-23 -- Initial: the REST list gave an agent with workflow:read its owner's private record
 *     (security review portion 40, F-2c7b8f8bad).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { readsAsOwner, visibleToSameOwnerReader } from '../owner-scope/scope-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import type { PendingHumanInput } from './lifecycle.js';
import { resolveTeamKey } from './internal/team-data.js';
import { wsKeyRoot } from './team-rules.js';
import { readsWorkspace } from './team-store.js';

/** The record the question names, or null when it is gone or this caller does not read it. */
export async function readAboutRecord(
  deps: { storage: Storage; config: AimeatConfig }, who: CallerContext, input: Pick<PendingHumanInput, 'aboutKey' | 'organism' | 'ws'>,
): Promise<MemoryRecord | null> {
  if (!input.aboutKey) return null;
  if (input.organism && input.ws) {
    const where = { organism: input.organism, ws: input.ws };
    return input.aboutKey.startsWith(wsKeyRoot(where)) && await readsWorkspace(deps, who)(where) ? resolveTeamKey(deps.storage, input.aboutKey) : null;
  }
  const stored = await deps.storage.getMemory(who.ownerGhii, input.aboutKey);
  if (!stored) return null;
  if (visibleToSameOwnerReader(stored, who.principal)) return stored;
  if (!readsAsOwner(who)) return null;
  noteServiceRead(who.principal, [stored]);
  return stored;
}
