/**
 * @file src/services/learned-rules/actions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What can be done to a learned rule. Each function is one act; the REST routes
 *   (routes/learned-rules/learned-rules.ts) and the MCP tool aimeat_learned_rule (mcp/learned-rules.ts) call the
 *   same one.
 *
 *   FROM A CORRECTION TO A RULE. The person corrects an AI. That AI proposes one sentence that would
 *   have prevented it, with the correction as a case: what was asked, what it did, what the person
 *   wanted. The person approves, and from the next connection every AI of theirs reads the rule.
 *
 *   THE WORDS THAT ARE APPROVED. A proposal's words change only through `approve`, by whoever may
 *   approve, so a yes is always to the words on the screen. A changed rule starts its checks again:
 *   they were made on other words.
 *
 *   TRYING IT. The node calls no model. The person's own AI does the cases again with the rule and
 *   records with `check` what happened, as does any AI that later works by it.
 * @structure proposeRule · approveRule · declineRule · checkRule · confirmRule · dropRule · actOnRule
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { CallerContext } from '../caller-context.js';
import { CHECK_RESULTS, LEARNED_RULE_ACTS, type CheckResult, type LearnedRuleAct } from '../../models/learned-rule-schemas.js';
import { notify } from '../notify.js';
import { openMatter } from '../matters/store.js';
import { MatterRefusal } from '../matters/types.js';
import { byOf, changeRule, getRule, listRules, mayApprove, mayWrite, proposeRecord, removeRule, ruleIdFor, ruleWithWords } from './internal/store.js';
import { rulePath, ruleView } from './view.js';
import {
  RuleRefusal, line, text, MAX_ALL, MAX_APPROVED, MAX_CASE, MAX_CASES, MAX_CHECKS, MAX_NOTE, MAX_PROPOSED,
  MAX_RULE, MAX_WHEN, MAX_WHY, type LearnedRule, type RuleCase, type RuleCheck, type RuleDeps,
} from './types.js';

type Body = Record<string, unknown>;

/** The rule as one line of a notification or a refusal. */
const said = (r: Pick<LearnedRule, 'text' | 'when'>): string => (r.when ? `${r.when}: ${r.text}` : r.text);

/** Tell the person what an AI did to their rules; what they did themselves needs no notice. */
async function tell(deps: RuleDeps, caller: CallerContext, what: 'proposed' | 'approved', r: LearnedRule): Promise<void> {
  if (caller.inPerson) return;
  const vars = { rule: said(r), name: byOf(caller, '').name };
  await notify(deps.storage, caller.ownerGhii, {
    type: `rule_${what}`,
    title: what === 'proposed' ? `${vars.name} proposes a rule for your AIs` : `${vars.name} approved a rule for your AIs`,
    body: vars.rule, link: rulePath(r.id),
    i18n: { key: `rule_${what}`, vars }, existingAccountOnly: true,
  });
}

function casesOf(raw: unknown): RuleCase[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > MAX_CASES) throw new RuleRefusal(400, 'INVALID_INPUT', `At most ${MAX_CASES} cases.`);
  return list.map((r, i) => {
    const c = (r && typeof r === 'object' ? r : {}) as Body;
    const part = (k: string) => text(c[k], `cases[${i}].${k}`, MAX_CASE, true);
    return { id: `c${i + 1}`, asked: part('asked'), wrong: part('wrong'), right: part('right') };
  });
}

/** Room for one more rule in force, not counting the one that changes or goes. */
function roomToApprove(all: LearnedRule[], leaving: ReadonlyArray<string | undefined>): void {
  const inForce = all.filter(r => r.state === 'approved' && !leaving.includes(r.id));
  if (inForce.length >= MAX_APPROVED) {
    throw new RuleRefusal(409, 'TOO_MANY_RULES', `${MAX_APPROVED} rules are in force, which is the most. Remove one that no longer matters first; an AI that reads more follows none of them well.`);
  }
}

/** The matter a rule came from is one the person is in. */
async function ownMatter(deps: RuleDeps, caller: CallerContext, id: string): Promise<void> {
  try { await openMatter(deps.storage, caller.ownerGhii, id); }
  catch (err) {
    if (err instanceof MatterRefusal) throw new RuleRefusal(404, 'NO_SUCH_MATTER', 'matter names no shared matter of the owner.');
    throw err;
  }
}

/** Propose a rule from a correction. With `approve` it is in force at once, for whoever may approve. */
export async function proposeRule(deps: RuleDeps, caller: CallerContext, body: Body): Promise<LearnedRule> {
  mayWrite(caller);
  const now = body.approve === true;
  if (now) mayApprove(caller);
  const words = line(body.text, 'text', MAX_RULE, true);
  const when = line(body.when, 'when', MAX_WHEN);
  // An AI says what was corrected, because the person decides on that. The person knows it themselves.
  const why = text(body.why, 'why', MAX_WHY, !caller.inPerson);
  const cases = casesOf(body.cases);
  const matter = text(body.matter, 'matter', 100);
  if (matter) await ownMatter(deps, caller, matter);
  const all = await listRules(deps.storage, caller.ownerGhii);
  const replaces = text(body.replaces, 'replaces', 100);
  if (replaces && all.find(r => r.id === replaces)?.state !== 'approved') throw new RuleRefusal(404, 'NOT_FOUND', 'replaces names no rule in force.');
  if (now) roomToApprove(all, [replaces]);
  else if (all.filter(r => r.state === 'proposed').length >= MAX_PROPOSED) {
    throw new RuleRefusal(409, 'TOO_MANY_PROPOSALS', `${MAX_PROPOSED} proposed rules wait for the person. Go through them together before you propose another.`);
  }
  if (all.length >= MAX_ALL) throw new RuleRefusal(409, 'TOO_MANY_RULES', `The account has ${MAX_ALL} rules, the declined ones included. Remove some first.`);

  const at = new Date().toISOString();
  const by = byOf(caller, at);
  const id = ruleIdFor(all, words, when);
  if (replaces === id) throw new RuleRefusal(409, 'RULE_EXISTS', 'These are the words of the rule it would replace.');
  const fresh: LearnedRule = {
    id, text: words, when, why, cases, state: now ? 'approved' : 'proposed',
    ...(matter ? { matter } : {}), ...(replaces && !now ? { replaces } : {}),
    proposed: by, ...(now ? { approved: by, confirmed_at: at } : {}), checks: [], created_at: at, updated_at: at,
  };
  const made = await proposeRecord(deps.storage, caller.ownerGhii, fresh, live => {
    if (live.state === 'proposed' && now) return { ...fresh, proposed: live.proposed, cases: cases.length ? cases : live.cases, created_at: live.created_at };
    if (live.state !== 'declined') throw new RuleRefusal(409, 'RULE_EXISTS', `There is already a rule for this (${live.id}, ${live.state}): "${said(live)}".`);
    // A no holds against the same proposal from an AI. The person may think again, in person or by an approval.
    if (!now && !caller.inPerson) {
      throw new RuleRefusal(409, 'RULE_DECLINED', `The person said no to this rule on ${live.declined?.at.slice(0, 10) ?? 'an earlier day'}${live.declined?.reason ? `: "${live.declined.reason}"` : ''}. Do not propose it again unless they ask for it.`);
    }
    return { ...fresh, created_at: live.created_at };
  });
  if (now && replaces) await removeRule(deps.storage, caller.ownerGhii, replaces);
  await tell(deps, caller, now ? 'approved' : 'proposed', made);
  return made;
}

/** Put a proposal in force, or change the words of a rule: `text` and `when` replace the ones it has. */
export async function approveRule(deps: RuleDeps, caller: CallerContext, id: string, body: Body): Promise<LearnedRule> {
  mayApprove(caller);
  const words = body.text === undefined ? null : line(body.text, 'text', MAX_RULE, true);
  const when = body.when === undefined ? null : line(body.when, 'when', MAX_WHEN);
  const before = await getRule(deps.storage, caller.ownerGhii, id);
  const all = await listRules(deps.storage, caller.ownerGhii);
  if (before.state !== 'approved') roomToApprove(all, [before.replaces]);
  const twin = ruleWithWords(all.filter(r => r.id !== id && r.id !== before.replaces && r.state !== 'declined'), words ?? before.text, when ?? before.when);
  if (twin) throw new RuleRefusal(409, 'RULE_EXISTS', `There is already a rule for this (${twin.id}, ${twin.state}): "${said(twin)}".`);
  let old: string | undefined;
  let news = false;
  const r = await changeRule(deps.storage, caller.ownerGhii, id, (live, at) => {
    const changed = (words !== null && words !== live.text) || (when !== null && when !== live.when);
    news = changed || live.state !== 'approved';
    old = live.replaces;
    if (!news) return;
    live.text = words ?? live.text;
    live.when = when ?? live.when;
    if (changed) live.checks = [];
    live.state = 'approved';
    live.approved = byOf(caller, at);
    live.confirmed_at = at;
    delete live.declined;
    delete live.replaces;
  });
  if (old) await removeRule(deps.storage, caller.ownerGhii, old);
  if (news) await tell(deps, caller, 'approved', r);
  return r;
}

/** Say no to a proposal. The no is kept, so the same rule is not proposed again. */
export async function declineRule(deps: RuleDeps, caller: CallerContext, id: string, body: Body): Promise<LearnedRule> {
  mayApprove(caller);
  const reason = text(body.reason, 'reason', MAX_NOTE);
  return changeRule(deps.storage, caller.ownerGhii, id, (live, at) => {
    if (live.state === 'approved') throw new RuleRefusal(409, 'IN_FORCE', 'This rule is in force. Remove it if it should no longer hold.');
    if (live.state === 'declined') return;
    live.state = 'declined';
    live.declined = { ...byOf(caller, at), ...(reason ? { reason } : {}) };
  });
}

/** Record how the rule worked: on its cases before it is approved, or in real work afterwards. */
export async function checkRule(deps: RuleDeps, caller: CallerContext, id: string, body: Body): Promise<LearnedRule> {
  mayWrite(caller);
  const raw = Array.isArray(body.results) ? body.results : [];
  if (!raw.length || raw.length > MAX_CASES * 4) throw new RuleRefusal(400, 'INVALID_INPUT', 'results is needed: [{ case_id?, result, note? }].');
  const results = raw.map((x, i) => {
    const c = (x && typeof x === 'object' ? x : {}) as Body;
    const result = CHECK_RESULTS.find(k => k === c.result) as CheckResult | undefined;
    if (!result) throw new RuleRefusal(400, 'INVALID_INPUT', `results[${i}].result is one of ${CHECK_RESULTS.join(', ')}.`);
    const note = text(c.note, `results[${i}].note`, MAX_NOTE);
    const caseId = text(c.case_id, `results[${i}].case_id`, 20);
    return { result, ...(caseId ? { case_id: caseId } : {}), ...(note ? { note } : {}) };
  });
  return changeRule(deps.storage, caller.ownerGhii, id, (live, at) => {
    if (live.state === 'declined') throw new RuleRefusal(409, 'DECLINED', 'The person said no to this rule.');
    const unknown = results.find(x => x.case_id && !live.cases.some(c => c.id === x.case_id));
    if (unknown) throw new RuleRefusal(404, 'NO_SUCH_CASE', `The rule has no case ${unknown.case_id}. It has ${live.cases.map(c => c.id).join(', ') || 'none'}.`);
    const by = byOf(caller, at);
    live.checks = [...live.checks, ...results.map((x): RuleCheck => ({ by, ...x }))].slice(-MAX_CHECKS);
  });
}

/** The person says the rule still holds: the question whether it does is not asked again for a while. */
export async function confirmRule(deps: RuleDeps, caller: CallerContext, id: string): Promise<LearnedRule> {
  mayApprove(caller);
  return changeRule(deps.storage, caller.ownerGhii, id, (live, at) => {
    if (live.state !== 'approved') throw new RuleRefusal(409, 'NOT_IN_FORCE', 'Only a rule in force is confirmed.');
    live.confirmed_at = at;
  });
}

export async function dropRule(deps: RuleDeps, caller: CallerContext, id: string): Promise<LearnedRule> {
  mayApprove(caller);
  const r = await getRule(deps.storage, caller.ownerGhii, id);
  await removeRule(deps.storage, caller.ownerGhii, id);
  return r;
}

type Act = (deps: RuleDeps, caller: CallerContext, id: string, body: Body) => Promise<LearnedRule>;
const RUN: Record<LearnedRuleAct, Act> = { approve: approveRule, decline: declineRule, check: checkRule, confirm: confirmRule, remove: dropRule };

export async function actOnRule(deps: RuleDeps, caller: CallerContext, id: string, action: string, body: Body) {
  if (!(LEARNED_RULE_ACTS as readonly string[]).includes(action)) throw new RuleRefusal(400, 'INVALID_INPUT', `action is one of ${LEARNED_RULE_ACTS.join(', ')}.`);
  const r = await RUN[action as LearnedRuleAct](deps, caller, id, body);
  return action === 'remove' ? { id: r.id, removed: true } : ruleView(deps, r);
}

export async function proposeAndRead(deps: RuleDeps, caller: CallerContext, body: Body) {
  return ruleView(deps, await proposeRule(deps, caller, body));
}
