/**
 * @file src/services/team/unit-acts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a unit and its teams do for each other (unit-links.ts, unit-view.ts).
 *
 *   A BLOCKER IS TAKEN BY SOMEBODY. The unit's lead takes a blocker of a team, for themself or for a member
 *   of the unit. The unit gets a matter of its own with that person as its owner, and the team sees who
 *   has it and, in time, the answer. The matter is one of the unit's own blockers from then on, so what
 *   the unit cannot settle its own unit sees in turn. The team's record is the team's: they mark it done.
 *
 *   A DECISION IS ANSWERED. The unit's lead marks a decision for the teams. Each team's lead adopts it, and
 *   the team's Decisions get a copy that says where it came from, or says no with a reason the unit reads.
 *
 *   Every write goes through writeWorkspaceDraftsOp into the writer's own workspaces, so no right is made
 *   here: a unit never writes into a team, nor a team into its unit.
 * @structure takeBlocker · markForTeams · answerDecision
 * @version-history
 *   2026-12-28 — The notice of a taken or answered blocker leaves out the title and the answer when the place
 *     they are in is not open to every AI (Jouni, 2026-12-28).
 *   2026-12-28 — A changed answer keeps its record id when the same call is made again, so an agent's answer
 *     goes on after its approval (security review portion 88).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.1.0 — 2026-12-26 — The team record names the lead's answer to a decision, and the notice of a marked
 *     decision names it only to a lead who may read it (security review portion 80, F-a1e852846d, F-aa49aad884).
 *   v1.0.1 — 2026-12-24 — A record withheld from the caller is refused, never taken for one that is not there.
 *   2026-12-24 — A matter held from an AI for its content risk marks is not in what that AI reads (matters-read.ts withoutHeld).
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { localAccountOf } from '../../utils/gaii.js';
import { everyAiMayRead } from '../ai-permission/in-short.js';
import type { CallerContext } from '../caller-context.js';
import { readerFor } from '../classification/reader.js';
import { keepLabel } from './internal/copy-label.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { writeWorkspaceDraftsOp } from '../workspace/tool-ops.js';
import { workspaceCallerOf } from '../workspace/ops-caller.js';
import { freeId, recordStored } from './internal/free-id.js';
import { HIDDEN, nameableTo } from './internal/matters-read.js';
import { ProposalRefusal } from '../team-record/proposal-refusal.js';
import { teamDisplayName, updateTeamRecord, type TeamRecord } from '../team-record/record.js';
import { activeLink, leadsOf, requireLead, teamUnitPath } from './unit-links.js';
import { answerRecordId, answerWords, decisionAnswer, readMatter, readMatters, takenRecordId } from './unit-view.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Decisions marked for the teams at once. Past this nobody goes through them. */
export const MAX_FOR_TEAMS = 50;
/** Decisions whose answer a team record names: four times what one unit can have waiting at once. */
const MAX_UNIT_ANSWERS = 200;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const oneLine = (v: unknown, max: number) => str(v).replace(/\s+/g, ' ').trim().slice(0, max);

async function write(deps: Deps, caller: CallerContext, orgId: string, ws: string, item: { space: string; id: string; value: Record<string, unknown> }, pipeline: string): Promise<void> {
  const opsCaller = workspaceCallerOf({ principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: caller.scopes }, deps.config);
  const got = await writeWorkspaceDraftsOp(deps, opsCaller, { organismId: orgId, ws, items: [item], pipeline });
  if (!got.ok) throw new ProposalRefusal(got.status ?? 400, got.code ?? 'REFUSED', got.message ?? 'The team refused the write.');
}

/** A record is there and withheld from this caller: they neither write over it nor act as if it were not there. */
const unreadable = (what: string) => new ProposalRefusal(409, 'NOT_READABLE', `${what}, and you may not read its record. Somebody who may read it goes on with it.`);

const noLink = () => new ProposalRefusal(404, 'NOT_FOUND', 'No team with that id belongs to this unit.');

export interface TakeInput { team: unknown; item: unknown; who?: unknown; note?: unknown; answer?: unknown }

/** The unit takes a team's blocker forward, and later answers it. */
export async function takeBlocker(deps: Deps, caller: CallerContext, unitId: string, input: TakeInput): Promise<{ team: string; title: string; who: string; answer: string; record: string }> {
  const { storage, config } = deps;
  const { team: unit, name: unitName } = await requireLead(deps, caller, unitId);
  const teamId = oneLine(input.team, INPUT_LIMITS.id);
  const itemId = oneLine(input.item, INPUT_LIMITS.id);
  const link = teamId ? await activeLink(storage, teamId, unitId) : null;
  if (!link) throw noLink();
  const reader = readerFor(deps, caller.auth);
  const matter = link.team.partOf!.blockers ? (await readMatters(deps, reader, teamId, link.team, 'items')).find(m => m.id === itemId) : undefined;
  if (!matter || (matter.value.kind !== 'blocker' && matter.value.kind !== 'risk')) throw new ProposalRefusal(404, 'NOT_FOUND', 'The team shows no blocker or risk with that id.');

  const id = takenRecordId(teamId, itemId);
  const own = await readMatter(deps, reader, unitId, unit, 'items', id);
  if (own.stored && !own.shown) throw unreadable('The unit has this one already');
  const before = own.shown;
  const held = str(before?.value.owner);
  if (!before && matter.value.status === 'done') throw new ProposalRefusal(409, 'ALREADY_DONE', 'The team has marked this one done.');
  const named = oneLine(input.who, INPUT_LIMITS.id);
  const who = named ? localAccountOf(named) ?? named : held || caller.owner;
  if (who !== held && (await storage.getMembership(unitId, who))?.status !== 'active') throw new ProposalRefusal(400, 'NOT_A_MEMBER', 'who is a member of the unit.');
  const answer = str(input.answer).trim().slice(0, 2000);
  // An answer may come from any lead of the unit; another person than the one who has it is a new taking.
  if (held && held !== who && held !== caller.owner) throw new ProposalRefusal(409, 'TAKEN', `${held} has this already. They can hand it on.`);
  if (held && held === who && !answer) return { team: teamDisplayName(link.team, null, link.teamOrg.name), title: str(matter.value.title), who, answer: str(before!.value.answer), record: id };

  const note = str(input.note).trim().slice(0, 2000) || str(before?.value.notes) || str(matter.value.notes);
  const teamName = teamDisplayName(link.team, unit.language, link.teamOrg.name);
  await keepLabel(deps, { orgId: teamId, ws: link.team.workspaces.shared, ns: 'shared.items', id: itemId }, { orgId: unitId, ws: unit.workspaces.shared, ns: 'shared.items', id });
  await write(deps, caller, unitId, unit.workspaces.shared, { space: 'item', id, value: {
    id, title: str(matter.value.title), kind: matter.value.kind, owner: who, ...(note ? { notes: note } : {}),
    from: { organism_id: teamId, team: teamName, item_id: itemId },
    ...(answer || str(before?.value.answer) ? { answer: answer || str(before?.value.answer) } : {}),
    status: answer ? 'done' : str(before?.value.status) || 'open',
  } }, 'team.blocker');
  // Two leads who took it at the same moment: the record names one of them, and the other hears it here.
  const now = str((await readMatter(deps, reader, unitId, unit, 'items', id)).stored?.value.owner);
  if (now && now !== who) throw new ProposalRefusal(409, 'TAKEN', `${now} took this at the same moment.`);
  emitChange('organisms');

  // To whoever has the matter in the team; to the leads when it names nobody who is in the team.
  const owner = str(matter.value.owner);
  const inTeam = !!owner && (await storage.getMembership(teamId, owner))?.status === 'active';
  const key = answer ? 'team_blocker_answered' : 'team_blocker_taken';
  const title = str(matter.value.title);
  // An AI of theirs reads the notice: the title follows the team's own record, and the answer the unit's place too.
  const answerOpen = await everyAiMayRead(storage, config, unitId, unit.workspaces.shared);
  for (const to of inTeam ? [`${owner}@${config.nodeId}`] : leadsOf(link.teamOrg, config)) {
    if (to === caller.ownerGhii) continue;
    const names = !!matter.rec && (await nameableTo(deps, localAccountOf(to) ?? to, [matter.rec])).length > 0;
    const words = { title: names ? title : HIDDEN, answer: !answer || (names && answerOpen) ? answer : HIDDEN };
    await notify(storage, to, {
      type: key, link: teamUnitPath(teamId), existingAccountOnly: true, wordsBy: caller.ownerGhii,
      title: answer ? `Answered: ${words.title}` : `${who} takes forward: ${words.title}`,
      body: answer ? `${unitName}: ${words.answer}` : `The unit ${unitName} has it. You see the answer on your team's page.`,
      i18n: { key, vars: { who, ...words }, orgVars: { org: teamId, unit: unitId } },
    });
  }
  return { team: teamName, title, who, answer, record: id };
}

/** The unit's lead marks one of the unit's decisions for its teams, or takes the mark away. */
export async function markForTeams(deps: Deps, caller: CallerContext, unitId: string, input: { decision: unknown; on: boolean }): Promise<{ decision: string; on: boolean; teams: number }> {
  const { storage, config } = deps;
  const { team: unit } = await requireLead(deps, caller, unitId);
  const id = oneLine(input.decision, INPUT_LIMITS.id);
  const decision = (await readMatters(deps, readerFor(deps, caller.auth), unitId, unit, 'decisions')).find(d => d.id === id);
  if (input.on && (!decision || ['withdrawn', 'not_adopted'].includes(str(decision.value.status)))) {
    throw new ProposalRefusal(404, 'NOT_FOUND', 'No decision with that id is in force in the unit.');
  }
  let added = false;
  const written = await updateTeamRecord(storage, config, unitId, u => {
    const marks = u.forTeams ?? [];
    added = input.on && !marks.some(m => m.id === id);
    if (added && marks.length >= MAX_FOR_TEAMS) throw new ProposalRefusal(409, 'TOO_MANY_DECISIONS', `${MAX_FOR_TEAMS} decisions can wait for the teams. Take the mark off the settled ones first.`);
    u.forTeams = input.on ? (added ? [...marks, { id, by: caller.owner, at: new Date().toISOString() }] : marks) : marks.filter(m => m.id !== id);
  });
  if (!written) throw new ProposalRefusal(409, 'VERSION_CONFLICT', 'The team changed at the same moment. Try again.');
  emitChange('organisms');
  const active = (written.parts ?? []).filter(p => p.state === 'active');
  let teams = 0;
  for (const part of active) {
    const link = await activeLink(storage, part.organism_id, unitId);
    if (!link) continue;
    teams++;
    if (!added) continue;
    for (const to of leadsOf(link.teamOrg, config)) {
      if (to === caller.ownerGhii) continue;
      // The title only to a lead who may read the decision, as their team's page shows it (unit-view.ts).
      const named = decision!.rec && (await nameableTo(deps, localAccountOf(to) ?? to, [decision!.rec])).length > 0;
      const title = named ? str(decision!.value.title) || str(decision!.value.decision) : '';
      const key = title ? 'team_unit_decision' : 'team_unit_decision_unnamed';
      await notify(storage, to, {
        type: 'team_unit_decision', link: teamUnitPath(part.organism_id), existingAccountOnly: true, wordsBy: caller.ownerGhii,
        title: title ? `A decision for your team: ${title}` : 'A decision for your team waits for your answer', body: 'Adopt it in your team, or say why not.',
        i18n: { key, vars: title ? { title } : {}, orgVars: { org: part.organism_id, unit: unitId } },
      });
    }
  }
  return { decision: id, on: input.on, teams };
}

/** How a team's own record of a no begins, in the team's working language. */
const NOT_ADOPTED: Record<TeamRecord['language'], string> = { fi: 'Ei oteta käyttöön', en: 'Not adopted', es: 'No se adopta' };

/** The team's lead answers a decision of the unit: adopt it, or say why not. The latest answer counts. */
export async function answerDecision(deps: Deps, caller: CallerContext, orgId: string, input: { decision: unknown; adopt: boolean; reason?: unknown }): Promise<{ team: string; title: string; state: 'adopted' | 'not_adopted'; record: string }> {
  const { storage } = deps;
  const { team, name } = await requireLead(deps, caller, orgId);
  const unitId = team.partOf?.organism_id;
  const link = unitId ? await activeLink(storage, orgId, unitId) : null;
  if (!unitId || !link) throw new ProposalRefusal(409, 'NO_UNIT', 'The team belongs to no unit.');
  const id = oneLine(input.decision, INPUT_LIMITS.id);
  const reader = readerFor(deps, caller.auth);
  const source = link.unit.forTeams?.some(m => m.id === id) ? (await readMatters(deps, reader, unitId, link.unit, 'decisions')).find(d => d.id === id) : undefined;
  if (!source) throw new ProposalRefusal(404, 'NOT_FOUND', 'The unit has no decision with that id for its teams.');
  const reason = str(input.reason).trim().slice(0, 1000);
  if (!input.adopt && !reason) throw new ProposalRefusal(400, 'INVALID_INPUT', 'A no needs its reason: the unit\'s lead reads it.');
  const title = str(source.value.title) || str(source.value.decision);
  const state = input.adopt ? 'adopted' as const : 'not_adopted' as const;
  const own = await readMatters(deps, reader, orgId, team, 'decisions');
  const answered = decisionAnswer(own, unitId, id, link.teamOrg, link.team);
  const base = answerRecordId(unitId, id, input.adopt);
  const earlier = await readMatter(deps, reader, orgId, team, 'decisions', base);
  if (earlier.stored && !earlier.shown) throw unreadable('The team has answered this one already');
  if (answered.state === state && answered.reason === (input.adopt ? '' : reason)) return { team: name, title, state, record: base };
  // Decisions are only added to: an answer that changes is a new record beside the earlier one. Its id comes
  // from who answers what, so an agent's call goes on after its approval.
  const place = `organism.${orgId}.w.${team.workspaces.decisions}.shared.decisions.`;
  const record = !own.some(d => d.id === base) ? base : await freeId([caller.principal, base, reason, title, source.value.decision, source.value.why],
    d => `${base.slice(0, 105)}-${d.slice(0, 14)}`, r => recordStored(storage, `${place}${r}`));
  const now = new Date().toISOString();
  const from = { organism_id: unitId, team: teamDisplayName(link.unit, team.language, link.unitOrg.name), decision_id: id };
  await keepLabel(deps, { orgId: unitId, ws: link.unit.workspaces.decisions, ns: 'shared.decisions', id }, { orgId, ws: team.workspaces.decisions, ns: 'shared.decisions', id: record });
  const value: Record<string, unknown> = input.adopt
    ? { id: record, title, decision: str(source.value.decision) || title, ...(str(source.value.why) ? { why: str(source.value.why) } : {}), date: now.slice(0, 10), from, by: caller.owner, shared_by: caller.owner, shared_at: now }
    : { id: record, title: `${NOT_ADOPTED[team.language]}: ${title}`, decision: `${NOT_ADOPTED[team.language]}: ${title}`, why: reason, date: now.slice(0, 10), from, by: caller.owner, status: 'not_adopted' };
  await write(deps, caller, orgId, team.workspaces.decisions, { space: 'decision', id: record, value }, 'team.unit-decision');
  // The team record says which record is the answer, so it stands when this lead no longer leads the team.
  // When it could not be written, the record's own writer says it as long as they do.
  await updateTeamRecord(storage, deps.config, orgId, t => {
    t.unitAnswers = [...(t.unitAnswers ?? []).filter(a => a.unit !== unitId || a.decision !== id),
      { unit: unitId, decision: id, adopt: input.adopt, at: now, record, words: answerWords(value) }].slice(-MAX_UNIT_ANSWERS);
  });
  emitChange('organisms');
  return { team: name, title, state, record };
}
