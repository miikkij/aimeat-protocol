/**
 * @file src/services/classification/rule-authors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who added a detection rule, and the rule time budget that follows from it (decided
 *   2026-12-14, secaudit 2026-12, F-eddbbc17b6).
 *
 *   THE MARK. A rule an agent or an app added to an owner's or an organism's policy carries
 *   `addedBy`, that agent's or app's principal. The node sets it when the level is written
 *   (policy-admin.ts writePolicy and reviewPolicy), never from what the caller sends. A rule keeps the
 *   mark it had while its kind, pattern and flags stay the same, so an agent that raises the minimum
 *   label of a person's rule, switches it on or drops its scope does not make the rule its own. A
 *   rule a person adds, or whose pattern a person changes or approves in their own session, carries
 *   no mark; the node's rules never do. Rules stored before 2026-12-14 carry no mark and count as
 *   the person's.
 *
 *   THE BUDGET. Detection rules have a time budget per account and per node for each minute
 *   (detect.ts). An agent may add a rule at once because adding only tightens, so a slow rule of its
 *   own and filler text used to spend the account's minute; every rule was then skipped, and a call
 *   to an attached MCP server went out unchecked (mcp-egress.ts). Rules with the mark now run on a
 *   budget of their own (`rules-added:<account>`), after the node's and the person's rules: spending
 *   it skips only those rules, and the node's and the person's rules still run on the account's
 *   budget. The node's own minute is shared by both groups, so a node that is busy still skips rules,
 *   and the caller answers that (a written item waits in a queue). A call to an attached MCP server
 *   runs the node's and the person's rules outside the minute (decided 2026-12-14), so only the
 *   added rules can be skipped there, and the call is then sent and marked.
 * @structure isAddedRule() · higherHit() · addedRulesBudgetKey() · runRulesByAuthor() · ruleAuthorOf() · withRuleAuthors()
 * @usage
 *   const { hit, deferred } = runRulesByAuthor(policy, target, text, { budgetKey });
 *   const next = withRuleAuthors(level, stored, validated, ruleAuthorOf(actor));
 * @version-history
 *   v1.1.0 — 2026-12-14 — runRulesByAuthor passes `outsideMinute` to the node's and the person's
 *     rules only (F-eddbbc17b6, decided 2026-12-14).
 *   v1.0.0 — 2026-12-14 — Initial: rules an agent or app added spend a rule time budget of their own
 *     (secaudit 2026-12, F-eddbbc17b6).
 */
import type { ContentLabelTarget } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import type { ClassificationPolicy, ClassificationRule } from './defaults.js';
import { runRules, type RuleHit, type RuleRun } from './detect.js';
import { isOwnerPerson, type LabelActor } from './label-core.js';
import { scopeOrganism, type PolicyLevel } from './policy.js';

/** Whether an agent or an app added the rule (it carries the node's mark). */
export function isAddedRule(rule: ClassificationRule): boolean {
  return typeof rule.addedBy === 'string' && rule.addedBy.length > 0;
}

/** The more sensitive of two hits; the same rank keeps both rule lists. */
export function higherHit(a: RuleHit | null, b: RuleHit | null): RuleHit | null {
  if (!a || !b) return a ?? b;
  if (a.rank !== b.rank) return a.rank > b.rank ? a : b;
  return { ...a, rules: [...new Set([...a.rules, ...b.rules])] };
}

/**
 * The budget key of the added rules of the account `scope` (or `account`) belongs to. The account
 * is found the way detect.ts budgetKeyOf finds it: the named account, an organism's own scope, or
 * the owner of a personal scope. The prefix keeps it apart from every account's own key.
 */
export function addedRulesBudgetKey(scope: string, account?: string): string {
  const base = account ? ownerGhiiOf(account) : scopeOrganism(scope) ? scope : ownerGhiiOf(scope);
  return `rules-added:${base}`;
}

/**
 * Run the rules over one item: the node's and the person's rules on the account's budget, then the
 * rules an agent or app added on their own budget. With no added rule this is one runRules call,
 * exactly as before. `outsideMinute` reaches the node's and the person's rules only: the added
 * rules keep their minute, so an agent's own slow rule still cannot hold the node.
 */
export function runRulesByAuthor(
  policy: ClassificationPolicy, target: ContentLabelTarget, text: string, opts: { budgetKey?: string; outsideMinute?: boolean } = {},
): RuleRun {
  const added = policy.rules.filter(isAddedRule);
  if (!added.length) return runRules(policy, target, text, opts);
  const own = runRules({ ...policy, rules: policy.rules.filter(r => !isAddedRule(r)) }, target, text, opts);
  // `outsideMinute` is not passed on: the added rules stay on their own minute.
  const theirs = runRules({ ...policy, rules: added }, target, text, { budgetKey: addedRulesBudgetKey(target.scope, opts.budgetKey) });
  return { hit: higherHit(own.hit, theirs.hit), deferred: own.deferred || theirs.deferred };
}

/**
 * Whose mark a rule the actor adds gets: null for a person in their own session, the app for an
 * app credential (it acts as the person's screen, but did not sign in as the person), the principal
 * for an agent, an ecosystem app or any other AI credential.
 */
export function ruleAuthorOf(actor: LabelActor): string | null {
  if (isOwnerPerson(actor)) return null;
  return actor.app ?? actor.principal;
}

function withoutMark(rule: ClassificationRule): ClassificationRule {
  const plain = { ...rule };
  delete plain.addedBy;
  return plain;
}

/**
 * `next`, a validated level about to be stored, with each rule's mark set by the node: the node's
 * level carries none; at an owner's or organism's level a rule whose kind, pattern and flags are
 * unchanged from `before` keeps the mark it had, and a new or changed one takes `by`.
 */
export function withRuleAuthors<P extends { rules?: ClassificationRule[] }>(
  level: PolicyLevel, before: { rules?: ClassificationRule[] } | null | undefined, next: P, by: string | null,
): P {
  if (!next.rules) return next;
  if (level === 'node') return { ...next, rules: next.rules.map(withoutMark) };
  const stored = new Map((before?.rules ?? []).map(r => [r.id, r]));
  const rules = next.rules.map((r) => {
    const b = stored.get(r.id);
    const same = !!b && b.kind === r.kind && b.pattern === r.pattern && (b.flags ?? '') === (r.flags ?? '');
    const mark = same ? b.addedBy : by ?? undefined;
    return mark ? { ...withoutMark(r), addedBy: mark } : withoutMark(r);
  });
  return { ...next, rules };
}
