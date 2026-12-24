/**
 * @file src/services/team/unit-waiting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What waits for a lead between a unit and its teams, in every team they lead: teams that ask to
 *   belong, blockers nobody in the unit has taken, and the unit's decisions the team has not answered. The
 *   Home page's rows and aimeat_home_waiting. A team with no unit and no teams in it costs no read.
 * @structure UnitWaiting · unitWaiting
 * @version-history
 *   v1.0.1 — 2026-12-24 — An agent the organism does not admit gets no row of the team.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { isOrganismOwner } from '../organism/ownership.js';
import { listTeamsOf, MAX_TEAMS_LISTED } from './status.js';
import { readUnitView, type UnitView } from './unit-view.js';

export interface UnitWaiting { organism_id: string; team: string; needs: 'ask' | 'blocker' | 'decision'; count: number; first: string; at: string }

/** What waits in one view: the three lists a lead decides on. */
export function waitingIn(view: UnitView): UnitWaiting[] {
  const row = (needs: UnitWaiting['needs'], list: { title: string; at: string }[]): UnitWaiting[] => {
    const oldest = [...list].sort((a, b) => a.at.localeCompare(b.at))[0];
    return oldest ? [{ organism_id: view.organism_id, team: view.team, needs, count: list.length, first: oldest.title, at: oldest.at }] : [];
  };
  return [
    ...row('ask', (view.teams ?? []).filter(t => t.state === 'asked').map(t => ({ title: t.name, at: t.at }))),
    ...row('blocker', (view.teams ?? []).flatMap(t => t.blockers.filter(b => b.kind === 'blocker' && !b.done && !b.taken))),
    ...row('decision', view.you_lead ? (view.unit?.decisions ?? []).filter(d => d.state === 'open').map(d => ({ title: d.title, at: d.at })) : []),
  ];
}

export async function unitWaiting(deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext): Promise<UnitWaiting[]> {
  const out: UnitWaiting[] = [];
  for (const { organism, team } of await listTeamsOf(deps.storage, caller.owner, MAX_TEAMS_LISTED, caller.principal)) {
    if (!isOrganismOwner(organism, caller.owner) || (!team.partOf && !team.parts?.length)) continue;
    out.push(...waitingIn(await readUnitView(deps, caller, organism.id)));
  }
  return out;
}
