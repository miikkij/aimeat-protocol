/**
 * @file src/services/kyc/internal/card-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose verified identity a customer card holds: the name a bank or a wallet proved against
 *   the name on the card, and what a change of the card does to it.
 *
 *   THE IDENTIFY LINK TAKES WHOEVER OPENS IT. The firm sends a link for one customer and the person who
 *   is signed in gives their own identity. Until 2026-12-23 the card was then identified, whatever name
 *   the bank had proved (F-3068854bdf). Now a name that is not the card's, or a verification without a
 *   name, stops the card with the reason `identity-name-differs` until a person of the firm decides in
 *   person: the card's name is corrected to the proven one, or it is confirmed with a note that the
 *   identity is this customer's (another spelling, a new surname), or a new link is made.
 *
 *   A CARD FROM BEFORE has the proven name only in the words of `evidence`; provenNameOf reads it there,
 *   so an old difference comes up at the card's next assessment too.
 * @structure nodeIdentity · identityAsStated · provenNameOf · nameUndecided · identityAfterEdit
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44: F-3068854bdf, F-a84057a08d).
 */
import { namesAgree } from '../../account-facts/verified-name.js';
import type { CustomerVersion, Identity, IdentityInput } from '../contract.js';

type NameCheck = NonNullable<Identity['nameCheck']>;

const OLD_EVIDENCE = /^Verified name: (.+)$/;

/** Whether this node made the verification. An entry from before `source` was kept has the person's account instead. */
const madeHere = (i: Identity): boolean => i.source === 'node' || (!i.source && !!i.ghii);

/** The name the verification proved, or null. */
export function provenNameOf(i: Identity): string | null {
  return i.provenName ?? (!i.source ? OLD_EVIDENCE.exec(i.evidence ?? '')?.[1] ?? null : null);
}

function checkName(proven: string | null, names: string[]): NameCheck {
  if (!proven) return 'missing';
  return names.some(n => namesAgree(proven, n)) ? 'same' : 'differs';
}

/** The identity a customer gave through the identify link, compared with the card it goes to. */
export function nodeIdentity(card: CustomerVersion, given: Omit<Identity, 'source' | 'nameCheck'>): Identity {
  return { ...given, source: 'node', nameCheck: checkName(given.provenName ?? null, [card.name, ...card.aliases]) };
}

/** The identity somebody of the firm recorded: never shown as one this node verified. */
export function identityAsStated(input: IdentityInput, by: string): Identity {
  return { ...input, source: 'stated', statedBy: by };
}

type Named = Pick<CustomerVersion, 'identity' | 'name' | 'aliases'>;

const checkOf = (i: Identity, card: Named): NameCheck => i.nameCheck ?? checkName(provenNameOf(i), [card.name, ...card.aliases]);

/** Whether a person has still to decide that the verification is this customer's. */
export function nameUndecided(card: Named): boolean {
  const i = card.identity;
  return !!i && madeHere(i) && !i.nameConfirmedAt && checkOf(i, card) !== 'same';
}

/**
 * The identity after the card's own facts changed. The same person keeps it. A name corrected to the one
 * the verification proved keeps it too, when a person makes the correction; for any other person it goes
 * and is given again, and the version before keeps it.
 */
export function identityAfterEdit(prev: CustomerVersion, next: CustomerVersion, same: boolean, inPerson: boolean): Identity | null {
  const i = prev.identity;
  if (!i) return null;
  // The comparison stays the one made when the identity came: an alias added later decides nothing.
  if (same) return madeHere(i) ? { ...i, nameCheck: checkOf(i, prev) } : i;
  const proven = madeHere(i) ? provenNameOf(i) : null;
  const factsKept = prev.kind === next.kind && (!prev.birthDate || prev.birthDate === next.birthDate);
  if (!inPerson || !proven || !factsKept || !namesAgree(proven, next.name)) return null;
  const kept: Identity = { ...i, provenName: proven, nameCheck: 'same' };
  delete kept.nameConfirmedBy;
  delete kept.nameConfirmedAt;
  delete kept.nameNote;
  return kept;
}
