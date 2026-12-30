/**
 * @file src/services/kyc/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where customer due diligence records live and how a version is added and read: records
 *   of `system@<node>` under `kyc.org.<organism>.` (contract.ts says why the node owns them).
 *
 *   KEYS
 *     kyc.org.<org>.settings              the organism's KYC settings
 *     kyc.org.<org>.c.<id>.head           pointer to the newest version, and what a list shows
 *     kyc.org.<org>.c.<id>.v.<000001>     one version of a card, never written again
 *     kyc.org.<org>.r.<id>                a suspicion report (officers only; the service enforces it)
 *     kyc.org.<org>.receipt.<id>          what stays after the purge: no personal data
 *
 *   ADDING A VERSION. The version key is created first, only if absent (createMemoryIfAbsent), with the
 *   number after the head's; two writers at once both read n and one of them loses the create and reads
 *   again. Then the head moves to the new number on its own version (updateRecord), never back. A crash
 *   between the two leaves a version the head does not point to yet; the next write finds that key
 *   taken and builds on it, so nothing is lost and nothing is written twice.
 * @structure keys · readSettings · writeSettings · readHead · countCards · listHeads · reviewIsDue · retainedUntil ·
 *   organismsWithKyc · holdsRecords · deleteKycSettings · appendVersion · readVersion · newestVersion · readVersions ·
 *   versionAsOf · readReport · writeReport · listReports · reportKeptUntil · purgeCustomer · purgeReport
 * @version-history
 *   v1.4.0 — 2026-12-30 — countCards, for the operator's memory page (staff-view.ts).
 *   v1.3.0 — 2026-12-24 — A decided suspicion report is kept at least as long as the customer card it names,
 *     with or without a hold (reportKeptUntil; Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — The purge reads the retention day again; a report leaves a receipt; an event about a
 *     report reaches the officers alone; retainedUntil gives no count; the lists read keys first and then
 *     only the heads; noteScreened (security review portion 44).
 *   v1.1.0 — 2026-11-19 — announce(): a write tells the organism's KYC people on the `kyc` live domain.
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
import { logger } from '../../utils/logger.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { cardPeople, officersNow } from './internal/people.js';
import {
  CustomerHeadSchema, CustomerVersionSchema, KycSettingsSchema, SuspicionReportSchema,
  type CustomerHead, type CustomerVersion, type KycSettings, type PurgeReceipt, type SuspicionReport,
} from './contract.js';

const TAGS = ['kyc'];
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

/** An id that may go into a key: no dot, slash or space, so it cannot reach another key. */
export function safeKeyPart(s: string): boolean { return SAFE.test(s); }

function must(part: string): string {
  if (!safeKeyPart(part)) throw new Error(`not a key part: ${JSON.stringify(part).slice(0, 60)}`);
  return part;
}

export const keys = {
  org: (org: string) => `kyc.org.${must(org)}.`,
  settings: (org: string) => `kyc.org.${must(org)}.settings`,
  customers: (org: string) => `kyc.org.${must(org)}.c.`,
  head: (org: string, id: string) => `kyc.org.${must(org)}.c.${must(id)}.head`,
  versions: (org: string, id: string) => `kyc.org.${must(org)}.c.${must(id)}.v.`,
  version: (org: string, id: string, n: number) => `kyc.org.${must(org)}.c.${must(id)}.v.${String(n).padStart(6, '0')}`,
  reports: (org: string) => `kyc.org.${must(org)}.r.`,
  report: (org: string, id: string) => `kyc.org.${must(org)}.r.${must(id)}`,
  receipt: (org: string, id: string) => `kyc.org.${must(org)}.receipt.${must(id)}`,
};

/**
 * Tell the people of an organism's customer due diligence that something changed, each on their own
 * stream (the `kyc` live domain): of a card, the officers, the staff and the admins; of a suspicion
 * report, the officers alone, because the event itself says that a report exists (AMLR art. 73).
 */
export async function announce(storage: Storage, nodeId: string, org: string, about: 'cards' | 'reports' = 'cards'): Promise<void> {
  try {
    const s = await readSettings(storage, nodeId, org);
    const people = new Set<string>(about === 'reports' ? await officersNow(storage, org, s) : await cardPeople(storage, org, s));
    if (about === 'cards') {
      for (const m of await storage.listMembers(org, { status: 'active' })) {
        if (m.role === 'creator' || m.role === 'admin') people.add(m.ghii.includes('@') ? m.ghii : `${m.ghii}@${nodeId}`);
      }
    }
    for (const ghii of people) emitChange('kyc', ghii);
  } catch (err) {
    // A missed live notice costs a page its refresh, never the write.
    logger.warn('[kyc] the live notice was not sent', { org, error: String(err) });
  }
}

/** True for a key this module writes: the memory delete paths refuse it while it is retained. */
export function isKycKey(key: string): boolean { return key.startsWith('kyc.org.'); }

function record(nodeId: string, key: string, value: unknown, now: string): MemoryRecord {
  return { key, ownerGaii: systemGhiiFor(nodeId), value, visibility: 'private', tags: TAGS, ttlHours: null, version: 1, createdAt: now, updatedAt: now };
}

const parseSettings = (v: unknown): KycSettings => KycSettingsSchema.parse(v ?? {});

export async function readSettings(storage: Storage, nodeId: string, org: string): Promise<KycSettings> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), keys.settings(org));
  const parsed = KycSettingsSchema.safeParse(rec?.value ?? {});
  return parsed.success ? parsed.data : KycSettingsSchema.parse({});
}

export async function writeSettings(storage: Storage, nodeId: string, org: string, change: (cur: KycSettings) => KycSettings): Promise<KycSettings> {
  return updateRecord(storage, systemGhiiFor(nodeId), keys.settings(org), parseSettings, (cur) => KycSettingsSchema.parse(change(cur)), { tag: 'kyc', tags: TAGS });
}

export async function readHead(storage: Storage, nodeId: string, org: string, id: string): Promise<CustomerHead | null> {
  if (!safeKeyPart(org) || !safeKeyPart(id)) return null;
  const rec = await storage.getMemory(systemGhiiFor(nodeId), keys.head(org, id));
  const parsed = CustomerHeadSchema.safeParse(rec?.value);
  return parsed.success ? parsed.data : null;
}

/** Keys of a page, and heads of one read. */
const PAGE = 1000;
const READ = 200;
/** Sorts after every character a key part may hold, so `<prefix>~` is a cursor past everything under the prefix. */
const PAST = '~';

/** The head key of every card of an organism, read without a value and by pages: the heads lie between the versions. */
async function headKeys(storage: Storage, nodeId: string, org: string): Promise<string[]> {
  if (!safeKeyPart(org)) return [];
  const owner = systemGhiiFor(nodeId);
  const prefix = keys.customers(org);
  const heads: string[] = [];
  for (let after: string | undefined; ;) {
    const page = await storage.listMemoryMeta(owner, { prefix, limit: PAGE, ...(after ? { after } : {}) });
    for (const r of page) if (r.key.endsWith('.head')) heads.push(r.key);
    if (page.length < PAGE) break;
    // The rest of the last card's versions is passed over; its head sorts before them.
    const last = page[page.length - 1].key;
    const id = last.slice(prefix.length).split('.')[0];
    after = last.endsWith('.head') ? last : `${prefix}${id}.${PAST}`;
  }
  return heads;
}

/** How many customer cards an organism keeps. */
export async function countCards(storage: Storage, nodeId: string, org: string): Promise<number> {
  return (await headKeys(storage, nodeId, org)).length;
}

/**
 * Every card head of an organism. The keys come first and then only the heads: a list of customers must not
 * load every version of every card (security review portion 44, F-6efa736f1e).
 */
export async function listHeads(storage: Storage, nodeId: string, org: string): Promise<CustomerHead[]> {
  const owner = systemGhiiFor(nodeId);
  const heads = await headKeys(storage, nodeId, org);
  const out: CustomerHead[] = [];
  for (let i = 0; i < heads.length; i += READ) {
    for (const r of await storage.getMemoryByKeys(owner, heads.slice(i, i + READ))) {
      const parsed = CustomerHeadSchema.safeParse(r.value);
      if (parsed.success) out.push(parsed.data);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether a customer's review day has come: the one answer for the daily notice, the operator's view, the
 * compliance report, the risk assessment draft and the customer list. A blocked customer is due like any other.
 */
export function reviewIsDue(head: Pick<CustomerHead, 'status' | 'nextReviewAt'>, today = new Date().toISOString().slice(0, 10)): boolean {
  return head.status !== 'ended' && !!head.nextReviewAt && head.nextReviewAt.slice(0, 10) <= today;
}

/**
 * Whether an organism still holds customer due diligence records the law keeps: any card that is not
 * purged yet, or any suspicion. A record that cannot be read counts too, because it is there.
 *
 * `until` is the latest day a CARD may go, null while a relationship is open, and null too when the only
 * records are not cards. Whoever asks for a delete is seldom an officer, so nothing here says that a
 * suspicion exists: no count and no date of one (AMLR art. 73).
 */
export async function retainedUntil(storage: Storage, nodeId: string, org: string): Promise<{ until: string | null } | null> {
  if (!safeKeyPart(org)) return null;
  if (!await holdsAny(storage, nodeId, keys.customers(org)) && !await holdsAny(storage, nodeId, keys.reports(org))) return null;
  const heads = await listHeads(storage, nodeId, org);
  const open = heads.some(h => h.status !== 'ended' || !h.retainUntil);
  return { until: open ? null : (heads.map(h => h.retainUntil!).sort().at(-1) ?? null) };
}

/**
 * The organisms that hold KYC records, from the keys (for the node-wide jobs and the operator's counts):
 * one key is read per organism, and no value. A receipt of a purge is no reason to list an organism, it
 * holds nothing more to do (C13).
 */
export async function organismsWithKyc(storage: Storage, nodeId: string): Promise<string[]> {
  const out: string[] = [];
  for (let after: string | undefined; ;) {
    const [row] = await storage.listMemoryMeta(systemGhiiFor(nodeId), { prefix: 'kyc.org.', limit: 1, ...(after ? { after } : {}) });
    const org = row && /^kyc\.org\.([^.]+)\./.exec(row.key)?.[1];
    if (!org) return out;
    // The keys sort c. < r. < receipt. < settings, so a receipt first means neither a card nor a report.
    if (!row.key.startsWith(`${keys.org(org)}receipt.`) || await storage.getMemoryMeta(systemGhiiFor(nodeId), keys.settings(org))) out.push(org);
    after = `${keys.org(org)}${PAST}`;
  }
}

/** Whether anything is stored under a prefix. */
async function holdsAny(storage: Storage, nodeId: string, prefix: string): Promise<boolean> {
  return (await storage.listMemoryMeta(systemGhiiFor(nodeId), { prefix, limit: 1 })).length > 0;
}

/** Whether an organism has any customer card or suspicion report that is not deleted yet. For an officer's access only: it says that a report exists. */
export async function holdsRecords(storage: Storage, nodeId: string, org: string): Promise<boolean> {
  return safeKeyPart(org) && (await holdsAny(storage, nodeId, keys.customers(org)) || await holdsAny(storage, nodeId, keys.reports(org)));
}

/**
 * Remove an organism's KYC settings when the organism is deleted: they name its officers and staff. The
 * purge receipts stay, they hold no personal data. Cards and reports refuse the delete before this
 * (retainedUntil), so none is removed here.
 */
export async function deleteKycSettings(storage: Storage, nodeId: string, org: string): Promise<void> {
  if (safeKeyPart(org)) await storage.deleteMemory(systemGhiiFor(nodeId), keys.settings(org));
}

function headOf(v: CustomerVersion, openedAt: string): CustomerHead {
  return {
    id: v.id, n: v.n, name: v.name, kind: v.kind, status: v.status, risk: v.risk?.level ?? null,
    sanctions: v.screening.status, pep: v.pep, nextReviewAt: v.nextReviewAt ?? null, retainUntil: v.retainUntil ?? null,
    openedAt, updatedAt: v.at, screenedAt: v.screening.screenedAt, lists: v.screening.lists, listDates: v.screening.listDates,
  };
}

/**
 * A rescreening that found the same answer on newer lists: the head says when and against which lists,
 * and no version is written, because nothing about the customer changed. Leaves a head that moved on.
 */
export async function noteScreened(storage: Storage, nodeId: string, org: string, id: string, n: number, s: Pick<CustomerHead, 'screenedAt' | 'lists' | 'listDates'>): Promise<void> {
  await updateRecord(storage, systemGhiiFor(nodeId), keys.head(org, id), (v) => { const p = CustomerHeadSchema.safeParse(v); return p.success ? p.data : null; },
    (cur) => (cur && cur.n === n ? { ...cur, screenedAt: s.screenedAt, lists: s.lists, listDates: s.listDates } : UNCHANGED), { tag: 'kyc', tags: TAGS });
}

/**
 * Add the next version of a card. `build` gets the newest version (null for a new card) and the
 * number the new one takes, and answers the whole new version. Answers the version as written.
 */
export async function appendVersion(
  storage: Storage, nodeId: string, org: string, id: string,
  build: (prev: CustomerVersion | null, n: number) => CustomerVersion,
): Promise<CustomerVersion> {
  const owner = systemGhiiFor(nodeId);
  for (let attempt = 0; attempt < 10; attempt++) {
    const head = await readHead(storage, nodeId, org, id);
    // A version the head does not point to yet (a crash between the two writes) is the newest one.
    let n = head?.n ?? 0;
    while (await storage.getMemory(owner, keys.version(org, id, n + 1))) n++;
    const prev = n > 0 ? await readVersion(storage, nodeId, org, id, n) : null;
    const next = CustomerVersionSchema.parse(build(prev, n + 1));
    if (next.n !== n + 1 || next.id !== id || next.organism !== org) throw new Error('a version must have its own id, organism and the next number');
    const now = new Date().toISOString();
    if (!await storage.createMemoryIfAbsent(record(nodeId, keys.version(org, id, next.n), next, now))) continue;
    const openedAt = n === 0 ? next.at : (head?.openedAt ?? next.at);
    await updateRecord(storage, owner, keys.head(org, id), (v) => CustomerHeadSchema.safeParse(v).success ? CustomerHeadSchema.parse(v) : null,
      (cur) => (cur && cur.n >= next.n ? UNCHANGED : headOf(next, cur?.openedAt ?? openedAt)), { tag: 'kyc', tags: TAGS });
    await announce(storage, nodeId, org);
    return next;
  }
  throw new Error(`the card ${id} changed under every one of 10 attempts; try again`);
}

export async function readVersion(storage: Storage, nodeId: string, org: string, id: string, n: number): Promise<CustomerVersion | null> {
  if (!safeKeyPart(org) || !safeKeyPart(id) || !Number.isInteger(n) || n < 1) return null;
  const rec = await storage.getMemory(systemGhiiFor(nodeId), keys.version(org, id, n));
  const parsed = CustomerVersionSchema.safeParse(rec?.value);
  return parsed.success ? parsed.data : null;
}

/**
 * The newest version of a card, also one the head does not point to yet; null when there is no card.
 * Throws when the newest version cannot be read: an older one must not be taken for it.
 */
export async function newestVersion(storage: Storage, nodeId: string, org: string, id: string): Promise<CustomerVersion | null> {
  if (!safeKeyPart(org) || !safeKeyPart(id)) return null;
  let n = (await readHead(storage, nodeId, org, id))?.n ?? 0;
  while (await storage.getMemory(systemGhiiFor(nodeId), keys.version(org, id, n + 1))) n++;
  if (n === 0) return null;
  const v = await readVersion(storage, nodeId, org, id, n);
  if (!v) throw new Error(`version ${n} of the card ${id} cannot be read`);
  return v;
}

/** Every version of a card, oldest first. */
export async function readVersions(storage: Storage, nodeId: string, org: string, id: string): Promise<CustomerVersion[]> {
  if (!safeKeyPart(org) || !safeKeyPart(id)) return [];
  const rows = await storage.listMemory(systemGhiiFor(nodeId), { prefix: keys.versions(org, id) });
  const out: CustomerVersion[] = [];
  for (const r of rows) {
    const parsed = CustomerVersionSchema.safeParse(r.value);
    if (parsed.success) out.push(parsed.data);
  }
  return out.sort((a, b) => a.n - b.n);
}

/** The version in force at `at` (the newest written at or before it), or null when the card did not exist yet. */
export function versionAsOf(versions: CustomerVersion[], at: string): CustomerVersion | null {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  let found: CustomerVersion | null = null;
  for (const v of versions) if (Date.parse(v.at) <= t && (!found || v.n > found.n)) found = v;
  return found;
}

export async function readReport(storage: Storage, nodeId: string, org: string, id: string): Promise<SuspicionReport | null> {
  if (!safeKeyPart(org) || !safeKeyPart(id)) return null;
  const rec = await storage.getMemory(systemGhiiFor(nodeId), keys.report(org, id));
  const parsed = SuspicionReportSchema.safeParse(rec?.value);
  return parsed.success ? parsed.data : null;
}

export async function writeReport(storage: Storage, nodeId: string, org: string, id: string,
  change: (cur: SuspicionReport | null) => SuspicionReport | typeof UNCHANGED): Promise<SuspicionReport | null> {
  const out = await updateRecord(storage, systemGhiiFor(nodeId), keys.report(org, id),
    (v) => { const p = SuspicionReportSchema.safeParse(v); return p.success ? p.data : null; },
    (cur) => { const next = change(cur); return next === UNCHANGED ? UNCHANGED : SuspicionReportSchema.parse(next); },
    { tag: 'kyc', tags: TAGS });
  await announce(storage, nodeId, org, 'reports');
  return out;
}

export async function listReports(storage: Storage, nodeId: string, org: string): Promise<SuspicionReport[]> {
  if (!safeKeyPart(org)) return [];
  const rows = await storage.listMemory(systemGhiiFor(nodeId), { prefix: keys.reports(org) });
  const out: SuspicionReport[] = [];
  for (const r of rows) {
    const parsed = SuspicionReportSchema.safeParse(r.value);
    if (parsed.success) out.push(parsed.data);
  }
  return out.sort((a, b) => b.markedAt.localeCompare(a.markedAt));
}

/**
 * The last day a decided report is kept: its own day (five years from the report or from the decision not
 * to report), or the day of the customer card it names when that is later. Null while the relationship on
 * that card is open, because its day is not known yet, and for a report nobody has decided. `card` is null
 * when the report names no card or the card is deleted (Jouni, 2026-12-24).
 *
 * Regulation (EU) 2024/1624 art. 77(3) counts the five years from the end of the relationship. Whether the
 * report's own five years are right beside that is for a lawyer to check (docs/it-adoption/05).
 */
export function reportKeptUntil(r: Pick<SuspicionReport, 'status' | 'retainUntil'>, card: Pick<CustomerHead | CustomerVersion, 'status' | 'retainUntil'> | null): string | null {
  if ((r.status !== 'submitted' && r.status !== 'not-reported') || !r.retainUntil) return null;
  const own = r.retainUntil.slice(0, 10);
  if (!card) return own;
  if (card.status !== 'ended' || !card.retainUntil) return null;
  const cards = card.retainUntil.slice(0, 10);
  return cards > own ? cards : own;
}

/**
 * Delete a decided suspicion report whose last day (reportKeptUntil) has passed, and leave a receipt with
 * no personal data and no word of what it was about. Reads the report and the card again.
 */
export async function purgeReport(storage: Storage, nodeId: string, org: string, id: string): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10);
  const r = await readReport(storage, nodeId, org, id);
  if (!r) return false;
  const until = reportKeptUntil(r, r.customerId ? await newestVersion(storage, nodeId, org, r.customerId) : null);
  if (!until || until >= today) return false;
  const now = new Date().toISOString();
  const receipt: PurgeReceipt = {
    id, organism: org, openedAt: r.markedAt, endedAt: r.submittedAt ?? r.updatedAt, purgedAt: now, versions: 1,
    basis: 'AMLR art. 77: five years after the case was reported or closed, and not before the customer card it names',
  };
  await storage.createMemoryIfAbsent(record(nodeId, keys.receipt(org, id), receipt, now));
  await storage.bulkDeleteMemory([{ ownerGaii: systemGhiiFor(nodeId), key: keys.report(org, id) }]);
  return true;
}

/**
 * Delete a card whole (every version and the head) and leave a receipt with no personal data. Reads the
 * card again and deletes only an ended one whose retention day in its newest version has passed: a hold
 * an officer set a moment ago stands. The purge takes the card by adding the next version (`purging`), so a
 * hold saved after the read wins that number and the card stays, and one that comes later is refused
 * (cards.ts extendHold). A purge that stopped half way goes on at the next run. Answers null when nothing was
 * deleted.
 */
export async function purgeCustomer(storage: Storage, nodeId: string, org: string, id: string, basis: string): Promise<PurgeReceipt | null> {
  const owner = systemGhiiFor(nodeId);
  const now = new Date().toISOString();
  const newest = await newestVersion(storage, nodeId, org, id);
  if (!newest || newest.status !== 'ended' || !newest.retainUntil || newest.retainUntil.slice(0, 10) >= now.slice(0, 10)) return null;
  const versions = await readVersions(storage, nodeId, org, id);
  const head = await readHead(storage, nodeId, org, id);
  const receipt: PurgeReceipt = {
    id, organism: org, openedAt: head?.openedAt ?? versions[0]?.at ?? now, endedAt: versions.at(-1)?.endedAt ?? null,
    purgedAt: now, versions: versions.filter(v => v.change !== 'purging').length, basis,
  };
  const written = await storage.createMemoryIfAbsent(record(nodeId, keys.receipt(org, id), receipt, now));
  let lastN = newest.n;
  if (newest.change !== 'purging') {
    let moved = false;
    await appendVersion(storage, nodeId, org, id, (prev, n) => {
      moved = prev?.n !== newest.n;
      if (moved) throw new Error('moved');
      lastN = n;
      return { ...newest, n, at: now, by: owner, change: 'purging', note: basis };
    }).catch((err) => { if (!moved) throw err; });
    if (moved) {
      // Another purge that took the card, or finished it, leaves this receipt as the card's only one.
      // A card deleted while it is read gives an error; the receipt then stays.
      const still = written ? await newestVersion(storage, nodeId, org, id).catch((err) => {
        logger.warn('[kyc] a card that moved during its purge could not be read, so its receipt stays', { error: String(err) });
        return null;
      }) : null;
      if (still && still.change !== 'purging') await storage.deleteMemory(owner, keys.receipt(org, id), owner);
      return null;
    }
  }
  // The rows go in groups on PostgreSQL. The head and the newest version, by which the next run finds the
  // card, go last and together.
  const lastKeys = [keys.version(org, id, lastN), keys.head(org, id)];
  const rows = await storage.listMemory(owner, { prefix: `kyc.org.${must(org)}.c.${must(id)}.` });
  await storage.bulkDeleteMemory(rows.filter(r => !lastKeys.includes(r.key)).map(r => ({ ownerGaii: owner, key: r.key })));
  await storage.bulkDeleteMemory(lastKeys.map(key => ({ ownerGaii: owner, key })));
  await announce(storage, nodeId, org);
  return receipt;
}
