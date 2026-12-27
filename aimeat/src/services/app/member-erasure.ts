/**
 * @file src/services/app/member-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app-roster part of erasing an account: one step of eraseOwner
 *   (services/owner/erasure.ts).
 *
 *   WHY IT EXISTS. The roster records of services/app-members/members.ts and the blanket development rights
 *   of services/app-rights/dev-grant.ts live in platform-owned namespaces (`app-member`, ...), keyed by the
 *   bare, lowercased account name. The storage cascade deletes by owner identity and never sees
 *   them, and an erased username is released for reuse. So without this step the next person to
 *   register the name inherited the previous person's memberships, roles, development rights,
 *   pending requests and visit history, and the previous person's apps kept a roster and a carry
 *   plan with nobody behind them.
 *
 *   WHAT GOES.
 *   - Every record that names the account as the member, requester, visitor or blanket grantee, on
 *     every app of the node.
 *   - Every record of every app the account OWNED: other people's member rows, requests and visits,
 *     the carry plan, and the blanket rights the account gave. The roster of an app goes with the app.
 *
 *   FOR GOOD, NOT TO THE BIN. storage.deleteMemory moves a row to the bin, where it can be restored by
 *   key until the sweeper runs. An erased person's records must not come back that way, so this uses
 *   bulkDeleteMemory (a hard delete on both providers) and also takes rows that an earlier removal
 *   already put in the bin.
 *
 *   NOT HERE: the zero-priced exchange grants an approval issued (services/app/grant-sync.ts). They live
 *   in the metered-grant namespace, keyed by a hash of the consumer's GHII; the step in
 *   services/entitlement/erasure.ts revokes them, together with the paid contracts.
 * @structure eraseAppMembership(storage, account) → AppMembershipErasure · appMembershipOf(storage, account)
 * @usage const counts = await eraseAppMembership(storage, 'bob');
 * @version-history
 *   2026-12-25 — A record another writer removes while the pages are read leaves none out of the erasure
 *     (security review portion 59, F-bc9dc1a667).
 *   2026-12-23 — The invitations go before the member rows, so one that becomes a membership at that moment
 *     leaves no row of the erased person (security review portion 43).
 *   2026-12-13 — appMembershipOf: the live records that are the account's own, read by the erasure's
 *     keys, for the account's data export.
 *   2026-11-04 — No per-key fallback for a storage without bulkDeleteMemory: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   v1.1.0 — 2026-10-01 — App roster invitations (`app-member-invite`, services/app-member-invites.ts)
 *     go too: the ones the account sent, every one of the apps it owned, and every one addressed to
 *     its verified address, found by the address hash on its identity record.
 *   v1.0.0 — 2026-10-01 — Initial: account erasure left app-membership records behind for a reused name.
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { MEMORY_PAGE_SIZE, deletedMemoryPages, listAllMemoryPages } from '../../storage/memory-pages.js';
import { accountOf, bareOwner, NS_MEMBER, NS_REQUEST, NS_PLAN, NS_SEEN } from '../app-members/members.js';
import { NS_INVITE, INVITE_PREFIX } from './member-invites.js';

/**
 * The development rights' own namespace, as services/app-rights/dev-grant.ts writes it. That module keeps the
 * constant private, so it is repeated here; a rename there that is not made here leaves the records
 * behind, which test/unit/app-member-erasure.test.ts detects.
 */
const NS_BLANKET = 'app-dev-blanket';

/** How many records of each kind the step deleted. */
export interface AppMembershipErasure {
  /** Member rows: the account's own on any app, and every row of the apps it owned. */
  members: number;
  /** Membership requests, by the same rule. */
  requests: number;
  /** Visit records, by the same rule. */
  visits: number;
  /** Carry plans of the apps the account owned. */
  plans: number;
  /** Blanket development rights the account gave or held. */
  blanketGrants: number;
  /**
   * App roster invitations: the ones the account sent, every one of the apps it owned, and every one
   * addressed to the account's verified address.
   */
  invites: number;
}

/** A record address for bulkDeleteMemory. */
type Ref = { ownerGaii: string; key: string };

/**
 * Every record of one namespace under one key prefix, live rows and rows in the bin alike. Pinned to
 * the exact namespace, because `ownerPrefix: 'app-member'` also matches `app-member-request` and the
 * others.
 */
async function scan(storage: Storage, ns: string, prefix: string, withBin = true): Promise<MemoryRecord[]> {
  const { items: rows } = await listAllMemoryPages(storage, { ownerPrefix: ns, prefix });
  if (withBin) for await (const page of deletedMemoryPages(storage, { ownerPrefix: ns, prefix }, MEMORY_PAGE_SIZE)) rows.push(...page);
  return rows.filter(r => r.ownerGaii === ns);
}

/**
 * The app-id segment and the account segment of a per-app key (`<prefix><segment>.<account>`). The
 * segment never holds a dot (app-record-keys.ts: `v2-<hex>`, or the legacy `[a-z0-9-]` slug), so the
 * first dot after the prefix ends it and the rest is the account, dots included.
 */
function splitKey(key: string, prefix: string): { segment: string; account: string } {
  const rest = key.slice(prefix.length);
  const dot = rest.indexOf('.');
  return dot < 0 ? { segment: rest, account: '' } : { segment: rest.slice(0, dot), account: rest.slice(dot + 1) };
}

/**
 * The owner account of the app a record belongs to, lowercased, or '' when it cannot be told. Read
 * from the record's `appId` (`owner/filename`), else decoded from a `v2-<hex>` key segment, which is
 * the canonical app id in hex. A legacy slug cannot be decoded, but legacy rows carry `appId`.
 */
function appOwnerOf(row: MemoryRecord, segment: string): string {
  const appId = (row.value as { appId?: unknown } | null)?.appId;
  let id = typeof appId === 'string' ? appId : '';
  // Buffer.from does not throw on bad hex; it stops at the first bad pair, and a result without a
  // slash is then rejected below.
  if (!id && segment.startsWith('v2-')) id = Buffer.from(segment.slice(3), 'hex').toString('utf8');
  const slash = id.indexOf('/');
  return slash > 0 ? accountOf(id.slice(0, slash)) : '';
}

/** One live record, as the account's data export gives it. */
export interface AppRosterRecord { key: string; value: unknown; updated_at: string }

/** The roster records that are the account's own, as its data export gives them. */
export interface AppMembershipOfAccount {
  /** Its membership, its requests and its visits, on any app. */
  members: AppRosterRecord[];
  requests: AppRosterRecord[];
  visits: AppRosterRecord[];
  /** The carry plans of the apps it owns. */
  plans: AppRosterRecord[];
  /** Blanket development rights it gave or holds. */
  blanketGrants: AppRosterRecord[];
  /** Roster invitations it sent. */
  invitesSent: AppRosterRecord[];
}

/**
 * The live roster records eraseAppMembership deletes that are the account's own, read by the same keys,
 * for the account's data export. Other people's member rows, requests, visits and invitations on the
 * account's apps are theirs, and an invitation someone else sent to the account's address is the
 * sender's: neither is here.
 */
export async function appMembershipOf(storage: Storage, account: string): Promise<AppMembershipOfAccount> {
  const who = accountOf(account);
  const out: AppMembershipOfAccount = { members: [], requests: [], visits: [], plans: [], blanketGrants: [], invitesSent: [] };
  if (!who) return out;
  const view = (r: MemoryRecord): AppRosterRecord => ({ key: r.key, value: r.value, updated_at: r.updatedAt });
  const perApp: Array<[keyof AppMembershipOfAccount, string, string]> = [
    ['members', NS_MEMBER, 'appmember.'], ['requests', NS_REQUEST, 'appmemreq.'], ['visits', NS_SEEN, 'appmemseen.'],
  ];
  for (const [kind, ns, prefix] of perApp) {
    for (const row of await scan(storage, ns, prefix, false)) {
      if (splitKey(row.key, prefix).account === who) out[kind].push(view(row));
    }
  }
  for (const row of await scan(storage, NS_PLAN, 'appmemplan.', false)) {
    if (appOwnerOf(row, row.key.slice('appmemplan.'.length)) === who) out.plans.push(view(row));
  }
  for (const row of await scan(storage, NS_BLANKET, 'appdevall.', false)) {
    const { segment: owner, account: grantee } = splitKey(row.key, 'appdevall.');
    const v = row.value as { owner?: unknown; grantee?: unknown } | null;
    if (owner === who || grantee === who || v?.owner === who || v?.grantee === who) out.blanketGrants.push(view(row));
  }
  for (const row of await scan(storage, NS_INVITE, INVITE_PREFIX, false)) {
    const v = row.value as { invitedBy?: unknown } | null;
    if (typeof v?.invitedBy === 'string' && accountOf(v.invitedBy) === who) out.invitesSent.push(view(row));
  }
  return out;
}

/** Delete for good. Hard on both providers. */
async function hardDelete(storage: Storage, refs: Ref[]): Promise<number> {
  if (!refs.length) return 0;
  return storage.bulkDeleteMemory(refs);
}

/**
 * Delete every app-roster record of an erased account: what it held on any app, and the whole roster,
 * carry plan and blanket rights of the apps it owned. Uses only Storage interface calls, so both
 * providers run the same code. Returns how many records of each kind went.
 *
 * @param storage the node storage; inside eraseOwner this runs in its transaction
 * @param account the erased account name, in any case (`bob`, `Bob`, `bob@node`)
 */
export async function eraseAppMembership(storage: Storage, account: string): Promise<AppMembershipErasure> {
  const who = accountOf(account);
  const result: AppMembershipErasure = { members: 0, requests: 0, visits: 0, plans: 0, blanketGrants: 0, invites: 0 };
  if (!who) return result;
  // The account's verified address hash, read before the owner record goes (eraseOwner runs this
  // step ahead of storage.deleteOwner). An invitation names an address, not an account, so this
  // hash is the only thing that ties an invitation to the person being erased.
  const emailHash = (await storage.getGHIIByOwner(bareOwner(account)))?.emailHash ?? null;

  // Invitations: `appmeminv.<segment>.<address hash>`. The ones the account sent (invitedBy names one
  // of its principals), every one of an app it owned, and every one addressed to its own address. Before the
  // member rows: an invitation that is becoming a membership at this moment deletes its own record in the same
  // transaction, so this delete waits for that row to be written, and the scan below finds it.
  const invites: Ref[] = [];
  for (const row of await scan(storage, NS_INVITE, INVITE_PREFIX)) {
    const { segment, account: hash } = splitKey(row.key, INVITE_PREFIX);
    const v = row.value as { invitedBy?: unknown; emailHash?: unknown } | null;
    const sentBy = typeof v?.invitedBy === 'string' ? accountOf(v.invitedBy) : '';
    if (sentBy === who || appOwnerOf(row, segment) === who || (emailHash && (hash === emailHash || v?.emailHash === emailHash))) {
      invites.push({ ownerGaii: NS_INVITE, key: row.key });
    }
  }
  result.invites = await hardDelete(storage, invites);

  const perApp: Array<[keyof AppMembershipErasure, string, string]> = [
    ['members', NS_MEMBER, 'appmember.'],
    ['requests', NS_REQUEST, 'appmemreq.'],
    ['visits', NS_SEEN, 'appmemseen.'],
  ];
  for (const [kind, ns, prefix] of perApp) {
    const refs: Ref[] = [];
    for (const row of await scan(storage, ns, prefix)) {
      const { segment, account: rowAccount } = splitKey(row.key, prefix);
      if (rowAccount === who || appOwnerOf(row, segment) === who) refs.push({ ownerGaii: ns, key: row.key });
    }
    result[kind] = await hardDelete(storage, refs);
  }

  // The carry plan is one record per app (`appmemplan.<segment>`), so only the owner rule applies.
  const plans: Ref[] = [];
  for (const row of await scan(storage, NS_PLAN, 'appmemplan.')) {
    if (appOwnerOf(row, row.key.slice('appmemplan.'.length)) === who) plans.push({ ownerGaii: NS_PLAN, key: row.key });
  }
  result.plans = await hardDelete(storage, plans);

  // Blanket rights: `appdevall.<owner>.<grantee>`. An owner name holds no dot, so the first dot after
  // the prefix ends it; the record's own fields are read too, in case a key was written another way.
  const blanket: Ref[] = [];
  for (const row of await scan(storage, NS_BLANKET, 'appdevall.')) {
    const { segment: owner, account: grantee } = splitKey(row.key, 'appdevall.');
    const v = row.value as { owner?: unknown; grantee?: unknown } | null;
    if (owner === who || grantee === who || v?.owner === who || v?.grantee === who) {
      blanket.push({ ownerGaii: NS_BLANKET, key: row.key });
    }
  }
  result.blanketGrants = await hardDelete(storage, blanket);
  return result;
}
