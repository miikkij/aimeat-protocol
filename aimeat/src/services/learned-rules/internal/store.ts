/**
 * @file src/services/learned-rules/internal/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a person's learned rules are kept, and who may work on them. Each rule is one
 *   record in the account's service namespace (services/service-records.ts), which no memory route
 *   writes: a rule in force is an instruction to every AI the person uses, so an AI that may write the
 *   person's memory must not be able to write one as approved.
 *
 *   TWO WORDS. rules:write reads the rules, proposes one and records how one worked. rules:approve puts
 *   a rule in force, changes one, confirms one and removes one; it is outside every wildcard. A person
 *   in person needs neither.
 *
 *   ONE RULE, ONE RECORD. The id is made from the words, so two AIs that propose the same sentence at
 *   the same moment make one proposal, and a no the person gave is found when it is proposed again.
 * @structure mayWrite · mayApprove · byOf · ruleIdOf · ruleWithWords · ruleIdFor · getRule · listRules · proposeRecord · changeRule ·
 *   removeRule
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { CallerContext } from '../../caller-context.js';
import { serviceRecords } from '../../service-records.js';
import { RULES_APPROVE_SCOPE, RULES_WRITE_SCOPE } from '../../../utils/scope-coverage.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { emitChange } from '../../event-bus.js';
import {
  RuleRefusal, isRuleId, DECLINED_TTL_HOURS, PROPOSED_TTL_HOURS, type LearnedRule, type RuleBy,
} from '../types.js';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const rules = (storage: Storage) => serviceRecords<LearnedRule>(storage, 'learned-rules.rule.', {
  parse: v => (isObject(v) && typeof v.text === 'string' && Array.isArray(v.cases) && Array.isArray(v.checks) ? v as unknown as LearnedRule : null),
});

const notFound = () => new RuleRefusal(404, 'NOT_FOUND', 'There is no such rule.');

/** An account of this node, in person or through something holding the word. */
export function mayWrite(caller: CallerContext): void {
  if (caller.anonymous || caller.visitor) throw new RuleRefusal(403, 'ACCOUNT_REQUIRED', 'Rules belong to an account on this node.');
  // An ecosystem app is somebody else's service: it neither hears nor writes what the person's own AIs follow (index-line.ts).
  if (caller.kind === 'ecosystem') throw new RuleRefusal(403, 'NOT_FOR_ECOSYSTEM_APPS', 'These rules are for the person\'s own AIs.');
  if (!caller.has(RULES_WRITE_SCOPE)) throw new RuleRefusal(403, 'SCOPE_DENIED', `Working on the owner's rules needs the permission ${RULES_WRITE_SCOPE}.`);
}

/** A rule in force tells every AI of the person what to do, so putting one there has a word of its own. */
export function mayApprove(caller: CallerContext): void {
  mayWrite(caller);
  if (!caller.has(RULES_APPROVE_SCOPE)) throw new RuleRefusal(403, 'SCOPE_DENIED', `Approving, changing or removing a rule in the owner's name needs the permission ${RULES_APPROVE_SCOPE}.`);
}

export const byOf = (caller: CallerContext, at: string): RuleBy =>
  ({ via: caller.principal, name: caller.inPerson ? '' : parseGaiiLoose(caller.principal).agent, ai: !caller.inPerson, at });

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The id of a rule with these words: the same sentence for the same occasion is the same rule. `again` gives the same words another id. */
export function ruleIdOf(text: string, when: string, again = 0): string {
  const digest = createHash('sha256').update(`${plain(when)}\n${plain(text)}${again ? `\n${again}` : ''}`).digest();
  return `lr_${[...digest.subarray(0, 16)].map(b => BASE32[b % 32]).join('')}`;
}
/** The rule that has these words today, whatever its id: a rule keeps its id when its words are changed. */
export const ruleWithWords = (all: LearnedRule[], text: string, when: string): LearnedRule | undefined =>
  all.find(r => ruleIdOf(r.text, r.when) === ruleIdOf(text, when));
/** Where a rule with these words is kept: with the rule that has them, or under the first id no other rule holds. */
export function ruleIdFor(all: LearnedRule[], text: string, when: string): string {
  const twin = ruleWithWords(all, text, when);
  if (twin) return twin.id;
  let again = 0;
  while (all.some(r => r.id === ruleIdOf(text, when, again))) again++;
  return ruleIdOf(text, when, again);
}

/** A record's hours are counted from its creation (storage), so its age is added to the time it is kept. A rule in force has no end. */
const ttlOf = (r: LearnedRule): number | null => (r.state === 'approved' ? null
  : Math.ceil(Math.max(0, Date.now() - Date.parse(r.created_at)) / 3_600_000) + (r.state === 'declined' ? DECLINED_TTL_HOURS : PROPOSED_TTL_HOURS));

export async function getRule(storage: Storage, ghii: string, id: string): Promise<LearnedRule> {
  const r = isRuleId(id) ? await rules(storage).get(ghii, id) : null;
  if (!r) throw notFound();
  return r;
}

/** Every rule of the account, the newest change first. */
export async function listRules(storage: Storage, ghii: string): Promise<LearnedRule[]> {
  return (await rules(storage).list(ghii)).map(r => r.value).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** Write a new rule. `over` decides what happens when there is a rule with this id: it refuses, or answers what it becomes. */
export async function proposeRecord(storage: Storage, ghii: string, fresh: LearnedRule, over: (live: LearnedRule) => LearnedRule): Promise<LearnedRule> {
  const opts = { ttlHours: ttlOf(fresh) };
  const made = await rules(storage).update(ghii, fresh.id, live => {
    const next = live ? over(live) : fresh;
    opts.ttlHours = ttlOf(next);
    return next;
  }, opts);
  emitChange('learned-rules', ghii);
  return made;
}

/**
 * Change the live rule in one conditional write. `change` edits the copy it is given and may run again
 * on a newer value, so it reads nothing but its arguments; a refusal it throws writes nothing.
 */
export async function changeRule(storage: Storage, ghii: string, id: string, change: (r: LearnedRule, at: string) => void): Promise<LearnedRule> {
  if (!isRuleId(id)) throw notFound();
  const opts: { ttlHours: number | null } = { ttlHours: null };
  const next = await rules(storage).update(ghii, id, live => {
    if (!live) throw notFound();
    const r = structuredClone(live);
    const at = new Date().toISOString();
    change(r, at);
    r.updated_at = at;
    opts.ttlHours = ttlOf(r);
    return r;
  }, opts);
  emitChange('learned-rules', ghii);
  return next;
}

/** True when there was one. */
export async function removeRule(storage: Storage, ghii: string, id: string): Promise<boolean> {
  const gone = isRuleId(id) && await rules(storage).delete(ghii, id);
  if (gone) emitChange('learned-rules', ghii);
  return gone;
}
