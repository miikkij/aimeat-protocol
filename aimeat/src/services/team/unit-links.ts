/**
 * @file src/services/team/unit-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A team belongs to a unit: a project to a team, a team to a department. Both are teams, and
 *   the unit can belong to a unit of its own.
 *
 *   TWO LEADS AGREE. The team's lead asks and chooses what the team shows there; the unit's lead accepts.
 *   The team's record names the unit (`partOf`) and the unit's record names the team (`parts`), and the
 *   link holds only while both do, so neither side can make it alone and either side can end it.
 *
 *   NO MEMBERSHIP COMES WITH IT. The unit's lead does not become a member of the team and gets no access to
 *   its workspaces: the node shows the unit what the team chose, and nothing else (unit-view.ts).
 *
 *   A unit that is not the caller's own team keeps its name to itself until its lead has accepted.
 * @structure MAX_TEAMS_IN_UNIT · organismIdFrom · activeLink · requireLead · leadsOf · askUnit ·
 *   setUnitShares · answerTeam · leaveUnit · forgetTeamLinks
 * @usage await askUnit(deps, caller, teamId, { to: unitId, blockers: true, decisions: false });
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.1.0 — 2026-12-26 — Only the teams that belong to a unit take its 60 places; requests and refusals have
 *     their own numbers, and one account's asking and leaving tells the leads at most 30 times a day
 *     (security review portion 80, F-1c33ece6e0, F-e837e62fd0).
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { accountLimiter } from '../account/limits.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { isOrganismOwner, organismOwners } from '../place/owners.js';
import { ProposalRefusal, teamOfCaller, type CallerTeam } from './proposals.js';
import { readTeamRecord, updateTeamRecord, type TeamPart, type TeamRecord, type TeamShares } from './record.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Teams that belong to one unit. A request or a no takes none of these places. */
export const MAX_TEAMS_IN_UNIT = 60;
/** Requests that wait for the unit's lead at once, and those one account made. An answer frees the place. */
const MAX_WAITING = 60;
const MAX_WAITING_BY_ONE = 20;
/** Refusals kept in the unit's record: they hold a team's next request back for seven days. The oldest leave first. */
const MAX_REFUSALS = 60;
/** A unit of a unit of a unit: further than this nobody follows a matter upwards. */
const MAX_LEVELS = 10;
/** A team that got a no asks the same unit again after this. */
const ASK_AGAIN_MS = 7 * 86_400_000;

const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The page of a team, at its part about the unit. */
export const teamUnitPath = (orgId: string) => `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}#team-unit`;

/** The organism id in what a person gives: the id itself, or the address of the team's page. */
export function organismIdFrom(raw: unknown): string {
  const text = oneLine(raw, 2000);
  // An organism id has only letters, digits and hyphens, so it stands in an address as it is.
  return /[?&#]org=([^&#\s]+)/.exec(text)?.[1] ?? text;
}

/** The team when the caller leads it. */
export async function requireLead(deps: Deps, caller: CallerContext, orgId: string): Promise<CallerTeam> {
  const mine = await teamOfCaller(deps, caller, orgId);
  if (!isOrganismOwner(mine.organism, caller.owner)) throw new ProposalRefusal(403, 'LEADS_ONLY', 'A lead of the team decides this.');
  return mine;
}

/** The leads who are active accounts here, as full identities. */
export const leadsOf = (organism: OrganismRecord, config: AimeatConfig): string[] => organismOwners(organism).map(l => `${l}@${config.nodeId}`);

/** The unit and the team of a link that holds now: both records name it and neither organism is archived. */
export async function activeLink(storage: Storage, teamId: string, unitId: string): Promise<{ team: TeamRecord; teamOrg: OrganismRecord; unit: TeamRecord; unitOrg: OrganismRecord } | null> {
  const [teamOrg, unitOrg] = await Promise.all([storage.getOrganism(teamId), storage.getOrganism(unitId)]);
  if (!teamOrg || !unitOrg || teamOrg.archived || unitOrg.archived) return null;
  const [team, unit] = await Promise.all([readTeamRecord(storage, teamId), readTeamRecord(storage, unitId)]);
  if (team?.partOf?.organism_id !== unitId || !unit?.parts?.some(p => p.organism_id === teamId && p.state === 'active')) return null;
  return { team, teamOrg, unit, unitOrg };
}

async function tell(deps: Deps, to: OrganismRecord, except: string, key: string, orgVars: Record<string, string>, vars: Record<string, string>, title: string, body: string): Promise<void> {
  for (const lead of leadsOf(to, deps.config)) {
    if (lead === `${except}@${deps.config.nodeId}`) continue;
    await notify(deps.storage, lead, { type: key, title, body, link: teamUnitPath(to.id), i18n: { key, vars, orgVars }, existingAccountOnly: true, wordsBy: except });
  }
}

const changed = (r: TeamRecord | null): TeamRecord => {
  if (!r) throw new ProposalRefusal(409, 'VERSION_CONFLICT', 'The team changed at the same moment. Try again.');
  return r;
};

/** Refuses one more team in a unit that has as many as it holds. */
function requireRoom(parts: readonly TeamPart[]): void {
  if (parts.filter(p => p.state === 'active').length >= MAX_TEAMS_IN_UNIT) {
    throw new ProposalRefusal(409, 'UNIT_FULL', `A unit holds ${MAX_TEAMS_IN_UNIT} teams. One has to leave before another comes.`);
  }
}

/** The parts with at most MAX_REFUSALS refusals, the latest ones. */
function withoutOldRefusals(parts: TeamPart[]): TeamPart[] {
  const kept = new Set(parts.filter(p => p.state === 'declined').sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_REFUSALS));
  return parts.filter(p => p.state !== 'declined' || kept.has(p));
}

/**
 * Whether a notice of this account's act may reach this unit's leads: asking and leaving can go round and
 * round, and the request itself stays on the unit's page either way.
 */
const unitNoticeTurn = accountLimiter('limit:team-unit-notice', { windowMs: 86_400_000, max: 30 },
  max => `This account has caused ${max} notices to the leads of this unit in a day.`, key => key);

/** Whether `teamId` is somewhere above `unitId`: the link would make a circle. */
async function isAbove(storage: Storage, unitId: string, teamId: string): Promise<boolean> {
  let at: string | undefined = unitId;
  const seen = new Set<string>();
  while (at && !seen.has(at) && seen.size <= MAX_LEVELS) {
    if (at === teamId) return true;
    seen.add(at);
    at = (await readTeamRecord(storage, at))?.partOf?.organism_id;
  }
  // Longer than anybody uses, or a circle that is there already: no link is added to it.
  return !!at;
}

export interface AskInput { to: unknown; blockers?: unknown; decisions?: unknown }

/** The team's lead asks a unit to take the team in. When the same person leads the unit, it is done at once. */
export async function askUnit(deps: Deps, caller: CallerContext, orgId: string, input: AskInput): Promise<{ team: string; state: 'asked' | 'active' }> {
  const { storage, config } = deps;
  const { team, name } = await requireLead(deps, caller, orgId);
  const unitId = organismIdFrom(input.to);
  if (!unitId) throw new ProposalRefusal(400, 'INVALID_INPUT', '`to` names the unit: its organism_id or the address of its page.');
  if (unitId === orgId) throw new ProposalRefusal(400, 'INVALID_INPUT', 'A team does not belong to itself.');
  const unitOrg = await storage.getOrganism(unitId);
  const unit = unitOrg && !unitOrg.archived ? await readTeamRecord(storage, unitId) : null;
  if (!unitOrg || !unit) throw new ProposalRefusal(404, 'NOT_FOUND', 'No team with that id or address. Ask a lead of the unit for the address of its page.');
  if (team.partOf && team.partOf.organism_id !== unitId && await activeLink(storage, orgId, team.partOf.organism_id)) {
    throw new ProposalRefusal(409, 'ALREADY_IN_UNIT', 'The team belongs to a unit already. Leave it first.');
  }
  if (await isAbove(storage, unitId, orgId)) throw new ProposalRefusal(409, 'CIRCLE', 'That unit belongs to this team already, directly or through another unit.');

  const at = new Date().toISOString();
  const leadsBoth = isOrganismOwner(unitOrg, caller.owner);
  let state: 'asked' | 'active' = 'asked';
  let fresh = false;
  changed(await updateTeamRecord(storage, config, unitId, u => {
    const parts = u.parts ?? [];
    const live = parts.find(p => p.organism_id === orgId);
    if (live?.state === 'declined' && !leadsBoth && Date.now() - Date.parse(live.at) < ASK_AGAIN_MS) {
      throw new ProposalRefusal(409, 'DECLINED', `The unit's lead said no on ${live.at.slice(0, 10)}. Agree with them first; you can ask again seven days after that.`);
    }
    // An active entry counts only while the team points here: one left from before is asked anew.
    const holds = live?.state === 'active' && team.partOf?.organism_id === unitId;
    state = leadsBoth || holds ? 'active' : 'asked';
    if (state === 'active' && live?.state !== 'active') requireRoom(parts);
    if (state === 'asked' && live?.state !== 'asked') {
      const waiting = parts.filter(p => p.state === 'asked');
      if (waiting.filter(p => p.by === caller.owner).length >= MAX_WAITING_BY_ONE) throw new ProposalRefusal(409, 'TOO_MANY_REQUESTS', `${MAX_WAITING_BY_ONE} teams you asked for wait for this unit's answer. Ask for the next one when its lead has answered.`);
      if (waiting.length >= MAX_WAITING) throw new ProposalRefusal(409, 'TOO_MANY_REQUESTS', `${MAX_WAITING} teams wait for this unit's answer. Ask again when its lead has answered some of them.`);
    }
    fresh = !(live && team.partOf?.organism_id === unitId && live.state === state);
    u.parts = [...parts.filter(p => p.organism_id !== orgId), fresh ? { organism_id: orgId, state, by: caller.owner, at } : live!];
  }));
  changed(await updateTeamRecord(storage, config, orgId, t => {
    t.partOf = {
      organism_id: unitId, by: caller.owner, at,
      blockers: typeof input.blockers === 'boolean' ? input.blockers : true,
      decisions: typeof input.decisions === 'boolean' ? input.decisions : false,
    };
  }));
  emitChange('organisms');
  if (fresh && state === 'asked' && (await unitNoticeTurn(`${unitId} ${caller.owner}`)).ok) {
    await tell(deps, unitOrg, caller.owner, 'team_unit_ask', { org: orgId, unit: unitId }, {},
      `The team ${name} asks to belong to your unit`, 'Say yes or no on the unit\'s page. You then see only what the team chose to show.');
  }
  return { team: name, state };
}

/** What the team shows its unit. The team's lead changes it alone, at any time. */
export async function setUnitShares(deps: Deps, caller: CallerContext, orgId: string, input: { blockers?: unknown; decisions?: unknown }): Promise<{ team: string; shares: TeamShares }> {
  const { name } = await requireLead(deps, caller, orgId);
  if (typeof input.blockers !== 'boolean' && typeof input.decisions !== 'boolean') throw new ProposalRefusal(400, 'INVALID_INPUT', 'blockers or decisions is true or false.');
  const next = changed(await updateTeamRecord(deps.storage, deps.config, orgId, t => {
    if (!t.partOf) throw new ProposalRefusal(409, 'NO_UNIT', 'The team belongs to no unit.');
    if (typeof input.blockers === 'boolean') t.partOf.blockers = input.blockers;
    if (typeof input.decisions === 'boolean') t.partOf.decisions = input.decisions;
  }));
  emitChange('organisms');
  return { team: name, shares: { blockers: next.partOf!.blockers, decisions: next.partOf!.decisions } };
}

/** The unit's lead answers a team that asked, or ends a link that holds (`accept` false). */
export async function answerTeam(deps: Deps, caller: CallerContext, unitId: string, teamId: string, input: { accept: boolean; reason?: unknown }): Promise<{ team: string; state: 'active' | 'declined' }> {
  const { storage, config } = deps;
  await requireLead(deps, caller, unitId);
  const child = await readTeamRecord(storage, teamId);
  if (child?.partOf?.organism_id !== unitId) throw new ProposalRefusal(404, 'NOT_FOUND', 'No team with that id has asked to belong to this unit.');
  const reason = oneLine(input.reason, 300);
  if (!input.accept && !reason) throw new ProposalRefusal(400, 'INVALID_INPUT', 'A no needs its reason: the team\'s lead reads it.');
  const state = input.accept ? 'active' as const : 'declined' as const;
  let same = false;
  changed(await updateTeamRecord(storage, config, unitId, u => {
    const live = u.parts?.find(p => p.organism_id === teamId);
    if (!live) throw new ProposalRefusal(404, 'NOT_FOUND', 'No team with that id has asked to belong to this unit.');
    same = live.state === state;
    if (same) return;
    if (input.accept) requireRoom(u.parts!);
    u.parts = withoutOldRefusals([...u.parts!.filter(p => p.organism_id !== teamId), { organism_id: teamId, state, by: caller.owner, at: new Date().toISOString(), ...(reason && !input.accept ? { reason } : {}) }]);
  }));
  emitChange('organisms');
  const teamOrg = await storage.getOrganism(teamId);
  if (teamOrg && !same) {
    const key = input.accept ? 'team_unit_accepted' : 'team_unit_declined';
    await tell(deps, teamOrg, caller.owner, key, { org: teamId, unit: unitId }, { reason: reason || '-' },
      input.accept ? 'Your team now belongs to a unit' : 'Your team does not belong to the unit',
      input.accept ? 'The unit\'s lead sees what your team chose to show, and takes its blockers forward.' : `The unit's lead gave the reason: ${reason}`);
  }
  return { team: teamOrg?.name ?? '', state };
}

/** The team's lead takes the team out of its unit. The unit sees nothing of it from then on. */
export async function leaveUnit(deps: Deps, caller: CallerContext, orgId: string): Promise<{ team: string; left: boolean }> {
  const { storage, config } = deps;
  const { team, name } = await requireLead(deps, caller, orgId);
  const unitId = team.partOf?.organism_id;
  if (!unitId) return { team: name, left: false };
  const held = await activeLink(storage, orgId, unitId);
  changed(await updateTeamRecord(storage, config, orgId, t => { delete t.partOf; }));
  await dropPart(storage, config, unitId, orgId);
  emitChange('organisms');
  if (held && (await unitNoticeTurn(`${unitId} ${caller.owner}`)).ok) {
    await tell(deps, held.unitOrg, caller.owner, 'team_unit_left', { org: orgId, unit: unitId }, {},
      `The team ${name} left your unit`, 'What you took forward for it stays in your unit.');
  }
  return { team: name, left: true };
}

/** A no stays in the unit's record, so leaving and asking again does not go around it. */
async function dropPart(storage: Storage, config: AimeatConfig, unitId: string, teamId: string, all = false): Promise<void> {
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
