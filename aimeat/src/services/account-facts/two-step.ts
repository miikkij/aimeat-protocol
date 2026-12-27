/**
 * @file two-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an account asks for two factors at sign-in.
 * @structure twoStepArmed
 * @usage import { twoStepArmed } from '../account-facts/two-step.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from passkeys/passkeys.ts unchanged (folder boundaries, phase 4).
 */
import type { GHIIRecord } from '../../storage/interface.js';

/**
 * Does this account ask for two factors? The same test the password door applies before it asks for
 * a code (routes/ghii/register-login.ts): a confirmed setup with a secret behind it. A setup that was
 * started and never confirmed does not count there, so it does not count here.
 */
export function twoStepArmed(account: Pick<GHIIRecord, 'totpEnabled' | 'totpSecret'> | null | undefined): boolean {
  return !!account && account.totpEnabled === true && !!account.totpSecret;
}
