/**
 * @file src/services/app-members/members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The roster for an app's OWN members, owned by the node rather than by each app.
 *
 *   Six apps on this node grew their own copy of this and disagreed six ways, but the deciding
 *   reason to move it here is not tidiness. Three of the things a roster must do cannot be done from
 *   an app at all: telling the approved person they were approved (the sandbox notify reaches the
 *   CALLER, so an approval notifies the approver), keeping the list off the public internet (an
 *   `ext:` namespace is world-readable by default and every fork that stored a roster there served
 *   it to anyone who asked), and taking the free access away in the same breath as the role. So the
 *   node keeps WHO is a member and what follows from a change; the extension keeps WHAT a member may
 *   do, because a capability vocabulary is genuinely per-app and a browser can never enforce it.
 *
 *   Storage follows the metered-entitlement pattern: platform-owned records under a synthetic
 *   namespace, written PRIVATE, listed by prefix. No new table, so nothing has to be added to two
 *   storage backends, and the roster cannot be read by the world because it never lives in an app's
 *   own namespace.
 * @structure NS · slugOf/memberKey/requestKey · listMembers/getMember/putMember/removeMember ·
 *   listRequests/putRequest/removeRequest · AppMemberRecord/AppMemberRequest · updateAppRecord ·
 *   writePrivateRecord
 * @usage const roster = await listMembers(storage, 'alice/app.html');
 * @version-history
 *   2026-12-25 — forgetVisitsLastSeenBefore reads every visit, also when another writer removes one
 *     between two pages (security review portion 59, F-bc9dc1a667).
 *   2026-12-23 — holdMemberRow: a row read in a transaction stays as it was read (security review portion 43).
 *   2026-12-22 — asItCounts: a term bought with a test payment runs only while the owner takes test money,
 *     for getMember, the seat count and the sweep; removeMember takes the paid term off a builder's row
 *     (security review portion 34, C4, C2).
 *   v1.8.0 — 2026-12-17 — removeMember writes its decision on the version it read (the delete with
 *     storage deleteMemoryIfVersion) and decides again after a write landed meanwhile; `onlyIf` removes
 *     a row only while a condition holds for it as stored (F-055e57a776). putCarryPlan with `basedOn`
 *     writes on the version readCarryPlanVersion answered (remark 8; security review portion 24).
 *   v1.7.0 — 2026-10-18 — putMember, removeMember and putRequest read and write the row on its version
 *     (updateAppRecord, over record-cas.ts updateRecord), so a change made to the same row at the same
 *     moment is applied to rather than written over (atomic-write round).
 *   v1.6.0 — 2026-10-05 — normalizeAccess lives here, beside the plan it reads (it was in
 *     app-member-rules.ts for one commit, which made an import cycle through app-audit.ts), and
 *     forgetVisit says whether there was a visit to forget (secaudit 2026-10, APP-1 and APP-5).
 *   v1.5.0 — 2026-10-01 — The carry plan holds `manageRoles`: members holding one of these roles
 *     manage the roster (services/app-member-rules.ts). A declined ask records when it was declined
 *     (`decidedAt`), which the 7-day wait before asking again counts from; asking again after a
 *     decline is a new ask, dated now.
 *   v1.4.0 — 2026-10-01 — removeMember keeps the development right on the row (it was granted through
 *     another route) unless asked not to; getRequest reads one person's ask by its key; the
 *     namespace constants are exported for the account-erasure step.
 *   v1.3.0 — 2026-09-26 — forgetVisitsLastSeenBefore: the visit retention job takes a guest off an
 *     app's list thirteen months after their last visit, as the privacy notice says of every visit
 *     record that names an account (secaudit 2026-09, A6-14).
 *   v1.2.0 — 2026-09-08 — Every reader compares the app id the way the KEY already compares it
 *     (sameApp). The row is addressed by a lowercased slug, so two spellings of one app id have
 *     always shared a record, and the exact-equality test then hid that record from whichever
 *     spelling did not write it first. Reachable by typing a capital letter into the URL.
 *   v1.1.0 — 2026-09-08 — The row can carry a DEVELOPMENT right (`dev`/`devSince`/`devBy`), which is
 *     what its holder may do to the app itself rather than inside it; services/app-dev-grant.ts owns
 *     the ladder and every decision made with it. putMember carries the three fields forward, because
 *     this door is the app's own roster and must never drop what another door granted. The private
 *     writer is exported as writePrivateRecord so the grant records share one implementation of the
 *     record shape instead of growing a second copy beside it.
 *   v1.0.0 — 2026-07-30 — Initial (TARGET-055 phase 2): the roster becomes a platform capability.
 */
import { appKeySegment, equalAppId, readAppRecord, listAppRecords, listAppRecordsOfAuthor } from '../app-record/record-keys.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED, CAS_ATTEMPTS } from '../record-cas.js';
import { countedEnd, testPaymentsCount } from '../../commerce/test-payment.js';

/**
 * A plan's `access` as it is stored: `members-only`, `free`, or `members-free` for anything else.
 * `open` is what the first cut called `members-free`, and stored records still carry it. The plan
 * route compares with this reading too (secaudit 2026-10, APP-1).
 */
export function normalizeAccess(raw: string | undefined): 'members-only' | 'free' | 'members-free' {
  return raw === 'members-only' ? 'members-only' : raw === 'free' ? 'free' : 'members-free';
}

/** Platform-owned namespaces. Never an `ext:` one: that is the namespace the world can read. */
export const NS_MEMBER = 'app-member';
export const NS_REQUEST = 'app-member-request';
export const NS_PLAN = 'app-member-plan';
export const NS_SEEN = 'app-member-seen';

/** One approved member of one app. `level` is BBS-ordinal, LOWER is more power, as everywhere else. */
export interface AppMemberRecord {
  appId: string;
  /** Bare account name, lowercased — the PERSON, so their agents are covered by this one row. */
  owner: string;
  role: string;
  level: number | null;
  since: string;
  updatedAt: string;
  /** Free text the owner kept with the decision. */
  note: string;
  /** Who approved them, for the audit trail nobody had. */
  approvedBy: string;
  /** Offering ids the approval carries, so a demotion knows what to take back. */
  offerings: string[];
  /**
   * When this membership lapses, or null for one that does not. An expired row stops counting the
   * moment it lapses — resolution checks the clock rather than waiting for a sweep — because a
   * membership that outlives its term by however long the sweep interval is, is a membership the
   * owner did not sell.
   */
  expiresAt: string | null;
  /** How the term is meant to continue. Descriptive: nothing here charges anybody. */
  renewal: 'manual' | 'self-serve' | 'none' | null;
  /**
   * What this person may do to the app ITSELF, as opposed to what they may do INSIDE it: absent for
   * an ordinary member, a rung of the ladder in services/app-rights/dev-grant.ts for someone the owner
   * invited to build the thing with them.
   *
   * A field rather than a reserved `role` name, and the difference is not cosmetic. Role strings are
   * each app's own vocabulary and the node has never had an opinion about them; the moment the
   * platform starts reading one, an app that happened to call a role "developer" begins handing out
   * publishing rights it never meant to give. The gate reads a value the platform owns.
   */
  dev?: number | null;
  /** When the development right was first given, so a revoke-and-regrant reads as what it is. */
  devSince?: string;
  /** Who gave it. The app's audit log carries the act; this carries the current state. */
  devBy?: string;
  /**
   * The membership was bought (commerce/membership-sale.ts, commerce/membership-stripe.ts): how far it
   * is paid and whether it renews. Absent for a membership the owner gave. `until` equals `expiresAt`:
   * the purchase, the renewal and the outside sale write both in one step.
   */
  paid?: MemberPaid;
}

/** How a bought membership stands. Written by the sale code only, never by a roster request. */
export interface MemberPaid {
  /** `checkout`: bought through this node's checkout. `stripe`: sold on the owner's own Stripe and reported by its webhook. */
  via: 'checkout' | 'stripe';
  /** The end of the paid period. */
  until: string;
  /** What runs after this moment was paid with a test payment (commerce/test-payment.ts). */
  testFrom?: string;
  /** The role the payment bought. The row's own role differs when the owner changed it since. */
  role?: string;
  /** Whether the next period is charged by itself. */
  renews: boolean;
  /** The Stripe subscription that renews an outside sale. */
  stripeSubscription?: string;
  /** The payment references a refund names (PaymentIntent, Charge or Invoice ids), newest last. */
  charges?: string[];
  /** Payments that added time to a term that was there already: a refund of one takes only its days back. */
  added?: AddedTime[];
  at: string;
}

/** The days one payment added to a term somebody else gave or paid for, and the references a refund of it names. */
export interface AddedTime { refs: string[]; days: number }

/**
 * A role the owner sells. `amount` (6-decimal micro-units) and `currency` price it on this node's own
 * checkout; a role sold only through the owner's own Stripe links has `stripePrices` and no amount.
 * The period is the role's `terms[role].days`. `renews: false` is a one-time payment.
 */
export interface RoleSale {
  amount?: number;
  currency?: string;
  renews: boolean;
  /** Stripe Price ids (`price_…`) of the owner's own Stripe account that sell this role. */
  stripePrices: string[];
}

/** A row is live if it has no term, or its term has not run out yet. */
export function isLive(rec: AppMemberRecord | null, now: Date = new Date()): boolean {
  if (!rec) return false;
  if (!rec.expiresAt) return true;
  return new Date(rec.expiresAt).getTime() > now.getTime();
}

/**
 * Somebody who turned up and holds no role. A guest. Kept until they become a member, the owner
 * dismisses them, or thirteen months pass after their last visit (forgetVisitsLastSeenBefore).
 *
 * Every app with members has the same three groups and only ever had names for two: the people you
 * approved, and the people who asked. The third is everybody else who actually came — and they are
 * the ones an owner most wants to see, because a roster tells you who you already said yes to while
 * this tells you who is there to say yes TO. The forks recorded it as a `seen` map; the node roster
 * launched without it and the shared panel has been rendering an empty "turned up, holds no role"
 * section ever since.
 *
 * Private, like the roster: who visited your app is personal data about them.
 */
export interface AppMemberVisit {
  appId: string;
  owner: string;
  firstSeen: string;
  lastSeen: string;
  visits: number;
}

export const seenKey = (appId: string, account: string) => `appmemseen.${slugOf(appId)}.${accountOf(account)}`;

/** How long a repeat visit is folded into the last one rather than counted again. */
const VISIT_WINDOW_MS = 3_600_000;

/**
 * Note that somebody was here. Throttled: a visit inside the window updates nothing, so a page that
 * asks on every render, or an agent in a loop, does not turn one person into a thousand and does not
 * write on every call.
 *
 * Returns true when something was actually written, so callers can stay quiet about the rest.
 */
export async function noteVisit(storage: Storage, appId: string, principal: string): Promise<boolean> {
  const account = accountOf(principal);
  if (!account) return false;
  const now = new Date();
  const prev = (await readAppRecord(storage, NS_SEEN, seenKey(appId, account), appId))?.value as AppMemberVisit | undefined;
  if (prev && sameApp(prev.appId, appId) && now.getTime() - new Date(prev.lastSeen).getTime() < VISIT_WINDOW_MS) {
    return false;
  }
  const rec: AppMemberVisit = {
    appId,
    owner: account,
    firstSeen: prev?.firstSeen ?? now.toISOString(),
    lastSeen: now.toISOString(),
    visits: (prev?.visits ?? 0) + 1,
  };
  await writePrivateRecord(storage, NS_SEEN, seenKey(appId, account), rec, { createdAt: prev ? undefined : rec.firstSeen });
  return true;
}

/** Everybody who turned up. The owner's view of who is there to approve. */
export async function listVisits(storage: Storage, appId: string): Promise<AppMemberVisit[]> {
  const { items } = await listAppRecords(storage, NS_SEEN, 'appmemseen.', appId);
  return items
    .map(r => r.value as AppMemberVisit)
    .filter(v => v && sameApp(v.appId, appId))
    .sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));
}

/** Forget one visitor. Used when they become a member, and when the owner dismisses them. */
/** Forget one visitor of one app. Answers whether there was a visit to forget. */
export async function forgetVisit(storage: Storage, appId: string, principal: string): Promise<boolean> {
  const had = !!(await readAppRecord(storage, NS_SEEN, seenKey(appId, principal), appId));
  await storage.deleteMemory(NS_SEEN, seenKey(appId, principal));
  return had;
}

/**
 * Forget every visitor, on every app, whose last visit came before `beforeDay` (YYYY-MM-DD, UTC).
 * A visit that names an account is kept for thirteen months (services/app/visit-retention.ts, the
 * privacy notice), and this list is a visit record too: it shows the owner a person's name, how often
 * they came and when. Somebody not seen for that long is no longer there to say yes to.
 *
 * Reads the namespace itself rather than through listAppRecords, so a record under the older key
 * form goes as well. Returns how many it forgot.
 */
export async function forgetVisitsLastSeenBefore(storage: Storage, beforeDay: string): Promise<number> {
  const stale: string[] = [];
  for (const r of (await listAllMemoryPages(storage, { ownerPrefix: NS_SEEN, prefix: 'appmemseen.' })).items) {
    if (r.ownerGaii !== NS_SEEN) continue;
    const lastSeen = (r.value as Partial<AppMemberVisit> | null)?.lastSeen;
    if (typeof lastSeen === 'string' && lastSeen < beforeDay) stale.push(r.key);
  }
  let forgotten = 0;
  for (const key of stale) if (await storage.deleteMemory(NS_SEEN, key)) forgotten++;
  return forgotten;
}

/** Somebody asking to be let in. */
export interface AppMemberRequest {
  appId: string;
  owner: string;
  note: string;
  at: string;
  state: 'pending' | 'approved' | 'declined';
  /** When the ask was declined. The wait before the person may ask again counts from here. */
  decidedAt?: string;
}

/**
 * An app id as an injective key segment. The historical export name stays for existing callers.
 * Encoding preserves filename case and punctuation; only the owner coordinate is case-normalized.
 */
export function slugOf(appId: string): string {
  return appKeySegment(appId);
}

/**
 * Are these two spellings the same app?
 *
 * Owner case is normalized, but filenames and the owner/filename boundary are exact.
 * A lossy slug comparison previously transferred grants between distinct resources.
 */
export function sameApp(a: string, b: string): boolean {
  return equalAppId(a, b);
}

/**
 * The owner name behind any principal (`alice`, `alice@node`, `bot#alice@node`), with its case left
 * alone. Owner names are looked up with an EXACT match in both storage providers, so anything that
 * feeds an identity lookup has to keep the capitals the account was registered with.
 *
 * A principal of ANOTHER node (a visitor's home GHII) comes back whole, because shortened it names
 * the local account that shares its local part: localAccountName (utils/gaii.ts) says why.
 */
export function bareOwner(principal: string): string {
  return localAccountName(String(principal || ''));
}

/**
 * The same name as a KEY segment, lowercased. Every record in this file is addressed this way, so
 * one person is one row however their agent spelled them. Never feed this to an identity lookup:
 * that is what bareOwner is for.
 */
export function accountOf(principal: string): string {
  return bareOwner(principal).toLowerCase();
}

export const memberKey = (appId: string, account: string) => `appmember.${slugOf(appId)}.${accountOf(account)}`;
export const requestKey = (appId: string, account: string) => `appmemreq.${slugOf(appId)}.${accountOf(account)}`;

/** Every approved member of one app. */
export async function listMembers(storage: Storage, appId: string): Promise<AppMemberRecord[]> {
  const { items } = await listAppRecords(storage, NS_MEMBER, 'appmember.', appId);
  return items
    .map(r => r.value as AppMemberRecord)
    .filter(v => v && sameApp(v.appId, appId))
    .sort((a, b) => a.owner.localeCompare(b.owner));
}

/** One member, or null. Reads the PERSON's row, so any of their agents resolves to the same answer. */
export async function getMember(storage: Storage, appId: string, principal: string): Promise<AppMemberRecord | null> {
  const rec = await readAppRecord(storage, NS_MEMBER, memberKey(appId, principal), appId);
  const v = rec?.value as AppMemberRecord | undefined;
  if (!v || !sameApp(v.appId, appId)) return null;
  // The clock decides, not the sweep. A lapsed member stops reaching the app at the moment their
  // term runs out; the sweep exists to take the GRANTS back, which is the part money depends on.
  const now = await asItCounts(storage, v);
  return isLive(now) ? now : null;
}

/**
 * The row with the end it has now: a term, or the part of one, that was bought with a test payment
 * counts only while the app's owner takes test money (commerce/test-payment.ts; Jouni, 2026-12-22).
 * getMember, the seat count and the sweep read a row through this one.
 */
export async function asItCounts(storage: Storage, row: AppMemberRecord): Promise<AppMemberRecord> {
  const testFrom = row.paid?.testFrom;
  if (!testFrom || !row.expiresAt) return row;
  const end = countedEnd({ until: row.expiresAt, testFrom }, await testPaymentsCount(storage, row.appId.split('/')[0] ?? ''));
  return end === row.expiresAt ? row : { ...row, expiresAt: end };
}

/** The raw row including a lapsed one, for the owner's panel and the sweep. */
export async function getMemberRow(storage: Storage, appId: string, principal: string): Promise<AppMemberRecord | null> {
  const rec = await readAppRecord(storage, NS_MEMBER, memberKey(appId, principal), appId);
  const v = rec?.value as AppMemberRecord | undefined;
  return v && sameApp(v.appId, appId) ? v : null;
}

/** Approve someone, or change what their role is. Idempotent: `since` survives a role change. */
export async function putMember(
  storage: Storage,
  input: { appId: string; account: string; role: string; level?: number | null; note?: string;
    approvedBy: string; offerings?: string[]; expiresAt?: string | null; renewal?: AppMemberRecord['renewal'];
    paid?: MemberPaid | null },
): Promise<AppMemberRecord> {
  const account = accountOf(input.account);
  // The RAW row, so re-approving somebody whose term lapsed renews them rather than treating them
  // as brand new and losing when they first joined. Read and written on its version, so a change of
  // the development right at the same moment is carried rather than written over.
  const stored = await updateAppRecord<AppMemberRecord>(storage, NS_MEMBER, memberKey(input.appId, account), input.appId, (prev) => memberRow(input, account, prev));
  return stored!;
}

function memberRow(
  input: { appId: string; role: string; level?: number | null; note?: string;
    approvedBy: string; offerings?: string[]; expiresAt?: string | null; renewal?: AppMemberRecord['renewal'];
    paid?: MemberPaid | null },
  account: string, prev: AppMemberRecord | null,
): AppMemberRecord {
  // A bought term is carried while the owner changes the role or the note; a new purchase replaces
  // it, and null (an approval the owner made with a date of their own) takes it off.
  const paid = input.paid === null ? undefined : (input.paid ?? prev?.paid);
  const now = new Date().toISOString();
  const rec: AppMemberRecord = {
    appId: input.appId,
    owner: account,
    role: input.role,
    level: input.level ?? prev?.level ?? null,
    since: prev?.since ?? now,
    updatedAt: now,
    note: input.note ?? prev?.note ?? '',
    approvedBy: input.approvedBy,
    offerings: input.offerings ?? prev?.offerings ?? [],
    expiresAt: input.expiresAt !== undefined ? input.expiresAt : (prev?.expiresAt ?? null),
    renewal: input.renewal !== undefined ? input.renewal : (prev?.renewal ?? null),
    // Carried, never taken. This door is the app's own roster and knows nothing about development
    // rights, so an owner changing somebody's role — or a self-serve renewal writing the row — must
    // not silently drop what a different door granted. Taking the right away is putDevGrant's job
    // and it says so out loud (services/app-rights/dev-grant.ts).
    ...(prev?.dev === undefined || prev.dev === null ? {} : { dev: prev.dev }),
    ...(prev?.devSince ? { devSince: prev.devSince } : {}),
    ...(prev?.devBy ? { devBy: prev.devBy } : {}),
    ...(paid ? { paid } : {}),
  };
  return rec;
}

/**
 * Change one member's row on its version, by its key alone. Storage calls only, so a renewal can run
 * it inside its transaction (commerce/settle-purchase.ts). `mutate` gets the stored row or null.
 */
export async function updateMemberRow(
  storage: Storage, appId: string, principal: string,
  mutate: (cur: AppMemberRecord | null) => AppMemberRecord | typeof UNCHANGED,
): Promise<AppMemberRecord | null> {
  return updateAppRecord<AppMemberRecord>(storage, NS_MEMBER, memberKey(appId, principal), null, mutate);
}

/**
 * The stored row, held for the open transaction: it is written as it is, so on PostgreSQL every other write of
 * it waits until the transaction ends, and what is decided on it here is not decided on an old one. A caller
 * that writes the member's subscription too writes that one first, as a renewal does (commerce/membership-sale.ts).
 */
export function holdMemberRow(storage: Storage, appId: string, principal: string): Promise<AppMemberRecord | null> {
  return updateMemberRow(storage, appId, principal, cur => (cur ? { ...cur } : UNCHANGED));
}

/**
 * What each role is CARRIED on: the offerings an approval issues a zero-priced grant over.
 *
 * Without this an approval made from the panel sets a role and carries nothing, because the caller
 * has no way to say which listings a member calls free — and a member who holds the role but not the
 * grants is billed at list price on every call while the panel shows them approved. That reads as a
 * platform lie rather than as a configuration gap, so the plan is declared once per app and applied
 * on every approval after it.
 */
export interface AppCarryPlan {
  appId: string;
  /** role key → offering ids carried for that role. A role that is absent carries nothing. */
  roles: Record<string, string[]>;
  /**
   * Who may read the roster. `owner` (default) is right for a paid service, where the customer list
   * is nobody else's business. `members` is right where seeing each other IS the product — a club
   * board renders by reading each member's own posts, so a roster only the owner can read leaves
   * every member looking at an empty board.
   *
   * Even under `members` a member sees names, roles and join dates only. The note somebody wrote when
   * they asked, who approved them and what they are carried on stay the owner's.
   */
  rosterVisibility: 'owner' | 'members';
  /**
   * What this app's priced calls cost, and to whom. Named for what each one DOES, because the pair
   * this replaced ("open" / "members-only") described neither: one of them charged everybody who was
   * not a member, and the other refused people who had paid.
   *
   * `members-free` (default) — a member is carried and pays nothing; everybody else pays, by contract
   *   or per call. Membership is the free tier, not the door. This is what most paid apps want, and
   *   it is what an app with no plan already did.
   *
   * `free` — nobody pays. The whole service is free to anyone signed in, member or not. Rate pacing
   *   still applies, because that is abuse protection rather than revenue; no money moves.
   *
   * `members-only` — nobody but a member gets in, even holding money. The refusal happens BEFORE any
   *   settlement, which is the whole point: LÄÄKE expressed this stance inside its own action
   *   scripts, where the paywall had already charged by the time the refusal ran, so somebody who
   *   took a contract and paid kept neither the answer nor the money. A stance about who you sell to
   *   has to be taken before the till opens.
   */
  access: 'members-free' | 'free' | 'members-only';
  /**
   * How many members a role may hold at once. A role that is absent is uncapped. A seat count is a
   * product decision with teeth: an approval past the last seat is REFUSED and says how many are
   * taken, rather than quietly making the eleventh member of a ten-seat plan.
   */
  seats: Record<string, number>;
  /**
   * How long a role lasts, in days, and how it is meant to continue. `days` absent means the
   * membership does not lapse. `renewal` is descriptive: `manual` means the owner re-approves,
   * `self-serve` means the member is expected to buy another term, `none` means it simply ends.
   *
   * The term charges nobody by itself. A role with a price in `sale` is bought for one term at a
   * time (commerce/membership-sale.ts), and its `days` is the paid period.
   */
  terms: Record<string, { days?: number; renewal?: 'manual' | 'self-serve' | 'none' }>;
  /**
   * The roles the owner sells, and at what price (RoleSale). A sold role has `terms[role].days`. The
   * prices are public (GET /v1/apps/:owner/:filename/membership); the rest of the plan is not.
   */
  sale: Record<string, RoleSale>;
  /**
   * Roles whose holders manage the roster: approve, decline, remove, change a role, invite. Never the
   * plan or the sweep, and never a member who holds one of these roles, so only the owner appoints
   * or removes a manager. Empty when the owner manages alone, which is also what a plan stored
   * before this field existed reads as.
   */
  manageRoles: string[];
  updatedAt: string;
  setBy: string;
}

/** Everyone on one app's roster whose term has run out. The sweep's input. */
export async function listLapsed(storage: Storage, now: Date = new Date()): Promise<AppMemberRecord[]> {
  const { items } = await listAppRecords(storage, NS_MEMBER, 'appmember.');
  const out: AppMemberRecord[] = [];
  for (const r of items) {
    const v = r.value as AppMemberRecord | null;
    // A term bought with a test payment has run out while the owner takes real money (asItCounts).
    if (v?.expiresAt && !isLive(await asItCounts(storage, v), now)) out.push(v);
  }
  return out;
}

/** How many members currently hold a role, counting only live ones. */
export async function seatsTaken(storage: Storage, appId: string, role: string): Promise<number> {
  let n = 0;
  for (const m of await listMembers(storage, appId)) if (m.role === role && isLive(await asItCounts(storage, m))) n++;
  return n;
}

export const planKey = (appId: string) => `appmemplan.${slugOf(appId)}`;

/** The app's carry plan, or null if the owner has not declared one. `read`: the plan's record as already read. */
export async function getCarryPlan(storage: Storage, appId: string, read?: MemoryRecord | null): Promise<AppCarryPlan | null> {
  const rec = read !== undefined ? read : await readAppRecord(storage, NS_PLAN, planKey(appId), appId);
  const v = rec?.value as AppCarryPlan | undefined;
  if (!v || !sameApp(v.appId, appId)) return null;
  return {
    ...v,
    manageRoles: Array.isArray(v.manageRoles) ? v.manageRoles.filter(r => typeof r === 'string') : [],
    // A plan stored before roles could be sold sells nothing.
    sale: normalizeSale(v.sale),
  };
}

/**
 * Every member row of one owner's apps, whatever the apps sell now: a payment that comes back is found on
 * the row it paid for (commerce/membership-end.ts).
 */
export async function listOwnerMembers(storage: Storage, owner: string): Promise<AppMemberRecord[]> {
  const { items } = await listAppRecordsOfAuthor(storage, NS_MEMBER, 'appmember.', owner);
  return items.map(r => r.value as AppMemberRecord);
}

/**
 * Every carry plan of one owner's apps that sells a role. The outside Stripe sale looks a Price id up
 * here, so a webhook of one seller reads that seller's apps only.
 */
export async function listOwnerSalePlans(storage: Storage, owner: string): Promise<AppCarryPlan[]> {
  const { items } = await listAppRecordsOfAuthor(storage, NS_PLAN, 'appmemplan.', owner);
  const who = owner.toLowerCase();
  return items
    .map(r => r.value as AppCarryPlan)
    .filter(v => v && typeof v.appId === 'string' && v.appId.split('/')[0]?.toLowerCase() === who)
    .map(v => ({ ...v, manageRoles: Array.isArray(v.manageRoles) ? v.manageRoles : [], sale: normalizeSale(v.sale) }))
    .filter(v => Object.keys(v.sale).length > 0);
}

/** Pure: a stored or requested `sale` map in its one shape; entries that are not usable are left out. */
export function normalizeSale(raw: unknown): Record<string, RoleSale> {
  const out: Record<string, RoleSale> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [role, v] of Object.entries(raw as Record<string, unknown>)) {
    const s = v as { amount?: unknown; currency?: unknown; renews?: unknown; stripePrices?: unknown } | null;
    if (!s || typeof s !== 'object') continue;
    const priced = typeof s.amount === 'number' && Number.isInteger(s.amount) && s.amount > 0
      && typeof s.currency === 'string' && /^[A-Za-z]{3}$/.test(s.currency);
    const stripePrices = Array.isArray(s.stripePrices)
      ? [...new Set(s.stripePrices.filter((p): p is string => typeof p === 'string' && /^price_[A-Za-z0-9]{1,250}$/.test(p)))].slice(0, 10)
      : [];
    if (!priced && !stripePrices.length) continue;
    out[String(role)] = {
      ...(priced ? { amount: s.amount as number, currency: (s.currency as string).toUpperCase() } : {}),
      renews: s.renews !== false,
      stripePrices,
    };
  }
  return out;
}

/**
 * The stored carry plan and the version it was read at (null for none), for a caller that decides
 * from the plan and writes it back on that version (putCarryPlan with `basedOn`).
 */
export async function readCarryPlanVersion(storage: Storage, appId: string): Promise<{ plan: AppCarryPlan | null; version: number | null }> {
  await readAppRecord(storage, NS_PLAN, planKey(appId), appId);
  const rec = await storage.getMemory(NS_PLAN, planKey(appId));
  return { plan: await getCarryPlan(storage, appId, rec), version: rec?.version ?? null };
}

type CarryPlanInput = {
  appId: string; roles: Record<string, string[]>; rosterVisibility?: 'owner' | 'members';
  access?: AppCarryPlan['access'] | 'open'; seats?: Record<string, number>; terms?: AppCarryPlan['terms'];
  manageRoles?: string[]; sale?: Record<string, RoleSale>; setBy: string;
};

/**
 * Declare (or replace) it. Roles are taken as given: the node has no opinion about their names.
 * With `basedOn` (the version readCarryPlanVersion answered, null for no plan) the plan is written
 * only while it is still that version, and null is answered when another save came first, so the
 * caller decides again on the plan as it is now. A save that kept the stored sale or managers wrote
 * back the ones it had read, and a sale saved meanwhile was lost (security review portion 24, remark 8).
 */
export async function putCarryPlan(storage: Storage, input: CarryPlanInput): Promise<AppCarryPlan>;
export async function putCarryPlan(storage: Storage, input: CarryPlanInput, opts: { basedOn: number | null }): Promise<AppCarryPlan | null>;
export async function putCarryPlan(
  storage: Storage, input: CarryPlanInput, opts?: { basedOn: number | null },
): Promise<AppCarryPlan | null> {
  const roles: Record<string, string[]> = {};
  for (const [role, ids] of Object.entries(input.roles || {})) {
    if (!Array.isArray(ids)) continue;
    roles[String(role)] = [...new Set(ids.filter(x => typeof x === 'string' && x))];
  }
  const seats: Record<string, number> = {};
  for (const [role, n] of Object.entries(input.seats || {})) {
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) seats[String(role)] = Math.floor(n);
  }
  const terms: AppCarryPlan['terms'] = {};
  for (const [role, t] of Object.entries(input.terms || {})) {
    if (!t || typeof t !== 'object') continue;
    const days = typeof t.days === 'number' && t.days > 0 ? Math.floor(t.days) : undefined;
    const renewal = t.renewal === 'manual' || t.renewal === 'self-serve' || t.renewal === 'none' ? t.renewal : undefined;
    if (days !== undefined || renewal !== undefined) terms[String(role)] = { ...(days !== undefined ? { days } : {}), ...(renewal ? { renewal } : {}) };
  }
  const rec: AppCarryPlan = {
    appId: input.appId, roles, seats, terms,
    // `open` is the name the first cut of this used for what is now `members-free`. Stored records
    // carry it, so it is read as what it always meant rather than silently becoming something else.
    access: normalizeAccess(input.access),
    rosterVisibility: input.rosterVisibility === 'members' ? 'members' : 'owner',
    manageRoles: [...new Set((input.manageRoles ?? []).filter(r => typeof r === 'string' && r))],
    sale: normalizeSale(input.sale),
    updatedAt: new Date().toISOString(), setBy: input.setBy,
  };
  if (!opts) {
    await writePrivateRecord(storage, NS_PLAN, planKey(input.appId), rec);
    return rec;
  }
  const key = planKey(input.appId);
  const now = rec.updatedAt;
  if (opts.basedOn === null) {
    const made = await storage.createMemoryIfAbsent({
      key, ownerGaii: NS_PLAN, value: rec, visibility: 'private', tags: ['app-member'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    return made ? rec : null;
  }
  const stored = await storage.getMemory(NS_PLAN, key);
  if (!stored || stored.version !== opts.basedOn) return null;
  const written = await storage.setMemoryIfVersion({ ...stored, value: rec, visibility: 'private', version: stored.version + 1, updatedAt: now }, opts.basedOn);
  return written ? rec : null;
}

/**
 * Remove a member. Returns the row as it was, or null when there was none. A development right on
 * the same row stays unless `keepDevRight` is false. With `onlyIf`, the row is removed only while the
 * condition holds for the row as it is stored at the moment of the removal; null otherwise.
 */
export async function removeMember(
  storage: Storage, appId: string, principal: string,
  opts: { keepDevRight?: boolean; onlyIf?: (row: AppMemberRecord) => boolean } = {},
): Promise<AppMemberRecord | null> {
  // The RAW row: a lapsed membership is exactly the one the sweep needs to remove, and reading it
  // through getMember — which hides lapsed rows — left the sweep revoking the grants and then
  // finding nothing to delete, so the dead row stayed on the roster and kept holding a seat.
  // The development right lives on the same row and was granted through a different route. Removing
  // somebody from the member list took it with it, silently. The row stays as a pure builder's row
  // (empty role, nothing carried, no term), which is the shape putDevGrant writes for one. The
  // development-right revoke passes keepDevRight: false, because there the right is what goes.
  // Decided on the row as it is stored, and the decision is written on the version it read: the
  // builder's row with setMemoryIfVersion, the delete with deleteMemoryIfVersion. A write landed
  // meanwhile (a development right granted, a renewal paid) fails the version, and the decision is
  // made again on the row as it is now. The delete was unconditional, so it removed what that write
  // had just stored (security review portion 24, F-055e57a776).
  const key = memberKey(appId, principal);
  await readAppRecord(storage, NS_MEMBER, key, appId);
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const rec = await storage.getMemory(NS_MEMBER, key);
    const cur = rec?.value as AppMemberRecord | undefined;
    if (!rec || !cur || typeof cur !== 'object' || typeof cur.appId !== 'string' || !sameApp(cur.appId, appId)) return null;
    // A caller's condition on the row as it is now: the sweep removes only a row whose term still ended.
    if (opts.onlyIf && !opts.onlyIf(cur)) return null;
    if (typeof cur.dev === 'number' && opts.keepDevRight !== false) {
      const now = new Date().toISOString();
      const next: AppMemberRecord = { ...cur, role: '', level: null, offerings: [], expiresAt: null, renewal: null, updatedAt: now };
      // The paid term went with the membership: left on the row, a later refund of it removed a new one.
      delete next.paid;
      if (await storage.setMemoryIfVersion({ ...rec, value: next, version: rec.version + 1, updatedAt: now }, rec.version)) return cur;
      continue;
    }
    if (await storage.deleteMemoryIfVersion(NS_MEMBER, key, rec.version)) return cur;
  }
  throw new Error(`${NS_MEMBER} ${key} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/** Everyone who has asked and not yet been decided on. */
export async function listRequests(storage: Storage, appId: string, state: 'pending' | 'all' = 'pending'): Promise<AppMemberRequest[]> {
  const { items } = await listAppRecords(storage, NS_REQUEST, 'appmemreq.', appId);
  return items
    .map(r => r.value as AppMemberRequest)
    .filter(v => v && sameApp(v.appId, appId) && (state === 'all' || v.state === 'pending'))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/**
 * One person's ask, in any state, read by its key. The caller's own standing is read on every app
 * load, and listing the app's whole queue to find one row grew with every request the app had ever had.
 */
export async function getRequest(storage: Storage, appId: string, principal: string): Promise<AppMemberRequest | null> {
  const rec = await readAppRecord(storage, NS_REQUEST, requestKey(appId, principal), appId);
  const v = rec?.value as AppMemberRequest | undefined;
  return v && sameApp(v.appId, appId) ? v : null;
}

/** Ask to be let in, or update the note on an ask already made. */
export async function putRequest(
  storage: Storage,
  input: { appId: string; account: string; note?: string; state?: AppMemberRequest['state'] },
): Promise<AppMemberRequest> {
  const account = accountOf(input.account);
  // On the version that was read: the owner's decision and the person's note edit at the same moment
  // each apply to what the other wrote.
  const stored = await updateAppRecord<AppMemberRequest>(storage, NS_REQUEST, requestKey(input.appId, account), input.appId, (prev) => {
    const now = new Date().toISOString();
    const state = input.state ?? 'pending';
    // Asking again after a decline is a new ask: it is dated now and carries no decision.
    const reask = prev?.state === 'declined' && state === 'pending';
    return {
      appId: input.appId,
      owner: account,
      note: input.note ?? prev?.note ?? '',
      at: reask ? now : (prev?.at ?? now),
      state,
      ...(state === 'declined' ? { decidedAt: now } : {}),
    };
  });
  return stored!;
}

/** Drop an ask entirely (the owner declining and forgetting, or an approval consuming it). */
export async function removeRequest(storage: Storage, appId: string, principal: string): Promise<void> {
  await readAppRecord(storage, NS_REQUEST, requestKey(appId, principal), appId);
  await storage.deleteMemory(NS_REQUEST, requestKey(appId, principal));
}

/**
 * Change one private app record on the version that was read (record-cas.ts updateRecord): of two
 * writers at the same moment, the second re-reads and applies its change to what the first wrote.
 * A legacy row is moved to its current key first (readAppRecord). `mutate` gets the row, or null
 * when there is none or it belongs to another app (`appId` null: no app to compare), and may run
 * more than once. Answers the row as stored.
 */
export async function updateAppRecord<T extends object>(
  storage: Storage, ns: string, key: string, appId: string | null,
  mutate: (cur: T | null) => T | typeof UNCHANGED, opts: { tags?: string[]; firstVersion?: number } = {},
): Promise<T | null> {
  if (appId) await readAppRecord(storage, ns, key, appId);
  const tags = opts.tags ?? ['app-member'];
  return updateRecord<T | null>(storage, ns, key, (v) => {
    const row = v as (T & { appId?: unknown }) | undefined;
    if (!row || typeof row !== 'object') return null;
    return !appId || (typeof row.appId === 'string' && sameApp(row.appId, appId)) ? row : null;
  }, mutate, { tag: tags[0]!, tags, firstVersion: opts.firstVersion });
}

/** One private write, in the shape the memory substrate expects. */
export async function writePrivateRecord(
  storage: Storage, ns: string, key: string, value: unknown,
  opts: { tags?: string[]; createdAt?: string } = {},
): Promise<void> {
  const existing = await storage.getMemory(ns, key);
  const now = new Date().toISOString();
  await storage.setMemory({
    key,
    ownerGaii: ns,
    value,
    // PRIVATE, always. Who is a member is personal data about someone else, and the reason this
    // moved off the app side is that the default there was the opposite.
    visibility: 'private',
    tags: opts.tags ?? ['app-member'],
    ttlHours: null,
    version: (existing?.version ?? 0) + 1,
    createdAt: existing?.createdAt ?? opts.createdAt ?? now,
    updatedAt: now,
  });
}
