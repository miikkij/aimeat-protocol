/**
 * @file src/services/sign-in/totp-recovery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one thing an operator can do about a person locked out of their own second
 *   factor: remove it, so they can sign in with their password and set it up again.
 *
 *   WHY THIS EXISTS. Removing two-step sign-in through /v1/ghii/totp needs a current code or an
 *   unused backup code, which is exactly what the locked-out person does not have. Until now there
 *   was no other door, so losing the phone and the backup codes ended the account: the knowledge
 *   stayed and nobody could reach it. That is a worse outcome than the one the factor prevents.
 *
 *   WHAT IT IS NOT. It does not sign anyone in and it hands nothing to the operator. The password
 *   still stands; this only takes the second step away. An operator who wanted the account could
 *   already deactivate it, so this adds no power they did not have — but it is loud where that one
 *   is quiet, because a factor disappearing without the owner's knowledge is precisely the thing a
 *   factor is meant to make impossible.
 *
 *   IT LEAVES A TRACE THE OWNER READS. An account event on the TARGET, naming the operator, plus a
 *   warning in the node's log. The event is written before the response, so a reset that the person
 *   is never told about cannot be reported as done.
 *
 *   AND NEVER ON YOURSELF. The owner's own door asks for a code; this one does not. An operator who
 *   could use it on their own account would hold a no-code removal of their own second factor,
 *   which is the factor not existing. Another operator resets them, or their backup codes do. Same
 *   line the deactivation door draws, and for the same reason.
 *
 *   WHEN THERE IS NO OTHER OPERATOR. The only operator of a node who lost the phone and the backup
 *   codes has nobody to ask, so resetTotpFromServer does the same removal for
 *   `aimeat totp-reset --account <name>` (cli/totp-reset.ts), run on the server itself. No endpoint
 *   reaches it. Whoever runs it already holds the node's database and could clear the fields there,
 *   so it adds no reach; it adds the record, which an edit of the database leaves out.
 *
 * @structure
 *   - eraseTotp(storage, ghii): what "the factor is gone" means, for EVERY removal
 *   - TotpResetResult: ok, or the refusal with the status the door should answer
 *   - resetTotpByOperator(storage, target, byOwner, byGaii, config): the act, its refusals, and the record
 *   - resetTotpFromServer(storage, target, config): the same removal from the server's command line
 * @usage const r = await resetTotpByOperator(storage, 'alice', req.auth!.owner, identity, config);
 * @version-history
 *   v1.2.0 — 2027-01-02 — resetTotpFromServer, for the only operator of a node.
 *   v1.1.1 — 2026-12-26 — The notice's link opens the page that holds two-step sign-in and the passkeys (tab=access);
 *     it opened the page of the allowed web addresses.
 *   v1.1.0 — 2026-12-23 — resetTotpByOperator also writes the operator's usage row and the monitoring
 *     event, as the other acts in a person's account do (security review portion 45).
 *   v1.0.1 — 2026-10-31 — eraseTotp also clears the wrong-code count record and the lock it now
 *     carries (password-check.ts clearTotpAttempts), so a factor armed again starts with no count
 *     (secaudit2026oct31w2 round 10, W2-10).
 *   v1.0.0 — 2026-09-04 — Initial. Closes the lock-out the TOTP routes shipped with in July 2026.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { clearTotpAttempts } from './password-check.js';
import { recordAccountEvent } from '../account/events.js';
import { operatorActor, recordOperatorAction } from '../operator-record/access-audit.js';
import { logger } from '../../utils/logger.js';

/**
 * Erase the second factor. ONE definition of what that means, because there are two doors to it —
 * the person's own removal, which asks for a code, and the operator reset below, which does not —
 * and a door that erased less than the other would leave an account somebody else can re-arm.
 *
 * Every field the factor is made of goes, not only the flag. Cleared with `null` rather than
 * `undefined`: postgres-kysely drops an undefined key from the UPDATE and would leave the secret in
 * the row, which is the trap in docs/pitfalls.md §7 that this same feature already walked into once.
 */
export async function eraseTotp(storage: Storage, ghii: string): Promise<void> {
  await storage.updateGHII(ghii, {
    totpEnabled: false,
    totpSecret: null,
    totpBackupCodes: null,
    totpLastUsedCode: null,
    totpLastUsedAt: null,
    totpFailedAttempts: 0,
    totpLockedUntil: null,
  } as unknown as Parameters<typeof storage.updateGHII>[1]);
  await clearTotpAttempts(storage, ghii);
}

export type TotpResetResult =
  | { ok: true; ghii: string }
  | { ok: false; status: number; code: string; message: string };

/** Erase `target`'s second factor, or say why there is none to erase. */
async function eraseArmedTotp(storage: Storage, target: string): Promise<TotpResetResult> {
  const ghiiRecord = await storage.getGHIIByOwner(target);
  if (!ghiiRecord) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `No account found for ${target}` };
  }
  if (!ghiiRecord.totpEnabled && !ghiiRecord.totpSecret) {
    return {
      ok: false, status: 400, code: 'TOTP_NOT_ENABLED',
      message: `${target} does not use two-step sign-in, so there is nothing to reset.`,
    };
  }
  await eraseTotp(storage, ghiiRecord.ghii);
  return { ok: true, ghii: ghiiRecord.ghii };
}

/**
 * Take two-step sign-in off `target`'s account from the server's own command line. The person reads
 * the same notice as for an operator's reset, and its data says the server's command line did it.
 */
export async function resetTotpFromServer(
  storage: Storage,
  target: string,
  config: Pick<AimeatConfig, 'accountEventWindow'>,
): Promise<TotpResetResult> {
  const erased = await eraseArmedTotp(storage, target);
  if (!erased.ok) return erased;
  logger.warn('Two-step sign-in reset from the command line of the server', { target: erased.ghii });
  await recordAccountEvent(storage, {
    ownerGhii: erased.ghii,
    kind: 'two_factor_reset_by_operator',
    data: { from: 'server-command-line' },
    link: '/v1/profile?tab=access',
    subject: 'two-factor',
  }, config);
  return erased;
}

/** Take two-step sign-in off `target`'s account, on an operator's authority and without a code. */
export async function resetTotpByOperator(
  storage: Storage,
  target: string,
  byOwner: string,
  byGaii: string,
  config: Pick<AimeatConfig, 'accountEventWindow'>,
): Promise<TotpResetResult> {
  if (target === byOwner) {
    return {
      ok: false, status: 400, code: 'INVALID_INPUT',
      message: 'You cannot reset your own two-step sign-in here. Use a backup code, or ask another operator.',
    };
  }

  const erased = await eraseArmedTotp(storage, target);
  if (!erased.ok) return erased;
  const ghiiRecord = { ghii: erased.ghii };

  // Loud on purpose, in both places an operator's act can be read afterwards.
  logger.warn('Operator reset two-step sign-in', { target: ghiiRecord.ghii, by: byGaii });
  await recordAccountEvent(storage, {
    ownerGhii: ghiiRecord.ghii,
    kind: 'two_factor_reset_by_operator',
    actorGaii: byGaii,
    data: { operator: byOwner },
    link: '/v1/profile?tab=access',
    subject: 'two-factor',
  }, config);
  // The operator's own usage history and the monitoring export, as deactivating an account writes; the
  // person reads the event above.
  await recordOperatorAction(storage, config, {
    ...operatorActor(byGaii), ownerOf: ghiiRecord.ghii, area: 'account', action: 'totp-reset', subject: target, ownEvent: true,
  });

  return { ok: true, ghii: ghiiRecord.ghii };
}
