/**
 * @file src/services/docsign/internal/account-mark.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is the account that started a signature, or made a request, still the same account when
 *   the write lands? An identity is a name, and an erasure releases the name: a wallet answers minutes
 *   after its session started, and by then the account can be gone or the name can belong to somebody
 *   else. A write that arrives late kept a file, or a signature, under the name.
 *
 *   services/account/mark.ts says what the mark is. An email party has no account to lose, so it has a
 *   mark of its own kind.
 *
 *   AN ABSENT ACCOUNT NEVER PASSES. It has no mark (null), and null is no answer to "the same account":
 *   requireAccount refuses it, and so does assertSameAccount. The mark is read FIRST, before the checks
 *   that let the caller act: read after them, an erasure in between gave null at both ends.
 * @structure accountMark(storage, identity) → string | null; requireAccount(storage, identity) → string;
 *   isSameAccount(storage, identity, mark) → boolean; assertSameAccount(storage, identity, mark)
 * @usage const mark = await requireAccount(storage, signer); … await assertSameAccount(storage, signer, mark);
 * @version-history
 *   v1.2.0 — 2026-12-24 — The mark of an account on this node is read in services/account/mark.ts, which
 *     the outbound mail uses too; here it gets the email parties and this service's refusal.
 *   v1.1.0 — 2026-12-23 — requireAccount: an absent account is refused and never equals itself; an
 *     ecosystem app is asked as one, not as an agent (security review portion 51, change-prover).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, change-prover: a write after the erasure).
 */
import type { Storage } from '../../../storage/interface.js';
import { accountMark as accountMarkOf } from '../../account/mark.js';
import { isEmailParty } from '../email-party.js';
import { DocsignError } from '../../docsign-record/errors.js';

/** The code of the refusal, for a caller that has to clean up after it. */
export const ACCOUNT_GONE = 'ACCOUNT_GONE';

const gone = () => new DocsignError(ACCOUNT_GONE, 410, 'The account that started this no longer exists on this node, so nothing was signed or stored.');

/** Which account stands behind `identity` now, or null when none does. */
export async function accountMark(storage: Storage, identity: string): Promise<string | null> {
  return isEmailParty(identity) ? 'email' : accountMarkOf(storage, identity);
}

/** The mark of the account behind `identity`, read before anything is decided for it. Refuses when there is none. */
export async function requireAccount(storage: Storage, identity: string): Promise<string> {
  const mark = await accountMark(storage, identity);
  if (mark === null) throw gone();
  return mark;
}

/** Is the account behind `identity` the one `mark` was read from. False when there is none, now or then. */
export async function isSameAccount(storage: Storage, identity: string, mark: string | null): Promise<boolean> {
  return mark !== null && await accountMark(storage, identity) === mark;
}

/** isSameAccount as a refusal. */
export async function assertSameAccount(storage: Storage, identity: string, mark: string | null): Promise<void> {
  if (!await isSameAccount(storage, identity, mark)) throw gone();
}
