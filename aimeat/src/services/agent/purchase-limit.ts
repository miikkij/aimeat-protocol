/**
 * @file src/services/agent/purchase-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Read and set the daily purchase limit of one of the owner's agents
 *   (commerce/agent-purchase-limit.ts). One implementation behind GET and PUT
 *   /v1/agents/:name/purchase-limit and the `purchase_limit` field of aimeat_operator_agent_configure.
 *
 *   WHO SETS IT. The owner signed in, any amount. An agent of theirs that may spend (commerce:buy) and
 *   may hand out rights (agent:permissions-add) sets another agent's, alone and at once (Jouni,
 *   2026-12-25, in place of the owner-only rule of 2026-10-02): at most its own limit in that currency,
 *   so an agent passes on no more spending than it was given, and never its own limit. An agent with no
 *   limit in a currency may lower or remove another's and give none. An agent holding account:security
 *   stands in for the owner here, as it did before this change: any agent's limit, its own too. An app, an outside app and an
 *   operator service's agent set none.
 *
 *   Every limit an agent sets is a line on the owner's feed that names both agents and the amount.
 * @structure PurchaseLimitAnswer · readAgentPurchaseLimit(deps, caller, name) · setAgentPurchaseLimit(deps, caller, name, input)
 * @usage const r = await setAgentPurchaseLimit({ storage, config }, caller, 'shopper', { currency: 'EUR', per_day: 20 });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: moved out of routes/agents/purchase-limit.ts, with the rule for an
 *     agent (security review, item E2.4).
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { isSupportedMoneyCurrency, MONEY_CURRENCIES } from '../../commerce/money.js';
import { readPurchaseLimit, setPurchaseLimit, spentToday } from '../../commerce/agent-purchase-limit.js';
import { ACCOUNT_SECURITY_SCOPE, PERMISSIONS_ADD_SCOPE } from '../../utils/scope-coverage.js';
import { agentGaiiFromIdentifier } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import { ownerActRefusal } from '../permission/acts-for-owner.js';
import { siblingActRefusal } from './sibling-act.js';

type Deps = { storage: Storage; config: AimeatConfig };
export interface PurchaseLimitView {
  agent: string;
  limits: Array<{ currency: string; per_day: number | null; spent_today: number }>;
  note: string;
}
export type PurchaseLimitAnswer =
  | { ok: true; view: PurchaseLimitView }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/** The words an agent needs to give another agent spending: to spend itself, and to hand out rights. */
const SET_WORDS = ['commerce:buy', PERMISSIONS_ADD_SCOPE] as const;

/** Micro-units as the amount a person reads: 20000000 → 20. */
const major = (micros: number) => micros / 1e6;

/** The agent, when it is the caller's owner's; null answers 404 without saying whose it is. */
async function ownAgent(deps: Deps, caller: CallerContext, identifier: string): Promise<AgentRecord | null> {
  const agent = await deps.storage.getAgent(agentGaiiFromIdentifier(identifier, caller.owner, deps.config.nodeId));
  return agent && agent.owner === caller.owner ? agent : null;
}

async function viewOf(storage: Storage, ownerGhii: string, gaii: string): Promise<PurchaseLimitView> {
  const limits = await readPurchaseLimit(storage, ownerGhii, gaii);
  const spent = (await spentToday(storage, ownerGhii))[gaii] ?? {};
  const currencies = [...new Set([...Object.keys(limits), ...Object.keys(spent)])].sort();
  return {
    agent: gaii,
    limits: currencies.map(c => ({
      currency: c,
      per_day: limits[c] === undefined ? null : major(limits[c]),
      spent_today: major(spent[c] ?? 0),
    })),
    note: 'Amounts in the currency\'s major unit. With no limit in a currency, the agent does not spend money in it.',
  };
}

const notFound: PurchaseLimitAnswer = { ok: false, status: 404, code: 'AGENT_NOT_FOUND', message: 'No such agent on this account.' };
const invalid = (message: string): PurchaseLimitAnswer => ({ ok: false, status: 400, code: 'INVALID_INPUT', message });

/** The agent's limits and what it spent today. The caller's right to read them is the route's scope word. */
export async function readAgentPurchaseLimit(deps: Deps, caller: CallerContext, identifier: string): Promise<PurchaseLimitAnswer> {
  const agent = await ownAgent(deps, caller, identifier);
  return agent ? { ok: true, view: await viewOf(deps.storage, caller.ownerGhii, agent.gaii) } : notFound;
}

/** Set the limit in one currency, or remove it with `per_day: null`, after which the agent spends nothing in it. */
export async function setAgentPurchaseLimit(
  deps: Deps, caller: CallerContext, identifier: string, input: { currency?: unknown; per_day?: unknown },
): Promise<PurchaseLimitAnswer> {
  const { storage } = deps;
  const agent = await ownAgent(deps, caller, identifier);
  if (!agent) return notFound;
  // account:security stands in for the owner on this act, its own limit included, as it did when the
  // route asked requireOwnerPrincipal.
  const asOwner = caller.kind === 'agent' && !caller.anonymous && caller.scopes.includes(ACCOUNT_SECURITY_SCOPE);
  const what = 'Setting an agent\'s daily purchase limit';
  const refused = asOwner
    ? await ownerActRefusal(deps, caller, [ACCOUNT_SECURITY_SCOPE], { what })
    : await siblingActRefusal(deps, caller, agent.gaii, SET_WORDS, { what, own: 'An agent does not set its own daily purchase limit.' });
  if (refused) return refused;

  const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  if (!isSupportedMoneyCurrency(currency)) {
    return invalid(`currency must be one of ${MONEY_CURRENCIES.join(', ')}. Morsels take no purchase limit: they pace, and buy nothing.`);
  }
  const perDay = input.per_day;
  if (perDay !== null && !(typeof perDay === 'number' && Number.isFinite(perDay) && perDay >= 0 && perDay <= 1_000_000)) {
    return invalid('per_day must be a number from 0 to 1000000 in the currency\'s major unit, or null to remove the limit.');
  }
  const set = await setPurchaseLimit(storage, caller.ownerGhii, agent.gaii, currency, perDay === null ? null : Math.round(perDay * 1e6),
    caller.inPerson || asOwner ? undefined : caller.principal);
  if ('above' in set) {
    const own = set.above === null ? `you have no limit in ${currency}` : `yours is ${major(set.above)} ${currency}`;
    return { ok: false, status: 403, code: 'PURCHASE_LIMIT_ABOVE_OWN',
      message: `An agent gives another agent at most its own daily purchase limit, and ${own}. Your owner sets a higher one on the agent's card. Nothing was changed.`,
      details: { currency, own_per_day: set.above === null ? null : major(set.above) } };
  }
  await recordAgentAct(deps, caller, {
    act: perDay === null ? 'purchase_limit_removed' : 'purchase_limit_set',
    name: agent.name, what: perDay === null ? currency : `${perDay} ${currency}`, subject: agent.gaii,
  });
  emitChange('agents');
  return { ok: true, view: await viewOf(storage, caller.ownerGhii, agent.gaii) };
}
