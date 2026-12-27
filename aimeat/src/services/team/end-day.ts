/**
 * @file src/services/team/end-day.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose last day an entry of a team record's `until` is. The day is kept by account
 *   (`account:<name>`), or by address (`email:<hash>`) while the invitation it came with waits. An
 *   address is no lasting name for a member: an account made from the invitation has it unconfirmed,
 *   and a member may change it. So the day moves to the account when the person joins
 *   (settleEndDayOnJoin, called at the emailed accept).
 *
 *   A DAY BELONGS TO WHAT IT WAS GIVEN FOR. `untilFor` keeps the id of the emailed invitation, or of the
 *   membership row, beside each day. A person who left, or whose invitation was withdrawn, and who is
 *   invited again has a new id, so the day given the first time is not theirs: it counts for nobody and is
 *   taken out (holderOfDay answers `ended`).
 *
 *   A DAY FROM BEFORE THE IDS is read as before while only one invitation or membership can be meant, and the
 *   sweep then ties it. When the address was invited more than once, nothing says which invitation the day
 *   came with: it counts for nobody and the leads are told (`unclear`, expiry.ts).
 *
 *   One day per person. The day that came with an accepted invitation, or that a lead gives for the
 *   address of a present member, replaces the one the account had. Of two entries an older accept left,
 *   the one by account name counts: a lead gave it to a person who was in the team.
 *
 *   withdrawOpenInvitations ends what still waits for a person: used when a lead removes them
 *   (changes.ts) and when their last day passes (expiry.ts), so neither leaves an invitation that makes
 *   them a member afterwards. An invitation whose accept broke off is open (invitation/use.ts), so it ends too.
 * @structure accountEndKey · emailEndKey · tieEndDay · dropEndDay · moveEndDay · sameEndDay · AddressHolder ·
 *   holderOfAddress · DayHolder · holderOfDay · settleEndDayOnJoin · settleGivenEndDays · withdrawOpenInvitations
 * @usage await settleEndDayOnJoin(storage, config, organismId, ownerName, invitation);
 * @version-history
 *   v1.1.0 — 2026-12-26 — A last day is tied to the invitation or the membership it was given for; an invitation
 *     whose accept broke off is an open one (proof of security review portion 80).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 80, F-0e3f39f6e0).
 */
import type { AimeatConfig } from '../../config.js';
import type { OrganismMembershipRecord, OrganismRecord, Storage } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { logger } from '../../utils/logger.js';
import { nameHeldSince } from '../account/instance.js';
import { CLAIM_MS, isAbandonedClaim, isLiveClaim } from '../invitation/use.js';
import { cancelEmailInvitation, cancelNameInvitation, InvitationError } from '../invitations.js';
import { readTeamRecordWithVersion, updateTeamRecord, type EndDayFor, type TeamRecord } from '../team-record/record.js';

const EMAIL = 'email:', ACCOUNT = 'account:';
export const accountEndKey = (account: string): string => `${ACCOUNT}${account}`;
export const emailEndKey = (hash: string): string => `${EMAIL}${hash}`;
/** The hash in a key kept by address, or null for any other key. */
export const addressOfEndKey = (key: string): string | null => (key.startsWith(EMAIL) ? key.slice(EMAIL.length) : null);

type Days = Pick<TeamRecord, 'until' | 'untilFor' | 'noticed'>;
type GivenFor = Pick<EndDayFor, 'invitation' | 'seat'>;

/** What the day under this key was given for, or undefined for a day from before the ids. */
function givenFor(team: Days, key: string): EndDayFor | undefined {
  const tie = team.untilFor?.[key];
  return tie && tie.day === team.until?.[key] ? tie : undefined;
}

/** Whether the day under this key is the same one in both copies of the record: its date and what it was given for. */
export const sameEndDay = (a: Days, b: Days, key: string): boolean =>
  a.until?.[key] === b.until?.[key] && a.untilFor?.[key]?.at === b.untilFor?.[key]?.at;

/** Whether what the day was given for is known already. */
export const endDayIsTied = (team: Days, key: string): boolean => !!givenFor(team, key);

const clearNoticed = (team: Days, key: string): void => {
  if (team.noticed) for (const k of [key, `last-lead:${key}`, `not-found:${key}`]) delete team.noticed[k];
};

/** Take one entry, what it was given for and what the leads were told about it out of the record. */
export function dropEndDay(team: Days, key: string): void {
  if (team.until) delete team.until[key];
  if (team.untilFor) delete team.untilFor[key];
  clearNoticed(team, key);
}

/** Keep what the day under this key was given for. What the leads were told of another invitation's day does not count for it. */
export function tieEndDay(team: Days, key: string, to: GivenFor): void {
  const day = team.until?.[key];
  if (!day) return;
  const before = team.untilFor?.[key];
  if (before && (before.day !== day || before.invitation !== to.invitation || before.seat !== to.seat)) clearNoticed(team, key);
  team.untilFor = { ...team.untilFor, [key]: { day, at: new Date().toISOString(), ...to } };
}

/** Keep the day given for an address under the account that has the seat. `wins` says which day stays when both have one. */
export function moveEndDay(team: Days, hash: string, account: string, seat: string, wins: 'address' | 'account'): void {
  const from = emailEndKey(hash), to = accountEndKey(account);
  const day = team.until?.[from], told = team.noticed?.[from];
  dropEndDay(team, from);
  if (!day || !team.until || (wins === 'account' && team.until[to])) return;
  if (team.until[to] !== day) dropEndDay(team, to);
  team.until[to] = day;
  tieEndDay(team, to, { seat });
  if (told) team.noticed = { ...team.noticed, [to]: told };
}

export type AddressHolder =
  /** The member who joined with the address, or the account that joined with it and is no member now. */
  | { state: 'account'; account: string; member: boolean }
  /** An invitation to the address waits; nobody has joined by it. */
  | { state: 'invited'; email: string; invitation: string }
  /** An accept is running at this moment. */
  | { state: 'accepting' }
  /** The invitations to it ended and nobody joined, or who joined has erased their account. */
  | { state: 'nobody' }
  /** The team never invited the address, and no member holds it. */
  | { state: 'unknown' };

const isOpen = (i: InvitationRecord): boolean => i.status === 'pending' || isAbandonedClaim(i);

/** Every invitation this team sent to the address, the newest first. */
async function invitationsTo(storage: Storage, organismId: string, hash: string): Promise<InvitationRecord[]> {
  return (await storage.listInvitationsByEmailHash(hash)).filter(i => i.organismId === organismId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The account's place in the team, as a member or as an invitation by name; null when it has none. */
async function seatOf(storage: Storage, organismId: string, account: string): Promise<OrganismMembershipRecord | null> {
  const seat = await storage.getMembership(organismId, account);
  return seat?.status === 'active' || seat?.status === 'invited' ? seat : null;
}

/**
 * Who the address stands for in this team: by its invitations first, then by who holds the address now.
 * An open invitation to an address that another account holds now is that account's, not of who once joined by it.
 */
export async function holderOfAddress(storage: Storage, organismId: string, hash: string): Promise<AddressHolder> {
  const sent = await invitationsTo(storage, organismId, hash);
  const accepted = sent.filter(i => i.status === 'accepted')
    .sort((a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? ''));
  const joined: string[] = [];
  for (const i of accepted) {
    // A name is free for reuse after an erasure: only the account that accepted counts.
    if (i.acceptedBy && !joined.includes(i.acceptedBy) && await nameHeldSince(storage, i.acceptedBy, i.acceptedAt)) joined.push(i.acceptedBy);
  }
  const holds = (await storage.getGHIIByEmailHash(hash))?.username;
  const open = sent.find(isOpen);
  const passedOn = !!open && !!holds && !joined.includes(holds);
  for (const account of [...(passedOn ? [] : joined), ...(holds ? [holds] : [])]) {
    if ((await storage.getMembership(organismId, account))?.status === 'active') return { state: 'account', account, member: true };
  }
  if (open) return { state: 'invited', email: open.email, invitation: open.id };
  if (accepted.some(i => isLiveClaim(i))) return { state: 'accepting' };
  if (joined.length) return { state: 'account', account: joined[0], member: false };
  if (sent.length) return { state: 'nobody' };
  return holds ? { state: 'account', account: holds, member: false } : { state: 'unknown' };
}

/** Whose a last day is now. */
export type DayHolder =
  | { state: 'account'; account: string; seat: string }
  | Extract<AddressHolder, { state: 'invited' | 'accepting' | 'unknown' }>
  /** The invitation or the membership it was given for has ended. */
  | { state: 'ended' }
  /** A day from before the ids, and more than one invitation or membership can be meant. */
  | { state: 'unclear' };
const ENDED: DayHolder = { state: 'ended' };

/** The day of one emailed invitation: it waits, or it is of the membership its accept made. */
async function holderOfInvitation(storage: Storage, organismId: string, inv: InvitationRecord): Promise<DayHolder> {
  if (isOpen(inv)) return { state: 'invited', email: inv.email, invitation: inv.id };
  if (isLiveClaim(inv)) return { state: 'accepting' };
  if (inv.status !== 'accepted' || !inv.acceptedBy || !await nameHeldSince(storage, inv.acceptedBy, inv.acceptedAt)) return ENDED;
  const seat = await storage.getMembership(organismId, inv.acceptedBy);
  if (seat?.status !== 'active') return ENDED;
  // A membership made well after the accept is another one: the person left, and came back some other way.
  if (Date.parse(seat.joinedAt) > Date.parse(inv.acceptedAt ?? '') + CLAIM_MS) return ENDED;
  return { state: 'account', account: inv.acceptedBy, seat: seat.id };
}

/** Whose the day under `key` is, by what it was given for (see the file header). */
export async function holderOfDay(storage: Storage, organismId: string, team: Days, key: string): Promise<DayHolder> {
  const tie = givenFor(team, key), hash = addressOfEndKey(key);
  if (!hash) {
    const account = key.startsWith(ACCOUNT) ? key.slice(ACCOUNT.length) : '';
    const seat = account ? await seatOf(storage, organismId, account) : null;
    return seat && (!tie?.seat || tie.seat === seat.id) ? { state: 'account', account, seat: seat.id } : ENDED;
  }
  if (tie?.invitation) {
    const inv = await storage.getInvitation(tie.invitation);
    return inv?.organismId === organismId ? holderOfInvitation(storage, organismId, inv) : ENDED;
  }
  const sent = await invitationsTo(storage, organismId, hash);
  if (!tie && sent.length > 1) return sent.some(i => i.status === 'pending' || i.status === 'accepted') ? { state: 'unclear' } : ENDED;
  if (!tie && sent.length === 1) {
    const who = await holderOfInvitation(storage, organismId, sent[0]);
    if (who.state !== 'ended' || sent[0].acceptedBy) return who;
  }
  const holds = (await storage.getGHIIByEmailHash(hash))?.username;
  const seat = holds ? await storage.getMembership(organismId, holds) : null;
  if (seat?.status !== 'active') return holds || sent.some(i => !tie || i.createdAt > tie.at) ? ENDED : { state: 'unknown' };
  if (!tie && sent.length) return { state: 'unclear' };
  return tie && seat.joinedAt > tie.at ? ENDED : { state: 'account', account: holds!, seat: seat.id };
}

/**
 * The person has joined by an emailed invitation: the day given for that invitation is their account's from
 * now on. Never throws, the person is a member either way; a day that could not be moved here is found by
 * the invitation when the team is swept (expiry.ts).
 */
export async function settleEndDayOnJoin(storage: Storage, config: AimeatConfig, organismId: string, account: string, inv: Pick<InvitationRecord, 'id' | 'emailHash'>): Promise<void> {
  const key = emailEndKey(inv.emailHash);
  try {
    const read = await readTeamRecordWithVersion(storage, organismId);
    if (!read?.team.until?.[key]) return;
    const seat = await seatOf(storage, organismId, account);
    const only = (await invitationsTo(storage, organismId, inv.emailHash)).length === 1;
    const theirs = (team: TeamRecord): boolean => { const tie = givenFor(team, key); return tie ? tie.invitation === inv.id : only; };
    if (!seat || !theirs(read.team)) return;
    if (!await updateTeamRecord(storage, config, organismId, team => { if (theirs(team)) moveEndDay(team, inv.emailHash, account, seat.id, 'address'); })) {
      logger.info('team: the last day of a joined member stays under the address, the sweep moves it', { orgId: organismId });
    }
  } catch (err) {
    logger.warn('team: moving the last day of a joined member failed', { orgId: organismId, error: String(err) });
  }
}

/** One person of a setup call: by account or by address, with the last day the call gives, if any. */
export interface GivenEndDay { account: string | null; emailHash: string | null; day: string | null }

/**
 * A setup call has invited its people and stored the days it gave. Tie each day to the invitation or the
 * membership it was given for; a day by address of a present member is their account's at once. A person
 * the call gives no day loses the one that was given for an earlier invitation or membership.
 */
export async function settleGivenEndDays(storage: Storage, config: AimeatConfig, organismId: string, people: GivenEndDay[]): Promise<void> {
  const read = await readTeamRecordWithVersion(storage, organismId);
  if (!read) return;
  const steps: ((team: TeamRecord) => void)[] = [];
  for (const { account, emailHash, day } of people) {
    const key = account ? accountEndKey(account) : emailHash ? emailEndKey(emailHash) : null;
    if (!key) continue;
    if (!day) {
      if (read.team.until?.[key] && (await holderOfDay(storage, organismId, read.team, key)).state === 'ended') {
        steps.push(team => { if (sameEndDay(team, read.team, key)) dropEndDay(team, key); });
      }
      continue;
    }
    // A day another call changed meanwhile is that call's. One that is gone was taken for the earlier day.
    const give = (to: GivenFor) => (team: TeamRecord): void => {
      if ((team.until?.[key] ?? day) !== day) return;
      team.until = { ...team.until, [key]: day };
      tieEndDay(team, key, to);
    };
    if (account) {
      const seat = await seatOf(storage, organismId, account);
      // Nobody was invited by that name: no day waits for whoever gets the name later.
      steps.push(seat ? give({ seat: seat.id }) : team => { if (team.until?.[key] === day) dropEndDay(team, key); });
      continue;
    }
    const holder = await holderOfAddress(storage, organismId, emailHash!);
    const seat = holder.state === 'account' && holder.member ? await seatOf(storage, organismId, holder.account) : null;
    if (seat) steps.push(team => moveEndDay(team, emailHash!, seat.ghii, seat.id, 'address'));
    // The invitation that waits has the day too: who accepts it has a last day.
    const waiting = (await invitationsTo(storage, organismId, emailHash!)).find(i => isOpen(i) || isLiveClaim(i));
    if (waiting) steps.push(give({ invitation: waiting.id }));
    else if (!seat) steps.push(give({}));
  }
  if (steps.length) await updateTeamRecord(storage, config, organismId, team => { for (const step of steps) step(team); });
}

/** Withdraw one emailed invitation. False when it was accepted or ended before. */
export async function withdrawEmailed(storage: Storage, organismId: string, invitationId: string): Promise<boolean> {
  return ends(() => cancelEmailInvitation(storage, { organismId, invitationId }));
}

async function ends(withdraw: () => Promise<unknown>): Promise<boolean> {
  try { await withdraw(); return true; }
  catch (err) { if (err instanceof InvitationError) return false; throw err; }
}

/**
 * Withdraw what waits for a person in this team: the invitation to their account name and the emailed ones
 * to their address. Answers how many ended; one that was accepted at the same moment does not count.
 */
export async function withdrawOpenInvitations(
  storage: Storage, config: AimeatConfig,
  args: { organism: OrganismRecord; canceller: string; account?: string | null; emailHash?: string | null },
): Promise<number> {
  const { organism, canceller, account, emailHash } = args;
  let ended = 0;
  if (account && (await storage.getMembership(organism.id, account))?.status === 'invited') {
    if (await ends(() => cancelNameInvitation(storage, config, { organism, cancellerGhii: canceller, inviteeRaw: account }))) ended++;
  }
  for (const inv of emailHash ? await invitationsTo(storage, organism.id, emailHash) : []) {
    if (isOpen(inv) && await withdrawEmailed(storage, organism.id, inv.id)) ended++;
  }
  return ended;
}
