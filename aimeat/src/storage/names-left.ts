/**
 * @file src/storage/names-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What becomes of the names that account erasures before 2026-12-25 left in other people's
 *   records, decided one page of rows at a time. An erasure takes them out from that day on
 *   (erased-names.ts); the start step services/owner/names-left-once.ts reads what is older. Both
 *   providers read and write the rows; the decisions are here.
 *
 *   POSITIVE EVIDENCE ONLY. A name goes when it is an identity of this node, in a field that holds an
 *   identity, and no account holds it. A name an account holds stays, with one exception: a contact last
 *   written before that account was made was linked to an earlier holder. Any other row that is older than
 *   the account that holds its name is counted under the name and stays, for the operator to decide.
 *   Another node's identity, a reserved word and a bare word are never taken for an account, with one
 *   exception: who invited a member is stored as the bare account name.
 *
 *   A name that an unfinished erasure keeps reserved has an owner record without a profile
 *   (services/owner/erasure-pending.ts). It is held, and nothing counts as older than it: running that
 *   erasure again settles its rows.
 * @structure LEFT_NAME_PARTS · LeftNamePart · DOER_COLUMNS · LeftNamesInput · LeftNamesPage · accountNamed ·
 *   inviterIdentity · HolderRow · holdersFrom · namesIn · markers · labellers · LeftNames
 * @usage const names = new LeftNames(nodeId, holdersFrom(rows), pseudonymOf);
 *   const next = names.label(row); // the changed row, or null when it stays
 * @version-history
 *   v1.1.0 — 2026-12-26 — Who archived an organism or a record, who deleted a record, who invited a member.
 *     A stored name that is not text names nobody (security review portion 59).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, rows of older erasures).
 */
import { localAccountOf, validateOwnerName } from '../utils/gaii.js';
import {
  approvalWithoutParty, erasedNames, labelWithoutParty, withoutPartyMarks, type ApprovalNames, type ErasedNames, type LabelNames,
} from './erased-names.js';
import type { Reactions } from './board-changes.js';

/** The places a name can stand in, each read to its end in pages. */
export const LEFT_NAME_PARTS = [
  'contacts', 'help_answers', 'help_referrals', 'message_marks', 'board_marks', 'labels', 'approvals',
  'organism_archivers', 'member_inviters', 'memory_archivers', 'memory_deleters',
] as const;
export type LeftNamePart = typeof LEFT_NAME_PARTS[number];

/**
 * The columns that say who archived, deleted or invited, with the time of it. The same columns the erasure
 * decides by its list (ERASED_ACCOUNT_RECORDS). An inviter is stored as the bare account name.
 */
export const DOER_COLUMNS = [
  { pg: 'Organism', sqlite: 'organisms', column: 'archivedBy', at: 'archivedAt' },
  { pg: 'OrganismMembership', sqlite: 'organism_memberships', column: 'invitedBy', at: 'joinedAt' },
  { pg: 'Memory', sqlite: 'memory', column: 'archivedBy', at: 'archivedAt' },
  { pg: 'Memory', sqlite: 'memory', column: 'deletedBy', at: 'deletedAt' },
] as const;

export interface LeftNamesInput {
  nodeId: string;
  part: LeftNamePart;
  /** Where the page before ended, as it answered in `next`; null for the first page. */
  after: string[] | null;
  /** The most rows one page reads. */
  limit: number;
  /** The pseudonym for a name nobody holds: the same one for the same name through the whole step. */
  pseudonymOf(name: string): string;
}

export interface LeftNamesPage {
  /** Where the next page begins, or null after the last. */
  next: string[] | null;
  /** Rows changed or removed. */
  changed: number;
  /** Rows that stay and are older than the account that holds their name now, counted by that name. */
  older: Record<string, number>;
}

/**
 * The account of this node that a full identity names (`name@node`, or an agent's or app's of it), or null.
 * A value from a stored JSON field can be anything: one that is not text names nobody.
 */
export function accountNamed(identity: unknown, nodeId: string): string | null {
  if (typeof identity !== 'string' || !identity.endsWith(`@${nodeId}`)) return null;
  const name = localAccountOf(identity);
  return name && validateOwnerName(name) === null ? name : null;
}

/** An inviter as a full identity: a bare name is an account of this node (services/invitations.ts), and `sso:…` is none. */
export const inviterIdentity = (invitedBy: string, nodeId: string): string => (/[@:]/.test(invitedBy) ? invitedBy : `${invitedBy}@${nodeId}`);

/** One account record that holds a name: its owner row, or its profile. */
export interface HolderRow { name: string; kind: 'owner' | 'profile'; createdAt: string | Date | null }

/** Since when each held name is held, in milliseconds; -Infinity where nothing may count as older. */
export function holdersFrom(rows: readonly HolderRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const name of new Set(rows.map(r => r.name))) {
    const mine = rows.filter(r => r.name === name);
    const whole = mine.some(r => r.kind === 'owner') && mine.some(r => r.kind === 'profile');
    const since = Math.min(...mine.map(r => new Date(r.createdAt ?? Number.NaN).getTime()));
    out.set(name, whole && Number.isFinite(since) ? since : -Infinity);
  }
  return out;
}

type Dated = string | Date | null | undefined;

/** Every account name the identities of a page name on this node: whose holders the provider reads. */
export function namesIn(identities: ReadonlyArray<string | null | undefined>, nodeId: string): string[] {
  return [...new Set(identities.map(id => accountNamed(id, nodeId)).filter((n): n is string => n !== null))];
}

/** Who gave a mark on a post. A value that is no list of identities gives none. */
export const markers = (record: Reactions | null): string[] =>
  Object.values(record ?? {}).flat().filter((id): id is string => typeof id === 'string');

/** The events of a stored history. Anything else in it is no event and stays as it is, as at an erasure (labelWithoutParty). */
const eventsOf = (row: LabelNames): LabelNames['history'] => (Array.isArray(row.history) ? row.history.filter(e => !!e && typeof e === 'object') : []);

/** Who set or proposed a label, now and before. */
export const labellers = (row: LabelNames): Array<string | undefined> => [row.setBy, row.suggestion?.by, ...eventsOf(row).map(e => e.by)];

/** The decisions for the rows of one page, with the holders of every name the page reads. */
export class LeftNames {
  /** Rows older than the account that holds their name, by name. */
  readonly older: Record<string, number> = Object.create(null) as Record<string, number>;

  constructor(
    private readonly nodeId: string,
    private readonly holders: ReadonlyMap<string, number>,
    private readonly pseudonymOf: (name: string) => string,
  ) {}

  /** Whether an identity names an account of this node that nobody holds. */
  gone(identity: string | null | undefined): boolean {
    const name = accountNamed(identity, this.nodeId);
    return name !== null && !this.holders.has(name);
  }

  /** The held name of an identity written at `at`, when that is before the account that holds it was made. */
  private earlier(identity: string | null | undefined, at: Dated): string | null {
    const name = accountNamed(identity, this.nodeId);
    const since = name === null ? undefined : this.holders.get(name);
    return since !== undefined && !!at && new Date(at).getTime() < since ? name : null;
  }

  /** Count one row for every held name it was written under too early. */
  private count(identities: ReadonlyArray<readonly [string | null | undefined, Dated]>): void {
    for (const name of new Set(identities.map(([id, at]) => this.earlier(id, at)))) if (name) this.older[name] = (this.older[name] ?? 0) + 1;
  }

  private parties(identities: ReadonlyArray<string | null | undefined>): ErasedNames[] {
    const names = new Set(identities.filter(id => this.gone(id)).map(id => accountNamed(id, this.nodeId)!));
    return [...names].map(name => erasedNames(name, [`${name}@${this.nodeId}`], this.pseudonymOf(name)));
  }

  /** Whether a contact loses its link: nobody holds the name, or the card is older than the account that does. */
  contact(row: { ghii: string; updatedAt: string }): boolean {
    return this.gone(row.ghii) || this.earlier(row.ghii, row.updatedAt) !== null;
  }

  /** Whether one identity with the time it was written goes: a helper, a mark on a message. */
  single(identity: string, at: Dated): boolean {
    if (this.gone(identity)) return true;
    this.count([[identity, at]]);
    return false;
  }

  /** The pseudonym for one identity with the time it was written, or null when it stays. */
  renamed(identity: string, at: Dated): string | null {
    return this.single(identity, at) ? this.pseudonymOf(accountNamed(identity, this.nodeId)!) : null;
  }

  /** What to do with many rows of one identity: the pseudonym they take, the time before which they count, or neither. */
  many(identity: string): { pseudonym: string } | { before: Date } | null {
    if (this.gone(identity)) return { pseudonym: this.pseudonymOf(accountNamed(identity, this.nodeId)!) };
    const since = this.holders.get(accountNamed(identity, this.nodeId) ?? '');
    return since !== undefined && Number.isFinite(since) ? { before: new Date(since) } : null;
  }

  /** The marks that stay on a post, or null when all do. A mark has no time, so none is counted. */
  marks(record: Reactions): Reactions | null {
    if (!Object.values(record).every(Array.isArray)) return null;
    let left: Reactions | null = null;
    for (const who of this.parties(markers(record))) left = withoutPartyMarks(left ?? record, who) ?? left;
    return left;
  }

  /** A label with the names nobody holds replaced, or null when it stays as it is. */
  label(row: LabelNames): Omit<LabelNames, 'updatedAt'> | null {
    const named = [[row.setBy, row.updatedAt], [row.suggestion?.by, row.suggestion?.at], ...eventsOf(row).map(e => [e.by, e.at] as const)] as const;
    let left: Omit<LabelNames, 'updatedAt'> | null = null;
    for (const who of this.parties(named.map(([id]) => id))) {
      const next: Omit<LabelNames, 'updatedAt'> | null = labelWithoutParty({ ...row, ...(left ?? {}) }, who);
      left = next ?? left;
    }
    this.count(named);
    return left;
  }

  /**
   * An approval, by the names of its actor and its decider. A name that stands only in a text or an argument
   * is no evidence of an account, so it stays.
   */
  approval(row: ApprovalNames & { createdAt: string | Date; updatedAt: string | Date; decidedAt: string | Date | null }): 'delete' | ApprovalNames | null {
    let left: ApprovalNames | null = null;
    for (const who of this.parties([row.actor, row.decidedBy])) {
      const next = approvalWithoutParty({ ...row, ...left }, who);
      if (next === 'delete') return 'delete';
      left = next ?? left;
    }
    this.count([[row.actor, row.createdAt], [row.decidedBy, row.decidedAt]]);
    return left;
  }
}
