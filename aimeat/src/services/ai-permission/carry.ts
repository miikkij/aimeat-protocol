/**
 * @file src/services/ai-permission/carry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission to use AI on an organism's material, in a copy of that material: a
 *   workspace or a whole organism that is exported and imported.
 *
 *   The export holds the rule that held for the workspace: its own, or the organism's when it had none.
 *
 *   AT THE IMPORT it is written down for the new workspace when the importer manages the organism there, or
 *   when it is the organism the export was made of, where the material has the rule already. An archive is a
 *   file anybody may have written, so a carried rule never allows more than the organism's own rule does: of
 *   two rules the part that both allow is kept, to the earlier day, and nothing is written when that part is
 *   the organism's own rule. Where the importer may not set a rule, the answer says what the rule was and
 *   whom to ask. The managers are told of a rule that was written down, as of any other.
 *
 *   In an organism's bundle the importer makes the organism, so its rule and each workspace's own come back
 *   as they were, a workspace that allows more than the others included.
 * @structure CarriedPermission · permissionToCarry · ToldPermission · Carried · carryPermission · tellOfCarried
 * @usage
 *   const carried = await carryPermission(deps, () => caller, { orgId, ws, name, sameOrganism }, data.aiPermission);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88).
 */
import type { OrganismRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { managesByMembership } from '../access-guard.js';
import { programIdOf } from '../ai-tools-inventory/program-id.js';
import { emitChange } from '../event-bus.js';
import { organismOwners } from '../place/owners.js';
import { parseDay } from '../team-record/day.js';
import { AI_ALLOW, changeAiPermission, hasEnded, readAiPermission, ruleAt, type AiAllow, type AiPermissionRule, type LiveRule, type PermissionPlace } from '../ai-permission-record/record.js';
import { inBoth } from './in-short.js';
import { MAX_PROGRAMS, oneLine, ruleSet, saidBy, tellOfRule } from './service.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The rule as an archive holds it. */
export interface CarriedPermission {
  allow: AiAllow; programs: string[]; given_by: string; until: string | null; note: string;
  /** Whether the workspace had it of its own, or the organism's held there. */
  from: PermissionPlace;
}

/**
 * The rule an export takes along for a workspace, or for the whole organism with `ws` null. Null when
 * nothing is written down, and for an account that is not an active member, who is not shown the rule.
 */
export async function permissionToCarry(storage: Storage, orgId: string, ws: string | null, account: string | null): Promise<CarriedPermission | null> {
  const live = ruleAt(await readAiPermission(storage, orgId), ws);
  if (!live || !account || (await storage.getMembership(orgId, account))?.status !== 'active') return null;
  const { allow, programs, given_by, until, note } = live.rule;
  return { allow, programs, given_by, until, note, from: live.from };
}

/** The archive's words as a rule. What cannot be read allows no AI. Null when the archive names none. */
function readCarried(raw: unknown): CarriedPermission | null {
  if (raw === undefined || raw === null) return null;
  const r = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const programs = [...new Set((Array.isArray(r.programs) ? r.programs : []).map(programIdOf).filter(Boolean))].slice(0, MAX_PROGRAMS);
  const until = r.until === null || r.until === undefined ? null : parseDay(r.until);
  const allow = AI_ALLOW.find(a => a === r.allow);
  const read = allow && (allow !== 'named' || programs.length) && (until || r.until === null || r.until === undefined);
  return {
    allow: read ? allow : 'none', programs: read && allow === 'named' ? programs : [], until: read && allow !== 'none' ? until : null,
    given_by: oneLine(r.given_by, 200), note: oneLine(r.note, 500), from: r.from === 'workspace' ? 'workspace' : 'organism',
  };
}

type Limits = Pick<AiPermissionRule, 'allow' | 'programs' | 'until'>;
const sameLimits = (a: Limits, b: Limits): boolean =>
  a.allow === b.allow && a.until === b.until && a.programs.length === b.programs.length && a.programs.every(p => b.programs.includes(p));

/** What both the carried rule and the organism's allow, or null when that is the organism's rule as it is. */
function withinPlace(config: AimeatConfig, c: CarriedPermission, place: LiveRule | null): CarriedPermission | null {
  if (!place) return c;
  if (place.allow === 'none') return null;
  if (c.allow === 'none' || hasEnded(c)) return c;
  const p = place.rule;
  const until = [c.until, p.until].filter((d): d is string => !!d).sort()[0] ?? null;
  let both: Limits = { allow: 'approved', programs: [], until };
  if (c.allow === 'local' || p.allow === 'local') both = { allow: 'local', programs: [], until };
  else if (c.allow === 'named' || p.allow === 'named') {
    // Null: the operator keeps no list, and then every program counts as approved (approved-clients.ts).
    const approved = config.approvedClients ? (config.approvedClientList ?? []).map(programIdOf).filter(Boolean) : null;
    const [a, b] = [c, p].map(r => (r.allow === 'named' ? r.programs : approved));
    const programs = a && b ? inBoth(a, b).slice(0, MAX_PROGRAMS) : (a ?? b ?? []);
    both = programs.length ? { allow: 'named', programs, until } : { allow: 'none', programs: [], until: null };
  }
  return sameLimits(both, p) ? null : { ...c, ...both };
}

/** A rule in words, for the answer of an import. */
function inWords(r: Limits & { given_by: string }): string {
  const giver = r.given_by ? ` (given by ${r.given_by})` : '';
  if (hasEnded(r)) return `the permission ended on ${r.until}${giver}, so no AI may use it`;
  const until = r.until ? ` until ${r.until}` : '';
  switch (r.allow) {
    case 'none': return `no AI may use it${giver}`;
    case 'local': return `only an AI model on the server's own machine may use it${until}${giver}`;
    case 'named': return `only these AI programs may use it${until}${giver}: ${r.programs.join(', ')}`;
    case 'approved': return `only the AI programs the server's operator approved may use it${until}${giver}`;
  }
}

/** A rule in an import's answer, for a page that words it in the reader's language. */
export interface ToldRule extends Limits { given_by: string; ended: boolean }
const toldRule = (r: Limits & { given_by: string }): ToldRule =>
  ({ allow: r.allow, programs: r.programs, given_by: r.given_by, until: r.until, ended: hasEnded(r) });

/** The same as `said`, as data. */
export interface ToldPermission {
  /** Written down as it was · written down, allowing less than the archive · the organism's own holds
   *  instead · not written down, because the importer does not manage the organism. */
  state: 'set' | 'narrowed' | 'place_holds' | 'not_set';
  /** What was written down, or what the archive says when nothing was. */
  rule: ToldRule;
  /** The organism's own rule, where it is what holds; null when nothing limits there. */
  here?: ToldRule | null;
  /** Who can write it down, when the importer may not. */
  ask?: string[];
}

export interface Carried {
  /** For the answer of the import: what became of the permission. Empty when there was none to speak of. */
  said: string[];
  /** Absent when `said` is empty. */
  told?: ToldPermission;
  /** The rule that was written down, for the notice to the managers. */
  rule: AiPermissionRule | null;
}

export interface CarryTo {
  orgId: string;
  /** The new workspace, or null for the organism's own rule. */
  ws: string | null;
  /** What the place is called in the answer. */
  name: string;
  /** The archive was exported from this same organism of this node. */
  sameOrganism?: boolean;
  /** The organism was made by this import from a bundle: every rule comes back as it was. */
  newOrganism?: boolean;
}

/**
 * Write the archive's rule down for the place, or say why not. Called before the content is written, so an
 * AI never reads it in between. `callerOf` is asked only when the archive names a rule.
 */
export async function carryPermission(deps: Deps, callerOf: () => CallerContext, to: CarryTo, raw: unknown): Promise<Carried> {
  const { storage, config } = deps;
  const carried = readCarried(raw);
  const organism = carried ? await storage.getOrganism(to.orgId) : null;
  if (!carried || !organism) return { said: [], rule: null };
  const caller = callerOf();
  const manages = !!caller.owner && !caller.visitor && managesByMembership(await storage.getMembership(to.orgId, caller.owner));
  const what = `The permission to use AI on "${to.name}"`;
  if (!manages && !to.sameOrganism) {
    const place = ruleAt(await readAiPermission(storage, to.orgId), null);
    return {
      said: [`${what} was not written down here, because you do not manage ${organism.name}. In the archive ${inWords(carried)}. `
        + `${place ? `Here the organism's own permission holds: ${inWords(place.rule)}` : 'Here nothing limits the AI of those who may read it'}. `
        + `Ask ${organismOwners(organism).join(', ')} to write the permission down.`],
      told: { state: 'not_set', rule: toldRule(carried), here: place && toldRule(place.rule), ask: organismOwners(organism) },
      rule: null,
    };
  }
  let rule: AiPermissionRule | null = null;
  let place: LiveRule | null = null;
  await changeAiPermission(storage, to.orgId, live => {
    place = to.ws === null ? null : ruleAt(live, null);
    const next = to.newOrganism ? (carried.from === 'organism' && place ? null : carried) : withinPlace(config, carried, place);
    rule = next && {
      allow: next.allow, programs: next.programs, given_by: next.given_by, until: next.until, note: next.note, ...saidBy(caller), at: new Date().toISOString(),
      // The managers are told now, so not once more by the hourly sweep (ending.ts).
      ...(next.until && hasEnded(next) ? { ended_told: next.until } : {}),
    };
    if (!rule) return null;
    if (to.ws === null) live.organism = rule; else live.workspaces[to.ws] = rule;
    return [ruleSet(to.ws, rule)];
  });
  const set = rule as AiPermissionRule | null;
  const holds = place as LiveRule | null;
  if (set) {
    emitChange('organisms');
    const less = !sameLimits(set, carried);
    const narrower = less ? ` That is less than in the archive, because the organism's own permission here allows less.` : '';
    return { said: [`${what} came along: ${inWords(set)}.${narrower}`], told: { state: less ? 'narrowed' : 'set', rule: toldRule(set) }, rule: set };
  }
  // The organism's own rule did the same in the place it came from: nothing to tell.
  if (carried.from === 'organism' || !holds) return { said: [], rule: null };
  return {
    said: [`"${to.name}" had a permission to use AI of its own: ${inWords(carried)}. The organism's own permission allows no more than that, so it holds here: ${inWords(holds.rule)}.`],
    told: { state: 'place_holds', rule: toldRule(carried), here: toldRule(holds.rule) },
    rule: null,
  };
}

/** The notice to the managers, sent when the place exists for them. */
export async function tellOfCarried(deps: Deps, caller: CallerContext, organism: OrganismRecord | null, name: string | null, rule: AiPermissionRule | null): Promise<void> {
  if (rule && organism) await tellOfRule(deps, caller, organism, name === null ? organism.name : `${organism.name} / ${name}`, rule);
}
