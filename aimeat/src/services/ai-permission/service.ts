/**
 * @file src/services/ai-permission/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission to use AI on an organism's material, read and written: what holds for the
 *   organism and for each of its workspaces, who may change it, and what its use has been.
 *
 *   WHO CHANGES IT. Whoever manages the organism (its creator and admins), themselves or through their
 *   agent. Every other manager is told of each change, and so is the person whose agent made it.
 *
 *   WHO READS IT. Every active member, their AI included: an AI that is kept out of the material still
 *   learns why and whom to ask. The log of use is for the managers, by AI program and never by person.
 * @structure AiPermissionView · readPermission · setPermission · clearPermission · permissionPath · PERMISSION_LIMITS
 * @usage const view = await readPermission(deps, caller, orgId);
 * @version-history
 *   v1.1.0 — 2026-12-28 — The use is counted over every row of the 90 days, in the database, and `use_more` says
 *     when there are more lines than the answer holds (security review portion 88).
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { OrganismRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { decideWorkspaceRead, managesByMembership } from '../access-guard.js';
import { programApproved } from '../ai-tools-inventory/approved-clients.js';
import { programIdOf } from '../ai-tools-inventory/program-id.js';
import { APPROVED_RESULT_LABEL, listClassificationAuditMerged, sumClassificationAuditMerged } from '../classification/audit.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { agentBarred } from '../place/agent-access.js';
import { organismOwners } from '../place/owners.js';
import { listWorkspaces } from '../place/workspace-list.js';
import { parseDay } from '../team-record/day.js';
import { ProposalRefusal } from '../team-record/proposal-refusal.js';
import { LOG_KEY, PERMISSION_LABEL, programOfAgent } from '../classification/permission-gate.js';
import { AI_ALLOW, changeAiPermission, namesProgram, readAiPermission, ruleAt, type AiAllow, type AiPermissionChange, type AiPermissionRule, type LiveRule } from '../ai-permission-record/record.js';

type Deps = { storage: Storage; config: AimeatConfig };

export const MAX_PROGRAMS = 20;
const LOG_DAYS = 90;
/** The most lines of use in one answer: one AI in one place is one line. */
const MAX_USE = 1000;
const MAX_RESULTS = 50;
/** Members whose AI programs are offered as choices. */
const MEMBERS_READ = 500;

/** What nobody should read into the permission; the page and the tool say both. */
export const PERMISSION_LIMITS = [
  'An AI program says its own name. The server cannot prove it, so this keeps ordinary use to the permission and does not stop somebody who sets out to get around it.',
  'The server does not know in which country a program handles the material, and it does not see what a person copies out of it by hand.',
] as const;

export const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const permissionPath = (orgId: string) => `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}#ai-permission`;

export interface RuleView {
  /** What holds today: an ended permission is `none`. */
  allow: AiAllow;
  /** What was written down, when it differs from what holds. */
  written?: AiAllow;
  programs: string[]; given_by: string; until: string | null; ended: boolean; note: string; by: string; agent?: string; at: string;
}
export interface ProgramUse { ai: string; ws: string | null; read: number; used: number; refused: number; last: string }
export interface ApprovedResult { ai: string; ws: string | null; what: string; by: string; at: string }

export interface AiPermissionView {
  organism_id: string; name: string; you_manage: boolean;
  /** For the whole organism, or null when nothing is written down: then the permission limits nothing. */
  rule: RuleView | null;
  /** The workspaces the caller may read. `rule` is the workspace's own; without one the organism's holds. */
  workspaces: { ws: string; name: string; rule: RuleView | null }[];
  /** For an AI: the program the node takes it for, and what it may read. */
  your_ai?: { program: string | null; organism: boolean; workspaces: Record<string, boolean> };
  /** Whom to ask for a change. */
  ask: string[];
  limits: readonly string[];
  /** For a manager: the AI programs the members use, with how many use each. */
  programs?: { id: string; people: number }[];
  /** For a manager: what the AIs did with the material in the last 90 days, by program. */
  use?: ProgramUse[];
  /** Set when `use` holds only the newest 1000 of its lines. */
  use_more?: true;
  /** For a manager: what an AI wrote and a person approved. */
  results?: ApprovedResult[];
  history?: { at: string; by: string; ws: string | null; rule: Pick<AiPermissionRule, 'allow' | 'programs' | 'given_by' | 'until'> | null }[];
  url: string;
}

/** The organism when the caller is an active member; to anybody else it does not exist here. */
async function memberOf(deps: Deps, caller: CallerContext, orgId: string): Promise<{ organism: OrganismRecord; manages: boolean }> {
  if (!caller.owner || caller.visitor || caller.anonymous) throw new ProposalRefusal(403, 'FORBIDDEN', 'This belongs to the members of the organism, with an account of this node.');
  const membership = await deps.storage.getMembership(orgId, caller.owner);
  const organism = membership?.status === 'active' ? await deps.storage.getOrganism(orgId) : null;
  if (!organism || organism.archived || agentBarred(organism, caller.principal)) throw new ProposalRefusal(404, 'NOT_FOUND', 'No organism with that id that you are in.');
  return { organism, manages: managesByMembership(membership) };
}

function viewOf(live: LiveRule | null): RuleView | null {
  if (!live) return null;
  const { rule, allow, ended } = live;
  return {
    allow, ...(allow === rule.allow ? {} : { written: rule.allow }), programs: rule.programs, given_by: rule.given_by, until: rule.until, ended,
    note: rule.note, by: rule.by, ...(rule.agent ? { agent: rule.agent } : {}), at: rule.at,
  };
}

/**
 * What the log says, by AI and place. The counts are added up in the database, over every row of the
 * days, because an organism in daily use writes more rows in them than one read of the log holds.
 */
async function useOf(storage: Storage, orgId: string, now: number): Promise<{ use: ProgramUse[]; use_more?: true; results: ApprovedResult[] }> {
  const rows = { scope: `organism:${orgId}`, keyPrefix: LOG_KEY, since: new Date(now - LOG_DAYS * 86_400_000).toISOString() };
  const wsOf = (r: { key: string }) => { const ws = r.key.slice(LOG_KEY.length).split('/')[0]; return ws === '*' ? null : ws!; };
  const { sums, more } = await sumClassificationAuditMerged(storage, { ...rows, labelPrefix: PERMISSION_LABEL, limit: MAX_USE });
  // Only an approved result has the action `changed` under these keys, so the newest of them are found
  // however many reads came after.
  const results = (await listClassificationAuditMerged(storage, { ...rows, action: 'changed', limit: MAX_RESULTS }))
    .filter(r => r.label === APPROVED_RESULT_LABEL);
  return {
    use: sums.map(s => ({ ai: s.reader, ws: wsOf(s), read: s.shown, used: s.used, refused: s.refused, last: s.lastAt })),
    ...(more ? { use_more: true as const } : {}),
    results: results.map(r => ({ ai: r.reader, ws: wsOf(r), what: r.purpose ?? '', by: r.ownerGaii ?? '', at: r.lastAt })),
  };
}

/** The AI programs the active members connect with. How many people, never who. */
async function programsOf(storage: Storage, orgId: string): Promise<{ id: string; people: number }[]> {
  const members = (await storage.listMembers(orgId, { status: 'active' })).slice(0, MEMBERS_READ).map(m => m.ghii);
  const counts = new Map<string, number>();
  for (const agents of Object.values(await storage.getAgentsByOwners(members))) {
    for (const id of new Set(agents.map(programOfAgent).filter(Boolean))) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].map(([id, people]) => ({ id, people })).sort((a, b) => b.people - a.people || a.id.localeCompare(b.id)).slice(0, 40);
}

async function readableWorkspaces(deps: Deps, caller: CallerContext, organism: OrganismRecord): Promise<{ ws: string; name: string }[]> {
  const all = (await listWorkspaces(deps.storage, organism.id)).filter(w => !w.archived);
  const may = await Promise.all(all.map(w => decideWorkspaceRead(deps.storage, deps.config, organism, caller.principal, caller.owner, caller.ownerGhii, w.id)));
  return all.filter((_, i) => may[i]!.canRead).map(w => ({ ws: w.id, name: w.name || w.id }));
}

export async function readPermission(deps: Deps, caller: CallerContext, orgId: string, now = Date.now()): Promise<AiPermissionView> {
  const { storage, config } = deps;
  const { organism, manages } = await memberOf(deps, caller, orgId);
  const record = await readAiPermission(storage, orgId);
  const places = await readableWorkspaces(deps, caller, organism);
  const own = (ws: string) => { const live = ruleAt(record, ws, now); return live?.from === 'workspace' ? live : null; };
  const view: AiPermissionView = {
    organism_id: orgId, name: organism.name, you_manage: manages, rule: viewOf(ruleAt(record, null, now)),
    workspaces: places.map(p => ({ ...p, rule: viewOf(own(p.ws)) })),
    ask: organismOwners(organism), limits: PERMISSION_LIMITS, url: `${config.baseUrl.replace(/\/$/, '')}${permissionPath(orgId)}`,
  };
  if (caller.reader === 'ai') {
    const agent = await storage.getAgent(caller.principal);
    const program = programOfAgent(agent);
    const local = agent?.runtimeSource?.llm === 'local';
    const reads = (live: LiveRule | null): boolean => !live || (live.allow !== 'none'
      && (local || (live.allow === 'named' ? namesProgram(live.rule.programs, program) : live.allow === 'approved' && programApproved(config, { name: program }))));
    view.your_ai = { program: program || null, organism: reads(ruleAt(record, null, now)), workspaces: Object.fromEntries(places.map(p => [p.ws, reads(ruleAt(record, p.ws, now))])) };
  }
  if (manages) {
    const [programs, log] = await Promise.all([programsOf(storage, orgId), useOf(storage, orgId, now)]);
    Object.assign(view, { programs, ...log, history: record.history.map(({ at, by, ws, rule }) => ({ at, by, ws, rule })) });
  }
  return view;
}

export interface PermissionInput { ws?: unknown; allow?: unknown; programs?: unknown; given_by?: unknown; until?: unknown; note?: unknown }

async function managerOf(deps: Deps, caller: CallerContext, orgId: string, wsRaw: unknown): Promise<{ organism: OrganismRecord; ws: string | null; place: string }> {
  const { organism, manages } = await memberOf(deps, caller, orgId);
  if (!manages) throw new ProposalRefusal(403, 'MANAGERS_ONLY', `Somebody who manages ${organism.name} writes the permission down: ${organismOwners(organism).join(', ')}.`);
  const ws = oneLine(wsRaw, 200) || null;
  if (!ws) return { organism, ws: null, place: organism.name };
  const found = (await listWorkspaces(deps.storage, orgId)).find(w => w.id === ws);
  if (!found) throw new ProposalRefusal(404, 'NOT_FOUND', 'The organism has no workspace with that id.');
  return { organism, ws, place: `${organism.name} / ${found.name || ws}` };
}

/** Every manager but the one who did it in person hears of the change. */
async function tellManagers(deps: Deps, caller: CallerContext, organism: OrganismRecord, key: string, vars: Record<string, string>, title: string, body: string): Promise<void> {
  const { storage, config } = deps;
  for (const m of await storage.listMembers(organism.id, { status: 'active' })) {
    if (!managesByMembership(m) || (caller.inPerson && m.ghii === caller.owner)) continue;
    await notify(storage, `${m.ghii}@${config.nodeId}`, { type: key, title, body, link: permissionPath(organism.id), i18n: { key, vars }, existingAccountOnly: true });
  }
}

export const saidBy = (caller: CallerContext) => ({ by: caller.owner, ...(caller.principal === caller.ownerGhii ? {} : { agent: caller.principal }) });

/** The notice of a rule that was written down for `place`. */
export async function tellOfRule(deps: Deps, caller: CallerContext, organism: OrganismRecord, place: string, rule: AiPermissionRule): Promise<void> {
  await tellManagers(deps, caller, organism, `ai_permission_${rule.allow}`, { place, programs: rule.programs.join(', ') || '-', given_by: rule.given_by || caller.owner, by: caller.owner },
    `${place}: the permission to use AI changed`, `${caller.owner} wrote it down${rule.given_by ? `; it was given by ${rule.given_by}` : ''}.`);
}

/** The entry of the record's history for a rule that was set. */
export const ruleSet = (ws: string | null, rule: AiPermissionRule): AiPermissionChange => ({
  at: rule.at, by: rule.by, ...(rule.agent ? { agent: rule.agent } : {}), ws, rule: { allow: rule.allow, programs: rule.programs, given_by: rule.given_by, until: rule.until },
});

export async function setPermission(deps: Deps, caller: CallerContext, orgId: string, input: PermissionInput, now = Date.now()): Promise<AiPermissionView> {
  const { organism, ws, place } = await managerOf(deps, caller, orgId, input.ws);
  const allow = AI_ALLOW.find(a => a === input.allow);
  if (!allow) throw new ProposalRefusal(400, 'INVALID_INPUT', `allow is one of: ${AI_ALLOW.join(', ')}.`);
  const programs = [...new Set((Array.isArray(input.programs) ? input.programs : []).map(programIdOf).filter(Boolean))];
  if (allow === 'named' && (!programs.length || programs.length > MAX_PROGRAMS)) throw new ProposalRefusal(400, 'INVALID_INPUT', `allow "named" needs programs: 1 to ${MAX_PROGRAMS} names of AI programs, for example ["claude", "copilot"].`);
  const givenBy = oneLine(input.given_by, 200);
  if (!givenBy && allow !== 'none') throw new ProposalRefusal(400, 'INVALID_INPUT', 'given_by names who gave the permission: the person and their organisation. Ask your person when you do not know it.');
  const until = input.until === null || input.until === undefined || input.until === '' ? null : parseDay(input.until);
  if (input.until && !until) throw new ProposalRefusal(400, 'INVALID_INPUT', 'until is a day as YYYY-MM-DD, or left out when the permission has no end.');
  if (until && until < new Date(now).toISOString().slice(0, 10)) throw new ProposalRefusal(400, 'INVALID_INPUT', 'until is a day that has passed already.');
  const at = new Date(now).toISOString();
  const rule: AiPermissionRule = { allow, programs: allow === 'named' ? programs : [], given_by: givenBy, until: allow === 'none' ? null : until, note: oneLine(input.note, 500), ...saidBy(caller), at };
  await changeAiPermission(deps.storage, orgId, live => {
    if (ws) live.workspaces[ws] = rule; else live.organism = rule;
    return [ruleSet(ws, rule)];
  });
  emitChange('organisms');
  await tellOfRule(deps, caller, organism, place, rule);
  return readPermission(deps, caller, orgId, now);
}

/** Take the rule of one place away: the organism's rule holds in a workspace again, and nothing holds in the organism. */
export async function clearPermission(deps: Deps, caller: CallerContext, orgId: string, input: Pick<PermissionInput, 'ws'>, now = Date.now()): Promise<AiPermissionView> {
  const { organism, ws, place } = await managerOf(deps, caller, orgId, input.ws);
  let gone = false;
  await changeAiPermission(deps.storage, orgId, live => {
    gone = ws ? Object.hasOwn(live.workspaces, ws) : !!live.organism;
    if (!gone) return null;
    if (ws) delete live.workspaces[ws]; else live.organism = null;
    return [{ at: new Date(now).toISOString(), ...saidBy(caller), ws, rule: null }];
  });
  if (gone) {
    emitChange('organisms');
    await tellManagers(deps, caller, organism, 'ai_permission_cleared', { place, by: caller.owner }, `${place}: the permission to use AI was taken away`, `${caller.owner} did it. This place has no permission of its own now.`);
  }
  return readPermission(deps, caller, orgId, now);
}
