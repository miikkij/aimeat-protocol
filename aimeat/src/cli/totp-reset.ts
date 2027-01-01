/**
 * @file src/cli/totp-reset.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat totp-reset --account <name>`: take two-step sign-in off an account from the
 *   server itself, for the only operator of a node who lost the phone and the backup codes. It signs
 *   nobody in: the password still stands, and the person sets two-step sign-in up again after the
 *   next sign-in. The node may run while the command does its work. The work and the record of it are
 *   services/sign-in/totp-recovery.ts.
 *
 *   Exit status 0 when the account has no second factor any more, 1 with the reason when nothing was
 *   changed.
 * @structure runTotpReset(config, { account })
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { AimeatConfig } from '../config.js';
import { createStorage } from '../storage/storage-factory.js';
import { resetTotpFromServer } from '../services/sign-in/totp-recovery.js';

export async function runTotpReset(config: AimeatConfig, opts: { account?: string }): Promise<number> {
    const account = opts.account?.trim().toLowerCase() ?? '';
    if (!account) {
        console.error('Name the account: aimeat totp-reset --account <username>');
        return 1;
    }
    if (config.storageProvider === 'memory') {
        console.error('totp-reset needs the database of the node (PostgreSQL or SQLite). Run it where the node runs, with the same settings.');
        return 1;
    }
    const storage = await createStorage({ provider: config.storageProvider, sqlitePath: config.sqlitePath, dbUrl: config.dbUrl ?? undefined });
    const out = await resetTotpFromServer(storage, account, config);
    if (!out.ok) {
        console.error(out.message);
        return 1;
    }
    console.log(`Two-step sign-in is off for ${account}. Sign in with the password, and then set two-step sign-in up again.`);
    console.log('The account has a notice of this on its Home page.');
    return 0;
}
