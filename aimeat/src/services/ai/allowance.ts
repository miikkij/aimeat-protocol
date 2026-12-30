/**
 * @file src/services/ai/allowance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose key pays for a completion, and how much of the node's key one person may use.
 *
 *   A node can hold one OpenRouter key of its own (AIMEAT_OPENROUTER_INSTANCE_KEY) so that a person
 *   who has not brought their own can still do something on the day they arrive. That key is shared
 *   by everyone on the node, so the node — not the provider — has to decide how much of it each
 *   person may spend. The allowance record here is that decision, and it is checked BEFORE the call
 *   rather than reconciled after: a gate, not a ledger entry.
 *
 *   This is deliberately not per-user provisioning of provider keys. OpenRouter's terms are respected
 *   as written: the node runs its own product on its own key and meters its own users, and nobody is
 *   handed raw API access. Someone who wants unmetered use brings their own key, which is the
 *   recommended path and bypasses every line of this file.
 *
 *   Which key pays is decided in one place, the AI planner (services/ai/internal/route-plan.ts, reached through
 *   prepareAiCall): the person's own key, then the node's key while nodeKeyStanding says it may pay.
 * @structure
 *   - NodeKeyStanding / nodeKeyStanding() — may the node's key pay one more call: the allowance, then
 *     the operator's mode and daily limits once it is spent
 *   - debitAllowance() / countOnNodeDay() / grantAllowance() / readAllowance()
 * @usage
 *   const standing = await nodeKeyStanding(storage, config, gaii);
 *   if (!standing.mayPay) { … the free model for a call that named none, or refuse with standing.message … }
 * @version-history
 *   v1.12.1 — 2026-12-28 — On a node with a monthly amount, an account whose own amount is 0 and a visitor
 *     from another node have no allowance on an environment-key provider either (security review portion 87).
 *   v1.12.0 — 2026-12-27 — ai.node_key_account_monthly_usd: an amount per calendar month, used before the
 *     allowance; an account can have an amount of its own (consumer accounts phase 6).
 *   v1.11.1 — 2026-12-22 — nodeKeyStanding `readOnly`: asked without granting the starter (security review
 *     portion 31, round 13).
 *   v1.11.0 — 2026-12-22 — A visitor from a node whose id is one word has its record where no principal
 *     writes, as every other visitor; nodeKeyStanding answers for a test of the decision model's key
 *     (`decide-test`; security review portion 31).
 *   v1.10.0 — 2026-12-22 — An allowance the account writes while the move's claim stands is worth one
 *     starter at most; on a node whose id is one word the records stay in the accounts' own namespace,
 *     as before the move; countOnNodeDay (security review portion 31).
 *   v1.9.0 — 2026-12-22 — nodeKeyStanding takes which of the operator's keys is asked about: an
 *     environment-key provider and the decision model's key ask the account's allowance too, and only
 *     the node's OpenRouter key asks OpenRouter's balance (F-dcb0509f9a, C9).
 *   v1.8.0 — 2026-12-22 — The record lives in the account's service namespace (serviceRecords), and
 *     moveAllowancesOnce moves the existing ones: until then the account holder could write the record
 *     through a memory route and so raise what the operator's key paid for (F-26de5f11ee).
 *   2026-11-13 — AiCompletionError is imported from errors.ts, where it lives, and not through the
 *     re-export in completion.ts, which imports this file (structure programme 2026-11, unit 4).
 *   v1.7.1 — 2026-11-05 — Moved unchanged from src/services/ai-allowance.ts to src/services/ai/allowance.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.7.0 — 2026-11-04 — The allowance record is written on the version that was read
 *     (record-cas.ts updateRecord), so two processes settling one account's calls lose no debit; in one
 *     process oneAtATime still runs them in turn (codebase analysis 2026-11-03, HA stage 2).
 *   v1.6.0 — 2026-11-04 — resolveAiKey, AiKeyChoice and isOpenRouterHost are removed: nothing has
 *     called them since ae6f30957 (2026-09-28), when the planner took the decision, and a tested,
 *     exported "which key pays" that production does not use misled readers (codebase analysis
 *     2026-11-03, item A10).
 *   2026-12-29 — debitAllowance tells the person when a charge takes the allowance past a threshold
 *     (allowance-notice.ts). An empty node key is 'service-key-spent' for an account with a monthly
 *     amount: that key is the operator's, and the person has nothing to buy.
 *   v1.5.2 — 2026-11-01 — The node's key is nodeOpenRouterKey: on the own-key choice (ai.region_mode own) no shared key pays.
 *   v1.5.1 — 2026-10-31 — debitAllowance drops the cached balance of the node's key
 *     (markNodeKeyUsed), so a page after the call shows what the call left (v28 finding 9).
 *   v1.5.0 — 2026-10-29 — nodeKeyStanding asks first whether the node's key itself has money left
 *     (reason 'node-key-spent', ai/node-key-balance.ts): a customer node's balance is its key's limit
 *     on OpenRouter (UX review 2026-10-29, A1).
 *   v1.4.0 — 2026-10-25 — nodeKeyStanding says how much one more call may cost (headroomUsd, and in
 *     'limits' mode nodeHeadroomUsd), so the planner holds a call's estimate against it before the
 *     call runs (services/ai/node-key-hold.ts; secaudit2026oct22,
 *     node-key-allowance-precheck-unbounded-call-cost).
 *   v1.3.1 — 2026-10-25 — One account's allowance writes (starter grant, debit, grant) run one at a
 *     time, so calls that settle at the same moment lose no debit (secaudit2026oct22).
 *   v1.3.0 — 2026-10-05 — nodeKeyStanding(): one answer to "may the node's key pay" for the AI planner
 *     and the decision service, with the operator's mode once an allowance is spent (refuse by
 *     default, or limits per account and per node per UTC day). debitAllowance counts the day's
 *     spend per account and for the node (secaudit 2026-10, AI-1).
 *   v1.2.0 — 2026-09-28 — resolveAiKey takes `nodeKey: false` for an operation the node's key does
 *     not pay for: an image or a transcription pays from the node's key only when the operator named
 *     a node default model for it (Jouni, 2026-09-28). Text is unchanged.
 *   v1.1.0 — 2026-09-16 — The node's key goes only to OpenRouter's host. resolveAiKey takes the
 *     call's baseUrl and refuses the node key for any other address: a person with no key saved
 *     their own address and received the node's key in the Authorization header.
 *   v1.0.0 — 2026-08-16 — Initial. Before this the node had no key of its own at all: every
 *     completion spent one individual owner's key, so a person with none simply had no AI.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { readSystem, updateSystem } from '../classification/system-record.js';
import { nodeKeySpent, markNodeKeyUsed } from './node-key-balance.js';
import { tellAllowanceCrossed } from './allowance-notice.js';
import { logger } from '../../utils/logger.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { accountOf } from '../quota-record/account-scope.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { serviceRecords, moveServicePrefixOnce, isServiceNamespace, SERVICE_NAMESPACE_PREFIX, type FromOwnNamespace, type ServiceRecords } from '../service-records.js';

/**
 * One person's standing on the node's key. The node's own record, in the account's service namespace:
 * the balance decides what the operator's key pays for, so neither an app nor the account holder in
 * person writes it. The account's data export carries it and its erasure removes it.
 */
export interface AllowanceRecord {
  /** Total ever granted, in USD. Free starter plus everything bought. */
  granted_usd: number;
  /** Total ever spent against the node's key. */
  spent_usd: number;
  /** Whether the free starter grant has been applied, so it is applied once and not once per read. */
  free_granted: boolean;
  updated_at: string;
  /** The UTC day `day_spent_usd` counts, for the operator's daily limit per account (nodeKeyStanding). */
  day?: string;
  /** What this account's calls cost the node's key on `day`. */
  day_spent_usd?: number;
  /** The UTC month (`2026-12`) `month_spent_usd` counts. Written only while the account has a monthly amount. */
  month?: string;
  /** What this account's calls took from its monthly amount in `month`. */
  month_spent_usd?: number;
}

/** The record as it is read: with the account's monthly amount as it is now, which is a setting and not stored here. */
export interface AllowanceView extends AllowanceRecord {
  /** What the calls of a calendar month may cost before the allowance is used, in USD. 0: no monthly amount. */
  monthly_usd: number;
}

/**
 * Whether the node's key may pay one more call for a person (nodeKeyStanding). One answer for every
 * caller that spends the node's key: the AI planner (services/ai/internal/route-plan.ts) and the decision
 * service (services/decide/service.ts).
 */
export interface NodeKeyStanding {
  /** What is left of the person's allowance, in USD. */
  remainingUsd: number;
  /** The node's key may pay. With an allowance left, always; once it is spent, by the operator's mode. */
  mayPay: boolean;
  /**
   * What one more call may cost this account on the node's key: what is left of the allowance, or in
   * 'limits' mode once it is spent, what is left of the account's daily limit. The planner holds a
   * call's estimate against it (services/ai/node-key-hold.ts).
   */
  headroomUsd?: number;
  /** In 'limits' mode once the allowance is spent: what is left of the node-wide daily limit. */
  nodeHeadroomUsd?: number;
  /** Why it may not. */
  reason?: 'allowance-spent' | 'month-spent' | 'account-daily-limit' | 'node-daily-limit' | 'node-key-spent' | 'service-key-spent';
  /** With 'month-spent': the day the monthly amount is full again (UTC). */
  fullAgain?: string;
  /** The sentence the caller is told. */
  message?: string;
  /** No allowance applies (a provider key on a node that gives none): the caller holds nothing. */
  unlimited?: boolean;
}

/**
 * Which of the operator's keys is asked about. `openrouter` is the node's own OpenRouter key, whose
 * balance OpenRouter keeps (ai/node-key-balance.ts). `decide` is the node's key at the decision model,
 * and `provider` a provider the operator set with an environment key. `decide-test` is the decision
 * model's key when a person only asks whether it works. OpenRouter knows nothing of those three, so
 * its balance is not asked for them.
 */
export type OperatorKey = 'openrouter' | 'decide' | 'decide-test' | 'provider';

/** The records' prefix; the key after it is the account the allowance belongs to. */
const ALLOWANCE_PREFIX = 'ai-usage.allowance.';

function empty(): AllowanceRecord {
  return { granted_usd: 0, spent_usd: 0, free_granted: false, updated_at: new Date().toISOString() };
}

/** An amount in USD as a grant or a call writes it: a finite number, never below 0. */
function usd(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

function parseAllowance(v: unknown): AllowanceRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Partial<AllowanceRecord>;
  return {
    ...o,
    granted_usd: usd(o.granted_usd), spent_usd: usd(o.spent_usd), free_granted: o.free_granted === true,
    updated_at: typeof o.updated_at === 'string' ? o.updated_at : new Date().toISOString(),
    ...(o.day_spent_usd !== undefined ? { day_spent_usd: usd(o.day_spent_usd) } : {}),
    ...(o.month_spent_usd !== undefined ? { month_spent_usd: usd(o.month_spent_usd) } : {}),
  };
}

/** Is `ghii` an account of this node, and not a visitor from another one? */
function accountOfThisNode(config: Pick<AimeatConfig, 'nodeId'>, ghii: string): boolean {
  return ghii.slice(ghii.lastIndexOf('@') + 1) === config.nodeId;
}

/**
 * An allowance found in the account's own namespace, where it was until 2026-12-22. One written after
 * this node first tried the move is the account's own claim: it counts for no more than the starter
 * this node gives, and with the starter given, so what it can bring is one starter, once. It is not
 * read as nothing, because the starter would then be granted on top of what the account had spent.
 */
function fromAccountMemory(config: Pick<AimeatConfig, 'chatFreeAllowanceUsd'>): FromOwnNamespace {
  return (value, row) => {
    const rec = row.late ? parseAllowance(value) : null;
    if (!rec) return value;
    return { ...rec, granted_usd: Math.min(rec.granted_usd, rec.spent_usd + usd(Number(config.chatFreeAllowanceUsd))), free_granted: true };
  };
}

/**
 * The allowance records, in the accounts' service namespaces (services/service-records.ts), where no
 * memory route writes. Until moveAllowancesOnce has run on this node, an account of this node with no
 * record there is read from its own namespace; a visitor's never is, because the step's record is on
 * this node and a visitor's identity names another one. On a node whose id is one word (`localhost`)
 * the records of its own accounts stay in the accounts' own namespace.
 */
function allowances(storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'chatFreeAllowanceUsd'>, ghii: string): ServiceRecords<AllowanceRecord> {
  return serviceRecords<AllowanceRecord>(storage, ALLOWANCE_PREFIX, {
    parse: parseAllowance, legacyOwnerNamespace: accountOfThisNode(config, ghii),
    fromOwnNamespace: fromAccountMemory(config), ownNamespaceWithoutServiceOne: config.nodeId,
  });
}

/** One account's record, or null when it has none. An agent's allowance is its owner's. */
function storedAllowance(storage: Storage, config: AimeatConfig, gaii: string): Promise<AllowanceRecord | null> {
  const account = ownerGhiiOf(gaii);
  return allowances(storage, config, account).get(account, account);
}

/**
 * Move every allowance from the account's own namespace, where the account holder could write it, into
 * its service namespace, once per node (server-bootstrap/once-only-keep-steps.ts). The value moves as
 * it is: the record does not say who wrote it, so a balance its account raised before the update
 * cannot be told from a granted one. The accounts whose granted total is above this node's starter,
 * the only grant any code makes, are named in the log for the operator.
 */
export async function moveAllowancesOnce(
  storage: Storage, config: AimeatConfig,
): Promise<{ ran: boolean; moved: number; kept: number }> {
  const out = await moveServicePrefixOnce(storage, config, ALLOWANCE_PREFIX, { visitors: true, fromOwnNamespace: fromAccountMemory(config) });
  if (!out.ran || !out.moved) return out;
  const starter = usd(Number(config.chatFreeAllowanceUsd));
  const above = (await storage.listAllMemory({ prefix: ALLOWANCE_PREFIX, archived: 'include' })).items
    .filter(r => isServiceNamespace(r.ownerGaii))
    .map(r => ({ account: r.ownerGaii.slice(SERVICE_NAMESPACE_PREFIX.length), rec: parseAllowance(r.value) }))
    .filter(r => r.rec && r.rec.granted_usd > starter + 1e-9);
  if (above.length) {
    logger.warn(`[allowance] ${above.length} account(s) hold a larger allowance on the node's key than the starter this node gives now ($${starter.toFixed(2)}). `
      + 'An earlier, larger starter explains it, or the account wrote it before allowances became the node\'s own record.',
    { accounts: above.map(r => ({ account: r.account, granted_usd: r.rec!.granted_usd, spent_usd: r.rec!.spent_usd })) });
  }
  return out;
}

/**
 * The allowance writes in flight, per storage and account. Every read-modify-write of one account's
 * record (the starter grant, a debit, a grant) runs after the one before it on this node: two calls
 * that settled at the same moment both started from the same spent_usd, and the second write
 * discarded the first debit (secaudit2026oct22). Same pattern as recordAiUsage.
 */
const allowanceWrites = new WeakMap<Storage, Map<string, Promise<unknown>>>();

async function oneAtATime<T>(storage: Storage, gaii: string, fn: () => Promise<T>): Promise<T> {
  let pending = allowanceWrites.get(storage);
  if (!pending) { pending = new Map(); allowanceWrites.set(storage, pending); }
  const previous = pending.get(gaii) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  pending.set(gaii, next);
  try { return await next; } finally { if (pending.get(gaii) === next) pending.delete(gaii); }
}

/** The monthly amount of the account behind `gaii`. An account of another node has none: anyone can make one there. */
async function monthlyUsdOf(storage: Storage, config: AimeatConfig, gaii: string): Promise<number> {
  return accountOf(gaii, config.nodeId) === null ? 0 : usd((await limitsFor({ storage, config }, gaii)).aiNodeKeyAccountMonthlyUsd);
}

/** Read the allowance, applying the node's free starter grant the first time it is asked for. */
export async function readAllowance(
  storage: Storage, config: AimeatConfig, gaii: string,
): Promise<AllowanceView> {
  const monthly_usd = await monthlyUsdOf(storage, config, gaii);
  const rec = await storedAllowance(storage, config, gaii);
  const free = Number(config.chatFreeAllowanceUsd) || 0;
  if (free > 0 && !(rec ?? empty()).free_granted) return { ...await oneAtATime(storage, gaii, () => readAllowanceInTurn(storage, config, gaii)), monthly_usd };
  return { ...rec ?? empty(), monthly_usd };
}

/** readAllowance for a caller already in the account's turn (oneAtATime): reads again and seeds. */
async function readAllowanceInTurn(
  storage: Storage, config: AimeatConfig, gaii: string,
): Promise<AllowanceRecord> {
  const free = Number(config.chatFreeAllowanceUsd) || 0;
  const stored = await storedAllowance(storage, config, gaii);
  if (!(free > 0) || stored?.free_granted) return stored ?? empty();
  let seededNow = false;
  const out = await changeAllowance(storage, config, gaii, current => {
    seededNow = false;
    // Another process granted it between the read above and this write.
    if (current.free_granted) return current;
    seededNow = true;
    return { ...current, granted_usd: current.granted_usd + free, free_granted: true, updated_at: new Date().toISOString() };
  });
  if (seededNow) logger.info(`[allowance] gaii=${gaii} free starter grant $${free.toFixed(2)}`);
  return out;
}

/**
 * Change one account's allowance record on the version that was read (ServiceRecords.update): a write
 * another process made in between is read again and the change applied to it, so no debit or grant is
 * lost when two processes settle calls of one account at the same moment. Within a process
 * oneAtATime already runs them in turn. Until 2026-11-04 the write was a plain set of the copy read
 * before it (codebase analysis 2026-11-03, HA stage 2).
 *
 * The first write of an account continues from what storedAllowance reads, so an account whose old
 * record has not moved yet keeps its standing.
 */
async function changeAllowance(
  storage: Storage, config: AimeatConfig, gaii: string, change: (current: AllowanceRecord) => AllowanceRecord,
): Promise<AllowanceRecord> {
  const account = ownerGhiiOf(gaii);
  const before = await storedAllowance(storage, config, gaii);
  return allowances(storage, config, account).update(account, account, live => change(live ?? before ?? empty()));
}

/** What is left of what was granted. Never negative: a call may overshoot by its own cost. */
const grantLeft = (rec: AllowanceRecord): number => Math.max(0, rec.granted_usd - rec.spent_usd);

/** What the account's calls took from its monthly amount in the current UTC month. */
export const monthSpentOf = (rec: AllowanceRecord): number => (rec.month === utcMonth() ? rec.month_spent_usd ?? 0 : 0);

/** What is left to spend on the node's key: of this month's amount, and of what was granted. */
export function remainingOf(rec: AllowanceView): number {
  return Math.max(0, rec.monthly_usd - monthSpentOf(rec)) + grantLeft(rec);
}

/** What remainingOf is a part of: everything granted, or with a monthly amount that amount and what is left of the grant. */
export function allowanceLimitOf(rec: AllowanceView): number {
  return rec.monthly_usd > 0 ? rec.monthly_usd + grantLeft(rec) : rec.granted_usd;
}

/** The UTC day a spend counts toward. */
function utcDay(at = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/** The UTC month a spend counts toward. */
const utcMonth = (at = new Date()): string => at.toISOString().slice(0, 7);

/** The first day of the next UTC month, when a monthly amount is full again. */
function nextMonthStart(at = new Date()): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/** What all accounts' calls cost the node's key on one UTC day, under system@<node>. */
const NODE_DAY_KEY = 'ai-usage.node-day';
interface NodeDay { day: string; spent_usd: number }
function parseNodeDay(v: unknown): NodeDay {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<NodeDay>;
  return { day: typeof o.day === 'string' ? o.day : '', spent_usd: typeof o.spent_usd === 'number' && o.spent_usd > 0 ? o.spent_usd : 0 };
}

/**
 * May the node's key pay one more call for `gaii`? While this month's amount (when the account has one,
 * ai.node_key_account_monthly_usd) or the person's allowance lasts, yes. Once it is
 * spent the operator's mode decides (config.aiNodeKeyWhenSpent): 'refuse' pays for nothing more,
 * whatever model the call names; 'limits' keeps paying while the account's spend today and all
 * accounts' spend today stay under the operator's two daily limits. Before 2026-10-05 a text call
 * that named its model kept spending the node's key with no limit but the person's own daily budget
 * (secaudit 2026-10, AI-1; Jouni: the operator decides, and sets limits when they want limits).
 *
 * The daily figures are counted after each call (debitAllowance), so calls running side by side can
 * pass the limit by what they cost together; the limit stops the next call, not one in flight.
 *
 * For `key: 'provider'` (OperatorKey) the same allowance and the same mode decide, with one
 * difference: on a node that gives nobody an allowance (no starter and no monthly amount, none granted
 * to this account, and the mode is 'refuse') the key is open, because there the operator set the provider
 * for the node's people and no allowance exists that could be spent. On a node that gives a monthly
 * amount, an account whose own amount is 0 has none, on this key as on the node's. Until 2026-12-22
 * these keys asked nothing, so an account with a spent allowance kept spending them (security review
 * portion 31, F-dcb0509f9a).
 * `key: 'decide-test'` is answered the same way, so on such a node a person can still ask whether the
 * node's decision key works.
 *
 * `readOnly`: the starter is not granted, so nothing is written. For a call that asks again after its
 * plan granted it: the account may have been removed in between, and a grant would write under its name.
 */
export async function nodeKeyStanding(
  storage: Storage, config: AimeatConfig, gaii: string, key: OperatorKey = 'openrouter', { readOnly = false } = {},
): Promise<NodeKeyStanding> {
  // The money the key itself has, as OpenRouter keeps it, comes first: on a customer node it is the
  // balance the owner bought, and the allowance below is set high on purpose (ai/node-key-balance.ts).
  if (key === 'openrouter' && await nodeKeySpent(config)) {
    // An account with a monthly amount uses the operator's key: it bought nothing that ran out.
    if (await monthlyUsdOf(storage, config, gaii) > 0) {
      return { remainingUsd: 0, mayPay: false, reason: 'service-key-spent',
        message: 'The AI of this service is paused: its shared key has no money left. The people who run the service have been told. Your own allowance is not used meanwhile. You can set your own key in your AI settings.' };
    }
    return { remainingUsd: 0, mayPay: false, reason: 'node-key-spent',
      message: 'The AI allowance this node bought is used up. The owner buys more, sets their own key in their AI settings, or turns on the free model.' };
  }
  const rec: AllowanceView = readOnly
    ? { ...await storedAllowance(storage, config, gaii) ?? empty(), monthly_usd: await monthlyUsdOf(storage, config, gaii) }
    : await readAllowance(storage, config, gaii);
  // `config` holds the node's own amount: an account whose amount is 0, or a visitor, on a node that gives one has none left.
  const nodeGivesNothing = !(config.aiNodeKeyAccountMonthlyUsd > 0) && config.aiNodeKeyWhenSpent !== 'limits';
  if ((key === 'provider' || key === 'decide-test') && nodeGivesNothing && !(rec.granted_usd > 0) && !(rec.monthly_usd > 0)) {
    return { remainingUsd: 0, mayPay: true, unlimited: true };
  }
  const remaining = remainingOf(rec);
  if (remaining > 0) return { remainingUsd: remaining, mayPay: true, headroomUsd: remaining };
  if (config.aiNodeKeyWhenSpent !== 'limits') {
    if (rec.monthly_usd > 0) {
      return { remainingUsd: 0, mayPay: false, reason: 'month-spent', fullAgain: nextMonthStart(),
        message: `This month's AI amount on this node ($${rec.monthly_usd.toFixed(2)}) is used up. It is full again on ${nextMonthStart()} (UTC), or set your own key in your AI settings.` };
    }
    return { remainingUsd: 0, mayPay: false, reason: 'allowance-spent',
      message: 'Your allowance on this node is used up. Add more, or set your own key in your AI settings.' };
  }
  const today = utcDay();
  const mine = rec.day === today ? rec.day_spent_usd ?? 0 : 0;
  if (mine >= config.aiNodeKeyAccountDailyUsd) {
    return { remainingUsd: 0, mayPay: false, reason: 'account-daily-limit',
      message: `Your allowance on this node is used up, and your account has reached today's limit on the node's key ($${config.aiNodeKeyAccountDailyUsd.toFixed(2)}). It opens again tomorrow (UTC), or set your own key in your AI settings.` };
  }
  const node = parseNodeDay((await readSystem(storage, config.nodeId, NODE_DAY_KEY))?.value);
  const nodeToday = node.day === today ? node.spent_usd : 0;
  if (nodeToday >= config.aiNodeKeyNodeDailyUsd) {
    return { remainingUsd: 0, mayPay: false, reason: 'node-daily-limit',
      message: 'Your allowance on this node is used up, and the node\'s shared key has reached today\'s limit. It opens again tomorrow (UTC), or set your own key in your AI settings.' };
  }
  return { remainingUsd: 0, mayPay: true,
    headroomUsd: config.aiNodeKeyAccountDailyUsd - mine, nodeHeadroomUsd: config.aiNodeKeyNodeDailyUsd - nodeToday };
}

/**
 * Add a call's cost to what all accounts together cost the node's key today, for the node-wide daily
 * limit. Compare-and-swap, because every account writes this one record. debitAllowance does it for an
 * account; alone it is for a call whose account is gone, which has nobody to debit.
 */
export async function countOnNodeDay(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, costUsd: number): Promise<void> {
  if (!(costUsd > 0)) return;
  const today = utcDay();
  await updateSystem(storage, config.nodeId, NODE_DAY_KEY, parseNodeDay,
    cur => ({ day: today, spent_usd: (cur.day === today ? cur.spent_usd : 0) + costUsd }), null, 'ai-allowance');
}

/**
 * Charge the node's key. Only ever called after a call that actually used it, so a person's own key
 * never touches the balance.
 *
 * The cost is taken from this month's amount first, then from what was granted. What a call costs past
 * both stays on the month, so it is no debt against an amount granted later.
 *
 * Best-effort by design: the call has happened and the money is spent, so a failure to record must
 * not turn a served answer into an error. It is logged loudly, because an operator seeing this knows
 * spend is happening that the balance will not show.
 *
 * `provider` is the id of the provider whose key the operator paid with; left out, it is the node's
 * OpenRouter key.
 */
export async function debitAllowance(
  storage: Storage, config: AimeatConfig, gaii: string, costUsd: number, provider?: string,
): Promise<AllowanceView | null> {
  if (!(costUsd > 0)) return null;
  // The key's own balance moved too: the next page that shows it reads it again.
  markNodeKeyUsed(provider);
  try {
    const today = utcDay();
    const monthly_usd = await monthlyUsdOf(storage, config, gaii);
    // The record the charge was made on: the last one the write read.
    let charged: AllowanceRecord | undefined;
    const next = await oneAtATime(storage, gaii, async () => {
      await readAllowanceInTurn(storage, config, gaii);
      return changeAllowance(storage, config, gaii, rec => {
        charged = rec;
        const monthSpent = monthSpentOf(rec);
        const fromGrant = monthly_usd > 0
          ? Math.min(grantLeft(rec), Math.max(0, costUsd - Math.max(0, monthly_usd - monthSpent)))
          : costUsd;
        return {
          ...rec,
          spent_usd: rec.spent_usd + fromGrant,
          day: today,
          day_spent_usd: (rec.day === today ? rec.day_spent_usd ?? 0 : 0) + costUsd,
          ...(monthly_usd > 0 ? { month: utcMonth(), month_spent_usd: monthSpent + costUsd - fromGrant } : {}),
          updated_at: new Date().toISOString(),
        };
      });
    });
    await countOnNodeDay(storage, config, costUsd);
    const after: AllowanceView = { ...next, monthly_usd };
    if (charged) {
      const level = (rec: AllowanceView) => ({ left: remainingOf(rec), limit: allowanceLimitOf(rec) });
      await tellAllowanceCrossed(storage, config, gaii, level({ ...charged, monthly_usd }), level(after), monthly_usd > 0)
        .catch((err: unknown) => logger.warn('[allowance] the person was not told about their allowance', { gaii, error: String(err) }));
    }
    return after;
  } catch (err) {
    logger.warn('[allowance] debit failed; the node key was used and the balance will not show it', {
      gaii, costUsd, error: String(err),
    });
    return null;
  }
}

/**
 * Add to someone's allowance. The one function a purchase, an operator gift or a refund calls, so
 * there is a single place to look when a balance is wrong.
 */
export async function grantAllowance(
  storage: Storage, config: AimeatConfig, gaii: string, amountUsd: number, source: string,
): Promise<AllowanceView> {
  if (!(amountUsd > 0)) throw new AiCompletionError('INVALID_BODY', 400, 'A grant must be a positive amount.');
  const stored = await oneAtATime(storage, gaii, async () => {
    await readAllowanceInTurn(storage, config, gaii);
    return changeAllowance(storage, config, gaii, rec => ({
      ...rec,
      granted_usd: rec.granted_usd + amountUsd,
      updated_at: new Date().toISOString(),
    }));
  });
  const next = { ...stored, monthly_usd: await monthlyUsdOf(storage, config, gaii) };
  logger.info(`[allowance] gaii=${gaii} granted $${amountUsd.toFixed(2)} (${source}); balance $${remainingOf(next).toFixed(2)}`);
  return next;
}
