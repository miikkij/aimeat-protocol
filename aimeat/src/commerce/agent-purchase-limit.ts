/**
 * @file src/commerce/agent-purchase-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much money each of the owner's agents may spend on purchases in a day, and what it
 *   has spent today (decision D5 of the user-journey review, ruled by Jouni 2026-10-02: build
 *   a daily limit on an agent's purchases, which the owner sets on the agent's card).
 *
 *   WHY. An agent completing a checkout charged the owner with no limit at all: appSpendRefusal fences
 *   granted APPS (contract:spend and a per-app morsel cap), and nothing fenced an agent. Now an agent
 *   pays in money only within the daily limit its owner set on the agent's card, or another of the
 *   owner's agents set within its own (services/agent/purchase-limit.ts; Jouni, 2026-12-25). With no
 *   limit set the agent does not spend money: the safe answer to a question nobody has answered yet. A
 *   person's own purchases are untouched, and so are morsel prices, which pace and buy nothing.
 *
 *   TWO RECORDS, BOTH THE OWNER'S, NEITHER GROWS. `commerce.agent-limits` holds the limits, per agent
 *   GAII and currency, in the currency's 6-decimal micro-units. `commerce.agent-spend` holds today's
 *   spending and starts over when the UTC day changes, so it is one key forever.
 *
 *   ORDER. completeSession and createHold ask agentPurchaseRefusal early, then reserveAgentPurchase
 *   right before the money is collected or authorized: one compare-and-swap on today's record that
 *   checks the limit and counts the amount together, so two completions in the same instant cannot
 *   both pass. A collect or an authorization that fails, and a fulfilment that is refunded, give the
 *   amount back with releaseAgentPurchase.
 *
 *   A REMOVED AGENT'S NAME. A limit is given to one agent. A new agent under a removed one's name starts
 *   with none; what the removed one bought keeps renewing under its limit (Jouni, 2026-12-22).
 * @structure LIMITS_KEY · SPEND_KEY · storedPurchaseLimits · readPurchaseLimit · setPurchaseLimit ·
 *   endPurchaseLimit · spentToday · agentPurchaseRefusal · reserveAgentPurchase · releaseAgentPurchase
 * @usage const refusal = await reserveAgentPurchase(storage, config, session, caller); if (refusal) throw refusal;
 * @version-history
 *   2026-12-25 — setPurchaseLimit takes the agent that sets the limit, which gives at most its own
 *     (security review, item E2.4).
 *   2026-12-24 — endPurchaseLimit: the removal of an agent took its limit away, and with it the renewals of
 *     what it had bought (security review portion 34, F-8d8224d48c).
 *   2026-12-23 — Giving back a purchase of an account that was erased meanwhile makes no record for it again
 *     (security review portion 36).
 *   2026-12-23 — A limit is dated, and one set before the present agent was made is an earlier agent's; a
 *     removed limit keeps its date, so what the earlier agent bought stays stopped (security review
 *     portion 34, F-8d8224d48c).
 *   2026-12-22 — limitRefusal makes the refusal for both checks, and setPurchaseLimit writes on the record's
 *     version (security review portion 34, coherence remark 7).
 *   v1.2.0 — 2026-10-05 — reserveAgentPurchase and releaseAgentPurchase replace recordAgentPurchase: the
 *     check and the count were two steps, and concurrent completions each passed the limit (secaudit
 *     2026-10, PKG-6).
 *   v1.1.0 — 2026-10-02 — A hold for a bid counts too (commerce/hold-book.ts createHold): it is refused past
 *     the limit like a purchase, and its amount counts toward today when it is authorized. A release
 *     does not give the amount back the same day: the limit guards what the agent committed to.
 *   v1.0.0 — 2026-10-02 — Initial.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { CommerceError } from './errors.js';
import { isMoneyCurrency } from './money.js';
import { updateMemoryRecord, updateRecord, UNCHANGED } from '../services/record-cas.js';

export const LIMITS_KEY = 'commerce.agent-limits';
export const SPEND_KEY = 'commerce.agent-spend';

/** agent GAII → currency → micro-units per day. */
export type PurchaseLimits = Record<string, Record<string, number>>;
/** What the limit is asked about: a checkout session, or a hold for a bid (kind 'hold'). Amounts in micro-units. */
export interface Spend {
  buyerGhii: string; currency: string; total: number; kind?: 'purchase' | 'hold';
  /**
   * When the agent bought what this pays for, for a renewal or ordered work that arrives. The agent of that
   * name may be another one since, and each one's purchases go by its own limit. Absent for a purchase made now.
   */
  boughtAt?: string;
}
interface SpendRecord { day: string; spent: Record<string, Record<string, number>> }
/** The limits an earlier agent of a name had, and when the next agent of that name was made. */
interface FormerLimits { until: string; limits: Record<string, number> }
/**
 * `since` is when an agent's limits were last set or removed. `former` holds the limits of the earlier agents of
 * a name, oldest first; one is added when the owner sets a limit for the agent that came after it.
 */
interface LimitsRecord { limits: PurchaseLimits; since?: Record<string, string>; former?: Record<string, FormerLimits[]> }
/** How many earlier agents of one name are kept. */
const FORMER_KEPT = 50;

const today = () => new Date().toISOString().slice(0, 10);

const limitsOf = (v: unknown): PurchaseLimits => {
  const limits = (v as { limits?: PurchaseLimits } | undefined)?.limits;
  return limits && typeof limits === 'object' ? limits : {};
};

/** The limits as stored, whether or not each still applies to the agent that has the name now. */
export const storedPurchaseLimits = limitsOf;

/**
 * The limits of the agent `gaii` that exists now (`own`), and those the earlier agents of the same name had
 * (`former`). A limit set before the present agent was made was given to the one before it: the owner never
 * let this one spend. A record written before the dates were kept says so by its own last write.
 */
function limitsFor(rec: { value?: unknown; updatedAt?: string } | null | undefined, gaii: string, agent: { createdAt: string } | null): { own: Record<string, number>; former: FormerLimits[] } {
  const v = (rec?.value ?? {}) as Partial<LimitsRecord>;
  const own = limitsOf(v)[gaii] ?? {};
  const former = v.former?.[gaii] ?? [];
  const setAt = Date.parse(v.since?.[gaii] ?? rec?.updatedAt ?? '');
  if (!agent || !(setAt < Date.parse(agent.createdAt))) return { own, former };
  // One with no limit counts too, when others came before it or its limit was removed (`since` says so):
  // what it bought is not the present agent's.
  const counts = Object.keys(own).length > 0 || former.length > 0 || v.since?.[gaii] !== undefined;
  return { own: {}, former: counts ? [...former, { until: agent.createdAt, limits: own }] : former };
}

/** The daily limits the owner gave this agent, per currency. */
export async function readPurchaseLimit(storage: Storage, ownerGhii: string, agentGaii: string): Promise<Record<string, number>> {
  return limitsFor(await storage.getMemory(ownerGhii, LIMITS_KEY), agentGaii, await storage.getAgent(agentGaii)).own;
}

/** The limit a spend is held to: that of the agent that had the name when it was bought. */
async function limitOfSpend(storage: Storage, spend: Spend, gaii: string): Promise<number | undefined> {
  const { own, former } = limitsFor(await storage.getMemory(spend.buyerGhii, LIMITS_KEY), gaii, await storage.getAgent(gaii));
  const boughtAt = Date.parse(spend.boughtAt ?? '');
  const buyer = former.find(f => boughtAt < Date.parse(f.until));
  return (buyer?.limits ?? own)[spend.currency];
}

/**
 * Set or clear one agent's limit in one currency. `micros` null removes it, which means no spending.
 * `by` is the agent that sets it, when the owner does not: it gives at most its own limit in the
 * currency, read from the record version this write replaces, so a limit the owner lowers in between
 * counts. Above it nothing is written and the answer is `above`, the setter's own limit or null.
 */
export async function setPurchaseLimit(
  storage: Storage, ownerGhii: string, agentGaii: string, currency: string, micros: number | null, by?: string,
): Promise<{ limits: PurchaseLimits } | { above: number | null }> {
  const agent = await storage.getAgent(agentGaii);
  const setter = by ? await storage.getAgent(by) : null;
  let limits: PurchaseLimits = {};
  let above: { above: number | null } | null = null;
  // On the record's version: the limits of two agents set at the same moment both stay.
  await updateMemoryRecord(storage, ownerGhii, LIMITS_KEY, rec => {
    const v = (rec?.value ?? {}) as Partial<LimitsRecord>;
    above = null;
    if (by && micros !== null) {
      const most = limitsFor(rec, by, setter).own[currency];
      if (most === undefined || micros > most) { above = { above: most ?? null }; return UNCHANGED; }
    }
    const { own, former: earlier } = limitsFor(rec, agentGaii, agent);
    const mine = { ...own };
    if (micros === null) delete mine[currency]; else mine[currency] = micros;
    limits = { ...limitsOf(v), [agentGaii]: mine };
    // The other agents' limits keep their date; one with none was set no later than this record's last write.
    const since: Record<string, string> = { ...(v.since ?? {}) };
    for (const g of Object.keys(limits)) since[g] ??= rec?.updatedAt ?? new Date().toISOString();
    since[agentGaii] = new Date().toISOString();
    if (!Object.keys(mine).length) delete limits[agentGaii];
    const former = { ...(v.former ?? {}), ...(earlier.length ? { [agentGaii]: earlier.slice(-FORMER_KEPT) } : {}) };
    return { value: { limits, since, ...(Object.keys(former).length ? { former } : {}) } satisfies LimitsRecord, tags: ['commerce'], visibility: 'owner', ttlHours: null };
  });
  return above ?? { limits };
}

/**
 * End the limit of an agent that is removed: the name has none from now on, and what that agent bought is
 * held to the limit it had (`former`). Nothing is written when it had none.
 */
export async function endPurchaseLimit(storage: Storage, ownerGhii: string, agentGaii: string): Promise<void> {
  await updateMemoryRecord(storage, ownerGhii, LIMITS_KEY, rec => {
    const v = (rec?.value ?? {}) as Partial<LimitsRecord>;
    const { [agentGaii]: own, ...limits } = limitsOf(v);
    if (!own) return UNCHANGED;
    const at = new Date().toISOString();
    const former = [...(v.former?.[agentGaii] ?? []), { until: at, limits: own }].slice(-FORMER_KEPT);
    return { value: { ...v, limits, since: { ...(v.since ?? {}), [agentGaii]: at }, former: { ...(v.former ?? {}), [agentGaii]: former } } satisfies LimitsRecord };
  });
}

/** What each agent has spent today, per currency. Yesterday's record reads as nothing spent. */
export async function spentToday(storage: Storage, ownerGhii: string): Promise<SpendRecord['spent']> {
  const v = (await storage.getMemory(ownerGhii, SPEND_KEY))?.value as SpendRecord | undefined;
  return v && v.day === today() && v.spent && typeof v.spent === 'object' ? v.spent : {};
}

/** The caller, when it is an agent: the principal the limit is about. Anyone else is not limited here. */
function agentOf(caller: { sub?: string; roles: string[] } | null | undefined): string | null {
  if (!caller?.sub || !caller.roles.includes('agent') || caller.roles.includes('owner')) return null;
  return caller.sub;
}

/** The Wallet-style link the refusal gives: the agent's own card on the Agents page. */
const cardUrl = (config: AimeatConfig, gaii: string) =>
  `${config.baseUrl.replace(/\/+$/, '')}/v1/profile?tab=agents&agent=${encodeURIComponent(gaii.split('#')[0] ?? gaii)}`;

/** Null when the purchase may go ahead; otherwise the refusal to throw, before anything is collected. */
export async function agentPurchaseRefusal(
  storage: Storage, config: AimeatConfig, session: Spend,
  caller: { sub?: string; roles: string[] } | null | undefined,
): Promise<CommerceError | null> {
  const gaii = agentOf(caller);
  if (!gaii || !isMoneyCurrency(session.currency) || session.total <= 0) return null;
  const limit = await limitOfSpend(storage, session, gaii);
  const spent = limit === undefined ? 0 : (await spentToday(storage, session.buyerGhii))[gaii]?.[session.currency] ?? 0;
  return limitRefusal(config, gaii, session, limit, spent);
}

/** The refusal of a spend, from the agent's limit and what it has spent today; null when it fits. */
function limitRefusal(config: AimeatConfig, gaii: string, session: Spend, limit: number | undefined, spent: number): CommerceError | null {
  if (limit === undefined) {
    return new CommerceError('PURCHASE_LIMIT_NOT_SET', 403,
      `This agent has no daily purchase limit in ${session.currency}, so it cannot spend money. The owner sets one on the agent's card, or another agent of theirs that may spend and may hand out permissions does: ${cardUrl(config, gaii)}`);
  }
  if (spent + session.total <= limit) return null;
  const what = session.kind === 'hold' ? 'hold' : 'purchase';
  return new CommerceError('PURCHASE_LIMIT_REACHED', 403,
    `This ${what} would take the agent past its daily limit in ${session.currency} (spent today ${spent / 1e6}, this ${what} ${session.total / 1e6}, limit ${limit / 1e6}). The owner can change the limit on the agent's card: ${cardUrl(config, gaii)}`);
}

/**
 * Check the limit and count the amount in ONE compare-and-swap on today's record, right before the
 * money is collected: null when the agent may spend it (and it is now counted), the refusal otherwise.
 * The check and the record were two steps, so two completions in the same instant both passed and the
 * agent spent twice its limit (secaudit 2026-10, PKG-6). A collect that fails gives the amount back
 * with releaseAgentPurchase.
 */
export async function reserveAgentPurchase(
  storage: Storage, config: AimeatConfig, session: Spend,
  caller: { sub?: string; roles: string[] } | null | undefined,
): Promise<CommerceError | null> {
  const gaii = agentOf(caller);
  if (!gaii || !isMoneyCurrency(session.currency) || session.total <= 0) return null;
  const limit = await limitOfSpend(storage, session, gaii);
  let refusal: CommerceError | null = null;
  await updateRecord<SpendRecord>(storage, session.buyerGhii, SPEND_KEY,
    v => { const r = v as SpendRecord | undefined; return r && r.day === today() && r.spent && typeof r.spent === 'object' ? r : { day: today(), spent: {} }; },
    cur => {
      const spent = cur.spent[gaii]?.[session.currency] ?? 0;
      refusal = limitRefusal(config, gaii, session, limit, spent);
      if (refusal) return UNCHANGED;
      return { day: cur.day, spent: { ...cur.spent, [gaii]: { ...(cur.spent[gaii] ?? {}), [session.currency]: spent + session.total } } };
    },
    { tag: 'commerce', visibility: 'owner' });
  return refusal;
}

/** Give back a reservation whose money did not move (a declined card, a refunded fulfilment). */
export async function releaseAgentPurchase(
  storage: Storage, session: Spend, caller: { sub?: string; roles: string[] } | null | undefined,
): Promise<void> {
  const gaii = agentOf(caller);
  if (!gaii || !isMoneyCurrency(session.currency) || session.total <= 0) return;
  await updateRecord<SpendRecord>(storage, session.buyerGhii, SPEND_KEY,
    v => { const r = v as SpendRecord | undefined; return r && r.spent && typeof r.spent === 'object' ? r : { day: today(), spent: {} }; },
    cur => {
      // Yesterday's reservation is gone with yesterday's record.
      if (cur.day !== today()) return UNCHANGED;
      // Nothing counted: nothing to give back, and an erased account gets no record of it.
      const spent = cur.spent[gaii]?.[session.currency];
      if (spent === undefined) return UNCHANGED;
      return { day: cur.day, spent: { ...cur.spent, [gaii]: { ...(cur.spent[gaii] ?? {}), [session.currency]: Math.max(0, spent - session.total) } } };
    },
    { tag: 'commerce', visibility: 'owner' });
}
