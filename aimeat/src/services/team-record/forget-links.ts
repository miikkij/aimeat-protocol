/**
 * @file forget-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes a deleted organism out of the unit links of other teams.
 * @structure dropPart · forgetTeamLinks
 * @usage import { dropPart } from '../team-record/forget-links.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from team/unit-links.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { readTeamRecord, updateTeamRecord, type TeamRecord } from './record.js';

/** A no stays in the unit's record, so leaving and asking again does not go around it. */
export async function dropPart(storage: Storage, config: AimeatConfig, unitId: string, teamId: string, all = false): Promise<void> {
  await updateTeamRecord(storage, config, unitId, u => {
    u.parts = (u.parts ?? []).filter(p => p.organism_id !== teamId || (!all && p.state === 'declined'));
  });
}

/** A deleted team is in no unit, and the teams of a deleted unit belong to none. `team` was read before the deletion. */
export async function forgetTeamLinks(storage: Storage, config: AimeatConfig, orgId: string, team: Pick<TeamRecord, 'partOf' | 'parts'>): Promise<void> {
  if (team.partOf) await dropPart(storage, config, team.partOf.organism_id, orgId, true);
  for (const p of team.parts ?? []) {
    if ((await readTeamRecord(storage, p.organism_id))?.partOf?.organism_id !== orgId) continue;
    await updateTeamRecord(storage, config, p.organism_id, t => { if (t.partOf?.organism_id === orgId) delete t.partOf; });
  }
}
