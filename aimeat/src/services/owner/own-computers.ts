/**
 * @file src/services/owner/own-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the person's own computers may do in the account ends with the person's own sign-ins: a
 *   password reset, a password change and "sign out everywhere" call this. A reset is what a person does
 *   when somebody else may have had the account, and that somebody could have allowed a computer.
 *
 *   A computer approved to back up the account (services/backup-computers/) loses its approval. A home
 *   computer (services/home-link/) loses its permission to act in the account and stays joined, and the
 *   person is told which computers lost it and that they can allow each one again.
 *
 *   A home move ends both itself and says so in its own answer (lifecycle.ts); a closed account keeps the
 *   home computers' permission, refused while the account is closed.
 * @structure HOME_ACCOUNT_ENDED_NOTICE · endOwnComputers
 * @usage await endOwnComputers({ storage, config }, `${owner}@${config.nodeId}`);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (Jouni, 2026-12-28).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { forgetAllComputers } from '../backup-computers/ops.js';
import { endEveryHomeAccount } from '../home-link/account-access.js';
import { notify } from '../notify.js';

export const HOME_ACCOUNT_ENDED_NOTICE = 'home_account_ended';

/** End what every computer of this account may do in it, and tell the person which home computers it was. */
export async function endOwnComputers(deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string): Promise<void> {
  await forgetAllComputers(deps, ownerGhii);
  const ended = await endEveryHomeAccount(deps, ownerGhii);
  if (!ended.length) return;
  const names = ended.map(n => `"${n}"`).join(', ');
  await notify(deps.storage, ownerGhii, {
    type: HOME_ACCOUNT_ENDED_NOTICE,
    title: 'Your home computers can no longer use your account',
    body: `Your password was changed or you signed out everywhere, so the permission of these home computers to use your account ended: ${names}. The computers stay joined. To give the permission again, connect your account on that computer.`,
    link: '/v1/profile#dataWallet',
    i18n: { key: HOME_ACCOUNT_ENDED_NOTICE, vars: { names } },
  }).catch(err => logger.warn('own-computers: the person could not be told of the ended permission', { error: String(err) }));
}
