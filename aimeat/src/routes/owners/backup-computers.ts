/**
 * @file src/routes/owners/backup-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The computers a person approved to back up their account:
 *   - GET    /v1/backup-computers/approve          the approval page (public/backup-computer.html)
 *   - GET    /v1/backup-computers                  the account's approved computers (memory:read)
 *   - POST   /v1/backup-computers                  the person allows one, and gets its one-time code
 *   - DELETE /v1/backup-computers/:id              the person removes one; its key stops at once
 *   - POST   /v1/backup-computers/:owner/:id/key   the computer exchanges the code for its key
 *   - DELETE /v1/backup-computers/:owner/:id       the computer gives up its own key
 *   - GET    /v1/backup-computers/:owner/:id/plan    the parts of the account with their sizes
 *   - POST   /v1/backup-computers/:owner/:id/export  { parts? }: write the account into ZIP files
 *   - GET    /v1/backup-computers/:owner/:id/export  its state, and the download links when it is ready
 *   - DELETE /v1/backup-computers/:owner/:id/export  stop it, or remove its files
 *   The rules are in services/backup-computers/ops.ts. The endpoints under /:owner/:id take the
 *   computer's credential and no session (auth/credential-strategies.ts).
 * @structure backupComputersRouter(config, storage)
 * @usage app.use(backupComputersRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { callerOf } from '../../middleware/caller.js';
import { error, success } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { validateBody } from '../../models/schemas.js';
import { injectCspNonce } from '../../utils/csp-nonce.js';
import { approveComputer, backupStatus, forgetComputer, listComputers, planBackup, removeBackup, removeComputer, startBackup, takeKey } from '../../services/backup-computers/ops.js';
import { EXPORT_PARTS } from '../../services/export-files/part-names.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The computer's name as the person reads it: one line of visible characters. */
const ComputerName = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u, 'The name has a character that cannot be shown.');
const ApproveBody = z.object({ name: ComputerName, challenge: z.string().max(INPUT_LIMITS.id).regex(/^[A-Za-z0-9_-]{43}$/) });
const KeyBody = z.object({ code: z.string().min(20).max(INPUT_LIMITS.id), code_verifier: z.string().max(INPUT_LIMITS.id).regex(/^[A-Za-z0-9_-]{43,128}$/) });
const ExportBody = z.object({ parts: z.array(z.enum(EXPORT_PARTS)).max(EXPORT_PARTS.length).optional() });

export function backupComputersRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const send = (res: Response, out: Awaited<ReturnType<typeof listComputers>>): void => {
    if (out.ok) res.status(out.status ?? 200).json(success(config.nodeId, out.data));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };
  const me = (req: Request) => callerOf(req, config.nodeId, storage);

  router.get('/v1/backup-computers/approve', (_req, res) => {
    const page = [join(here, '..', '..', '..', 'public', 'backup-computer.html'), join(here, '..', '..', '..', '..', 'public', 'backup-computer.html')].find(p => existsSync(p));
    if (!page) {
      res.status(404).type('text/plain').send('Approval page not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    // The address holds the program's one-time values, so no other site gets it as a referrer.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.type('text/html').send(injectCspNonce(readFileSync(page, 'utf-8'), res.locals.cspNonce as string | undefined));
  });

  router.get('/v1/backup-computers', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await listComputers(deps, me(req)));
  });
  router.post('/v1/backup-computers', requireAuth(), requireRole('owner'), rateLimit({ max: 20, windowMs: 60_000 }), validateBody(ApproveBody, config.nodeId), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    send(res, await approveComputer(deps, me(req), ApproveBody.parse(req.body)));
  });
  router.delete('/v1/backup-computers/:id', requireAuth(), requireRole('owner'), async (req, res) => {
    send(res, await removeComputer(deps, me(req), String(req.params.id ?? '')));
  });

  router.post('/v1/backup-computers/:owner/:id/key', rateLimit({ max: 20, windowMs: 60_000 }), validateBody(KeyBody, config.nodeId), acceptCredential('backup-computer-code', deps), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    send(res, await takeKey(deps, credentialOf(req, 'backup-computer-code'), KeyBody.parse(req.body)));
  });
  router.delete('/v1/backup-computers/:owner/:id', acceptCredential('backup-computer', deps), async (req, res) => {
    const computer = credentialOf(req, 'backup-computer');
    send(res, await forgetComputer(deps, computer.ownerGhii, computer.id));
  });

  router.get('/v1/backup-computers/:owner/:id/plan', acceptCredential('backup-computer', deps), async (req, res) => {
    send(res, await planBackup(deps, credentialOf(req, 'backup-computer')));
  });
  router.post('/v1/backup-computers/:owner/:id/export', acceptCredential('backup-computer', deps), rateLimit({ max: 20, windowMs: 60_000 }), validateBody(ExportBody, config.nodeId), async (req, res) => {
    send(res, await startBackup(deps, credentialOf(req, 'backup-computer'), ExportBody.parse(req.body)));
  });
  router.get('/v1/backup-computers/:owner/:id/export', acceptCredential('backup-computer', deps), async (req, res) => {
    // The answer holds download links while the export is ready.
    res.setHeader('Cache-Control', 'no-store');
    send(res, await backupStatus(deps, credentialOf(req, 'backup-computer')));
  });
  router.delete('/v1/backup-computers/:owner/:id/export', acceptCredential('backup-computer', deps), async (req, res) => {
    send(res, await removeBackup(deps, credentialOf(req, 'backup-computer')));
  });

  return router;
}
