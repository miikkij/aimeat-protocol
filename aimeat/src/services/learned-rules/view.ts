/**
 * @file src/services/learned-rules/view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A learned rule as it is read: its words, whether it is in force, how it did when AIs
 *   tried it, and whether the person should look at it again. The page, the MCP tool and "what waits
 *   for me" (services/home/waiting.ts) all read `look_again` from here.
 *
 *   THE LIST IS SHORT, ONE RULE IS WHOLE. The list has the words, the reason and the counts; the cases
 *   and the single checks come with one rule. Declined rules are listed when they are asked for.
 *
 *   IT GOES STALE BY BEING ASKED ABOUT, NOT BY VANISHING. A rule nobody confirmed for LOOK_AGAIN_DAYS,
 *   or that did not suit the work MISFITS_TO_LOOK times, carries `look_again`. It stays in force until
 *   the person confirms, changes or removes it.
 *
 *   CORRECTIONS THAT COULD BECOME RULES. `corrections` names the person's own work that another person
 *   returned (services/matters/) and that no rule came from yet, for a caller that may open the matter.
 *   It holds no word of the other person: the reason is read in the matter itself, with its risk marks.
 * @structure lookAgain · triesOf · rulePath · ruleRow · ruleView · correctionsOf · readRule · readRules
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { CallerContext } from '../caller-context.js';
import { MATTERS_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { listMine } from '../matters/store.js';
import type { Matter } from '../matters/types.js';
import { getRule, listRules, mayWrite } from './internal/store.js';
import { LOOK_AGAIN_DAYS, MAX_APPROVED, MISFITS_TO_LOOK, type LearnedRule, type RuleCheck, type RuleDeps } from './types.js';

const CHECKS_SHOWN = 20;
const CORRECTIONS_SHOWN = 5;

/** Why the person should look at a rule in force again, or null. */
export function lookAgain(r: LearnedRule, now = Date.now()): 'misfits' | 'old' | null {
  if (r.state !== 'approved') return null;
  const since = r.confirmed_at ?? r.approved?.at ?? r.created_at;
  if (r.checks.filter(c => c.result === 'did_not_fit' && c.by.at > since).length >= MISFITS_TO_LOOK) return 'misfits';
  return now - Date.parse(since) > LOOK_AGAIN_DAYS * 86_400_000 ? 'old' : null;
}

export interface RuleTry { via: string; name: string; at: string; followed: number; cases: number }

/** How each AI did on the rule's cases: the newest answer it gave on each case. */
export function triesOf(r: LearnedRule): RuleTry[] {
  const byVia = new Map<string, Map<string, RuleCheck>>();
  for (const c of r.checks) {
    if (!c.case_id) continue;
    const mine = byVia.get(c.by.via) ?? new Map<string, RuleCheck>();
    mine.set(c.case_id, c);
    byVia.set(c.by.via, mine);
  }
  return [...byVia.entries()].map(([via, cases]) => {
    const list = [...cases.values()];
    const last = list.reduce((a, b) => (a.by.at > b.by.at ? a : b));
    return { via, name: last.by.name, at: last.by.at, followed: list.filter(c => c.result === 'followed').length, cases: list.length };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

/** Where a person opens it on this node. */
export const rulePath = (id: string): string => `/v1/profile?tab=learned-rules&open=${encodeURIComponent(id)}`;

/** One rule in the list. */
export function ruleRow(r: LearnedRule, now = Date.now()) {
  const { cases, checks, ...words } = r;
  const used = (what: RuleCheck['result']): number => checks.filter(c => !c.case_id && c.result === what).length;
  const look = lookAgain(r, now);
  return {
    ...words, case_count: cases.length, tried: triesOf(r),
    in_use: { followed: used('followed'), missed: used('missed'), did_not_fit: used('did_not_fit') },
    ...(look ? { look_again: look } : {}),
  };
}

/** One rule whole: its cases, its latest checks and the address where the person decides on it. */
export function ruleView(deps: RuleDeps, r: LearnedRule, now = Date.now()) {
  return {
    ...ruleRow(r, now), cases: r.cases, checks: r.checks.slice(-CHECKS_SHOWN).reverse(),
    url: `${deps.config.baseUrl.replace(/\/$/, '')}${rulePath(r.id)}`,
  };
}

/** The person's own work that came back to them and that no rule names yet, the newest first. */
export function correctionsOf(matters: Matter[], ghii: string, rules: LearnedRule[]) {
  const used = new Set(rules.map(r => r.matter).filter(Boolean));
  return matters
    .filter(m => m.proposal?.work && m.proposal.returned && m.proposal.by.person === ghii && m.proposal.returned.by.person !== ghii && !used.has(m.id))
    .map(m => ({ matter: m.id, title: m.title, why: m.proposal!.returned!.why ?? 'other', at: m.proposal!.returned!.by.at }))
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, CORRECTIONS_SHOWN);
}

const READ_AS = 'Follow the rules whose state is "approved". A "proposed" rule waits for your owner: do not follow it yet. A "declined" one is a no.';

export async function readRule(deps: RuleDeps, caller: CallerContext, id: string) {
  mayWrite(caller);
  return { ...ruleView(deps, await getRule(deps.storage, caller.ownerGhii, id)), ...(caller.inPerson ? {} : { read_as: READ_AS }) };
}

/** The person's rules, those that need them first. `corrections: false` leaves their matters unread. */
export async function readRules(deps: RuleDeps, caller: CallerContext, opts: { include_declined?: boolean; corrections?: boolean } = {}) {
  mayWrite(caller);
  const [all, matters] = await Promise.all([
    listRules(deps.storage, caller.ownerGhii),
    opts.corrections !== false && caller.has(MATTERS_WRITE_SCOPE) ? listMine(deps.storage, caller.ownerGhii) : [],
  ]);
  const now = Date.now();
  const rank = (r: LearnedRule): number => (r.state === 'proposed' ? 0 : r.state === 'approved' ? (lookAgain(r, now) ? 1 : 2) : 3);
  return {
    rules: all.filter(r => r.state !== 'declined' || opts.include_declined).sort((a, b) => rank(a) - rank(b)).map(r => ruleRow(r, now)),
    in_force: all.filter(r => r.state === 'approved').length, most_in_force: MAX_APPROVED,
    declined: all.filter(r => r.state === 'declined').length,
    corrections: correctionsOf(matters.map(x => x.matter), caller.ownerGhii, all),
    ...(caller.inPerson ? {} : { read_as: READ_AS }),
  };
}
