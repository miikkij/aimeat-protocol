/**
 * @file src/commerce/commerce-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure does to the commerce records that name the person and that somebody
 *   else keeps. An account name is released for reuse when its account is erased (decision 2026-08-10), and
 *   these records name a person by `name@node`, so the next person to register the name was the seller whose
 *   revenue an old split divides, a beneficiary of somebody's split, and the party of old bookings
 *   (security review portion 43, F-f6de789c9a, F-a96b89f7f4).
 *
 *   THE RULE, per record:
 *   - the person's own revenue splits (service namespace `beneficiary-split`, `bensplit.<hash>`): deleted.
 *     They divide the revenue of a seller who is gone;
 *   - another seller's split that names the person: the person leaves it. A beneficiary row goes, and a role
 *     stays with nobody in it, so its percent stays with the seller. The seller is told, because what
 *     leaves their revenue changes;
 *   - a subscription plan of another account's extension that names the person as a payee
 *     (`subscription.plans`): the person leaves it, and the extension's owner is told in the same way;
 *   - the shares booked to the person (`commerce.benefit.`): each is the seller's booking of what they owed
 *     and paid too, so the record moves to the erasure's pseudonym instead of going with the person's
 *     memory. An unpaid share stays unpaid there: no account may be paid under a pseudonym;
 *   - every other account's commerce record that names the person as seller, buyer, payer or beneficiary
 *     (PARTY_PREFIXES): a booking the law asks its holder to keep, so it stays, and the person's identity
 *     and those of their agents become the pseudonym.
 *   A product's coordinate that holds the seller's name (`apptool:alice/shop.html`) stays as it was sold:
 *   it is the name of the product in the buyer's bookings, and no read finds an account by it.
 *
 *   ERASURES FROM BEFORE 2026-12-23 are handled once at start (settleCommerceOfOlderErasuresOnce), on
 *   positive evidence: an erasure in the node's list of data subject requests, or a split or booking whose
 *   seller registered after it was written. A beneficiary whose erasure is not in the list is left: the
 *   seller may have named the account before the person registered it.
 * @structure PARTY_PREFIXES · SplitLeft · eraseCommerceNames() · tellSplitProviders() ·
 *   settleCommerceOfOlderErasuresOnce()
 * @usage const c = await eraseCommerceNames(storage, ghii, pseudonym);   // before the person's memory goes
 * @version-history
 *   v1.2.0 — 2026-12-26 — The settling keeps the stored time of a split and a plans record, so one that names
 *     two erased people loses both (security review portion 77).
 *   v1.1.0 — 2026-12-26 — The settling may run while the node serves: a split or a plan that its seller
 *     stores meanwhile is judged again on the fresh record (security review portion 77).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-f6de789c9a, F-a96b89f7f4).
 */
import type { AimeatConfig } from '../config.js';
import type { MemoryRecord, Storage } from '../storage/interface.js';
import { heldSince } from '../services/account/instance.js';
import { readDoc } from '../services/compliance/docs.js';
import { notify } from '../services/notify.js';
import { claimOnceOnlyStep } from '../services/once-only-step.js';
import { CAS_ATTEMPTS, casPause, updateMemoryRecord, updateRecord, UNCHANGED } from '../services/record-cas.js';
import { ERASED_PARTY_PREFIX, erasedPartyPseudonym } from '../storage/erased-party.js';
import { localAccountName } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';
import { isSameAccount } from '../utils/same-account.js';
import { NS_BENEFICIARY_SPLIT, type BeneficiarySplit } from './beneficiary-split.js';
import { PLANS_KEY, type SubscriptionPlan } from './subscriptions.js';

const SPLIT_PREFIX = 'bensplit.';
const BENEFIT_PREFIX = 'commerce.benefit.';

/** The records of other accounts and of the operator that name the parties of a sale. */
export const PARTY_PREFIXES: readonly string[] = [
  BENEFIT_PREFIX, 'commerce.payable.', 'commerce.platform-fee.', 'commerce.possible.', 'commerce.undelivered.',
  'commerce.order.', 'commerce.session.', 'commerce.subscription.', 'commerce.hold-in.', 'commerce.hold.',
];

/** The record under `system@<nodeId>` that says this node has settled its older erasures. */
export const OLDER_ERASURES_KEY = 'migrations.secaudit-portion43.commerce-of-older-erasures';

/** A seller whose split lost a beneficiary, to be told after the erasure's commit. */
export interface SplitLeft { provider: string; capability: string }

/** Whether `value` is the account `ghii` or an agent or app that acts for it (`bot#alice@node`). */
const isPersons = (value: string, ghii: string): boolean => value === ghii || value.endsWith(`#${ghii}`);

/** The time a stored object says it was made, or null. */
function timeOf(o: Record<string, unknown>): number | null {
  for (const field of ['at', 'createdAt', 'created_at', 'started_at']) {
    const ms = typeof o[field] === 'string' ? Date.parse(o[field]) : NaN;
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * `value` with every identity of the person as the pseudonym: a text that IS the identity, never a part of
 * a longer text, and the bare account name in a field that names an owner (`buyerOwner`). `before` limits it
 * to what was made earlier than that; a part without a time of its own has the time of what holds it.
 */
function renamed(value: unknown, ghii: string, pseudonym: string, before: number, made: number, field = ''): unknown {
  if (typeof value === 'string') {
    const names = isPersons(value, ghii) || (/owner$/i.test(field) && value === localAccountName(ghii));
    return names && made < before ? pseudonym : value;
  }
  if (Array.isArray(value)) return value.map(v => renamed(v, ghii, pseudonym, before, made, field));
  if (!value || typeof value !== 'object') return value;
  const o = value as Record<string, unknown>;
  const at = timeOf(o) ?? made;
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, renamed(v, ghii, pseudonym, before, at, k)]));
}

/**
 * Delete a listed split while `goes` says so of it, and only on the version that was read: one its seller
 * stored meanwhile is read again and asked again. Throws when it changed at every try.
 */
async function deleteSplitWhile(storage: Storage, listed: MemoryRecord, goes: (split: BeneficiarySplit) => Promise<boolean>): Promise<boolean> {
  let rec: MemoryRecord | null = listed;
  for (let tries = 0; tries < CAS_ATTEMPTS; tries++) {
    if (!rec || !await goes(rec.value as BeneficiarySplit)) return false;
    if (await storage.deleteMemoryIfVersion(NS_BENEFICIARY_SPLIT, listed.key, rec.version)) return true;
    rec = await storage.getMemory(NS_BENEFICIARY_SPLIT, listed.key);
  }
  throw new Error('a revenue split changed at every try; try again');
}

/**
 * Take the person out of an extension's subscription plans that were stored before `before`, on the version
 * that was read. Answers the titles of the plans they left. Throws when the record changed at every try.
 */
async function leavePlans(storage: Storage, ownerGaii: string, ghii: string, before: number): Promise<string[]> {
  for (let tries = 0; tries < CAS_ATTEMPTS; tries++) {
    if (tries) await casPause(tries - 1);
    const rec = await storage.getMemory(ownerGaii, PLANS_KEY);
    const value = rec?.value as { plans?: unknown } | null | undefined;
    if (!rec || !(Date.parse(rec.updatedAt) < before) || !Array.isArray(value?.plans)) return [];
    const titles: string[] = [];
    const plans = (value.plans as Array<Partial<SubscriptionPlan> | null>).map((p) => {
      if (!Array.isArray(p?.beneficiaries) || !p.beneficiaries.some(b => b?.ghii === ghii)) return p;
      titles.push(String(p.title || p.id || ownerGaii.slice('ext:'.length)).slice(0, 200));
      return { ...p, beneficiaries: p.beneficiaries.filter(b => b?.ghii !== ghii) };
    });
    if (!titles.length) return [];
    const updatedAt = before === Infinity ? new Date().toISOString() : rec.updatedAt;
    if (await storage.setMemoryIfVersion({ ...rec, value: { ...value, plans }, version: rec.version + 1, updatedAt }, rec.version)) return titles;
  }
  throw new Error('the subscription plans of an extension changed at every try; try again');
}

/**
 * Take the person out of the commerce records other accounts keep, delete their own splits and move the
 * shares booked to them. Run it before the person's own memory is deleted. `before` (ms) limits it to what
 * was written earlier than that, for an erasure that ran before this existed; the person's own records went
 * with that erasure, so nothing is moved then. A split and a plans record keep their stored time then: the
 * time says when the seller decided on them, and the next older erasure is judged by it.
 */
export async function eraseCommerceNames(
  storage: Storage, ghii: string, pseudonym: string, before = Infinity,
): Promise<{ splits: number; left: SplitLeft[]; records: number }> {
  const out = { splits: 0, left: [] as SplitLeft[], records: 0 };
  const settling = before !== Infinity;

  for (const row of await storage.listAllMemoryByKeyShape(SPLIT_PREFIX, '', { valueContains: ghii })) {
    if (row.ownerGaii !== NS_BENEFICIARY_SPLIT) continue;
    const split = row.value as BeneficiarySplit;
    // A split that was written again after an older erasure is the present holder's own decision.
    const older = (s: BeneficiarySplit | null) => Date.parse(s?.updatedAt ?? row.updatedAt) < before;
    if (!older(split)) continue;
    if (split.providerGhii === ghii) {
      if (await deleteSplitWhile(storage, row, async s => older(s))) out.splits++;
      continue;
    }
    let left = false;
    await updateRecord<BeneficiarySplit | null>(storage, NS_BENEFICIARY_SPLIT, row.key, v => (v as BeneficiarySplit | null) ?? null, (cur) => {
      left = !!cur && older(cur) && [...(cur.beneficiaries ?? []), ...(cur.roles ?? [])].some(r => r.ghii === ghii);
      if (!cur || !left) return UNCHANGED;
      return {
        ...cur, beneficiaries: (cur.beneficiaries ?? []).filter(b => b.ghii !== ghii),
        roles: (cur.roles ?? []).map(r => (r.ghii === ghii ? { ...r, ghii: null } : r)),
        updatedAt: settling ? cur.updatedAt ?? row.updatedAt : new Date().toISOString(),
      };
    }, { tag: 'beneficiary-split' });
    if (left) out.left.push({ provider: split.providerGhii, capability: split.capabilityLabel ?? `${split.ext}/${split.action}` });
  }

  for (const row of await storage.listAllMemoryByKeyShape(PLANS_KEY, '', { valueContains: ghii })) {
    if (row.key !== PLANS_KEY || !row.ownerGaii.startsWith('ext:') || !(Date.parse(row.updatedAt) < before)) continue;
    const ext = row.ownerGaii.slice('ext:'.length);
    const seller = (await storage.getExtension(ext))?.installedBy ?? null;
    // The person's own extension goes with the account.
    if (isSameAccount(seller, ghii)) continue;
    const titles = await leavePlans(storage, row.ownerGaii, ghii, before);
    if (seller) for (const title of titles) out.left.push({ provider: seller.includes('@') ? seller : `${seller}${ghii.slice(ghii.lastIndexOf('@'))}`, capability: title });
  }

  if (before === Infinity) {
    for (const rec of await storage.listMemory(ghii, { prefix: BENEFIT_PREFIX })) {
      if (await storage.createMemoryIfAbsent({ ...rec, ownerGaii: pseudonym, version: 1 })) out.records++;
    }
  }

  for (const prefix of PARTY_PREFIXES) {
    for (const row of await storage.listAllMemoryByKeyShape(prefix, '', { valueContains: ghii, includeArchived: true })) {
      // The person's own records and their agents' go with the account.
      if (isPersons(row.ownerGaii, ghii)) continue;
      const written = await updateMemoryRecord(storage, row.ownerGaii, row.key, (rec) => {
        if (!rec) return UNCHANGED;
        const value = renamed(rec.value, ghii, pseudonym, before, Date.parse(rec.createdAt));
        return JSON.stringify(value) === JSON.stringify(rec.value) ? UNCHANGED : { value };
      });
      if (written) out.records++;
    }
  }
  return out;
}

/** Tell each seller, once per split, that an account left it. After the commit: a notice never stops an erasure. */
export async function tellSplitProviders(storage: Storage, left: SplitLeft[]): Promise<void> {
  for (const l of left) {
    await notify(storage, l.provider, {
      type: 'revenue_split_changed', title: `An account left your revenue split of ${l.capability}`,
      body: `An account that got a share of ${l.capability} was deleted, so it is no longer in the split. The other accounts share its part, or the part stays with you. Shares booked before this stay in your books.`,
      i18n: { key: 'revenue_split_member_left', vars: { capability: l.capability } },
      link: '/v1/profile?tab=wallet',
    }).catch(err => logger.warn('commerce erasure: a seller was not told that an account left a split', { error: String(err) }));
  }
}

/**
 * Once per node: the splits and bookings that erasures from before 2026-12-23 left under a freed name.
 * Throws when a write fails and leaves no record then, so the next start tries again; every write is one a
 * second run repeats without a change.
 */
export async function settleCommerceOfOlderErasuresOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ erasures: number; splits: number; left: number; records: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, OLDER_ERASURES_KEY);
  if (!claim) return null;
  const out = { erasures: 0, splits: 0, left: 0, records: 0 };
  try {
    const mine = `@${config.nodeId}`;
    const logged = (await readDoc(storage, config.nodeId, 'requests', { kind: 'node' })).items
      .filter(r => r.kind === 'erasure' && r.auto === true && r.subject && !r.subject.includes('@') && Number.isFinite(Date.parse(r.closedAt ?? '')))
      .sort((a, b) => Date.parse(a.closedAt!) - Date.parse(b.closedAt!));
    const told: SplitLeft[] = [];
    for (const r of logged) {
      const c = await eraseCommerceNames(storage, `${r.subject}${mine}`, erasedPartyPseudonym(), Date.parse(r.closedAt!));
      out.erasures++; out.splits += c.splits; out.records += c.records; told.push(...c.left);
    }

    // A split and a booking can only be written for a seller who has an account, so one that is older than
    // the account of that name was an earlier holder's.
    const seller = async (ghii: unknown, at: string): Promise<boolean> =>
      typeof ghii !== 'string' || !ghii.endsWith(mine) || ghii.startsWith(ERASED_PARTY_PREFIX) || await heldSince(storage, ghii, at);
    for (const row of await storage.listAllMemoryByKeyShape(SPLIT_PREFIX, '')) {
      if (row.ownerGaii !== NS_BENEFICIARY_SPLIT) continue;
      if (await deleteSplitWhile(storage, row, async split => !await seller(split.providerGhii, split.updatedAt ?? row.updatedAt))) out.splits++;
    }
    const pseudonyms = new Map<string, string>();
    for (const row of await storage.listAllMemoryByKeyShape(BENEFIT_PREFIX, '', { includeArchived: true })) {
      const gone = new Set<string>();
      for (const e of entriesIn(row.value)) if (!await seller(e.fromGhii, e.at ?? row.createdAt)) gone.add(`${e.fromGhii}|${e.at}`);
      if (!gone.size) continue;
      const written = await updateMemoryRecord(storage, row.ownerGaii, row.key, (rec) => {
        const items = entriesIn(rec?.value);
        if (!rec || !items.some(e => gone.has(`${e.fromGhii}|${e.at}`))) return UNCHANGED;
        return { value: { ...(rec.value as Record<string, unknown>), items: items.map((e) => {
          if (!gone.has(`${e.fromGhii}|${e.at}`)) return e;
          const name = String(e.fromGhii);
          if (!pseudonyms.has(name)) pseudonyms.set(name, erasedPartyPseudonym());
          return { ...e, fromGhii: pseudonyms.get(name)! };
        }) } };
      });
      if (written) out.records++;
    }
    out.left = told.length;
    await claim.finish({ at: new Date().toISOString(), ...out });
    await tellSplitProviders(storage, told);
    if (out.splits + out.left + out.records) logger.info('commerce erasure: the splits and bookings of older erasures were settled', out);
    return out;
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** The entries of one share record, whatever else it holds. */
function entriesIn(value: unknown): Array<Record<string, unknown> & { fromGhii?: unknown; at?: string }> {
  const items = (value as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? items as Array<Record<string, unknown> & { at?: string }> : [];
}
