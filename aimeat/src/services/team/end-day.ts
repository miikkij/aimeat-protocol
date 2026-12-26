/**
 * @file src/services/team/end-day.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose last day an entry of a team record's `until` is. The day is kept by account
 *   (`account:<name>`), or by address (`email:<hash>`) while the invitation it came with waits. An
 *   address is no lasting name for a member: an account made from the invitation has it unconfirmed,
 *   and a member may change it. So the day moves to the account when the person joins
 *   (settleEndDayOnJoin, called at the emailed accept), and a day that is still under an address is
 *   read through the invitation that was sent to it before the address itself (holderOfAddress).
 *
 *   One day per person. The day that came with an accepted invitation, or that a lead gives for the
 *   address of a present member, replaces the one the account had. Of two entries an older accept left,
 *   the one by account name counts: a lead gave it to a person who was in the team.
 *
 *   withdrawOpenInvitations ends what still waits for a person: used when a lead removes them
 *   (changes.ts) and when their last day passes (expiry.ts), so neither leaves an invitation that makes
 *   them a member afterwards.
 * @structure accountEndKey · emailEndKey · moveEndDay · AddressHolder · holderOfAddress · settleEndDayOnJoin ·
 *   settleGivenEndDays · withdrawOpenInvitations
 * @usage await settleEndDayOnJoin(storage, config, organismId, ownerName, invitation.emailHash);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 80, F-0e3f39f6e0).
 */
import type { AimeatConfig } from '../../config.js';
import type { OrganismRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { nameHeldSince } from '../account/instance.js';
import { cancelEmailInvitation, cancelNameInvitation, InvitationError } from '../invitations.js';
import { readTeamRecordWithVersion, updateTeamRecord, type TeamRecord } from './record.js';

const EMAIL = 'email:';
export const accountEndKey = (account: string): string => `account:${account}`;
export const emailEndKey = (hash: string): string => `${EMAIL}${hash}`;
/** The hash in a key kept by address, or null for any other key. */
export const addressOfEndKey = (key: string): string | null => (key.startsWith(EMAIL) ? key.slice(EMAIL.length) : null);

/** Take one entry and what the leads were told about it out of the record. */
export function dropEndDay(team: Pick<TeamRecord, 'until' | 'noticed'>, key: string): void {
  if (team.until) delete team.until[key];
  if (team.noticed) for (const k of [key, `last-lead:${key}`, `not-found:${key}`]) delete team.noticed[k];
}

/** Keep the day given for an address under the account. `wins` says which day stays when both have one. */
export function moveEndDay(team: Pick<TeamRecord, 'until' | 'noticed'>, hash: string, account: string, wins: 'address' | 'account'): void {
  const from = emailEndKey(hash), to = accountEndKey(account);
  const day = team.until?.[from], told = team.noticed?.[from];
  dropEndDay(team, from);
  if (!day || !team.until || (wins === 'account' && team.until[to])) return;
  if (team.until[to] !== day) dropEndDay(team, to);
  team.until[to] = day;
  if (told) team.noticed = { ...team.noticed, [to]: told };
}

export type AddressHolder =
  /** The member who joined with the address, or the account that joined with it and is no member now. */
  | { state: 'account'; account: string; member: boolean }
  /** An invitation to the address waits; nobody has joined by it. */
  | { state: 'invited'; email: string }
  /** An accept is running at this moment. */
  | { state: 'accepting' }
  /** The invitations to it ended and nobody joined, or who joined has erased their account. */
  | { state: 'nobody' }
  /** The team never invited the address, and no member holds it. */
  | { state: 'unknown' };

/** Who the address stands for in this team: by its invitations first, then by who holds the address now. */
export async function holderOfAddress(storage: Storage, organismId: string, hash: string): Promise<AddressHolder> {
  const sent = (await storage.listInvitationsByEmailHash(hash)).filter(i => i.organismId === organismId);
  const accepted = sent.filter(i => i.status === 'accepted')
    .sort((a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? ''));
  const joined: string[] = [];
  for (const i of accepted) {
    // A name is free for reuse after an erasure: only the account that accepted counts.
    if (i.acceptedBy && !joined.includes(i.acceptedBy) && await nameHeldSince(storage, i.acceptedBy, i.acceptedAt)) joined.push(i.acceptedBy);
  }
  const holds = (await storage.getGHIIByEmailHash(hash))?.username;
  for (const account of [...joined, ...(holds ? [holds] : [])]) {
    if ((await storage.getMembership(organismId, account))?.status === 'active') return { state: 'account', account, member: true };
  }
  const open = sent.find(i => i.status === 'pending');
  if (open) return { state: 'invited', email: open.email };
  if (accepted.some(i => !i.acceptedBy)) return { state: 'accepting' };
  if (joined.length) return { state: 'account', account: joined[0], member: false };
  if (sent.length) return { state: 'nobody' };
  return holds ? { state: 'account', account: holds, member: false } : { state: 'unknown' };
}

/**
 * The person has joined by an emailed invitation: the day given for its address is their account's from
 * now on. Never throws, the person is a member either way; a day that could not be moved here is found by
 * the invitation when the team is swept (expiry.ts).
 */
export async function settleEndDayOnJoin(storage: Storage, config: AimeatConfig, organismId: string, account: string, emailHash: string): Promise<void> {
  try {
    const read = await readTeamRecordWithVersion(storage, organismId);
    if (!read?.team.until?.[emailEndKey(emailHash)]) return;
    if (!await updateTeamRecord(storage, config, organismId, team => moveEndDay(team, emailHash, account, 'address'))) {
      logger.info('team: the last day of a joined member stays under the address, the sweep moves it', { orgId: organismId });
    }
  } catch (err) {
    logger.warn('team: moving the last day of a joined member failed', { orgId: organismId, error: String(err) });
  }
}

/** A lead gave a last day by address: one for a present member is their account's at once. */
export async function settleGivenEndDays(storage: Storage, config: AimeatConfig, organismId: string, hashes: string[]): Promise<void> {
  const moves: [string, string][] = [];
  for (const hash of new Set(hashes)) {
    const holder = await holderOfAddress(storage, organismId, hash);
    if (holder.state === 'account' && holder.member) moves.push([hash, holder.account]);
  }
  if (moves.length) await updateTeamRecord(storage, config, organismId, team => { for (const [hash, account] of moves) moveEndDay(team, hash, account, 'address'); });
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
  const end = async (withdraw: () => Promise<unknown>): Promise<void> => {
    try { await withdraw(); ended++; }
    catch (err) { if (!(err instanceof InvitationError)) throw err; }
  };
  if (account && (await storage.getMembership(organism.id, account))?.status === 'invited') {
    await end(() => cancelNameInvitation(storage, config, { organism, cancellerGhii: canceller, inviteeRaw: account }));
  }
  const emailed = emailHash ? await storage.listInvitationsByEmailHash(emailHash, { status: 'pending' }) : [];
  for (const inv of emailed) {
    if (inv.organismId === organism.id) await end(() => cancelEmailInvitation(storage, { organismId: organism.id, invitationId: inv.id }));
  }
  return ended;
}
