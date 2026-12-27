/**
 * @file src/services/federation-accounts/account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member account: the account a person from another node gets here (federation phase 2,
 *   decisions P1 and P2 of 2026-12-13; design Development doc-mxlmndaj4kc4).
 *
 *   It is an ordinary local account, so it can join organisms, own data and run agents with no change
 *   anywhere else, and it is FOUND BY THE PERSON'S HOME GHII: the external identity
 *   `{ federation: 'alice@home-node' }`, the way a SAML account is found by its SSO identity. Its local
 *   name is generated from that home GHII (`fx-` and a hash), never from the person's name, so the
 *   local `alice` and the visiting `alice@home-node` can never be taken for each other (decision
 *   decision-federation-phase-2-a-member-account-is-a-local-account-keyed). It has no password (the
 *   person always signs in at home), no welcome bonus (the morsel balance stays at home, Core ID-03),
 *   and names its home node as its manager (`managedBy: federation:<home node>`), which is what lets
 *   that home close or erase it (account-notice.ts).
 *
 *   WHEN. Only when this node's operator switched member accounts on (federation.member_accounts), and
 *   only for a person whose home is a peer at member tier or higher. Anyone else who signs in through
 *   their home gets the one-hour visitor session, as before (FED-17).
 *
 *   THE SAME PERSON, NOT ONLY THE SAME NAME. A home node can erase a person and later let somebody
 *   else register the freed name. The erasure notice closes the member account here, but a notice
 *   can be lost (this node was down, the link was off). So the account keeps the time the person's
 *   home account was made (`federation_since`, from the attestation's `ghii_created_at`), and a
 *   sign-in whose time differs is a different person: the old account is closed and loses the home
 *   GHII (kept as `federation_former`, evidence only), and the newcomer gets an account of their own.
 *   A home node that sends no time (a release before 2026-12-13) is taken at its word, as before.
 * @structure FEDERATION_PROVIDER · FEDERATION_SINCE_KEY · FEDERATION_FORMER_KEY · memberAccountsAllowed()
 *   · memberAccountNames() · findMemberAccount() · ensureMemberAccount()
 * @usage
 *   if (memberAccountsAllowed(config, peer)) {
 *     const account = await ensureMemberAccount(storage, config, peer, { ghii, display_name, since });
 *   }
 * @version-history
 *   2026-12-26 — The name of a deleted account is passed over like a taken one (account-name/account-name.ts).
 *   2026-12-25 — A move the old home told of itself ends no sign-in, also when the person has a move key
 *     (security review portion 53, change-prover).
 *   2026-12-24 — A move with the person's move key ends the sign-in sessions the former home vouched for
 *     (security review portion 53).
 *   2026-12-23 — followMemberAccount closes a former holder's account of the address first (security review portion 46).
 *   v1.3.0 — 2026-12-14 — The persistent identifier (federation phase 4, 4.1): a member account is found by
 *     it first and follows its person to a new address or home (followPerson); under one address, a
 *     different identifier is a different person, and the former one's account is closed.
 *   v1.2.1 — 2026-12-13 — sameTime is exported: a forwarded call compares the home account's time too
 *     (federation phase 3, member-act/act.ts).
 *   v1.2.0 — 2026-12-13 — The names and the lookup moved to lookup.ts, re-exported here: a service
 *     that only finds an account no longer imports provisioning and the lifecycle (import cycles).
 *   v1.1.0 — 2026-12-13 — The home account's creation time: a new person under a freed name gets a
 *     new account, and the old one is closed (change-prover run, question Q2).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 2, member accounts).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { GHIIRecord, OwnerRecord } from '../../storage/types/identity.js';
import type { PeerInfo } from '../federation.js';
import { coerceTier, tierRank } from '../federation-record/tiers.js';
import { provisionOwner } from '../owner/provisioning.js';
import { accountNameTaken } from '../account-name/account-name.js';
import { deactivateOwner } from '../owner/lifecycle.js';
import { endPersonSessions } from '../owner/session.js';
import { remoteLogOf } from '../identity-record/person-store.js';
import { logger } from '../../utils/logger.js';
import {
  FEDERATION_PROVIDER, FEDERATION_SINCE_KEY, FEDERATION_FORMER_KEY, FEDERATION_ADDRESSES_KEY, PERSON_PROVIDER,
  memberAccountNames, findMemberAccount, findMemberAccountByPerson, sameTime,
} from '../member-account/lookup.js';

export { FEDERATION_PROVIDER, FEDERATION_SINCE_KEY, FEDERATION_FORMER_KEY, findMemberAccount, sameTime };
export { memberAccountName } from '../member-account/lookup.js';

/**
 * Close `account`, the member account of somebody who held `homeGhii` before: it gives the home
 * GHII up (kept under FEDERATION_FORMER_KEY) so the newcomer is not found as it, and no credential
 * acts in its name any more. Its data stays for this node's operator to decide on, since its own
 * person's erasure notice never arrived. A second request for the same newcomer finds it given up
 * already and does nothing.
 */
async function retireFormerAccount(storage: Storage, account: GHIIRecord, homeGhii: string, homeNode: string): Promise<void> {
  const current = await storage.getGHII(account.ghii);
  if (!current || current.externalIdentities?.[FEDERATION_PROVIDER] !== homeGhii) return;
  const ids: Record<string, string> = { ...(current.externalIdentities ?? {}), [FEDERATION_FORMER_KEY]: homeGhii };
  delete ids[FEDERATION_PROVIDER];
  await storage.updateGHII(current.ghii, { externalIdentities: ids });
  await deactivateOwner(storage, current.ownerName, `federation:${homeNode}`);
  logger.warn('A member account was closed: its home GHII now belongs to a person whose home account is newer', {
    home: homeGhii, account: current.ownerName,
  });
}

/**
 * A person who moved with their move key left a home that did not take part, so what that home vouched
 * for ends: every sign-in session of the member account. The person signs in again through the home
 * they have now. Agents and access tokens of the account stay; the person sees and removes them here.
 * A move the old home signed itself ends nothing: it and the person agreed on it. A person with a move
 * key signs with it at the old home too, so a caller that heard of the move from the old home says so
 * (`agreed`, moved-notice.ts), and the log's last signature decides only for the others.
 */
async function endFormerHomesSessions(storage: Storage, account: string, personId: string | undefined): Promise<void> {
  const log = personId ? await remoteLogOf(storage, personId) : null;
  if (log?.entries.at(-1)?.signer !== 'move') return;
  const ended = await endPersonSessions(storage, account);
  if (ended) logger.info('The sign-ins a former home vouched for ended', { account, sessions: ended });
}

/**
 * The member account of a person found by their persistent identifier, brought up to what their
 * home says now: a new address or a new home (a move, federation phase 4) changes the address the
 * account is found by and the home that manages it, and keeps every earlier address. The account,
 * its data and its memberships stay the same row (decision W4). The caller checked the person's log.
 */
export async function followMemberAccount(
  storage: Storage, account: GHIIRecord, owner: OwnerRecord, homeNode: string, vouched: { ghii: string; since?: string; agreed?: boolean },
): Promise<GHIIRecord> {
  const ids = account.externalIdentities ?? {};
  const managed = `federation:${homeNode}`;
  const learnsSince = !!vouched.since && Number.isFinite(Date.parse(vouched.since)) && ids[FEDERATION_SINCE_KEY] !== vouched.since;
  if (ids[FEDERATION_PROVIDER] === vouched.ghii && owner.managedBy === managed && !learnsSince) return account;
  const addresses = (ids[FEDERATION_ADDRESSES_KEY] ?? ids[FEDERATION_PROVIDER] ?? '').split(',').filter(Boolean);
  if (!addresses.includes(vouched.ghii)) addresses.push(vouched.ghii);
  const next: Record<string, string> = { ...ids, [FEDERATION_PROVIDER]: vouched.ghii, [FEDERATION_ADDRESSES_KEY]: addresses.join(',') };
  if (vouched.since && Number.isFinite(Date.parse(vouched.since))) next[FEDERATION_SINCE_KEY] = vouched.since;
  // Another account found by this address is a former holder's: it gives the address up first, so the address
  // leads to one account (security review portion 46, F-d36b06abf1).
  const holder = await findMemberAccount(storage, vouched.ghii);
  if (holder && holder.ghii !== account.ghii) await retireFormerAccount(storage, holder, vouched.ghii, homeNode);
  const updated = await storage.updateGHII(account.ghii, { externalIdentities: next });
  if (owner.managedBy !== managed) {
    await storage.updateOwner(owner.name, { managedBy: managed });
    if (!vouched.agreed) await endFormerHomesSessions(storage, owner.name, ids[PERSON_PROVIDER]);
  }
  logger.info('A member account follows its person to a new address or home', { account: owner.name, address: vouched.ghii, home: homeNode });
  return updated ?? account;
}

/** Whether a person whose home is `peer` gets a member account here (else a visitor session). */
export function memberAccountsAllowed(config: Pick<AimeatConfig, 'federationMemberAccounts'>, peer: Pick<PeerInfo, 'status' | 'tier'>): boolean {
  return config.federationMemberAccounts === true && peer.status === 'active' && tierRank(coerceTier(peer.tier)) >= tierRank('member');
}

/**
 * The member account of the person `vouched` names, made at their first sign-in. Two first sign-ins
 * at the same moment end with one account: the loser of the write finds the winner's.
 */
export async function ensureMemberAccount(
  storage: Storage, config: AimeatConfig, homePeer: Pick<PeerInfo, 'nodeId'>,
  vouched: { ghii: string; display_name?: string; since?: string; personId?: string },
): Promise<{ ghii: GHIIRecord; owner: OwnerRecord; created: boolean }> {
  // The persistent identifier first (federation phase 4): the same person keeps their member account
  // when their address or home changed, and a newcomer under a freed address is never taken for them.
  if (vouched.personId) {
    const byPerson = await findMemberAccountByPerson(storage, vouched.personId);
    const owner = byPerson ? await storage.getOwner(byPerson.ownerName) : null;
    if (byPerson && owner) return { ghii: await followMemberAccount(storage, byPerson, owner, homePeer.nodeId, vouched), owner: (await storage.getOwner(owner.name)) ?? owner, created: false };
  }
  const found = await findMemberAccount(storage, vouched.ghii);
  if (found) {
    const heldPerson = found.externalIdentities?.[PERSON_PROVIDER];
    const same = vouched.personId && heldPerson
      ? heldPerson === vouched.personId
      : sameTime(found.externalIdentities?.[FEDERATION_SINCE_KEY], vouched.since);
    if (same === false) {
      await retireFormerAccount(storage, found, vouched.ghii, homePeer.nodeId);
    } else {
      const owner = await storage.getOwner(found.ownerName);
      if (owner) {
        // An account made before the home node sent its identifier learns it now.
        if (vouched.personId && !heldPerson) {
          const ghii = await storage.updateGHII(found.ghii, {
            externalIdentities: {
              ...(found.externalIdentities ?? {}), [PERSON_PROVIDER]: vouched.personId,
              ...(vouched.since && Number.isFinite(Date.parse(vouched.since)) ? { [FEDERATION_SINCE_KEY]: vouched.since } : {}),
            },
          });
          return { ghii: ghii ?? found, owner, created: false };
        }
        // An account made before the home node sent the time learns it at the next sign-in.
        if (same === null && vouched.since && Number.isFinite(Date.parse(vouched.since))) {
          const ghii = await storage.updateGHII(found.ghii, {
            externalIdentities: { ...(found.externalIdentities ?? {}), [FEDERATION_SINCE_KEY]: vouched.since },
          });
          return { ghii: ghii ?? found, owner, created: false };
        }
        return { ghii: found, owner, created: false };
      }
    }
  }
  for (const username of memberAccountNames(vouched.ghii)) {
    const taken = await accountNameTaken(storage, config, username);
    if (taken) {
      // The same person's account made a moment ago by another request, or a clash with a name that
      // is somebody else's: the first is taken as is, the second gets a longer name.
      const again = await findMemberAccount(storage, vouched.ghii);
      if (again) return { ghii: again, owner: (await storage.getOwner(again.ownerName))!, created: false };
      continue;
    }
    try {
      const made = await provisionOwner(storage, config, {
        via: 'provisioning',
        username,
        displayName: (vouched.display_name || vouched.ghii).slice(0, 120),
        externalIdentities: {
          [FEDERATION_PROVIDER]: vouched.ghii,
          ...(vouched.personId ? { [PERSON_PROVIDER]: vouched.personId } : {}),
          ...(vouched.since && Number.isFinite(Date.parse(vouched.since)) ? { [FEDERATION_SINCE_KEY]: vouched.since } : {}),
        },
        noWelcomeBonus: true,
        managedBy: `federation:${homePeer.nodeId}`,
      });
      logger.info('Member account made for a person of another node', { home: vouched.ghii, account: made.owner.name });
      return { ghii: made.ghii, owner: made.owner, created: true };
    } catch (err) {
      const again = await findMemberAccount(storage, vouched.ghii);
      if (again) return { ghii: again, owner: (await storage.getOwner(again.ownerName))!, created: false };
      throw err;
    }
  }
  throw new Error(`No free member account name for ${vouched.ghii}`);
}
