/**
 * @file src/services/owner/operator-profile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator does with a person's public profile: read what it shows, clear parts of
 *   it, and delete a profile row whose account is gone. The routes under /v1/admin/ghii/:ghii and the MCP
 *   tool aimeat_admin_owner_disable (actions `profile` and `clear_profile`) call these functions; the CLI
 *   goes through the routes.
 *
 *   WHAT IS CLEARED. The free text and the picture GET /v1/ghii/:ghii shows to everyone: the display name,
 *   the bio and the avatar. A cleared name shows the account name. The account row holds the name given at
 *   registration, and GET /v1/owners/:name shows that one, so it goes with the display name. The account,
 *   its sign-in, its address and its data stay, and the person can write new content at once.
 *
 *   WHO IS TOLD. The person: a notice in the bell, a mail to the address they proved, and a line in their
 *   account log, each with what was cleared and the operator's reason. The cleared content itself is
 *   written nowhere: not in the notice, the log, the operator trail or the answer. Clearing one's own
 *   profile tells nobody, as every operator act on the operator's own account.
 *
 *   AN ACCOUNT WITHOUT A PROFILE ROW. A person can delete their own row (DELETE /v1/ghii), and the account
 *   stays with its registration name. That name is then the one thing there is to read and to clear. The
 *   person gets the notice and the account log line; the address went with the row, so no mail is sent.
 *
 *   THE PROFILE ROW HOLDS THE SIGN-IN (password, two-step, address). Deleting it alone left an account
 *   with its agents and its data that nobody could open, so while the account exists the delete is refused
 *   (security review, item 45.1; Jouni, 2026-12-24).
 * @structure PROFILE_PARTS · ProfileContent · readProfileContent · clearProfileContent · deleteLeftoverProfile
 * @usage
 *   const r = await clearProfileContent(storage, config, { target: 'bob@node', principal, parts: ['bio'], reason });
 * @version-history
 *   v1.1.0 — 2026-12-25 — An account whose person deleted the profile row: GET /v1/owners/:name still shows
 *     the name given at registration, and it is read and cleared here (security review, item E6).
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.1; Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, GHIIRecord, OwnerRecord } from '../../storage/interface.js';
import type { GHIIPatch } from '../../storage/types/identity.js';
import { createT } from '../../i18n.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { notifyDirectoryChange } from '../catalogue/directory.js';
import { emitChange } from '../event-bus.js';
import { sendMail, type MailOutcome } from '../mail-gate.js';
import { nodeContext } from '../node/context.js';
import { notifWords, recipientLocale } from '../notifications/recipient-words.js';
import { notify } from '../notify.js';
import { operatorActor, recordOperatorAction } from '../operator-record/access-audit.js';
import { isErasureReservation } from '../account/erasure-reservation.js';

/** The parts of a profile an operator can clear, by the names GET /v1/ghii/:ghii gives them. */
export const PROFILE_PARTS = ['display_name', 'bio', 'avatar'] as const;
export type ProfilePart = typeof PROFILE_PARTS[number];

/** The longest reason an operator writes, in characters. */
export const CLEAR_REASON_MAX = 500;

export type ProfileRefusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): ProfileRefusal => ({ ok: false, status, code, message });

/** What a profile shows now. `null` is a part the person has not written, or one that was cleared. */
export interface ProfileContent {
  ghii: string;
  username: string;
  display_name: string | null;
  /** The name given at registration, when GET /v1/owners/:name shows another one than the profile. */
  registered_name: string | null;
  bio: string | null;
  avatar: string | null;
  /** The parts that hold something, which are the ones that can be cleared. */
  parts: ProfilePart[];
}

/** The profile a person's account name or full identity names, with its account row. */
async function profileOf(storage: Storage, target: string): Promise<{ profile: GHIIRecord; account: OwnerRecord | null } | null> {
  const profile = target.includes('@') ? await storage.getGHII(target) : await storage.getGHIIByOwner(target);
  return profile ? { profile, account: await storage.getOwner(profile.ownerName) } : null;
}

/** The parts of a profile row this file reads and clears. */
type ShownProfile = Pick<GHIIRecord, 'ghii' | 'username' | 'displayName' | 'bio' | 'avatar'>;

/**
 * What `target` shows: the profile row with its account, or, when the person deleted the row, the account
 * alone. `row` is null then, and the profile holds the account name and nothing else.
 */
async function shownOf(storage: Storage, nodeId: string, target: string): Promise<{ shown: ShownProfile; row: GHIIRecord | null; account: OwnerRecord | null } | null> {
  const found = await profileOf(storage, target);
  if (found) return { shown: found.profile, row: found.profile, account: found.account };
  const name = localAccountOf(target);
  const account = name ? await storage.getOwner(name) : null;
  // A name an erasure keeps reserved is nobody's account.
  if (!account || isErasureReservation(account)) return null;
  return { shown: { ghii: `${account.name}@${nodeId}`, username: account.name, displayName: account.name }, row: null, account };
}

const own = (name: string | null | undefined, username: string): string | null => (name && name !== username ? name : null);

function contentOf(profile: ShownProfile, account: OwnerRecord | null): ProfileContent {
  const displayName = own(profile.displayName, profile.username);
  const registered = own(account?.displayName, profile.username);
  const content = {
    ghii: profile.ghii,
    username: profile.username,
    display_name: displayName,
    registered_name: registered === displayName ? null : registered,
    bio: profile.bio || null,
    avatar: profile.avatar || null,
  };
  const has: Record<ProfilePart, boolean> = {
    display_name: !!(content.display_name || content.registered_name), bio: !!content.bio, avatar: !!content.avatar,
  };
  return { ...content, parts: PROFILE_PARTS.filter(p => has[p]) };
}

const NO_PROFILE = (target: string) => refuse(404, 'NOT_FOUND', `GHII not found: ${target}`);

/** What the profile of `target` (an account name or a GHII) shows now. */
export async function readProfileContent(storage: Storage, config: AimeatConfig, target: string): Promise<{ ok: true; content: ProfileContent } | ProfileRefusal> {
  const found = await shownOf(storage, config.nodeId, target);
  return found ? { ok: true, content: contentOf(found.shown, found.account) } : NO_PROFILE(target);
}

export interface ClearProfile {
  /** An account name, or the GHII of the profile. */
  target: string;
  /** The exact principal that acts: the operator in person, or their agent holding operator:admin. */
  principal: string;
  /** What to clear, as the caller gave it. */
  parts: unknown;
  /** Why, in the operator's words. The person reads it. */
  reason?: unknown;
}

export type ClearProfileResult =
  | { ok: true; ghii: string; cleared: ProfilePart[]; told: { notice: boolean; email: MailOutcome | 'not_sent' } }
  | ProfileRefusal;

/** Tell the person, in their own language. Never throws: the profile is cleared already. */
async function tellPerson(
  storage: Storage, config: AimeatConfig, profile: { ghii: string }, row: GHIIRecord | null, cleared: ProfilePart[], reason: string, since: string,
): Promise<{ notice: boolean; email: MailOutcome | 'not_sent' }> {
  const told: { notice: boolean; email: MailOutcome | 'not_sent' } = { notice: false, email: 'not_sent' };
  try {
    const t = createT(await recipientLocale(storage, profile.ghii));
    const key = reason ? 'profile_cleared_reason' : 'profile_cleared';
    const parts = cleared.map(p => t(`notiftext.profile_cleared.part.${p}`)).join(', ');
    const i18n = { key, vars: { parts, part_ids: cleared.join(','), ...(reason ? { reason } : {}) } };
    const fallback = {
      title: 'The operator of this server cleared content of your profile',
      body: `Cleared: ${parts}. Your account, your sign-in and your data are as before. You can write new content in your profile now.${reason ? ` The operator's reason: ${reason}` : ''}`,
    };
    const link = '/v1/profile';
    const sent = await notify(storage, profile.ghii, { type: 'profile_cleared', ...fallback, link, i18n, accountSince: since });
    told.notice = sent.stored;
    if (!row) return told;
    const words = await notifWords(storage, profile.ghii, i18n, fallback);
    told.email = await sendMail(nodeContext().email, { kind: 'owner', account: row }, {
      form: 'notification', subject: words.title, body: `${words.body}\n\n${config.baseUrl.replace(/\/+$/, '')}${link}`,
    });
  } catch (err) {
    logger.warn('operator-profile: the person was not told on every channel; the profile is cleared', { ghii: profile.ghii, error: String(err) });
  }
  return told;
}

/** Clear parts of a person's profile, tell the person, and write the operator trail. */
export async function clearProfileContent(storage: Storage, config: AimeatConfig, act: ClearProfile): Promise<ClearProfileResult> {
  const asked = Array.isArray(act.parts) ? [...new Set(act.parts as unknown[])] : [];
  if (!asked.length || !asked.every(p => (PROFILE_PARTS as readonly unknown[]).includes(p))) {
    return refuse(400, 'INVALID_INPUT', `parts names what to clear: one or more of ${PROFILE_PARTS.join(', ')}.`);
  }
  if (act.reason !== undefined && act.reason !== null && typeof act.reason !== 'string') return refuse(400, 'INVALID_INPUT', 'reason is text.');
  const reason = (act.reason ?? '').trim();
  if (reason.length > CLEAR_REASON_MAX) return refuse(400, 'INVALID_INPUT', `reason is at most ${CLEAR_REASON_MAX} characters.`);

  const since = new Date().toISOString();
  const found = await shownOf(storage, config.nodeId, act.target);
  if (!found) return NO_PROFILE(act.target);
  const { shown: profile, row, account } = found;
  const held = contentOf(profile, account).parts;
  const cleared = held.filter(p => asked.includes(p));
  if (!cleared.length) {
    return refuse(409, 'NOTHING_TO_CLEAR', `The profile of ${profile.ghii} shows nothing in ${asked.join(', ')}. `
      + (held.length ? `It shows content in ${held.join(', ')}.` : 'It shows only the account name.'));
  }

  const patch: GHIIPatch = {
    ...(cleared.includes('display_name') ? { displayName: profile.username } : {}),
    ...(cleared.includes('bio') ? { bio: null } : {}),
    ...(cleared.includes('avatar') ? { avatar: null } : {}),
  };
  if (row && !await storage.updateGHII(profile.ghii, patch)) return NO_PROFILE(act.target);
  if (cleared.includes('display_name') && account) await storage.updateOwner(account.name, { displayName: profile.username });
  // The member directory holds a copy of all three parts (services/catalogue/directory.ts), and open pages read again.
  notifyDirectoryChange();
  emitChange('ghii');

  if (ownerGhiiOf(act.principal) === profile.ghii) return { ok: true, ghii: profile.ghii, cleared, told: { notice: false, email: 'not_sent' } };
  await recordOperatorAction(storage, config, {
    // Without an account only the operator's own line: the next holder of the name must not read one.
    ...operatorActor(act.principal), ownerOf: profile.ghii, area: 'identity', action: 'profile-clear', ...(account ? {} : { ownEvent: true }),
    data: { parts: cleared.join(','), ...(reason ? { reason } : {}) },
  });
  return { ok: true, ghii: profile.ghii, cleared, told: await tellPerson(storage, config, profile, row, cleared, reason, since) };
}

/**
 * Delete a profile row whose account is gone. While the account exists the row holds its sign-in, so the
 * call is refused and names the two acts there are: clearing the content, and erasing the whole account.
 */
export async function deleteLeftoverProfile(
  storage: Storage, config: AimeatConfig, act: { ghii: string; principal: string },
): Promise<{ ok: true; ghii: string } | ProfileRefusal> {
  // The operator's own profile keeps its own words (security review portion 45, F-9e3ba591e4).
  if (act.ghii === ownerGhiiOf(act.principal)) {
    return refuse(400, 'INVALID_INPUT', 'You cannot delete your own profile here, because you sign in with it. To delete your whole account, open your own account page.');
  }
  const found = await profileOf(storage, act.ghii);
  if (!found) return NO_PROFILE(act.ghii);
  if (found.account) {
    const name = encodeURIComponent(found.account.name);
    return refuse(409, 'ACCOUNT_EXISTS', `The account ${found.account.name} exists, and this profile holds its sign-in, so it is not deleted alone. `
      + `To take away what the profile shows, clear its content: POST /v1/admin/ghii/${encodeURIComponent(act.ghii)}/profile/clear, or the page /v1/admin?tab=ghii. `
      + `To erase the whole account with its data, deactivate it (POST /v1/admin/owners/${name}/disable) and then erase it (DELETE /v1/admin/owners/${name}), or use the page /v1/admin?tab=owners.`);
  }
  if (!await storage.deleteGHII(act.ghii)) return NO_PROFILE(act.ghii);
  // The operator's own line only: no account is left to read one, and the next holder of the name must not.
  await recordOperatorAction(storage, config, { ...operatorActor(act.principal), ownerOf: act.ghii, area: 'identity', action: 'delete', ownEvent: true });
  notifyDirectoryChange();
  emitChange('ghii');
  return { ok: true, ghii: act.ghii };
}
