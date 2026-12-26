/**
 * @file group-shares.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Key-space shares: the decision engine behind "this owner lets this group read this
 *   key pattern". One place answers all three questions the table exists for — may this principal
 *   create a share, is this key covered for this reader right now, and what does each side see.
 * @structure
 *   - validateSharePattern() — what a pattern may cover before it is stored
 *   - isKeyShared() — the read decision, called from the shared access guard
 *   - accessorGroupIds() — the groups a principal reads through (its own GAII and its owner GHII)
 *   - listOutgoingShares() / listIncomingShares() — the owner's view and the reader's view
 *   - shareForReader() — a share without the owner's note and the principal that made it, for a reader
 *   - groupSharesFor() — GET /v1/groups/:id/shares: the owner's view or a member's view of one group
 * @usage
 *   import { isKeyShared } from '../services/group-shares.js';
 *   const hit = await isKeyShared(storage, record.ownerGaii, key, accessorGaii);
 * @version-history
 *   2026-12-26 — A person's notifications (`notif.`) are no longer shared: a new share is refused and one
 *     made before gives none of them (security review portion 76, decided 2026-12-26).
 *   2026-12-26 — A share covers no key the node keeps for itself, asked of every reserved list when it is
 *     made and again when a key is read through it (security review portion 76, coherence C1).
 *   2026-12-25 — A share is stored only while the account that makes it stands (security review portion 58, C1).
 *   2026-12-23 — An agent admitted on share:manage writes the owner's feed line (security review portion
 *     38, F-910faa33af).
 *   2026-12-14 — A reader who is not the share's owner (or one of the owner's agents) gets a share
 *     without its note and without the principal that made it, from one place: shareForReader, which
 *     listIncomingShares and groupSharesFor apply, so GET /v1/shares/incoming, GET
 *     /v1/groups/:id/shares and aimeat_share_list all answer the same (F-598250ef6e). GET
 *     /v1/groups/:id/shares asks groupSharesFor: the owner's view for the owner in person and for an
 *     agent that sees its owner's groups (consent:groups, services/sharing-groups/reach.ts), and a
 *     member's view (live shares only) for a member whose read permission is on (F-bf2f13f229).
 *   v1.0.0 -- 2026-08-11 -- Initial. Replaces the record-field share (`visibility:'group'` +
 *     one `groupId`), which could name only one group, had to be repeated on every write, and
 *     could not cover a key space that does not exist yet.
 */
import type { Storage, GroupShareRecord, SharingGroupRecord } from '../storage/interface.js';
import { consentMatchPattern } from '../storage/pattern-utils.js';
import { parseGaiiLoose, ownerGhiiOf } from '../utils/gaii.js';
import { isReservedServerKey, serverKeysReachedBy } from '../utils/reserved-keys.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { accountsNow } from './account/late-write.js';
import type { CallerContext } from './caller-context.js';
import { seesOwnersGroups } from './sharing-groups/reach.js';
import { noteStandingUse } from './ai-standing/use.js';

/** How many shares one owner may hold. Not a policy so much as a backstop against a runaway loop. */
export const MAX_SHARES_PER_OWNER = 500;

/**
 * What a share pattern may cover.
 *
 * The pattern language is the consent one (`storage/pattern-utils.ts`): `*` is exactly one segment
 * and `**` is the rest of the key. Same wildcard, same meaning, on purpose — a node where `*` means
 * two different things depending on which feature reads it is a node where nobody can predict what
 * they just agreed to.
 *
 * Two things are refused rather than trimmed, because a share that quietly covers less (or more)
 * than the person believed is worse than an error:
 *
 * 1. **A pattern with no literal prefix.** `*`, `**` and `**.something` would hand over the owner's
 *    whole keyspace, or an unbounded slice of it, in one gesture. Sharing is per key space; giving
 *    away everything is not a share, and there is no interface anywhere that asks for it.
 * 2. **Anything reaching a reserved server key.** `openrouter.*` holds the URL a decrypted AI key is
 *    posted to, `ai-usage.*` the spend cap, `profile.*` the public directory inputs. These are
 *    server-trusted config the node itself reads; handing them to another account is not a sharing
 *    decision an owner can meaningfully make, so it is not offered. The records one service writes
 *    (`parties`, `identity.adult.*`) are the same: `parties` holds outside people's contact data.
 */
export function validateSharePattern(pattern: string): { ok: true } | { ok: false; code: string; message: string } {
  const p = (pattern ?? '').trim();
  if (!p) return { ok: false, code: 'INVALID_PATTERN', message: 'A share needs a key pattern.' };
  if (p.length > 400) return { ok: false, code: 'INVALID_PATTERN', message: 'Key pattern is too long (max 400 characters).' };

  // The literal head: everything before the first wildcard. A share must be anchored somewhere.
  const firstStar = p.indexOf('*');
  const literalHead = firstStar === -1 ? p : p.slice(0, firstStar);
  if (literalHead.replace(/[./]/g, '').length < 3) {
    return {
      ok: false, code: 'PATTERN_TOO_BROAD',
      message: 'A share must name a key space, not the whole namespace. Give at least three characters before the first wildcard, e.g. "deliveries.abc.**".',
    };
  }

  // Every list of utils/reserved-keys.ts, in both directions (serverKeysReachedBy). This looped over one
  // of its lists, so the records only a service writes were shareable (security review portion 76, C1).
  const reserved = serverKeysReachedBy(p).find(space => !SHAREABLE_SERVER_PREFIXES.some(open => space === open));
  if (reserved) {
    return {
      ok: false, code: 'RESERVED_KEY',
      message: `"${reserved}${reserved.endsWith('.') ? '*' : ''}" is managed by AIMEAT on your behalf and cannot be shared.`,
    };
  }
  return { ok: true };
}

/**
 * Server-written key spaces an owner may still share: the data space negotiations and transfers of
 * their data packages are theirs to show to somebody who helps them. Their notifications are not here,
 * because a notification can quote what another person wrote to them.
 */
const SHAREABLE_SERVER_PREFIXES: readonly string[] = ['dsp.'];

/**
 * May a share carry this key at all? A share made before its key was reserved, or with a pattern wide
 * enough to grow over one, stands for every other key it covers and never for a server key.
 */
function shareMayCarry(key: string): boolean {
  return !isReservedServerKey(key) || SHAREABLE_SERVER_PREFIXES.some(open => key.startsWith(open));
}

/** Live = not past its expiry. A share with no expiry runs until it is revoked. */
function isLive(share: GroupShareRecord, now: number): boolean {
  if (!share.expiresAt) return true;
  return new Date(share.expiresAt).getTime() > now;
}

/**
 * The identities a principal is recognised by when reading through a group.
 *
 * An agent is a member in its own right (`bot#alice@node` added directly) AND through the human who
 * owns it (`alice@node` added as a person). Both are checked, because an owner adding "alice" means
 * alice, and alice acts through her agents. An owner session resolves to its GHII before it gets
 * here, so the two cases meet in the same list.
 */
function accessorIdentities(accessorGaii: string): string[] {
  const out = new Set<string>([accessorGaii]);
  const owner = ownerGhiiOf(accessorGaii);
  if (owner && owner !== accessorGaii) out.add(owner);
  const parsed = parseGaiiLoose(accessorGaii);
  if (parsed.owner && parsed.node) out.add(`${parsed.owner}@${parsed.node}`);
  return [...out];
}

/** The groups this principal reads through, with the member row that admitted them. */
export async function accessorGroups(storage: Storage, accessorGaii: string): Promise<SharingGroupRecord[]> {
  if (!accessorGaii || accessorGaii === 'anonymous') return [];
  const seen = new Set<string>();
  const groups: SharingGroupRecord[] = [];
  for (const identity of accessorIdentities(accessorGaii)) {
    for (const g of await storage.listSharingGroupsByMember(identity)) {
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      groups.push(g);
    }
  }
  return groups;
}

/** Does the member row (or the group default) actually carry read? A group can hold a muted member. */
function mayRead(group: SharingGroupRecord, accessorGaii: string): boolean {
  const identities = new Set(accessorIdentities(accessorGaii));
  const member = group.members.find(m => identities.has(m.identifier));
  if (!member) return false;
  return (member.permissions ?? group.defaultPermissions).read === true;
}

/**
 * Is this key shared with this reader right now?
 *
 * Two indexed reads and a pattern match: the reader's groups, the shares pointing at them, then the
 * pattern. Nothing here consults the record's own visibility — that is the point of the design. A
 * `private` record covered by a live share is readable by the group, and stays private to everyone
 * else, so sharing something never changes what it is.
 */
export async function isKeyShared(
  storage: Storage,
  ownerGaii: string,
  key: string,
  accessorGaii: string,
): Promise<{ shared: boolean; shareId?: string }> {
  if (!accessorGaii || accessorGaii === 'anonymous' || !shareMayCarry(key)) return { shared: false };

  const groups = (await accessorGroups(storage, accessorGaii))
    // Only groups belonging to the owner of the record can reach it. A group of the reader's own
    // never grants them anything of someone else's, however it is named.
    .filter(g => g.ownerGaii === ownerGaii || ownerGhiiOf(g.ownerGaii) === ownerGhiiOf(ownerGaii))
    .filter(g => mayRead(g, accessorGaii));
  if (groups.length === 0) return { shared: false };

  const now = Date.now();
  const shares = await storage.listGroupSharesByGroups(groups.map(g => g.id));
  for (const share of shares) {
    if (ownerGhiiOf(share.ownerGaii) !== ownerGhiiOf(ownerGaii)) continue;
    if (!isLive(share, now)) continue;
    if (consentMatchPattern(share.keyPattern, key)) return { shared: true, shareId: share.id };
  }
  return { shared: false };
}

// ── Making and revoking one, for both doors ──────────────────────────────────

export type ShareResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: string; message: string };

export interface ShareCaller {
  /** The OWNER identity the share belongs to, already resolved from the session. */
  ownerGaii: string;
  scopes: string[];
  roles: string[];
  /** The exact principal acting, for the audit column. Equals ownerGaii for an owner session. */
  principal: string;
}

/**
 * Making a share is its own permission, `share:manage`, and no wildcard carries it
 * (see SCOPES_OUTSIDE_WILDCARD).
 *
 * `memory:write` does not cover it and must not be read as covering it: writing the owner's own
 * records and handing another account a standing right to read them are different favours, and the
 * second is the one the owner would want to be asked about. Same reasoning `exchange:grant` states
 * for giving away what the owner sells. "Full access" is one click, and nobody clicking it is
 * deciding that an agent may publish their memory to people they never named.
 */
function gate(caller: ShareCaller): Extract<ShareResult<never>, { ok: false }> | null {
  // The human at their own keyboard, and nobody else. An AGENT's token carries its owner's `owner`
  // role too (routes/auth.ts copies it on), so a plain `roles.includes('owner')` would wave through
  // every agent of every owner and the permission would mean nothing. The exclusion is what makes
  // it a permission rather than a label.
  const isHumanOwnerSession = (caller.roles.includes('owner') || caller.roles.includes('operator'))
    && !caller.roles.includes('agent')
    && !caller.roles.includes('ecosystem')
    && !caller.roles.includes('app');
  if (isHumanOwnerSession) return null;
  if (scopeIsCovered(caller.scopes, 'share:manage')) {
    noteStandingUse(caller.principal, ['share:manage']);
    return null;
  }
  return {
    ok: false, status: 403, code: 'SCOPE_DENIED',
    message: 'Sharing a key space with someone else needs the "share:manage" permission, which this session does not have.',
  };
}

export interface ShareInput {
  groupId: string;
  keyPattern: string;
  note?: string;
  expiresAt?: string | null;
}

/** One implementation, called by REST and by MCP. The gate, the ownership check and the ceiling live here. */
export async function createShare(
  deps: { storage: Storage; newId: () => string; now: () => string },
  caller: ShareCaller,
  input: ShareInput,
): Promise<ShareResult<GroupShareRecord>> {
  const denied = gate(caller);
  if (denied) return denied;

  const account = await accountsNow(deps.storage, caller.ownerGaii);
  const group = await deps.storage.getSharingGroup(input.groupId);
  // A group that is not the caller's is reported as missing rather than forbidden: whether a
  // stranger's group exists is not something an outsider gets to learn by asking.
  if (!group || ownerGhiiOf(group.ownerGaii) !== ownerGhiiOf(caller.ownerGaii)) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Sharing group not found' };
  }

  const verdict = validateSharePattern(input.keyPattern);
  if (!verdict.ok) {
    return { ok: false, status: verdict.code === 'RESERVED_KEY' ? 403 : 400, code: verdict.code, message: verdict.message };
  }

  const existing = await deps.storage.listGroupSharesByOwner(caller.ownerGaii);
  if (existing.length >= MAX_SHARES_PER_OWNER) {
    return {
      ok: false, status: 413, code: 'QUOTA_EXCEEDED',
      message: `Maximum ${MAX_SHARES_PER_OWNER} shares per owner. Revoke one you no longer need, or widen a pattern instead of adding another.`,
    };
  }
  // The same pattern to the same group twice is the same share. Return the one that exists rather
  // than growing a second row that revoking the first would not undo.
  const duplicate = existing.find(s => s.groupId === input.groupId && s.keyPattern === input.keyPattern.trim());
  if (duplicate) return { ok: true, value: duplicate };

  const record: GroupShareRecord = {
    id: deps.newId(),
    groupId: input.groupId,
    ownerGaii: caller.ownerGaii,
    keyPattern: input.keyPattern.trim(),
    createdAt: deps.now(),
    createdBy: caller.principal,
    ...(input.note ? { note: input.note } : {}),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  };
  return { ok: true, value: await account.write(() => deps.storage.createGroupShare(record)) };
}

/** Revoking is immediate: the next read finds no share and falls back to the record's own tier. */
export async function revokeShare(
  deps: { storage: Storage },
  caller: ShareCaller,
  shareId: string,
): Promise<ShareResult<GroupShareRecord>> {
  const denied = gate(caller);
  if (denied) return denied;
  const share = await deps.storage.getGroupShare(shareId);
  if (!share || ownerGhiiOf(share.ownerGaii) !== ownerGhiiOf(caller.ownerGaii)) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Share not found' };
  }
  await deps.storage.deleteGroupShare(shareId);
  return { ok: true, value: share };
}

/** What this owner has given away, and to whom. The Access tab's own question. */
export async function listOutgoingShares(storage: Storage, ownerGaii: string): Promise<GroupShareRecord[]> {
  return storage.listGroupSharesByOwner(ownerGaii);
}

/**
 * What has been shared WITH this principal. The half whose absence made the old feature unusable:
 * a reader had to be handed the owner's identity and the exact key out of band, because nothing on
 * the node would tell them what they had been given.
 */
export async function listIncomingShares(storage: Storage, accessorGaii: string): Promise<ReaderShare[]> {
  const groups = (await accessorGroups(storage, accessorGaii)).filter(g => mayRead(g, accessorGaii));
  if (groups.length === 0) return [];
  const now = Date.now();
  return (await storage.listGroupSharesByGroups(groups.map(g => g.id)))
    .filter(s => isLive(s, now))
    .map(s => shareForReader(s, accessorGaii));
}

/** A share as a reader sees it: no `note` and no `createdBy` unless the reader is the share's owner. */
export type ReaderShare = Omit<GroupShareRecord, 'note' | 'createdBy'> & { note?: string; createdBy?: string };

/**
 * A share as this reader may see it. The note is the owner's own reminder ("not shown to the
 * reader", storage/types GroupShareRecord) and `createdBy` names which of the owner's sessions or
 * agents made the share; both stay with the owner. The owner in person and the owner's own agents
 * read the share whole, because they act in the owner's account.
 */
export function shareForReader(share: GroupShareRecord, readerPrincipal: string): ReaderShare {
  if (readerPrincipal && ownerGhiiOf(readerPrincipal) === ownerGhiiOf(share.ownerGaii)) return share;
  const shown: ReaderShare = { ...share };
  delete shown.note;
  delete shown.createdBy;
  return shown;
}

/** The caller of groupSharesFor: the session's CallerContext fields the group reach rule reads. */
export type GroupSharesCaller = Pick<CallerContext, 'principal' | 'ownerGhii' | 'inPerson' | 'has'>;

/**
 * What one group reaches, for GET /v1/groups/:id/shares. Two views, decided by the rules the other
 * read paths already ask:
 *   - The owner's view (every share, expired ones too, with the note): the owner in person, and an
 *     agent that sees its owner's groups (consent:groups; services/sharing-groups/reach.ts, ruling
 *     2026-11-13). An agent of the owner without that word is told which word it needs.
 *   - A member's view (the live shares, without the owner's fields): a member whose read permission
 *     is on, by its own identity or through the person it acts for, as listIncomingShares decides.
 *     A member whose read permission the owner turned off is told so.
 * Anyone else gets the answer of a group that does not exist.
 */
export async function groupSharesFor(
  storage: Storage, caller: GroupSharesCaller, groupId: string,
): Promise<ShareResult<ReaderShare[]>> {
  const group = await storage.getSharingGroup(groupId);
  if (!group) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Sharing group not found' };
  const ownersAccount = group.ownerGaii === caller.principal || ownerGhiiOf(group.ownerGaii) === ownerGhiiOf(caller.ownerGhii);
  if (ownersAccount && (group.ownerGaii === caller.principal || seesOwnersGroups(caller))) {
    return { ok: true, value: await storage.listGroupSharesByGroups([groupId]) };
  }
  if (mayRead(group, caller.principal)) {
    const now = Date.now();
    return {
      ok: true,
      value: (await storage.listGroupSharesByGroups([groupId])).filter(s => isLive(s, now)).map(s => shareForReader(s, caller.principal)),
    };
  }
  if (ownersAccount) {
    return {
      ok: false, status: 403, code: 'SCOPE_DENIED',
      message: 'An agent reads its owner\'s sharing groups with the "consent:groups" permission, which this session does not have. The owner can grant it to this agent.',
    };
  }
  const identities = new Set(accessorIdentities(caller.principal));
  if (group.members.some(m => identities.has(m.identifier))) {
    return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'The owner of this group has turned off your read permission in it, so it shows you no shares.' };
  }
  return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Sharing group not found' };
}
