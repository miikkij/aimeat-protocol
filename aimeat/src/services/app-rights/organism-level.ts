/**
 * @file src/services/app-rights/organism-level.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The build level the organism gives a person on an app bound to it (spec §19, plan
 *   Development doc-mxf3xy0rqvhc §4). An owner or admin of the organism builds it at the full level;
 *   a member of the one group the binding names builds it at the level the binding names, and stops
 *   the moment they leave the group (decision 2026-12-08, item 3). The person's agents follow the
 *   person, as every build right here does: the right is keyed to the account.
 *
 *   ONLY THIS NODE'S PEOPLE. An organism's roster names accounts by their bare name, so a principal of
 *   another node, whose bare name may equal a local one, is never matched (gate.ts).
 * @structure organismDevLevel
 * @usage const level = await organismDevLevel(storage, app, principal); // number | null
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { groupMembersNow } from '../organism-groups/groups.js';
import { readSettings } from '../app-record/organism-binding-records.js';
import { localAccountOfPrincipal, managesOrganism } from './organism-gate.js';

/** The rungs of services/app-rights/dev-grant.ts APP_DEV_LEVELS, repeated here so the two files import no cycle. */
const LEVELS = { full: 0, publisher: 10, drafter: 20 } as const;

/** The level the app's organism gives this principal, or null when it gives none or the app is personal. */
export async function organismDevLevel(storage: Storage, app: AppIdentityRow, principal: string): Promise<number | null> {
  if (!app.organismId) return null;
  const nodeId = app.ownerGhii.slice(app.ownerGhii.lastIndexOf('@') + 1);
  const account = localAccountOfPrincipal(principal, nodeId);
  if (!account) return null;
  const organism = await storage.getOrganism(app.organismId);
  if (!organism) return null;
  if (await managesOrganism(storage, organism, principal, nodeId)) return LEVELS.full;
  const settings = await readSettings(storage, app.appId);
  if (!settings?.builders) return null;
  const members = await groupMembersNow({ storage, config: { nodeId } as AimeatConfig }, organism.id, settings.builders.group);
  return members.some(m => m.toLowerCase() === account) ? LEVELS[settings.builders.level] : null;
}
