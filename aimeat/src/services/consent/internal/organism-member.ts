/**
 * @file src/services/consent/internal/organism-member.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a consent to an organism (recipient `organism.<id>`) still opens a read: a
 *   consent a member gave as a member ends when the membership ends, for every key.
 *
 *   WHY. checkConsentForRead (services/consent/consent.ts) honoured an organism consent for every active member
 *   of the organism, whether or not the account that gave it was still one, so a member who left kept
 *   sharing what they had shared as a member. M4 closed that for knowledge packages (C5); the rule now
 *   holds for every key (decision 9 of 2026-12-13).
 *
 *   GIVEN AS A MEMBER. The routes that give an organism consent on their own gate (a knowledge package
 *   contributed or shared at import, a workspace contribution share) ask for an active membership first.
 *   POST /v1/consent and aimeat_consent_grant take an `organism.<id>` recipient from anybody, so a person
 *   outside the organism can share with it, and that consent has no membership to end with. Each new
 *   organism consent records which it was (`givenAsMember` in its metadata, the node's stamp). A leave
 *   deletes the membership row, so a member who left cannot be told from a person who never joined;
 *   the consents given before the stamp are stamped once at start (organism-member-stamp.ts).
 *
 *   THE RULE. An organism consent opens a read while its giver's account is an active member of that
 *   organism. Without that it opens only a key outside packages/ and only when it was given while its
 *   giver was not a member (`givenAsMember: false`), or carries no stamp yet. A member who rejoins reads
 *   as a member again.
 * @structure GIVEN_AS_MEMBER_KEY · organismOfRecipient(recipient) · givenAsMemberStamp(storage, holder, recipient) ·
 *   organismConsentInForce(storage, consent, organismId, memoryKey)
 * @usage
 *   if (!(await organismConsentInForce(storage, c, orgId, memoryKey))) continue;
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision 9 of 2026-12-13).
 */
import type { Storage, ConsentRecord } from '../../../storage/interface.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { authorIsActiveMember } from '../../knowledge-record/audience.js';

/** The consent metadata field that says whether its giver was an active member of the organism when giving it. */
export const GIVEN_AS_MEMBER_KEY = 'givenAsMember';

/** The key space of knowledge packages, where the giver's membership decides whatever the stamp says (C5). */
const KNOWLEDGE_PACKAGE_PREFIX = 'packages/';

/** The organism id a consent recipient names, or null when it names no organism. */
export function organismOfRecipient(recipient: string): string | null {
  return recipient.startsWith('organism.') && recipient.length > 'organism.'.length ? recipient.slice('organism.'.length) : null;
}

/** The stamp a new consent to `recipient` held by `holder` carries: empty for a recipient that is no organism. */
export async function givenAsMemberStamp(storage: Storage, holder: string, recipient: string): Promise<Record<string, boolean>> {
  const orgId = organismOfRecipient(recipient);
  if (!orgId) return {};
  return { [GIVEN_AS_MEMBER_KEY]: await authorIsActiveMember(storage, orgId, localAccountOf(holder) ?? '') };
}

/** Whether the organism consent `consent` on `organismId` opens `memoryKey` now (see THE RULE). */
export async function organismConsentInForce(
  storage: Storage, consent: Pick<ConsentRecord, 'ownerGaii' | 'metadata'>, organismId: string, memoryKey: string,
): Promise<boolean> {
  if (await authorIsActiveMember(storage, organismId, localAccountOf(consent.ownerGaii) ?? '')) return true;
  if (memoryKey.startsWith(KNOWLEDGE_PACKAGE_PREFIX)) return false;
  return consent.metadata?.[GIVEN_AS_MEMBER_KEY] !== true;
}
