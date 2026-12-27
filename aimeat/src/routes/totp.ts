/**
 * @file src/routes/totp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Routes for TOTP two-factor authentication on GHII accounts: setup
 *   (generate secret + QR + backup codes), verify/activate, disable, and backup-code
 *   handling. Gated on config.totpEnabled and driven by the totp service; secrets are
 *   stored encrypted.
 *
 * @structure
 *   - totpRouter(config, storage): Router mounting the /v1/ghii/totp/* endpoints
 *   - POST /v1/ghii/totp/setup: create encrypted secret, backup codes, and provisioning URI/QR
 *
 * @version-history
 *   2026-12-26 — The notice's link opens the page that holds two-step sign-in and the passkeys (tab=access);
 *     it opened the page of the allowed web addresses.
 *   2026-12-25 — The answer that turns two-step sign-in on offers to sign out everywhere
 *     (routes/ghii/sign-out-offer.ts; security review, decisions of portions 53 and 54).
 *   2026-12-03 — TOTP_NOT_SETUP names the Access and security page; it named "Profile → Security",
 *     a page that no longer exists.
 *   2026-10-25 —DELETE /v1/ghii/totp and POST /v1/ghii/totp/backup-codes check the code with the
 *     sign-in's TOTP lock (services/sign-in/password-check.ts checkTotpManagementCode): a wrong code counts
 *     toward it and the lock answers 429 TOTP_LOCKED. They checked it with no count, so a held session
 *     could guess codes without limit (secaudit2026oct22, totp-code-check-without-lock-or-replay).
 *   v1.4.0 — 2026-10-09 — POST /v1/ghii/totp/setup answers 503 ENCRYPTION_NOT_CONFIGURED, storing
 *     nothing, on a node with no key to encrypt the secret with; it stored it in plain text (secrets
 *     audit 2026-10-09, S4).
 *   v1.3.1 — 2026-10-05 — The TOTP settings come from services/sign-in/totp.ts totpConfigOf(), shared with the
 *     sign-in check (services/sign-in/password-check.ts).
 *   v1.3.0 — 2026-09-04 — Arming and removing the factor land on the person's own feed as account
 *     events. The operator reset that answers a lost phone lives in services/sign-in/totp-recovery.ts,
 *     behind DELETE /v1/admin/owners/:name/totp.
 *   v1.2.0 — 2026-09-04 — Turning the factor off actually destroys the secret on BOTH backends. The
 *     disable route cleared with `undefined`, which postgres-kysely drops from the UPDATE, so on the
 *     production backend the encrypted secret, the backup-code hashes and the replay marker
 *     survived a removal. Cleared with null now. Found by e2e-totp-lifecycle.ts, which is the first
 *     test to drive the whole flow, and it failed on postgres while passing on sqlite.
 *   v1.1.0 — 2026-08-11 — Security audit H-1/H-7: all four routes are behind
 *     requireOwnerPrincipal(). They ran on requireAuth() alone and keyed off req.auth.owner, so an
 *     agent, a GEAI or a granted app could arm a second factor on the human's account with a secret
 *     only it held — and removing it needs a code from that secret, which the human does not have.
 *     There is no operator TOTP reset, so this was a lock-out with no key.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireOwnerPrincipal } from '../auth/middleware.js';
import { resolveIdentity } from '../utils/gaii.js';
import { success, error } from '../middleware/envelope.js';
import { emitChange } from '../services/event-bus.js';
import { recordAccountEvent } from '../services/account/events.js';
import { eraseTotp } from '../services/sign-in/totp-recovery.js';
import {
  setupTotp, validateTotpCode, generateBackupCodes, totpConfigOf, TotpEncryptionUnavailableError,
} from '../services/sign-in/totp.js';
import { checkTotpManagementCode } from '../services/sign-in/password-check.js';
import type { TotpConfig } from '../services/sign-in/totp.js';
import { SIGN_OUT_EVERYWHERE, signOutEverywhereAction } from './ghii/sign-out-offer.js';

export function totpRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  const totpConfig: TotpConfig = totpConfigOf(config);

  // POST /v1/ghii/totp/setup — Start TOTP setup (account holder only)
  // The secret is returned to whoever calls this, and it becomes the account's second factor. It
  // belongs in the hands of the person who will be asked for the codes.
  router.post('/v1/ghii/totp/setup', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    if (!config.totpEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'TOTP two-factor authentication is not enabled on this node'));
      return;
    }

    const ghiiRecord = await storage.getGHIIByOwner(req.auth!.owner ?? '');
    if (!ghiiRecord) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found for your identity'));
      return;
    }

    if (ghiiRecord.totpEnabled === true) {
      res.status(409).json(error(config.nodeId, 'TOTP_ALREADY_ENABLED', 'TOTP is already enabled for this account'));
      return;
    }

    // Refused with 503 before anything is stored when the node has no key to encrypt the secret
    // with (secrets audit 2026-10-09, S4): it used to be stored in plain text.
    let result: Awaited<ReturnType<typeof setupTotp>>;
    try {
      result = await setupTotp(ghiiRecord.username, totpConfig);
    } catch (err) {
      if (err instanceof TotpEncryptionUnavailableError) {
        res.status(err.status).json(error(config.nodeId, err.code, err.message));
        return;
      }
      throw err;
    }

    // Save encrypted secret and hashed backup codes, but keep totpEnabled = false until verified
    await storage.updateGHII(ghiiRecord.ghii, {
      totpSecret: result.encryptedSecret,
      totpBackupCodes: result.hashedBackupCodes,
    });

    res.json(success(config.nodeId, {
      totp_secret: result.secret,
      totp_uri: result.uri,
      qr_data_url: result.qrDataUrl,
      backup_codes: result.backupCodes,
      note: 'Scan the QR code with your authenticator app, then verify with a code from the app to activate TOTP.',
    }, [
      { description: 'Verify and activate TOTP', method: 'POST', url: '/v1/ghii/totp/verify' },
    ]));
    emitChange('totp');
  });

  // POST /v1/ghii/totp/verify — Verify and activate TOTP (account holder only)
  router.post('/v1/ghii/totp/verify', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const ghiiRecord = await storage.getGHIIByOwner(req.auth!.owner ?? '');
    if (!ghiiRecord) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found for your identity'));
      return;
    }

    if (!ghiiRecord.totpSecret) {
      res.status(400).json(error(config.nodeId, 'TOTP_NOT_SETUP', 'Two-step sign-in is not set up yet. Set it up first on the Access and security page in Settings & Controls, then come back.'));
      return;
    }

    if (ghiiRecord.totpEnabled === true) {
      res.status(409).json(error(config.nodeId, 'TOTP_ALREADY_ENABLED', 'TOTP is already enabled for this account'));
      return;
    }

    const { code } = req.body ?? {};
    if (!code || typeof code !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'code is required'));
      return;
    }

    const result = validateTotpCode(ghiiRecord.totpSecret, code, totpConfig);
    if (!result.valid) {
      res.status(401).json(error(config.nodeId, 'INVALID_TOTP', 'Invalid TOTP code. Please try again.'));
      return;
    }

    await storage.updateGHII(ghiiRecord.ghii, {
      totpEnabled: true,
    });

    // A change to how this account is entered is news on the person's own feed, whoever made it.
    void recordAccountEvent(storage, {
      ownerGhii: ghiiRecord.ghii, kind: 'two_factor_armed', actorGaii: resolveIdentity(req.auth!, config.nodeId),
      link: '/v1/profile?tab=access', subject: 'two-factor',
    }, config);

    res.json(success(config.nodeId, {
      status: 'totp_enabled',
      note: 'TOTP two-factor authentication is now active.',
      sign_out_everywhere: SIGN_OUT_EVERYWHERE,
    }, [
      signOutEverywhereAction,
      { description: 'Regenerate backup codes', method: 'POST', url: '/v1/ghii/totp/backup-codes' },
      { description: 'Disable TOTP', method: 'DELETE', url: '/v1/ghii/totp' },
    ]));
    emitChange('totp');
  });

  // DELETE /v1/ghii/totp — Disable TOTP (account holder only)
  router.delete('/v1/ghii/totp', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const ghiiRecord = await storage.getGHIIByOwner(req.auth!.owner ?? '');
    if (!ghiiRecord) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found for your identity'));
      return;
    }

    if (!ghiiRecord.totpEnabled) {
      res.status(400).json(error(config.nodeId, 'TOTP_NOT_ENABLED', 'TOTP is not enabled for this account'));
      return;
    }

    const { code, backup_code } = req.body ?? {};

    // A code from the app or one backup code, with the sign-in's TOTP lock: a wrong one counts
    // toward it (services/sign-in/password-check.ts; secaudit2026oct22, totp-code-check-without-lock-or-replay).
    const proof = await checkTotpManagementCode(storage, config, ghiiRecord, { code, backup_code },
      'A valid TOTP code or backup code is required to disable TOTP.');
    if (!proof.ok) {
      res.status(proof.status).json(error(config.nodeId, proof.code, proof.message));
      return;
    }

    // What "gone" means is defined once, in services/sign-in/totp-recovery.ts, because the operator's
    // no-code reset removes the same factor and a door that erased less would leave an account
    // somebody else can re-arm. It used to clear with `undefined` here, which postgres-kysely drops
    // from the UPDATE, so the secret survived a removal on the production backend.
    await eraseTotp(storage, ghiiRecord.ghii);

    void recordAccountEvent(storage, {
      ownerGhii: ghiiRecord.ghii, kind: 'two_factor_removed', actorGaii: resolveIdentity(req.auth!, config.nodeId),
      link: '/v1/profile?tab=access', subject: 'two-factor',
    }, config);

    res.json(success(config.nodeId, {
      status: 'totp_disabled',
    }, [
      { description: 'Re-enable TOTP', method: 'POST', url: '/v1/ghii/totp/setup' },
    ]));
    emitChange('totp');
  });

  // POST /v1/ghii/totp/backup-codes — Regenerate backup codes (account holder only)
  // Regenerating invalidates the codes the person wrote down, so it is the same decision as
  // arming the factor in the first place.
  router.post('/v1/ghii/totp/backup-codes', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const ghiiRecord = await storage.getGHIIByOwner(req.auth!.owner ?? '');
    if (!ghiiRecord) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No GHII profile found for your identity'));
      return;
    }

    if (!ghiiRecord.totpEnabled) {
      res.status(400).json(error(config.nodeId, 'TOTP_NOT_ENABLED', 'TOTP is not enabled for this account'));
      return;
    }

    const { code } = req.body ?? {};
    if (!code || typeof code !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'code is required'));
      return;
    }

    if (!ghiiRecord.totpSecret) {
      res.status(400).json(error(config.nodeId, 'TOTP_NOT_SETUP', 'TOTP secret is missing'));
      return;
    }

    const proof = await checkTotpManagementCode(storage, config, ghiiRecord, { code }, 'Invalid TOTP code. Please try again.');
    if (!proof.ok) {
      res.status(proof.status).json(error(config.nodeId, proof.code, proof.message));
      return;
    }

    const newCodes = generateBackupCodes(config.totpBackupCodeCount);

    await storage.updateGHII(ghiiRecord.ghii, {
      totpBackupCodes: newCodes.hashed,
    });

    res.json(success(config.nodeId, {
      backup_codes: newCodes.plain,
      note: 'Save these backup codes in a secure location. Previous backup codes are now invalid.',
    }));
    emitChange('totp');
  });

  return router;
}
