/**
 * @file consent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Consent decision engine for non-public reads: recipient matching, read
 *   authorization (visibility + group + private consent + organism-member resolution),
 *   audit-entry writing, and the consent-expiry background job. Used by the shared
 *   access-guard and every identity-scoped read path (memory, storage, knowledge).
 *   A knowledge package's records (keys under packages/) answer to their own visibility: a consent
 *   whose recipient is everyone (`*`, `domain:*`, recipientMeansEveryone) never opens one that is not
 *   public (consentToEveryoneKeptOut).
 * @structure
 *   - matchesRecipient() — pure recipient-pattern matcher (sync; organism.* resolved elsewhere)
 *   - consentToEveryoneKeptOut() — a consent to everyone does not open a knowledge package record
 *   - recipientMeansEveryone() — `*`, `domain:*` and `domain:**`: the recipients that name no reader
 *   - readByVisibility() — who the record's own visibility names, with no consent asked
 *   - checkConsentForRead() — full read decision incl. async organism-membership resolution
 *   - auditDataAccess() — write a ConsentAuditEntry
 *   - expireConsents() / startConsentExpiryJob() — periodic expiry of stale grants
 * @usage
 *   import { checkConsentForRead, auditDataAccess } from './consent.js';
 * @version-history
 *   2027-01-02 — readByVisibility: the steps that ask no consent, extracted unchanged from
 *     checkConsentForRead, so that the guard can ask them alone when the consent layer is off.
 *   2026-12-27 — auditDataAccess moved to consent-audit/audit.ts (folder boundaries).
 *   2026-12-27 — A consent to everyone opens nothing of a closed account the node withholds (consumer accounts phase 5).
 *   2026-12-26 — The audit policy names the one allowed read it keeps (ctx.person).
 *   2026-12-13 — An organism consent a member gave as a member ends when the membership ends, for every
 *     key, not only under packages/ (services/consent/internal/organism-member.ts organismConsentInForce). A
 *     consent given by a person outside the organism keeps opening what it names (decision 9 of
 *     2026-12-13).
 *   2026-12-13 — An organism consent opens a record under packages/ only while the account that gave it
 *     is an active member of that organism, as the organism list and the package audience decide; a
 *     member who left no longer shares a contributed package through the memory read. Other organism
 *     consents are unchanged (security review 2026-12-13, C5).
 *   2026-12-13 — recipientMeansEveryone: `domain:*` and `domain:**` match every node, so they are a
 *     consent to everyone too, and no longer open a knowledge package record that is not public to
 *     every signed-in principal of every node (security review F-3ffedad7ec).
 *   2026-11-08 — A consent whose recipient is `*` does not open a record under packages/ that is not
 *     public. The knowledge package page's Federation switch grants exactly that consent, to send the
 *     public entries to peers and list the owner in the directory, and it opened every private entry
 *     of the package to every reader, the anonymous one included (guide audit 2026-11-08, k1-federation).
 *   2026-10-20 — expireConsents() tells the member directory when it expired anything, so a person
 *     whose federation consent ran out leaves the directory without another change rebuilding it
 *     (secaudit 2026-10, consent-write:revoke-directory-refresh-optional).
 *   2026-09-28 — A consent to an organism does not reach an agent the organism does not admit.
 *   v1.1.0 -- 2026-06-07 -- Resolve organism.{id} grants via active-membership lookup in
 *     checkConsentForRead (previously matchesRecipient returned false with no resolver).
 *   v1.2.0 -- 2026-06-21 -- auditDataAccess now enqueues into the in-memory consent-audit
 *     buffer (batched off the request path) instead of a synchronous per-read DB write.
 *   v1.3.0 -- 2026-07-16 -- organism-grant resolution reads the accessor's memberships ONCE
 *     (listMembershipsByGhii) instead of getMembership per org grant (Phase 3).
 *   v1.3.1 -- 2026-09-26 -- The same-owner, group-owner and organism-member tests name accounts with
 *     localAccountName / localAccountOf, so an accessor from another node is never the local
 *     account that shares its name (secaudit 2026-09, A3-1).
 */
import type { Storage } from '../../storage/interface.js';
import { consentMatchPattern } from '../../storage/pattern-utils.js';
export { matchesRecipient } from '../../storage/consent-recipient.js';
import { parseGaiiLoose, localAccountName, localAccountOf } from '../../utils/gaii.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { logger } from '../../utils/logger.js';
import { barredAgentFor } from '../place/agent-access.js';
import { organismConsentInForce } from './internal/organism-member.js';
import { notifyDirectoryChange } from '../catalogue/directory.js';

/** The key space of knowledge packages: a manifest and its entries, each record with its own visibility. */
const KNOWLEDGE_PACKAGE_PREFIX = 'packages/';

/**
 * Whether a consent to everyone is kept from opening this record. A record under packages/ is a
 * knowledge package's manifest or entry, and who reads it is decided by that record's visibility,
 * which the entry visibility route changes behind the publish gate. A consent whose recipient is `*`
 * names no reader, so it does not widen that visibility: the package page's Federation switch grants
 * `packages/<id>/*` to `*` with the reach `federation`, and what that consent is for (replicating the
 * PUBLIC entries to peers, services/memory/replication.ts, and listing the owner in the directory,
 * services/catalogue/directory.ts) reads the consent itself and never this check. A named recipient (an
 * organism, a person, an agent, a party) still opens what it names.
 */
export function consentToEveryoneKeptOut(recipient: string, memoryKey: string): boolean {
  return recipientMeansEveryone(recipient) && memoryKey.startsWith(KNOWLEDGE_PACKAGE_PREFIX);
}

/**
 * Whether a consent recipient names no reader at all: `*`, or a `domain:` glob made only of `*`
 * (`domain:*`, `domain:**`), which globMatchSimple matches against every node id, so it admits every
 * principal of every node (storage/consent-recipient.ts; only the anonymous reader stays out). The
 * one test of "a consent to everyone" for every check that treats such a grant differently from a
 * named recipient (security review F-3ffedad7ec). A named domain (`domain:*.example.org`) or node is
 * a named recipient.
 */
export function recipientMeansEveryone(recipient: string): boolean {
  return recipient === '*' || /^domain:\*+$/.test(recipient);
}

/**
 * The part of the read decision that asks no consent: what the record's own visibility says about this
 * reader. Null when the visibility names nobody here, so that only a consent could open the record. The
 * guard asks it alone when the consent layer is off (services/access-guard.ts).
 */
export async function readByVisibility(
  storage: Storage,
  ownerGaii: string,
  accessorGaii: string,
  visibility: string,
  groupId?: string,
): Promise<{ allowed: boolean; reason: string } | null> {
  // Public data is always accessible
  if (visibility === 'public') {
    return { allowed: true, reason: 'public_data' };
  }

  // Owner always has access to their own data
  if (ownerGaii === accessorGaii) {
    return { allowed: true, reason: 'owner_access' };
  }

  // Owner-visibility: check if same owner (different agent of same owner). The account names come
  // from localAccountName, which keeps an identity of another node whole: a principal of another
  // node that shares the owner's name is a different person, and is never the same owner.
  if (visibility === 'owner') {
    const ownerPart = localAccountName(ownerGaii);
    const accessorPart = localAccountName(accessorGaii);
    if (ownerPart && accessorPart && ownerPart === accessorPart) {
      return { allowed: true, reason: 'same_owner' };
    }
  }

  // Group visibility: check membership in the referenced sharing group
  if (visibility === 'group') {
    if (!groupId) return { allowed: false, reason: 'missing_group_id' };
    const group = await storage.getSharingGroup(groupId);
    if (!group) return { allowed: false, reason: 'group_not_found' };

    // Owner of the group always has access
    if (group.ownerGaii === accessorGaii) {
      return { allowed: true, reason: 'group_owner' };
    }

    // Check accessor ownership match: an agent of the group's owner, on this node
    const accessorParsed = parseGaiiLoose(accessorGaii);
    const accessorAccount = localAccountName(accessorGaii);
    if (accessorAccount && accessorAccount === localAccountName(group.ownerGaii)) {
      return { allowed: true, reason: 'group_owner' };
    }

    const member = group.members.find(m =>
      m.identifier === accessorGaii ||
      (accessorParsed && m.identifier === `${accessorParsed.owner}@${accessorParsed.node}`),
    );
    if (!member) return { allowed: false, reason: 'not_group_member' };
    const perms = member.permissions ?? group.defaultPermissions;
    if (!perms.read) return { allowed: false, reason: 'no_read_permission' };
    return { allowed: true, reason: 'group_member' };
  }

  return null;
}

/**
 * Check if an accessor has consent to read a specific memory key.
 *
 * Logic:
 * 1. If visibility is 'public' → always allow
 * 2. If accessor is the data owner → always allow
 * 3. If visibility is 'owner' → allow if same owner
 * 4. If visibility is 'group' → allow a member of the sharing group with read permission
 * 5. Otherwise: find a matching active consent → allow; a consent to everyone does not count for a
 *    knowledge package record (consentToEveryoneKeptOut)
 * Steps 1 to 4 are readByVisibility().
 */
export async function checkConsentForRead(
  storage: Storage,
  memoryKey: string,
  ownerGaii: string,
  accessorGaii: string,
  visibility: string,
  groupId?: string,
): Promise<{ allowed: boolean; consentId?: string; reason?: string }> {
  const named = await readByVisibility(storage, ownerGaii, accessorGaii, visibility, groupId);
  if (named) return named;

  // Private data requires explicit consent. A consent to everyone does not open a knowledge package
  // record that is not public: its visibility is the owner's word on who reads it.
  const matchingConsents = (await storage.findMatchingConsents(ownerGaii, memoryKey, accessorGaii))
    .filter(c => !consentToEveryoneKeptOut(c.recipient, memoryKey)
      // Nor does it open anything of a closed account the node withholds (services/moderation/withheld.ts).
      && !(recipientMeansEveryone(c.recipient) && ownerWithheld(ownerGaii)));

  if (matchingConsents.length > 0) {
    return {
      allowed: true,
      consentId: matchingConsents[0].id,
      reason: 'consent_granted',
    };
  }

  // `organism.{id}` recipients can't be resolved by the sync matchesRecipient() — they
  // require an async membership lookup. Honor such a grant when the accessor is an active
  // member of the granted organism. Membership is keyed by the bare owner name (see
  // organisms.ts / knowledge.ts, which call getMembership with req.auth.owner).
  const orgGrants = (await storage.listConsents(ownerGaii, { status: 'active' })).filter(c =>
    c.recipient.startsWith('organism.') &&
    consentMatchPattern(c.dataPattern, memoryKey) &&
    (!c.expires || new Date(c.expires) > new Date()),
  );
  if (orgGrants.length > 0) {
    // Memberships are keyed by this node's account names, so an identity of another node has none.
    const accessorOwner = localAccountOf(accessorGaii);
    if (accessorOwner) {
      // The accessor's active organism memberships in ONE query (was getMembership per org grant), then
      // honour the first grant whose organism the accessor actively belongs to — same result, same order.
      const activeOrgIds = new Set(
        (await storage.listMembershipsByGhii(accessorOwner))
          .filter(m => m.status === 'active')
          .map(m => m.organismId),
      );
      for (const c of orgGrants) {
        const orgId = c.recipient.slice('organism.'.length);
        if (activeOrgIds.has(orgId)) {
          // An organism that admits only listed agents: its other agents are not members here either.
          if (await barredAgentFor(storage, orgId, accessorGaii)) continue;
          // A consent a member gave as a member ends when the membership ends, for every key; a knowledge
          // package opens only while its author is an active member, the rule the organism list and the
          // package audience ask (secaudit2026nov26 F5, C5). A consent given by a person outside the
          // organism has no membership to end with (services/consent/internal/organism-member.ts; decision 9 of
          // 2026-12-13).
          if (!(await organismConsentInForce(storage, c, orgId, memoryKey))) continue;
          return { allowed: true, consentId: c.id, reason: 'organism_member_consent' };
        }
      }
    }
  }

  return {
    allowed: false,
    reason: 'no_matching_consent',
  };
}

/**
 * Expire consents that have passed their expiration date.
 * Returns the number of expired consents.
 *
 * An expired `federation` consent takes the person out of the member directory, so the index hears
 * about it here rather than waiting for an unrelated change to rebuild it. The job has no callback
 * to pass, which is why the refresh is a module-level notifier (services/catalogue/directory.ts).
 */
export async function expireConsents(storage: Storage): Promise<number> {
  const now = new Date().toISOString();
  const expired = await storage.expireStaleConsents(now);
  if (expired > 0) notifyDirectoryChange();
  return expired;
}

/**
 * Start the consent expiry background job.
 * Runs every 10 minutes.
 */
export function startConsentExpiryJob(storage: Storage): NodeJS.Timeout {
  return setInterval(async () => {
    try {
      await expireConsents(storage);
    } catch (err) {
      // Silent failure for background job
      logger.warn('startConsentExpiryJob: continuing after a suppressed failure', { error: String(err) });
    }
  }, 10 * 60 * 1000); // 10 minutes
}
